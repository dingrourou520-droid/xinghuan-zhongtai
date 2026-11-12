package com.nexus.ring;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 地点提醒（地理围栏）：任务详情「到这附近提醒我」→ 记一个围栏，人进入半径范围时
 * {@link ProxReceiver} 弹底部卡片 + 通知。坐标优先来自服务端地名定位（高德），否则取当前 GPS。
 * 围栏列表存 SharedPreferences，开机由 {@link BootReceiver} 重排；触发一次后自动撤掉（一次性）。
 */
@CapacitorPlugin(name = "GeoNote", permissions = {
        @Permission(strings = {Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, alias = "loc")
})
public class GeoNote extends Plugin {
    private static final String KEY = "geo_notes_v1";           // [{taskId,title,body,lat,lng,radius}]

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("nexus_bubble", Context.MODE_PRIVATE); }

    static JSONArray load(Context c) {
        try { return new JSONArray(prefs(c).getString(KEY, "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    private static boolean hasLoc(Context c) {
        return c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || c.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /** 拿一次当前定位：先用各家的最近位置，都不新鲜就现场等一次 GPS/网络定位（最多 timeout 毫秒） */
    @PluginMethod public void fix(PluginCall call) {
        Context c = getContext();
        if (!hasLoc(c)) { requestPermissionForAlias("loc", call, "fixAfterPerm"); return; }
        doFix(call);
    }

    @PermissionCallback private void fixAfterPerm(PluginCall call) {
        if (call == null) return;
        if (hasLoc(getContext())) doFix(call); else call.reject("没有位置权限：去系统设置给星环开位置权限");
    }

    @SuppressLint("MissingPermission")
    private void doFix(PluginCall call) {
        try {
            Context c = getContext();
            LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) { call.reject("这台设备没有定位服务"); return; }
            long timeout = call.getLong("timeout", 12000L);
            long fresh = System.currentTimeMillis() - 5 * 60 * 1000;          // 5 分钟内的最近位置直接用
            Location best = null;
            for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER}) {
                Location l = null;
                try { if (lm.isProviderEnabled(p)) l = lm.getLastKnownLocation(p); } catch (Exception ignored) { }
                if (l != null && l.getTime() >= fresh && (best == null || l.getTime() > best.getTime())) best = l;
            }
            if (best != null) { resolve(call, best); return; }
            final LocationListener[] holder = new LocationListener[1];        // 都不新鲜：现场等一次
            holder[0] = new LocationListener() {
                @Override public void onLocationChanged(Location l) {
                    try { lm.removeUpdates(holder[0]); } catch (Exception ignored) { }
                    if (!call.isReleased()) resolve(call, l);
                }
            };
            android.os.Handler h = new android.os.Handler(Looper.getMainLooper());
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0, 0, holder[0], Looper.getMainLooper());
            try { lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 0, 0, holder[0], Looper.getMainLooper()); } catch (Exception ignored) { }
            h.postDelayed(() -> {                                              // 超时：撤监听，报失败
                try { lm.removeUpdates(holder[0]); } catch (Exception ignored) { }
                if (!call.isReleased()) call.reject("定位超时： indoors 或没开 GPS 会这样，到空旷处再试");
            }, timeout);
        } catch (Exception e) { call.reject("定位失败：" + e.getMessage()); }
    }

    private void resolve(PluginCall call, Location l) {
        JSObject o = new JSObject();
        o.put("lat", l.getLatitude()); o.put("lng", l.getLongitude());
        o.put("accuracy", l.getAccuracy());
        call.resolve(o);
    }

    /** 设围栏：{taskId, title, body, lat, lng, radius=300}。同名任务的旧围栏先撤再设 */
    @PluginMethod public void add(PluginCall call) {
        try {
            Context c = getContext();
            String taskId = call.getString("taskId", "");
            double lat = call.getDouble("lat", 0.0), lng = call.getDouble("lng", 0.0);
            if (taskId.isEmpty() || (lat == 0 && lng == 0)) { call.reject("参数不全"); return; }
            int radius = call.getInt("radius", 300);
            remove(c, taskId);                                                // 旧围栏撤掉，幂等
            JSONObject o = new JSONObject();
            o.put("taskId", taskId).put("title", call.getString("title", ""))
             .put("body", call.getString("body", "")).put("lat", lat).put("lng", lng).put("radius", radius);
            JSONArray list = load(c);
            list.put(o);
            prefs(c).edit().putString(KEY, list.toString()).apply();
            register(c, o);
            JSObject r = new JSObject(); r.put("ok", true); r.put("count", list.length());
            call.resolve(r);
        } catch (Exception e) { call.reject("设置失败：" + e.getMessage()); }
    }

    /** 撤围栏 */
    @PluginMethod public void clear(PluginCall call) {
        try {
            Context c = getContext();
            remove(c, call.getString("taskId", ""));
            JSObject r = new JSObject(); r.put("ok", true);
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod public void status(PluginCall call) {
        Context c = getContext();
        JSObject r = new JSObject();
        r.put("count", load(c).length());
        r.put("granted", hasLoc(c));
        call.resolve(r);
    }

    /* ---------- 静态工具：注册 / 撤销 / 重排 ---------- */

    static void register(Context c, JSONObject o) {
        try {
            LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) return;
            String taskId = o.optString("taskId");
            int requestCode = taskId.hashCode();
            PendingIntent p = Reminders.piRaw(c, requestCode, intent(c, o));
            lm.addProximityAlert(o.getDouble("lat"), o.getDouble("lng"),
                    o.optInt("radius", 300), -1, p);                         // -1 = 不过期
        } catch (Exception ignored) { }
    }

    static void remove(Context c, String taskId) {
        try {
            LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
            JSONArray list = load(c), next = new JSONArray();
            for (int i = 0; i < list.length(); i++) {
                JSONObject o = list.optJSONObject(i);
                if (o == null) continue;
                if (o.optString("taskId").equals(taskId)) {
                    if (lm != null) lm.removeProximityAlert(Reminders.piRaw(c, taskId.hashCode(), intent(c, o)));
                } else next.put(o);
            }
            prefs(c).edit().putString(KEY, next.toString()).apply();
        } catch (Exception ignored) { }
    }

    /** 开机 / 前端启动后把列表里的围栏全部重新登记（幂等：addProximityAlert 同 requestCode 覆盖旧的） */
    static void reschedule(Context c) {
        try {
            JSONArray list = load(c);
            for (int i = 0; i < list.length(); i++) {
                JSONObject o = list.optJSONObject(i);
                if (o != null) register(c, o);
            }
        } catch (Exception ignored) { }
    }

    private static Intent intent(Context c, JSONObject o) {
        return new Intent(c, ProxReceiver.class)
                .putExtra("taskId", o.optString("taskId"))
                .putExtra("title", o.optString("title"))
                .putExtra("body", o.optString("body"));
    }
}

package com.nexus.ring;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 给前端用的悬浮球桥：查 / 申请悬浮窗权限，同步角标和下一步，接收悬浮球点击事件。 */
@CapacitorPlugin(name = "FloatBubble")
public class FloatBubblePlugin extends Plugin {
    private static FloatBubblePlugin inst;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("nexus_bubble", Context.MODE_PRIVATE); }

    @Override public void load() { inst = this; }

    /** 悬浮球被点击：App 已经被拉到前台，通知前端打开录入（retain = 冷启动时前端还没注册监听也不会丢） */
    static void dispatch(String action) {
        if (inst == null) return;
        JSObject o = new JSObject();
        o.put("action", action);
        inst.notifyListeners("action", o, true);
    }

    /** 后台随手记有新结果：让前端（还活着的话）马上导入，提醒立刻排上 */
    static void inboxChanged() {
        if (inst == null) return;
        inst.notifyListeners("inbox", new JSObject(), true);
    }

    /** 指挥台改了云端任务：让前端（还活着的话）马上拉云端同步 + 重排提醒 */
    static void cloudChanged() {
        if (inst == null) return;
        inst.notifyListeners("cloud", new JSObject(), true);
    }

    /** 前端取走收件箱：[{text, at, result?}] */
    @PluginMethod public void takeInbox(PluginCall call) {
        JSObject r = new JSObject();
        try { r.put("items", new com.getcapacitor.JSArray(Inbox.take(getContext()).toString())); }
        catch (Exception e) { r.put("items", new com.getcapacitor.JSArray()); }
        call.resolve(r);
    }

    static boolean enabled(Context c) { return prefs(c).getBoolean("enabled", true) && Settings.canDrawOverlays(c); }

    @PluginMethod public void status(PluginCall call) {
        Context c = getContext();
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        JSObject r = new JSObject();
        r.put("overlay", Settings.canDrawOverlays(c));
        r.put("enabled", prefs(c).getBoolean("enabled", true));
        r.put("batteryOk", pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        call.resolve(r);
    }

    @PluginMethod public void requestOverlay(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getContext().getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    /** 国产 ROM 杀后台很凶：引导用户把 App 加进电池白名单，提醒和悬浮球才稳 */
    @PluginMethod public void requestBattery(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { getContext().startActivity(i); } catch (Exception e) {
            getContext().startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
        call.resolve();
    }

    /** 前端每次刷新数据都调一下：{enabled, badge, next, server, token}（后两个给后台随手记调云端用） */
    @PluginMethod public void configure(PluginCall call) {
        SharedPreferences.Editor e = prefs(getContext()).edit();
        if (call.hasOption("enabled")) e.putBoolean("enabled", Boolean.TRUE.equals(call.getBoolean("enabled")));
        if (call.hasOption("badge")) e.putInt("badge", call.getInt("badge", 0));
        if (call.hasOption("next")) e.putString("next", call.getString("next", ""));
        if (call.hasOption("server")) e.putString("server", call.getString("server", ""));
        if (call.hasOption("token")) e.putString("token", call.getString("token", ""));
        e.apply();
        call.resolve();
    }

    /** 前端把提醒全量交给原生：list=[{id,at,title,body,taskId,kind?,buttons?}] 到点底部弹卡片+通知；
     *  brief=每日晨报文本、briefOn=开关（8 点闹钟），围栏类提醒走 GeoNote 插件 */
    @PluginMethod public void setReminders(PluginCall call) {
        String list = call.hasOption("list") && call.getArray("list") != null ? call.getArray("list").toString() : "[]";
        String brief = call.hasOption("brief") ? call.getString("brief", "") : "";
        boolean briefOn = call.hasOption("briefOn") ? Boolean.TRUE.equals(call.getBoolean("briefOn")) : true;
        Reminders.set(getContext(), list, brief == null ? "" : brief, briefOn);
        call.resolve();
    }
}

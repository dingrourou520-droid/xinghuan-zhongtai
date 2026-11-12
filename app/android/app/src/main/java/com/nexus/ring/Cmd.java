package com.nexus.ring;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;

/**
 * 指挥台通道：悬浮窗的一句话先交给云端判断——新任务 / 指挥现有任务 / 问情况。
 * 新任务由调用方走 Inbox 原登记链路（体验不变）；指挥生成计划预览，用户确认后这里执行；问情况直接把答案带回来。
 */
final class Cmd {
    /** HTTP 出错时带上状态码，悬浮窗按码决定降级（401 = 没登录 → 走普通登记） */
    static class HttpError extends Exception {
        final int status;
        HttpError(int s, String m) { super(m); status = s; }
    }

    private static final String CH = "nexus_cmd";
    private static final Object LOCK = new Object();

    private Cmd() { }

    /** 把一句话交给云端分类。返回 {kind:new|reply|plan, ...} */
    static JSONObject post(Context ctx, String text) throws Exception {
        return http(ctx, "POST", new JSONObject().put("text", text).put("now", localIso()));
    }

    /** 确认执行暂存的计划。返回 {ok, results:[...]} */
    static JSONObject confirm(Context ctx, String planId) throws Exception {
        return http(ctx, "PUT", new JSONObject().put("planId", planId));
    }

    private static JSONObject http(Context ctx, String method, JSONObject body) throws Exception {
        SharedPreferences p = FloatBubblePlugin.prefs(ctx);
        String server = p.getString("server", "http://8.134.60.49:8787").replaceAll("/+$", "");
        HttpURLConnection h = (HttpURLConnection) new URL(server + "/api/command").openConnection();
        h.setConnectTimeout(10000);
        h.setReadTimeout(90000);                          // 带任务清单的 GLM 分类会久一点，放宽
        h.setDoOutput(true);
        h.setRequestMethod(method);
        h.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        h.setRequestProperty("X-App-Token", p.getString("token", ""));
        try (OutputStream o = h.getOutputStream()) { o.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
        int code = h.getResponseCode();
        InputStream in = code < 400 ? h.getInputStream() : h.getErrorStream();
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        if (in != null) try (InputStream s = in) { byte[] b = new byte[8192]; int n; while ((n = s.read(b)) > 0) buf.write(b, 0, n); }
        h.disconnect();
        String s = buf.toString("UTF-8");
        JSONObject j = new JSONObject(s.isEmpty() ? "{}" : s);
        if (code != 200) throw new HttpError(code, j.optString("error", "HTTP " + code));
        return j;
    }

    /** 带本地时区偏移的 ISO 时间（与 Inbox 同一套，后端据此理解「明天」「周五」） */
    private static String localIso() {
        Calendar k = Calendar.getInstance();
        int off = TimeZone.getDefault().getOffset(k.getTimeInMillis()) / 60000;
        return String.format(Locale.US, "%04d-%02d-%02dT%02d:%02d:%02d%s%02d:%02d",
                k.get(Calendar.YEAR), k.get(Calendar.MONTH) + 1, k.get(Calendar.DAY_OF_MONTH),
                k.get(Calendar.HOUR_OF_DAY), k.get(Calendar.MINUTE), k.get(Calendar.SECOND),
                off >= 0 ? "+" : "-", Math.abs(off) / 60, Math.abs(off) % 60);
    }

    /** 执行完在通知栏报结果；点通知打开 App（数据已改云端，前端一拉就同步） */
    static void notifyDone(Context c, JSONArray results) {
        ArrayList<String> lines = new ArrayList<>();
        if (results != null) for (int i = 0; i < results.length(); i++) lines.add(results.optString(i));
        String body = String.join("；", lines);
        notify(c, lines.isEmpty() ? "已确认执行" : "已执行 " + lines.size() + " 项",
                body.length() > 200 ? body.substring(0, 200) + "…" : body);
    }

    static void notifyFail(Context c, String err) {
        notify(c, "执行失败", (err == null || err.isEmpty() ? "未知原因" : err) + "。任务数据没有改动，可以再说一次");
    }

    private static void notify(Context c, String title, String body) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null)
                nm.createNotificationChannel(new NotificationChannel(CH, "指挥台执行结果", NotificationManager.IMPORTANCE_DEFAULT));
            Intent i = new Intent(c, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            PendingIntent pi = PendingIntent.getActivity(c, 2, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            nm.notify(7200 + (int) (System.currentTimeMillis() % 100), new NotificationCompat.Builder(c, CH)
                    .setSmallIcon(R.drawable.ic_stat_ring).setColor(0xFF45E6F5)
                    .setContentTitle(title).setContentText(body)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                    .setAutoCancel(true).setContentIntent(pi).build());
        } catch (SecurityException ignored) { }
    }
}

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
import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 悬浮球随手记的后台通道：把一句话交给云端拆解，结果放进收件箱，前端在后台或下次打开时导入成任务。
 * 云端不通时只存原话，前端导入时再解析（本地规则兜底），保证随时能记。
 */
final class Inbox {
    private static final String CH = "nexus_capture";
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private Inbox() { }

    private static SharedPreferences box(Context c) { return c.getSharedPreferences("nexus_inbox", Context.MODE_PRIVATE); }

    static void submit(Context ctx, String text) {
        final Context c = ctx.getApplicationContext();
        IO.execute(() -> {
            JSONObject res = null;
            String err = "";
            try { res = parse(c, text); } catch (Exception e) { err = e.getMessage() == null ? e.toString() : e.getMessage(); }
            try {
                JSONObject item = new JSONObject().put("text", text).put("at", System.currentTimeMillis());
                if (res != null) item.put("result", res);
                synchronized (Inbox.class) {
                    JSONArray a = new JSONArray(box(c).getString("items", "[]"));
                    a.put(item);
                    box(c).edit().putString("items", a.toString()).apply();
                }
            } catch (Exception ignored) { }
            notifyDone(c, res, err);
            FloatBubblePlugin.inboxChanged();
        });
    }

    /** 取走全部待导入条目（前端调用） */
    static synchronized JSONArray take(Context c) {
        JSONArray a;
        try { a = new JSONArray(box(c).getString("items", "[]")); } catch (Exception e) { a = new JSONArray(); }
        box(c).edit().remove("items").apply();
        return a;
    }

    private static JSONObject parse(Context c, String text) throws Exception {
        SharedPreferences p = FloatBubblePlugin.prefs(c);
        String server = p.getString("server", "http://8.134.60.49:8787").replaceAll("/+$", "");
        HttpURLConnection h = (HttpURLConnection) new URL(server + "/api/parse").openConnection();
        h.setConnectTimeout(10000);
        h.setReadTimeout(60000);
        h.setDoOutput(true);
        h.setRequestMethod("POST");
        h.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        h.setRequestProperty("X-App-Token", p.getString("token", ""));
        byte[] body = new JSONObject().put("text", text).put("now", localIso()).toString().getBytes(StandardCharsets.UTF_8);
        try (OutputStream o = h.getOutputStream()) { o.write(body); }
        int code = h.getResponseCode();
        InputStream in = code < 400 ? h.getInputStream() : h.getErrorStream();
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        if (in != null) try (InputStream s = in) { byte[] b = new byte[8192]; int n; while ((n = s.read(b)) > 0) buf.write(b, 0, n); }
        h.disconnect();
        JSONObject j = new JSONObject(buf.toString("UTF-8").isEmpty() ? "{}" : buf.toString("UTF-8"));
        if (code != 200 || !j.has("tasks")) throw new Exception(j.optString("error", "HTTP " + code));
        return j;
    }

    /** 带本地时区偏移的 ISO 时间，后端据此理解「明天」「周五」 */
    private static String localIso() {
        Calendar k = Calendar.getInstance();
        int off = TimeZone.getDefault().getOffset(k.getTimeInMillis()) / 60000;
        return String.format(Locale.US, "%04d-%02d-%02dT%02d:%02d:%02d%s%02d:%02d",
                k.get(Calendar.YEAR), k.get(Calendar.MONTH) + 1, k.get(Calendar.DAY_OF_MONTH),
                k.get(Calendar.HOUR_OF_DAY), k.get(Calendar.MINUTE), k.get(Calendar.SECOND),
                off >= 0 ? "+" : "-", Math.abs(off) / 60, Math.abs(off) % 60);
    }

    private static void notifyDone(Context c, JSONObject res, String err) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null)
            nm.createNotificationChannel(new NotificationChannel(CH, "随手记结果", NotificationManager.IMPORTANCE_DEFAULT));
        String title, body;
        if (res != null) {
            JSONArray ts = res.optJSONArray("tasks");
            JSONObject t = ts != null && ts.length() > 0 ? ts.optJSONObject(0) : null;
            title = "已录入：" + (t == null ? "新任务" : t.optString("title", "新任务")) + (ts != null && ts.length() > 1 ? " 等 " + ts.length() + " 项" : "");
            body = "AI 已拆解好工作流，点开查看，提醒会自动排上";
        } else {
            title = "已记下，稍后自动拆解";
            body = "云端暂时连不上（" + err + "），打开 App 时会自动整理成任务";
        }
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent pi = PendingIntent.getActivity(c, 1, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        try {
            nm.notify(7100 + (int) (System.currentTimeMillis() % 100), new NotificationCompat.Builder(c, CH)
                    .setSmallIcon(R.drawable.ic_stat_ring).setColor(0xFF45E6F5)
                    .setContentTitle(title).setContentText(body)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                    .setAutoCancel(true).setContentIntent(pi).build());
        } catch (SecurityException ignored) { }      // 没给通知权限就算了，任务照样进收件箱
    }
}

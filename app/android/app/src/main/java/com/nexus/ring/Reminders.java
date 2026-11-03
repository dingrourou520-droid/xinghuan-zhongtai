package com.nexus.ring;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 任务提醒的本地排程：精确闹钟到点由 {@link ReminderReceiver} 弹底部卡片 + 发通知。
 * 列表存 SharedPreferences（重启后 {@link BootReceiver} 重排）；前端每次数据变化都全量重设一次。
 */
final class Reminders {
    private static final String KEY = "reminders_v1";

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("nexus_bubble", Context.MODE_PRIVATE); }

    private static JSONArray load(Context c) {
        try { return new JSONArray(prefs(c).getString(KEY, "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    /** list: [{id, at, title, body, taskId}]，at 为毫秒时间戳；过去的自动丢弃 */
    static void set(Context c, String json) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        JSONArray old = load(c);
        for (int i = 0; i < old.length(); i++) {                       // 旧的闹钟全撤掉，避免重复提醒
            try {
                JSONObject o = old.getJSONObject(i);
                am.cancel(pi(c, o.getInt("id"), o.getLong("at"), o.optString("title"), o.optString("body"), o.optString("taskId")));
            } catch (Exception ignored) { }
        }
        JSONArray next = new JSONArray();
        long now = System.currentTimeMillis();
        try {
            JSONArray a = new JSONArray(json);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                long at = o.getLong("at");
                if (at <= now) continue;
                next.put(o);
                PendingIntent p = pi(c, o.getInt("id"), at, o.optString("title"), o.optString("body"), o.optString("taskId"));
                boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
                if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, p);
                else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, p);   // 没给精确闹钟权限就退化为非精确
            }
        } catch (Exception ignored) { }
        prefs(c).edit().putString(KEY, next.toString()).apply();
    }

    /** 开机后重排 */
    static void reschedule(Context c) { set(c, load(c).toString()); }

    private static PendingIntent pi(Context c, int id, long at, String title, String body, String taskId) {
        Intent i = new Intent(c, ReminderReceiver.class)
                .putExtra("id", id).putExtra("at", at)
                .putExtra("title", title == null ? "" : title)
                .putExtra("body", body == null ? "" : body)
                .putExtra("taskId", taskId == null ? "" : taskId);
        return PendingIntent.getBroadcast(c, id, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}

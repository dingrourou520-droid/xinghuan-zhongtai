package com.nexus.ring;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;

/**
 * 任务提醒的本地排程：精确闹钟到点由 {@link ReminderReceiver} 弹底部卡片 + 发通知。
 * 列表存 SharedPreferences（重启后 {@link BootReceiver} 重排）；前端每次数据变化都全量重设一次。
 * 三种闹钟：普通步骤提醒 / 逾期追问（kind=nag，带三个按钮）/ 每日晨报（每天 8 点的今日汇总）。
 */
final class Reminders {
    private static final String KEY = "reminders_v1";
    private static final int BRIEF_ID = 2000000001;              // 普通提醒 id 都在 [1, 2e9) 内，用 2e9+1 隔开
    private static final String BRIEF_KEY = "brief_text", BRIEF_ON_KEY = "brief_on";

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("nexus_bubble", Context.MODE_PRIVATE); }

    private static JSONArray load(Context c) {
        try { return new JSONArray(prefs(c).getString(KEY, "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    /** list: [{id, at, title, body, taskId, kind?, buttons?}]，at 为毫秒时间戳；过去的自动丢弃 */
    static void set(Context c, String json, String brief, boolean briefOn) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        JSONArray old = load(c);
        for (int i = 0; i < old.length(); i++) {                       // 旧的闹钟全撤掉，避免重复提醒
            try { am.cancel(pi(c, old.getJSONObject(i))); } catch (Exception ignored) { }
        }
        JSONArray next = new JSONArray();
        long now = System.currentTimeMillis();
        try {
            JSONArray a = new JSONArray(json);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                if (o.getLong("at") <= now) continue;
                next.put(o);
                boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
                PendingIntent p = pi(c, o);
                if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, o.getLong("at"), p);
                else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, o.getLong("at"), p);   // 没给精确闹钟权限就退化为非精确
            }
        } catch (Exception ignored) { }
        prefs(c).edit().putString(KEY, next.toString())
                .putString(BRIEF_KEY, brief == null ? "" : brief).putBoolean(BRIEF_ON_KEY, briefOn).apply();
        if (briefOn) scheduleBrief(c, false);                          // 今天 8 点还没过排今天，过了排明天
        else cancelBrief(c);
    }

    /** 每天 8 点的晨报闹钟；nextOnly=true 排明天的（晨报刚触发后） */
    static void scheduleBrief(Context c, boolean nextOnly) {
        try {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            Calendar cal = Calendar.getInstance();
            cal.set(Calendar.HOUR_OF_DAY, 8); cal.set(Calendar.MINUTE, 0); cal.set(Calendar.SECOND, 0); cal.set(Calendar.MILLISECOND, 0);
            if (nextOnly || cal.getTimeInMillis() <= System.currentTimeMillis()) cal.add(Calendar.DAY_OF_YEAR, 1);
            boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
            if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cal.getTimeInMillis(), briefPi(c));
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cal.getTimeInMillis(), briefPi(c));
        } catch (Exception ignored) { }
    }

    static void cancelBrief(Context c) {
        try { AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE); if (am != null) am.cancel(briefPi(c)); } catch (Exception ignored) { }
    }

    private static PendingIntent briefPi(Context c) {
        Intent i = new Intent(c, ReminderReceiver.class).putExtra("kind", "brief");
        return PendingIntent.getBroadcast(c, BRIEF_ID, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 开机后重排（含晨报；围栏由 {@link GeoNote} 自己重排） */
    static void reschedule(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        JSONArray list = load(c);
        long now = System.currentTimeMillis();
        try {
            for (int i = 0; i < list.length(); i++) {
                JSONObject o = list.getJSONObject(i);
                long at = o.getLong("at");
                if (at <= now) continue;
                boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
                PendingIntent p = pi(c, o);
                if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, p);
                else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, p);
            }
        } catch (Exception ignored) { }
        if (prefs(c).getBoolean(BRIEF_ON_KEY, true)) scheduleBrief(c, false);
        else cancelBrief(c);
    }

    /** 闹钟的 PendingIntent：extras 全带上，Receiver 那边只靠 intent 数据渲染 */
    private static PendingIntent pi(Context c, JSONObject o) {
        Intent i = new Intent(c, ReminderReceiver.class)
                .putExtra("id", o.optInt("id"))
                .putExtra("title", o.optString("title"))
                .putExtra("body", o.optString("body"))
                .putExtra("taskId", o.optString("taskId"));
        if (o.has("kind")) i.putExtra("kind", o.optString("kind"));
        if (o.has("buttons")) i.putExtra("buttons", o.optJSONArray("buttons") != null ? o.optJSONArray("buttons").toString() : o.optString("buttons"));
        return PendingIntent.getBroadcast(c, o.optInt("id"), i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 给 GeoNote 撤围栏用：按原 requestCode + Intent 构造等价的 PendingIntent */
    static PendingIntent piRaw(Context c, int requestCode, Intent i) {
        return PendingIntent.getBroadcast(c, requestCode, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}

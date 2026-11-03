package com.nexus.ring;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;

/** 提醒的通知兜底：底部卡片只在悬浮窗权限可用时弹，通知永远都发一条（下拉还能看到、点了直达任务） */
final class ReminderNotify {
    static final String CH = "nexus_remind";

    static void post(Context c, String title, String body, String taskId) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null)
                nm.createNotificationChannel(new NotificationChannel(CH, "任务提醒", NotificationManager.IMPORTANCE_HIGH));
            Intent open = new Intent(c, MainActivity.class)
                    .putExtra(BubbleService.EXTRA_ACTION, "openTask:" + (taskId == null ? "" : taskId))
                    .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent p = PendingIntent.getActivity(c,
                    (title == null ? "" : title).hashCode() & 0x7fffffff, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            int id = 7200 + ((body == null ? "" : body).hashCode() & 0x7fffffff) % 100000;
            nm.notify(id, new NotificationCompat.Builder(c, CH)
                    .setSmallIcon(R.drawable.ic_stat_ring)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                    .setContentIntent(p)
                    .setAutoCancel(true)
                    .setCategory(NotificationCompat.CATEGORY_REMINDER)
                    .build());
        } catch (Exception ignored) { }
    }
}

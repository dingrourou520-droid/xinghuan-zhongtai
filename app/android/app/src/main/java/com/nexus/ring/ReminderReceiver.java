package com.nexus.ring;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 提醒闹钟到点：底部弹卡片（有悬浮窗权限时）+ 状态栏通知兜底 */
public class ReminderReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        String title = i.getStringExtra("title"), body = i.getStringExtra("body"), taskId = i.getStringExtra("taskId");
        ReminderPopup.show(c.getApplicationContext(), title, body, taskId);
        ReminderNotify.post(c.getApplicationContext(), title, body, taskId);
    }
}

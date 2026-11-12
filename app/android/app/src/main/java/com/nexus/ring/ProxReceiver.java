package com.nexus.ring;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;


/** 到达围栏范围：弹底部卡片 + 通知兜底，然后把围栏撤掉（一次性，不反复打扰） */
public class ProxReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        try {
            boolean entering = i.getBooleanExtra("entering", false);   // addProximityAlert 进出广播的 extra key
            if (!entering) return;
            Context app = c.getApplicationContext();
            String taskId = i.getStringExtra("taskId"), title = i.getStringExtra("title"), body = i.getStringExtra("body");
            String t = "📍 " + (title == null || title.isEmpty() ? "到地方了" : title);
            String b = (body == null || body.isEmpty() ? "就是约好的这个地方，别忘了" : body);
            ReminderPopup.show(app, t, b, taskId, null);
            ReminderNotify.post(app, t, b, taskId);
            GeoNote.remove(app, taskId);                       // 一次性：触发完撤围栏
        } catch (Exception ignored) { }
    }
}

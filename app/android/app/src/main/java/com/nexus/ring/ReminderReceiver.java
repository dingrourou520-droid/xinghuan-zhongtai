package com.nexus.ring;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import android.content.SharedPreferences;

/** 提醒闹钟到点：底部弹卡片（有悬浮窗权限时）+ 状态栏通知兜底。三类：
 *  普通：弹「任务提醒」卡片；逾期追问（kind=nag）：卡片带「完成了 / 改天 / 不办了」三按钮；
 *  晨报（kind=brief）：每天 8 点的今日汇总，触发后排明天的。 */
public class ReminderReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        Context app = c.getApplicationContext();
        String kind = i.getStringExtra("kind");
        if ("brief".equals(kind)) {
            SharedPreferences p = app.getSharedPreferences("nexus_bubble", Context.MODE_PRIVATE);
            String brief = p.getString("brief_text", "");
            if (p.getBoolean("brief_on", true) && !brief.isEmpty()) {
                String today = new java.text.SimpleDateFormat("M月d日 EEEE", java.util.Locale.CHINA).format(new java.util.Date());
                ReminderPopup.show(app, "☀ 晨报 · " + today, brief, null, null);
                ReminderNotify.post(app, "星环晨报 · " + today, brief, null);
            }
            Reminders.scheduleBrief(app, true);               // 触发完排明天的
            return;
        }
        String title = i.getStringExtra("title"), body = i.getStringExtra("body"), taskId = i.getStringExtra("taskId");
        String buttons = i.getStringExtra("buttons");          // 逾期追问才有：[{label,act}]
        ReminderPopup.show(app, title, body, taskId, buttons);
        ReminderNotify.post(app, title, body, taskId);
    }
}

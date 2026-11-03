package com.nexus.ring;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 开机后把 SharedPreferences 里存着的提醒重排回去 */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        String a = i == null ? null : i.getAction();
        if (a != null && a.endsWith("BOOT_COMPLETED")) Reminders.reschedule(c.getApplicationContext());
    }
}

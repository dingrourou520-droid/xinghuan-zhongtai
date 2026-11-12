package com.nexus.ring;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(FloatBubblePlugin.class);
        registerPlugin(UpdaterPlugin.class);
        registerPlugin(LongSpeechPlugin.class);
        registerPlugin(GeoNote.class);
        super.onCreate(savedInstanceState);
        handle(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handle(intent);
    }

    private void handle(Intent i) {
        String a = i == null ? null : i.getStringExtra(BubbleService.EXTRA_ACTION);
        if (a != null) { i.removeExtra(BubbleService.EXTRA_ACTION); FloatBubblePlugin.dispatch(a); }
    }

    /** 回到 App：收起悬浮球 */
    @Override public void onResume() {
        super.onResume();
        UpdaterPlugin.installing = false;
        stopService(new Intent(this, BubbleService.class));
    }

    /** 离开 App：变成悬浮球。在 onPause（仍算前台）里启动前台服务，避开 Android 12+ 的后台启动限制 */
    @Override public void onPause() {
        super.onPause();
        if (!FloatBubblePlugin.enabled(this) || isFinishing() || UpdaterPlugin.installing) return;
        Intent s = new Intent(this, BubbleService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(s); else startService(s);
        } catch (Exception ignored) { }
    }
}

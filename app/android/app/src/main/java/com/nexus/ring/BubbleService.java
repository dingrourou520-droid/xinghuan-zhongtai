package com.nexus.ring;

import android.animation.ValueAnimator;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.PixelFormat;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.view.WindowManager;

import androidx.core.app.NotificationCompat;

/**
 * App 退到后台时显示的系统级悬浮球（前台服务保活）。
 * 单击 = 弹出「随手记」小窗（不打开主界面）；长按 = 小窗里直接开始语音；拖动 = 移动，松手自动吸边。
 */
public class BubbleService extends Service {
    static final String EXTRA_ACTION = "nexus_action";
    private static final String CH = "nexus_bubble";
    private static final int NOTIF_ID = 7001;
    private static final long SHOW_DELAY = 350;               // 弹权限框等短暂 onPause 时不闪一下

    private WindowManager wm;
    private BubbleView view;
    private WindowManager.LayoutParams lp;
    private final Handler h = new Handler(Looper.getMainLooper());
    private final Runnable show = this::addBubble;
    private QuickCapture cap;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        SharedPreferences p = FloatBubblePlugin.prefs(this);
        Notification n = buildNotification(p.getString("next", ""), p.getInt("badge", 0));
        if (Build.VERSION.SDK_INT >= 34) {
            int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE;
            // 悬浮球小窗里的语音识别算后台用麦：带上 microphone 类型，否则识别服务报 ERROR_INSUFFICIENT_PERMISSIONS(9)
            // 但服务被系统在「真后台」重启时带 microphone 类型会抛 SecurityException（v0.2.1 球消失的原因）→ 逐级降级
            // location 类型：悬浮球活着时 App 有后台定位权 → 地理围栏（到这附近提醒）在后台也能触发
            boolean mic = checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED;
            if (mic) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            if (checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED)
                type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
            try {
                startForeground(NOTIF_ID, n, type);
            } catch (Exception e) {
                try { startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE); } catch (Exception e2) { startForeground(NOTIF_ID, n); }
            }
        }
        else startForeground(NOTIF_ID, n);
        if (view == null) { h.removeCallbacks(show); h.postDelayed(show, SHOW_DELAY); }
        else {
            view.setBadge(p.getInt("badge", 0));
            /* 自愈：随手记小窗异常崩掉时球被留在 INVISIBLE，服务还活着就再也看不到 → 每次启动检查恢复 */
            if (view.getVisibility() != android.view.View.VISIBLE && (cap == null || !cap.isOpen()))
                view.setVisibility(android.view.View.VISIBLE);
        }
        return START_STICKY;                                    // 清理后台杀掉进程后，系统自动重启服务，球回来
    }

    /** 划掉任务卡片 / 一键清理：部分 ROM 连 STICKY 都不给重启，主动排个闹钟拉起自己 */
    @Override public void onTaskRemoved(Intent rootIntent) {
        try {
            PendingIntent p = PendingIntent.getService(this, 8001, new Intent(this, BubbleService.class),
                    PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE);
            AlarmManager am = (AlarmManager) getSystemService(ALARM_SERVICE);
            if (am != null) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + 1500, p);
        } catch (Exception ignored) { }
        super.onTaskRemoved(rootIntent);
    }

    private void addBubble() {
        if (view != null) return;
        /* 悬浮窗权限被系统/清理工具收走：不再无声失败，发一条点得开设置的通知告诉用户为什么球没了 */
        if (!Settings.canDrawOverlays(this)) { warnOverlay(); return; }
        try {
            wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
            DisplayMetrics dm = getResources().getDisplayMetrics();
            int size = Math.round(64 * dm.density);
            SharedPreferences p = FloatBubblePlugin.prefs(this);
            int maxX = dm.widthPixels - size, maxY = dm.heightPixels - size;
            lp = new WindowManager.LayoutParams(size, size,
                    Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.TOP | Gravity.START;
            /* 存的坐标可能因为换分辨率/旋转超出屏幕（球在屏幕外看不到）：钳回屏幕内 */
            lp.x = Math.max(0, Math.min(maxX, p.getInt("x", maxX)));
            lp.y = Math.max(0, Math.min(maxY, p.getInt("y", (int) (dm.heightPixels * .55f))));
            view = new BubbleView(this);
            view.setBadge(p.getInt("badge", 0));
            view.setOnTouchListener(new Drag(size, dm));
            wm.addView(view, lp);
        } catch (Exception e) {                                 // addView 偶发失败（刚切桌面等）：清干净，3 秒后重试
            if (view != null) { try { wm.removeView(view); } catch (Exception ignored) { } }
            view = null;
            h.postDelayed(show, 3000);
        }
    }

    private boolean warned;
    private void warnOverlay() {
        if (warned) return; warned = true;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            String ch = "nexus_bubble_warn";
            if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(ch) == null) {
                NotificationChannel c = new NotificationChannel(ch, "悬浮球异常", NotificationManager.IMPORTANCE_HIGH);
                c.setDescription("悬浮球没显示的原因与修复入口");
                nm.createNotificationChannel(c);
            }
            Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, android.net.Uri.parse("package:" + getPackageName()));
            PendingIntent pi = PendingIntent.getActivity(this, 1, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification n = new NotificationCompat.Builder(this, Build.VERSION.SDK_INT >= 26 ? ch : CH)
                    .setSmallIcon(R.drawable.ic_stat_ring)
                    .setContentTitle("星环悬浮球没显示")
                    .setContentText("缺少「显示在其他应用上层」权限（可能被系统清理时收走）。点这里重新开启")
                    .setColor(0xFFFF4D5E)
                    .setContentIntent(pi)
                    .setAutoCancel(true)
                    .build();
            nm.notify(NOTIF_ID + 1, n);
        } catch (Exception ignored) { }
    }

    /** 拖动 / 单击 / 长按 */
    private class Drag implements android.view.View.OnTouchListener {
        final int size, slop; final DisplayMetrics dm;
        float sx, sy; int ox, oy; boolean moved, longFired;
        final Runnable longPress = () -> { if (!moved) { longFired = true; view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS); capture(true); } };
        Drag(int size, DisplayMetrics dm) { this.size = size; this.dm = dm; slop = ViewConfiguration.get(BubbleService.this).getScaledTouchSlop(); }

        @Override public boolean onTouch(android.view.View v, MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    sx = e.getRawX(); sy = e.getRawY(); ox = lp.x; oy = lp.y; moved = false; longFired = false;
                    h.postDelayed(longPress, ViewConfiguration.getLongPressTimeout());
                    return true;
                case MotionEvent.ACTION_MOVE:
                    float dx = e.getRawX() - sx, dy = e.getRawY() - sy;
                    if (!moved && Math.hypot(dx, dy) > slop) { moved = true; h.removeCallbacks(longPress); }
                    if (moved) { lp.x = ox + (int) dx; lp.y = Math.max(0, Math.min(dm.heightPixels - size, oy + (int) dy)); wm.updateViewLayout(view, lp); }
                    return true;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    h.removeCallbacks(longPress);
                    if (moved) snap(size, dm);
                    else if (!longFired && e.getActionMasked() == MotionEvent.ACTION_UP) capture(false);
                    return true;
            }
            return false;
        }
    }

    private void snap(int size, DisplayMetrics dm) {
        int target = lp.x + size / 2 < dm.widthPixels / 2 ? 0 : dm.widthPixels - size;
        ValueAnimator a = ValueAnimator.ofInt(lp.x, target);
        a.setDuration(220);
        a.addUpdateListener(an -> { if (view == null) return; lp.x = (int) an.getAnimatedValue(); wm.updateViewLayout(view, lp); });
        a.start();
        FloatBubblePlugin.prefs(this).edit().putInt("x", target).putInt("y", lp.y).apply();
    }

    /** 弹出随手记小窗：悬浮球先藏起来，小窗关掉再出现 */
    private void capture(boolean voice) {
        if (cap == null) cap = new QuickCapture(this, wm, () -> { if (view != null) view.setVisibility(android.view.View.VISIBLE); });
        if (cap.isOpen()) return;
        view.setVisibility(android.view.View.INVISIBLE);
        try { cap.open(voice); }
        catch (Exception e) { view.setVisibility(android.view.View.VISIBLE); }   // 小窗没弹成：球别跟着消失
    }

    private Notification buildNotification(String next, int badge) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null) {
            NotificationChannel c = new NotificationChannel(CH, "悬浮球", NotificationManager.IMPORTANCE_LOW);
            c.setDescription("App 在后台时保持星环悬浮球");
            c.setShowBadge(false);
            nm.createNotificationChannel(c);
        }
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent pi = PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, CH)
                .setSmallIcon(R.drawable.ic_stat_ring)
                .setContentTitle(badge > 0 ? "今日还有 " + badge + " 个节点" : "星环中台")
                .setContentText(next.isEmpty() ? "点悬浮球随手记一件事" : "下一步：" + next)
                .setColor(0xFF45E6F5)
                .setOngoing(true)
                .setContentIntent(pi)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    @Override public void onDestroy() {
        h.removeCallbacks(show);
        if (cap != null && cap.isOpen()) cap.close();
        if (view != null && wm != null) { try { wm.removeView(view); } catch (Exception ignored) {} }
        view = null;
        super.onDestroy();
    }
}

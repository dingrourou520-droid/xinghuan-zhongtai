package com.nexus.ring;

import android.animation.ObjectAnimator;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;

/**
 * 提醒的屏幕底部弹出卡片：盖在任何 App 上，从底下滑上来，15 秒自动消失。
 * 点卡片 = 打开 App 直达该任务；点「知道了」= 只关掉。
 * 逾期追问（actions 非空）：卡片上多排按钮（完成了 / 改天 / 不办了），点了带着动作串打开 App 由前端处理。
 */
final class ReminderPopup {
    private static final int BG = 0xF20A111E, LINE = 0x5545E6F5, CYAN = 0xFF45E6F5, DIM = 0xFF8A97AD, RED = 0xFFFF4D5E;

    private static LinearLayout wrap;                              // 同一时刻只留一张，新的顶掉旧的
    private static final Handler h = new Handler(Looper.getMainLooper());
    private static final Runnable hide = ReminderPopup::dismiss;

    static void show(Context c, String title, String body, String taskId) { show(c, title, body, taskId, null); }

    static void show(Context c, String title, String body, String taskId, String actionsJson) {
        if (!Settings.canDrawOverlays(c)) return;                  // 没悬浮窗权限就只走通知
        try {
            dismiss();                                             // 顶掉上一张
            WindowManager wm = (WindowManager) c.getSystemService(Context.WINDOW_SERVICE);
            if (wm == null) return;
            int dp = Math.round(c.getResources().getDisplayMetrics().density);

            GradientDrawable bg = new GradientDrawable();
            bg.setColor(BG); bg.setCornerRadius(16 * dp); bg.setStroke(dp, LINE);

            LinearLayout card = new LinearLayout(c);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding(18 * dp, 14 * dp, 18 * dp, 14 * dp);
            card.setBackground(bg);
            card.setClickable(true);
            card.setOnClickListener(v -> {                         // 点卡片：打开 App 直达任务
                dismiss();
                Intent i = new Intent(c, MainActivity.class)
                        .putExtra(BubbleService.EXTRA_ACTION, "openTask:" + (taskId == null ? "" : taskId))
                        .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                try { c.startActivity(i); } catch (Exception ignored) { }
            });

            TextView k = new TextView(c);
            k.setText("⏰ 任务提醒 · 星环中台");
            k.setTextColor(CYAN); k.setTextSize(12);
            card.addView(k);

            TextView t = new TextView(c);
            t.setText(title == null ? "" : title);
            t.setTextColor(Color.WHITE); t.setTextSize(15);
            LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(-1, -2);
            tp.topMargin = 6 * dp;
            card.addView(t, tp);

            TextView b = new TextView(c);
            b.setText(body == null ? "" : body);
            b.setTextColor(DIM); b.setTextSize(12);
            LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(-1, -2);
            bp.topMargin = 4 * dp;
            card.addView(b, bp);

            /* 逾期追问的动作按钮排 */
            JSONArray acts = null;
            if (actionsJson != null && !actionsJson.isEmpty()) { try { acts = new JSONArray(actionsJson); } catch (Exception ignored) { } }
            if (acts != null && acts.length() > 0) {
                LinearLayout row = new LinearLayout(c);
                row.setOrientation(LinearLayout.HORIZONTAL);
                LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-1, -2);
                rp.topMargin = 10 * dp;
                for (int i = 0; i < acts.length(); i++) {
                    final String label = acts.optJSONObject(i) == null ? "" : acts.optJSONObject(i).optString("label");
                    final String act = acts.optJSONObject(i) == null ? "" : acts.optJSONObject(i).optString("act");
                    if (label.isEmpty()) continue;
                    TextView btn = new TextView(c);
                    btn.setText(label); btn.setTextSize(13);
                    boolean danger = label.contains("不办");
                    btn.setTextColor(danger ? RED : CYAN);
                    btn.setPadding(14 * dp, 8 * dp, 14 * dp, 8 * dp);
                    btn.setGravity(Gravity.CENTER);
                    GradientDrawable bb = new GradientDrawable();
                    bb.setColor(0x00000000); bb.setCornerRadius(8 * dp); bb.setStroke(dp, danger ? (int)RED : LINE);
                    btn.setBackground(bb);
                    btn.setOnClickListener(v -> {
                        dismiss();
                        Intent x = new Intent(c, MainActivity.class)
                                .putExtra(BubbleService.EXTRA_ACTION, act)
                                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                        try { c.startActivity(x); } catch (Exception ignored) { }
                    });
                    LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(0, -2, 1);
                    if (i > 0) blp.leftMargin = 8 * dp;
                    row.addView(btn, blp);
                }
                card.addView(row, rp);
            }

            TextView ok = new TextView(c);
            ok.setText(acts != null ? "稍后再说" : "知道了");
            ok.setTextColor(DIM); ok.setTextSize(13); ok.setPadding(0, 10 * dp, 0, 0);
            ok.setOnClickListener(v -> dismiss());
            card.addView(ok);

            wrap = new LinearLayout(c);                            // 外壳负责左右留边，也是移除窗口用的根视图
            wrap.setOrientation(LinearLayout.VERTICAL);
            wrap.setPadding(12 * dp, 0, 12 * dp, 24 * dp);
            wrap.addView(card, new LinearLayout.LayoutParams(-1, -2));

            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(-1, -2,
                    Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
            lp.gravity = Gravity.BOTTOM;
            wm.addView(wrap, lp);

            card.setTranslationY(280 * dp);                        // 从屏幕底滑上来
            ObjectAnimator.ofFloat(card, "translationY", 280 * dp, 0).setDuration(260).start();

            h.postDelayed(hide, acts != null ? 60000 : 15000);     // 追问卡片留 1 分钟，普通 15 秒
        } catch (Exception ignored) { }
    }

    static void dismiss() {
        h.removeCallbacks(hide);
        LinearLayout w = wrap;
        wrap = null;
        if (w == null) return;
        try {
            WindowManager wm = (WindowManager) w.getContext().getSystemService(Context.WINDOW_SERVICE);
            if (wm != null) wm.removeView(w);
        } catch (Exception ignored) { }
    }
}

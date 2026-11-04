package com.nexus.ring;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;

/**
 * 悬浮球点开的「随手记」小窗：只有输入框 + 语音 + 取消 / 确认，盖在任何 App 上面。
 * 确认后交给 {@link Inbox} 后台拆解，不打开主界面。
 */
final class QuickCapture {
    private static final int BG = 0xF20A111E, LINE = 0x5545E6F5, CYAN = 0xFF45E6F5, DIM = 0xFF8A97AD, RED = 0xFFFF4D5E;

    private final Context c;
    private final WindowManager wm;
    private final Runnable onClose;
    private FrameLayout root;
    private EditText input;
    private TextView hint, mic;
    private Dictate dictate;                                         // 连续听写会话

    QuickCapture(Context c, WindowManager wm, Runnable onClose) { this.c = c; this.wm = wm; this.onClose = onClose; }

    boolean isOpen() { return root != null; }

    private int dp(float v) { return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics())); }

    private GradientDrawable box(int fill, int stroke, float r) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill); g.setCornerRadius(dp(r)); g.setStroke(dp(1), stroke);
        return g;
    }

    private TextView button(String label, int color, boolean primary) {
        TextView b = new TextView(c);
        b.setText(label); b.setTextColor(primary ? 0xFF04060B : color); b.setTextSize(15); b.setGravity(Gravity.CENTER);
        b.setPadding(dp(16), dp(10), dp(16), dp(10));
        b.setBackground(box(primary ? color : 0x00000000, primary ? color : LINE, 8));
        return b;
    }

    void open(boolean voice) {
        if (root != null) return;
        root = new FrameLayout(c) {
            @Override public boolean dispatchKeyEvent(KeyEvent e) {
                if (e.getKeyCode() == KeyEvent.KEYCODE_BACK && e.getAction() == KeyEvent.ACTION_UP) { close(); return true; }
                return super.dispatchKeyEvent(e);
            }
        };
        root.setBackgroundColor(0x99000000);
        root.setOnClickListener(v -> close());                      // 点空白处 = 取消

        LinearLayout card = new LinearLayout(c);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(18), dp(16), dp(18), dp(14));
        card.setBackground(box(BG, LINE, 14));
        card.setClickable(true);                                    // 卡片上的点击不穿透到背景

        TextView title = new TextView(c);
        title.setText("随手记 · 星环中台");
        title.setTextColor(CYAN); title.setTextSize(13); title.setLetterSpacing(.12f);
        card.addView(title);

        input = new EditText(c);
        input.setHint("说一件事：时间、人、地点、要准备的…\nAI 会在后台拆成任务和提醒");
        input.setHintTextColor(0xFF56637A); input.setTextColor(Color.WHITE); input.setTextSize(16);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        input.setMinLines(3); input.setMaxLines(7); input.setGravity(Gravity.TOP | Gravity.START);
        input.setPadding(dp(12), dp(10), dp(12), dp(10));
        input.setBackground(box(0xFF050A14, LINE, 8));
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(-1, -2);
        ilp.topMargin = dp(10);
        card.addView(input, ilp);

        hint = new TextView(c);
        hint.setTextColor(DIM); hint.setTextSize(12);
        hint.setText("确认后在后台拆解，完成会在通知栏告诉你");
        LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(-1, -2);
        hlp.topMargin = dp(8);
        card.addView(hint, hlp);

        LinearLayout row = new LinearLayout(c);
        row.setGravity(Gravity.CENTER_VERTICAL);
        mic = button("● 语音", CYAN, false);
        mic.setOnClickListener(v -> toggleVoice());
        View gap = new View(c);
        TextView cancel = button("取消", DIM, false);
        cancel.setOnClickListener(v -> close());
        TextView ok = button("确认", CYAN, true);
        ok.setOnClickListener(v -> submit());
        row.addView(mic);
        row.addView(gap, new LinearLayout.LayoutParams(0, 1, 1));
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(-2, -2);
        clp.rightMargin = dp(10);
        row.addView(cancel, clp);
        row.addView(ok);
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(-1, -2);
        rlp.topMargin = dp(12);
        card.addView(row, rlp);

        FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(-1, -2, Gravity.TOP);
        cardLp.setMargins(dp(14), dp(90), dp(14), 0);
        root.addView(card, cardLp);

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(-1, -1,
                Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT);
        lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;
        wm.addView(root, lp);

        if (voice) root.post(this::toggleVoice);
        else input.postDelayed(() -> {
            if (input == null) return;
            input.requestFocus();
            ((InputMethodManager) c.getSystemService(Context.INPUT_METHOD_SERVICE)).showSoftInput(input, InputMethodManager.SHOW_IMPLICIT);
        }, 150);
    }

    private void submit() {
        String text = input.getText().toString().trim();
        if (text.isEmpty()) { hint.setText("先说点什么，再点确认"); hint.setTextColor(RED); return; }
        close();
        /* 自动打开 App 在前台拆解：能看到录入动画和结果；拉不起 App（极端 ROM）才退回后台解析 */
        try {
            Intent i = new Intent(c, MainActivity.class)
                    .putExtra(BubbleService.EXTRA_ACTION, "quick:" + text)
                    .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            c.startActivity(i);
            Toast.makeText(c, "已打开星环，正在拆解任务", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Inbox.submit(c, text);
            Toast.makeText(c, "已交给 AI 在后台拆解，完成会在通知栏告诉你", Toast.LENGTH_SHORT).show();
        }
    }

    /** 系统语音识别：连续听写，说久了不断；再点一次停止 */
    private void toggleVoice() {
        if (dictate != null && dictate.isRunning()) { dictate.stop(); return; }
        if (c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            hint.setText("还没有麦克风权限：先在 App 里用一次语音，或用输入法自带的语音键"); hint.setTextColor(RED); return;
        }
        dictate = new Dictate(c);
        dictate.start(new Dictate.Cb() {
            @Override public void onText(String text) {
                if (input != null) { input.setText(text); input.setSelection(input.length()); }
            }
            @Override public void onState(String s, boolean err) {
                if (hint != null && !s.isEmpty()) { hint.setText(s); hint.setTextColor(err ? RED : CYAN); }
            }
            @Override public void onEnd(String text, String err) {
                mic.setText("● 语音"); mic.setTextColor(CYAN);
                if (hint == null) return;
                if (err != null) { hint.setText(err + "，可以直接打字或再点「语音」"); hint.setTextColor(RED); }
                else if (!text.trim().isEmpty()) { hint.setText("识别完成，可以修改后点确认"); hint.setTextColor(DIM); }
                else hint.setText("没听清，再点「语音」试一次");
            }
        }, input.getText().toString());
        mic.setText("■ 停止"); mic.setTextColor(RED);
    }

    private void say(String s, int color) { if (hint != null) { hint.setText(s); hint.setTextColor(color); } }

    void close() {
        if (dictate != null) { dictate.destroy(); dictate = null; }
        if (mic != null) { mic.setText("● 语音"); mic.setTextColor(CYAN); }
        if (root != null) { try { wm.removeView(root); } catch (Exception ignored) { } }
        root = null; input = null; hint = null; mic = null;
        onClose.run();
    }
}

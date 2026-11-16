package com.nexus.ring;

import android.Manifest;
import android.content.Context;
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

import org.json.JSONObject;

import java.util.ArrayList;

/**
 * 悬浮球点开的指挥台小窗：输入框 + 语音 + 取消 / 确认，盖在任何 App 上面。
 * 提交先经 {@link Cmd} 判断：新任务走 {@link Inbox} 原登记链路（体验不变）；
 * 指挥现有任务（推迟/完成/取消）就地亮计划、确认才执行；问情况直接在窗里答。
 */
final class QuickCapture {
    private static final int BG = 0xF50B111D, LINE = 0x3D5FE3EF, CYAN = 0xFF5FE3EF, DIM = 0xFF8E99AD, RED = 0xFFFF6B78;   // 与 App 设计系统 v2 同色

    private final Context c;
    private final WindowManager wm;
    private final Runnable onClose;
    private FrameLayout root;
    private EditText input;
    private TextView hint, mic, ok;
    private Speech dictate;                                          // 连续听写会话
    private boolean busy;                                           // 一句话正在云端判断中
    private String planId;                                          // 待确认的操作计划（指挥台）
    private static final java.util.concurrent.ExecutorService CMD = java.util.concurrent.Executors.newSingleThreadExecutor();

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
        b.setBackground(box(primary ? color : 0x00000000, primary ? color : LINE, 10));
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
        card.setBackground(box(BG, LINE, 18));
        card.setClickable(true);                                    // 卡片上的点击不穿透到背景

        TextView title = new TextView(c);
        title.setText("随手记 · 星环");
        title.setTextColor(CYAN); title.setTextSize(13); title.setLetterSpacing(.12f);
        card.addView(title);

        input = new EditText(c);
        input.setHint("说一件事：时间、人、地点、要准备的…\nAI 会在后台拆成任务和提醒");
        input.setHintTextColor(0xFF56637A); input.setTextColor(Color.WHITE); input.setTextSize(16);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        input.setMinLines(3); input.setMaxLines(7); input.setGravity(Gravity.TOP | Gravity.START);
        input.setPadding(dp(12), dp(10), dp(12), dp(10));
        input.setBackground(box(0x0FFFFFFF, 0x2BBED2F0, 10));
        /* 用户一改字，就撤掉挂起的执行计划——避免「改了话术却执行了旧计划」 */
        input.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int n) { }
            @Override public void onTextChanged(CharSequence s, int a, int b, int n) { }
            @Override public void afterTextChanged(android.text.Editable s) { clearPlan(); }
        });
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(-1, -2);
        ilp.topMargin = dp(10);
        card.addView(input, ilp);

        hint = new TextView(c);
        hint.setTextColor(DIM); hint.setTextSize(12);
        hint.setMaxLines(12);                                       // 回答/计划预览可能较长：限行可滚动
        hint.setMovementMethod(android.text.method.ScrollingMovementMethod.getInstance());
        hint.setText("说一件事、指挥任务、或问情况——AI 都接得住");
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
        ok = button("确认", CYAN, true);
        ok.setOnClickListener(v -> { if (planId != null) executePlan(); else submit(); });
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

    /* 指挥台提交：先让云端判断是新任务、还是指挥现有任务、还是问情况。
       · 新任务/没登录/本地模式 → 走原来的 Inbox 登记链路，体验一点不变
       · 指挥 → 就地展示操作计划，点「执行」才生效
       · 问情况 → 直接在窗里给答案，可以继续问 */
    private void submit() {
        if (busy) return;
        String text = input.getText().toString().trim();
        if (text.isEmpty()) { hint.setText("先说点什么，再点确认"); hint.setTextColor(RED); return; }
        busy = true;
        if (ok != null) ok.setEnabled(false);
        hint.setText("在想了：是新任务，还是要指挥现有任务…"); hint.setTextColor(DIM);
        final String t = text;
        CMD.execute(() -> {
            try {
                final JSONObject j = Cmd.post(c, t);
                if (root == null) return;                        // 窗口已关：丢弃
                root.post(() -> onClassified(j, t));
            } catch (Cmd.HttpError e) {
                if (e.status == 401 && root != null) {           // 没登录/本地模式：指挥台不可用，直接走普通登记
                    root.post(() -> { close(); Inbox.submit(c, t);
                        Toast.makeText(c, "已记下，AI 在后台拆解，完成会在通知栏告诉你", Toast.LENGTH_SHORT).show(); });
                } else if (root != null) root.post(() -> fail("云端说：" + e.getMessage()));
            } catch (Exception e) {
                if (root != null) root.post(() -> fail("连不上云端：" + e.getMessage()));
            }
        });
    }

    private void fail(String msg) {
        if (root == null || hint == null) return;                // 窗口已关：结果丢弃
        busy = false;
        if (ok != null) ok.setEnabled(true);
        hint.setText(msg + "。可以再点「确认」重试，或点「取消」");
        hint.setTextColor(RED);
    }

    private void onClassified(JSONObject j, String text) {
        if (root == null || hint == null) return;                // 窗口已关：结果丢弃
        busy = false;
        if (ok != null) ok.setEnabled(true);
        String kind = j.optString("kind", "new");
        if ("reply".equals(kind)) {                              // 问情况：窗里直接给答案，可以接着问
            input.setText("");
            input.requestFocus();
            hint.setText(j.optString("answer", ""));
            hint.setTextColor(CYAN);
            return;
        }
        if ("plan".equals(kind)) {                               // 指挥任务：先亮计划，确认才执行
            planId = j.optString("planId", "");
            StringBuilder sb = new StringBuilder("计划 · ").append(j.optString("summary", "将做以下调整"));
            org.json.JSONArray pv = j.optJSONArray("preview");
            if (pv != null) for (int i = 0; i < pv.length(); i++) sb.append('\n').append(pv.optString(i));
            sb.append("\n点「执行」生效，「取消」则什么都不动");
            hint.setText(sb); hint.setTextColor(CYAN);
            if (ok != null) ok.setText("执行");
            return;
        }
        close();                                                 // 新任务：原登记链路，一行不变
        Inbox.submit(c, text);
        Toast.makeText(c, "已记下，AI 在后台拆解，完成会在通知栏告诉你", Toast.LENGTH_SHORT).show();
    }

    private void executePlan() {
        final String pid = planId;
        clearPlan();
        if (pid == null || pid.isEmpty()) return;
        close();                                                 // 缩回悬浮球，后台执行
        Toast.makeText(c, "已确认，正在执行…", Toast.LENGTH_SHORT).show();
        CMD.execute(() -> {
            try {
                JSONObject r = Cmd.confirm(c, pid);
                Cmd.notifyDone(c, r.optJSONArray("results"));
            } catch (Exception e) {
                Cmd.notifyFail(c, e.getMessage());
            }
            FloatBubblePlugin.cloudChanged();                    // 前端活着就立刻拉云端同步、重排提醒
        });
    }

    /** 撤掉挂起的执行计划（用户改了输入、或执行完） */
    private void clearPlan() {
        if (planId == null) return;
        planId = null;
        if (ok != null) ok.setText("确认");
    }

    /** 语音输入：云端听写优先（不依赖手机自带识别），没登录退回系统识别；再点一次停止 */
    private void toggleVoice() {
        if (dictate != null && dictate.isRunning()) { dictate.stop(); return; }
        if (c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            hint.setText("还没有麦克风权限：先在 App 里用一次语音，或用输入法自带的语音键"); hint.setTextColor(RED); return;
        }
        dictate = Speech.create(c);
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
        root = null; input = null; hint = null; mic = null; ok = null;
        planId = null; busy = false;
        onClose.run();
    }
}

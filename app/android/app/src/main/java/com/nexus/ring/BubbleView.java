package com.nexus.ring;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.BlurMaskFilter;
import android.graphics.Canvas;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.view.View;
import android.view.animation.LinearInterpolator;

/** 星环悬浮球：发光核心 + 慢转虚线环 + 青色弧 + 今日待办角标，风格和 App 里的星环一致。 */
public class BubbleView extends View {
    private static final int CYAN = 0xFF45E6F5;
    private final Paint glow = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint body = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint dash = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint arc = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint core = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint badgeBg = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint badgeTx = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF oval = new RectF();
    private final float dp;
    private float angle = 0f, pulse = 0f;
    private int badge = 0;
    private ValueAnimator spin;

    public BubbleView(Context ctx) {
        super(ctx);
        dp = ctx.getResources().getDisplayMetrics().density;
        setLayerType(LAYER_TYPE_SOFTWARE, null);                 // BlurMaskFilter 需要软件层
        glow.setColor(0x6645E6F5);
        glow.setMaskFilter(new BlurMaskFilter(10 * dp, BlurMaskFilter.Blur.NORMAL));
        dash.setStyle(Paint.Style.STROKE);
        dash.setStrokeWidth(1 * dp);
        dash.setColor(0x88AAD7FF);
        dash.setPathEffect(new DashPathEffect(new float[]{3 * dp, 4 * dp}, 0));
        arc.setStyle(Paint.Style.STROKE);
        arc.setStrokeWidth(2 * dp);
        arc.setStrokeCap(Paint.Cap.ROUND);
        arc.setColor(CYAN);
        core.setColor(0xFFFFFFFF);
        badgeBg.setColor(0xFFFF4D5E);
        badgeTx.setColor(0xFFFFFFFF);
        badgeTx.setTextAlign(Paint.Align.CENTER);
        badgeTx.setTextSize(10.5f * dp);
        badgeTx.setFakeBoldText(true);
    }

    public void setBadge(int n) { badge = n; invalidate(); }

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        spin = ValueAnimator.ofFloat(0f, 1f);
        spin.setDuration(10000);
        spin.setRepeatCount(ValueAnimator.INFINITE);
        spin.setInterpolator(new LinearInterpolator());
        spin.addUpdateListener(a -> { float f = (float) a.getAnimatedValue(); angle = f * 360f; pulse = (float) Math.sin(f * Math.PI * 8); invalidate(); });
        spin.start();
    }

    @Override protected void onDetachedFromWindow() {
        if (spin != null) spin.cancel();
        super.onDetachedFromWindow();
    }

    @Override protected void onSizeChanged(int w, int h, int ow, int oh) {
        float r = 22 * dp, cx = w / 2f, cy = h / 2f;
        body.setShader(new RadialGradient(cx, cy, r, new int[]{0xFFFFFFFF, 0xD9AAD7FF, 0x4D45E6F5, 0xF2060A14}, new float[]{0f, .14f, .5f, 1f}, Shader.TileMode.CLAMP));
    }

    @Override protected void onDraw(Canvas c) {
        float cx = getWidth() / 2f, cy = getHeight() / 2f, r = 22 * dp;
        glow.setAlpha((int) (90 + 50 * pulse));
        c.drawCircle(cx, cy, r + 2 * dp, glow);
        c.drawCircle(cx, cy, r, body);
        c.save();
        c.rotate(angle, cx, cy);
        c.drawCircle(cx, cy, r + 4 * dp, dash);
        oval.set(cx - r + 3 * dp, cy - r + 3 * dp, cx + r - 3 * dp, cy + r - 3 * dp);
        c.drawArc(oval, -90, 90, false, arc);
        c.restore();
        c.drawCircle(cx, cy, 2.2f * dp, core);
        if (badge > 0) {
            String s = badge > 99 ? "99+" : String.valueOf(badge);
            float bw = Math.max(18 * dp, badgeTx.measureText(s) + 10 * dp), bx = cx + r - 4 * dp, by = cy - r + 4 * dp;
            oval.set(bx - bw / 2, by - 9 * dp, bx + bw / 2, by + 9 * dp);
            c.drawRoundRect(oval, 9 * dp, 9 * dp, badgeBg);
            c.drawText(s, bx, by + 3.8f * dp, badgeTx);
        }
    }
}

package com.nexus.ring;

import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import java.util.ArrayList;

/**
 * 连续听写：系统语音识别有静音超时和单次时长上限，说久了就被掐断。
 * 这里在每段被掐断（出结果 / 超时 / 无匹配）后自动无缝续录、文字累加，
 * 直到用户手动停止；连续多次听不到声音才收工，防止空转。
 */
final class Dictate implements Speech {
    interface Cb {
        void onText(String text);                       // 累积全文（含当前句的中间结果）
        void onState(String s, boolean isErr);          // 状态提示（s 为空表示忽略）
        void onEnd(String text, String err);            // 结束：text=最终全文；err 非空=出错终止
    }

    private final Context c;
    private final Handler h = new Handler(Looper.getMainLooper());
    private SpeechRecognizer sr;
    private Cb cb;
    private String base = "", partial = "";
    private boolean userStop, running;
    private int micRetries, idleRestarts;               // 错误 9 重试 / 连续无语音续录次数

    Dictate(Context c) { this.c = c.getApplicationContext(); }

    @Override public boolean isRunning() { return running; }

    /** pre = 输入框里已有的文字，作为听写开头 */
    @Override public void start(Cb cb, String pre) {
        stopNow();
        this.cb = cb;
        userStop = false; running = true;
        base = pre == null ? "" : pre.trim();
        if (!base.isEmpty() && !"。，；！？、".contains(base.substring(base.length() - 1))) base += "，";
        partial = ""; micRetries = 0; idleRestarts = 0;
        if (cb != null && !base.isEmpty()) cb.onText(base);
        startOnce();
    }

    /** 手动停止：把手头这段结果收完再回调 onEnd */
    @Override public void stop() {
        if (!running) return;
        userStop = true;
        if (sr != null) { try { sr.stopListening(); } catch (Exception e) { end(base, null); } }
        else end(base, null);
    }

    @Override public void destroy() { stopNow(); cb = null; }

    private void killRec() {
        if (sr != null) { try { sr.destroy(); } catch (Exception ignored) { } sr = null; }
    }

    private void stopNow() {
        h.removeCallbacksAndMessages(null);
        killRec();
        running = false;
    }

    private void end(String text, String err) {
        stopNow();
        Cb x = cb;
        if (x != null) x.onEnd(text == null ? "" : text, err);
    }

    private void restart(long delay) {
        killRec();
        h.postDelayed(this::startOnce, delay);
    }

    private void startOnce() {
        if (userStop || !running) return;
        if (!SpeechRecognizer.isRecognitionAvailable(c)) { end(base, "这台手机没有系统语音识别"); return; }
        sr = SpeechRecognizer.createSpeechRecognizer(c);
        sr.setRecognitionListener(new RecognitionListener() {
            private void feed(Bundle b) {
                ArrayList<String> m = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                if (m != null && !m.isEmpty() && cb != null) {
                    partial = m.get(0);
                    cb.onText(base + partial);
                    idleRestarts = 0;
                }
            }
            @Override public void onReadyForSpeech(Bundle b) { if (cb != null) cb.onState("连续听写中… 点「停止」结束，说久了也不会断", false); }
            @Override public void onBeginningOfSpeech() { idleRestarts = 0; }
            @Override public void onRmsChanged(float v) { }
            @Override public void onBufferReceived(byte[] b) { }
            @Override public void onEndOfSpeech() { }
            @Override public void onPartialResults(Bundle b) { feed(b); }
            @Override public void onEvent(int t, Bundle b) { }
            @Override public void onResults(Bundle b) {
                ArrayList<String> m = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                if (m != null && !m.isEmpty() && !m.get(0).trim().isEmpty()) {
                    base = base + m.get(0);
                    partial = "";
                    if (cb != null) cb.onText(base);
                }
                if (userStop) end(base, null);
                else restart(120);                          // 被系统掐断：无缝续录
            }
            @Override public void onError(int e) {
                if (userStop) { end(base, null); return; }
                if (e == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                    if (micRetries < 1) {
                        micRetries++;
                        if (cb != null) cb.onState("麦克风被系统拦了一下，自动重试…", false);
                        restart(500);
                    } else end(base, "系统限制了麦克风：去设置把本 App 麦克风权限设为「始终允许」");
                    return;
                }
                if (e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                    if (++idleRestarts >= 8) end(base, null);   // 连续 8 段没听到话：收工，防空转
                    else restart(120);
                    return;
                }
                if (e == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) { restart(600); return; }
                if (e == SpeechRecognizer.ERROR_CLIENT) { restart(120); return; }   // stopListening 后常报这个
                String msg = (e == SpeechRecognizer.ERROR_NETWORK || e == SpeechRecognizer.ERROR_NETWORK_TIMEOUT || e == SpeechRecognizer.ERROR_SERVER)
                        ? "语音服务网络出错" : "语音识别出错（" + e + "）";
                end(base, msg);
            }
        });
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, c.getPackageName())
                // 拉长单段时限：至少听 60 秒、静音 8 秒才判停（认这些值的机型单段就不会几秒就断）
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 60000L)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 8000L)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 5000L);
        sr.startListening(i);
    }
}

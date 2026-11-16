package com.nexus.ring;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 云端听写：App 自己录音（16kHz 单声道），按停顿切段（每段 ≤25 秒）上传 /api/asr 转文字，结果按顺序累加。
 * 不依赖手机的系统语音识别（很多国产机没有、或不给第三方用），只要能联网就能用。
 */
final class CloudDictate implements Speech {
    private static final int RATE = 16000, FRAME = RATE / 10;        // 100ms 一帧
    private static final int MAX_SEG = 25 * 10, MIN_SEG = 15;       // 帧数：最长 25 秒，至少 1.5 秒才按停顿切
    private static final int SIL_CUT = 9, IDLE_STOP = 300;           // 停顿 0.9 秒切段；连续 30 秒没说话自动收工

    private final Context c;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService net = Executors.newSingleThreadExecutor();   // 单线程 = 结果天然按顺序
    private volatile boolean running, stopping;
    private Thread rec;
    private Dictate.Cb cb;
    private String text = "", err = null;
    private int pending;                                             // 还没回来的上传段数

    CloudDictate(Context c) { this.c = c.getApplicationContext(); }

    /** 登录过 / 填过口令才能用云端 */
    static boolean configured(Context c) { return !FloatBubblePlugin.prefs(c).getString("token", "").isEmpty(); }

    @Override public boolean isRunning() { return running; }

    @Override public void start(Dictate.Cb cb, String pre) {
        destroy();
        this.cb = cb;
        text = pre == null ? "" : pre.trim();
        if (!text.isEmpty() && !"。，；！？、".contains(text.substring(text.length() - 1))) text += "，";
        err = null; pending = 0; stopping = false; running = true;
        if (!text.isEmpty()) emitText();
        rec = new Thread(this::loop, "nexus-rec");
        rec.start();
    }

    @Override public void stop() { stopping = true; }

    @Override public void destroy() {
        cb = null; stopping = true; running = false;
        if (rec != null) { rec.interrupt(); rec = null; }
    }

    @SuppressLint("MissingPermission")       // 调用方已检查 RECORD_AUDIO
    private void loop() {
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        AudioRecord ar;
        try {
            ar = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, FRAME * 2 * 4));
            if (ar.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException();
            ar.startRecording();
        } catch (Exception e) { finish("麦克风打不开（可能被别的 App 占用）"); return; }

        short[] buf = new short[FRAME];
        ByteArrayOutputStream seg = new ByteArrayOutputStream();
        int segFrames = 0, silent = 0, idle = 0, total = 0, zeroFrames = 0;
        boolean spoke = false;
        double floor = 300;                                          // 环境噪声估计，随环境自适应
        try {
            while (!stopping) {
                int n = ar.read(buf, 0, FRAME);
                if (n <= 0) continue;
                double sum = 0;
                for (int i = 0; i < n; i++) sum += (double) buf[i] * buf[i];
                double rms = Math.sqrt(sum / n);
                if (rms == 0) zeroFrames++; else zeroFrames = 0;
                if (zeroFrames >= 25 && total < 40) { finish("系统在后台把麦克风静音了：请打开 App，在主界面里用语音"); ar.release(); return; }
                boolean voice = rms > Math.max(400, floor * 2.5);
                if (!voice) floor = floor * .95 + rms * .05;
                byte[] b = new byte[n * 2];
                for (int i = 0; i < n; i++) { b[2 * i] = (byte) buf[i]; b[2 * i + 1] = (byte) (buf[i] >> 8); }
                seg.write(b, 0, b.length);
                segFrames++; total++;
                if (voice) { spoke = true; silent = 0; idle = 0; } else { silent++; idle++; }
                if (total % 10 == 0) state(String.format(Locale.US, "正在听 %d:%02d · 说完点「停止」%s", total / 600, total / 10 % 60, pending > 0 ? " · 识别中…" : ""), false);
                boolean cut = segFrames >= MAX_SEG || (spoke && silent >= SIL_CUT && segFrames >= MIN_SEG);
                if (cut) {
                    if (spoke) upload(seg.toByteArray());
                    seg.reset(); segFrames = 0; spoke = false; silent = 0;
                }
                if (idle >= IDLE_STOP) break;                       // 半分钟没说话：自动收工
            }
        } finally {
            try { ar.stop(); } catch (Exception ignored) { }
            ar.release();
        }
        if (spoke) upload(seg.toByteArray());
        state(pending > 0 ? "识别中…" : "", false);
        net.execute(() -> finish(null));                           // 排在所有上传之后：全部回来才结束
    }

    private void upload(byte[] pcm) {
        synchronized (this) { pending++; }
        net.execute(() -> {
            try {
                String t = transcribe(wav(pcm));
                if (!t.isEmpty()) { text = text + t; emitText(); }
            } catch (Exception e) {
                if (err == null) err = e.getMessage() == null ? e.toString() : e.getMessage();
                state("有一段没识别出来：" + err, true);
            } finally { synchronized (this) { pending--; } }
        });
    }

    private String transcribe(byte[] wav) throws Exception {
        SharedPreferences p = FloatBubblePlugin.prefs(c);
        String server = p.getString("server", "http://8.134.60.49:8787").replaceAll("/+$", "");
        HttpURLConnection h = (HttpURLConnection) new URL(server + "/api/asr").openConnection();
        h.setConnectTimeout(10000); h.setReadTimeout(40000);
        h.setDoOutput(true); h.setRequestMethod("POST");
        h.setRequestProperty("Content-Type", "audio/wav");
        h.setRequestProperty("X-App-Token", p.getString("token", ""));
        h.setFixedLengthStreamingMode(wav.length);
        try (OutputStream o = h.getOutputStream()) { o.write(wav); }
        int code = h.getResponseCode();
        InputStream in = code < 400 ? h.getInputStream() : h.getErrorStream();
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        if (in != null) try (InputStream s = in) { byte[] b = new byte[4096]; int n; while ((n = s.read(b)) > 0) body.write(b, 0, n); }
        h.disconnect();
        JSONObject j = new JSONObject(body.size() == 0 ? "{}" : body.toString("UTF-8"));
        if (code == 401) throw new Exception("没登录或口令不对，语音转文字要连云端");
        if (code != 200) throw new Exception(j.optString("error", "HTTP " + code));
        return j.optString("text", "").trim();
    }

    private static byte[] wav(byte[] pcm) {
        int len = pcm.length;
        byte[] h = new byte[44];
        put(h, 0, "RIFF"); le(h, 4, 36 + len); put(h, 8, "WAVE"); put(h, 12, "fmt ");
        le(h, 16, 16); h[20] = 1; h[22] = 1; le(h, 24, RATE); le(h, 28, RATE * 2); h[32] = 2; h[34] = 16;
        put(h, 36, "data"); le(h, 40, len);
        byte[] out = new byte[44 + len];
        System.arraycopy(h, 0, out, 0, 44); System.arraycopy(pcm, 0, out, 44, len);
        return out;
    }
    private static void put(byte[] b, int at, String s) { for (int i = 0; i < 4; i++) b[at + i] = (byte) s.charAt(i); }
    private static void le(byte[] b, int at, int v) { b[at] = (byte) v; b[at + 1] = (byte) (v >> 8); b[at + 2] = (byte) (v >> 16); b[at + 3] = (byte) (v >> 24); }

    private void emitText() { final String t = text; ui.post(() -> { if (cb != null) cb.onText(t); }); }
    private void state(String s, boolean e) { ui.post(() -> { if (cb != null && !s.isEmpty()) cb.onState(s, e); }); }
    private void finish(String fatal) {
        final String t = text, e = fatal != null ? fatal : (text.trim().isEmpty() ? err : null);
        ui.post(() -> { running = false; Dictate.Cb x = cb; if (x != null) x.onEnd(t, e); });
    }
}

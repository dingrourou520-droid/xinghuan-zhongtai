package com.nexus.ring;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** 一键更新：App 内下载新 APK（带进度）→ SHA-256 校验 → 调起系统安装器。最后一步「安装」由安卓强制要求用户确认。 */
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {
    private volatile boolean busy = false;
    /** 调起安装器期间 App 会进后台：这时别弹悬浮球挡住安装界面 */
    static volatile boolean installing = false;

    private boolean allowed() {
        return Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls();
    }

    @PluginMethod public void canInstall(PluginCall call) {
        JSObject r = new JSObject();
        r.put("allowed", allowed());
        call.resolve(r);
    }

    /** 安卓 8+ 需要给本 App 打开「安装未知应用」，只需一次 */
    @PluginMethod public void openInstallSettings(PluginCall call) {
        Intent i = Build.VERSION.SDK_INT >= 26
                ? new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()))
                : new Intent(Settings.ACTION_SECURITY_SETTINGS);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    /** {url, sha256?}：下载过程中发 progress 事件 {got, total, pct} */
    @PluginMethod public void install(PluginCall call) {
        String url = call.getString("url");
        String sha = call.getString("sha256", "");
        if (url == null || url.isEmpty()) { call.reject("缺少下载地址"); return; }
        if (busy) { call.reject("正在下载，请稍候"); return; }
        busy = true;
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                File dir = new File(getContext().getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建缓存目录");
                File f = new File(dir, "nexus-ring.apk");
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                c.setUseCaches(false);
                int code = c.getResponseCode();
                if (code != 200) throw new IOException("下载失败：HTTP " + code);
                long total = c.getContentLengthLong(), got = 0, last = 0;
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(f)) {
                    byte[] b = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(b)) > 0) {
                        out.write(b, 0, n); md.update(b, 0, n); got += n;
                        long now = System.currentTimeMillis();
                        if (now - last > 200) { last = now; progress(got, total); }
                    }
                }
                progress(got, total);
                StringBuilder hex = new StringBuilder();
                for (byte x : md.digest()) hex.append(String.format("%02x", x));
                if (!sha.isEmpty() && !sha.equalsIgnoreCase(hex.toString())) { f.delete(); throw new IOException("安装包校验不通过（可能下载不完整），请重试"); }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                installing = true;
                getContext().startActivity(i);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? e.toString() : e.getMessage());
            } finally {
                if (c != null) c.disconnect();
                busy = false;
            }
        }).start();
    }

    private void progress(long got, long total) {
        JSObject o = new JSObject();
        o.put("got", got);
        o.put("total", total);
        o.put("pct", total > 0 ? (int) (got * 100 / total) : -1);
        notifyListeners("progress", o);
    }
}

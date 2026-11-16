package com.nexus.ring;

import android.Manifest;
import android.content.pm.PackageManager;
import android.speech.SpeechRecognizer;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * 连续听写插件：系统识别有静音超时/单次时长上限，{@link Dictate} 自动续录拼长文本。
 * start() 立刻返回，结果通过 partial / state / done 事件给前端。
 */
@CapacitorPlugin(name = "LongSpeech",
        permissions = {@Permission(strings = {Manifest.permission.RECORD_AUDIO}, alias = "microphone")})
public class LongSpeechPlugin extends Plugin {
    private Speech dictate;

    @PluginMethod public void available(PluginCall call) {
        JSObject r = new JSObject();
        r.put("available", Speech.available(getContext()));
        r.put("cloud", CloudDictate.configured(getContext()));
        call.resolve(r);
    }

    @PluginMethod public void start(PluginCall call) {
        if (getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("microphone", call, "micPerm");
            return;
        }
        begin(call);
    }

    @PermissionCallback private void micPerm(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) { call.reject("没有麦克风权限"); return; }
        begin(call);
    }

    private void begin(PluginCall call) {
        if (dictate != null && dictate.isRunning()) { call.resolve(); return; }   // 已在听
        call.resolve();
        String pre = call.hasOption("base") ? call.getString("base", "") : "";
        dictate = Speech.create(getContext());
        dictate.start(new Dictate.Cb() {
            private void emit(String ev, JSObject o) { notifyListeners(ev, o); }
            @Override public void onText(String text) {
                JSObject o = new JSObject(); o.put("text", text); emit("partial", o);
            }
            @Override public void onState(String s, boolean err) {
                JSObject o = new JSObject(); o.put("message", s); o.put("error", err); emit("state", o);
            }
            @Override public void onEnd(String text, String err) {
                JSObject o = new JSObject(); o.put("text", text); o.put("error", err == null ? "" : err);
                emit("done", o);
                if (dictate != null) { dictate.destroy(); dictate = null; }
            }
        }, pre);
    }

    @PluginMethod public void stop(PluginCall call) {
        if (dictate != null) dictate.stop();
        call.resolve();
    }

    @Override protected void handleOnDestroy() {
        if (dictate != null) { dictate.destroy(); dictate = null; }
    }
}

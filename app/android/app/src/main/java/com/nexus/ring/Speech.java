package com.nexus.ring;

import android.content.Context;
import android.speech.SpeechRecognizer;

/** 听写会话：云端（{@link CloudDictate}，自己录音转文字）优先；没登录时退回系统识别（{@link Dictate}） */
interface Speech {
    void start(Dictate.Cb cb, String pre);
    void stop();
    void destroy();
    boolean isRunning();

    static Speech create(Context c) { return CloudDictate.configured(c) ? new CloudDictate(c) : new Dictate(c); }

    static boolean available(Context c) { return CloudDictate.configured(c) || SpeechRecognizer.isRecognitionAvailable(c); }
}

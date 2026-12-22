package ai.kashmoni.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.os.SystemClock;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * Full-duplex voice call over the OpenRouter realtime bridge (OpenAI Realtime protocol).
 * Microphone PCM goes up as input_audio_buffer.append, the model's speech comes back as
 * response.output_audio.delta (24 kHz PCM) and is played straight to the speaker.
 * Every state change / transcript line is reported to the page through Sink.
 */
public class LiveVoice {
    private static final String ENDPOINT = "wss://openrouter.ai/api/alpha/realtime?model=";
    private static final int OUT_RATE = 24000;

    public interface Sink { void onEvent(JSONObject o); }

    private static LiveVoice cur;

    public static synchronized boolean isRunning() { return cur != null; }

    public static synchronized void stopCurrent() {
        LiveVoice v = cur;
        cur = null;
        if (v != null) v.shutdown();
    }

    public static void setMuted(boolean m) {
        LiveVoice v = cur;
        if (v != null) v.muted = m;
    }

    public static void commitInput() {
        LiveVoice v = cur;
        if (v == null) return;
        try {
            WebSocket w = v.ws;
            if (w != null) {
                w.send("{\"type\":\"input_audio_buffer.commit\"}");
                w.send("{\"type\":\"response.create\"}");
            }
        } catch (Throwable ignored) { }
    }

    public static synchronized void start(Context c, String key, String model, String instructions, String voice, Sink sink) {
        stopCurrent();
        LiveVoice v = new LiveVoice(c.getApplicationContext(), sink);
        cur = v;
        v.begin(key, model, instructions, voice);
    }

    // ------------------------------------------------------------------ instance
    private final Context ctx;
    private final Sink sink;
    private volatile boolean alive = true;
    private volatile boolean muted = false;
    private volatile WebSocket ws;
    private OkHttpClient http;
    private AudioRecord rec;
    private AudioTrack track;
    private AudioFocusRequest focusReq;
    private Thread micThread, playThread;
    private final LinkedBlockingQueue<byte[]> playQ = new LinkedBlockingQueue<>();
    private int inRate = 24000;
    private long lastLevelAt = 0;
    private boolean speaking;

    private LiveVoice(Context c, Sink s) { ctx = c; sink = s; }

    private void emit(JSONObject o) {
        try { if (sink != null) sink.onEvent(o); } catch (Throwable ignored) { }
    }

    private void emitState(String s) {
        try { emit(new JSONObject().put("type", "state").put("s", s)); } catch (Throwable ignored) { }
    }

    private void emitError(String text) {
        try { emit(new JSONObject().put("type", "error").put("text", text)); } catch (Throwable ignored) { }
    }

    private void begin(String key, String model, String instructions, String voice) {
        try {
            http = new OkHttpClient.Builder()
                    .connectTimeout(20, TimeUnit.SECONDS)
                    .readTimeout(0, TimeUnit.MILLISECONDS)     // a call can stay quiet for minutes
                    .writeTimeout(20, TimeUnit.SECONDS)
                    .build();
            Request req = new Request.Builder()
                    .url(ENDPOINT + model)
                    .header("Authorization", "Bearer " + key)
                    .build();
            emitState("connecting");
            ws = http.newWebSocket(req, new WebSocketListener() {
                private boolean opened = false;

                @Override public void onOpen(WebSocket webSocket, Response response) {
                    opened = true;
                    if (!alive) return;
                    if (!prepareAudio()) return;
                    try {
                        JSONObject input = new JSONObject()
                                .put("format", new JSONObject().put("type", "audio/pcm").put("rate", inRate))
                                .put("turn_detection", new JSONObject().put("type", "server_vad"));
                        JSONObject output = new JSONObject()
                                .put("format", new JSONObject().put("type", "audio/pcm").put("rate", OUT_RATE));
                        if (voice != null && !voice.isEmpty()) output.put("voice", voice);
                        JSONObject session = new JSONObject()
                                .put("type", "realtime")
                                .put("instructions", instructions == null ? "" : instructions)
                                .put("output_modalities", new JSONArray().put("audio"))
                                .put("audio", new JSONObject().put("input", input).put("output", output));
                        webSocket.send(new JSONObject().put("type", "session.update").put("session", session).toString());
                        startThreads();
                        emitState("listening");
                    } catch (Throwable e) {
                        emitError("Call setup failed: " + e.getMessage());
                        finish();
                        return;
                    }
                    // Greet first. Gemini Live takes response.create instructions as a user message.
                    try {
                        webSocket.send(new JSONObject().put("type", "response.create")
                                .put("response", new JSONObject().put("instructions",
                                        "The user just started a voice call. Greet them briefly in one short sentence."))
                                .toString());
                    } catch (Throwable ignored) { }
                }

                @Override public void onMessage(WebSocket webSocket, String text) {
                    if (alive) handle(text);
                }

                @Override public void onClosing(WebSocket webSocket, int code, String reason) {
                    try { emit(new JSONObject().put("type", "closed").put("code", code).put("reason", reason == null ? "" : reason)); } catch (Throwable ignored) { }
                }

                @Override public void onClosed(WebSocket webSocket, int code, String reason) {
                    if (opened) {
                        try { emit(new JSONObject().put("type", "closed").put("code", code).put("reason", reason == null ? "" : reason)); } catch (Throwable ignored) { }
                    }
                    finish();
                }

                @Override public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                    String msg = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
                    if (response != null) {
                        msg = "HTTP " + response.code() + " " + msg;
                        try {
                            if (response.body() != null) {
                                String b = response.body().string();
                                if (b.length() > 300) b = b.substring(0, 300);
                                msg += " " + b;
                            }
                        } catch (Throwable ignored) { }
                    }
                    emitError("Call failed: " + msg);
                    finish();
                }
            });
        } catch (Throwable e) {
            emitError("Call failed: " + e.getMessage());
            finish();
        }
    }

    // ------------------------------------------------------------------ protocol events
    private void handle(String text) {
        try {
            JSONObject o = new JSONObject(text);
            String type = o.optString("type", "");
            if (type.endsWith("keepalive") || type.isEmpty()) return;
            if (type.equals("response.output_audio.delta") || type.equals("response.audio.delta")) {
                String d = o.optString("delta", "");
                if (d.isEmpty()) return;
                if (!speaking) { speaking = true; emitState("speaking"); }
                byte[] pcm = Base64.decode(d, Base64.DEFAULT);
                if (playQ.size() < 400) playQ.offer(pcm);
            } else if (type.equals("response.output_audio_transcript.delta") || type.equals("response.audio_transcript.delta")) {
                String d = o.optString("delta", "");
                if (!d.isEmpty()) emit(new JSONObject().put("type", "transcript").put("role", "assistant").put("delta", d));
            } else if (type.equals("conversation.item.input_audio_transcription.delta")) {
                String d = o.optString("delta", "");
                if (!d.isEmpty()) emit(new JSONObject().put("type", "transcript").put("role", "user").put("delta", d));
            } else if (type.equals("conversation.item.input_audio_transcription.completed")) {
                emit(new JSONObject().put("type", "transcript").put("role", "user").put("final", o.optString("transcript", "")));
            } else if (type.equals("response.created")) {
                emitState("thinking");
            } else if (type.equals("response.done")) {
                speaking = false;
                emitState("listening");
            } else if (type.equals("input_audio_buffer.speech_started")) {
                flushPlayback();
                speaking = false;
                emitState("listening");
            } else if (type.equals("input_audio_buffer.speech_stopped")) {
                emitState("thinking");
            } else if (type.equals("error")) {
                JSONObject err = o.optJSONObject("error");
                String msg = err != null ? err.optString("message", "error") : o.optString("message", "error");
                String code = err != null ? err.optString("code", "") : "";
                emit(new JSONObject().put("type", "error").put("text", msg).put("code", code));
            }
        } catch (Throwable ignored) { }
    }

    // ------------------------------------------------------------------ audio
    private boolean prepareAudio() {
        int rate = 0, minBuf = 0;
        int[] rates = {24000, 48000, 16000};
        for (int r : rates) {
            int m = AudioRecord.getMinBufferSize(r, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (m > 0) { rate = r; minBuf = m; break; }
        }
        if (rate == 0) { emitError("Microphone not available"); finish(); return false; }
        inRate = rate;
        try {
            rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, Math.max(minBuf, rate / 4));
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                try { rec.release(); } catch (Throwable ignored) { }
                rec = new AudioRecord(MediaRecorder.AudioSource.MIC, rate, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT, Math.max(minBuf, rate / 4));
            }
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                emitError("Could not open the microphone");
                finish();
                return false;
            }
        } catch (Throwable e) {
            emitError("Microphone: " + e.getMessage());
            finish();
            return false;
        }
        try {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();
            int tbuf = Math.max(AudioTrack.getMinBufferSize(OUT_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT), 4800);
            track = new AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(OUT_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setBufferSizeInBytes(tbuf)
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build();
            if (track.getState() != AudioTrack.STATE_INITIALIZED) throw new IllegalStateException("speaker not available");
            track.play();
            try {
                AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
                if (am != null) {
                    focusReq = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                            .setAudioAttributes(attrs).build();
                    am.requestAudioFocus(focusReq);
                    try { am.setSpeakerphoneOn(true); } catch (Throwable ignored) { }
                }
            } catch (Throwable ignored) { }
        } catch (Throwable e) {
            emitError("Speaker: " + e.getMessage());
            finish();
            return false;
        }
        return true;
    }

    private void startThreads() {
        // mic -> websocket
        final int chunk = Math.max(320, inRate / 50);   // ~20 ms of 16-bit mono samples
        micThread = new Thread(() -> {
            byte[] buf = new byte[chunk];
            try { rec.startRecording(); } catch (Throwable e) { emitError("Microphone: " + e.getMessage()); return; }
            long sum = 0;
            int cnt = 0;
            while (alive) {
                int n;
                try { n = rec.read(buf, 0, buf.length); } catch (Throwable e) { break; }
                if (n < 0) break;
                if (n == 0) continue;
                for (int i = 0; i + 1 < n; i += 2) {
                    int s = (short) ((buf[i] & 0xff) | (buf[i + 1] << 8));
                    sum += (long) s * s;
                    cnt++;
                }
                WebSocket w = ws;
                if (!muted && w != null && w.queueSize() <= 80) {   // behind on network? drop audio instead of piling up
                    String b64 = Base64.encodeToString(buf, 0, n, Base64.NO_WRAP);
                    try { w.send("{\"type\":\"input_audio_buffer.append\",\"audio\":\"" + b64 + "\"}"); } catch (Throwable ignored) { }
                }
                long now = SystemClock.elapsedRealtime();
                if (now - lastLevelAt > 90 && cnt > 0) {
                    lastLevelAt = now;
                    double rms = Math.sqrt((double) sum / cnt);
                    sum = 0;
                    cnt = 0;
                    double v = Math.min(1.0, rms / 2200.0);
                    try { emit(new JSONObject().put("type", "level").put("v", Math.round(v * 100) / 100.0)); } catch (Throwable ignored) { }
                }
            }
        }, "live-mic");

        // playback queue -> speaker
        playThread = new Thread(() -> {
            while (alive) {
                byte[] c;
                try { c = playQ.poll(200, TimeUnit.MILLISECONDS); } catch (InterruptedException e) { break; }
                if (c == null) continue;
                AudioTrack t = track;
                if (t == null) continue;
                try {
                    if (t.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) t.play();
                    t.write(c, 0, c.length);
                } catch (Throwable e) { break; }
            }
        }, "live-play");

        micThread.start();
        playThread.start();
    }

    private void flushPlayback() {
        playQ.clear();
        try {
            AudioTrack t = track;
            if (t != null) { t.pause(); t.flush(); t.play(); }
        } catch (Throwable ignored) { }
    }

    // ------------------------------------------------------------------ teardown
    private void finish() {
        if (cur == this) cur = null;
        shutdown();
    }

    private void shutdown() {
        alive = false;
        try { if (ws != null) ws.close(1000, "bye"); } catch (Throwable ignored) { }
        try { if (rec != null) rec.stop(); } catch (Throwable ignored) { }
        try { if (micThread != null) micThread.join(400); } catch (Throwable ignored) { }
        try { if (rec != null) rec.release(); } catch (Throwable ignored) { }
        rec = null;
        try { if (playThread != null) playThread.interrupt(); } catch (Throwable ignored) { }
        try { if (track != null) { track.stop(); track.release(); } } catch (Throwable ignored) { }
        track = null;
        playQ.clear();
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && focusReq != null) {
                am.abandonAudioFocusRequest(focusReq);
                try { am.setSpeakerphoneOn(false); } catch (Throwable ignored) { }
            }
        } catch (Throwable ignored) { }
        focusReq = null;
    }
}

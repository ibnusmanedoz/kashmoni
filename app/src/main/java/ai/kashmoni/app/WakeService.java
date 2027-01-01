package ai.kashmoni.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.Log;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Wake word ("Kash, what's the weather?") while the app is in the background.
 *
 * A foreground service (microphone type) keeps Android's own speech recogniser listening
 * on-device (EXTRA_PREFER_OFFLINE - no network, no cost). When the wake phrase is heard the
 * words after it are handed to MainActivity, which brings the chat page forward and sends
 * them as a message. Nothing is recorded or stored: the recogniser only returns text, and the
 * text is dropped unless it starts with the wake phrase.
 *
 * Started/stopped from Settings > Hands-free (MainActivity.Bridge.wake) and shows a permanent
 * notification while it listens.
 */
public class WakeService extends Service implements RecognitionListener {

    private static final String CHANNEL = "km_wake";
    private static final int ID = 9;
    private static final String ACTION_STOP = "ai.kashmoni.app.WAKE_STOP";
    private static final String PREFS = "kmwake";
    public static volatile boolean running = false;

    private SpeechRecognizer rec;
    private Handler h;
    private PowerManager.WakeLock wake;
    private boolean want = false;          // listening should be active
    private boolean paused = false;        // mic given back for now (media playing / call / app open)
    private AudioManager am;               // used to notice other apps' sound
    private boolean inCommand = false;     // wake word heard, waiting for the request
    private long commandUntil = 0;
    private long lastAt = 0;               // last sign of life from the recogniser
    private String curPhrase = "";
    private int errors = 0;
    private boolean offlinePref = true;    // set false if the offline engine is not installed
    private PendingIntent pi;             // notification tap target
    private String said = "";              // last line shown in the notification
    private long saidAt = 0;               // when the notification was last changed

    public static void start(Context c) {
        try { c.startForegroundService(new Intent(c, WakeService.class)); } catch (Exception ignored) { }
    }

    public static void stop(Context c) {
        try { c.stopService(new Intent(c, WakeService.class)); } catch (Exception ignored) { }
    }

    public static String phrase(Context c) {
        String p = c.getSharedPreferences(PREFS, MODE_PRIVATE).getString("phrase", "");
        if (p == null) p = "";
        p = p.trim().toLowerCase(Locale.ROOT);
        return p.isEmpty() ? "kash" : p;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        h = new Handler(Looper.getMainLooper());
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) { stopSelf(); return START_NOT_STICKY; }
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Listening for the wake word", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        String ph = phrase(this);
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = nb("Kash Moni is listening", "Say \"" + ph + "\" then your request. Tap to open.")
                .build();
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            else startForeground(ID, n);
        } catch (Exception e) {
            stopSelf();   // no microphone permission / not allowed from the background
            return START_NOT_STICKY;
        }
        if (running && rec != null && ph.equals(curPhrase)) return START_STICKY;   // already listening
        curPhrase = ph;
        if (wake == null) {
            try {
                PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kashmoni:wakeword");
                wake.setReferenceCounted(false);
                wake.acquire();
            } catch (Throwable ignored) { }
        }
        if (rec == null) {
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                note("No speech recogniser on this phone - install Speech Recognition & Synthesis", true);
                stopSelf();
                return START_NOT_STICKY;
            }
            try {
                rec = SpeechRecognizer.createSpeechRecognizer(this);
                rec.setRecognitionListener(this);
            } catch (Exception e) { stopSelf(); return START_NOT_STICKY; }
            h.post(watchdog);
        }
        h.removeCallbacks(pauseTask);
        paused = false;
        h.postDelayed(pauseTask, 1200);
        running = true;
        want = true;
        errors = 0;
        inCommand = false;
        listen(100);
        return START_STICKY;
    }

    /** One builder for every "listening" notification, with the Stop listening button. */
    private Notification.Builder nb(String title, String text) {
        Intent stop = new Intent(this, WakeService.class).setAction(ACTION_STOP);
        PendingIntent spi = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(pi)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel, "Stop listening", spi).build());
    }

    /** Show a short live status line in the ongoing notification (throttled). */
    private void note(String text, boolean force) {
        try {
            long now = System.currentTimeMillis();
            if (!force && (text.equals(said) || now - saidAt < 900)) return;
            said = text; saidAt = now;
            Notification.Builder b = nb("Kash Moni is listening", text);
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.notify(ID, b.build());
        } catch (Throwable ignored) { }
    }

    private static String errName(int e) {
        switch (e) {
            case SpeechRecognizer.ERROR_AUDIO: return "audio";
            case SpeechRecognizer.ERROR_CLIENT: return "client";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "no permission";
            case SpeechRecognizer.ERROR_NETWORK: return "network";
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: return "network timeout";
            case SpeechRecognizer.ERROR_NO_MATCH: return "no match";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: return "busy";
            case SpeechRecognizer.ERROR_SERVER: return "server";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "silence";
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED: return "language not supported";
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE: return "language unavailable";
            default: return "code " + e;
        }
    }

    @Override
    public void onDestroy() {
        want = false;
        running = false;
        if (h != null) h.removeCallbacksAndMessages(null);
        try { if (rec != null) { rec.cancel(); rec.destroy(); } } catch (Exception ignored) { }
        rec = null;
        try { if (wake != null && wake.isHeld()) wake.release(); } catch (Exception ignored) { }
        wake = null;
        super.onDestroy();
    }

    // ------------------------------------------------------------------ listening loop

    private void listen(long delay) {
        if (h == null || paused) return;
        h.removeCallbacks(listenTask);
        h.postDelayed(listenTask, Math.max(0, delay));
    }

    private final Runnable listenTask = new Runnable() {
        @Override public void run() {
            if (!want || rec == null || paused) return;
            long now = System.currentTimeMillis();
            if (inCommand && now > commandUntil) inCommand = false;
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag());
            i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            if (offlinePref) i.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
            i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2000L);
            i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L);
            i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 400L);
            lastAt = System.currentTimeMillis();
            try { rec.startListening(i); }
            catch (Exception e) { listen(3000); }
        }
    };

    /** The recogniser sometimes goes quiet for good; restart it if nothing came back. */
    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            if (h == null) return;
            h.postDelayed(this, 8000);
            if (!want || rec == null || paused) return;
            if (System.currentTimeMillis() - lastAt > 25000) {
                lastAt = System.currentTimeMillis();
                note("no sign of the recogniser - restarting it", true);
                resetRecognizer();
                listen(400);
            }
        }
    };

    /**
     * Every 1.2 s: is the microphone wanted right now? It is handed back (recogniser cancelled)
     * while another app plays sound, during a call, and while the Kash Moni screen is open, so
     * videos and voice notes work normally. Listening starts again when things go quiet.
     */
    private final Runnable pauseTask = new Runnable() {
        @Override public void run() {
            if (h == null) return;
            h.postDelayed(this, 1200);
            if (!want) return;
            String why = pauseReason();
            if (why != null && !paused) {
                paused = true;
                h.removeCallbacks(listenTask);
                try { if (rec != null) rec.cancel(); } catch (Exception ignored) { }
                note("paused - " + why + " (microphone is free)", true);
            } else if (why == null && paused) {
                paused = false;
                lastAt = System.currentTimeMillis();
                errors = 0;
                inCommand = false;
                note("listening for \"" + curPhrase + "\"", true);
                listen(400);
            }
        }
    };

    /** Why the mic should be left alone right now (null = go ahead and listen). */
    private String pauseReason() {
        try {
            if (am == null) am = (AudioManager) getSystemService(AUDIO_SERVICE);
            if (am != null) {
                int m = am.getMode();
                if (m == AudioManager.MODE_IN_CALL || m == AudioManager.MODE_IN_COMMUNICATION) return "a call is on";
                if (am.isMusicActive()) return "another app is playing sound";
            }
            if (MainActivity.appForeground) return "the app is open";
        } catch (Throwable ignored) { }
        return null;
    }

    private void resetRecognizer() {
        try { if (rec != null) { rec.cancel(); rec.destroy(); } } catch (Exception ignored) { }
        rec = null;
        try {
            rec = SpeechRecognizer.createSpeechRecognizer(this);
            rec.setRecognitionListener(this);
        } catch (Exception ignored) { }
    }

    @Override public void onReadyForSpeech(Bundle b) {
        lastAt = System.currentTimeMillis(); errors = 0;
        note("listening for \"" + curPhrase + "\"", true);
    }
    @Override public void onBeginningOfSpeech() { lastAt = System.currentTimeMillis(); }
    @Override public void onRmsChanged(float v) { }
    @Override public void onBufferReceived(byte[] b) { }
    @Override public void onEndOfSpeech() { lastAt = System.currentTimeMillis(); }
    @Override public void onEvent(int a, Bundle b) { }

    @Override public void onPartialResults(Bundle b) { handle(b, false); }

    @Override public void onResults(Bundle b) { handle(b, true); }

    @Override
    public void onError(int error) {
        lastAt = System.currentTimeMillis();
        Log.i("KMWake", "error " + error + " offline=" + offlinePref);
        if (error != SpeechRecognizer.ERROR_NO_MATCH && error != SpeechRecognizer.ERROR_SPEECH_TIMEOUT)
            note("listening · error: " + errName(error) + (offlinePref ? "" : " (online engine)"), false);
        if (!want) return;
        long wait;
        if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) { wait = 1200; }
        else if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) { wait = 120; }
        else if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) { wait = 8000; }
        else {
            errors++;
            wait = Math.min(10000, 800L * errors);
            if (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE) {
                offlinePref = false;      // no offline pack: use the normal (online) recogniser
                wait = 800;
            }
            if (error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_SERVER) resetRecognizer();
        }
        if (rec == null) resetRecognizer();
        listen(wait);
    }

    // ------------------------------------------------------------------ wake phrase

    private void handle(Bundle b, boolean isFinal) {
        lastAt = System.currentTimeMillis();
        ArrayList<String> r = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (r == null || r.size() == 0) { if (isFinal) listen(120); return; }
        for (String t : r) {
            if (t == null) continue;
            Log.i("KMWake", (isFinal ? "heard: " : "part: ") + t);
            note("heard: \"" + t + "\"", false);
            if (tryDetect(norm(t), isFinal)) return;
        }
        if (isFinal) listen(120);
    }

    /** Returns true when a request was handed to the app. */
    private boolean tryDetect(String norm, boolean isFinal) {
        String ph = curPhrase.isEmpty() ? phrase(this) : curPhrase;
        if (ph.isEmpty()) ph = "kash";
        if (!inCommand) {
            int end = wakeEnd(norm, ph, true);
            if (end < 0) return false;
            String rest = norm.substring(end).trim();
            if (rest.startsWith("moni")) rest = rest.substring(4).trim();     // "kash moni ..." works too
            if (rest.length() >= 2) {
                if (isFinal) { note("wake word heard - sending: \"" + rest + "\"", true); deliver(rest); return true; }
                note("wake word heard - go ahead", true);
                inCommand = true;
                commandUntil = System.currentTimeMillis() + 10000;
                return false;
            }
            // only the wake word so far
            if (isFinal) {
                note("wake word heard - go ahead", true);
                inCommand = true; commandUntil = System.currentTimeMillis() + 10000;
            }
            return false;
        }
        // waiting for the request: this whole utterance is it
        String cmd = norm;
        int end = wakeEnd(norm, ph, false);
        if (end > 0) {
            cmd = norm.substring(end).trim();
            if (cmd.startsWith("moni")) cmd = cmd.substring(4).trim();
        }
        if (cmd.length() >= 2) {
            if (isFinal) { deliver(cmd); return true; }
            return false;
        }
        if (isFinal) commandUntil = System.currentTimeMillis() + 10000;
        return false;
    }

    /**
     * Index just after the wake phrase in a normalised sentence, or -1.
     * Words are compared sound-alike (so "kasha", "cash", "cache" count for "kash"),
     * and when allowFiller is true one leading "hey / ok / okay / hi / yo" is skipped.
     */
    private static int wakeEnd(String norm, String ph, boolean allowFiller) {
        if (ph.isEmpty() || norm.isEmpty()) return -1;
        int e = wakeAt(norm, 0, ph);
        if (e > 0) return e;
        if (allowFiller) {
            for (String f : new String[]{"hey", "ok", "okay", "hi", "yo"}) {
                if (norm.startsWith(f + " ")) {
                    e = wakeAt(norm, f.length() + 1, ph);
                    if (e > 0) return e;
                }
            }
        }
        return -1;
    }

    /** Match the phrase's words one by one from index s. Returns the index after the last one, or -1. */
    private static int wakeAt(String norm, int s, String ph) {
        String[] need = ph.split(" ");
        int p = s, end = -1;
        for (String w : need) {
            if (p >= norm.length()) return -1;
            int sp = norm.indexOf(' ', p);
            if (sp < 0) sp = norm.length();
            if (!sound(w, norm.substring(p, sp))) return -1;
            end = sp;
            p = sp;
            while (p < norm.length() && norm.charAt(p) == ' ') p++;
        }
        return end;
    }

    /** Do two words sound the same? Same key, or a near miss on the last letter / one extra letter. */
    private static boolean sound(String need, String got) {
        if (need.equals(got)) return true;
        String a = key(need), b = key(got);
        if (a.equals(b)) return true;
        if (a.length() < 3 || b.length() < 3) return false;
        if (!a.substring(0, 2).equals(b.substring(0, 2))) return false;
        if (Math.abs(a.length() - b.length()) == 1) {                 // "kas" / "kasp"
            String lo = a.length() < b.length() ? a : b, hi = a.length() < b.length() ? b : a;
            return hi.startsWith(lo);
        }
        if (a.length() == b.length() && a.length() >= 4) {            // "kas" / "kak" too short to be sure
            int diff = 0, at = -1;
            for (int i = 0; i < a.length(); i++) if (a.charAt(i) != b.charAt(i)) { diff++; at = i; }
            return diff == 1 && at == a.length() - 1;
        }
        return false;
    }

    private static String key(String w) {
        StringBuilder b = new StringBuilder(w.length());
        for (int i = 0; i < w.length(); i++) {
            char c = w.charAt(i);
            if (c == 'c') c = 'k';
            else if (c == 'z') c = 's';
            else if (c == 'q') c = 'k';
            if (b.length() > 0 && b.charAt(b.length() - 1) == c) continue;   // "kassh" -> "kash"
            b.append(c);
        }
        while (b.length() > 2) {
            char l = b.charAt(b.length() - 1);
            if (l == 'a' || l == 'e' || l == 'i' || l == 'o' || l == 'u' || l == 'h') b.setLength(b.length() - 1);
            else break;
        }
        return b.toString();
    }

    private void deliver(String cmd) {
        want = false;
        inCommand = false;
        if (h != null) h.removeCallbacks(listenTask);
        try { if (rec != null) rec.cancel(); } catch (Exception ignored) { }
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("lastCmd", cmd).apply();
        MainActivity.deliverWake(this, cmd);
        // start listening again shortly, even if the app never picks the request up
        if (h != null) h.postDelayed(() -> { want = true; listen(200); }, 3000);
    }

    /** Lowercase, punctuation to spaces, single spaces. */
    static String norm(String s) {
        if (s == null) return "";
        StringBuilder b = new StringBuilder(s.length());
        boolean sp = true;
        for (int i = 0; i < s.length(); i++) {
            char c = Character.toLowerCase(s.charAt(i));
            if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) { b.append(c); sp = false; }
            else if (c == ' ') { if (!sp) { b.append(' '); sp = true; } }
            else if (c >= 0x80) { /* other scripts (hausa/arabic letters): keep, let the engine match */ if (!sp) { b.append(' '); sp = true; } }
            else if (!sp) { b.append(' '); sp = true; }
        }
        while (b.length() > 0 && b.charAt(b.length() - 1) == ' ') b.setLength(b.length() - 1);
        return b.toString();
    }
}

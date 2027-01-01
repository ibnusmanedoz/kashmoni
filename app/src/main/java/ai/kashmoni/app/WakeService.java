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
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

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
    private static final String PREFS = "kmwake";
    public static volatile boolean running = false;

    private SpeechRecognizer rec;
    private Handler h;
    private PowerManager.WakeLock wake;
    private boolean want = false;          // listening should be active
    private boolean inCommand = false;     // wake word heard, waiting for the request
    private long commandUntil = 0;
    private long lastAt = 0;               // last sign of life from the recogniser
    private String curPhrase = "";
    private int errors = 0;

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
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Listening for the wake word", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        String ph = phrase(this);
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("Kash Moni is listening")
                .setContentText("Say \"" + ph + "\" then your request. Tap to open.")
                .setContentIntent(pi)
                .setOngoing(true)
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
                try { nm.notify(ID, n); } catch (Exception ignored) { }
                stopSelf();
                return START_NOT_STICKY;
            }
            try {
                rec = SpeechRecognizer.createSpeechRecognizer(this);
                rec.setRecognitionListener(this);
            } catch (Exception e) { stopSelf(); return START_NOT_STICKY; }
            h.post(watchdog);
        }
        running = true;
        want = true;
        errors = 0;
        inCommand = false;
        listen(100);
        return START_STICKY;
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
        if (h == null) return;
        h.removeCallbacks(listenTask);
        h.postDelayed(listenTask, Math.max(0, delay));
    }

    private final Runnable listenTask = new Runnable() {
        @Override public void run() {
            if (!want || rec == null) return;
            long now = System.currentTimeMillis();
            if (inCommand && now > commandUntil) inCommand = false;
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag());
            i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            i.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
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
            if (!want || rec == null) return;
            if (System.currentTimeMillis() - lastAt > 25000) {
                lastAt = System.currentTimeMillis();
                try { rec.cancel(); } catch (Exception ignored) { }
                listen(400);
            }
        }
    };

    private void resetRecognizer() {
        try { if (rec != null) { rec.cancel(); rec.destroy(); } } catch (Exception ignored) { }
        rec = null;
        try {
            rec = SpeechRecognizer.createSpeechRecognizer(this);
            rec.setRecognitionListener(this);
        } catch (Exception ignored) { }
    }

    @Override public void onReadyForSpeech(Bundle b) { lastAt = System.currentTimeMillis(); errors = 0; }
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
        if (!want) return;
        long wait;
        if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) { wait = 1200; }
        else if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) { wait = 120; }
        else if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) { wait = 8000; }
        else {
            errors++;
            wait = Math.min(10000, 800L * errors);
            if (error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_SERVER) resetRecognizer();
        }
        if (rec == null) resetRecognizer();
        listen(wait);
    }

    // ------------------------------------------------------------------ wake phrase

    private void handle(Bundle b, boolean isFinal) {
        lastAt = System.currentTimeMillis();
        ArrayList<String> r = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        String text = "";
        if (r != null && r.size() > 0 && r.get(0) != null) text = r.get(0);
        String norm = norm(text);
        if (norm.isEmpty()) { if (isFinal) listen(120); return; }
        if (tryDetect(norm, isFinal)) return;
        if (isFinal) listen(120);
    }

    /** Returns true when a request was handed to the app. */
    private boolean tryDetect(String norm, boolean isFinal) {
        String ph = curPhrase.isEmpty() ? phrase(this) : curPhrase;
        if (ph.isEmpty()) ph = "kash";
        if (!inCommand) {
            int at = findWake(norm, ph, true);
            if (at < 0) return false;
            String rest = norm.substring(at + ph.length()).trim();
            if (rest.startsWith("moni")) rest = rest.substring(4).trim();     // "kash moni ..." works too
            if (rest.length() >= 2) {
                if (isFinal) { deliver(rest); return true; }
                inCommand = true;
                commandUntil = System.currentTimeMillis() + 10000;
                return false;
            }
            // only the wake word so far
            if (isFinal) { inCommand = true; commandUntil = System.currentTimeMillis() + 10000; }
            return false;
        }
        // waiting for the request: this whole utterance is it
        String cmd = norm;
        int at = findWake(norm, ph, false);
        if (at == 0) {
            cmd = norm.substring(ph.length()).trim();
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
     * Position of the wake phrase in a normalised sentence ("" or "a b c"), or -1.
     * When allowFiller is true one leading "hey / ok / okay / hi" is also accepted before
     * a one-word phrase, and the phrase only counts near the start of the sentence
     * (keeps random talk from waking the app).
     */
    private static int findWake(String norm, String ph, boolean allowFiller) {
        if (ph.isEmpty()) return -1;
        int pw = ph.split(" ").length;
        if (pw > 1) {
            if (norm.equals(ph)) return 0;
            if (norm.startsWith(ph + " ")) return 0;
            if (allowFiller) {
                for (String f : new String[]{"hey", "ok", "okay", "hi"}) {
                    if (norm.startsWith(f + " ") && (norm.substring(f.length() + 1).equals(ph) || norm.startsWith(f + " " + ph + " "))) return f.length() + 1;
                }
            }
            return -1;
        }
        if (norm.equals(ph)) return 0;
        if (norm.startsWith(ph + " ")) return 0;
        if (allowFiller) {
            for (String f : new String[]{"hey", "ok", "okay", "hi"}) {
                if (norm.startsWith(f + " ")) {
                    String rest = norm.substring(f.length() + 1);
                    if (rest.equals(ph) || rest.startsWith(ph + " ")) return f.length() + 1;
                }
            }
        }
        return -1;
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

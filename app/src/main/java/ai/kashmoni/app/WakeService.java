package ai.kashmoni.app;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.media.*;
import android.os.*;
import android.speech.*;
import android.speech.tts.*;
import java.util.*;
import org.vosk.*;
import org.vosk.android.StorageService;

/** Silent offline wake word (Vosk), then one-shot phone speech-to-text, phone TTS, and follow-up listening. */
public class WakeService extends Service {
    public static volatile boolean running = false;
    private static volatile WakeService me;
    private final Handler h = new Handler(Looper.getMainLooper());
    private volatile boolean alive, listening, muted;
    private volatile boolean freshNext;   // the next request was started by the wake word / Talk button: new chat
    private volatile int queued;
    private boolean replyDone;
    private Model model;
    private TextToSpeech tts;
    private MediaPlayer player;
    private final ArrayDeque<String[]> queue = new ArrayDeque<>();
    private SpeechRecognizer rec;
    private Thread loop;

    public static void start(Context c) { try { c.startForegroundService(new Intent(c, WakeService.class)); } catch (Exception ignored) { } }
    public static void stop(Context c) { c.stopService(new Intent(c, WakeService.class)); }
    public static String phrase(Context c) {
        String p = c.getSharedPreferences("kmwake", MODE_PRIVATE).getString("phrase", "kash").trim().toLowerCase(Locale.ROOT);
        return p.isEmpty() ? "kash" : p;
    }
    @Override public IBinder onBind(Intent i) { return null; }

    private Notification note(String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("km_wake", "Hands-free", NotificationManager.IMPORTANCE_LOW));
        Notification n = new Notification.Builder(this, "km_wake").setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Kash Moni").setContentText(text).setOngoing(true)
            .addAction(new Notification.Action.Builder(null, "Talk / interrupt", act("TALK", 1)).build())
            .addAction(new Notification.Action.Builder(null, "Stop listening", act("STOP", 2)).build()).build();
        nm.notify(9, n);
        h.post(() -> {
            if (text.startsWith("Listening")) KMAccess.orb("Listening", "");
            else if (text.startsWith("Thinking: ")) KMAccess.orb("Thinking", text.substring(10));
            else KMAccess.orb(null, null);
        });
        return n;
    }
    private PendingIntent act(String a, int id) {
        return PendingIntent.getService(this, id, new Intent(this, WakeService.class).setAction(a), PendingIntent.FLAG_IMMUTABLE);
    }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        String a = i == null ? null : i.getAction();
        if ("STOP".equals(a)) { stopSelf(); return START_NOT_STICKY; }
        try { startForeground(9, note("Starting"), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE); }
        catch (Exception e) { stopSelf(); return START_NOT_STICKY; }
        if ("TALK".equals(a) && alive) { interrupt(); return START_STICKY; }
        if (alive) return START_STICKY;
        alive = running = true;
        me = this;
        tts = new TextToSpeech(this, s -> {
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                public void onStart(String u) { }
                public void onDone(String u) { h.post(() -> { if (!"note".equals(u)) finished(); }); }
                public void onError(String u) { onDone(u); }
            });
        });
        StorageService.unpack(this, "model-en-us", "model", m -> {
            model = m;
            note("Say \"hey " + phrase(this) + "\"");
            loop = new Thread(this::wakeLoop);
            loop.start();
        }, e -> note("Wake model missing: " + e.getMessage()));
        return START_STICKY;
    }

    private boolean blocked() {
        AudioManager am = getSystemService(AudioManager.class);
        int m = am.getMode();
        return listening || m == AudioManager.MODE_IN_CALL || m == AudioManager.MODE_IN_COMMUNICATION
            || (queued == 0 && am.isMusicActive());
    }

    private void wakeLoop() {
        // the small English model has no "kash"; "cash" sounds the same
        String want = "hey " + phrase(this).replace("hey ", "").replace("kash", "cash");
        while (alive) {
            if (blocked()) { SystemClock.sleep(400); continue; }
            AudioRecord r = null;
            try (Recognizer k = new Recognizer(model, 16000f, "[\"" + want + "\", \"hey\", \"hey google\", \"okay google\", \"[unk]\"]")) {
                k.setWords(true);
                r = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, 16000);
                r.startRecording();
                short[] buf = new short[3200];
                while (alive && !blocked()) {
                    int n = r.read(buf, 0, buf.length);
                    if (n <= 0) break;
                    // only finished phrases count: partial guesses jump to the wake word on "hey" alone
                    if (k.acceptWaveForm(buf, n) && sure(k.getResult(), want)) { listening = true; h.post(this::interrupt); break; }
                }
            } catch (Exception e) { SystemClock.sleep(2000); }
            finally { if (r != null) r.release(); }
            SystemClock.sleep(100);
        }
    }

    /** The whole wake phrase was heard, each word with high confidence. */
    private static boolean sure(String json, String want) {
        try {
            org.json.JSONObject o = new org.json.JSONObject(json);
            if (!(" " + o.optString("text") + " ").contains(" " + want + " ")) return false;
            org.json.JSONArray a = o.getJSONArray("result");
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject x = a.getJSONObject(i);
                if (want.contains(x.getString("word")) && x.getDouble("conf") < 0.85) return false;
            }
            return true;
        } catch (Exception e) { return false; }
    }

    private void interrupt() {
        muted = true; replyDone = false;
        freshNext = true;   // "hey Kash" (or Talk) starts a new chat; follow-ups stay in it
        silence();
        listen();
    }

    private void listen() {
        listening = true;
        h.postDelayed(() -> {
            if (!alive) return;
            if (rec != null) rec.destroy();
            rec = SpeechRecognizer.createSpeechRecognizer(this);
            rec.setRecognitionListener(new RecognitionListener() {
                public void onResults(Bundle b) {
                    ArrayList<String> l = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    String t = l == null || l.isEmpty() ? "" : l.get(0).trim();
                    listening = false;
                    boolean fresh = freshNext;
                    freshNext = false;
                    if (t.isEmpty() || t.toLowerCase(Locale.ROOT).matches("(stop|that's all|goodbye|bye|never ?mind)")) { note("Waiting for wake word"); return; }
                    muted = false;
                    note("Thinking: " + t);
                    MainActivity.deliverWake(WakeService.this, t, fresh);
                }
                public void onError(int e) { listening = false; note("Waiting for wake word"); }
                public void onReadyForSpeech(Bundle b) { note("Listening..."); }
                public void onBeginningOfSpeech() { }
                public void onRmsChanged(float v) { KMAccess.level(v); }
                public void onBufferReceived(byte[] b) { }
                public void onEndOfSpeech() { }
                public void onPartialResults(Bundle b) {
                    ArrayList<String> l = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (l != null && !l.isEmpty()) KMAccess.orb("Listening", l.get(0));
                }
                public void onEvent(int t, Bundle b) { }
            });
            rec.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true));
        }, 350);
    }

    static void talk() { WakeService w = me; if (w != null) w.interrupt(); }
    static void dismiss() {
        WakeService w = me;
        if (w != null) {
            w.muted = true; w.listening = false;
            w.silence();
            w.h.removeCallbacksAndMessages(null);
            if (w.rec != null) { w.rec.destroy(); w.rec = null; }
            w.note("Waiting for wake word");
        } else KMAccess.orb(null, null);
    }

    /** Queue a sentence (phone voice) or an Edge clip; both null = the reply is finished. */
    static void say(String text, String clip) {
        WakeService w = me;
        if (w == null) return;
        w.h.post(() -> {
            if (w.muted || w.tts == null) return;
            if (text == null && clip == null) { w.replyDone = true; w.followUp(); return; }
            w.queue.add(new String[]{text, clip});
            if (w.queued++ == 0) w.playNext();
        });
    }
    private void playNext() {
        String[] it = queue.poll();
        if (it == null) return;
        KMAccess.orb("Speaking", it[0] == null ? "" : it[0]);
        if (it[1] == null) { tts.speak(it[0], TextToSpeech.QUEUE_ADD, null, "km" + System.nanoTime()); return; }
        try {
            java.io.File f = new java.io.File(getCacheDir(), "km-say.mp3");
            try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { o.write(android.util.Base64.decode(it[1], 0)); }
            player = new MediaPlayer();
            player.setDataSource(f.getPath());
            player.setOnCompletionListener(p -> finished());
            player.prepare();
            player.start();
        } catch (Exception e) { finished(); }
    }
    private void finished() {
        if (player != null) { player.release(); player = null; }
        if (queued > 0) queued--;
        if (queued > 0) playNext(); else followUp();
    }
    private void silence() {
        queue.clear(); queued = 0;
        if (player != null) { player.release(); player = null; }
        if (tts != null) tts.stop();
    }
    private void followUp() {
        if (replyDone && queued == 0 && !muted && !listening) { replyDone = false; listen(); }
    }
    static void announce(String s) {
        WakeService w = me;
        if (w != null && !w.blocked() && w.queued == 0) w.h.post(() -> w.tts.speak(s, TextToSpeech.QUEUE_ADD, null, "note"));
    }

    @Override public void onDestroy() {
        alive = running = false;
        me = null;
        h.removeCallbacksAndMessages(null);
        KMAccess.orb(null, null);
        if (rec != null) rec.destroy();
        silence();
        if (tts != null) tts.shutdown();
        super.onDestroy();
    }
}

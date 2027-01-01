package ai.kashmoni.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.MutableContextWrapper;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.Manifest;
import android.content.pm.PackageManager;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.util.Base64;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebChromeClient.FileChooserParams;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.io.BufferedReader;
import java.io.InputStreamReader;

/**
 * Kash Moni AI for Android.
 *  - chatView: the Kash Moni app UI (HTML/JS in assets/app), the "brain".
 *  - browserView: a built-in browser the AI can see and control.
 *  - Bridge: lets the JS app make network calls (no CORS limits), save chats,
 *    control the built-in browser, take screenshots and save downloads.
 */
public class MainActivity extends Activity {

    // The two WebViews deliberately outlive the Activity. Android (Samsung especially) destroys the
    // *Activity* - reason "low-mem" - to free memory while the app sits in the background, even
    // though the process and the keep-alive service stay alive. While they were rebuilt in every
    // onCreate, the chat page (and any task running inside it) was thrown away and reloaded from
    // scratch every time the user came back. Keeping them here keeps the page and the task alive.
    private static WebView chatView;
    private static WebView browserView;
    private static MutableContextWrapper viewCtx;   // webview context = the live activity
    private static Context appCtx;                  // safe context when no activity is alive
    private static boolean browserShown = false;    // which layer was visible, restored on re-attach
    private LinearLayout browserBox;
    private EditText urlBar;
    private ProgressBar progress;
    // ---- full-screen in-app document viewer (overlay above the chat and the browser)
    private static WebView viewerView;              // survives the activity, like the other two
    private static boolean viewerShown = false;     // overlay open (restored when the activity returns)
    private LinearLayout viewerBox;
    private TextView viewerTitle;
    private Uri viewerUri;              // the document already saved from this viewer (Share reuses it)
    private String viewerSavedFor = ""; // the download url viewerUri belongs to
    private String viewerMime = "";
    private boolean viewerBusy = false;
    private final Handler ui = new Handler(Looper.getMainLooper());

    // Browser logs / cancels belong to the page, not to one screen: keep them across recreations
    private static final List<JSONObject> consoleLog = new ArrayList<>();
    private static final List<JSONObject> netLog = new ArrayList<>();
    private static final Set<String> cancelled = ConcurrentHashMap.newKeySet();
    // Live HTTP connections by request id, so Stop can really cut them: a stalled read would
    // otherwise keep the thread and the connection alive for good (and keep the app busy).
    private static final Map<String, HttpURLConnection> activeHttp = new ConcurrentHashMap<>();
    private static ValueCallback<Uri[]> fileCallback;
    private static final int PICK_FILES = 42;
    private static final int VOICE = 43;
    private static final int MIC_PERMISSION = 44;
    static volatile boolean appForeground = false;           // screen in front of the user (see onResume/onPause)
    private static volatile boolean taskRunning = false;   // a chat task is working right now
    private static volatile MainActivity cur;              // the live screen (for WakeService)
    private static volatile String pendingWake = null;     // wake-word request waiting for the page
    private static volatile long pendingWakeAt = 0;

    /**
     * The chat page. Android slows the timers of a page it thinks is hidden (to as little as one a
     * minute), which stalls a running task once the app is minimised. While a task runs, the page is
     * told its window is still visible; when the task ends it gets the real state back.
     */
    private static class TaskWebView extends WebView {
        private int real = View.VISIBLE;
        TaskWebView(android.content.Context c) { super(c); }
        @Override
        protected void onWindowVisibilityChanged(int visibility) {
            real = visibility;
            super.onWindowVisibilityChanged(taskRunning ? View.VISIBLE : visibility);
        }
        void refresh() { super.onWindowVisibilityChanged(taskRunning ? View.VISIBLE : real); }
    }
    // in-app voice typing (no Google popup)
    private SpeechRecognizer recognizer;
    private boolean voiceActive = false;
    private int silentRetries = 0;
    private final StringBuilder voiceText = new StringBuilder();
    private static final int CAPTURE_PHOTO = 45;
    private static Uri cameraOutputUri;
    private String voiceId = null;
    // Reading aloud must survive the screen being thrown away too (it runs on the app context)
    private static TextToSpeech tts;
    private static boolean ttsReady = false;
    private static int pageProgress = 100;
    private static boolean pageLoading = false;

    private static final int BG = Color.parseColor("#0f1012");
    private static final int PANEL = Color.parseColor("#141b18");
    private static final int GREEN = Color.parseColor("#22c55e");

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    // ---------------------------------------------------------------- crash / trace diagnostics
    // Sent to the workspace helper (127.0.0.1 only, no token: it is plain diagnostic text) which
    // appends it to <workspace>/_logs/crash/app-log.txt so the assistant can read what happened.
    private static void diagSync(String text) {
        try {
            if (text == null) return;
            String t = text;
            if (t.length() > 8000) t = t.substring(0, 2000) + "\n...[cut]...\n" + t.substring(t.length() - 5000);
            JSONObject o = new JSONObject();
            o.put("text", t);
            byte[] body = o.toString().getBytes(StandardCharsets.UTF_8);
            java.net.HttpURLConnection c = (java.net.HttpURLConnection)
                    new java.net.URL("http://127.0.0.1:8765/crashlog").openConnection();
            c.setConnectTimeout(1000);
            c.setReadTimeout(1500);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setFixedLengthStreamingMode(body.length);
            try (java.io.OutputStream os = c.getOutputStream()) { os.write(body); }
            c.getResponseCode();
            c.disconnect();
        } catch (Throwable ignored) { }
    }

    private static final java.util.concurrent.ExecutorService DIAG =
            java.util.concurrent.Executors.newSingleThreadExecutor(r -> {
                Thread t = new Thread(r, "km-diag");
                t.setDaemon(true);
                return t;
            });

    static void diag(String text) {
        try { DIAG.execute(() -> diagSync(text)); } catch (Throwable ignored) { }
    }

    private static void installCrashHandler() {
        if (crashHandlerSet) return;
        crashHandlerSet = true;
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try {
                StringBuilder sb = new StringBuilder("CRASH " + t.getName() + " " + e);
                for (StackTraceElement el : t.getStackTrace()) sb.append("\n  at ").append(el);
                java.io.StringWriter sw = new java.io.StringWriter();
                e.printStackTrace(new java.io.PrintWriter(sw));
                sb.append("\n---\n").append(sw);
                diagSync(sb.toString());
            } catch (Throwable ignored) { }
            if (prev != null) prev.uncaughtException(t, e);
        });
    }

    // A WebView renderer process died (out of memory on a huge page / huge base64 images):
    // Android kills the WHOLE app unless the view is dropped and the client returns true.
    private boolean rendererGone(WebView view, RenderProcessGoneDetail detail) {
        try {
            diagSync("RENDERER GONE didCrash=" + (detail != null && detail.didCrash()));
        } catch (Throwable ignored) { }
        try {
            ViewGroup p = (ViewGroup) view.getParent();
            if (p != null) p.removeView(view);
            view.destroy();
        } catch (Throwable ignored) { }
        if (view == chatView) chatView = null;
        if (view == browserView) browserView = null;
        if (view == viewerView) { viewerView = null; viewerShown = false; }
        try {
            ui.postDelayed(() -> { try { recreate(); } catch (Throwable ignored) { } }, 60);
        } catch (Throwable ignored) { }
        return true;
    }
    private static boolean crashHandlerSet = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        cur = this;
        installCrashHandler();
        appCtx = getApplicationContext();
        if (viewCtx == null) viewCtx = new MutableContextWrapper(appCtx);
        viewCtx.setBaseContext(this);   // the surviving WebViews always see a live activity
        // Follow the phone's light/dark setting (the app UI does the same)
        if (getActionBar() != null) getActionBar().hide();
        boolean night = (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        int barColor = night ? Color.parseColor("#0f1012") : Color.WHITE;
        getWindow().setStatusBarColor(barColor);
        getWindow().setNavigationBarColor(barColor);
        if (!night) {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(barColor);

        // ---------------- built-in browser (bottom layer, always laid out so screenshots work)
        browserBox = new LinearLayout(this);
        browserBox.setOrientation(LinearLayout.VERTICAL);
        browserBox.setBackgroundColor(PANEL);

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(6), dp(6), dp(6), dp(6));

        Button back = smallButton("◀");
        back.setOnClickListener(v -> { if (browserView.canGoBack()) browserView.goBack(); });
        Button reload = smallButton("⟳");
        reload.setOnClickListener(v -> browserView.reload());
        urlBar = new EditText(this);
        urlBar.setSingleLine(true);
        urlBar.setTextSize(14);
        urlBar.setTextColor(Color.WHITE);
        urlBar.setHintTextColor(Color.GRAY);
        urlBar.setHint("Type a URL or search");
        urlBar.setImeOptions(EditorInfo.IME_ACTION_GO);
        urlBar.setOnEditorActionListener((v, actionId, event) -> {
            String t = urlBar.getText().toString().trim();
            if (!t.isEmpty()) {
                browserView.loadUrl(fixUrl(t));
                hideKeyboard();
            }
            return true;
        });
        Button chatBtn = smallButton("💬 Chat");
        chatBtn.setTextColor(GREEN);
        chatBtn.setOnClickListener(v -> showChat(true));
        bar.addView(back);
        bar.addView(reload);
        bar.addView(urlBar, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        bar.addView(chatBtn);

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        progress.setVisibility(View.GONE);

        boolean newBrowser = (browserView == null);
        // If a surviving WebView cannot be freed from the old view tree, drop it and start fresh
        // (that is exactly the old behaviour) - never crash on a stale view.
        if (!newBrowser && !detachView(browserView)) { browserView = null; newBrowser = true; }
        if (newBrowser) browserView = new WebView(viewCtx);
        setupBrowser();                 // re-bind the chrome/client to this activity
        browserBox.addView(bar);
        browserBox.addView(progress, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3)));
        browserBox.addView(browserView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        root.addView(browserBox, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // ---------------- chat app (top layer)
        boolean newChat = (chatView == null);
        if (!newChat && !detachView(chatView)) { chatView = null; newChat = true; }
        if (newChat) chatView = new TaskWebView(viewCtx);
        chatView.setBackgroundColor(barColor);
        WebSettings cs = chatView.getSettings();
        cs.setJavaScriptEnabled(true);
        cs.setDomStorageEnabled(true);
        cs.setAllowFileAccess(true);
        cs.setMediaPlaybackRequiresUserGesture(false);
        chatView.addJavascriptInterface(new Bridge(), "KMAndroid");
        // keep the chat page running at full priority when the app is in the background
        if (newChat) chatView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        chatView.setWebChromeClient(new WebChromeClient() {
            // 📎 attach button / any <input type=file>: open Android's picker (camera when capture is asked for)
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return handleFileChooser(callback, params);
            }

            // The chat page's own console (KMTRACE lines from the app JS, plus any JS error) goes to
            // _logs/crash/app-log.txt so a crash in the chat page can be diagnosed on the phone.
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                try {
                    String msg = m.message();
                    boolean trace = msg != null && msg.startsWith("KMTRACE");
                    if (trace || m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                        diag("CONSOLE " + m.messageLevel() + " " + msg + " @" + m.sourceId() + ":" + m.lineNumber());
                    }
                } catch (Throwable ignored) { }
                return false;
            }
        });
        chatView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // links in chat open in the built-in browser
                browserView.loadUrl(request.getUrl().toString());
                showChat(false);
                return true;
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                return rendererGone(view, detail);
            }
        });
        root.addView(chatView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // ---------------- document viewer (top layer: preview page + Save / Share bar)
        boolean newViewer = (viewerView == null);
        if (!newViewer && !detachView(viewerView)) { viewerView = null; newViewer = true; }
        if (newViewer) viewerView = new WebView(viewCtx);
        setupViewer();
        viewerBox = new LinearLayout(this);
        viewerBox.setOrientation(LinearLayout.VERTICAL);
        viewerBox.setBackgroundColor(Color.BLACK);
        LinearLayout vbar = new LinearLayout(this);
        vbar.setOrientation(LinearLayout.HORIZONTAL);
        vbar.setGravity(Gravity.CENTER_VERTICAL);
        vbar.setBackgroundColor(PANEL);
        vbar.setPadding(dp(2), dp(4), dp(2), dp(4));
        Button vClose = smallButton("\u2715");
        vClose.setContentDescription("Close preview");
        vClose.setOnClickListener(v -> closeViewer());
        viewerTitle = new TextView(this);
        viewerTitle.setTextColor(Color.WHITE);
        viewerTitle.setTextSize(15);
        viewerTitle.setSingleLine(true);
        viewerTitle.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        viewerTitle.setPadding(dp(4), 0, dp(4), 0);
        Button vSave = smallButton("\u2B07 Save");
        vSave.setTextColor(GREEN);
        vSave.setOnClickListener(v -> viewerDeliver(0));
        Button vShare = smallButton("\u2197 Share");
        vShare.setTextColor(GREEN);
        vShare.setOnClickListener(v -> viewerDeliver(1));
        vbar.addView(vClose);
        vbar.addView(viewerTitle, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        vbar.addView(vSave);
        vbar.addView(vShare);
        viewerBox.addView(vbar);
        viewerBox.addView(viewerView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        viewerBox.setVisibility(viewerShown ? View.VISIBLE : View.GONE);
        root.addView(viewerBox, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
        // Only a freshly created page is loaded. A page that survived the activity must NOT be
        // reloaded - that would kill whatever task is running inside it.
        if (newChat) chatView.loadUrl("file:///android_asset/app/index.html");
        if (newBrowser) browserView.loadUrl("about:blank"); // the app opens your home page from Settings
        chatView.setVisibility(browserShown ? View.GONE : View.VISIBLE);

        // Share a link into the app -> opens it in the built-in browser
        if (savedInstanceState == null) handleIntent(getIntent());
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == VOICE && voiceId != null) {
            String text = "";
            if (resultCode == RESULT_OK && data != null) {
                ArrayList<String> r = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                if (r != null && !r.isEmpty()) text = r.get(0);
            }
            JSONObject res = new JSONObject();
            try { res.put("text", text); } catch (Exception ignored) { }
            done(voiceId, res);
            voiceId = null;
            return;
        }
        if (requestCode == CAPTURE_PHOTO) {
            Uri out = cameraOutputUri;
            cameraOutputUri = null;
            if (fileCallback != null) {
                if (resultCode == RESULT_OK && out != null) {
                    fileCallback.onReceiveValue(new Uri[]{out});
                } else {
                    if (out != null) { try { getContentResolver().delete(out, null, null); } catch (Exception ignored) { } }
                    fileCallback.onReceiveValue(null);
                }
                fileCallback = null;
            }
            return;
        }
        if (requestCode != PICK_FILES || fileCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int n = data.getClipData().getItemCount();
                result = new Uri[n];
                for (int i = 0; i < n; i++) result[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
        }
        fileCallback.onReceiveValue(result);
        fileCallback = null;
    }

    // Shared by the chat page and the built-in browser: a page's <input type=file> opens Android's
    // picker, or the camera app when the input has capture="environment".
    private boolean handleFileChooser(ValueCallback<Uri[]> callback, FileChooserParams params) {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        fileCallback = callback;
        if (params != null && params.isCaptureEnabled()) {
            Uri out = createCameraUri();
            Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            if (out != null && cam.resolveActivity(getPackageManager()) != null) {
                cameraOutputUri = out;
                cam.putExtra(MediaStore.EXTRA_OUTPUT, out);
                cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                try {
                    startActivityForResult(cam, CAPTURE_PHOTO);
                    return true;
                } catch (Exception ignored) {
                    cameraOutputUri = null;
                }
            } else if (out != null) {
                try { getContentResolver().delete(out, null, null); } catch (Exception ignored) { }
            }
        }
        Intent i = new Intent(Intent.ACTION_GET_CONTENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(Intent.createChooser(i, "Attach files"), PICK_FILES);
        } catch (Exception e) {
            fileCallback = null;
            return false;
        }
        return true;
    }

    // Creates an empty image row in the gallery that the camera app can write into.
    // Android 10+ MediaStore insert works with no extra runtime permissions.
    private Uri createCameraUri() {
        try {
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, "kashmoni-" + System.currentTimeMillis() + ".jpg");
            cv.put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg");
            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/KashMoni");
            return getContentResolver().insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), cv);
        } catch (Exception e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ in-app voice typing
    private void voiceEvent(String type, String text) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", type);
            o.put("text", text == null ? "" : text);
            callJs("window.KMNative && KMNative.voice && KMNative.voice(" + JSONObject.quote(o.toString()) + ")");
        } catch (Exception ignored) { }
    }

    private String joined(String partial) {
        String base = voiceText.toString().trim();
        if (partial == null || partial.trim().isEmpty()) return base;
        return base.isEmpty() ? partial.trim() : base + " " + partial.trim();
    }

    private void startVoiceNow() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            voiceEvent("error", "unavailable");
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC_PERMISSION);
            return;
        }
        voiceActive = true;
        silentRetries = 0;
        voiceText.setLength(0);
        if (recognizer == null) {
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) { voiceEvent("listening", ""); }
                @Override public void onBeginningOfSpeech() { }
                @Override public void onRmsChanged(float rmsdB) { }
                @Override public void onBufferReceived(byte[] buffer) { }
                @Override public void onEndOfSpeech() { }
                @Override public void onEvent(int eventType, Bundle params) { }

                @Override public void onPartialResults(Bundle b) {
                    ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (r != null && !r.isEmpty()) voiceEvent("partial", joined(r.get(0)));
                }

                @Override public void onResults(Bundle b) {
                    ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (r != null && !r.isEmpty() && !r.get(0).trim().isEmpty()) {
                        String t = joined(r.get(0));
                        voiceText.setLength(0);
                        voiceText.append(t);
                        silentRetries = 0;
                    }
                    if (voiceActive) { listenOnce(); voiceEvent("partial", voiceText.toString()); }   // keep listening until you tap stop
                    else voiceEvent("final", voiceText.toString());
                }

                @Override public void onError(int error) {
                    boolean silence = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT;
                    if (voiceActive && silence && silentRetries < 2) { silentRetries++; listenOnce(); return; }
                    if (voiceActive && error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) { recognizer.cancel(); listenOnce(); return; }
                    boolean wasActive = voiceActive;
                    voiceActive = false;
                    if (silence || !wasActive) { voiceEvent("final", voiceText.toString()); return; }
                    String msg;
                    switch (error) {
                        case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: msg = "Microphone permission is off"; break;
                        case SpeechRecognizer.ERROR_NETWORK:
                        case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: msg = "No internet - download the offline speech pack in Android settings to type by voice offline"; break;
                        case SpeechRecognizer.ERROR_AUDIO: msg = "Microphone problem"; break;
                        default: msg = "Voice typing stopped (code " + error + ")";
                    }
                    if (voiceText.length() > 0) voiceEvent("final", voiceText.toString());
                    else voiceEvent("error", msg);
                }
            });
        }
        listenOnce();
    }

    private void listenOnce() {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        try { recognizer.startListening(i); }
        catch (Exception e) { voiceActive = false; voiceEvent("error", "Could not start voice typing: " + e.getMessage()); }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != MIC_PERMISSION) return;
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            boolean forWake = getSharedPreferences("kmwake", MODE_PRIVATE).getBoolean("startAfterMic", false);
            getSharedPreferences("kmwake", MODE_PRIVATE).edit().putBoolean("startAfterMic", false).apply();
            if (forWake) { WakeService.start(MainActivity.this); return; }
            startVoiceNow();
        }
        else voiceEvent("error", "Microphone permission denied - allow it in Android settings > Apps > Kash Moni AI");
    }

    @Override
    protected void onDestroy() {
        if (cur == this) cur = null;
        if (voiceActive) {                       // dictation was cut off by the screen going away
            voiceActive = false;
            voiceEvent("final", voiceText.toString());
        }
        if (recognizer != null) { recognizer.destroy(); recognizer = null; }
        // Let go of the views first: a child still holds its parent, and that parent holds this
        // (dying) activity. The page itself stays alive - see the static WebViews above.
        detachView(chatView);
        detachView(browserView);
        // Android can destroy this activity (reason "low-mem") to free memory while we are in the
        // background. That must NOT tear down the keep-alive service or the page, or the app loses
        // its protection exactly when a task is still running. Only a real finish stops it.
        if (isFinishing()) {
            KeepAliveService.stop(this);
            if (tts != null) { tts.shutdown(); tts = null; ttsReady = false; }
            if (chatView != null) { chatView.destroy(); chatView = null; }
            if (browserView != null) { browserView.destroy(); browserView = null; }
            if (viewerView != null) { viewerView.destroy(); viewerView = null; }
            viewerShown = false;
        }
        if (viewCtx != null) viewCtx.setBaseContext(appCtx);  // never keep a dead activity in there
        super.onDestroy();
    }

    @Override
    protected void onResume() {
        super.onResume();
        appForeground = true;
        callJs("window.KMResume && KMResume()");   // KMResume also pulls a waiting wake-word request
        pushWake(700);
    }

    // ------------------------------------------------------------------ wake word (WakeService)

    /** Called by WakeService when the wake phrase and a request were heard. fresh = start a new chat for it. */
    static void deliverWake(Context c, String cmd, boolean fresh) {
        pendingWake = (fresh ? "\001" : "") + cmd;   // SOH = open a new chat for this request
        pendingWakeAt = System.currentTimeMillis();
        if (cur == null) try {   // stay behind whatever the user is doing
            c.startActivity(new Intent(c, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
        } catch (Throwable ignored) { }
        pushWake(500);
        pushWake(1800);
        pushWake(4000);
    }

    /** Tell the page to take the waiting request (it does nothing when the page is not ready yet). */
    static void pushWake(long delayMs) {
        if (pendingWake == null) return;
        final MainActivity a = cur;
        if (a == null) return;
        a.ui.postDelayed(() -> {
            if (pendingWake == null) return;
            MainActivity b = cur;
            if (b != null) b.callJs("window.KMWakeFlush && KMWakeFlush()");
        }, Math.max(0, delayMs));
    }

    /** The request waiting for this page, or "" - taken once. Starts with SOH (0x01) when it must open a new chat. */
    static String takeWake() {
        String c = pendingWake;
        if (c == null) return "";
        if (System.currentTimeMillis() - pendingWakeAt > 60000) { pendingWake = null; return ""; }
        pendingWake = null;
        return c;
    }

    /** Android 13+: a "task finished" notice needs POST_NOTIFICATIONS. Ask when a task starts (twice at most). */
    private void askNotifyPermission() {
        try {
            if (Build.VERSION.SDK_INT < 33) return;
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
            android.content.SharedPreferences p = getSharedPreferences("kashmoni", MODE_PRIVATE);
            int n = p.getInt("notifyAsked", 0);
            if (n >= 2) return;
            p.edit().putInt("notifyAsked", n + 1).apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, Notifier.PERMISSION_REQ);
        } catch (Throwable ignored) { }
    }

    /** Ask once to be left running in the background (battery savers otherwise freeze or cut it off). */
    @SuppressLint("BatteryLife")
    private void askBatteryExemption() {
        try {
            if (!appForeground) return;
            android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
            if (pm.isIgnoringBatteryOptimizations(getPackageName())) return;
            android.content.SharedPreferences p = getSharedPreferences("kashmoni", MODE_PRIVATE);
            if (p.getBoolean("batteryAsked", false)) return;
            // not on top of the notification question: wait for a later task
            if (Build.VERSION.SDK_INT >= 33 && p.getInt("notifyAsked", 0) < 2
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
            p.edit().putBoolean("batteryAsked", true).apply();
            startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + getPackageName())));
        } catch (Throwable ignored) { }
    }

    @Override
    protected void onPause() {
        super.onPause();
        appForeground = false;
        CookieManager.getInstance().flush(); // save logins right away
        // Write a chat change that is still waiting on the JS debounce timer: the system may kill
        // this process while we sit in the background, and that timer would never fire.
        callJs("window.KMFlush && KMFlush()");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
    }

    private void handleIntent(Intent intent) {
        if (intent == null) return;
        // A recreated screen is handed the same intent again - never share the same link twice
        if (intent.getBooleanExtra("kmHandled", false)) return;
        intent.putExtra("kmHandled", true);
        String text = null;
        if (Intent.ACTION_SEND.equals(intent.getAction())) text = intent.getStringExtra(Intent.EXTRA_TEXT);
        else if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) text = intent.getData().toString();
        if (text == null) return;
        int i = text.indexOf("http");
        if (i >= 0) {
            String url = text.substring(i).split("\\s")[0];
            browserView.loadUrl(url);
            final String shared = text;
            ui.postDelayed(() -> callJs("window.KMApp && KMApp.onShared(" + JSONObject.quote(shared) + ")"), 1500);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupBrowser() {
        WebSettings s = browserView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setMediaPlaybackRequiresUserGesture(true);
        // Look like normal Chrome (helps some sites that refuse "in-app" browsers)
        s.setUserAgentString(s.getUserAgentString().replace("; wv", ""));
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(browserView, true);
        WebView.setWebContentsDebuggingEnabled(true);

        browserView.setWebChromeClient(new WebChromeClient() {
            // <input type=file> on a web page (upload buttons, Google Lens "Gallery"/"Camera"/"Files")
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return handleFileChooser(callback, params);
            }

            @Override
            public void onProgressChanged(WebView view, int p) {
                pageProgress = p;
                progress.setProgress(p);
                progress.setVisibility(p < 100 ? View.VISIBLE : View.GONE);
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("time", now());
                    o.put("level", m.messageLevel().name().toLowerCase(Locale.US));
                    o.put("text", m.message());
                    o.put("where", m.sourceId() + ":" + m.lineNumber());
                    synchronized (consoleLog) {
                        consoleLog.add(o);
                        if (consoleLog.size() > 400) consoleLog.remove(0);
                    }
                } catch (Exception ignored) { }
                return true;
            }
        });

        browserView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                pageLoading = true;
                urlBar.setText(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoading = false;
                urlBar.setText(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String scheme = request.getUrl().getScheme();
                if ("http".equals(scheme) || "https".equals(scheme)) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl())); } catch (Exception ignored) { }
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("id", "r" + System.nanoTime());
                    o.put("time", now());
                    o.put("method", req.getMethod());
                    o.put("url", req.getUrl().toString());
                    o.put("main", req.isForMainFrame());
                    synchronized (netLog) {
                        netLog.add(o);
                        if (netLog.size() > 600) netLog.remove(0);
                    }
                } catch (Exception ignored) { }
                return null; // let the WebView load it normally
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse res) {
                markNet(req.getUrl().toString(), "status", String.valueOf(res.getStatusCode()));
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                markNet(req.getUrl().toString(), "failed", String.valueOf(err.getDescription()));
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                return rendererGone(view, detail);
            }
        });
    }

    private void markNet(String url, String key, String value) {
        synchronized (netLog) {
            for (int i = netLog.size() - 1; i >= 0; i--) {
                JSONObject o = netLog.get(i);
                if (url.equals(o.optString("url")) && !o.has(key)) {
                    try { o.put(key, value); } catch (Exception ignored) { }
                    return;
                }
            }
        }
    }

    /** The document viewer's WebView: the helper's preview page opened in its clean #kmv mode. */
    @SuppressLint("SetJavaScriptEnabled")
    private void setupViewer() {
        WebSettings s = viewerView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        viewerView.setBackgroundColor(Color.BLACK);
        viewerView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        // Lets the preview page's "Open in another app" button ask the app (it calls KMViewer.openOriginal()).
        viewerView.addJavascriptInterface(new ViewerBridge(), "KMViewer");
        // Only the helper on this phone serves preview pages; nothing else may load in here.
        viewerView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                String u = req.getUrl() == null ? "" : req.getUrl().toString();
                if (u.contains("__download")) {   // the page's "Download" link
                    viewerDeliver(0);
                    return true;
                }
                if (u.startsWith("http://127.0.0.1") || u.startsWith("http://localhost")) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, req.getUrl())); } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req != null && !req.isForMainFrame()) return;
                toast("Could not open the preview" + (err == null || err.getDescription() == null ? "" : " (" + err.getDescription() + ")"));
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                return rendererGone(view, detail);
            }
        });
    }

    /** Show the viewer on a helper preview URL (the page itself switches to its clean #kmv mode). */
    private void openViewer(String url, String title) {
        if (viewerView == null || viewerBox == null) return;
        viewerUri = null;
        viewerSavedFor = "";
        viewerMime = "";
        viewerTitle.setText(title == null ? "" : title);
        viewerShown = true;
        viewerBox.setVisibility(View.VISIBLE);
        hideKeyboard();
        viewerView.loadUrl(url.contains("#") ? url : url + "#kmv");
    }

    private void closeViewer() {
        viewerShown = false;
        if (viewerBox != null) viewerBox.setVisibility(View.GONE);
        if (viewerView != null) viewerView.loadUrl("about:blank");
    }

    /** The original document behind the preview page that is open right now. */
    private String viewerDownloadUrl() {
        String u = viewerView == null ? null : viewerView.getUrl();
        if (u == null) return "";
        int h = u.indexOf('#');
        if (h >= 0) u = u.substring(0, h);
        int q = u.indexOf('?');
        if (q >= 0) u = u.substring(0, q);
        int sl = u.lastIndexOf('/');
        return sl > 0 ? u.substring(0, sl + 1) + "__download" : "";
    }

    /** Deliver the open document: 0 = save to Downloads, 1 = Android share sheet, 2 = open with another app. */
    private void viewerDeliver(final int mode) {
        final String dl = viewerDownloadUrl();
        if (dl.isEmpty()) { toast("Nothing to save"); return; }
        if (viewerUri != null && dl.equals(viewerSavedFor)) {
            if (mode == 1) { shareUri(viewerUri, viewerMime); return; }
            if (mode == 2) { openUri(viewerUri, viewerMime); return; }
        }
        if (viewerBusy) { toast("Still saving the file\u2026"); return; }
        viewerBusy = true;
        if (mode == 0) toast("Saving\u2026");
        new Thread(() -> {
            try {
                final Saved f = saveToDownloads(dl, "");
                ui.post(() -> {
                    viewerUri = f.uri;
                    viewerSavedFor = dl;
                    viewerMime = f.mime;
                    viewerBusy = false;
                    if (mode == 0) toast("Saved to " + f.where);
                    else if (mode == 1) { toast("Saved to " + f.where); shareUri(f.uri, f.mime); }
                    else openUri(f.uri, f.mime);
                });
            } catch (final Exception e) {
                ui.post(() -> {
                    viewerBusy = false;
                    toast("Could not save the file: " + shortErr(e));
                });
            }
        }).start();
    }

    /** The preview page's "Open in another app" button (JS: KMViewer.openOriginal()). */
    public class ViewerBridge {
        @JavascriptInterface
        public void openOriginal() { ui.post(() -> viewerDeliver(2)); }
    }

    private void shareUri(Uri uri, String mime) {
        if (uri == null) { toast("Share needs Android 10 or newer"); return; }
        try {
            Intent i = new Intent(Intent.ACTION_SEND);
            i.setType(mime == null || mime.isEmpty() ? "*/*" : mime);
            i.putExtra(Intent.EXTRA_STREAM, uri);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(i, "Share document"));
        } catch (Exception e) {
            toast("No app to share with");
        }
    }

    private void openUri(Uri uri, String mime) {
        if (uri == null) { toast("Opening in another app needs Android 10 or newer"); return; }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, mime == null || mime.isEmpty() ? "*/*" : mime);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(i, "Open with"));
        } catch (Exception e) {
            toast("No app on the phone can open this file");
        }
    }

    private static String shortErr(Exception e) {
        String m = e.getMessage();
        return e.getClass().getSimpleName() + (m == null ? "" : ": " + m);
    }

    private static class Saved { String where; Uri uri; String mime; }

    private static String mimeFor(String name) {
        String n = name.toLowerCase(Locale.US);
        int d = n.lastIndexOf('.');
        String e = d < 0 ? "" : n.substring(d + 1);
        switch (e) {
            case "pdf": return "application/pdf";
            case "doc": return "application/msword";
            case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            case "xls": return "application/vnd.ms-excel";
            case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            case "ppt": return "application/vnd.ms-powerpoint";
            case "pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
            case "odt": return "application/vnd.oasis.opendocument.text";
            case "ods": return "application/vnd.oasis.opendocument.spreadsheet";
            case "odp": return "application/vnd.oasis.opendocument.presentation";
            case "rtf": return "application/rtf";
            case "csv": return "text/csv";
            case "md": return "text/markdown";
            case "txt": return "text/plain";
            case "json": return "application/json";
            case "zip": return "application/zip";
            case "png": return "image/png";
            case "jpg": case "jpeg": return "image/jpeg";
            default: return "application/octet-stream";
        }
    }

    /** The file name from a Content-Disposition header ("attachment; filename=\u2026"). */
    private static String nameFromDisposition(String disp) {
        if (disp == null) return "";
        try {
            int i = disp.indexOf("filename*=");
            if (i >= 0) {
                String v = disp.substring(i + 10).split(";")[0].trim();
                int q = v.indexOf("''");
                if (q >= 0) v = v.substring(q + 2);
                return java.net.URLDecoder.decode(v, "UTF-8");
            }
            i = disp.indexOf("filename=");
            if (i >= 0) {
                String v = disp.substring(i + 9).split(";")[0].trim();
                if (v.length() > 1 && v.startsWith("\"") && v.endsWith("\"")) v = v.substring(1, v.length() - 1);
                return v;
            }
        } catch (Exception ignored) { }
        return "";
    }

    /**
     * Download url into Downloads (MediaStore on Android 10+, the app folder before that).
     * filename: "name.ext", or "sub/name.ext" for a Downloads subfolder; empty = take the name
     * from the server's Content-Disposition (the document viewer's Save / Share).
     */
    private Saved saveToDownloads(String url, String filename) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(20000);
            c.setReadTimeout(120000);
            int status = c.getResponseCode();
            if (status >= 400) throw new Exception("HTTP " + status);
            String sub = "";
            String name = filename == null ? "" : filename;
            int slash = name.lastIndexOf('/');
            if (slash >= 0) { sub = name.substring(0, slash); name = name.substring(slash + 1); }
            name = name.trim();
            if (name.isEmpty()) name = nameFromDisposition(c.getHeaderField("Content-Disposition")).trim();
            if (name.isEmpty()) name = "document";
            name = name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
            if (name.startsWith(".")) name = "document" + name;
            String mime = mimeFor(name);
            Saved f = new Saved();
            f.mime = mime;
            OutputStream out;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + (sub.isEmpty() ? "" : "/" + sub));
                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) throw new Exception("Could not create the file in Downloads");
                out = getContentResolver().openOutputStream(uri);
                if (out == null) {
                    try { getContentResolver().delete(uri, null, null); } catch (Exception ignored) { }
                    throw new Exception("Could not write to Downloads");
                }
                f.uri = uri;
                f.where = "Downloads/" + (sub.isEmpty() ? "" : sub + "/") + name;
            } else {
                File dir = new File(getExternalFilesDir(null), sub);
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                File file = new File(dir, name);
                out = new FileOutputStream(file);
                f.where = file.getAbsolutePath();
            }
            try (InputStream in = c.getInputStream(); OutputStream o = out) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
            }
            return f;
        } finally {
            c.disconnect();
        }
    }

    // ------------------------------------------------------------------ helpers
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private String now() { return new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date()); }

    private Button smallButton(String text) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(14);
        b.setTextColor(Color.WHITE);
        b.setBackgroundColor(Color.TRANSPARENT);
        b.setMinWidth(dp(40));
        b.setMinimumWidth(dp(40));
        b.setPadding(dp(8), 0, dp(8), 0);
        return b;
    }

    private void toast(String msg) {
        ui.post(() -> { try { Toast.makeText(getApplicationContext(), msg, Toast.LENGTH_SHORT).show(); } catch (Exception ignored) { } });
    }

    private static String fixUrl(String t) {
        if (t.matches("^[a-zA-Z][a-zA-Z0-9+.-]*://.*")) return t;
        if (t.contains(" ") || !t.contains(".")) {
            try { return "https://duckduckgo.com/?q=" + java.net.URLEncoder.encode(t, "UTF-8"); } catch (Exception e) { return t; }
        }
        if (t.startsWith("localhost") || t.startsWith("127.") || t.startsWith("192.168.") || t.startsWith("10.")) return "http://" + t;
        return "https://" + t;
    }

    private void hideKeyboard() {
        InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) imm.hideSoftInputFromWindow(urlBar.getWindowToken(), 0);
    }

    private void showChat(boolean show) {
        browserShown = !show;
        chatView.setVisibility(show ? View.VISIBLE : View.GONE);
        if (show) hideKeyboard();
        callJs("window.KMApp && KMApp.onView(" + (show ? "'chat'" : "'browser'") + ")");
    }

    /** A surviving WebView is still parented to the destroyed activity's view tree: free it first. */
    private boolean detachView(WebView v) {
        if (v == null) return false;
        try {
            ViewGroup p = (ViewGroup) v.getParent();
            if (p != null) p.removeView(v);
            return v.getParent() == null;
        } catch (Exception e) { return false; }
    }

    private void callJs(String js) {
        final WebView w = chatView;
        if (w == null) return;
        ui.post(() -> { if (w != null) w.evaluateJavascript(js, null); });
    }

    /** Send a result back to the JS app: KMNative.done(id, jsonString) */
    private void done(String id, JSONObject result) {
        callJs("window.KMNative && KMNative.done(" + JSONObject.quote(id) + "," + JSONObject.quote(result.toString()) + ")");
    }

    private JSONObject err(String msg) {
        JSONObject o = new JSONObject();
        try { o.put("error", msg); } catch (Exception ignored) { }
        return o;
    }

    @Override
    public void onBackPressed() {
        if (viewerShown) { closeViewer(); return; }
        if (chatView.getVisibility() != View.VISIBLE) {
            if (browserView.canGoBack()) browserView.goBack();
            else showChat(true);
        } else {
            callJs("window.KMApp && KMApp.onBack()");
        }
    }

    // ------------------------------------------------------------------ JS bridge
    public class Bridge {

        // A saved string value longer than this is a photo (base64) - the old state file grew to
        // 88 MB of them and the app died loading/saving it. Big values are dropped on the way in
        // and the JS side slims them on the way out.
        private static final int MAX_STATE_STRING = 20000;

        @JavascriptInterface
        public String loadState() {
            File f = new File(getFilesDir(), "state.json");
            if (!f.exists()) return "{}";
            try (java.io.Reader r = new java.io.InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8)) {
                StringBuilder sb = new StringBuilder((int) Math.min(4 * 1024 * 1024, Math.max(1024, f.length())));
                StringBuilder cur = new StringBuilder();   // current JSON string body while it is short enough
                char[] buf = new char[65536];
                boolean inStr = false, esc = false, huge = false;
                int n;
                while ((n = r.read(buf)) > 0) {
                    for (int i = 0; i < n; i++) {
                        char c = buf[i];
                        if (!inStr) {
                            if (c == '"') { inStr = true; esc = false; huge = false; cur.setLength(0); }
                            sb.append(c);
                            continue;
                        }
                        if (esc) { esc = false; if (!huge) { cur.append(c); if (cur.length() > MAX_STATE_STRING) { huge = true; cur.setLength(0); } } continue; }
                        if (c == '\\') { esc = true; if (!huge) cur.append(c); continue; }
                        if (c == '"') {
                            inStr = false;
                            sb.append(huge ? "[photo or file dropped: too big to keep]" : cur).append('"');
                            cur.setLength(0);
                            continue;
                        }
                        if (!huge) { cur.append(c); if (cur.length() > MAX_STATE_STRING) { huge = true; cur.setLength(0); } }
                    }
                }
                return sb.toString();
            } catch (Exception e) { return "{}"; }
        }

        private final Object saveLock = new Object();
        private String savePending = null;
        private boolean saveRunning = false;

        // One writer only, and it always writes the newest state: a save used to start a new
        // thread every time, so a burst of saves held several whole copies of the state in the
        // heap at once (heap 235/256 MB, fatal OOM in getBytes). The bytes are streamed now, so
        // there is never a second multi-megabyte copy of the text.
        @JavascriptInterface
        public void saveState(String json) {
            if (json == null) return;
            synchronized (saveLock) {
                savePending = json;
                if (saveRunning) return;
                saveRunning = true;
            }
            try {
                new Thread(() -> {
                    while (true) {
                        String data;
                        synchronized (saveLock) {
                            data = savePending;
                            savePending = null;
                            if (data == null) { saveRunning = false; return; }
                        }
                        if (data.length() > 4000000) diag("SAVE STATE still big: " + data.length() + " chars");
                        File tmp = new File(getFilesDir(), "state.json.tmp");
                        try (java.io.Writer w = new java.io.OutputStreamWriter(new FileOutputStream(tmp), StandardCharsets.UTF_8)) {
                            w.write(data);
                        } catch (Throwable e) {
                            diag("SAVE STATE failed (" + data.length() + " chars): " + e);
                            synchronized (saveLock) { savePending = null; saveRunning = false; }
                            return;
                        }
                        if (!tmp.renameTo(new File(getFilesDir(), "state.json"))) diag("SAVE STATE rename failed (" + data.length() + " chars)");
                    }
                }, "km-save").start();
            } catch (Throwable t) {
                synchronized (saveLock) { saveRunning = false; }
                diag("SAVE STATE no thread: " + t);
            }
        }

        // The JS side could not read state.json: keep a copy before anything can overwrite it.
        @JavascriptInterface
        public void keepBrokenState() {
            File f = new File(getFilesDir(), "state.json");
            if (!f.exists()) return;
            File b = new File(getFilesDir(), "state.broken.json");
            try {
                //noinspection ResultOfMethodCallIgnored
                b.delete();
                try (java.io.InputStream in = new FileInputStream(f); java.io.OutputStream out = new FileOutputStream(b)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                diag("LOAD STATE failed: kept a copy as state.broken.json (" + b.length() + " bytes)");
            } catch (Throwable e) { diag("keepBrokenState failed: " + e); }
        }

        @JavascriptInterface
        public void toast(String msg) {
            ui.post(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public void exitApp() { ui.post(() -> moveTaskToBack(true)); }

        @JavascriptInterface
        public void showBrowser() { ui.post(() -> showChat(false)); }

        @JavascriptInterface
        public void showChatView() { ui.post(() -> showChat(true)); }

        @JavascriptInterface
        public void openExternal(String url) {
            ui.post(() -> {
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) { }
            });
        }

        /** Generic HTTP request without browser CORS limits. */
        @JavascriptInterface
        public void http(String id, String method, String url, String headersJson, String body, int timeoutSec) {
            new Thread(() -> {
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(url).openConnection();
                    activeHttp.put(id, c);
                    if (cancelled.contains(id)) return;
                    c.setRequestMethod(method == null || method.isEmpty() ? "GET" : method);
                    int secs = Math.max(3, timeoutSec);      // a quick "are you there?" must give up quickly
                    c.setConnectTimeout(Math.min(20, secs) * 1000);
                    c.setReadTimeout(secs * 1000);
                    c.setInstanceFollowRedirects(true);
                    c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) KashMoniAI/1.0");
                    if (headersJson != null && !headersJson.isEmpty()) {
                        JSONObject h = new JSONObject(headersJson);
                        Iterator<String> keys = h.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            c.setRequestProperty(k, h.getString(k));
                        }
                    }
                    if (body != null && !body.isEmpty()) {
                        c.setDoOutput(true);
                        try (OutputStream os = c.getOutputStream()) {
                            os.write(body.getBytes(StandardCharsets.UTF_8));
                        }
                    }
                    int status = c.getResponseCode();
                    InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                    String text = in == null ? "" : new String(readAll(in), StandardCharsets.UTF_8);
                    JSONObject res = new JSONObject();
                    res.put("status", status);
                    res.put("body", text);
                    JSONObject hdr = new JSONObject();
                    for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                        if (e.getKey() != null && e.getValue() != null && !e.getValue().isEmpty())
                            hdr.put(e.getKey().toLowerCase(Locale.US), e.getValue().get(0));
                    }
                    res.put("headers", hdr);
                    if (!cancelled.contains(id)) done(id, res);
                } catch (Exception e) {
                    if (!cancelled.contains(id)) done(id, err(e.getClass().getSimpleName() + ": " + e.getMessage()));
                } finally {
                    activeHttp.remove(id);
                    cancelled.remove(id);
                    if (c != null) c.disconnect();
                }
            }).start();
        }

        @JavascriptInterface
        public void cancel(String id) {
            cancelled.add(id);
            disconnect(id);
        }

        /** Background wake-word listener. on=false always stops it; returns true when the service was started. */
        @JavascriptInterface
        public boolean wake(boolean on, String phrase) {
            String ph = phrase == null ? "" : phrase.trim().toLowerCase();
            if (ph.isEmpty()) ph = "kash";
            getSharedPreferences("kmwake", MODE_PRIVATE).edit().putString("phrase", ph).apply();
            if (!on) { WakeService.stop(MainActivity.this); return false; }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                getSharedPreferences("kmwake", MODE_PRIVATE).edit().putBoolean("startAfterMic", true).apply();
                ui.post(() -> requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC_PERMISSION));
                return false;
            }
            if (android.os.Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ui.post(() -> { try { askNotifyPermission(); } catch (Throwable ignored) { } });
            }
            WakeService.start(MainActivity.this);
            return true;
        }

        @JavascriptInterface
        public boolean wakeRunning() { return WakeService.running; }

        /** The wake-word request waiting for the page ("" when none) - taken once. */
        @JavascriptInterface
        public String takeWake() { return MainActivity.takeWake(); }

        /** One-time settings migration: true the first time this key is asked for. */
        @JavascriptInterface
        public boolean migrate(String key) {
            SharedPreferences p = getSharedPreferences("kmprefs", MODE_PRIVATE);
            String k = "mig_" + key;
            if (p.getBoolean(k, false)) return false;
            p.edit().putBoolean(k, true).apply();
            return true;
        }

        /** Stop everything that is still in flight (the Stop button, or a fresh page). */
        @JavascriptInterface
        public void cancelAll() {
            for (String id : new ArrayList<>(activeHttp.keySet())) cancel(id);
            cancelled.retainAll(activeHttp.keySet());
        }

        /** Cut a live connection; its blocked read throws at once. Never block the JS thread. */
        private void disconnect(String id) {
            final HttpURLConnection c = activeHttp.get(id);
            if (c == null) return;
            new Thread(() -> { try { c.disconnect(); } catch (Exception ignored) { } }).start();
        }

        /** A task started/finished: keep the app alive in the background while it runs. */
        @JavascriptInterface
        public void taskBusy(boolean busy) {
            taskRunning = busy;
            ui.post(() -> { if (chatView instanceof TaskWebView) ((TaskWebView) chatView).refresh(); });
            if (busy) {
                KeepAliveService.start(MainActivity.this);
                ui.post(() -> { askNotifyPermission(); askBatteryExemption(); });
            }
            else KeepAliveService.stop(MainActivity.this);
        }

        /** "Task finished" notice (JS: native.notify). Silent no-op when notifications are not allowed. */
        @JavascriptInterface
        public void notifyDone(String title, String body, String tag) {
            Notifier.done(getApplicationContext(), title, body, tag);
        }

        /** True while the screen is in front of the user, so JS can skip a notice it does not need. */
        @JavascriptInterface
        public boolean isForeground() { return appForeground; }

        @JavascriptInterface
        public int appBuild() {
            try {
                return (int) getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode();
            } catch (Exception e) { return 0; }
        }

        /** In-app voice typing: words stream to KMNative.voice() as you speak. */
        @JavascriptInterface
        public void voiceStart() { ui.post(() -> startVoiceNow()); }

        @JavascriptInterface
        public void voiceStop() {
            ui.post(() -> {
                voiceActive = false;
                if (recognizer != null) recognizer.stopListening();
                else voiceEvent("final", voiceText.toString());
            });
        }

        /** Speech to text using Android's built-in voice typing popup (fallback). */
        @JavascriptInterface
        public void voiceInput(String id) {
            ui.post(() -> {
                Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                i.putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak to Kash Moni");
                voiceId = id;
                try {
                    startActivityForResult(i, VOICE);
                } catch (Exception e) {
                    voiceId = null;
                    done(id, err("Voice typing is not available on this phone (install/enable Google voice typing)."));
                }
            });
        }

        /** Read text aloud. */
        @JavascriptInterface
        public void speak(String text) {
            ui.post(() -> {
                if (tts == null) {
                    tts = new TextToSpeech(appCtx != null ? appCtx : getApplicationContext(), status -> {
                        ttsReady = status == TextToSpeech.SUCCESS;
                        if (ttsReady) tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "km");
                    });
                } else if (ttsReady) {
                    tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "km");
                }
            });
        }

        @JavascriptInterface
        public void say(String s) { WakeService.say(s, null); }
        @JavascriptInterface
        public void sayClip(String text, String b64) { WakeService.say(text, b64); }
        @JavascriptInterface
        public void sayDone() { WakeService.say(null, null); }
        @JavascriptInterface
        public String phone(String json) { return KMAccess.run(getApplicationContext(), json); }

        @JavascriptInterface
        public void stopSpeaking() {
            ui.post(() -> { if (tts != null) tts.stop(); });
        }

        /** Streaming HTTP (for live AI replies): sends lines to KMNative.chunk(id, text) as they arrive. */
        @JavascriptInterface
        public void httpStream(String id, String method, String url, String headersJson, String body) {
            new Thread(() -> {
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(url).openConnection();
                    activeHttp.put(id, c);
                    if (cancelled.contains(id)) return;
                    c.setRequestMethod(method == null || method.isEmpty() ? "POST" : method);
                    c.setConnectTimeout(20000);
                    // OpenRouter keeps sending while the model works, so this much silence means the
                    // connection died (network switch, phone dozing): fail, and the app retries.
                    c.setReadTimeout(120000);
                    if (headersJson != null && !headersJson.isEmpty()) {
                        JSONObject h = new JSONObject(headersJson);
                        Iterator<String> keys = h.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            c.setRequestProperty(k, h.getString(k));
                        }
                    }
                    if (body != null && !body.isEmpty()) {
                        c.setDoOutput(true);
                        try (OutputStream os = c.getOutputStream()) {
                            os.write(body.getBytes(StandardCharsets.UTF_8));
                        }
                    }
                    int status = c.getResponseCode();
                    JSONObject res = new JSONObject();
                    res.put("status", status);
                    if (status >= 400) {
                        InputStream es = c.getErrorStream();
                        res.put("body", es == null ? "" : new String(readAll(es), StandardCharsets.UTF_8));
                        if (!cancelled.contains(id)) done(id, res);
                        return;
                    }
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
                        StringBuilder batch = new StringBuilder();
                        long last = System.currentTimeMillis();
                        String line;
                        while ((line = br.readLine()) != null) {
                            if (cancelled.contains(id)) break;
                            if (line.isEmpty()) continue;
                            if (batch.length() > 0) batch.append('\n');
                            batch.append(line);
                            long now = System.currentTimeMillis();
                            // send now if 50 ms passed, the batch is big, or nothing more is waiting (don't hold text back)
                            if (now - last > 50 || batch.length() > 8000 || !br.ready()) {
                                final String text = batch.toString();
                                callJs("window.KMNative && KMNative.chunk(" + JSONObject.quote(id) + "," + JSONObject.quote(text) + ")");
                                batch.setLength(0);
                                last = now;
                            }
                        }
                        if (batch.length() > 0) {
                            callJs("window.KMNative && KMNative.chunk(" + JSONObject.quote(id) + "," + JSONObject.quote(batch.toString()) + ")");
                        }
                    }
                    if (!cancelled.contains(id)) done(id, res);
                } catch (Exception e) {
                    if (!cancelled.contains(id)) done(id, err(e.getClass().getSimpleName() + ": " + e.getMessage()));
                } finally {
                    activeHttp.remove(id);
                    cancelled.remove(id);
                    if (c != null) c.disconnect();
                }
            }).start();
        }

        /** Save base64 data (images, 3D models) into Downloads/<filename>. */
        @JavascriptInterface
        public void saveFile(String id, String filename, String base64) {
            new Thread(() -> {
                try {
                    byte[] data = Base64.decode(base64, Base64.DEFAULT);
                    String name = filename, sub = "";
                    int slash = filename.lastIndexOf('/');
                    if (slash > 0) { sub = filename.substring(0, slash); name = filename.substring(slash + 1); }
                    String where;
                    if (Build.VERSION.SDK_INT >= 29) {
                        ContentValues v = new ContentValues();
                        v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                        String mime = name.endsWith(".png") ? "image/png" : name.endsWith(".jpg") ? "image/jpeg"
                                : name.endsWith(".glb") ? "model/gltf-binary" : "application/octet-stream";
                        v.put(MediaStore.Downloads.MIME_TYPE, mime);
                        v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + (sub.isEmpty() ? "" : "/" + sub));
                        Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                        if (uri == null) { done(id, err("Could not create the file in Downloads")); return; }
                        try (OutputStream o = getContentResolver().openOutputStream(uri)) { o.write(data); }
                        where = "Downloads/" + (sub.isEmpty() ? "" : sub + "/") + name;
                    } else {
                        File dir = new File(getExternalFilesDir(null), sub);
                        //noinspection ResultOfMethodCallIgnored
                        dir.mkdirs();
                        File f = new File(dir, name);
                        try (OutputStream o = new FileOutputStream(f)) { o.write(data); }
                        where = f.getAbsolutePath();
                    }
                    JSONObject res = new JSONObject();
                    res.put("ok", true);
                    res.put("path", where);
                    done(id, res);
                    toast("Saved to " + where);
                } catch (Exception e) {
                    done(id, err(e.getClass().getSimpleName() + ": " + e.getMessage()));
                }
            }).start();
        }

        /** Download a URL into Downloads/<filename> (filename may contain one folder). */
        @JavascriptInterface
        public void download(String id, String url, String filename) {
            new Thread(() -> {
                try {
                    Saved f = saveToDownloads(url, filename);
                    JSONObject res = new JSONObject();
                    res.put("ok", true);
                    res.put("path", f.where);
                    done(id, res);
                    ui.post(() -> toast("Saved to " + f.where));
                } catch (Exception e) {
                    done(id, err(shortErr(e)));
                }
            }).start();
        }

        /** Open the full-screen in-app document viewer on a preview URL (helper page, #kmv mode). */
        @JavascriptInterface
        public void openPreview(String url, String title) {
            ui.post(() -> openViewer(url, title));
        }

        /** Close the document viewer. */
        @JavascriptInterface
        public void closePreview() {
            ui.post(() -> closeViewer());
        }

        /** Control the built-in browser. action: open, eval, state, back, reload, screenshot, console, network, clear */
        @JavascriptInterface
        public void browser(String id, String action, String argsJson) {
            ui.post(() -> {
                try {
                    JSONObject a = argsJson == null || argsJson.isEmpty() ? new JSONObject() : new JSONObject(argsJson);
                    JSONObject res = new JSONObject();
                    switch (action) {
                        case "open":
                            browserView.loadUrl(fixUrl(a.optString("url")));
                            res.put("ok", true);
                            done(id, res);
                            break;
                        case "eval":
                            browserView.evaluateJavascript(a.optString("code"), new ValueCallback<String>() {
                                @Override
                                public void onReceiveValue(String value) {
                                    JSONObject r = new JSONObject();
                                    try { r.put("value", value == null ? "null" : value); } catch (Exception ignored) { }
                                    done(id, r);
                                }
                            });
                            break;
                        case "state":
                            res.put("url", browserView.getUrl() == null ? "" : browserView.getUrl());
                            res.put("title", browserView.getTitle() == null ? "" : browserView.getTitle());
                            res.put("progress", pageProgress);
                            res.put("loading", pageLoading || pageProgress < 100);
                            res.put("canGoBack", browserView.canGoBack());
                            res.put("visible", chatView.getVisibility() != View.VISIBLE);
                            done(id, res);
                            break;
                        case "back":
                            if (browserView.canGoBack()) browserView.goBack();
                            res.put("ok", true);
                            done(id, res);
                            break;
                        case "reload":
                            browserView.reload();
                            res.put("ok", true);
                            done(id, res);
                            break;
                        case "screenshot": {
                            int w = browserView.getWidth(), h = browserView.getHeight();
                            if (w <= 0 || h <= 0) { done(id, err("Browser is not laid out yet")); break; }
                            Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                            Canvas cv = new Canvas(bmp);
                            cv.drawColor(Color.WHITE);
                            browserView.draw(cv);
                            int maxW = 720;
                            if (w > maxW) {
                                Bitmap scaled = Bitmap.createScaledBitmap(bmp, maxW, Math.round(h * (maxW / (float) w)), true);
                                bmp.recycle();
                                bmp = scaled;
                            }
                            ByteArrayOutputStream bos = new ByteArrayOutputStream();
                            bmp.compress(Bitmap.CompressFormat.JPEG, 60, bos);
                            bmp.recycle();
                            res.put("dataUrl", "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP));
                            done(id, res);
                            break;
                        }
                        case "console": {
                            JSONArray arr = new JSONArray();
                            synchronized (consoleLog) { for (JSONObject o : consoleLog) arr.put(o); }
                            res.put("items", arr);
                            done(id, res);
                            break;
                        }
                        case "network": {
                            JSONArray arr = new JSONArray();
                            synchronized (netLog) { for (JSONObject o : netLog) arr.put(o); }
                            res.put("items", arr);
                            done(id, res);
                            break;
                        }
                        case "clear":
                            synchronized (consoleLog) { consoleLog.clear(); }
                            synchronized (netLog) { netLog.clear(); }
                            res.put("ok", true);
                            done(id, res);
                            break;
                        default:
                            done(id, err("unknown browser action " + action));
                    }
                } catch (Exception e) {
                    done(id, err(e.getClass().getSimpleName() + ": " + e.getMessage()));
                }
            });
        }
    }

    private static byte[] readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        return bos.toByteArray();
    }
}

// Promise wrapper around the Java bridge (window.KMAndroid) in MainActivity.java.
// Diagnostics that always reach the app's log (MainActivity writes console messages to
// app-log.txt). A local helper on purpose: the shared kmtrace() lives in sidepanel.js and is
// not in this module's scope once everything is bundled, so `typeof kmtrace === "function"`
// was always false and every state trace was silently dropped.
function trace(...a) { try { console.info("KMTRACE " + a.join(" ")); } catch { /* ignore */ } }
// The newest chats of a state, short: "1a2b3c 12-22 17:05 12m | ..."
function chatDigest(chats, n = 6) {
  try {
    const p = (x) => String(x).padStart(2, "0");
    const stamp = (t) => { const d = new Date(t || 0); return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
    return Object.values(chats || {}).sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, n)
      .map((c) => `${String(c.id || "?").slice(0, 6)}[${stamp(c.updated)} ${(c.messages || []).length}m ${c.project ? "proj " : ""}${c.running ? "running " : ""}${(c.title || "").slice(0, 18)}]`).join(" ");
  } catch (e) { return "digest failed " + e; }
}
const pending = new Map();
let seq = 0;

const streams = new Map();
let voiceHandler = null;

window.KMNative = {
  voice(json) {
    let e = {};
    try { e = JSON.parse(json); } catch { return; }
    if (voiceHandler) voiceHandler(e);
    if (e.type === "final" || e.type === "error") voiceHandler = null;
  },
  chunk(id, text) {
    const fn = streams.get(id);
    if (fn) for (const line of String(text).split("\n")) fn(line);
  },
  done(id, json) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    let v;
    try { v = JSON.parse(json); } catch { v = { error: "Bad reply from app" }; }
    p(v);
  },
};

function bridge() {
  if (!window.KMAndroid) throw new Error("Native bridge missing (not running inside the Kash Moni app).");
  return window.KMAndroid;
}

function call(fnName, ...args) {
  return new Promise((resolve) => {
    const id = "n" + (++seq);
    pending.set(id, resolve);
    bridge()[fnName](id, ...args);
  });
}

const aborted = () => new DOMException("Stopped", "AbortError");
const live = new Set(); // ids of native requests still in flight (so Stop can cut them)

// A bridge call that really stops on abort: the native side is told to disconnect too.
function callAbortable(fnName, args, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(aborted()); return; }
    const id = "n" + (++seq);
    const onAbort = () => {
      pending.delete(id);
      live.delete(id);
      try { bridge().cancel(id); } catch { /* older app */ }
      reject(aborted());
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    live.add(id);
    pending.set(id, (v) => {
      live.delete(id);
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve(v);
    });
    bridge()[fnName](id, ...args);
  });
}

export const native = {
  // fetch()-like: returns { ok, status, text(), json(), headers.get() }
  async http(url, opts = {}) {
    const headers = {};
    if (opts.headers) for (const [k, v] of Object.entries(opts.headers)) headers[k] = String(v);
    const r = await callAbortable("http", [opts.method || "GET", String(url), JSON.stringify(headers), opts.body || "", opts.timeout || 300], opts.signal);
    if (r.error) throw new TypeError("Failed to fetch: " + r.error);
    const h = r.headers || {};
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      text: async () => r.body,
      json: async () => JSON.parse(r.body),
      headers: { get: (k) => h[String(k).toLowerCase()] || null },
    };
  },
  // Streaming request: onLine(line) for every line received. Resolves { status, text } at the end.
  stream(url, opts = {}, onLine) {
    const headers = {};
    if (opts.headers) for (const [k, v] of Object.entries(opts.headers)) headers[k] = String(v);
    const id = "s" + (++seq);
    const signal = opts.signal;
    if (signal && signal.aborted) return Promise.reject(aborted());
    streams.set(id, onLine);
    live.add(id);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        try { bridge().cancel(id); } catch { /* ignore */ }
        streams.delete(id); pending.delete(id); live.delete(id);
        reject(aborted());
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      pending.set(id, (r) => {
        streams.delete(id); live.delete(id);
        if (signal) signal.removeEventListener("abort", onAbort);
        if (r.error) reject(new TypeError("Failed to fetch: " + r.error));
        else resolve({ status: r.status, text: r.body || "" });
      });
      bridge().httpStream(id, opts.method || "POST", String(url), JSON.stringify(headers), opts.body || "");
    });
  },
  browser(action, args = {}) { return call("browser", action, JSON.stringify(args)); },
  async download(url, filename) {
    const r = await call("download", url, filename);
    if (r.error) throw new Error(r.error);
    return r.path;
  },
  async saveFile(filename, base64) {
    const r = await call("saveFile", filename, base64);
    if (r.error) throw new Error(r.error);
    return r.path;
  },
  // Cut every HTTP request still running in the app (Stop button). The JS side has already
  // been rejected by abort(); this makes sure no thread/connection keeps going in the app.
  cancelAll() {
    live.clear();
    try { bridge().cancelAll(); } catch { /* older app build */ }
  },
  // A freshly loaded page: nothing from an earlier page should still be running in Java.
  reset() {
    pending.clear(); streams.clear(); live.clear();
    try { bridge().cancelAll(); } catch { /* older app */ }
    try { bridge().taskBusy(false); } catch { /* ignore */ }
  },
  taskBusy(on) { try { bridge().taskBusy(!!on); } catch { /* older app */ } },
  appBuild() { try { return Number(bridge().appBuild()) || 0; } catch { return 0; } },
  openExternal(url) { try { bridge().openExternal(String(url)); } catch { /* ignore */ } },
  async voiceInput() {
    const r = await call("voiceInput");
    if (r.error) throw new Error(r.error);
    return r.text || "";
  },
  voiceStart(onEvent) { voiceHandler = onEvent; try { bridge().voiceStart(); } catch (e) { onEvent({ type: "error", text: "unavailable" }); } },
  voiceStop() { try { bridge().voiceStop(); } catch { /* ignore */ } },
  say(t) { bridge().say(String(t)); },
  sayClip(t, a) { bridge().sayClip(String(t), String(a)); },
  sayDone() { bridge().sayDone(); },
  phone(args) { return String(bridge().phone(JSON.stringify(args))); },
  speak(text) { try { bridge().speak(String(text)); } catch { /* ignore */ } },
  stopSpeaking() { try { bridge().stopSpeaking(); } catch { /* ignore */ } },
  // Background wake word (foreground service with the microphone). Returns true when it is listening.
  wake(on, word) { try { const b = bridge(); return b && typeof b.wake === "function" ? !!b.wake(!!on, String(word || "kash")) : false; } catch { return false; } },
  wakeRunning() { try { const b = bridge(); return !!(b && typeof b.wakeRunning === "function" && b.wakeRunning()); } catch { return false; } },
  // The wake-word request waiting for this page ("" when none) - taken once.
  takeWake() { try { const b = bridge(); return b && typeof b.takeWake === "function" ? String(b.takeWake() || "") : ""; } catch { return ""; } },
  // One-time settings migration: true only the first time this key is asked for.
  migrate(key) { try { const b = bridge(); return !!(b && typeof b.migrate === "function" && b.migrate(String(key))); } catch { return false; } },
  stateLoadFailed: false,   // the saved history could not be read: it must not be overwritten
  loadState() {
    let raw = "";
    try {
      raw = bridge().loadState() || "{}";
      const o = JSON.parse(raw);
      trace("load state", raw.length, "chars,", Object.keys(o.km_chats || {}).length, "chats, current", String(o.km_current || "none").slice(0, 8), "app", native.appBuild());
      trace("load chats", chatDigest(o.km_chats));
      return o;
    } catch (e) {
      // Never let a bad read wipe the history: keep the file aside and save nothing this session.
      native.stateLoadFailed = true;
      trace("LOAD STATE FAILED", raw.length, "chars:", String((e && e.message) || e));
      try { const b = bridge(); if (b.keepBrokenState) b.keepBrokenState(); } catch { /* older app build */ }
      try { native.toast("Your saved history could not be read. Nothing new is saved until you reopen the app."); } catch { /* ignore */ }
      return {};
    }
  },
  // With a limit: writes nothing and returns false when the text is longer, so the caller can trim.
  saveState(obj, limit) {
    // After a failed read the chats in memory are not the saved ones - writing now would erase them.
    if (native.stateLoadFailed) { trace("save state SKIPPED, load failed"); return true; }
    const json = JSON.stringify(obj);
    if (limit && json.length > limit) return false;
    // Log at most once a minute: every log line is also written to a file on the phone.
    if (Date.now() - (native.tracedAt || 0) > 60000) {
      native.tracedAt = Date.now();
      trace("save state", json.length, "chars,", Object.keys(obj.km_chats || {}).length, "chats, current", String(obj.km_current || "none").slice(0, 8), chatDigest(obj.km_chats, 3));
    }
    // A state this big can't be handed to Java without running out of memory - skip it and say so.
    if (json.length > 24000000) {
      trace("save state SKIPPED, too big");
      if (!native.warnedTooBig) { native.warnedTooBig = true; native.toast("History is too big to save. New chats are not being kept."); }
      return true;
    }
    bridge().saveState(json);
    return true;
  },
  toast(msg) { try { bridge().toast(String(msg)); } catch { /* ignore */ } },
  // Native "task finished" notification (its own channel, tap = open the app). False on older app builds.
  notify(title, body, tag) {
    try {
      const b = bridge();
      if (b && typeof b.notifyDone === "function") { b.notifyDone(String(title || "Kash Moni"), String(body || ""), String(tag || "")); return true; }
    } catch { /* ignore */ }
    return false;
  },
  // True while the app's screen is in front of the user (false when minimised or the screen is off).
  isForeground() {
    try { const b = bridge(); if (b && typeof b.isForeground === "function") return !!b.isForeground(); } catch { /* ignore */ }
    return document.visibilityState === "visible";
  },
  // Full-screen native document viewer (pinch zoom, Save, Share). Returns false on an older app build.
  openPreview(url, title) {
    try {
      const b = bridge();
      if (b && typeof b.openPreview === "function") { b.openPreview(String(url), String(title || "")); return true; }
    } catch { /* ignore */ }
    return false;
  },
  showBrowser() { try { bridge().showBrowser(); } catch { /* ignore */ } },
  showChat() { try { bridge().showChatView(); } catch { /* ignore */ } },
  exitApp() { try { bridge().exitApp(); } catch { /* ignore */ } },
};

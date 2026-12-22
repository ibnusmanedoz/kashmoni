// Promise wrapper around the Java bridge (window.KMAndroid) in MainActivity.java.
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
  speak(text) { try { bridge().speak(String(text)); } catch { /* ignore */ } },
  stopSpeaking() { try { bridge().stopSpeaking(); } catch { /* ignore */ } },
  stateLoadFailed: false,   // the saved history could not be read: it must not be overwritten
  loadState() {
    let raw = "";
    try {
      raw = bridge().loadState() || "{}";
      const o = JSON.parse(raw);
      try { if (typeof kmtrace === "function") kmtrace("load state", raw.length, "chars,", Object.keys(o.km_chats || {}).length, "chats, current", o.km_current ? "set" : "none,", "projects", ((o.km_settings || {}).projects || []).length); } catch { /* ignore */ }
      return o;
    } catch (e) {
      // Never let a bad read wipe the history: keep the file aside and save nothing this session.
      native.stateLoadFailed = true;
      try { if (typeof kmtrace === "function") kmtrace("LOAD STATE FAILED", raw.length, "chars:", String((e && e.message) || e)); } catch { /* ignore */ }
      try { const b = bridge(); if (b.keepBrokenState) b.keepBrokenState(); } catch { /* older app build */ }
      try { native.toast("Your saved history could not be read. Nothing new is saved until you reopen the app."); } catch { /* ignore */ }
      return {};
    }
  },
  saveState(obj) {
    // After a failed read the chats in memory are not the saved ones - writing now would erase them.
    if (native.stateLoadFailed) { try { if (typeof kmtrace === "function") kmtrace("save state SKIPPED, load failed"); } catch { /* ignore */ } return; }
    const json = JSON.stringify(obj);
    try { if (typeof kmtrace === "function") kmtrace("save state", json.length, "chars,", Object.keys(obj.km_chats || {}).length, "chats, current", obj.km_current ? "set" : "none"); } catch { /* ignore */ }
    // A state this big can't be handed to Java without running out of memory - skip it and say so.
    if (json.length > 24000000) { try { if (typeof kmtrace === "function") kmtrace("save state SKIPPED, too big"); } catch { /* ignore */ } return; }
    bridge().saveState(json);
  },
  toast(msg) { try { bridge().toast(String(msg)); } catch { /* ignore */ } },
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

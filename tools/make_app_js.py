"""Generates web/app.js (Android UI) from the extension's sidepanel.js so both stay in sync."""
import re
import sys
SRC = sys.argv[1] if len(sys.argv) > 1 else "../kashmoni-ai/extension/sidepanel.js"
s = open(SRC).read()
def rep(old, new):
    global s
    assert old in s, "NOT FOUND: " + old[:90]
    s = s.replace(old, new, 1)

start = s.index('import { renderMarkdown'); end = s.index('const $ = (id)')
s = s[:start] + '''// Kash Moni AI (Android) - app UI. GENERATED from the extension's sidepanel.js by tools/make_app_js.py
import { renderMarkdown, escapeHtml } from "./shared/markdown.js";
import { runAgent, fixDangling } from "./shared/agent.js";
import { androidToolList, androidRunTool } from "./tools-android.js";
import { uploadToWorkspace } from "./shared/tools.js";
import { native } from "./native.js";

const PLATFORM = {
  name: "android",
  intro: "You run as the Kash Moni Android app on the user's phone. The app has a built-in browser you control; the user switches between chat and browser with the 🌐 / 💬 buttons.",
  browserWhat: "the app's built-in browser (one page at a time; use the phone tool for other apps)",
  workspaceWhere: "served by kashmoni_helper.py running in Termux on this phone, or on the user's PC over the hotspot",
  toolList: androidToolList,
  runTool: androidRunTool,
  http: native.http,
  stream: native.stream,
  appBuild: async () => native.appBuild(),
  busy: (on) => native.taskBusy(on), // foreground service keeps the task alive when minimised
  cancelAll: () => native.cancelAll(), // Stop: also cut HTTP connections inside the app
  reset: () => native.reset(), // fresh page: nothing from an earlier page is still running
  openExternal: (url) => native.openExternal(url),
  showBrowser: () => native.showBrowser(),
  openPreview: (url, title) => native.openPreview(url, title), // full-screen document viewer
  voiceInput: () => native.voiceInput(),
  speak: (t) => native.speak(t),
  say: (t) => native.say(t),
  sayClip: (t, a) => native.sayClip(t, a),
  sayDone: () => native.sayDone(),
  stopSpeaking: () => native.stopSpeaking(),
  // background wake word (foreground service): (on, word) -> true when it is listening
  wake: (on, word) => native.wake(on, word),
  wakeRunning: () => native.wakeRunning(),
  takeWake: () => native.takeWake(), // the wake-word request waiting for this page, or ""
  // in-app voice typing (Android SpeechRecognizer, live words, no Google popup)
  voiceLive: { start: (onEvent) => native.voiceStart(onEvent), stop: () => native.voiceStop() },
  screenshot: async () => { const r = await native.browser("screenshot"); if (r.error) throw new Error(r.error); return r.dataUrl; },
  notify: (title, body, tag) => native.notify(title, body, tag), // "task finished" notification
  visible: () => native.isForeground(), // true while the app's screen is in front of the user
  copy: async (t) => copyText(t),
  text: {
    icon: "icon.png",
    helperDown: "Helper not reachable. Start it in Termux with: kashmoni",
    helperUnreachable: "Can't reach the helper. In Termux run:  kashmoni",
    chatBlurb: "Ask me anything. I can use the built-in browser, search the web and get things done.",
    summarise: ["Look at the page open in the built-in browser and summarise it.", "Summarise a page"],
    debug: ["Debug the page open in the built-in browser: check the console errors and failed network requests, reload to catch load errors, and tell me what's wrong and how to fix it.", "Debug this page"],
  },
};
// Web requests: the phone app goes through Android (no browser CORS limits), the extension uses fetch.
const netFetch = (url, opts) => (PLATFORM.http || fetch)(url, opts);
// Called from Java when the app goes to the background: write a pending change right now.
window.KMFlush = () => { try { flushChats(); } catch { /* ignore */ } };
// Called from Java when the app comes back: paint what arrived while it was off screen.
// A wake-word request ("Kash, what's the weather?") picked up from the background service.
window.KMWakeFlush = () => {
  try {
    if (!window.KMApp || !KMApp.onWake) return;
    const w = PLATFORM.takeWake();
    if (w) KMApp.onWake(w);
  } catch { /* ignore */ }
};
window.KMResume = () => { try { render(); kickTyping(); KMWakeFlush(); } catch { /* ignore */ } };

''' + s[end:]

# netFetch is defined just above "const $ = (id)" in sidepanel.js, i.e. inside the part this script
# replaces - so the generated header above must define it. Without it every HTTP call (helper Test,
# OpenRouter) threw "netFetch is not defined", which the UI showed as "Can't reach the helper".
assert "const netFetch" in s, "netFetch missing from the Android header"

# The Android header must import every agent.js helper the shared UI uses
# (missing ones showed up at runtime as "compactChat is not defined").
_need = [n for n in ["runAgent", "fixDangling", "compactChat", "callModel"] if re.search(r"\b" + n + r"\b", s)]
_hdr = 'import { runAgent, fixDangling } from "./shared/agent.js";'
assert _hdr in s, "agent import line not found in the Android header"
s = s.replace(_hdr, "import { " + ", ".join(_need) + ' } from "./shared/agent.js";', 1)
rep('''async function load() {
  const s = await chrome.storage.local.get(["km_settings", "km_chats", "km_current"]);''', '''async function load() {
  const s = native.loadState();''')
rep('''function chat() {''', '''function saveAll() {
  const pack = (saved) => ({ km_settings: settings, km_chats: saved, km_current: current });
  // Normal case: the history is turned into text once. Only when it is too big is it trimmed.
  if (native.saveState(pack(slimChats(chats).chats), SAVE_MAX)) return;
  slimLiveChats(SAVE_TRIM);
  native.saveState(pack(fitChats(slimChats(chats).chats, SAVE_TRIM)));
}
function chat() {''')
rep('''async function saveStore() { await chrome.storage.local.set({ km_settings: settings }); }''', '''async function saveStore() { saveAll(); }''')
# the delayed settings save (after every model call) joins the chat save instead of writing everything twice
rep('''function saveStoreSoon() { clearTimeout(storeTimer); storeTimer = setTimeout(() => saveStore(), 800); }''', '''function saveStoreSoon() { saveChats(); }''')
# home page setting (Android only)
rep('''  customInstructions: "",
  connections: [],''', '''  customInstructions: "",
  connections: [],
  homeUrl: "https://www.google.com",''')
rep('''const FIELDS = ["comparePrices", "notify", "theme", "whisperModel",''', '''const FIELDS = ["comparePrices", "notify", "theme", "homeUrl", "wakeWord", "whisperModel",''')
rep('''function wire() {''', '''function copyText(t) {
  const ta = document.createElement("textarea");
  ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  try { document.execCommand("copy"); native.toast("Copied"); } catch { /* ignore */ }
  ta.remove();
}

// Called from Java (MainActivity)
window.KMApp = {
  onView(v) { document.body.dataset.view = v; },
  onBack() {
    const open = [...document.querySelectorAll(".overlay")].find((o) => !o.classList.contains("hidden"));
    if (open) { open.classList.add("hidden"); return; }
    if (!$("confirm-bar").classList.contains("hidden")) return;
    native.exitApp();
  },
  onShared(text) {
    $("input").value = `Look at this page I shared (it's open in the browser): ${text}\\n`;
    autosize(); $("input").focus();
  },
  // The background wake-word service heard "Kash, ..." (or Talk / an interrupt was tapped) and handed us the request.
  // Those always start a NEW chat; only the follow-ups of the spoken conversation stay in it.
  onWake(text) {
    let raw = String(text || "");
    const fresh = raw.charCodeAt(0) === 1;        // MainActivity prefixes SOH for "hey Kash" / Talk
    if (fresh) raw = raw.slice(1);
    const t = raw.trim();
    if (!t) return;
    native.showChat();
    stopSpeaking();
    if (fresh) {
      current = null; render(); saveChats(); renderHistory(); showStatusOfCurrent(); closeHistory();
    }
    voiceTurn = true;
    send(t);
  },
};

function wire() {
  $("btn-browser").onclick = () => native.showBrowser();''')
rep('''  checkHelper().then(() => checkUpdates(false)).catch(() => {});
  setInterval(''', '''  checkHelper().then(() => checkUpdates(false)).catch(() => {});
  if (settings.homeUrl) native.browser("open", { url: settings.homeUrl }).catch(() => {});
  applyWake();
  setInterval(''')
rep('''  $("input").focus();
})();''', '''})();''')
rep('''async function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  try { await chrome.downloads.download({ url, filename: "KashMoni/" + name, saveAs: false, conflictAction: "uniquify" }); setStatus("Saved to Downloads/KashMoni/" + name); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
}''', '''async function saveBlob(blob, name) {
  const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(blob); });
  try { const where = await native.saveFile("KashMoni/" + name, b64); setStatus("Saved to " + where); } catch (e) { setStatus("Save failed: " + e.message); }
}''')
open("web/app.js", "w").write(s)
print("web/app.js generated from " + SRC + "")

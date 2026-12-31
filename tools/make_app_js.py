"""Generates web/app.js (Android UI) from the extension's sidepanel.js so both stay in sync."""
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
  browserWhat: "the app's built-in browser (one page at a time; you cannot see other apps or the phone's Chrome)",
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
  stopSpeaking: () => native.stopSpeaking(),
  // in-app voice typing (Android SpeechRecognizer, live words, no Google popup)
  voiceLive: { start: (onEvent) => native.voiceStart(onEvent), stop: () => native.voiceStop() },
  screenshot: async () => { const r = await native.browser("screenshot"); if (r.error) throw new Error(r.error); return r.dataUrl; },
  notify: (title, body, tag) => native.notify(title, body, tag), // "task finished" notification
  visible: () => native.isForeground(), // true while the app's screen is in front of the user
};
// Called from Java when the app goes to the background: write a pending change right now.
window.KMFlush = () => { try { flushChats(); } catch { /* ignore */ } };
// Called from Java when the app comes back: paint what arrived while it was off screen.
window.KMResume = () => { try { render(); kickTyping(); } catch { /* ignore */ } };

''' + s[end:]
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
# cost logging to the PC helper: plain fetch() is blocked by CORS on the phone (file:// origin)
rep(r'''    fetch(helperUrl.replace(/\/$/, "") + "/usage", {''', r'''    native.http(helperUrl.replace(/\/$/, "") + "/usage", {''')
rep('''    const r = await fetch(settings.helperUrl.replace(/\\/$/, "") + "/info", {
      method: "POST", headers: { "X-KashMoni-Token": settings.helperToken, "Content-Type": "application/json" }, body: "{}",
      signal: AbortSignal.timeout(2500),
    });''', '''    const r = await native.http(settings.helperUrl.replace(/\\/$/, "") + "/info", {
      method: "POST", headers: { "X-KashMoni-Token": settings.helperToken, "Content-Type": "application/json" }, body: "{}",
      timeout: 4,
    });''')
rep('''chip.title = "Helper not running. Start kashmoni_helper.py";''', '''chip.title = "Helper not reachable. Start it in Termux with: kashmoni";''')
rep('''const j = await (await fetch("https://openrouter.ai/api/v1/models")).json();''', '''const j = await (await native.http("https://openrouter.ai/api/v1/models")).json();''')
rep('''const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: "Bearer " + key } });''', '''const r = await native.http("https://openrouter.ai/api/v1/key", { headers: { Authorization: "Bearer " + key } });''')
rep('''const c = await (await fetch("https://openrouter.ai/api/v1/credits", { headers: { Authorization: "Bearer " + key } })).json();''', '''const c = await (await native.http("https://openrouter.ai/api/v1/credits", { headers: { Authorization: "Bearer " + key } })).json();''')
rep('''const r = await fetch(url + "/info", { method: "POST", headers: { "X-KashMoni-Token": tok, "Content-Type": "application/json" }, body: "{}" });''', '''const r = await native.http(url + "/info", { method: "POST", headers: { "X-KashMoni-Token": tok, "Content-Type": "application/json" }, body: "{}", timeout: 5 });''')
rep('''out.textContent = /fetch/i.test(e.message) ? "Can't reach the helper. Start it with:  python3 kashmoni_helper.py" : "Helper error: " + e.message;''', '''out.textContent = /fetch/i.test(e.message) ? "Can't reach the helper. In Termux run:  kashmoni" : "Helper error: " + e.message;''')
rep('''<img src="icons/icon128.png" alt="">''', '''<img src="icon.png" alt="">''')
rep('''blurb: "Ask me anything. I can read and control your browser, search the web and get things done.",''', '''blurb: "Ask me anything. I can use the built-in browser, search the web and get things done.",''')
rep('''["Look at the page I'm on and summarise it.", "Summarise this page"],''', '''["Look at the page open in the built-in browser and summarise it.", "Summarise a page"],''')
rep('''["Debug the page I'm on: check the console errors''', '''["Debug the page open in the built-in browser: check the console errors''')
rep('''      navigator.clipboard.writeText(code).then(() => { copy.textContent = "Copied"; setTimeout(() => (copy.textContent = "Copy"), 1200); });''',
    '''      copyText(code); copy.textContent = "Copied"; setTimeout(() => (copy.textContent = "Copy"), 1200);''')
# home page setting (Android only)
rep('''  customInstructions: "",
  connections: [],''', '''  customInstructions: "",
  connections: [],
  homeUrl: "https://www.google.com",''')
rep('''const FIELDS = ["comparePrices", "notify", "theme", "whisperModel",''', '''const FIELDS = ["comparePrices", "notify", "theme", "homeUrl", "whisperModel",''')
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
};

function wire() {
  $("btn-browser").onclick = () => native.showBrowser();''')
rep('''  checkHelper().then(() => checkUpdates(false)).catch(() => {});
  setInterval(''', '''  checkHelper().then(() => checkUpdates(false)).catch(() => {});
  if (settings.homeUrl) native.browser("open", { url: settings.homeUrl }).catch(() => {});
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
rep('''async function copyToClipboard(t) { try { await navigator.clipboard.writeText(t); setStatus("Copied to clipboard"); } catch { setStatus("Could not copy"); } }''',
    '''async function copyToClipboard(t) { copyText(t); }''')
open("web/app.js", "w").write(s)
print("web/app.js generated from " + SRC + "")

// Kash Moni AI - side panel UI: chats, settings, rendering.
// Kash Moni AI (Android) - app UI. GENERATED from the extension's sidepanel.js by tools/make_app_js.py
import { renderMarkdown, escapeHtml } from "./shared/markdown.js";
import { runAgent, fixDangling, compactChat, callModel } from "./shared/agent.js";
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

const $ = (id) => document.getElementById(id);
// Line icons (inline SVG, inherit the text colour)
const ICON = {
  edit: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  again: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>',
  retry: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>',
 "send": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M12 19V5M5 12l7-7 7 7\"/></svg>",
 "stop": "<svg class=\"i\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><rect x=\"7\" y=\"7\" width=\"10\" height=\"10\" rx=\"2\" fill=\"currentColor\"/></svg>",
 "speaker": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M11 5 6 9H3v6h3l5 4z\"/><path d=\"M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13\"/></svg>",
 "mute": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M11 5 6 9H3v6h3l5 4z\"/><path d=\"m22 9-6 6M16 9l6 6\"/></svg>",
 "copy": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><rect x=\"9\" y=\"9\" width=\"11\" height=\"11\" rx=\"2\"/><path d=\"M5 15V5a2 2 0 0 1 2-2h10\"/></svg>",
 "check": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M20 6 9 17l-5-5\"/></svg>",
 "trash": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3\"/></svg>",
 "file": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z\"/><path d=\"M14 3v6h6\"/></svg>",
 "image": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"2\"/><circle cx=\"9\" cy=\"9\" r=\"2\"/><path d=\"m21 15-5-5L5 21\"/></svg>",
 "cube": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"m12 3 8 4.5v9L12 21l-8-4.5v-9z\"/><path d=\"m4 7.5 8 4.5 8-4.5M12 12v9\"/></svg>",
 "clip": "<svg class=\"i\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7\"/></svg>"
};
ICON.plus = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
ICON.play = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor"/></svg>';
ICON.full = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
ICON.panel = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>';
function applyTheme() {
  const t = settings.theme || "auto";
  if (t === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
}
const DEFAULTS = {
  apiKey: "",
  model: "~deepseek/deepseek-flash-latest",
  strongModel: "deepseek/deepseek-v4.1-flash",
  reasoning: "default",
  providerSort: "default", // OpenRouter routing: "default" (its own latency/throughput balancing), "price" (cheapest - can be a slow unknown endpoint), "throughput", "latency"
  providerOrder: "",       // own provider list, e.g. "Baidu,Ornn" (wins over providerSort when set)
  effortMap: {},   // thinking effort remembered per model (composer pill)
  ngnRate: 1400,   // ₦ per $1, for the per-chat cost chip
  // "what this month would have cost elsewhere" - edit the list in Settings > Spending
  comparePrices: "Claude Opus 5.5 | 4 | 20\nClaude Sonnet 5.5 | 2 | 10\nGPT-5 | 1.25 | 10",
  helperUrl: "http://127.0.0.1:8765",
  helperToken: "",
  confirmMode: "never",            // "never" = full permission, no prompts; "safe" = ask before anything that changes something; "always" = ask for every tool call.
  pick: "auto",                 // model picker choice: "auto" (free for chat, main model for tasks) or a model id
  freeModel: "openrouter/free",
  quickModels: "",
  maxSteps: 40,
  customInstructions: "",
  connections: [],
  homeUrl: "https://www.google.com",
  chatSync: false,              // sync chats across devices through the private GitHub repo
  chatSyncRepo: "",             // "login/repo" once known
  chatSyncAt: 0, chatSyncErr: "", chatSyncTomb: {},
  memories: [],
  memoryOn: true,
  imageModel: "google/gemini-3.1-flash-image",
  whisperModel: "base",
  fallbackModel: "deepseek/deepseek-v4-pro",
  compactAt: 30000,
  dailyBudget: 0,
  monthlyBudget: 0,
  taskWarn: 0.5,
  searchProvider: "duckduckgo",
  searchKey: "",
  speakReplies: false,
  wakeOn: false,               // phone: listen for the wake word in the background (foreground service)
  wakeWord: "kash",            // phone: what to say first ("kash" or "hey kash")
  readerVoice: "en-US-AvaMultilingualNeural",
  updateRepo: "ibnusmanedoz/kashmoni",
  theme: "auto",
  homeTab: "chat",              // home screen tab (Chat / Code)
  projects: [],
  activeProject: "",
  notify: "away",               // task-finished notification: "away" (only when not looking) | "always" | "off"
  usage: { days: {} },
};

let settings = { ...DEFAULTS };
let chats = {};          // id -> chat
let current = null;      // chat id
let helperOk = false;
// Running tasks, one per chat: two chats can work at the same time while you read or type in a
// third. Each entry is { ctrl, draft, status, typer, done, at } - see runChat().
const RUNS = new Map();   // chat id -> run
const runOf = (id) => RUNS.get(id) || null;
const isRunning = (id) => { const r = id ? RUNS.get(id) : null; return !!r && !r.done; };
const anyRunning = () => { for (const r of RUNS.values()) if (!r.done) return true; return false; };
let pendingFiles = [];     // attachments waiting to be sent
const openSteps = new Set();

// ------------------------------------------------------------------ storage
async function load() {
  const s = native.loadState();
  settings = { ...DEFAULTS, ...(s.km_settings || {}) };
  // 2027-01-02: "never" (full permission, no prompts) is back and is the default again - Kash asked
  // for it because approving every step of a long task is painful. Installs that only sat on the
  // forced "safe" value get moved to "never" once; an explicit "always" is left alone.
  if (!["never", "safe", "always"].includes(settings.confirmMode)) settings.confirmMode = "never";
  if (!settings.permV4) { if (settings.confirmMode === "safe") settings.confirmMode = "never"; settings.permV4 = 1; setTimeout(() => saveStore(), 0); }
  // 2026-12-30: "price" sort sent every call to the cheapest endpoint (often an obscure, queued one) and
  // made replies take minutes. Old installs go back to OpenRouter's own balancing; the option stays.
  if (!settings.provSortV2) { if (settings.providerSort === "price") settings.providerSort = "default"; settings.provSortV2 = 1; setTimeout(() => saveStore(), 0); }
  // 2026-12: the default main model moves to flash-latest - same family, tool-capable, 1M
  // context, but $0.026/$0.26/$0.0013 per M instead of $0.05/$0.48/$0.018. Only installs
  // still sitting on the old default are moved; a deliberately chosen model is left alone.
  if (!settings.modelV2 && ["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4.1-flash-1017"].includes(settings.model)) {
    settings.model = DEFAULTS.model; settings.modelV2 = 1; setTimeout(() => saveStore(), 0);
  }
  // "Auto" means "ask a free model first, then fall back" - an extra round trip on every
  // turn, and free queues are often slow. With a cheap main model that no longer pays for
  // itself, so installs still on "Auto" start going straight to the main model. Setting
  // Free model in Settings and picking Auto again turns it back on.
  if (!settings.pickV2) {
    if (settings.pick === "auto") settings.pick = settings.model;
    settings.pickV2 = 1; setTimeout(() => saveStore(), 0);
  }
  // and the old model becomes the one-tap strong model, so a hard task is never a downgrade
  if (!settings.strongV2 && !settings.strongModel) {
    settings.strongModel = "deepseek/deepseek-v4.1-flash"; settings.strongV2 = 1; setTimeout(() => saveStore(), 0);
  }
  chats = s.km_chats || {};
  // Photos / generated images arrive back from disk as inline base64 text. Strip the big ones
  // straight away so the chat list in memory stays small (and the next save writes a small file).
  const loadedSlim = slimChats(chats);
  if (loadedSlim.changed) { chats = loadedSlim.chats; setTimeout(() => { try { saveStore(); } catch { /* first run */ } }, 0); }
  current = s.km_current && chats[s.km_current] ? s.km_current : null;
}

// ------------------------------------------------------------------ keeping saved state small
// A chat message keeps the photos the user sent (and the images it generated) as base64 text.
// Just a couple of phone photos is a megabyte of text, and history grows forever: the saved
// state reached 88 MB, and saving it ran the phone app out of memory (heap 235/256 MB, died in
// Bridge.saveState). The live chat keeps everything so the model still gets the pictures on
// the next turn, but the copy that is written to disk / extension storage never carries an
// inline payload bigger than INLINE_KEEP - the message, its text and the attachment names stay.
const INLINE_KEEP = 24000; // chars of base64 kept inline in saved state (~18 KB of image)
const inlineTooBig = (s) => typeof s === "string" && s.length > INLINE_KEEP;

function slimContent(content) {
  let hit = false;
  const out = content.map((p) => {
    // A url that is too long, or that is not a picture at all any more (the app drops huge
    // values while reading the file), must not be sent to the model as an image.
    if (p && p.type === "image_url" && p.image_url && (inlineTooBig(p.image_url.url) || !/^(data:image\/|https?:)/.test(p.image_url.url || ""))) {
      hit = true;
      return { type: "text", text: "[a photo the user attached - the picture itself is not kept in saved history]" };
    }
    if (p && p.type === "file" && p.file && inlineTooBig(p.file.file_data)) {
      hit = true;
      return { type: "text", text: `[attached file "${p.file.filename || "file"}" - the file itself is not kept in saved history]` };
    }
    return p;
  });
  return hit ? out : null;
}

function slimMessage(m) {
  if (!m) return null;
  if (Array.isArray(m.content)) {
    const content = slimContent(m.content);
    return content ? { ...m, content } : null;
  }
  if (m.role === "artifact") {
    let hit = false, a = m;
    if (m.kind === "image" && inlineTooBig(m.url)) { a = { ...a, url: "" }; hit = true; }
    if (m.kind === "3d" && inlineTooBig(m.snapshot)) { a = { ...a, snapshot: "" }; hit = true; }
    if (inlineTooBig(a.code)) { a = { ...a, code: "" }; hit = true; }
    return hit ? a : null;
  }
  return null;
}

/** Returns { chats, changed } - chats itself when nothing needed slimming. */
function slimChats(obj) {
  const out = {};
  let changed = false;
  for (const [id, c] of Object.entries(obj || {})) {
    if (!c || !Array.isArray(c.messages)) { out[id] = c; continue; }
    let any = false;
    const messages = c.messages.map((m) => {
      const sm = slimMessage(m);
      if (!sm) return m;
      any = true;
      return sm;
    });
    if (any) { out[id] = { ...c, messages }; changed = true; } else out[id] = c;
  }
  return { chats: changed ? out : obj, changed };
}

// ---------------------------------------------------------------- fitting the saved state under the size limit
// The whole state is written as one JSON string on every save. On the phone the bridge refuses
// anything over 24 M chars (a string that big runs the app out of memory) and the save used to be
// skipped - so once the history passed that size nothing was written any more and only older
// chats came back after a restart (12-22: 37 M chars, every save "SKIPPED, too big").
// fitChats() cuts the SAVED COPY down step by step until it fits: first tool output and tool
// arguments (file contents, command output), then the older chats keep fewer messages and shorter
// text. The live chats in memory are never touched, so the open chat keeps everything.
// Returns obj itself when it already fits.
const SAVE_MAX = 8000000;   // chars of saved chats we allow before trimming (the phone cap is 24 M)
const SAVE_TRIM = 6000000;  // trim down to this, so the next saves have headroom and do not trim again
const cutNote = (n) => ` …[${n} more characters not kept in saved history]`;

/** Shorten long strings inside a JSON value; stays valid JSON. */
function cutJsonStrings(v, keep) {
  if (typeof v === "string") return v.length > keep ? v.slice(0, keep) + cutNote(v.length - keep) : v;
  if (Array.isArray(v)) return v.map((x) => cutJsonStrings(x, keep));
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v)) o[k] = cutJsonStrings(v[k], keep); return o; }
  return v;
}

/** Tool-call arguments are sent back to the API from history, so they must stay valid JSON. */
function cutArgs(args, keep) {
  if (typeof args !== "string" || args.length <= keep) return args;
  try { return JSON.stringify(cutJsonStrings(JSON.parse(args), keep)); }
  catch { return JSON.stringify({ note: "arguments not kept in saved history" }); }
}

/**
 * Copy-on-write cut of one message. toolKeep limits tool output and tool-call arguments in every
 * chat; textKeep (0 = leave alone) limits user text, replies and thinking.
 */
function cutMessage(m, toolKeep, textKeep) {
  let out = m, changed = false;
  if (typeof m.content === "string") {
    const keep = m.role === "tool" ? toolKeep : textKeep;
    if (keep && m.content.length > keep) { out = { ...out, content: m.content.slice(0, keep) + cutNote(m.content.length - keep) }; changed = true; }
  } else if (Array.isArray(m.content) && textKeep) {
    const parts = m.content.map((p) => (p && typeof p.text === "string" && p.text.length > textKeep)
      ? { ...p, text: p.text.slice(0, textKeep) + cutNote(p.text.length - textKeep) } : p);
    if (parts.some((p, i) => p !== m.content[i])) { out = { ...out, content: parts }; changed = true; }
  }
  if (toolKeep && Array.isArray(m.tool_calls)) {
    const calls = m.tool_calls.map((c) => (c && c.function && typeof c.function.arguments === "string")
      ? { ...c, function: { ...c.function, arguments: cutArgs(c.function.arguments, toolKeep) } } : c);
    if (calls.some((c, i) => c !== m.tool_calls[i])) { out = { ...out, tool_calls: calls }; changed = true; }
  }
  if (toolKeep && typeof m.reasoning === "string" && m.reasoning.length > toolKeep) {
    out = { ...out, reasoning: m.reasoning.slice(0, toolKeep) + cutNote(m.reasoning.length - toolKeep) }; changed = true;
  }
  return changed ? out : m;
}

function fitChats(obj, target = SAVE_MAX) {
  if (!obj || typeof obj !== "object") return obj;
  const ids = Object.keys(obj);
  if (!ids.length) return obj;
  const first = JSON.stringify(obj).length;
  if (first <= target) return obj;
  let cur = obj;
  const notes = [];
  const stamp = (c) => (c && (c.updated || c.created)) || 0;
  const newest = ids.slice().sort((a, b) => stamp(obj[b]) - stamp(obj[a]));
  // protect: ids whose plain text (user messages, replies) is never shortened.
  const step = (label, toolKeep, textKeep, keepMsgs, protect) => {
    const out = {};
    for (const id of ids) {
      const c = cur[id];
      if (!c || !Array.isArray(c.messages)) { out[id] = c; continue; }
      let msgs = c.messages;
      if (keepMsgs && !protect.includes(id) && msgs.length > keepMsgs) msgs = msgs.slice(-keepMsgs);
      const tk = protect.includes(id) ? 0 : textKeep;
      let any = msgs !== c.messages;
      const cut = msgs.map((m) => { const r = cutMessage(m, toolKeep, tk); if (r !== m) any = true; return r; });
      let nc = any ? { ...c, messages: cut } : c;
      if (typeof nc.summary === "string" && nc.summary.length > 16000) {
        nc = { ...nc, summary: nc.summary.slice(0, 16000) + cutNote(nc.summary.length - 16000) };
      }
      out[id] = nc;
    }
    cur = out;
    notes.push(label);
    return JSON.stringify(cur).length;
  };
  let n = step("tool data > 8000", 8000, 0, 0, newest);
  if (n > target) n = step("tool data > 1500", 1500, 0, 0, newest);
  if (n > target) n = step("old chats 80 msgs", 1500, 20000, 80, newest.slice(0, 3));
  if (n > target) n = step("old chats 40 msgs", 1000, 8000, 40, newest.slice(0, 2));
  if (n > target) n = step("old chats 20 msgs", 600, 3000, 20, newest.slice(0, 1));
  if (n > target) n = step("old chats 8 msgs", 400, 1200, 8, newest.slice(0, 1));
  if (n > target) {
    // Last resort: empty the oldest chats (their titles stay in the list) until it fits.
    for (const id of newest.slice().reverse()) {
      if (n <= target) break;
      const c = cur[id];
      if (!c || !Array.isArray(c.messages) || !c.messages.length) continue;
      cur = { ...cur, [id]: { ...c, messages: [] } };
      n = JSON.stringify(cur).length;
    }
    notes.push("oldest chats emptied");
  }
  try { if (typeof kmtrace === "function") kmtrace("saved state slimmed", first, "->", n, notes.join(" | ")); } catch { /* ignore */ }
  return cur;
}

let saveTimer = null;
let saveDirty = false;   // a change is waiting for its save
let saveSince = 0;       // when the oldest unsaved change arrived
function refreshSidebar() { if (isDocked() || !$("view-history").classList.contains("hidden")) renderHistory(); }
function saveChats() {
  refreshSidebar();
  clearTimeout(saveTimer);
  saveDirty = true;
  if (!saveSince) saveSince = Date.now();
  // 250 ms after the last change, but never more than 5 s behind: streaming tokens used to
  // reset the timer on every token, so a long reply was not saved at all until it finished.
  // While a task runs, changes arrive constantly: group them, so writing the history does not
  // keep interrupting the work. (Leaving the app still saves straight away - flushChats.)
  const [quiet, most] = anyRunning() ? [2000, 8000] : [250, 5000];
  const wait = Math.max(0, Math.min(quiet, most - (Date.now() - saveSince)));
  // The saved copy is slimmed; the live chats keep their pictures.
  saveTimer = setTimeout(saveNow, wait);
}
// When the LIVE state is over the save target, shrink the old chats for good (never the newest
// three and never the open one). They would only be cut on the way out anyway, and holding 37 MB
// in memory made every save slow (12-22: 37 M chars, 2-3 s per save on the phone).
function slimLiveChats(target = SAVE_MAX) {
  let probe = 0;
  try { probe = JSON.stringify(chats).length; } catch { return; }
  if (probe <= target) return;
  const fitted = fitChats(slimChats(chats).chats, target);
  const stamp = (id) => { const c = chats[id]; return (c && (c.updated || c.created)) || 0; };
  const ids = Object.keys(chats).sort((a, b) => stamp(b) - stamp(a)).slice(3);
  let n = 0;
  for (const id of ids) {
    if (id === current) continue;
    const c = chats[id], f = fitted[id];
    if (!c || !f || !Array.isArray(c.messages) || !Array.isArray(f.messages) || f.messages.length === 0) continue;
    if (f.messages.length < c.messages.length || f.messages.some((m, i) => m !== c.messages[i])) {
      chats[id] = { ...c, messages: f.messages };
      n++;
    }
  }
  try { if (typeof kmtrace === "function") kmtrace("live state trimmed", probe, "old chats", n); } catch { /* ignore */ }
}
function saveNow() {
  saveDirty = false;
  saveSince = 0;
  if (typeof saveAll === "function") saveAll();   // phone: trims only when the history is too big
  else {
    slimLiveChats();
    chrome.storage.local.set({ km_chats: fitChats(slimChats(chats).chats), km_current: current });
  }
}
// Save straight away when the panel/app is closed, hidden or paused, so the last change is never lost.
function flushChats() {
  if (!saveDirty) return;          // nothing waiting: no need to write the whole state again
  clearTimeout(saveTimer);
  try { saveNow(); } catch { /* closing */ }
}
window.addEventListener("pagehide", flushChats);
// Two copies can be open at once (side panel + a full screen tab). If this one is idle when
// the other saves, take the other's version, so a stale copy never overwrites newer chats.
if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
  let syncTimer = null;
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || anyRunning()) return;
    if (ch.km_settings && ch.km_settings.newValue) { settings = { ...DEFAULTS, ...ch.km_settings.newValue }; applyTheme(); }
    if (!ch.km_chats && !ch.km_current) return;
    const nc = (ch.km_chats ? ch.km_chats.newValue : chats) || {};
    const ncur = ch.km_current ? ch.km_current.newValue : current;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      if (anyRunning()) return;
      if (ncur === current && JSON.stringify(nc) === JSON.stringify(chats)) return; // just our own save
      chats = nc;
      current = ncur && nc[ncur] ? ncur : null;
      render(); renderHistory(); renderProjectChip();
    }, 400);
  });
}
document.addEventListener("visibilitychange", () => { if (document.hidden) flushChats(); });
function saveAll() {
  const pack = (saved) => ({ km_settings: settings, km_chats: saved, km_current: current });
  // Normal case: the history is turned into text once. Only when it is too big is it trimmed.
  if (native.saveState(pack(slimChats(chats).chats), SAVE_MAX)) return;
  slimLiveChats(SAVE_TRIM);
  native.saveState(pack(fitChats(slimChats(chats).chats, SAVE_TRIM)));
}
function chat() {
  if (!current || !chats[current]) {
    const id = "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    chats[id] = { id, title: "New chat", created: Date.now(), updated: Date.now(), messages: [], cost: 0, tokens: 0, project: settings.activeProject || "" };
    current = id;
  }
  return chats[current];
}
/** Switch to a chat by id (used by a scheduled task's "open chat" link). */
function openChatById(id) {
  if (!chats[id]) return;
  const sv = $("view-settings");
  if (sv) sv.classList.add("hidden");
  current = id; saveChats(); render(); renderHistory(); showStatusOfCurrent(); $("messages").scrollTop = 1e9;
}

// ------------------------------------------------------------------ helper status
let helperAt = 0;   // when the helper last answered
async function checkHelper() {
  const chip = $("chip-helper");
  if (!settings.helperUrl || !settings.helperToken) {
    helperOk = false; chip.className = "chip ghost off"; chip.textContent = "Workspace off"; chip.title = "Set up the helper in Settings to build apps";
    return;
  }
  try {
    const r = await netFetch(settings.helperUrl.replace(/\/$/, "") + "/info", {
      method: "POST", headers: { "X-KashMoni-Token": settings.helperToken, "Content-Type": "application/json" }, body: "{}",
      timeout: 4, signal: PLATFORM.http ? undefined : AbortSignal.timeout(2500),
    });
    const j = await r.json();
    helperOk = !!j.ok;
    helperAt = helperOk ? Date.now() : 0;
    chip.title = helperOk ? `Workspace: ${j.workspace}` : (j.error || "Helper error");
  } catch {
    helperOk = false; helperAt = 0; chip.title = PLATFORM.text.helperDown;
  }
  chip.className = "chip ghost " + (helperOk ? "on" : "off");
  chip.textContent = helperOk ? "Workspace connected" : "Workspace off";
}

// ------------------------------------------------------------------ rendering
const host = (u) => { try { return new URL(u).host || u; } catch { return String(u || "").slice(0, 40); } };
const cut = (t, n = 40) => { t = String(t ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

// Friendly, human labels for each step (like "Reading the page").
function stepLabel(name, a = {}) {
  switch (name) {
    case "read_page": return "Reading the page";
    case "open_url": return `Opening ${host(a.url)}`;
    case "click": return "Clicking on the page";
    case "type_text": return `Typing "${cut(a.text, 30)}"`;
    case "select_option": return `Choosing "${cut(a.option, 30)}"`;
    case "press_key": return `Pressing ${a.key}`;
    case "scroll": return "Scrolling";
    case "screenshot": return "Taking a screenshot";
    case "run_js": return "Running code in the page";
    case "console_logs": return "Checking console errors";
    case "network_log": return "Checking network requests";
    case "get_response_body": return "Reading a server response";
    case "reload_tab": return "Reloading the page";
    case "go_back": return "Going back";
    case "close_tab": return "Closing a tab";
    case "list_tabs": return "Checking open tabs";
    case "wait": return `Waiting ${a.seconds}s`;
    case "show_browser": return a.show === false ? "Back to chat" : "Showing the browser";
    case "web_search": return `Searching "${cut(a.query, 36)}"`;
    case "fetch_url": return `Reading ${host(a.url)}`;
    case "workspace_info": return "Checking the workspace";
    case "run_command": return `Running ${cut(a.command, 42)}`;
    case "write_file": return `Writing ${cut(a.path, 40)}`;
    case "edit_file": return `Editing ${cut(a.path, 40)}`;
    case "read_file": return `Reading ${cut(a.path, 40)}`;
    case "list_files": return "Looking through the files";
    case "repo_map": return `Indexing ${cut(a.path || "the workspace", 30)}`;
    case "show_diff": return `Showing the diff of ${cut(a.path || "the workspace", 30)}`;
    case "delete_path": return `Deleting ${cut(a.path, 40)}`;
    case "start_process": return `Starting ${a.name || "server"}`;
    case "process_logs": return "Checking the server output";
    case "stop_process": return "Stopping the server";
    case "zip_project": return `Zipping ${cut(a.path, 30)}`;
    case "phone": return { notifications: "Reading phone notifications", clipboard_get: "Reading the clipboard", clipboard_set: "Copying to the clipboard", notify: "Sending a phone notification", battery: "Checking the battery", toast: "Showing a message" }[a.op] || "Using the phone";
    case "preview_document": return `Opening a preview of ${cut(a.path, 30)}`;
    case "call_api": return `${a.connection}: ${a.method || "GET"} ${cut(a.path, 30)}`;
    case "generate_image": return `Creating an image: ${cut(a.prompt, 34)}`;
    case "create_3d_model": return `Building 3D model: ${cut(a.title, 34)}`;
    case "remember": return "Saving to memory";
    case "forget": return "Updating memory";
    case "search_chats": return `Searching past chats for "${cut(a.query, 30)}"`;
    default: return name;
  }
}

function parseArgs(call) { try { return JSON.parse(call.function.arguments || "{}"); } catch { return {}; } }

// Claude-style progress: ONE soft animated line with the current action, and the step
// that just finished dimmed underneath — no bullet list while it runs. When the turn
// ends the whole thing folds into "Worked · N steps"; tap that to see every step.
function renderLive(group) {
  const steps = group.steps;
  const cur = steps.find((x) => !x.result);
  const prev = cur ? steps[steps.indexOf(cur) - 1] : steps[steps.length - 1];
  const label = cur ? stepLabel(cur.name, cur.args) + "…" : liveStatus;
  const prevErr = prev && /^Error:/.test(prev.result.content);
  const done = steps.filter((x) => x.result).length;
  const notes = group.notes.map((n) => `<div class="wnote">${renderMarkdown(n.text)}</div>`).join("");
  return `<div class="live-steps" data-id="${group.id}">${notes}
    <div class="lnow-row"><span class="lstar" aria-hidden="true">✻</span><span class="lt" id="w-live-now">${escapeHtml(label)}</span>${done ? `<span class="lcount">${done} done</span>` : ""}</div>
    ${prev ? `<div class="lprev${prevErr ? " err" : ""}"><span class="lm">${prevErr ? "✗" : "✓"}</span><span class="lt">${escapeHtml(stepLabel(prev.name, prev.args))}</span></div>` : ""}
  </div>`;
}

function renderWork(group) {
  const steps = group.steps;
  if (!steps.length && !group.notes.length) return "";
  const errors = steps.filter((x) => x.result && /^Error:/.test(x.result.content)).length;
  const label = `Worked · ${steps.length} step${steps.length === 1 ? "" : "s"}${errors ? ` · ${errors} hit an error` : ""}`;
  const rows = steps.map((x) => {
    const st = !x.result ? "pending" : /^Error:/.test(x.result.content) ? "err" : "ok";
    const body = x.name === "write_file" ? `path: ${x.args.path}\n\n${String(x.args.content || "").slice(0, 3000)}` : JSON.stringify(x.args, null, 1);
    return `<details class="wstep ${st}" data-id="${x.id}" ${openSteps.has(x.id) ? "open" : ""}><summary><span class="mark">${st === "ok" ? "✓" : st === "err" ? "✗" : "•"}</span>${escapeHtml(stepLabel(x.name, x.args))}</summary><pre>${escapeHtml(body)}${x.result ? "\n\n── result ──\n" + escapeHtml(x.result.content) : ""}</pre></details>`;
  }).join("");
  const notes = group.notes.map((n) => `<div class="wnote">${renderMarkdown(n.text)}${msgActions(n.i, "ai")}</div>`).join("");
  const imgs = group.images.map((u) => `<img src="${u}" alt="screenshot">`).join("");
  return `<details class="work" data-id="${group.id}" ${openSteps.has(group.id) ? "open" : ""}>
    <summary><span class="tick${errors ? " err" : ""}">${errors ? "✗" : "✓"}</span><span class="wl">${escapeHtml(label)}</span><span class="wc" aria-hidden="true">›</span></summary>
    <div class="wbody">${notes}${rows}${imgs ? `<div class="wimgs">${imgs}</div>` : ""}</div></details>`;
}

// Reader: icon + name for every document kind, plus the card used for AI-made documents and attachments alike.
const DOC_ICON = { pdf: "\u{1F4D5}", docx: "\u{1F4D8}", xlsx: "\u{1F4D7}", pptx: "\u{1F4D9}", csv: "\u{1F4CA}", md: "\u{1F4DD}", image: "\u{1F5BC}", zip: "\u{1F5DC}", json: "\u{1F9FE}", text: "\u{1F4C4}", html: "\u{1F310}", rtf: "\u{1F4C4}", legacy: "\u{1F4CE}", ods: "\u{1F4D7}", odp: "\u{1F4D9}", other: "\u{1F4C4}" };
const DOC_LABEL = { pdf: "PDF", docx: "Word", xlsx: "Spreadsheet", pptx: "Slides", csv: "CSV", md: "Markdown", image: "Image", zip: "Zip", json: "JSON", text: "Text", html: "Web page", rtf: "Rich text", legacy: "Old Office file", ods: "Spreadsheet (ODS)", odp: "Slides (ODP)", other: "File" };
function docCardHtml({ url, id, fileKind, title, pages, size, path }) {
  const info = [DOC_LABEL[fileKind] || "Document", pages ? `${pages} page${pages > 1 ? "s" : ""}` : "",
    size ? (size < 1024 ? `${size} B` : `${Math.round(size / 1024)} KB`) : ""].filter(Boolean).join(" \u00b7 ");
  const btn = url ? `data-preview-url="${escapeHtml(url)}"` : `data-preview="${id}"`;
  return `<div class="art-card doc-card"><div class="doc-head"><span class="doc-ic">${DOC_ICON[fileKind] || "\u{1F4C4}"}</span>` +
    `<div class="doc-meta"><b>${escapeHtml(title || "document")}</b><span>${escapeHtml(info)}</span></div></div>` +
    `<div class="art-bar"><span title="${escapeHtml(path || "")}">${escapeHtml(path || "")}</span>` +
    `<button ${btn}>\u{1F441} Open preview</button></div></div>`;
}

function artifactCard(a) {
  if (a.kind === "image" && !a.url) return "";   // picture was too big to keep in saved history
  if (a.kind === "image") {
    return `<div class="art-card"><img class="art-img" src="${a.url}" alt="" data-full="${a.id}"><div class="art-bar"><span title="${escapeHtml(a.prompt)}">${escapeHtml(cut(a.prompt, 60))}</span><button data-dlimg="${a.id}" title="Download">⬇ Save</button></div></div>`;
  }
  if (a.kind === "3d") {
    return `<div class="art-card">${a.snapshot ? `<img class="art-img" src="${a.snapshot}" alt="" data-open3d="${a.id}">` : ""}<div class="art-bar"><span>${escapeHtml(a.title)}</span><button data-open3d="${a.id}">Open 3D</button><button data-glb="${a.id}">GLB</button><button data-code3d="${a.id}">Code</button></div></div>`;
  }
  if (a.kind === "doc") return docCardHtml({ id: a.id, fileKind: a.fileKind, title: a.title, pages: a.pages, size: a.size, path: a.path });
  return "";
}

// Opens a document preview: full-screen in the Android app, a browser tab in the PC extension.
async function openDocument(a) {
  if (!a || !a.url) return;
  const base = (settings.helperUrl || "").replace(/\/$/, "");
  const url = /^https?:/i.test(a.url) ? a.url : base + a.url;
  // Android app: native full-screen viewer (pinch zoom + Save / Share bar)
  if (PLATFORM.openPreview && PLATFORM.openPreview(url, a.title || "")) return;
  if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.create) { chrome.tabs.create({ url }); return; }
  // opening the preview the user asked to see is not a gated action - open it directly
  if (PLATFORM.showBrowser) PLATFORM.showBrowser();
  else if (PLATFORM.openExternal) PLATFORM.openExternal(url);
}

// A long message you sent folds to a few lines, so it does not fill the whole chat.
const openLong = new Set();   // "chat:index" of the ones you unfolded
function foldable(text, i) {
  const s = String(text || "");
  if (s.length <= 400 && s.split("\n").length <= 8) return escapeHtml(s);
  const key = `${current}:${i}`, open = openLong.has(key);
  return `<div class="utext${open ? "" : " folded"}">${escapeHtml(s)}</div><button class="more-btn" type="button" data-more="${key}" aria-expanded="${open}">${open ? "Show less" : "Show more"}</button>`;
}
function userBubble(m, i) {
  if (editingIdx === i && editingChat === current && !isRunning(current)) return editorBubble(m, i);
  const acts = versionSwitch(m, i) + msgActions(i, "user");
  if (typeof m.content === "string") return `<div class="msg user">${foldable(m.content, i)}${acts}</div>`;
  const text = m.display ?? m.content.filter((p) => p.type === "text").map((p) => p.text).join(" ");
  const imgs = m.content.filter((p) => p.type === "image_url").map((p) => `<img src="${p.image_url.url}" alt="">`).join("");
  const files = (m.attachments || []).filter((a) => a.kind !== "image").map((a) => `<span class="ufile">${escapeHtml(a.name)}</span>`).join("");
  const prevs = (m.previews || []).map((p) => docCardHtml({ url: p.url, fileKind: p.kind, title: p.title, pages: p.pages, size: p.size, path: p.path })).join("");
  return `<div class="msg user">${foldable(text, i)}${imgs ? `<div class="uimgs">${imgs}</div>` : ""}${files ? `<div class="ufiles">${files}</div>` : ""}${prevs ? `<div class="uprevs">${prevs}</div>` : ""}${acts}</div>`;
}

// ------------------------------------------------------- per-message actions
// Every reply (old or new) gets a 🔊 Read and 📋 Copy button.
function messageText(m) {
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content)) {
    const t = m.content.filter((p) => p.type === "text").map((p) => p.text).join(" ");
    return (m.display || t || "").trim();
  }
  return String(m.content || "");
}
function msgActions(i, kind) {
  const read = kind === "ai" ? `<button class="mact" type="button" data-read="${i}" title="Read aloud">${ICON.speaker}<span>Read</span></button>` : "";
  const extra = kind === "user"
    ? `<button class="mact" type="button" data-edit="${i}" title="Edit and send again">${ICON.edit}<span>Edit</span></button>`
    : `<button class="mact" type="button" data-again="${i}" title="Get a different answer">${ICON.again}<span>Try again</span></button>`;
  return `<div class="mact-row">${read}<button class="mact" type="button" data-copy="${i}" title="Copy">${ICON.copy}<span>Copy</span></button>${extra}</div>`;
}

// ------------------------------------------------------- edit / try again / versions
// Editing a sent message (or asking for another answer) starts a new version from that
// point. Older versions are kept on the message; ‹ 1/2 › switches between them.
let editingIdx = null, editingChat = null;
const userFields = (m) => ({ content: m.content, display: m.display, attachments: m.attachments, previews: m.previews });
function branchAt(c, u, fields) {
  const m = c.messages[u];
  const versions = m.versions ? [...m.versions] : [null];
  const vi = m.versions ? m.vi : 0;
  versions[vi] = { ...userFields(m), tail: c.messages.slice(u + 1) };
  versions.push(null);                                   // the live (new) version
  c.messages = c.messages.slice(0, u).concat([{ role: "user", ...fields, versions, vi: versions.length - 1 }]);
  if (c.summary && c.summary.upto > u) delete c.summary; // the summary described the old path
  c.interrupted = false;
}
function switchVersion(c, u, dir) {
  const m = c.messages[u];
  if (!m || !m.versions) return;
  const to = m.vi + dir;
  if (to < 0 || to >= m.versions.length || !m.versions[to]) return;
  const versions = [...m.versions];
  versions[m.vi] = { ...userFields(m), tail: c.messages.slice(u + 1) };
  const v = versions[to];
  versions[to] = null;
  const { tail, ...fields } = v;
  c.messages = c.messages.slice(0, u).concat([{ role: "user", ...fields, versions, vi: to }], tail || []);
  if (c.summary && c.summary.upto > u) delete c.summary;
}
function lastUserBefore(c, i) {
  for (let k = i; k >= 0; k--) { const m = c.messages[k]; if (m && m.role === "user" && !m.auto) return k; }
  return -1;
}
function versionSwitch(m, i) {
  if (!m.versions || m.versions.length < 2) return "";
  return `<span class="vsw"><button type="button" data-ver="${i}" data-dir="-1" ${m.vi === 0 ? "disabled" : ""} title="Previous version">‹</button>${m.vi + 1}/${m.versions.length}<button type="button" data-ver="${i}" data-dir="1" ${m.vi === m.versions.length - 1 ? "disabled" : ""} title="Next version">›</button></span>`;
}
function editorBubble(m, i) {
  const text = typeof m.content === "string" ? m.content : (m.display ?? m.content.filter((p) => p.type === "text").map((p) => p.text)[0] ?? "");
  const files = (m.attachments || []).length ? `<div class="hint">Attachments stay as they were.</div>` : "";
  return `<div class="msg user editing"><textarea class="edit-box" id="edit-box" rows="3">${escapeHtml(text)}</textarea>${files}
    <div class="edit-acts"><button class="btn ghost" type="button" data-edit-cancel="1">Cancel</button><button class="btn primary" type="button" data-edit-send="${i}">Send</button></div></div>`;
}
async function sendEdit(i) {
  const c = chats[current];
  const m = c && c.messages[i];
  const box = $("edit-box");
  const text = box ? box.value.trim() : "";
  editingIdx = null;
  if (!m || !text || isRunning(current)) { render(); return; }
  let fields;
  if (typeof m.content === "string") fields = { content: text };
  else {
    const parts = m.content.map((p) => ({ ...p }));
    const first = parts.findIndex((p) => p.type === "text");
    if (first >= 0) parts[first] = { type: "text", text }; else parts.unshift({ type: "text", text });
    fields = { ...userFields(m), content: parts, display: text };
  }
  branchAt(c, i, fields);
  c.updated = Date.now();
  render(); saveChats();
  await runChat(c);
}
async function tryAgain(aiIdx) {
  const c = chats[current];
  if (!c || isRunning(c.id)) return;
  const u = lastUserBefore(c, aiIdx);
  if (u < 0) return;
  const m = c.messages[u];
  branchAt(c, u, userFields(m));
  render(); saveChats();
  await runChat(c);
}
async function msgAction(btn) {
  const c = chats[current];
  const i = Number(btn.dataset.read ?? btn.dataset.copy);
  const text = messageText(c && c.messages[i]);
  if (!text) return;
  if (btn.dataset.read !== undefined) {
    if (btn.classList.contains("on")) { stopSpeaking(); btn.classList.remove("on"); return; }
    document.querySelectorAll(".mact.on").forEach((b) => b.classList.remove("on"));
    btn.classList.add("on");
    try { await speak(text); } finally { btn.classList.remove("on"); }
    return;
  }
  await copyToClipboard(text);
  const label = btn.innerHTML;
  btn.innerHTML = `${ICON.check}<span>Copied</span>`;
  btn.classList.add("done");
  setTimeout(() => { btn.innerHTML = label; btn.classList.remove("done"); }, 1400);
}

let renderQueued = false;
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => {
    renderQueued = false;
    if (PLATFORM.name === "android" && !PLATFORM.visible()) return;   // repainted on return (KMResume)
    render();
  }, 150);
}

// Every paint used to re-render the Markdown of every message in the chat - and a task
// repaints it for each streamed token and after each tool step. On the phone that is what
// made typing stutter and drop letters while I was working. The result depends only on the
// text, so remember it per message (WeakMap: nothing extra gets saved into storage).
const mdMemo = new WeakMap();
let lastCommit = null;   // the finished part of the list as it was last painted
function mdOf(m) {
  const hit = mdMemo.get(m);
  if (hit && hit.src === m.content) return hit.html;
  const html = renderMarkdown(m.content || "");
  mdMemo.set(m, { src: m.content, html });
  return html;
}

// ------------------------------------------------------------------ typing + scrolling
// Replies are revealed smoothly like typing, even when the model sends text in bursts.
// The view follows the reply only while you're at the bottom: scroll up and it stays put
// (read what's already there); the ↓ button or scrolling back down resumes following.
// Every running chat types at its own pace (only the chat you are looking at is painted).
let follow = true, lastAutoTop = 0, touching = false, typingRaf = 0;
function newTyper() { return { shown: 0, msg: null, frame: 0 }; }
function typedTarget(run) {
  if (run.draft && run.draft.content) return run.draft.content;
  if (run.typer.msg) return run.typer.msg.content || "";
  return null;
}
function typingTick() {
  typingRaf = 0;
  let more = false;
  for (const [id, run] of RUNS) {
    const t = run.typer;
    const full = typedTarget(run);
    if (full == null) { t.shown = 0; if (run.done) RUNS.delete(id); continue; }
    const backlog = full.length - t.shown;
    if (backlog > 0) {
      t.shown += Math.min(28, 3 + Math.ceil(backlog / 90)); // ~180-1700 chars/s: reads like typing, still catches up on bursts
      if (t.shown > full.length) t.shown = full.length;
      if (++t.frame % 2 === 0 || t.shown === full.length) {  // repaint at ~30 fps
        if (id === current) {
          const el = $("messages").querySelector("[data-typing]");
          if (el) el.innerHTML = renderMarkdown(full.slice(0, t.shown) + " ▍");
          else if (t.msg) t.shown = full.length;            // bubble not on screen (a note / tool row)
          autoScroll();
        }
      }
    }
    if (t.msg && !run.draft && t.shown >= (t.msg.content || "").length) {
      t.msg = null; t.shown = 0; t.frame = 0;
      if (id === current) render();
      if (run.done) { RUNS.delete(id); continue; }
    }
    if (backlog > 0 || run.draft) more = true;
  }
  if (more) typingRaf = requestAnimationFrame(typingTick);
}
function kickTyping() { if (!typingRaf) typingRaf = requestAnimationFrame(typingTick); }
function typedHtml(full, shown) { return renderMarkdown(full.slice(0, Math.min(shown, full.length)) + " ▍"); }
function autoScroll() {
  const box = $("messages");
  if (!follow || touching) return;
  box.scrollTop = box.scrollHeight;
  lastAutoTop = box.scrollTop;
  updateJumpBtn();
}
function updateJumpBtn() {
  const box = $("messages"), b = $("jump-down");
  if (!b) return;
  const away = box.scrollHeight - box.scrollTop - box.clientHeight > 80;
  b.classList.toggle("hidden", !away);
}
function wireScroll() {
  const box = $("messages");
  box.addEventListener("scroll", () => {
    const fromBottom = box.scrollHeight - box.scrollTop - box.clientHeight;
    if (box.scrollTop < lastAutoTop - 6 && fromBottom > 30) follow = false;   // you scrolled up
    if (fromBottom < 30) follow = true;                                         // back at the bottom
    lastAutoTop = Math.min(lastAutoTop, box.scrollTop) || box.scrollTop;
    if (fromBottom < 30) lastAutoTop = box.scrollTop;
    updateJumpBtn();
  }, { passive: true });
  box.addEventListener("wheel", (e) => { if (e.deltaY < 0) follow = false; }, { passive: true });
  box.addEventListener("touchstart", () => { touching = true; }, { passive: true });
  box.addEventListener("touchend", () => { touching = false; }, { passive: true });
  const b = $("jump-down");
  if (b) b.onclick = () => { follow = true; box.scrollTo({ top: box.scrollHeight, behavior: "smooth" }); lastAutoTop = box.scrollHeight; setTimeout(updateJumpBtn, 400); };
}

// The send button turns into Stop while THIS chat is working (other chats have their own tasks,
// so you can keep typing here - the banner in the chat points at them).
function syncSendBtn() {
  const stop = isRunning(current);
  const b = $("btn-send");
  if (b.classList.contains("stop") === stop) return;
  b.classList.toggle("stop", stop); b.innerHTML = stop ? ICON.stop : ICON.send; b.title = stop ? "Stop" : "Send";
}

// When you switch chats the status line should show what THAT chat is doing (or nothing).
function showStatusOfCurrent() {
  const r = runOf(current);
  $("status-line").textContent = r && !r.done ? (r.status || "Working…") : "";
}

// ------------------------------------------------------------------ home screen
// Claude-style home: a warm greeting, a tab strip and one-line suggestion chips.
const HOME_TABS = {
  chat: {
    label: "Chat",
    blurb: PLATFORM.text.chatBlurb,
    tips: [
      PLATFORM.text.summarise,
      PLATFORM.text.debug,
      ["Search the web for today's top tech news and give me 5 bullet points with links.", "Search the web"],
      ["Read my phone's notifications and tell me what needs my attention.", "Check my notifications"],
    ],
  },
  code: {
    label: "Code",
    blurb: "Build, fix and test code in my workspace.",
    tips: [
      ["Build me a simple budget tracker web app (HTML/CSS/JS, saves to localStorage). Test it, then give me the zip and run instructions.", "Build a small app"],
      ["Look at the files in my active project and explain how the code is put together.", "Explain my project"],
      ["Find and fix the bug in my latest project, then test it again.", "Find and fix a bug"],
      ["Write a Python script that renames and sorts the photos in a folder, with a dry-run option first.", "Write a script"],
    ],
  },
};
function greetWord() { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; }
function homeTab() { return HOME_TABS[settings.homeTab] ? settings.homeTab : "chat"; }
function welcomeHtml() {
  const tab = homeTab(), t = HOME_TABS[tab], proj = activeProject();
  return `<div class="welcome">
    <div class="w-head"><img src="${PLATFORM.text.icon}" alt=""><span class="w-eyebrow">Kash Moni AI</span></div>
    <h1 class="w-greet">${greetWord()}, Kash</h1>
    <div class="w-tabs" role="tablist">${Object.keys(HOME_TABS).map((k) => `<button class="w-tab${k === tab ? " on" : ""}" role="tab" aria-selected="${k === tab}" data-home-tab="${k}">${HOME_TABS[k].label}</button>`).join("")}</div>
    <p class="w-blurb">${t.blurb}${tab === "code" && proj ? ` <span class="w-proj">Working in ${escapeHtml(proj.name)}</span>` : ""}</p>
    ${settings.apiKey ? "" : '<div class="key-note">Add your OpenRouter key in Settings to start</div>'}
    <div class="suggest">${t.tips.map(([prompt, label]) => `<button data-s="${escapeHtml(prompt)}" title="${escapeHtml(prompt)}">${escapeHtml(label)}</button>`).join("")}</div>
  </div>`;
}

function render() {
  syncSendBtn();
  const c = chats[current];
  const box = $("messages");
  if (!c || !c.messages.length) {
    box.innerHTML = welcomeHtml();
    lastCommit = null;   // nothing rendered yet: next paint must rebuild
    updateChips();
    return;
  }
  const results = {};
  c.messages.forEach((m) => { if (m.role === "tool") results[m.tool_call_id] = m; });
  let html = "";
  let group = null;
  const newGroup = () => ({ id: "", steps: [], notes: [], images: [], artifacts: [] });
  const flush = (live) => { if (group) html += (live ? renderLive(group) : renderWork(group)) + group.artifacts.map(artifactCard).join(""); group = null; };
  const msgs = c.messages;
  const run = runOf(c.id) || null;          // this chat's own task, if it has one
  const tp = run ? run.typer : null;
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === "user" && !m.auto) {
      flush(false);
      html += userBubble(m, i);
    } else if (m.role === "user" && m.auto) {
      group = group || newGroup();
      for (const p of m.content || []) if (p.type === "image_url") group.images.push(p.image_url.url);
    } else if (m.role === "assistant" && m.tool_calls && m.tool_calls.length) {
      group = group || newGroup();
      if (m.content && m.content.trim()) group.notes.push({ text: m.content, i });
      for (const call of m.tool_calls) {
        if (!group.id) group.id = "w-" + call.id;
        group.steps.push({ id: call.id, name: call.function.name, args: parseArgs(call), result: results[call.id] });
      }
    } else if (m.role === "assistant") {
      flush(false);
      if (m.content && m.content.trim()) html += tp && m === tp.msg && tp.shown < m.content.length
        ? `<div class="msg ai streaming" data-typing="1">${typedHtml(m.content, tp.shown)}</div>`
        : `<div class="msg ai">${mdOf(m)}${msgActions(i, "ai")}</div>`;
    } else if (m.role === "artifact") {
      group = group || newGroup();
      group.artifacts.push(m);
    } else if (m.role === "error") {
      flush(false);
      html += `<div class="err-box">⚠ ${escapeHtml(m.content)}</div>`;
    } else if (m.role === "note") {
      flush(false);
      html += `<div class="note-box">${escapeHtml(m.content)}</div>`;
    }
  }
  const here = isRunning(c.id);   // is a task working in THIS chat?
  const liveDraft = here && run ? run.draft : null;
  if (here && !group && !(liveDraft && liveDraft.content)) { group = newGroup(); group.id = "w-live"; }
  const writing = !!(liveDraft && liveDraft.content);
  flush(here && !writing);
  const lastMsg = c.messages[c.messages.length - 1];
  const others = [...RUNS.entries()].filter(([id, r]) => id !== c.id && !r.done).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
  if (others.length) {
    const [oid, orun] = others[0], oc = chats[oid];
    const name = oc ? (oc.title || "another chat") : (orun.title || "another chat");
    html += `<div class="resume"><button class="btn ghost" data-goto-running="${oid}">⏳ Working in “${escapeHtml(name)}”${others.length > 1 ? ` +${others.length - 1} more` : ""} · tap to watch</button></div>`;
  }
  if (!isRunning(c.id) && !c.interrupted && lastMsg && lastMsg.role === "error")
    html += `<div class="resume"><button class="btn ghost retry" data-retry="1" title="Run your last request again - no need to retype it">${ICON.retry} Retry</button></div>`;
  if (!isRunning(c.id) && c.interrupted) html += `<div class="resume"><button class="btn primary" data-resume="1">⏯ Resume the interrupted task</button></div>`;

  // While an answer streams in, only that last bubble actually changes. Repainting the
  // whole list every 60 ms made the chat flicker and jump on the phone (the streaming
  // bubble re-ran its fade-in on every paint and attachments were decoded again). So keep
  // the finished part of the list untouched and update just the one bubble.
  const live = box.querySelector(".msg.ai.streaming[data-live]");
  const sameList = lastCommit === html;
  if (sameList) {
    if (writing && !live) box.insertAdjacentHTML("beforeend", `<div class="msg ai streaming" data-live="1" data-typing="1">${typedHtml(liveDraft.content, tp.shown)}</div>`);
    else if (!writing && live) live.remove();
  } else {
    box.innerHTML = html + (writing ? `<div class="msg ai streaming" data-live="1" data-typing="1">${typedHtml(liveDraft.content, tp.shown)}</div>` : "");
    lastCommit = html;
  }
  if (writing || (tp && tp.msg)) kickTyping();
  // Only follow the reply while you're at the bottom; if you scrolled up to read, stay put.
  if (follow && !touching) { box.scrollTop = box.scrollHeight; lastAutoTop = box.scrollTop; }
  updateJumpBtn();
  updateChips();
}

function updatePills() {
  const p = (settings.projects || []).find((x) => x.id === settings.activeProject);
  $("pill-project").classList.toggle("hidden", !p);
  if (p) $("pill-project").querySelector("span").textContent = p.name;
  $("pill-strong").classList.toggle("hidden", !$("strong").checked);
  $("pm-speak").checked = !!settings.speakReplies;
}
function togglePlusMenu(force) {
  const m = $("plus-menu");
  const open = force ?? m.classList.contains("hidden");
  m.classList.toggle("hidden", !open);
  $("btn-plus").classList.toggle("open", open);
  if (open) updatePills();
}
async function captureScreenshot() {
  if (PLATFORM.screenshot) return PLATFORM.screenshot();
  const own = chrome.runtime.getURL("");
  const isPage = (x) => x && !(x.url || "").startsWith(own) && /^https?:|^file:/.test(x.url || "");
  let [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (isPage(t)) return chrome.tabs.captureVisibleTab(t.windowId, { format: "jpeg", quality: 82 });
  // Kash Moni is open as a full tab: briefly show the last page you used, capture it, come back.
  const back = t;
  const page = (await chrome.tabs.query({})).filter(isPage).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  if (!page) throw new Error("Open a web page first");
  await chrome.tabs.update(page.id, { active: true });
  await new Promise((r) => setTimeout(r, 350));
  try { return await chrome.tabs.captureVisibleTab(page.windowId, { format: "jpeg", quality: 82 }); }
  finally { if (back) chrome.tabs.update(back.id, { active: true }).catch(() => {}); }
}
async function attachScreenshot() {
  try {
    setStatus("Taking a screenshot…");
    const url = await captureScreenshot();
    pendingFiles.push({ name: "screenshot.jpg", size: Math.round(url.length * 0.75), kind: "image", dataUrl: url, thumb: url });
    renderAttachments(); setStatus("Screenshot attached"); $("input").focus();
  } catch (e) { setStatus("Screenshot failed: " + (e.message || e)); }
}
function wirePlusMenu() {
  $("btn-plus").onclick = (e) => { e.stopPropagation(); togglePlusMenu(); };
  $("plus-menu").addEventListener("click", (e) => {
    e.stopPropagation();
    if (e.target.closest(".pm-toggle")) return;               // switches stay open
    if (e.target.closest(".pm-item")) togglePlusMenu(false);  // actions close the menu
  });
  $("pm-shot").onclick = attachScreenshot;
  $("pm-project").onclick = openProjects;
  $("pm-model").onclick = (e) => { e.stopPropagation(); toggleModelMenu(true); };
  $("pm-speak").onchange = async () => { settings.speakReplies = $("pm-speak").checked; if (!settings.speakReplies) stopSpeaking(); updateSpeakChip(); await saveStore(); };
  $("pill-strong").onclick = () => { $("strong").checked = false; applySavedEffort(settings.model); updateChips(); };
  $("pill-project").onclick = openProjects;
  document.addEventListener("click", (e) => { if (!e.target.closest("#plus-menu") && !e.target.closest("#btn-plus")) togglePlusMenu(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") togglePlusMenu(false); });
}

// ------------------------------------------------------------------ model picker
// What the next message uses: "auto" (free model for plain chat, main model for tasks) or a model id.
function currentModel() {
  if ($("strong").checked && settings.strongModel) return settings.strongModel;
  const p = settings.pick || "auto";
  if (p === "auto") return settings.freeModel ? "auto" : settings.model;
  return p;
}
function modelLabel(m) {
  if (m === "auto") return "Auto";
  if (!m) return "no model";
  if (m === settings.freeModel) return "Free";
  return m.split("/").pop().replace(/:free$/, " (free)").replace(/-\d{2}-\d{2}$|-\d{8}$/, "");
}
// ------------------------------------------------------------------ thinking effort (composer pill)
// Three plain choices, sent as the model's `reasoning.effort`. Remembered per model,
// so the cheap model can stay on Default while a pricey one is pinned to Quick.
const EFFORTS = [
  { id: "default", label: "Default", effort: "default", hint: "the model decides" },
  { id: "quick", label: "Quick", effort: "low", hint: "least thinking, cheapest" },
  { id: "deep", label: "Deep", effort: "high", hint: "most thinking, slowest" },
];
function effortId() {
  const e = EFFORTS.find((x) => x.effort === (settings.reasoning || "default"));
  return e ? e.id : "default";
}
function renderEffort() {
  const el = $("pill-effort");
  if (!el) return;
  const e = EFFORTS.find((x) => x.id === effortId()) || EFFORTS[0];
  const m = currentModel();
  el.querySelector("span").textContent = e.label;
  el.classList.toggle("quick", e.id === "quick");
  el.classList.toggle("deep", e.id === "deep");
  el.title = `Thinking effort: ${e.label} (${e.hint})${m !== "auto" ? " — " + modelLabel(m) : ""}`;
}
function setEffort(id, model) {
  const e = EFFORTS.find((x) => x.id === id) || EFFORTS[0];
  settings.reasoning = e.effort;
  if (model && model !== "auto") settings.effortMap = { ...(settings.effortMap || {}), [model]: e.id };
  renderEffort();
}
// When you switch model, bring back the effort you last chose for it.
function applySavedEffort(model) {
  const id = (settings.effortMap || {})[model];
  if (id) settings.reasoning = (EFFORTS.find((x) => x.id === id) || EFFORTS[0]).effort;
  renderEffort();
}
async function cycleEffort() {
  const i = EFFORTS.findIndex((x) => x.id === effortId());
  const next = EFFORTS[(i + 1) % EFFORTS.length];
  setEffort(next.id, currentModel());
  await saveStore();
  if (typeof setStatus === "function") setStatus(`Effort: ${next.label} (${next.hint})`);
}
function quickModels() {
  return String(settings.quickModels || "").split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
}
function renderModelMenu() {
  const cur = currentModel();
  const TICK = '<svg class="tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
  const item = (id, label, sub, on) => `<button class="pm-item${on ? " on" : ""}" data-pick="${escapeHtml(id)}" type="button"><span class="pm-label">${escapeHtml(label)}${sub ? `<small>${escapeHtml(sub)}</small>` : ""}</span>${TICK}</button>`;
  const strongOn = $("strong").checked && settings.strongModel;
  let h = "";
  if (settings.freeModel) h += item("auto", "Auto", `Free for chat, ${modelLabel(settings.model)} for tasks`, !strongOn && cur === "auto");
  h += item(settings.model, modelLabel(settings.model), "Main model - always this one", !strongOn && cur === settings.model);
  if (settings.strongModel) h += item("strong", "Strong · " + modelLabel(settings.strongModel), "For big or hard jobs", !!strongOn);
  if (settings.freeModel) h += item(settings.freeModel, "Free only", "$0 - daily limits, may be slower", !strongOn && cur === settings.freeModel);
  const extra = quickModels().filter((m) => m !== settings.model && m !== settings.strongModel && m !== settings.freeModel);
  if (extra.length) h += `<div class="pm-sep"></div><div class="mm-head">Quick models</div>` + extra.map((m) => item(m, modelLabel(m), m, !strongOn && cur === m)).join("");
  h += `<div class="pm-sep"></div><button class="pm-item" data-pick="__more" type="button"><span class="pm-label">More models…<small>Add or change models in Settings</small></span></button>`;
  $("model-menu").innerHTML = h;
}
function toggleModelMenu(force) {
  const m = $("model-menu");
  const open = force ?? m.classList.contains("hidden");
  if (open) { togglePlusMenu(false); renderModelMenu(); }
  m.classList.toggle("hidden", !open);
}
async function pickModel(id) {
  toggleModelMenu(false);
  if (id === "__more") { openSettings(); const f = $("s-quickModels"); if (f) setTimeout(() => f.scrollIntoView({ block: "center" }), 50); return; }
  if (id === "strong") { $("strong").checked = true; updateChips(); return; }
  $("strong").checked = false;
  settings.pick = id;
  applySavedEffort(id === "auto" ? settings.model : id);
  updateChips();
  await saveStore();
}
function wireModelMenu() {
  $("pill-model").onclick = (e) => { e.stopPropagation(); toggleModelMenu(); };
  $("model-menu").addEventListener("click", (e) => {
    e.stopPropagation();
    const b = e.target.closest("[data-pick]");
    if (b) pickModel(b.dataset.pick);
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("#model-menu") && !e.target.closest("#pill-model") && !e.target.closest("#pm-model")) toggleModelMenu(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") toggleModelMenu(false); });
}

function updateChips() {
  const c = chats[current];
  const m = currentModel();
  $("chip-model").textContent = modelLabel(m);
  $("chip-model").title = "Model: " + (m === "auto" ? `Auto (free for chat, ${settings.model} for tasks)` : m);
  $("pill-model").querySelector("span").textContent = modelLabel(m);
  $("pill-model").title = $("chip-model").title + " - tap to change";
  $("pill-model").classList.toggle("hidden", !!($("strong").checked && settings.strongModel)); // the Strong pill shows instead
  renderEffort();
  const cost = c ? c.cost || 0 : 0;
  // A long chat is re-sent on every step of every task in it: that is where a week's tokens
  // go. Nudge toward a fresh chat once it is carrying real baggage.
  const size = c ? String((c.summary ? c.summary.text : "") || "") .length + c.messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : 0), 0) : 0;
  const heavy = size > 120000; // ~30k tokens
  $("chip-cost").textContent = cost ? `${heavy ? "⚠ " : ""}${money(cost)} · ₦${naira(cost)}${c.calls ? ` · ${c.calls}` : ""}` : "";
  $("chip-cost").classList.toggle("warn", !!heavy);
  $("chip-cost").title = c ? `This chat: $${cost.toFixed(4)} = ₦${naira(cost)} (@ ₦${ngnRate()}/$1) · ${c.calls || 0} model calls · ${c.tokens || 0} tokens`
    + (heavy ? `\n\nThis chat is long (~${Math.round(size / 4 / 1000)}k tokens). Every task here re-sends all of it. Starting a new chat for a new task is the cheapest thing you can do - your memories and the workspace carry over.` : "") : "";
  updatePills();
}

let liveStatus = "Thinking…";
function setStatus(t, chatId) {
  if (chatId && chatId !== current) return;   // a task in another chat must not talk over what you are looking at
  $("status-line").textContent = t;
  if (isRunning(current) && /…$/.test(t) && !/^Running /.test(t)) { // thinking/summarising/working… → shown in the chat's live progress row
    liveStatus = /^Working… \(step/.test(t) ? "Thinking…" : t;
    const row = document.querySelector("#w-live-now");
    if (row) row.textContent = liveStatus;
  }
}

// ------------------------------------------------------------ notifications
// One plain-text line from a markdown answer, for the notification body.
function noteSnippet(md, n = 200) {
  return String(md || "").replace(/```[\s\S]*?```/g, " [code] ").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "").replace(/[#*_>|~]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
}
// Should a system notification be shown right now? (Settings → Notifications)
function notifyWanted() {
  const mode = settings.notify || "away";
  if (mode === "off") return false;
  if (mode === "always") return true;
  let seen = true;   // if in doubt, don't buzz
  try { seen = PLATFORM.visible ? !!PLATFORM.visible() : document.visibilityState === "visible"; } catch { /* assume seen */ }
  return !seen;
}
// Tell the user a task ended: err = "" for done, otherwise the error message. Never throws.
function notifyEnded(c, err) {
  try {
    if (!PLATFORM.notify || !notifyWanted()) return;
    const chatId = c.id || "";
    const tag = "km-" + String(chatId).replace(/[^a-zA-Z0-9_-]/g, "").slice(-20);
    if (err) { PLATFORM.notify("⚠️ Kash Moni hit a problem", `${c.title || "Task"}: ${noteSnippet(err, 180)}`, tag, chatId); return; }
    const last = [...c.messages].reverse().find((m) => m.role === "assistant" && m.content && !m.tool_calls);
    PLATFORM.notify("✅ " + (c.title || "Kash Moni"), noteSnippet(last && last.content, 200) || "Task finished", tag, chatId);
  } catch { /* a notice must never break a task */ }
}

// ------------------------------------------------------------------ confirm
function confirmAction(text, chatId) {
  return new Promise((resolve) => {
    const run = chatId ? runOf(chatId) : null;
    // A task in another chat can't pop the confirm bar over what you are looking at: say no
    // and put the reason in that chat, so nothing hangs waiting for a click you never see.
    if (chatId && chatId !== current) { const oc = chats[chatId]; if (oc) { oc.messages.push({ role: "note", content: "Needs your OK: " + text.replace(/[*`#]/g, "").slice(0, 300) + " - switch to this chat and ask again." }); saveChats(); } return resolve(false); }
    $("confirm-text").innerHTML = renderMarkdown(text);
    $("confirm-bar").classList.remove("hidden");
    setStatus("Waiting for your OK…");
    // you are not looking at the app: say so in a system notification instead of waiting silently
    try { if (PLATFORM.notify && notifyWanted()) PLATFORM.notify("❓ Kash Moni needs your OK", noteSnippet(text, 180), "km-ask", chatId || ""); } catch { /* ignore */ }
    const done = (v) => { $("confirm-bar").classList.add("hidden"); $("confirm-yes").onclick = $("confirm-no").onclick = null; resolve(v); };
    $("confirm-yes").onclick = () => done(true);
    $("confirm-no").onclick = () => done(false);
    if (run) run.ctrl.signal.addEventListener("abort", () => done(false), { once: true });
  });
}

// ------------------------------------------------------------------ send
async function send(text) {
  text = (text || "").trim();
  if ((!text && !pendingFiles.length) || isRunning(current)) return;
  if (pendingFiles.some((f) => f.loading)) { setStatus("Still reading your files…"); return; }
  if (!settings.apiKey) { openSettings(); $("s-key-result").textContent = "Add your OpenRouter API key first."; $("s-key-result").className = "hint bad"; return; }
  const c = chat();
  fixDangling(c);
  const files = pendingFiles;
  pendingFiles = []; renderAttachments();
  if (files.length) {
    kmtrace("send files", files.length, files.map((f) => f.kind + ":" + (f.dataUrl || f.text || "").length).join(","));
    await checkHelper();
    c.messages.push(await buildUserMessage(text, files));
    kmtrace("send built");
  } else {
    c.messages.push({ role: "user", content: text });
  }
  if (c.title === "New chat") c.title = (text || files.map((f) => f.name).join(", ")).slice(0, 60);
  c.updated = Date.now();
  $("input").value = ""; autosize(); keepDraft();
  if (PLATFORM.name === "android") $("input").blur();   // drop the keyboard so the reply has room
  render(); saveChats();
  kmtrace("send rendered+saved");
  follow = true;
  $("messages").scrollTop = $("messages").scrollHeight; // jump to your new message

  await runChat(c);
}

// 🧹 Compact: summarise the earlier turns of this chat now, so the next reply
// doesn't re-send (and re-bill) the whole history.
async function compactCurrentChat() {
  const c = chats[current];
  if (isRunning(current)) return;
  if (!c || (c.messages || []).length < 4) { setStatus("Compact needs at least 4 messages in this chat."); return; }
  if (!settings.apiKey) { openSettings(); $("s-key-result").textContent = "Add your OpenRouter key first."; return; }
  const el = $("btn-compact");
  const m = currentModel();
  const useModel = m === "auto" ? settings.model : m;
  if (el) el.classList.add("busy");
  setStatus("Compacting…");
  try {
    await checkHelper();
    const sum = await compactChat(c, settings, useModel || settings.model, PLATFORM, new AbortController().signal, {
      onStatus: setStatus,
      onCost: (a, mm, u) => { recordCost(a, mm, u); c.calls = (c.calls || 0) + 1; },
    });
    setStatus(sum ? `Compacted: ${sum.text.length} chars kept, older turns dropped` : "Nothing to compact — every message is still inside the last few turns.");
    render(); saveChats(); updateChips();
  } catch (e) {
    // The status line is short and easy to miss, so keep the full reason in the chat
    // where it can be read and copied.
    const why = (e && (e.message || e)) || "unknown error";
    setStatus("Compact failed — see the note in this chat");
    c.messages.push({ role: "error", content: "Compact failed on " + (useModel || settings.model) + ": " + why });
    render(); saveChats();
  } finally {
    if (el) el.classList.remove("busy");
  }
}

// Carries on a task that was cut off in the middle (the phone stopped the app while it worked
// in the background, or the panel was closed). auto=true means nobody tapped anything: we
// just pick the task back up, which is what you want when Android killed the app, not you.
function resumeInterrupted(auto) {
  const c = chats[current];
  if (!c || isRunning(c.id) || !c.interrupted) return false;
  c.interrupted = false;
  if (auto) {
    let note = PLATFORM.name === "android"
      ? "Android stopped me while I was working in the background, so I picked the task back up by myself."
      : "The panel closed while I was working, so I picked the task back up by myself.";
    if (PLATFORM.name === "android" && !settings.wakeHint) {
      note += " To stop this happening: Android Settings → Battery → Background usage limits → open “Never sleeping apps” and add Kash Moni AI. Also check Kash Moni AI is not listed under “Sleeping apps”, and turn off “Put unused apps to sleep”.";
      settings.wakeHint = true; saveStore();
    }
    c.messages.push({ role: "note", content: note });
  } else {
    c.messages.push({ role: "user", content: "Please continue where you left off." });
  }
  fixDangling(c);
  saveChats(); renderHistory(); render();
  runChat(c);
  return true;
}

// Stop: kill the JS side (AbortController) AND the work still running in the app itself
// (open HTTP connections), then remember that the user asked to stop so a reload/pause
// never auto-resumes this chat.
function stopRun(chatId) {
  const id = chatId || current;
  const c = chats[id];
  const run = runOf(id);
  if (c) { c.stopRequested = true; saveChats(); }
  setStatus("Stopping…", id);
  // cancelAll closes every open connection in the app, so only use it when no other chat is working
  const last = ![...RUNS.values()].some((r) => !r.done && r !== run);
  try { if (PLATFORM.cancelAll && last) PLATFORM.cancelAll(); } catch { /* older build */ }
  if (run) run.ctrl.abort();
  else if (c) { c.interrupted = false; render(); saveChats(); }
}

// One chat's task. Several can run at once: each has its own AbortController, its own
// streamed draft and its own typing bubble (RUNS). Only the chat on screen is painted.
let spokenAt = 0, spokenLen = 0, sayChain = Promise.resolve();
// clips are fetched in parallel but handed to the phone in order; phone voice is the fallback
function sayPart(part) {
  const seq = speechSeq, voice = settings.readerVoice || DEFAULTS.readerVoice;
  const clip = voice !== "system" && settings.helperUrl && settings.helperToken
    ? helperCall("tts", { text: part, voice }).catch(() => null) : null;
  sayChain = sayChain.then(async () => {
    const r = await clip;
    if (seq !== speechSeq) return;
    if (r && r.ok && r.audio) PLATFORM.sayClip(part, r.audio); else PLATFORM.say(part);
  }).catch(() => {});
}
// hands-free: speak each finished sentence while the reply is still streaming
function sayMore(text, end) {
  const t = String(text || "");
  if (t.length < spokenLen) spokenAt = 0;
  spokenLen = t.length;
  const rest = t.slice(spokenAt);
  const cut = end ? rest.length : Math.max(0, ...[...rest.matchAll(/[.!?\n](?=\s)/g)].map((m) => m.index + 1));
  const part = plainForSpeech(rest.slice(0, cut));
  if (part) sayPart(part);
  spokenAt += cut;
  if (end) spokenAt = spokenLen = 0;
}

async function runChat(c) {
  stopSpeaking();
  if (isRunning(c.id)) return;                      // already working here
  const model = currentModel();
  const run = { ctrl: new AbortController(), draft: null, status: "Thinking…", typer: newTyper(), done: false, at: Date.now(), title: c.title || "chat" };
  const firstRun = !anyRunning();                  // 0 → 1: wake the phone's foreground service
  RUNS.set(c.id, run);
  if (current === c.id) liveStatus = "Thinking…";
  c.running = true; c.interrupted = false; c.stopRequested = false; saveChats(); renderHistory();
  render(); syncSendBtn();
  if (firstRun && PLATFORM.busy) PLATFORM.busy(true);
  if (helperOk && Date.now() - helperAt < 60000) void checkHelper();   // answered recently: check in the background
  else await checkHelper();
  let nextWarn = Number(settings.taskWarn) || 0;
  let outcome = "done", errMsg = "";                 // for the task-finished notification (see notifyEnded)
  try {
    await runAgent(c, settings, model, helperOk, run.ctrl.signal, {
      onUpdate: () => { c.updated = Date.now(); run.at = Date.now(); if (current === c.id) render(); saveChats(); },
      onStatus: (t) => { run.status = t; setStatus(t, c.id); },
      confirm: (text) => confirmAction(text, c.id),
      onStream: (acc) => { if (acc !== run.draft) run.typer.shown = 0; run.draft = acc; if (voiceTurn && PLATFORM.say && acc.content) sayMore(acc.content); if (acc.content) { run.at = Date.now(); setStatus("Writing…", c.id); } if (current === c.id) renderSoon(); },
      onStreamEnd: () => {
        // keep typing out the finished answer smoothly instead of dumping the rest at once
        const last = c.messages[c.messages.length - 1];
        if (run.draft && last && last.role === "assistant" && last.content && last.content === run.draft.content && run.typer.shown < last.content.length) run.typer.msg = last;
        else { run.typer.msg = null; run.typer.shown = 0; }
        run.draft = null;
      },
      localTool,
      onCost: (a, m, u) => { recordCost(a, m, u); c.calls = (c.calls || 0) + 1; updateChips(); },
      beforeStep: async (taskCost) => {
        const { today, month } = spendTotals();
        if (settings.dailyBudget > 0 && today >= settings.dailyBudget) throw new Error(`Daily budget of $${settings.dailyBudget} reached (${moneyBoth(today)} spent today). Raise it in Settings → Spending.`);
        if (settings.monthlyBudget > 0 && month >= settings.monthlyBudget) throw new Error(`Monthly budget of $${settings.monthlyBudget} reached (${moneyBoth(month)} this month). Raise it in Settings → Spending.`);
        if (nextWarn > 0 && taskCost >= nextWarn) {
          const ok = await confirmAction(`This task has cost **${moneyBoth(taskCost)}** so far. Keep going?`, c.id);
          if (!ok) throw new Error(`Stopped at ${moneyBoth(taskCost)} - you chose not to continue.`);
          nextWarn += Number(settings.taskWarn) || 0;
        }
      },
    }, PLATFORM);
    const lastAi = [...c.messages].reverse().find((m) => m.role === "assistant");
    setStatus(model === "auto" && lastAi && lastAi.model && /:free$|^openrouter\/free/.test(lastAi.model) ? "Done · answered free ($0)" : "Done", c.id);
    if (voiceTurn && PLATFORM.say) {
      voiceTurn = false;
      const m = c.messages[c.messages.length - 1];
      sayMore(m && m.role === "assistant" ? m.content : "", true);
      sayChain = sayChain.then(() => PLATFORM.sayDone());
    } else if ((settings.speakReplies || voiceTurn) && current === c.id) {
      voiceTurn = false;
      const last = [...c.messages].reverse().find((m) => m.role === "assistant" && m.content && !m.tool_calls);
      if (last) speak(last.content);
    }
  } catch (e) {
    voiceTurn = false;
    if (e.name === "AbortError") { outcome = "stopped"; c.messages.push({ role: "error", content: "Stopped." }); setStatus("Stopped", c.id); }
    else { outcome = "error"; errMsg = e.message || String(e); c.messages.push({ role: "error", content: errMsg }); setStatus("Error", c.id); }
  } finally {
    fixDangling(c);
    run.draft = null;
    if (!run.typer.msg) run.typer.shown = 0;
    run.done = true; run.status = "";
    if (!run.typer.msg) RUNS.delete(c.id);   // nothing left to type out: forget this task
    c.running = false; c.stopRequested = false;
    if (PLATFORM.busy) PLATFORM.busy(anyRunning());   // keep the phone's foreground service up while another chat still works
    if (current !== c.id) { if (!isRunning(current)) setStatus(`Finished in “${c.title || "chat"}”`); }
    else $("confirm-bar").classList.add("hidden");
    renderHistory();
    syncSendBtn();
    render(); saveChats();
    csSoon(2500);   // share the finished chat with the other device
    refreshCredit(false);
    if (outcome !== "stopped") notifyEnded(c, outcome === "error" ? errMsg : "");   // stopped by you = nothing to announce
  }
}

// ------------------------------------------------------------------ spending
const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
const money = (x) => "$" + (x < 0.01 ? x.toFixed(4) : x < 1 ? x.toFixed(3) : x.toFixed(2));
// Naira side-by-side with dollars: same numbers, the rate from Settings > Spending.
const ngnRate = () => Number(settings.ngnRate) || 1400;
const naira = (x) => { const v = (Number(x) || 0) * ngnRate(); return v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("en-NG"); };
const moneyBoth = (x) => `${money(x)} = \u20a6${naira(x)}`;
const toks = (n) => { n = Number(n) || 0; return n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1000 ? Math.round(n / 1000) + "k" : String(n); };
// List prices, one per line: "Name | $ per 1M in | $ per 1M out". User-editable.
function comparePrices() {
  const rows = [];
  for (const line of String(settings.comparePrices || DEFAULTS.comparePrices).split("\n")) {
    const p = line.split("|").map((x) => x.trim());
    if (p.length < 3 || !p[0]) continue;
    const pin = parseFloat(p[1]), pout = parseFloat(p[2]);
    if (!isFinite(pin) || !isFinite(pout)) continue;
    rows.push({ name: p[0], in: pin, out: pout });
  }
  return rows;
}
const priceOf = (row, tin, tout) => (tin / 1e6) * row.in + (tout / 1e6) * row.out;
// Copy each call to the helper's usage.jsonl so the cost can be measured from outside the
// app (the Spending panel is only reachable by hand). Best effort: never blocks a chat.
function logUsage(amount, model, inTok, outTok, cachedTok) {
  try {
    const { helperUrl, helperToken } = settings;
    if (!helperUrl || !helperToken) return;
    let v = "";
    try { v = (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || ""; } catch (e) {}
    netFetch(helperUrl.replace(/\/$/, "") + "/usage", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-KashMoni-Token": helperToken },
      body: JSON.stringify({ v, model: model || "", in: inTok, out: outTok, cached: cachedTok, cost: amount }),
      keepalive: true,
    }).catch(() => {});
  } catch (e) {}
}

function recordCost(amount, model, usage) {
  amount = Number(amount) || 0;
  const u = usage || {};
  const inTok = Number(u.prompt_tokens) || 0, outTok = Number(u.completion_tokens) || 0;
  // Prompt-cache reads are reported in different places depending on the provider.
  const cachedTok = Number((u.prompt_tokens_details || {}).cached_tokens)
    || Number(u.prompt_cache_hit_tokens) || Number(u.cached_tokens) || 0;
  if (!amount && !inTok && !outTok) return;
  void logUsage(amount, model, inTok, outTok, cachedTok);
  settings.usage = settings.usage || { days: {} };
  const d = (settings.usage.days[dayKey()] = settings.usage.days[dayKey()] || { total: 0, models: {}, in: 0, out: 0, calls: 0 });
  d.total += amount;
  d.in = (Number(d.in) || 0) + inTok;
  d.out = (Number(d.out) || 0) + outTok;
  d.cached = (Number(d.cached) || 0) + cachedTok;   // how much input came from the prompt cache
  d.peakIn = Math.max(Number(d.peakIn) || 0, inTok); // biggest single prompt that day
  d.calls = (Number(d.calls) || 0) + 1;
  const m = String(model || "other").split("/").pop();
  d.models[m] = (d.models[m] || 0) + amount;
  // keep ~13 months
  const keys = Object.keys(settings.usage.days).sort();
  while (keys.length > 400) delete settings.usage.days[keys.shift()];
  saveStoreSoon();
}
function spendTotals() {
  const days = (settings.usage && settings.usage.days) || {};
  const t = dayKey(), m = t.slice(0, 7);
  let today = 0, month = 0, todayIn = 0, todayOut = 0, monthIn = 0, monthOut = 0, monthCalls = 0, monthCached = 0;
  for (const [k, v] of Object.entries(days)) {
    const vin = Number(v.in) || 0, vout = Number(v.out) || 0;
    if (k === t) { today += v.total; todayIn += vin; todayOut += vout; }
    if (k.startsWith(m)) { month += v.total; monthIn += vin; monthOut += vout; monthCalls += Number(v.calls) || 0; monthCached += Number(v.cached) || 0; }
  }
  return { today, month, todayIn, todayOut, monthIn, monthOut, monthCalls, monthCached };
}
let storeTimer = null;
function saveStoreSoon() { saveChats(); }
/** Tokens used this month vs what the same tokens would cost on other vendors' list prices. */
function cmpHtml(tin, tout, paid, calls) {
  const rows = comparePrices();
  if (!tin && !tout) return '<div class="hint">Tokens start counting from this update, so this month\u2019s comparison fills in as you work.</div>';
  const body = rows.length ? `<table class="usage"><tr><th>If you had used</th><th>$</th><th>₦</th></tr>${rows.map((r) => {
    const v = priceOf(r, tin, tout);
    return `<tr><td>${escapeHtml(r.name)}</td><td>$${v.toFixed(2)}</td><td class="ngn">₦${naira(v)}</td></tr>`;
  }).join("")}</table>` : "";
  const first = rows.length ? priceOf(rows[0], tin, tout) : 0;
  return `<div class="hint">This month: <b>${toks(tin)}</b> in + <b>${toks(tout)}</b> out tokens over ${calls} call${calls === 1 ? "" : "s"} \u2014 you paid <b>${moneyBoth(paid)}</b>${first ? `; ${escapeHtml(rows[0].name)} would have been ${moneyBoth(first)}` : ""}.</div>${body}`;
}
function renderUsage() {
  const days = (settings.usage && settings.usage.days) || {};
  const { today, month, monthIn, monthOut, monthCalls, monthCached } = spendTotals();
  const last = Object.keys(days).sort().reverse().slice(0, 14);
  const models = {};
  for (const [k, v] of Object.entries(days)) if (k.startsWith(dayKey().slice(0, 7))) for (const [mm, c] of Object.entries(v.models || {})) models[mm] = (models[mm] || 0) + c;
  const ncol = (v) => `<td class="ngn">₦${naira(v)}</td>`;
  $("usage-box").innerHTML = `<div class="usage-tot"><div><b>${money(today)}</b><span>₦${naira(today)} · today</span></div><div><b>${money(month)}</b><span>₦${naira(month)} · this month</span></div></div>
    <div class="hint">At ₦${ngnRate()}/$1 (change it below).</div>
    ${monthCalls ? `<div class="hint">This month: <b>${Math.round(monthIn / monthCalls).toLocaleString()}</b> input tokens per model call on average, <b>${monthCached.toLocaleString()}</b> of them (${Math.round((monthCached / Math.max(1, monthIn)) * 100)}%) came from the prompt cache. Fewer, smaller calls is what moves the bill \u2014 big tool outputs and long chats are what make it big.</div>` : ""}
    ${last.length ? `<table class="usage"><tr><th>Day</th><th>$</th><th>₦</th></tr>${last.map((k) => `<tr><td>${k}</td><td>$${days[k].total.toFixed(4)}</td>${ncol(days[k].total)}</tr>`).join("")}</table>` : '<div class="hint">No spending recorded yet.</div>'}
    ${Object.keys(models).length ? `<table class="usage"><tr><th>Model (this month)</th><th>$</th><th>₦</th></tr>${Object.entries(models).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>$${v.toFixed(4)}</td>${ncol(v)}</tr>`).join("")}</table>` : ""}
    ${cmpHtml(monthIn, monthOut, month, monthCalls)}`;
}

// ------------------------------------------------------------------ OpenRouter credit
const CREDIT_URL = "https://openrouter.ai/api/v1/credits";
let creditBusy = false, creditTimer = null;
async function refreshCredit(showError) {
  const el = $("pill-credit");
  if (!el) return;
  const key = (settings.apiKey || "").trim();
  if (!key) { el.classList.add("hidden"); return; }
  el.classList.remove("hidden");
  if (creditBusy) return;
  creditBusy = true;
  el.classList.add("loading");
  try {
    const res = await fetch(CREDIT_URL, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const d = ((await res.json()) || {}).data || {};
    const used = Number(d.total_usage || 0), bought = Number(d.total_credits || 0);
    const left = bought - used;
    el.querySelector("span").textContent = "$" + left.toFixed(2);
    el.classList.toggle("low", left < 1);
    el.title = `OpenRouter credit: $${left.toFixed(2)} left (used $${used.toFixed(2)} of $${bought.toFixed(2)}) - tap to refresh`;
  } catch (e) {
    el.querySelector("span").textContent = "$?";
    el.title = "Could not read the OpenRouter credit (" + (e.message || e) + ") - tap to try again";
  } finally {
    creditBusy = false;
    el.classList.remove("loading");
  }
}
function startCreditWatch() {
  refreshCredit(false);
  clearInterval(creditTimer);
  creditTimer = setInterval(() => { if (!document.hidden) refreshCredit(false); }, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshCredit(false); });
}

// ------------------------------------------------------------------ voice
let recog = null;
let voiceOn = false;
let voiceTurn = false;   // this turn came from the wake word: always read the reply aloud
async function startVoice() {
  const btn = $("btn-mic");
  // Phone: Android's own speech recognition, inside the app (words appear live, no popup)
  if (PLATFORM.voiceLive) {
    if (voiceOn) { PLATFORM.voiceLive.stop(); return; }
    voiceOn = true; btn.classList.add("on"); setStatus("Listening… tap the mic to stop");
    const base = $("input").value.trim();
    PLATFORM.voiceLive.start((e) => {
      if (e.type === "partial" || e.type === "final") { $("input").value = (base + " " + (e.text || "")).trim(); autosize(); }
      if (e.type === "final" || e.type === "error") {
        voiceOn = false; btn.classList.remove("on");
        if (e.type === "error" && /unavailable/i.test(e.text || "") && PLATFORM.voiceInput) { legacyVoice(btn); return; }
        setStatus(e.type === "error" ? "Voice: " + e.text : "Ready");
        if (e.type === "final") $("input").focus();
      }
    });
    return;
  }
  // PC: free offline Whisper through the workspace helper (Brave has no built-in speech recognition)
  if (helperOk && settings.whisperModel !== "off") { recordWhisper(btn); return; }
  if (PLATFORM.voiceInput) { legacyVoice(btn); return; }
  browserVoice(btn);
}
async function legacyVoice(btn) {
  {
    btn.classList.add("on");
    try { const t = await PLATFORM.voiceInput(); if (t) { $("input").value = ($("input").value + " " + t).trim(); autosize(); } }
    catch (e) { setStatus("Voice: " + e.message); }
    btn.classList.remove("on");
    return;
  }
}
let rec = null;
function blobToB64(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(blob); });
}
async function recordWhisper(btn) {
  if (rec) { rec.stop(); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) {
    setStatus("Allow the microphone in the tab that just opened, then try again");
    if (typeof chrome !== "undefined" && chrome.tabs) chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html?mic=1") });
    return;
  }
  const chunks = [];
  const type = window.MediaRecorder && MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "";
  rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
  const limit = setTimeout(() => rec && rec.state === "recording" && rec.stop(), 120000);
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.onstop = async () => {
    clearTimeout(limit);
    stream.getTracks().forEach((t) => t.stop());
    btn.classList.remove("on");
    const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
    rec = null;
    if (blob.size < 1500) { setStatus("Didn't catch that - try again"); return; }
    setStatus("Turning your voice into text…");
    try {
      const r = await helperCall("stt", { audio: await blobToB64(blob), mime: blob.type, model: settings.whisperModel || "base" });
      if (!r.ok) throw new Error(r.error || "voice typing failed");
      const base = $("input").value.trim();
      $("input").value = (base + " " + (r.text || "")).trim(); autosize(); $("input").focus();
      setStatus(r.text ? "Ready" : "Didn't catch that - try again");
    } catch (e) { setStatus("Voice: " + e.message); }
  };
  rec.start();
  btn.classList.add("on");
  setStatus("Listening… tap the mic to stop");
}
function browserVoice(btn) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { setStatus("Voice input is not supported here"); return; }
  if (recog) { recog.stop(); return; }
  recog = new SR();
  recog.lang = navigator.language || "en-US";
  recog.interimResults = true;
  recog.continuous = false;
  const base = $("input").value;
  recog.onresult = (e) => { const t = [...e.results].map((r) => r[0].transcript).join(""); $("input").value = (base + " " + t).trim(); autosize(); };
  recog.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      setStatus("Allow the microphone in the tab that just opened, then try again");
      if (typeof chrome !== "undefined" && chrome.tabs) chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html?mic=1") });
    } else setStatus("Voice: " + e.error);
  };
  recog.onend = () => { recog = null; btn.classList.remove("on"); };
  btn.classList.add("on");
  setStatus("Listening…");
  recog.start();
}
function plainForSpeech(md) {
  return String(md || "").replace(/```[\s\S]*?```/g, " (code omitted) ").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "link").replace(/[#*_>|~-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 4000);
}
// Read-aloud. Prefers clean Edge neural voices via the workspace helper;
// falls back to the device voice when the helper is off or edge-tts is missing.
const READER_VOICES = {
  "en-US-AvaMultilingualNeural": "Ava",
  "en-US-EmmaMultilingualNeural": "Emma",
  "en-US-AndrewMultilingualNeural": "Andrew",
  "en-US-BrianMultilingualNeural": "Brian",
  "en-GB-SoniaNeural": "Sonia",
  "en-GB-RyanNeural": "Ryan",
  "en-NG-EzinneNeural": "Ezinne",
  "en-NG-AbeoNeural": "Abeo",
};
// Shown in the voice menu at the top: [id, name, description]
const VOICE_MENU = [
  ["en-US-AvaMultilingualNeural", "Ava", "Female · US · warm"],
  ["en-US-EmmaMultilingualNeural", "Emma", "Female · US · bright"],
  ["en-US-AndrewMultilingualNeural", "Andrew", "Male · US · calm"],
  ["en-US-BrianMultilingualNeural", "Brian", "Male · US · casual"],
  ["en-GB-SoniaNeural", "Sonia", "Female · UK"],
  ["en-GB-RyanNeural", "Ryan", "Male · UK"],
  ["en-NG-EzinneNeural", "Ezinne", "Female · Nigeria"],
  ["en-NG-AbeoNeural", "Abeo", "Male · Nigeria"],
  ["system", "Device voice", "Works offline"],
];
let speechAudio = [];   // <audio> elements currently playing
let speechSeq = 0;      // bumped to cancel an in-flight read-aloud

function readerName() {
  const v = settings.readerVoice || DEFAULTS.readerVoice;
  return v === "system" ? "device voice" : (READER_VOICES[v] || v);
}

function splitForSpeech(t) {
  const sentences = String(t).split(/(?<=[.!?])\s+/);
  const out = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > 200) { out.push(cur); cur = s; }
    else cur = cur ? cur + " " + s : s;
  }
  if (cur) out.push(cur);
  return out
    .flatMap((s) => (s.length > 260 ? (s.match(/.{1,240}(?:\s|$)/g) || [s]) : [s]))
    .map((s) => s.trim())
    .filter(Boolean);
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function playAudioBytes(bytes, mime, seq) {
  return new Promise((resolve, reject) => {
    if (seq !== speechSeq) return resolve();
    const url = URL.createObjectURL(new Blob([bytes], { type: mime || "audio/mpeg" }));
    const a = new Audio(url);
    a._kmUrl = url;
    speechAudio.push(a);
    const done = () => {
      try { URL.revokeObjectURL(url); } catch {}
      speechAudio = speechAudio.filter((x) => x !== a);
      resolve();
    };
    a.onended = done;
    a.onerror = () => { done(); reject(new Error("audio playback failed")); };
    a.play().catch((e) => { done(); reject(e); });
  });
}

async function speakEdge(t, voice) {
  const seq = ++speechSeq;
  const chunks = splitForSpeech(t);
  let next = null;
  for (let i = 0; i < chunks.length; i++) {
    if (seq !== speechSeq) return;
    const cur = next || helperCall("tts", { text: chunks[i], voice });
    next = i + 1 < chunks.length ? helperCall("tts", { text: chunks[i + 1], voice }) : null;
    const r = await cur;
    if (seq !== speechSeq) return;
    if (!r || !r.ok || !r.audio) throw new Error((r && r.error) || "voice service unavailable");
    await playAudioBytes(b64ToBytes(r.audio), r.mime, seq);
  }
}

function speakDevice(t) {
  if (PLATFORM.speak) { PLATFORM.speak(t); return; }
  if (!window.speechSynthesis) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(t);
  u.lang = "en-US";
  speechSynthesis.speak(u);
}

async function speak(md) {
  const t = plainForSpeech(md);
  if (!t) return;
  stopSpeaking();
  const voice = settings.readerVoice || DEFAULTS.readerVoice;
  if (voice !== "system" && settings.helperUrl && settings.helperToken) {
    try { await speakEdge(t, voice); return; }
    catch (e) {
      const msg = (e && e.message) || "voice service unavailable";
      console.warn("Edge read-aloud failed, using device voice:", msg);
      setStatus(/edge-tts/i.test(msg) ? "Read-aloud: " + msg : "Read-aloud: helper off — using device voice");
    }
  }
  speakDevice(t);
}

function stopSpeaking() {
  speechSeq++;
  for (const a of speechAudio) {
    try { a.pause(); } catch {}
    if (a._kmUrl) { try { URL.revokeObjectURL(a._kmUrl); } catch {} }
  }
  speechAudio = [];
  if (PLATFORM.stopSpeaking) PLATFORM.stopSpeaking();
  else if (window.speechSynthesis) speechSynthesis.cancel();
}

// ------------------------------------------------------------------ projects
function activeProject() { return (settings.projects || []).find((p) => p.id === settings.activeProject) || null; }
function renderProjectChip() {
  const p = activeProject();
  $("chip-project").textContent = p ? p.name : "General";
}
function openProjects() {
  const list = settings.projects || [];
  $("proj-list").innerHTML = [{ id: "", name: "General", folder: "" }, ...list].map((p) => `
    <div class="h-item ${p.id === (settings.activeProject || "") ? "active" : ""}" data-proj="${p.id}">
      <div class="t"><div>${escapeHtml(p.name)}</div><div class="d">${p.folder ? "workspace: " + escapeHtml(p.folder) : p.id ? "" : "chats without a project"}</div></div></div>`).join("");
  $("view-projects").classList.remove("hidden");
}
async function switchProject(id) {
  settings.activeProject = id;
  await saveStore();
  const latest = Object.values(chats).filter((c) => (c.project || "") === id).sort((a, b) => b.updated - a.updated)[0];
  current = latest ? latest.id : null;
  saveChats(); renderProjectChip(); render();
}
let editingProject = null;
function renderProjectSettings() {
  const list = settings.projects || [];
  $("pj-list").innerHTML = list.length ? list.map((p) => `<div class="conn"><div class="t"><div>${escapeHtml(p.name)}</div><div>${escapeHtml(p.folder || "")}</div></div><button data-pjedit="${p.id}" title="Edit">${ICON.edit}</button><button data-pjdel="${p.id}" title="Delete">${ICON.trash}</button></div>`).join("")
    : '<div class="hint">No projects yet. Projects keep their own chats, instructions and workspace folder.</div>';
}
function openProjectForm(p) {
  editingProject = p ? p.id : null;
  $("pj-name").value = p ? p.name : ""; $("pj-folder").value = p ? p.folder || "" : ""; $("pj-instr").value = p ? p.instructions || "" : "";
  $("pj-form").classList.remove("hidden");
}
function wireProjects() {
  $("chip-project").onclick = openProjects;
  $("proj-list").onclick = (e) => { const it = e.target.closest("[data-proj]"); if (it && !anyRunning()) { switchProject(it.dataset.proj); $("view-projects").classList.add("hidden"); } };
  $("proj-manage").onclick = () => { $("view-projects").classList.add("hidden"); openSettings(); setTimeout(() => $("pj-section").scrollIntoView(), 50); };
  $("pj-add").onclick = () => openProjectForm(null);
  $("pj-cancel").onclick = () => $("pj-form").classList.add("hidden");
  $("pj-save").onclick = async () => {
    const name = $("pj-name").value.trim();
    if (!name) return;
    const data = { name, folder: $("pj-folder").value.trim().replace(/^\/+|\/+$/g, ""), instructions: $("pj-instr").value.trim() };
    settings.projects = settings.projects || [];
    if (editingProject) Object.assign(settings.projects.find((x) => x.id === editingProject), data);
    else settings.projects.push({ id: "p" + Date.now().toString(36), ...data });
    await saveStore();
    $("pj-form").classList.add("hidden");
    renderProjectSettings(); renderProjectChip();
  };
  $("pj-list").onclick = async (e) => {
    const ed = e.target.closest("[data-pjedit]"), del = e.target.closest("[data-pjdel]");
    if (ed) openProjectForm(settings.projects.find((x) => x.id === ed.dataset.pjedit));
    if (del) {
      settings.projects = settings.projects.filter((x) => x.id !== del.dataset.pjdel);
      if (settings.activeProject === del.dataset.pjdel) settings.activeProject = "";
      await saveStore(); renderProjectSettings(); renderProjectChip();
    }
  };
}

// ------------------------------------------------------------------ backup & restore
function backupData(includeKeys) {
  const st = JSON.parse(JSON.stringify(settings));
  if (!includeKeys) {
    for (const k of ["apiKey", "helperToken", "searchKey"]) st[k] = "";
    st.connections = (st.connections || []).map((c) => ({ ...c, token: "" }));
  }
  return { app: "kashmoni", format: 1, exported: new Date().toISOString(), includesKeys: !!includeKeys, settings: st, chats };
}
async function restoreData(data) {
  if (!data || data.app !== "kashmoni") throw new Error("This is not a Kash Moni backup file.");
  let added = 0;
  for (const [id, c] of Object.entries(data.chats || {})) {
    if (!chats[id] || (c.updated || 0) > (chats[id].updated || 0)) { chats[id] = c; added++; }
  }
  const inc = data.settings || {};
  const keep = { ...settings };
  settings = { ...DEFAULTS, ...settings, ...inc };
  for (const k of ["apiKey", "helperToken", "searchKey"]) if (!inc[k]) settings[k] = keep[k];
  // memories: union
  const mem = [...(keep.memories || [])];
  for (const m of inc.memories || []) if (!mem.some((x) => x.text === m.text)) mem.push({ ...m, id: "m" + (mem.length + 1) + Math.random().toString(36).slice(2, 4) });
  settings.memories = mem;
  // connections: keep existing tokens when the backup has none
  settings.connections = (inc.connections || keep.connections || []).map((c) => {
    const old = (keep.connections || []).find((x) => x.name === c.name);
    return { ...c, token: c.token || (old && old.token) || "" };
  }).filter((c) => c.token);
  await saveStore(); saveChats();
  return added;
}
function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const BK_REPO = "kashmoni-backup";   // private GitHub repo used by the Backup buttons and chat sync
function githubConn() { return (settings.connections || []).find((c) => /api\.github\.com/.test(c.baseUrl || "") && c.token); }
async function gh(method, path, body, accept) {
  const c = githubConn();
  if (!c) throw new Error("Add a GitHub connection first (Settings → Connections).");
  const r = await (PLATFORM.http || fetch)("https://api.github.com" + path, {
    method, headers: { Authorization: "Bearer " + c.token, Accept: accept || "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "KashMoniAI" },
    body: body ? JSON.stringify(body) : undefined, timeout: 120,
  });
  const text = await r.text();
  return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}
async function backupToGitHub() {
  const me = await gh("GET", "/user");
  if (me.status !== 200) throw new Error("GitHub login failed (" + me.status + ")");
  const login = me.json.login;
  let repo = await gh("GET", `/repos/${login}/kashmoni-backup`);
  if (repo.status === 404) {
    repo = await gh("POST", "/user/repos", { name: "kashmoni-backup", private: true, auto_init: true, description: "Kash Moni AI backups (private)" });
    if (repo.status >= 300) throw new Error("Could not create the private repo: " + repo.text.slice(0, 200));
    await new Promise((r) => setTimeout(r, 1500));
  }
  const file = `/repos/${login}/kashmoni-backup/contents/backup.json`;
  const old = await gh("GET", file);
  const sha = old.status === 200 && old.json ? old.json.sha : undefined;
  const put = await gh("PUT", file, { message: "Kash Moni backup " + new Date().toISOString(), content: utf8ToB64(JSON.stringify(backupData($("bk-keys").checked))), sha });
  if (put.status >= 300) throw new Error("Upload failed: " + put.text.slice(0, 200));
  return `${login}/kashmoni-backup (private)`;
}
async function restoreFromGitHub() {
  const me = await gh("GET", "/user");
  if (me.status !== 200) throw new Error("GitHub login failed (" + me.status + ")");
  const r = await gh("GET", `/repos/${me.json.login}/kashmoni-backup/contents/backup.json`, null, "application/vnd.github.raw");
  if (r.status !== 200) throw new Error("No backup found on GitHub (" + r.status + ")");
  return restoreData(JSON.parse(r.text));
}
function wireBackup() {
  const out = (t, ok) => { $("bk-result").className = "hint " + (ok === false ? "bad" : ok ? "ok" : ""); $("bk-result").textContent = t; };
  $("bk-export").onclick = async () => {
    await saveBlob(new Blob([JSON.stringify(backupData($("bk-keys").checked))], { type: "application/json" }), `kashmoni-backup-${dayKey()}.json`);
    out("Backup saved to Downloads/KashMoni.", true);
  };
  $("bk-import").onclick = () => $("bk-file").click();
  $("bk-file").onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    try { const n = await restoreData(JSON.parse(await f.text())); out(`Restored. ${n} chats added/updated.`, true); openSettings(); render(); }
    catch (err) { out("Restore failed: " + err.message, false); }
  };
  $("bk-gh-save").onclick = async () => { out("Backing up to GitHub…"); try { out("Saved to " + await backupToGitHub(), true); } catch (err) { out(err.message, false); } };
  $("bk-gh-restore").onclick = async () => { out("Restoring from GitHub…"); try { const n = await restoreFromGitHub(); out(`Restored from GitHub. ${n} chats added/updated.`, true); openSettings(); render(); } catch (err) { out(err.message, false); } };
  $("cs-on").onchange = async () => { settings.chatSync = $("cs-on").checked; if (!settings.chatSync) settings.chatSyncErr = ""; await saveStore(); renderChatSync(); if (settings.chatSync) csSoon(400); };
  $("cs-now").onclick = async () => { settings.chatSyncErr = ""; csNote("Syncing\u2026"); await csSync(true); };
}

// ------------------------------------------------------------------ chat sync (across devices)
// One file per chat in the private repo BK_REPO, under chats/:
//   chats/<id>__<stamp>.json -> { id, stamp, chat }          (the slimmed chat, same copy saved here)
//   chats/<id>__<stamp>.json -> { id, stamp, deleted: true } (a chat deleted on one device)
// <stamp> is the chat's own "updated" time. The newest stamp per id wins, so two devices that edited
// different chats never clash and the same chat is last-write-wins. The superseded copy of a chat is
// removed from the folder after the newer one lands (git history still has it).
// Only the GitHub connection (Settings > Connections) is used: no helper, no other server.
const CS_BIG = 4000000;         // a single chat bigger than this (chars) is not pushed
let csBusy = false, csTimer = null, csInt = null, csLast = null;
const csLog = (t, n) => { try { if (typeof kmtrace === "function") kmtrace("chatsync " + t + ": " + n); } catch { /* older build */ } };
const csStamp = (c) => (c && (c.updated || c.created)) || 0;

function csNote(t, ok) {   // one status line under the Backup buttons
  const el = $("cs-result");
  if (el) { el.className = "hint" + (ok === true ? " ok" : ok === false ? " bad" : ""); el.textContent = t; }
}
function renderChatSync(busy) {
  const cb = $("cs-on"); if (cb) cb.checked = !!settings.chatSync;
  if (!$("cs-result")) return;
  if (busy || csBusy) return csNote("Syncing\u2026");
  if (!githubConn()) return csNote("Needs the GitHub connection on this device (Settings > Connections, a token with repo scope).");
  if (settings.chatSyncErr) return csNote("Sync error: " + settings.chatSyncErr, false);
  if (!settings.chatSync) return csNote("Off. When on, each chat is kept as its own file in the private repo and pulled on the other device; a chat deleted here is deleted there too.");
  const t = settings.chatSyncAt || 0, sec = t ? Math.round((Date.now() - t) / 1000) : 0;
  const when = !t ? "not yet" : sec < 90 ? sec + " s ago" : Math.round(sec / 60) + " min ago";
  csNote("On \u00b7 last sync " + when + (csLast ? " \u00b7 pulled " + csLast.pulled + ", pushed " + csLast.pushed : "") + ". Newest change wins when both devices edited the same chat.", true);
}

/** "login/repo" for BK_REPO, creating the private repo if it is not there yet. */
async function csRepo() {
  if (settings.chatSyncRepo && /^[^\/\s]+\/[^\/\s]+$/.test(settings.chatSyncRepo)) return settings.chatSyncRepo;
  const me = await gh("GET", "/user");
  if (me.status !== 200 || !me.json || !me.json.login) throw new Error("GitHub login failed (" + me.status + ")");
  const login = me.json.login;
  const have = await gh("GET", "/repos/" + login + "/" + BK_REPO);
  if (have.status === 404) {
    const mk = await gh("POST", "/user/repos", { name: BK_REPO, private: true, auto_init: true, description: "Kash Moni AI private backups" });
    if (mk.status >= 300) throw new Error("Could not create the private repo: " + String(mk.text || "").slice(0, 120));
  } else if (have.status !== 200) throw new Error("GitHub repo check failed (" + have.status + ")");
  settings.chatSyncRepo = login + "/" + BK_REPO;
  return settings.chatSyncRepo;
}

async function csList(repo) {
  const r = await gh("GET", "/repos/" + repo + "/contents/chats");
  if (r.status === 404) return [];           // folder not created yet
  if (r.status !== 200 || !Array.isArray(r.json)) throw new Error("Listing chats failed (" + r.status + ")" + (r.status === 403 ? " \u2013 the token needs write access to " + BK_REPO : ""));
  return r.json;
}

async function csPut(repo, name, text, msg) {
  const r = await gh("PUT", "/repos/" + repo + "/contents/chats/" + encodeURIComponent(name), { message: "chat sync: " + msg, content: utf8ToB64(text) });
  if (r.status === 422) return true;          // already there with this stamp = nothing to do
  if (r.status !== 200 && r.status !== 201) throw new Error("Upload failed (" + r.status + ")" + (r.status === 403 ? " \u2013 the token cannot write to " + BK_REPO : ""));
  return true;
}

/** Remember that a chat was deleted here, so the other device deletes it too (pushed on the next sync). */
function csTomb(id) {
  if (!id) return;
  settings.chatSyncTomb = settings.chatSyncTomb || {};
  settings.chatSyncTomb[id] = Date.now();
  if (settings.chatSync) { saveStoreSoon(); csSoon(1500); }
}

/** Pull what is newer on GitHub, then push what is newer here. */
async function csSync(manual) {
  if (csBusy) return;
  if (!githubConn()) { if (manual) csNote("Add a GitHub connection first: Settings > Connections (a token with repo scope).", false); return; }
  if (!manual && anyRunning()) return;        // a chat that is running belongs to this device until it finishes
  csBusy = true; renderChatSync(true);
  let pulled = 0, pushed = 0, more = false;
  try {
    const repo = await csRepo();
    const files = await csList(repo);
    const remote = {};                        // id -> newest copy on GitHub
    for (const f of files) {
      const m = /^(.+)__(\d+)\.json$/.exec((f && f.name) || "");
      if (!m) continue;
      const id = m[1], st = +m[2];
      if (!remote[id] || st > remote[id].st) remote[id] = { st, name: f.name, sha: f.sha };
    }
    // 1) pull: newer on GitHub than here
    const tombAll = settings.chatSyncTomb || {};   // deletions already known here (kept as markers)
    const want = Object.keys(remote).filter((id) => !isRunning(id) && remote[id].st > Math.max(chats[id] ? csStamp(chats[id]) : 0, +tombAll[id] || 0));
    want.sort((a, b) => remote[b].st - remote[a].st);
    if (want.length > 15) more = true;
    for (const id of want.slice(0, 15)) {
      const r = await gh("GET", "/repos/" + repo + "/contents/chats/" + encodeURIComponent(remote[id].name), null, "application/vnd.github.raw");
      if (r.status !== 200) continue;
      let o = null; try { o = JSON.parse(r.text); } catch { continue; }
      if (!o || String(o.id) !== id || +o.stamp !== remote[id].st) continue;
      if (o.deleted) {
        if (chats[id]) { delete chats[id]; if (current === id) current = null; }
        settings.chatSyncTomb = settings.chatSyncTomb || {};
        settings.chatSyncTomb[id] = remote[id].st;   // remember it is gone, so it is not pulled again
      } else if (o.chat && typeof o.chat === "object") {
        if (settings.chatSyncTomb && settings.chatSyncTomb[id]) delete settings.chatSyncTomb[id];   // newer edit beats the delete
        const c2 = Object.assign({}, o.chat, { id, updated: remote[id].st });
        delete c2.running; delete c2.stopRequested; delete c2.interrupted;   // a synced copy is never a live run here
        chats[id] = c2;
      }
      pulled++;
    }
    if (pulled) { saveChats(); render(); renderHistory(); if (typeof renderProjectChip === "function") renderProjectChip(); }

    // 2) push deletions first (tiny files), then changed chats, newest first
    const tomb = settings.chatSyncTomb || {};
    for (const id of Object.keys(tomb)) {
      const ts = +tomb[id] || 0;
      if (!ts || (remote[id] && remote[id].st >= ts)) continue;   // already on GitHub (kept as a marker so it is not pulled back)
      if (chats[id] && csStamp(chats[id]) > ts) { delete tomb[id]; continue; }   // edited here after the delete: the chat wins
      if (isRunning(id)) continue;
      await csPut(repo, id + "__" + ts + ".json", JSON.stringify({ id, stamp: ts, deleted: true }), "delete " + id);
      pushed++;
      const oldT = remote[id];
      if (oldT && oldT.st < ts && oldT.sha)
        await gh("DELETE", "/repos/" + repo + "/contents/chats/" + encodeURIComponent(oldT.name), { message: "chat sync: drop old copy of " + id, sha: oldT.sha });
    }
    settings.chatSyncTomb = tomb;
    const ids = Object.keys(chats).filter((id) => !isRunning(id) && csStamp(chats[id]) > ((remote[id] || {}).st || 0));
    ids.sort((a, b) => csStamp(chats[b]) - csStamp(chats[a]));
    if (ids.length > 6) more = true;
    for (const id of ids.slice(0, 6)) {
      const st = csStamp(chats[id]);
      const body = JSON.stringify({ id, stamp: st, chat: slimChats({ [id]: chats[id] }).chats[id] });
      if (body.length > CS_BIG) { csLog("skip big chat", id); continue; }
      await csPut(repo, id + "__" + st + ".json", body, String(chats[id].title || id).slice(0, 60));
      pushed++;
      const old = remote[id];
      if (old && old.st < st && old.sha)      // drop the superseded copy (keeps the repo small; git history keeps it)
        await gh("DELETE", "/repos/" + repo + "/contents/chats/" + encodeURIComponent(old.name), { message: "chat sync: drop old copy of " + id, sha: old.sha });
    }
    settings.chatSyncAt = Date.now(); settings.chatSyncErr = "";
    csLast = { pulled, pushed };
    csLog("sync", "pulled " + pulled + " pushed " + pushed);
    if (more && settings.chatSync) csSoon(4000);   // more to move: carry on shortly
  } catch (err) {
    settings.chatSyncErr = (err && err.message) || String(err);
    csLog("error", settings.chatSyncErr);
  } finally {
    csBusy = false; saveStoreSoon(); renderChatSync();
  }
}

/** Run a sync shortly (debounced). Does nothing while sync is off. */
function csSoon(ms) {
  if (!settings.chatSync) return;
  clearTimeout(csTimer);
  csTimer = setTimeout(() => { csTimer = null; if (settings.chatSync && !anyRunning()) csSync(false); }, ms || 2500);
}
/** Every 90 s while the app is on screen, plus shortly after it opens. */
function startChatSync() {
  clearInterval(csInt);
  csInt = setInterval(() => { if (settings.chatSync && !anyRunning() && document.visibilityState !== "hidden") csSync(false); }, 90000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && settings.chatSync) csSoon(1200); });
  if (settings.chatSync) csSoon(4000);
  renderChatSync();
}

// ------------------------------------------------------------------ updates
let updateInfo = null;
async function helperCall(action, body = {}) {
  const r = await (PLATFORM.http || fetch)(settings.helperUrl.replace(/\/$/, "") + "/" + action, {
    method: "POST", headers: { "Content-Type": "application/json", "X-KashMoni-Token": settings.helperToken }, body: JSON.stringify(body), timeout: 300,
  });
  return r.json();
}
async function checkUpdates(manual) {
  const out = (t, ok) => { if ($("upd-result")) { $("upd-result").className = "hint " + (ok === false ? "bad" : ok ? "ok" : ""); $("upd-result").textContent = t; } };
  const repo = settings.updateRepo;
  if (!repo) { out("Set the update repo first.", false); return; }
  updateInfo = { app: null, helper: null };
  const notes = [];
  if (PLATFORM.name === "android") {
    const http = PLATFORM.http || fetch;
    const mine = PLATFORM.appBuild ? await PLATFORM.appBuild() : 0;
    const soon = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
    let n = 0, assetUrl = "";
    const fallbackUrl = `https://github.com/${repo}/releases/latest/download/KashMoniAI.apk`;
    // 1) GitHub API. A phone on a carrier IP shares the anonymous 60-requests/hour
    //    budget with everyone else on that IP, so a 403 here is normal - never
    //    read it as "up to date".
    try {
      const r = await soon(http(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "KashMoniAI" } }), 12000);
      if (r.ok) {
        const j = await r.json();
        n = parseInt(String(j.tag_name || "").replace(/\D+/g, ""), 10) || 0;
        const asset = (j.assets || []).find((a) => /\.apk$/i.test(a.name));
        if (asset) assetUrl = asset.browser_download_url;
      }
    } catch (e) { /* fall through to the feed */ }
    // 2) The release atom feed lives on github.com itself, so it is not rate-limited
    //    the same way and needs no token: the newest <entry> id carries the tag.
    if (!n) {
      try {
        const r2 = await soon(http(`https://github.com/${repo}/releases.atom`, { headers: { "User-Agent": "KashMoniAI" } }), 12000);
        const xml = r2.ok ? await r2.text() : "";
        const idm = /Repository\/\d+\/([^<\s]+)/.exec(xml);
        if (idm) n = parseInt(idm[1].replace(/\D+/g, ""), 10) || 0;
      } catch (e) { /* nothing else to try */ }
    }
    if (!n) notes.push("Could not check for app updates (GitHub unreachable or rate-limited). Try again later.");
    else if (100 + n > mine) {
      updateInfo.app = { url: assetUrl || fallbackUrl, build: n };
      notes.push(`New app build ${n} (you have ${mine - 100}).`);
    } else notes.push(`App is up to date (build ${mine - 100}).`);
  }
  if (helperOk) {
    try {
      const r = await helperCall("update_check", { repo });
      if (r.ok && r.available) { updateInfo.helper = r; notes.push(r.mode === "git" ? `${r.changes.length} new change(s):\n` + r.changes.slice(0, 8).join("\n") : r.changes.join("")); }
      else if (r.ok) notes.push(r.mode === "git" ? "Kash Moni (PC) is up to date." : "Helper is up to date.");
      else notes.push(r.error);
    } catch (e) { notes.push("Helper update check failed: " + e.message); }
  } else if (PLATFORM.name !== "android") notes.push("Start the workspace helper to check for updates.");
  const available = !!(updateInfo.app || updateInfo.helper);
  out(notes.join("\n"), available ? true : undefined);
  $("update-banner").classList.toggle("hidden", !available);
  $("upd-install").disabled = !available;
}
async function installUpdate() {
  const out = (t, ok) => { $("upd-result").className = "hint " + (ok === false ? "bad" : ok ? "ok" : ""); $("upd-result").textContent = t; };
  if (!updateInfo) await checkUpdates();
  if (!updateInfo || !(updateInfo.app || updateInfo.helper)) { out("Nothing to update."); return; }
  if (updateInfo.helper) {
    setStatus("Updating…");
    const r = await helperCall("update_apply", { repo: settings.updateRepo });
    if (!r.ok) { out("Update failed: " + r.error, false); return; }
    out(`Updated to ${r.updated_to}. ${r.note || ""}`, true);
    if (r.mode === "git" && typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.reload) {
      setStatus("Reloading Kash Moni…");
      setTimeout(() => chrome.runtime.reload(), 3000);
    }
  }
  if (updateInfo.app && PLATFORM.openExternal) {
    out("Downloading the new app… open it when the download finishes and tap Install.", true);
    PLATFORM.openExternal(updateInfo.app.url);
  }
  $("update-banner").classList.add("hidden");
}
async function rollbackUpdate() {
  const out = (t, ok) => { $("upd-result").className = "hint " + (ok === false ? "bad" : ok ? "ok" : ""); $("upd-result").textContent = t; };
  if (!helperOk) { out("The helper must be running.", false); return; }
  const r = await helperCall("update_rollback", {});
  if (!r.ok) { out("Rollback failed: " + r.error, false); return; }
  out(`Rolled back to ${r.rolled_back_to}. ${r.note || ""}`, true);
  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.reload) setTimeout(() => chrome.runtime.reload(), 3000);
}

// ------------------------------------------------------------------ history sidebar
const isDocked = () => window.matchMedia("(min-width: 860px)").matches;
function openHistory() {
  const d = $("view-history");
  if (!isDocked() && !d.classList.contains("hidden")) { closeHistory(); return; }
  d.classList.remove("hidden");
  renderHistory();
  // focus the search box on computers only (on phones it would pop up the keyboard)
  if (!isDocked() && window.matchMedia("(hover: hover)").matches) setTimeout(() => $("history-search").focus(), 50);
}
function closeHistory() { $("view-history").classList.add("hidden"); $("history-search").value = ""; }
function dayBucket(t) {
  const d = new Date(t), now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (t >= start) return "Today";
  if (t >= start - 864e5) return "Yesterday";
  if (t >= start - 7 * 864e5) return "Previous 7 days";
  if (t >= start - 30 * 864e5) return "Previous 30 days";
  return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}
function renderHistory() {
  const q = $("history-search").value.toLowerCase().trim();
  const all = $("history-all") && $("history-all").checked;
  const list = Object.values(chats).sort((a, b) => b.updated - a.updated)
    .filter((c) => all || q || (c.project || "") === (settings.activeProject || ""))
    .filter((c) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => String(typeof m.content === "string" ? m.content : m.display || "").toLowerCase().includes(q)));
  const projName = (id) => ((settings.projects || []).find((p) => p.id === id) || {}).name || "";
  let html = "", last = "";
  for (const c of list) {
    const g = dayBucket(c.updated);
    if (g !== last) { html += `<div class="h-group">${escapeHtml(g)}</div>`; last = g; }
    const proj = (all || q) && c.project ? `<div class="d">${escapeHtml(projName(c.project))}</div>` : "";
    html += `<div class="h-item ${c.id === current ? "active" : ""}${isRunning(c.id) ? " busy" : ""}" data-id="${c.id}" title="${escapeHtml(c.title)}">
      <div class="t"><div>${escapeHtml(c.title)}</div>${proj}</div>
      <button data-del="${c.id}" title="Delete">${ICON.trash}</button>
    </div>`;
  }
  // Chats hidden by the project filter must never look like lost history.
  const notHere = !html && !q && Object.keys(chats).length;
  $("history-list").innerHTML = html || `<div class="h-empty">${q ? "No chats match your search." : notHere ? `No chats in ${escapeHtml(projName(settings.activeProject) || "this project")}. <button type="button" class="linkish" data-show-all="1">Show all chats</button>` : "No chats yet. Start one below."}</div>`;
}

// ------------------------------------------------------------------ voice menu (top bar)
function renderVoiceMenu() {
  const cur = settings.readerVoice || DEFAULTS.readerVoice;
  $("vm-auto").checked = !!settings.speakReplies;
  $("vm-list").innerHTML = VOICE_MENU.map(([id, name, desc]) => `
    <div class="pop-item ${id === cur ? "active" : ""}" data-voice="${id}" role="menuitemradio" aria-checked="${id === cur}">
      <span class="pop-check">${id === cur ? ICON.check : ""}</span>
      <span class="pop-text"><b>${escapeHtml(name)}</b><small>${escapeHtml(desc)}</small></span>
      <button class="pop-play" data-preview="${id}" title="Preview ${escapeHtml(name)}" type="button">${ICON.play}</button>
    </div>`).join("");
}
function toggleVoiceMenu(force) {
  const m = $("voice-menu");
  const open = force ?? m.classList.contains("hidden");
  if (open) { renderVoiceMenu(); m.classList.remove("hidden"); $("btn-voice").classList.add("on"); }
  else { m.classList.add("hidden"); $("btn-voice").classList.remove("on"); }
}
async function previewVoice(id) {
  const before = settings.readerVoice;
  settings.readerVoice = id;
  try { await speak("Hi, I'm " + (id === "system" ? "your device voice" : READER_VOICES[id] || "your reader") + ". This is how I'll read your replies."); }
  catch { /* ignore */ }
  finally { settings.readerVoice = before; }
}
function wireVoiceMenu() {
  $("btn-voice").onclick = (e) => { e.stopPropagation(); toggleVoiceMenu(); };
  $("voice-menu").onclick = async (e) => {
    e.stopPropagation();
    const play = e.target.closest("[data-preview]");
    if (play) { previewVoice(play.dataset.preview); return; }
    const item = e.target.closest("[data-voice]");
    if (item) {
      settings.readerVoice = item.dataset.voice;
      await saveStore();
      renderVoiceMenu(); updateSpeakChip();
      setStatus("Reader: " + readerName());
    }
  };
  $("vm-auto").onchange = async () => {
    settings.speakReplies = $("vm-auto").checked;
    if (!settings.speakReplies) stopSpeaking();
    updateSpeakChip(); await saveStore();
  };
  document.addEventListener("click", (e) => { if (!e.target.closest("#voice-menu")) toggleVoiceMenu(false); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    toggleVoiceMenu(false);
    if (!isDocked() && !$("view-history").classList.contains("hidden")) closeHistory();
  });
}

// ------------------------------------------------------------------ scheduled tasks
// settings.tasks = [{id, name, prompt, cron, enabled, deliver:{phone,file}, next, lastRun, lastText, lastFile, chatId, running}]
// Small cron matcher: "minute hour day-of-month month weekday" (weekday 0-6, 7 = Sunday).
function cronSet(spec, lo, hi, names) {
  const out = new Set();
  for (const part of String(spec || "").split(",")) {
    const bits = part.split("/");
    const step = bits[1] ? parseInt(bits[1], 10) : 1;
    if (!step || step < 1) return null;
    const r = bits[0];
    let a, b;
    if (r === "*" || r === "?") { a = lo; b = hi; }
    else if (/^\d+(-\d+)?$/.test(r)) {
      if (r.includes("-")) { const p = r.split("-"); a = parseInt(p[0], 10); b = parseInt(p[1], 10); }
      else { a = b = parseInt(r, 10); if (step > 1) b = hi; }
    }
    else if (names) { a = b = names[r.toLowerCase()]; if (a === undefined) return null; }
    else return null;
    if (!isFinite(a) || !isFinite(b) || a < lo || b > hi || b < a) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out.size ? [...out].sort((x, y) => x - y) : null;
}
const CRON_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const CRON_DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const cronCache = new Map();
// @daily / @hourly … shorthands (what people often copy from cron examples)
const CRON_MACROS = { "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *" };
function parseCron(expr) {
  const key = String(expr || "").trim().toLowerCase().replace(/\s+/g, " ");
  const k2 = CRON_MACROS[key] || key;
  if (cronCache.has(key)) return cronCache.get(key);
  const f = k2.split(" ");
  let p = null;
  if (f.length === 5) {
    const min = cronSet(f[0], 0, 59), hour = cronSet(f[1], 0, 23), dom = cronSet(f[2], 1, 31), mon = cronSet(f[3], 1, 12, CRON_MONTHS), dow = cronSet(f[4], 0, 7, CRON_DAYS);
    if (min && hour && dom && mon && dow)
      p = { min, hour, dom, mon, dow: [...new Set(dow.map((d) => (d === 7 ? 0 : d)))].sort(), anyDom: f[2] === "*" || f[2] === "?", anyDow: f[4] === "*" || f[4] === "?" };
  }
  cronCache.set(key, p);
  return p;
}
function cronDayOk(p, d) {
  if (!p.mon.includes(d.getMonth() + 1)) return false;
  if (p.anyDom && p.anyDow) return true;
  const dm = p.dom.includes(d.getDate()), dw = p.dow.includes(d.getDay());
  if (p.anyDom) return dw;
  if (p.anyDow) return dm;
  return dm || dw;   // classic cron: both given means either one
}
/** Next matching time (ms) after `after`; 0 when the schedule never fires or the text is bad. */
function cronNext(expr, after = Date.now()) {
  const p = parseCron(expr);
  if (!p) return 0;
  const d = new Date(after); d.setSeconds(0, 0); d.setMinutes(d.getMinutes() + 1);
  for (let day = 0; day < 1600; day++) {
    if (cronDayOk(p, d)) {
      for (const h of p.hour) {
        if (h < d.getHours()) continue;
        for (const m of p.min) {
          if (h === d.getHours() && m < d.getMinutes()) continue;
          const x = new Date(d); x.setHours(h, m, 0, 0);
          return x.getTime();
        }
      }
    }
    d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0);
  }
  return 0;
}
function fmtWhen(ts) {
  if (!ts) return "never";
  const d = new Date(ts), now = new Date(), hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return "today " + hm;
  if (d.toDateString() === new Date(now.getTime() + 864e5).toDateString()) return "tomorrow " + hm;
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()] + " " + hm + " (" + d.getDate() + "/" + (d.getMonth() + 1) + ")";
}
const tasks = () => (settings.tasks = Array.isArray(settings.tasks) ? settings.tasks : []);
const taskSlug = (s) => String(s || "task").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "task";
let editingTask = null, taskTimer = null;

function renderTasks() {
  const box = $("tasks-box");
  if (!box) return;
  const list = tasks();
  box.innerHTML = list.length ? list.map((t) => {
    const nextOk = !!parseCron(t.cron);
    const state = t.running ? "Running now…" : !t.enabled ? "Off" : nextOk ? "Next: " + fmtWhen(t.next) : "Schedule is not valid";
    return `<div class="task-item" data-id="${escapeHtml(t.id)}">
      <label class="task-head"><input type="checkbox" data-act="toggle" ${t.enabled ? "checked" : ""}> <b>${escapeHtml(t.name || "Task")}</b> <span class="hint">${escapeHtml(t.cron)}</span></label>
      <div class="hint">${escapeHtml(state)}${t.lastRun ? " · last run " + new Date(t.lastRun).toLocaleString() : ""}</div>
      ${t.lastText ? `<div class="task-last${t.lastErr ? " bad" : ""}">${escapeHtml(t.lastText.slice(0, 180))}</div>` : ""}
      ${t.lastFile ? `<div class="hint">Saved: ${escapeHtml(t.lastFile)}${t.chatId && chats[t.chatId] ? ' · <a href="#" data-act="open">open chat</a>' : ""}</div>` : (t.chatId && chats[t.chatId] ? '<div class="hint"><a href="#" data-act="open">open last chat</a></div>' : "")}
      <div class="row">
        <button class="btn ghost" data-act="run" type="button">Run now</button>
        <button class="btn ghost" data-act="edit" type="button">Edit</button>
        <button class="btn ghost danger" data-act="del" type="button">Delete</button>
      </div>
    </div>`;
  }).join("") : '<div class="hint">No scheduled tasks yet.</div>';
}
function resetTaskForm() {
  editingTask = null;
  if (!$("t-name")) return;
  $("t-name").value = ""; $("t-prompt").value = ""; $("t-cron").value = "";
  $("t-phone").checked = true; $("t-file").checked = true;
  $("t-next").className = "hint"; $("t-next").textContent = TASK_HELP;
}
const TASK_HELP = "Cron: minute hour day month weekday — \"0 8 * * *\" = every day 08:00, \"*/30 * * * *\" = every 30 min, \"0 9 * * 1-5\" = weekdays 09:00.";
function taskPreview() {
  const el = $("t-next");
  if (!el) return;
  const expr = $("t-cron").value.trim();
  if (!expr) { el.className = "hint"; el.textContent = TASK_HELP; return; }
  const ts = cronNext(expr, Date.now());
  if (!ts) { el.className = "hint bad"; el.textContent = "Not a valid schedule. " + TASK_HELP; return; }
  el.className = "hint ok"; el.textContent = "Next run: " + fmtWhen(ts) + " · then " + fmtWhen(cronNext(expr, ts));
}
function saveTaskForm() {
  const el = $("t-next");
  const name = $("t-name").value.trim() || "Task";
  const prompt = $("t-prompt").value.trim();
  const cron = $("t-cron").value.trim().replace(/\s+/g, " ");
  if (!prompt) { el.className = "hint bad"; el.textContent = "Write what the agent should do."; return; }
  if (!cronNext(cron, Date.now())) { el.className = "hint bad"; el.textContent = "Not a valid schedule. " + TASK_HELP; return; }
  const list = tasks();
  let t = editingTask ? list.find((x) => x.id === editingTask) : null;
  if (!t) { t = { id: "k" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), enabled: true, created: Date.now() }; list.push(t); }
  Object.assign(t, { name, prompt, cron, deliver: { phone: $("t-phone").checked, file: $("t-file").checked } });
  t.next = cronNext(cron, Date.now());
  t.lastText = ""; t.lastErr = false;
  resetTaskForm(); saveStoreSoon(); renderTasks();
  setStatus(`Saved “${name}” — next run ${fmtWhen(t.next)}`);
}
function editTask(t) {
  editingTask = t.id;
  $("t-name").value = t.name || ""; $("t-prompt").value = t.prompt || ""; $("t-cron").value = t.cron || "";
  $("t-phone").checked = !!(t.deliver && t.deliver.phone); $("t-file").checked = !!(t.deliver && t.deliver.file);
  taskPreview();
  $("t-name").scrollIntoView({ block: "center" });
}
function wireTasks() {
  const box = $("tasks-box");
  if (!box) return;
  box.onchange = (e) => {
    const cb = e.target.closest('input[data-act="toggle"]');
    if (!cb) return;
    const t = tasks().find((x) => x.id === e.target.closest(".task-item").dataset.id);
    if (!t) return;
    t.enabled = cb.checked;
    if (t.enabled && (!t.next || t.next < Date.now())) t.next = cronNext(t.cron, Date.now());
    saveStoreSoon(); renderTasks();
  };
  box.onclick = (e) => {
    const el = e.target.closest("[data-act]");
    if (!el || el.tagName === "INPUT") return;
    const item = el.closest(".task-item");
    const t = item && tasks().find((x) => x.id === item.dataset.id);
    if (!t) return;
    e.preventDefault();
    const act = el.dataset.act;
    if (act === "run") { t.next = cronNext(t.cron, Date.now()) || t.next; runScheduled(t); renderTasks(); }
    else if (act === "edit") editTask(t);
    else if (act === "del") { settings.tasks = tasks().filter((x) => x.id !== t.id); if (editingTask === t.id) resetTaskForm(); saveStoreSoon(); renderTasks(); }
    else if (act === "open" && chats[t.chatId]) openChatById(t.chatId);
  };
  $("t-save").onclick = saveTaskForm;
  $("t-cancel").onclick = () => { resetTaskForm(); };
  $("t-cron").oninput = taskPreview;
  resetTaskForm();
}
/** Runs one task in its own chat (never touches the chat you are looking at) and delivers the answer. */
async function runScheduled(t) {
  if (t.running) return;
  if (!settings.apiKey) { t.lastText = "No OpenRouter API key set."; t.lastErr = true; saveStoreSoon(); return; }
  t.running = true; t.lastStart = Date.now(); saveStoreSoon();
  const id = "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const name = t.name || "Task";
  const c = { id, title: "⏰ " + name, created: Date.now(), updated: Date.now(), messages: [{ role: "user", content: t.prompt }], cost: 0, tokens: 0, project: settings.activeProject || "", task: t.id };
  chats[id] = c;
  renderHistory(); saveChats(); renderTasks();
  let err = "";
  try { await runChat(c); } catch (e) { err = e.message || String(e); }
  const lastAi = [...c.messages].reverse().find((m) => m.role === "assistant" && m.content && !m.tool_calls);
  const lastErr = [...c.messages].reverse().find((m) => m.role === "error");
  const text = err || (lastErr ? lastErr.content : "") || (lastAi ? String(lastAi.content) : "") || "(no answer)";
  t.running = false; t.lastRun = Date.now(); t.chatId = id; t.lastErr = !!err || !!lastErr;
  t.lastText = String(text).replace(/\s+/g, " ").trim().slice(0, 300);
  await deliverTask(t, text);
  saveStoreSoon(); saveChats(); renderHistory(); renderTasks();
  if (!$("view-settings").classList.contains("hidden")) renderTasks();
}
async function deliverTask(t, text) {
  const d = t.deliver || {};
  const name = t.name || "Scheduled task";
  const plain = String(text || "").replace(/[*`#>_]/g, "").replace(/\s+/g, " ").trim();
  const short = plain.length > 380 ? plain.slice(0, 380) + "…" : plain;
  if (!settings.helperUrl || !settings.helperToken) return;
  if (d.file) {
    try {
      const now = new Date();
      const stamp = now.toISOString().slice(0, 16).replace(/[:T]/g, "-");
      const path = `scheduled-results/${taskSlug(name)}-${stamp}.md`;
      const r = await helperCall("write", { path, content: `# ${name}\n\nSchedule: \`${t.cron}\`\nRun: ${now.toLocaleString()}\n\n${text}\n` });
      if (!r || r.ok === false) throw new Error((r && (r.error || r.message)) || "write failed");
      t.lastFile = r.path || path;
    } catch (e) { t.lastFileNote = "Could not save the result: " + (e.message || e); }
  }
  if (d.phone) {
    try {
      const info = await helperCall("info", {});
      if (info && info.termux_api) await helperCall("phone", { op: "notify", title: "⏰ " + name, text: short || "Task finished", id: "km-task-" + taskSlug(t.id) });
    } catch (e) { /* the phone is not reachable from here */ }
  }
}
/** Checks every 30 s (and right after the app opens) for tasks that are due. */
async function taskTick() {
  const now = Date.now();
  let changed = false;
  for (const t of tasks()) {
    if (!t.enabled || t.running) continue;
    if (!t.next || t.next < (t.created || 0) - 60000) { t.next = cronNext(t.cron, now); changed = true; }
    if (!t.next || t.next > now) continue;
    t.next = cronNext(t.cron, now); changed = true;
    runScheduled(t);
  }
  if (changed) saveStoreSoon();
}
function startTaskWatch() {
  clearInterval(taskTimer);
  taskTimer = setInterval(taskTick, 30000);
  setTimeout(taskTick, 5000);
}

// ------------------------------------------------------------------ settings
const NUM_FIELDS = ["compactAt", "dailyBudget", "monthlyBudget", "taskWarn", "ngnRate"];
const FIELDS = ["comparePrices", "notify", "theme", "homeUrl", "wakeWord", "whisperModel", "imageModel", "fallbackModel", "compactAt", "dailyBudget", "monthlyBudget", "taskWarn", "ngnRate", "searchProvider", "searchKey", "readerVoice", "updateRepo", "apiKey", "model", "strongModel", "reasoning", "helperUrl", "helperToken", "confirmMode", "maxSteps", "customInstructions", "freeModel", "quickModels", "providerSort", "providerOrder"];
function openSettings() {
  FIELDS.forEach((f) => { $("s-" + f).value = settings[f] ?? ""; });
  renderConnections();
  renderChatSync();
  renderMemories();
  renderUsage();
  renderProjectSettings();
  wireTasks(); renderTasks();
  $("pj-form").classList.add("hidden");
  $("s-memoryOn").value = settings.memoryOn === false ? "off" : "on";
  if ($("s-wakeOn")) { $("s-wakeOn").value = settings.wakeOn ? "on" : "off"; renderWakeState(); }
  $("conn-form").classList.add("hidden");
  $("view-settings").classList.remove("hidden");
}
async function saveStore() { saveAll(); }
async function saveSettings() {
  FIELDS.forEach((f) => { settings[f] = $("s-" + f).value.trim(); });
  settings.maxSteps = Math.max(5, Math.min(200, parseInt(settings.maxSteps, 10) || 40));
  if (!settings.model) settings.model = DEFAULTS.model;
  settings.memoryOn = $("s-memoryOn").value !== "off";
  if ($("s-wakeOn")) settings.wakeOn = $("s-wakeOn").value === "on";
  applyTheme();
  for (const f of NUM_FIELDS) settings[f] = Math.max(0, Number(String(settings[f]).replace(/[^0-9.]/g, "")) || 0);
  if (!settings.compactAt) settings.compactAt = 30000;
  // One-time move off the old 60k default: 60k-token prompts were the whole bill.
  if (!settings.compactV2) { if (Number(settings.compactAt) === 60000) settings.compactAt = 30000; settings.compactV2 = true; }
  if (!settings.provSortV2) { if (settings.providerSort === "price") settings.providerSort = "default"; settings.provSortV2 = 1; }
  await saveStore();
  await checkHelper();
  applyWake();
  updateChips();
}
async function loadModels() {
  const out = $("s-key-result");
  out.className = "hint"; out.textContent = "Loading models…";
  try {
    const j = await (await netFetch("https://openrouter.ai/api/v1/models")).json();
    const models = (j.data || []).filter((m) => (m.supported_parameters || []).includes("tools"));
    $("model-list").innerHTML = models.map((m) => {
      const p = m.pricing || {};
      const price = `$${(p.prompt * 1e6).toFixed(2)} in / $${(p.completion * 1e6).toFixed(2)} out per 1M`;
      return `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} — ${price}</option>`;
    }).join("");
    out.className = "hint ok"; out.textContent = `Loaded ${models.length} models that support tools. Click a model field to pick one.`;
  } catch (e) { out.className = "hint bad"; out.textContent = "Could not load models: " + e.message; }
}
async function testKey() {
  const out = $("s-key-result");
  const key = $("s-apiKey").value.trim();
  out.className = "hint"; out.textContent = "Checking…";
  try {
    const r = await netFetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: "Bearer " + key } });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || r.status);
    const d = j.data || {};
    const left = d.limit_remaining != null ? `, key limit left: $${Number(d.limit_remaining).toFixed(2)}` : "";
    let credits = "";
    try {
      const c = await (await netFetch("https://openrouter.ai/api/v1/credits", { headers: { Authorization: "Bearer " + key } })).json();
      if (c.data) credits = `\nBalance: $${(c.data.total_credits - c.data.total_usage).toFixed(2)}`;
    } catch { /* optional */ }
    out.className = "hint ok"; out.textContent = `Key works. Used so far: $${Number(d.usage || 0).toFixed(4)}${left}${credits}`;
  } catch (e) { out.className = "hint bad"; out.textContent = "Key check failed: " + e.message; }
}
async function testHelper() {
  const out = $("s-helper-result");
  out.className = "hint"; out.textContent = "Checking…";
  const url = $("s-helperUrl").value.trim().replace(/\/$/, ""), tok = $("s-helperToken").value.trim();
  try {
    const r = await netFetch(url + "/info", { method: "POST", headers: { "X-KashMoni-Token": tok, "Content-Type": "application/json" }, body: "{}", timeout: 5 });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || "error");
    const tools = Object.entries(j.tools).map(([k, v]) => `${v ? "✓" : "✗"} ${k}`).join("  ");
    out.className = "hint ok"; out.textContent = `Connected. Workspace: ${j.workspace}\n${tools}`;
  } catch (e) {
    out.className = "hint bad";
    out.textContent = /fetch/i.test(e.message) ? PLATFORM.text.helperUnreachable : "Helper error: " + e.message;
  }
}


// ------------------------------------------------------------------ attachments
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|ya?ml|toml|ini|cfg|conf|env|log|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rb|php|java|kt|kts|go|rs|c|h|cpp|hpp|cs|swift|dart|lua|sh|bash|zsh|sql|r|pl|gradle|properties|gitignore|dockerfile)$/i;
const MAX_TEXT = 150000;

// Attach diagnostics: on the phone these lines land in the helper's crash log
// (~/KashMoniProjects/_logs/crash/app-log.txt) so a crash while reading images can be traced.
function kmtrace(...a) { try { console.info("KMTRACE " + a.join(" ")); } catch (e) { } }
function fileKind(f) {
  if (/^image\/(png|jpe?g|webp|gif|bmp)$/i.test(f.type)) return "image";
  if (/^video\//i.test(f.type) || /\.(mp4|m4v|mov|webm|mkv|3gp|avi)$/i.test(f.name || "")) return "video";
  if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) return "pdf";
  if (/^text\//.test(f.type) || /json|xml|javascript|x-sh|yaml|sql/.test(f.type) || TEXT_EXT.test(f.name) || /^(dockerfile|makefile|readme)$/i.test(f.name)) return "text";
  return "binary";
}
function readAs(f, how) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error || new Error("read failed"));
    how === "text" ? r.readAsText(f) : r.readAsDataURL(f);
  });
}
// Returns { dataUrl, thumb, w, h }. Never keeps a full-size decoded bitmap and never puts a
// multi-MB data-URL string in memory for a big photo: phone photos are 12-50 MP (~48-200 MB
// decoded in the WebView renderer), and three of them at once killed the phone app.
async function shrinkImage(f) {
  kmtrace("shrink start", f.name, f.size, f.type);
  const MAX = 1600, THUMB = 220;
  if (/gif/i.test(f.type)) {
    const url = await readAs(f, "data");
    kmtrace("shrink gif", f.name, url.length);
    return { dataUrl: url, thumb: url, w: 0, h: 0 };
  }
  let bmp = null, img = null, objUrl = null;
  try {
    const fit = (src, srcW, srcH, maxSide, quality) => {
      const s = Math.min(1, maxSide / Math.max(srcW, srcH));
      const w = Math.max(1, Math.round(srcW * s)), h = Math.max(1, Math.round(srcH * s));
      const cv = document.createElement("canvas");
      cv.width = w; cv.height = h;
      const g = cv.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
      g.drawImage(src, 0, 0, w, h);
      const u = cv.toDataURL("image/jpeg", quality);
      cv.width = cv.height = 0;   // release the canvas backing store
      return { url: u, w, h };
    };
    const small = f.size < 1.5e6;   // screenshots and small pictures: send the exact original bytes
    if (typeof createImageBitmap === "function") {
      // ask Chromium to decode at the reduced size, so a big photo never exists as a full bitmap
      bmp = await createImageBitmap(f, small ? { resizeWidth: THUMB, resizeQuality: "medium" } : { resizeWidth: MAX, resizeQuality: "high" });
    } else {
      objUrl = URL.createObjectURL(f);
      img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("Could not read image")); i.src = objUrl; });
    }
    const src = bmp || img;
    const srcW = bmp ? bmp.width : (img.naturalWidth || img.width);
    const srcH = bmp ? bmp.height : (img.naturalHeight || img.height);
    if (!srcW || !srcH) throw new Error("Empty image");
    kmtrace("shrink decoded", f.name, srcW + "x" + srcH, small ? "small" : "big");
    const thumb = fit(src, srcW, srcH, THUMB, 0.7);
    let dataUrl, w = srcW, h = srcH;
    if (small) {
      dataUrl = await readAs(f, "data");
    } else {
      const big = fit(src, srcW, srcH, MAX, 0.85);
      dataUrl = big.url; w = big.w; h = big.h;
    }
    kmtrace("shrink done", f.name, w + "x" + h, dataUrl.length, thumb.url.length);
    return { dataUrl, thumb: thumb.url, w, h };
  } finally {
    try { if (bmp && bmp.close) bmp.close(); } catch (e) { /* already gone */ }
    try { if (img) img.src = ""; } catch (e) { /* already gone */ }
    try { if (objUrl) URL.revokeObjectURL(objUrl); } catch (e) { /* already gone */ }
  }
}
function sizeText(n) { return n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1e3)) + " KB"; }

const VIDEO_MAX = 300e6;   // videos up to 300 MB can be attached: only sampled frames are kept
// A model cannot play a video, so sample it into ONE contact sheet: N frames spread evenly over
// the whole clip, tiled in reading order and each stamped with its timestamp. The <video> element
// streams the file (nothing is read into a JS string) and only the tiles touch a canvas, so a
// 100 MB phone clip costs the WebView almost nothing.
async function videoSheet(f) {
  kmtrace("video start", f.name, f.size, f.type);
  const url = URL.createObjectURL(f);
  const v = document.createElement("video");
  v.muted = true; v.playsInline = true; v.preload = "auto";
  // The element must be IN the page: a detached (or display:none) <video> suspends its loader, and
  // then seeking stalls for 10 s+ per frame while the tab is hidden. 4px, invisible, in the corner.
  v.style.cssText = "position:fixed;left:0;top:0;width:4px;height:4px;opacity:.01;pointer-events:none;z-index:-1";
  let cv = null;
  // Wait for the decoder to paint the frame we just seeked to. rAF is paused while the tab /
  // WebView is hidden (phone backgrounded, browser tab open), so never depend on it alone.
  const frame = () => new Promise((r) => {
    let done = false;
    const fin = () => { if (!done) { done = true; r(); } };
    requestAnimationFrame(() => requestAnimationFrame(fin));
    setTimeout(fin, 150);
  });
  try {
    document.body.appendChild(v);
    v.src = url;
    await new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error("the video took too long to open")), 30000);
      v.onloadedmetadata = () => { clearTimeout(to); res(); };
      v.onerror = () => { clearTimeout(to); rej(new Error("this video format cannot be decoded here")); };
    });
    const dur = v.duration, vw = v.videoWidth, vh = v.videoHeight;
    if (!isFinite(dur) || dur <= 0) throw new Error("the video has no duration");
    if (!vw || !vh) throw new Error("the video has no picture");
    kmtrace("video meta", f.name, dur.toFixed(1) + "s", vw + "x" + vh);
    const N = dur <= 10 ? 4 : dur <= 25 ? 6 : dur <= 70 ? 9 : 12;
    const cols = N <= 4 ? 2 : 3, rows = Math.ceil(N / cols);
    const area = 1.2e6 / (cols * rows);            // keep the whole sheet about 1.2 megapixels
    let tw = Math.round(Math.min(720, Math.sqrt(area * (vw / vh))));
    let th = Math.round(tw * (vh / vw));
    tw = Math.max(160, tw); th = Math.max(160, th);
    cv = document.createElement("canvas");
    cv.width = cols * tw; cv.height = rows * th;
    const g = cv.getContext("2d");
    g.fillStyle = "#111"; g.fillRect(0, 0, cv.width, cv.height);
    const fs = Math.max(12, Math.round(tw / 12));
    g.font = "bold " + fs + "px sans-serif";
    g.textBaseline = "top";
    for (let i = 0; i < N; i++) {
      const t = Math.max(0, Math.min(dur - 0.05, (dur * (i + 0.5)) / N));
      await new Promise((res, rej) => {
        const to = setTimeout(() => rej(new Error("seeking the video timed out")), 20000);
        const done = () => { clearTimeout(to); v.removeEventListener("seeked", done); res(); };
        v.addEventListener("seeked", done);
        try { v.currentTime = t; } catch (e) { clearTimeout(to); v.removeEventListener("seeked", done); rej(e); }
      });
      await frame();                                // let the decoder paint that frame
      const x = (i % cols) * tw, y = Math.floor(i / cols) * th;
      g.drawImage(v, x, y, tw, th);
      const label = t.toFixed(t < 10 ? 1 : 0) + "s";
      const lw = Math.ceil(g.measureText(label).width) + 10;
      g.fillStyle = "rgba(0,0,0,.62)"; g.fillRect(x, y, lw, fs + 8);
      g.fillStyle = "#fff"; g.fillText(label, x + 5, y + 4);
      kmtrace("video frame", i, t.toFixed(1));
    }
    const sheet = cv.toDataURL("image/jpeg", 0.78);
    const tc = document.createElement("canvas");
    const ts = Math.min(1, 220 / Math.max(cv.width, cv.height));
    tc.width = Math.round(cv.width * ts); tc.height = Math.round(cv.height * ts);
    tc.getContext("2d").drawImage(cv, 0, 0, tc.width, tc.height);
    const thumb = tc.toDataURL("image/jpeg", 0.6);
    tc.width = tc.height = 0;
    kmtrace("video done", f.name, N + " frames", cv.width + "x" + cv.height, sheet.length);
    return { sheet, thumb, duration: dur, w: vw, h: vh, n: N };
  } finally {
    try { v.pause(); v.removeAttribute("src"); v.load(); v.remove(); } catch (e) { /* already gone */ }
    try { if (cv) cv.width = cv.height = 0; } catch (e) { /* already gone */ }
    try { URL.revokeObjectURL(url); } catch (e) { /* already gone */ }
  }
}

async function addFiles(list) {
  kmtrace("addFiles", list.length, [...list].map((f) => `${f.name}|${f.size}|${f.type}`).join(" ; "));
  for (const f of [...list]) {
    const kind = fileKind(f);
    const limit = kind === "video" ? VIDEO_MAX : 50e6;
    if (f.size > limit) {
      // keep it as a visible red chip: a status line the user never sees is why "it didn't attach"
      const msg = `too big to attach (${sizeText(f.size)}; the limit is ${sizeText(limit)})`;
      setStatus(`${f.name} is ${msg}`);
      pendingFiles.push({ name: f.name || "file", size: f.size, kind, error: msg, loading: false });
      renderAttachments();
      continue;
    }
    const item = { name: f.name || "pasted-image.png", size: Math.round(f.size), kind, loading: true };
    pendingFiles.push(item);
    renderAttachments();
    try {
      if (item.kind === "image") { const r = await shrinkImage(f); item.dataUrl = r.dataUrl; item.thumb = r.thumb; item.w = r.w; item.h = r.h; }
      else if (item.kind === "video") { const r = await videoSheet(f); item.frames = r.sheet; item.thumb = r.thumb; item.duration = r.duration; item.w = r.w; item.h = r.h; item.n = r.n; }
      else if (item.kind === "text") { item.text = await readAs(f, "text"); if (item.text.length > MAX_TEXT) item.text = item.text.slice(0, MAX_TEXT) + "\n...[file cut at 150,000 characters]"; }
      else item.dataUrl = await readAs(f, "data");
    } catch (e) { item.error = e.message; }
    item.loading = false;
    kmtrace("addFiles item", item.name, item.kind, item.error || "ok", (item.frames || item.dataUrl || item.text || "").length);
    renderAttachments();
  }
}
function renderAttachments() {
  const row = $("attach-row");
  row.classList.toggle("hidden", !pendingFiles.length);
  row.innerHTML = pendingFiles.map((f, i) => {
    const img = (f.kind === "image" || f.kind === "video") && (f.thumb || f.frames || f.dataUrl);
    const tip = f.error ? `${f.name} - ${f.error}` : f.name;
    return `<div class="att ${f.loading ? "loading" : ""}${f.error ? " err" : ""}" title="${escapeHtml(tip)}">${img ? `<img src="${f.thumb || f.frames || f.dataUrl}" alt="">` : `<span class="att-ico">${ICON.file}</span>`}<span title="${escapeHtml(f.name)}">${escapeHtml(f.name)}${f.error ? " ⚠" : ""}</span><button data-unattach="${i}" title="Remove">✕</button></div>`;
  }).join("");
}
async function buildUserMessage(text, files) {
  const parts = [{ type: "text", text: text || "(Please look at the attached file" + (files.length > 1 ? "s" : "") + ".)" }];
  const previews = [];
  for (const f of files) {
    if (f.error) { parts.push({ type: "text", text: `[Attachment "${f.name}" could not be read: ${f.error}]` }); continue; }
    if (f.kind === "image") { parts.push({ type: "image_url", image_url: { url: f.dataUrl } }); continue; }
    if (f.kind === "video") {
      const phone = PLATFORM.name === "android" ? ` The original file is still in the phone's storage under this name - the workspace helper can find it with find /sdcard -name '${f.name}' and read it with ffprobe/ffmpeg if a closer look at one moment is really needed.` : "";
      parts.push({ type: "image_url", image_url: { url: f.frames } });
      parts.push({ type: "text", text: `[Attached video "${f.name}": ${Math.round(f.duration)} s, ${f.w}x${f.h}, ${sizeText(f.size)}. The picture just above is ONE contact sheet of ${f.n} frames sampled evenly from the start to the end of the video - read the tiles left to right, top to bottom, in order; each tile is stamped with its timestamp in seconds. You cannot play the video itself, so work from these frames.${phone}]` });
      continue;
    }
    if (f.kind === "text") { parts.push({ type: "text", text: `Attached file: ${f.name}\n\`\`\`\n${f.text}\n\`\`\`` }); continue; }
    if (f.kind === "pdf") parts.push({ type: "file", file: { filename: f.name, file_data: f.dataUrl } });
    if (!helperOk) {
      parts.push({ type: "text", text: `[The user attached "${f.name}" (${sizeText(f.size)}). It can only be opened through the workspace helper, which is off - tell the user to start it.]` });
      continue;
    }
    try {
      const up = await uploadToWorkspace(settings, PLATFORM.http, f.name, f.dataUrl.split(",")[1] || "");
      parts.push({ type: "text", text: `[The user attached "${f.name}" (${sizeText(f.size)}). It is saved in the workspace at ${up.path} - call preview_document with that path to read the contents and produce the preview card for the reader.]` });
      if (up.preview) previews.push({ ...up.preview, path: up.path });
    } catch (e) { parts.push({ type: "text", text: `[Attachment "${f.name}" could not be saved to the workspace: ${e.message}]` }); }
  }
  return { role: "user", content: parts, display: text, attachments: files.map((f) => ({ name: f.name, kind: f.kind })), previews };
}


// ------------------------------------------------------------------ 3D viewer + downloads
function findArtifact(id) {
  for (const c of Object.values(chats)) for (const m of c.messages) if (m.role === "artifact" && m.id === id) return m;
  return null;
}
async function saveBlob(blob, name) {
  const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(blob); });
  try { const where = await native.saveFile("KashMoni/" + name, b64); setStatus("Saved to " + where); } catch (e) { setStatus("Save failed: " + e.message); }
}
function dataUrlToBlob(u) {
  const [head, b64] = u.split(",");
  const mime = (head.match(/data:([^;]+)/) || [])[1] || "application/octet-stream";
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}
async function copyToClipboard(t) { try { await PLATFORM.copy(t); setStatus("Copied to clipboard"); } catch { setStatus("Could not copy"); } }
const slug = (t) => String(t || "model").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "model";

// One hidden viewer (for the AI's renders and exports) + the overlay viewer for the user.
const viewers = {};
function getViewer(kind) {
  if (viewers[kind]) return viewers[kind];
  viewers[kind] = new Promise((resolve) => {
    const f = document.createElement("iframe");
    f.src = "viewer.html";
    if (kind === "hidden") f.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;";
    else { f.className = "viewer-frame"; }
    const onMsg = (e) => { if (e.source === f.contentWindow && e.data && e.data.type === "km3d-ready") { window.removeEventListener("message", onMsg); resolve(f); } };
    window.addEventListener("message", onMsg);
    (kind === "hidden" ? document.body : $("viewer-box")).appendChild(f);
  });
  return viewers[kind];
}
function askViewer(f, msg, replyType, timeout = 20000) {
  return new Promise((resolve) => {
    const id = msg.id || ("v" + Date.now() + Math.random().toString(36).slice(2, 6));
    const t = setTimeout(() => { window.removeEventListener("message", on); resolve({ ok: false, error: "The 3D viewer did not answer in time (the code may be too heavy or stuck in a loop)." }); }, timeout);
    const on = (e) => { if (e.source === f.contentWindow && e.data && e.data.type === replyType && e.data.id === id) { clearTimeout(t); window.removeEventListener("message", on); resolve(e.data); } };
    window.addEventListener("message", on);
    f.contentWindow.postMessage({ ...msg, id }, "*");
  });
}
let hiddenLoaded = null; // artifact id currently loaded in the hidden viewer
async function run3d(kind, code, opts = {}) {
  const f = await getViewer(kind);
  return askViewer(f, { type: "km3d-run", code, snapshot: !!opts.snapshot, id: opts.id }, "km3d-result");
}
async function open3d(a) {
  $("view-3d").classList.remove("hidden");
  $("v3d-title").textContent = a.title;
  $("view-3d").dataset.id = a.id;
  const r = await run3d("overlay", a.code, {});
  if (!r.ok) setStatus("3D error: " + r.error);
}
async function exportGlb(a) {
  setStatus("Exporting GLB…");
  const f = await getViewer("hidden");
  if (hiddenLoaded !== a.id) { const r = await run3d("hidden", a.code, {}); if (!r.ok) { setStatus("3D error: " + r.error); return; } hiddenLoaded = a.id; }
  const r = await askViewer(f, { type: "km3d-export" }, "km3d-glb");
  if (r.error || !r.buffer) { setStatus("Export failed: " + (r.error || "no data")); return; }
  await saveBlob(new Blob([r.buffer], { type: "model/gltf-binary" }), slug(a.title) + ".glb");
}
function standaloneHtml(title, code) {
  const safe = code.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title.replace(/</g, "&lt;")}</title>
<style>html,body{margin:0;height:100%;background:#1b2420;overflow:hidden}canvas{display:block}</style>
<script type="importmap">{"imports":{"three":"https://unpkg.com/three@0.170.0/build/three.module.js","three/addons/":"https://unpkg.com/three@0.170.0/examples/jsm/"}}</script>
</head><body>
<script type="module">
import * as CORE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { ConvexGeometry } from "three/addons/geometries/ConvexGeometry.js";
import * as BufferGeometryUtils from "three/addons/utils/BufferGeometryUtils.js";
const THREE = { ...CORE, RoundedBoxGeometry, ConvexGeometry, BufferGeometryUtils };
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color("#1b2420");
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 5000); camera.position.set(3, 2.5, 4);
const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true;
const fns = []; const animate = (f) => fns.push(f);
await (async (THREE, scene, camera, renderer, controls, animate) => {
${safe}
})(THREE, scene, camera, renderer, controls, animate);
let lit = false; scene.traverse((o) => { if (o.isLight) lit = true; });
if (!lit) { const s = new THREE.DirectionalLight(0xffffff, 1.6); s.position.set(5, 8, 6); s.castShadow = true; scene.add(new THREE.HemisphereLight(0xffffff, 0x334433, 0.6), s); }
if (!scene.userData.keepCamera) {
  const box = new THREE.Box3().setFromObject(scene); const size = box.getSize(new THREE.Vector3()); const c = box.getCenter(new THREE.Vector3());
  const d = Math.max(size.length() / 2, 0.001) / Math.sin(camera.fov * Math.PI / 360) * 1.15;
  camera.position.copy(c).add(new THREE.Vector3(1, 0.75, 1.25).normalize().multiplyScalar(d)); camera.near = d / 100; camera.far = d * 100; camera.updateProjectionMatrix(); controls.target.copy(c);
}
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => { const dt = clock.getDelta(); fns.forEach((f) => f(dt, clock.elapsedTime)); controls.update(); renderer.render(scene, camera); });
addEventListener("resize", () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });
</script></body></html>`;
}
async function create3dTool(args) {
  const code = String(args.code || "");
  const title = String(args.title || "3D model");
  hiddenLoaded = null;
  const r = await run3d("hidden", code, { snapshot: true });
  if (!r.ok) return `Error: the three.js code failed:\n${r.error}\nFix the code and call create_3d_model again.`;
  const st = r.stats || {};
  let saved = "";
  if (args.save_path && helperOk) {
    try {
      const w = await uploadPathWrite(String(args.save_path).replace(/\/$/, "") + "/index.html", standaloneHtml(title, code));
      saved = ` Saved a standalone viewer to the workspace: ${w}.`;
    } catch (e) { saved = ` (Could not save to workspace: ${e.message})`; }
  }
  return {
    text: `3D model "${title}" rendered: ${st.meshes || 0} meshes, ${st.triangles || 0} triangles, size ${JSON.stringify(st.size || [])}. It is shown to the user. Snapshot attached below - check proportions, colours and that nothing is missing or floating.${saved}`,
    image: r.snapshot,
    artifact: { kind: "3d", title, code, snapshot: r.snapshot },
  };
}
async function uploadPathWrite(path, content) {
  // a file on the user's disk: same approval as any other write (asked once, right here)
  const ok = await confirmAction(`Save a generated file to the workspace: \`${path}\` (${content.length} characters)`, current);
  if (!ok) throw new Error("the user did not approve saving the file");
  const r = await PLATFORM.runTool("write_file", { path, content }, { settings, http: PLATFORM.http, confirm: async () => true });
  const j = typeof r === "string" ? JSON.parse(r) : r;
  if (!j.ok) throw new Error(j.error || "write failed");
  return j.path;
}

// ------------------------------------------------------------------ memory
async function localTool(name, args) {
  if (name === "create_3d_model") return create3dTool(args);
  settings.memories = settings.memories || [];
  if (name === "remember") {
    const t = String(args.text || "").trim().slice(0, 500);
    if (!t) throw new Error("Nothing to remember.");
    if (settings.memories.some((m) => m.text.toLowerCase() === t.toLowerCase())) return "Already in memory.";
    const id = "m" + (Math.max(0, ...settings.memories.map((m) => parseInt(String(m.id).slice(1), 10) || 0)) + 1);
    settings.memories.push({ id, text: t, created: Date.now() });
    await saveStore();
    return `Saved to memory as ${id}.`;
  }
  if (name === "forget") {
    const n = settings.memories.length;
    settings.memories = settings.memories.filter((m) => m.id !== String(args.id));
    await saveStore();
    return n === settings.memories.length ? `No memory with id ${args.id}.` : `Forgot ${args.id}.`;
  }
  if (name === "search_chats") {
    const terms = String(args.query || "").toLowerCase().split(/\W+/).filter((w) => w.length > 2);
    if (!terms.length) return "Give a more specific search.";
    const hits = [];
    for (const c of Object.values(chats)) {
      if (c.id === current) continue;
      const texts = c.messages.filter((m) => (m.role === "user" && !m.auto) || (m.role === "assistant" && m.content))
        .map((m) => (m.role === "user" ? "User: " : "AI: ") + (typeof m.content === "string" ? m.content : (m.display || "")));
      const all = (c.title + "\n" + texts.join("\n"));
      const low = all.toLowerCase();
      const score = terms.reduce((n, t) => n + (low.split(t).length - 1), 0);
      if (!score) continue;
      const at = Math.max(0, low.indexOf(terms.find((t) => low.includes(t))) - 120);
      hits.push({ score, text: `"${c.title}" (${new Date(c.updated).toLocaleDateString()}): …${all.slice(at, at + 400).replace(/\s+/g, " ")}…` });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.length ? hits.slice(0, 6).map((h) => "- " + h.text).join("\n") : "No past chats matched.";
  }
  if (name === "recall_memories") {
    const q = String(args.query || "all").trim().toLowerCase();
    const mems = settings.memories || [];
    if (!mems.length) return "Nothing saved in memory yet.";
    const terms = q === "all" ? [] : q.split(/[^a-z0-9.+#_]+/).filter((w) => w.length > 2);
    const hits = terms.length ? mems.filter((m) => terms.some((t) => String(m.text).toLowerCase().includes(t))) : mems;
    const list = (hits.length ? hits : mems).slice(-25)
      .map((m) => `- [${m.id}${m.created ? ", " + new Date(m.created).toISOString().slice(0, 10) : ""}] ${m.text}`).join("\n");
    return (hits.length ? "" : `No memory matched "${q}", so here are the newest ones.\n`) + list;
  }
  throw new Error("unknown memory tool");
}
// Phone only: start/stop the background wake-word listener (Android foreground service).
function wakeWordNow() {
  return String(settings.wakeWord || "kash").trim().toLowerCase().replace(/\s+/g, " ") || "kash";
}
function renderWakeState() {
  const el = $("s-wake-state");
  // hands-free listening only exists in the Android app, so the whole block is hidden elsewhere
  const block = $("wakeBlock");
  if (block && !PLATFORM.wake) block.style.display = "none";
  if (!el || !PLATFORM.wake) return;
  if (!settings.wakeOn) { el.textContent = "Off."; return; }
  const w = wakeWordNow();
  el.textContent = PLATFORM.wakeRunning()
    ? `Listening in the background for "${w}". Say "${w}, what's the weather?" - the reply is read aloud. The microphone is handed back while sound is playing, on a call, or while this app is open.`
    : `Not listening. Save again to restart it (or switch hands-free off and on) - allow the microphone if Android asks.`;
}
function applyWake() {
  if (!PLATFORM.wake) return;
  try { PLATFORM.wake(!!settings.wakeOn, wakeWordNow()); } catch { /* ignore */ }
  renderWakeState();
  setTimeout(renderWakeState, 1500);
}
function updateSpeakChip() {
  const chip = $("chip-speak");
  chip.classList.toggle("on", !!settings.speakReplies);
  chip.innerHTML = settings.speakReplies ? ICON.speaker : ICON.mute;
  chip.title = "Read replies aloud — reader: " + readerName();
  if ($("pm-speak")) $("pm-speak").checked = !!settings.speakReplies;
}

function renderMemories() {
  const list = settings.memories || [];
  $("mem-list").innerHTML = list.length ? list.map((m) => `<div class="mem"><span>${escapeHtml(m.text)} <small>${m.id}</small></span><button data-mdel="${m.id}" title="Forget">${ICON.trash}</button></div>`).join("")
    : '<div class="hint">Nothing remembered yet. Tell it "remember that…" or add one here.</div>';
}
function wireMemory() {
  $("mem-add").onclick = async () => {
    const t = $("mem-new").value.trim();
    if (!t) return;
    await localTool("remember", { text: t });
    $("mem-new").value = "";
    renderMemories();
  };
  $("mem-list").onclick = async (e) => {
    const b = e.target.closest("[data-mdel]");
    if (b) { await localTool("forget", { id: b.dataset.mdel }); renderMemories(); }
  };
}

// ------------------------------------------------------------------ connections
const PRESETS = {
  github: { name: "GitHub", baseUrl: "https://api.github.com", headerName: "Authorization", headerPrefix: "Bearer ", envVar: "GITHUB_TOKEN, GH_TOKEN", test: "/user",
    notes: "GitHub REST API. Use for repos, issues, releases, Actions.", help: "Create a token at github.com/settings/tokens → Generate new token (classic) → tick 'repo' and 'workflow'." },
  vercel: { name: "Vercel", baseUrl: "https://api.vercel.com", headerName: "Authorization", headerPrefix: "Bearer ", envVar: "VERCEL_TOKEN", test: "/v2/user",
    notes: "Vercel API and CLI (vercel --token $VERCEL_TOKEN).", help: "Create a token at vercel.com/account/tokens." },
  netlify: { name: "Netlify", baseUrl: "https://api.netlify.com/api/v1", headerName: "Authorization", headerPrefix: "Bearer ", envVar: "NETLIFY_AUTH_TOKEN", test: "/user",
    notes: "Netlify API and CLI.", help: "Create a personal access token at app.netlify.com/user/applications." },
  supabase: { name: "Supabase", baseUrl: "https://api.supabase.com/v1", headerName: "Authorization", headerPrefix: "Bearer ", envVar: "SUPABASE_ACCESS_TOKEN", test: "/projects",
    notes: "Supabase management API and CLI.", help: "Create an access token at supabase.com/dashboard/account/tokens." },
  cloudflare: { name: "Cloudflare", baseUrl: "https://api.cloudflare.com/client/v4", headerName: "Authorization", headerPrefix: "Bearer ", envVar: "CLOUDFLARE_API_TOKEN", test: "/user/tokens/verify",
    notes: "Cloudflare API and wrangler CLI.", help: "Create an API token at dash.cloudflare.com/profile/api-tokens." },
  telegram: { name: "Telegram bot", baseUrl: "https://api.telegram.org/bot{token}", headerName: "URL", headerPrefix: "", envVar: "TELEGRAM_BOT_TOKEN", test: "/getMe",
    notes: "Telegram Bot API (sendMessage needs a chat_id).", help: "Talk to @BotFather on Telegram → /newbot → copy the token." },
  custom: { name: "", baseUrl: "", headerName: "Authorization", headerPrefix: "Bearer ", envVar: "", test: "", notes: "", help: "Any REST API that uses a token. Check its docs for the header name." },
};
const CFIELDS = ["name", "baseUrl", "token", "headerName", "headerPrefix", "envVar", "notes"];
let editing = -1; // index being edited, -2 = new

function renderConnections() {
  const list = settings.connections || [];
  $("conn-list").innerHTML = list.length ? list.map((c, i) => `
    <div class="conn"><div class="t"><div>${escapeHtml(c.name)}</div><div>${escapeHtml(c.baseUrl || "")}</div></div>
      <button data-cedit="${i}" title="Edit">${ICON.edit}</button><button data-cdel="${i}" title="Remove">${ICON.trash}</button></div>`).join("")
    : '<div class="hint">No connections yet.</div>';
}
function openConnForm(c, idx) {
  editing = idx;
  CFIELDS.forEach((f) => { $("c-" + f).value = c[f] ?? ""; });
  $("c-help").textContent = c.help || "";
  $("c-result").textContent = "";
  $("conn-form").dataset.test = c.test || "";
  $("conn-form").classList.remove("hidden");
}
function readConnForm() {
  const c = {};
  CFIELDS.forEach((f) => { c[f] = $("c-" + f).value.trim(); });
  c.headerPrefix = $("c-headerPrefix").value; // keep trailing space
  c.test = $("conn-form").dataset.test || "";
  return c;
}
async function persistSettings() { await saveStore(); }
function wireConnections() {
  $("conn-add").onclick = () => { const p = PRESETS[$("conn-preset").value]; openConnForm({ ...p }, -2); };
  $("conn-cancel").onclick = () => { $("conn-form").classList.add("hidden"); editing = -1; };
  $("conn-save").onclick = async () => {
    const c = readConnForm();
    if (!c.name || !c.token) { $("c-result").className = "hint bad"; $("c-result").textContent = "Name and token are required."; return; }
    settings.connections = settings.connections || [];
    if (editing >= 0) settings.connections[editing] = c; else settings.connections.push(c);
    await persistSettings();
    $("conn-form").classList.add("hidden"); editing = -1;
    renderConnections();
  };
  $("conn-test").onclick = async () => {
    const c = readConnForm();
    const out = $("c-result");
    out.className = "hint"; out.textContent = "Testing…";
    try {
      const r = await PLATFORM.runTool("call_api", { connection: c.name || "x", method: "GET", path: c.test || "/" },
        // the user just clicked "Test" for this connection: that click is the approval
        { settings: { connections: [{ ...c, name: c.name || "x" }], confirmMode: "safe" }, http: PLATFORM.http, confirm: async () => true });
      const ok = /^HTTP 2\d\d/.test(r);
      out.className = "hint " + (ok ? "ok" : "bad");
      out.textContent = (ok ? "Works! " : "Problem: ") + r.slice(0, 300);
    } catch (e) { out.className = "hint bad"; out.textContent = "Failed: " + e.message; }
  };
  $("conn-list").onclick = async (e) => {
    const ed = e.target.closest("[data-cedit]"), del = e.target.closest("[data-cdel]");
    if (ed) { const c = settings.connections[+ed.dataset.cedit]; const p = Object.values(PRESETS).find((x) => x.name === c.name) || {}; openConnForm({ help: p.help, ...c }, +ed.dataset.cedit); }
    if (del) { settings.connections.splice(+del.dataset.cdel, 1); await persistSettings(); renderConnections(); }
  };
}

// ------------------------------------------------------------------ input
// What you typed but did not send survives closing the app.
const DRAFT_KEY = "km_unsent";
function keepDraft() { try { localStorage.setItem(DRAFT_KEY, $("input").value); } catch { /* no storage */ } }
function restoreDraft() {
  try { const t = localStorage.getItem(DRAFT_KEY); if (t && !$("input").value) { $("input").value = t; autosize(); } } catch { /* no storage */ }
}
function autosize() {
  const t = $("input");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 180) + "px";
}

// ---------- full screen: the same chat in a normal browser tab instead of the side panel ----------
const FULL_TAB = /[?&]full=1/.test(location.search);
const EXT_TABS = typeof chrome !== "undefined" && !!chrome.tabs && PLATFORM.name === "extension";
let myWindowId = null;   // fetched at startup so sidePanel.open() still runs inside the click's user gesture
async function closeMe() {
  try { window.close(); } catch { /* not script-closable */ }
  setTimeout(async () => { try { const t = await chrome.tabs.getCurrent(); if (t && t.id != null) chrome.tabs.remove(t.id); } catch { /* already gone */ } }, 300);
}
function initFullScreen() {
  const b = $("btn-full");
  if (!b) return;
  if (!EXT_TABS) { b.classList.add("hidden"); return; }   // phone app / plain web page: there is no side panel to switch to
  b.onclick = toggleFullScreen;
  if (FULL_TAB) {
    b.innerHTML = ICON.panel; b.title = "Back to the side panel";
    document.body.classList.add("full-tab");
    chrome.windows.getCurrent().then((w) => { myWindowId = w.id; }).catch(() => {});
  }
}
async function toggleFullScreen() {
  flushChats();   // the other copy reads the chats from storage, so save first
  if (!FULL_TAB) {
    try {
      const props = { url: chrome.runtime.getURL("sidepanel.html?full=1") };
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (t) { props.windowId = t.windowId; props.index = t.index + 1; }
      await chrome.tabs.create(props);
      // close the panel so two copies don't both write the saved chats (too-old browsers just keep it open;
      // the storage sync above then keeps the two copies in step)
      try { if (chrome.sidePanel && chrome.sidePanel.close && props.windowId) await chrome.sidePanel.close({ windowId: props.windowId }); else window.close(); }
      catch { try { window.close(); } catch { /* stays open */ } }
    } catch (e) { setStatus("Could not open a full screen tab: " + e.message); }
    return;
  }
  try {
    const w = myWindowId ? { id: myWindowId } : await chrome.windows.getCurrent();
    await chrome.sidePanel.open({ windowId: w.id });
    closeMe();
  } catch (e) { setStatus("Click the Kash Moni icon in the toolbar to open the side panel."); }
}
function copyText(t) {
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
    $("input").value = `Look at this page I shared (it's open in the browser): ${text}\n`;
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
  $("btn-browser").onclick = () => native.showBrowser();
  wireScroll();
  wirePlusMenu();
  wireConnections();
  wireProjects();
  wireBackup();
  $("btn-mic").onclick = startVoice;
  $("pill-credit").onclick = () => refreshCredit(true);
  $("chip-speak").onclick = async () => { settings.speakReplies = !settings.speakReplies; if (!settings.speakReplies) stopSpeaking(); updateSpeakChip(); await saveStore(); };
  if ($("s-test-voice")) $("s-test-voice").onclick = async () => {
    const voice = $("s-readerVoice").value || DEFAULTS.readerVoice;
    const before = settings.readerVoice;
    settings.readerVoice = voice;
    $("s-test-voice").disabled = true;
    try { await speak("Hello, I am your reader. This is how I will sound when I read replies out loud."); }
    catch (e) { console.warn("Voice preview failed:", e && e.message); }
    finally { settings.readerVoice = before; $("s-test-voice").disabled = false; }
  };
  $("upd-check").onclick = () => checkUpdates(true);
  $("upd-install").onclick = installUpdate;
  $("upd-rollback").onclick = rollbackUpdate;
  $("update-banner").onclick = (e) => { if (e.target.closest("[data-upd-go]")) installUpdate(); else if (e.target.closest("[data-upd-x]")) $("update-banner").classList.add("hidden"); };
  if ($("history-all")) $("history-all").onchange = renderHistory;
  $("v3d-reset").onclick = async () => { const f = await getViewer("overlay"); f.contentWindow.postMessage({ type: "km3d-reset" }, "*"); };
  $("v3d-glb").onclick = () => { const a = findArtifact($("view-3d").dataset.id); if (a) exportGlb(a); };
  $("v3d-png").onclick = async () => {
    const a = findArtifact($("view-3d").dataset.id);
    const f = await getViewer("overlay");
    const r = await askViewer(f, { type: "km3d-png" }, "km3d-pngdata");
    if (r.dataUrl) saveBlob(dataUrlToBlob(r.dataUrl), slug(a && a.title) + ".png");
  };
  $("img-full").onclick = () => $("view-img").classList.add("hidden");
  wireMemory();
  $("btn-attach").onclick = () => $("file-input").click();
  $("file-input").onchange = (e) => { addFiles(e.target.files); e.target.value = ""; };
  const camBtn = $("btn-camera"), camInput = $("camera-input");
  if (camBtn && camInput) {
    camBtn.onclick = () => camInput.click();
    camInput.onchange = (e) => { addFiles(e.target.files); e.target.value = ""; };
  }
  $("attach-row").onclick = (e) => {
    const b = e.target.closest("[data-unattach]");
    if (b) { pendingFiles.splice(+b.dataset.unattach, 1); renderAttachments(); }
  };
  $("input").addEventListener("paste", (e) => {
    const files = [...(e.clipboardData ? e.clipboardData.files : [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  document.addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragging"); });
  document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
  document.addEventListener("drop", (e) => {
    e.preventDefault(); document.body.classList.remove("dragging");
    if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });
  $("input").addEventListener("input", autosize);
  $("input").addEventListener("input", keepDraft);
  restoreDraft();
  // PC: Enter sends, Shift+Enter makes a new line. Phone: Enter makes a new line (the keyboard's
  // own send key / the send button sends) - so the same code behaves right in both apps.
  const enterSends = PLATFORM.name !== "android";
  $("input").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    if (isRunning(current)) return;                       // mid-task: Enter just makes a new line
    if (enterSends ? !e.shiftKey : (e.ctrlKey || e.metaKey)) { e.preventDefault(); send($("input").value); }
  });
  $("btn-send").onclick = () => (isRunning(current) ? stopRun() : send($("input").value));
  const newChat = () => { current = null; render(); saveChats(); renderHistory(); showStatusOfCurrent(); if (!isDocked()) closeHistory(); $("input").focus(); };
  $("btn-new").onclick = newChat;
  $("drawer-new").onclick = newChat;
  $("btn-history").onclick = openHistory;
  $("drawer-backdrop").onclick = closeHistory;
  wireVoiceMenu();
  $("btn-settings").onclick = openSettings;
  $("chip-model").onclick = (e) => { e.stopPropagation(); toggleModelMenu(true); };
  wireModelMenu();
  $("strong").onchange = () => {
    if ($("strong").checked && !settings.strongModel) { $("strong").checked = false; openSettings(); $("s-key-result").textContent = "Set a strong model first."; }
    if ($("strong").checked) applySavedEffort(settings.strongModel);
    updateChips();
  };
  if ($("pill-effort")) $("pill-effort").onclick = (e) => { e.stopPropagation(); cycleEffort(); };
  if ($("btn-compact")) $("btn-compact").onclick = compactCurrentChat;
  document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => b.closest(".overlay").classList.add("hidden")));
  $("s-save").onclick = async () => { await saveSettings(); $("view-settings").classList.add("hidden"); render(); };
  $("s-load-models").onclick = loadModels;
  $("s-test-key").onclick = testKey;
  $("s-test-helper").onclick = testHelper;
  $("s-clear").onclick = () => {
    if (anyRunning()) return;
    if (!$("s-clear").dataset.sure) { $("s-clear").dataset.sure = "1"; $("s-clear").textContent = "Tap again to delete ALL chats"; return; }
    for (const id of Object.keys(chats)) csTomb(id);
    chats = {}; current = null; saveChats(); render();
    delete $("s-clear").dataset.sure; $("s-clear").textContent = "Delete all chats";
  };
  $("history-search").oninput = renderHistory;
  $("history-list").onclick = (e) => {
    if (e.target.closest("[data-show-all]")) { const cb = $("history-all"); if (cb) cb.checked = true; renderHistory(); return; }
    const del = e.target.closest("[data-del]");
    if (del) {
      if (isRunning(del.dataset.del)) { setStatus("That chat is still working. Stop it first."); return; }
      csTomb(del.dataset.del);
      delete chats[del.dataset.del];
      if (current === del.dataset.del) current = null;
      saveChats(); renderHistory(); render(); return;
    }
    const item = e.target.closest(".h-item");
    if (item) { current = item.dataset.id; saveChats(); render(); renderHistory(); showStatusOfCurrent(); if (!isDocked()) closeHistory(); $("messages").scrollTop = 1e9; }
  };
  $("messages").addEventListener("click", (e) => {
    const more = e.target.closest("[data-more]");
    if (more) {   // unfold or fold in place, without jumping to the bottom of the chat
      const box = more.previousElementSibling, open = box.classList.contains("folded");
      box.classList.toggle("folded", !open);
      more.textContent = open ? "Show less" : "Show more";
      more.setAttribute("aria-expanded", String(open));
      if (open) { openLong.add(more.dataset.more); follow = false; }
      else { openLong.delete(more.dataset.more); more.parentElement.scrollIntoView({ block: "nearest" }); }
      return;
    }
    const o3 = e.target.closest("[data-open3d]"), gl = e.target.closest("[data-glb]"), cd = e.target.closest("[data-code3d]");
    const di = e.target.closest("[data-dlimg]"), fu = e.target.closest("[data-full]");
    if (o3) { const a = findArtifact(o3.dataset.open3d); if (a) open3d(a); return; }
    if (gl) { const a = findArtifact(gl.dataset.glb); if (a) exportGlb(a); return; }
    if (cd) { const a = findArtifact(cd.dataset.code3d); if (a) copyToClipboard(a.code); return; }
    if (di) { const a = findArtifact(di.dataset.dlimg); if (a) saveBlob(dataUrlToBlob(a.url), slug(a.prompt) + (a.url.startsWith("data:image/jpeg") ? ".jpg" : ".png")); return; }
    if (fu) { const a = findArtifact(fu.dataset.full); if (a) { $("view-img").classList.remove("hidden"); $("img-full").src = a.url; } return; }
    const pv = e.target.closest("[data-preview]");
    if (pv) { const a = findArtifact(pv.dataset.preview); if (a) openDocument(a); return; }
    const pvu = e.target.closest("[data-preview-url]");
    if (pvu) { openDocument({ kind: "doc", url: pvu.dataset.previewUrl, title: pvu.dataset.previewTitle }); return; }
    const go = e.target.closest("[data-goto-running]");
    if (go) {
      const id = go.dataset.gotoRunning;
      if (chats[id]) { current = id; saveChats(); render(); renderHistory(); showStatusOfCurrent(); $("messages").scrollTop = 1e9; }
      return;
    }
    if (e.target.closest("[data-retry]")) {
      const c = chats[current];
      if (c && !isRunning(c.id)) {
        // drop the "Stopped." / error note and carry on from your last request (work already done is kept, so it's cheap)
        while (c.messages.length && c.messages[c.messages.length - 1].role === "error") c.messages.pop();
        fixDangling(c);
        runChat(c);
      }
      return;
    }
    if (e.target.closest("[data-resume]")) { resumeInterrupted(false); return; }
    const ed = e.target.closest("[data-edit]");
    if (ed) {
      if (isRunning(current)) { setStatus("Wait for this chat's task to finish (or stop it) before editing."); return; }
      editingIdx = Number(ed.dataset.edit); editingChat = current; render();
      const b = $("edit-box"); if (b) { b.focus(); b.setSelectionRange(b.value.length, b.value.length); b.style.height = Math.min(b.scrollHeight + 4, 300) + "px"; }
      return;
    }
    if (e.target.closest("[data-edit-cancel]")) { editingIdx = null; render(); return; }
    const es = e.target.closest("[data-edit-send]");
    if (es) { sendEdit(Number(es.dataset.editSend)); return; }
    const ag = e.target.closest("[data-again]");
    if (ag) {
      if (isRunning(current)) { setStatus("Wait for this chat's task to finish (or stop it) first."); return; }
      tryAgain(Number(ag.dataset.again)); return;
    }
    const vs = e.target.closest("[data-ver]");
    if (vs) {
      if (isRunning(current)) return;
      const c = chats[current];
      switchVersion(c, Number(vs.dataset.ver), Number(vs.dataset.dir)); render(); saveChats(); return;
    }
    const rd = e.target.closest("[data-read]"), cp = e.target.closest("[data-copy]");
    if (rd || cp) { msgAction(rd || cp); return; }
    const ht = e.target.closest("[data-home-tab]");
    if (ht) { settings.homeTab = ht.dataset.homeTab; saveStore(); render(); return; }
    const s = e.target.closest("[data-s]");
    if (s) { send(s.dataset.s); return; }
    const copy = e.target.closest(".copy");
    if (copy) {
      const code = copy.closest(".code").querySelector("code").innerText;
      PLATFORM.copy(code).then(() => { copy.textContent = "Copied"; setTimeout(() => (copy.textContent = "Copy"), 1200); });
    }
  });
  $("messages").addEventListener("keydown", (e) => {
    if (e.target.id !== "edit-box") return;
    if (e.key === "Escape") { editingIdx = null; render(); }
    else if (e.key === "Enter" && !e.isComposing && (PLATFORM.name !== "android" ? !e.shiftKey : (e.ctrlKey || e.metaKey))) { e.preventDefault(); sendEdit(editingIdx); }
  });
  $("messages").addEventListener("toggle", (e) => {
    const d = e.target;
    if (d.dataset && d.dataset.id) d.open ? openSteps.add(d.dataset.id) : openSteps.delete(d.dataset.id);
  }, true);
}

(async function init() {
  if (/[?&]mic=1/.test(location.search)) {
    document.body.innerHTML = `<div class="welcome" style="margin:auto;padding:30px"><img src="icons/icon128.png" alt=""><h1>Allow the microphone</h1>
      <p>Kash Moni needs microphone access for voice input. Click the button and choose <b>Allow</b>.</p>
      <button id="mic-ok" class="btn primary">Allow microphone</button><p id="mic-res" class="hint"></p></div>`;
    document.getElementById("mic-ok").onclick = async () => {
      try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); document.getElementById("mic-res").textContent = "Done! Close this tab and use 🎤 in the side panel."; }
      catch (e) { document.getElementById("mic-res").textContent = "Blocked: " + e.message + ". Check the site settings for this extension."; }
    };
    return;
  }
  await load();
  applyTheme();
  try { if (PLATFORM.reset) PLATFORM.reset(); } catch { /* older build */ }
  for (const c of Object.values(chats)) {
    if (!c.running) continue;
    c.running = false;
    if (c.stopRequested) { c.stopRequested = false; c.interrupted = false; } // user pressed Stop
    else c.interrupted = true;
  }
  // On the phone the system sometimes stops the app while it is working (battery limits).
  // If that happened recently, carry the task on by itself instead of waiting for a tap.
  const ic = chats[current];
  if (PLATFORM.name === "android" && ic && ic.interrupted && Date.now() - (ic.updated || 0) < 12 * 60 * 60 * 1000)
    setTimeout(() => resumeInterrupted(true), 1500);
  wire();
  // tapping a "task finished" notice on the desktop: jump to that chat (see background.js)
  try {
    if (PLATFORM.name === "extension" && chrome.runtime.onMessage) chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.kmOpenChat) { if (chats[msg.kmOpenChat]) openChatById(msg.kmOpenChat); }
    });
  } catch { /* older build */ }
  initFullScreen();
  render();
  renderProjectChip();
  updateSpeakChip();
  renderHistory();
  window.addEventListener("resize", () => { if (isDocked()) renderHistory(); });
  checkHelper().then(() => checkUpdates(false)).catch(() => {});
  if (settings.homeUrl) native.browser("open", { url: settings.homeUrl }).catch(() => {});
  applyWake();
  setInterval(() => { if (!anyRunning()) checkHelper(); }, 20000);
  startCreditWatch();
  startTaskWatch();
  startChatSync();
  if (PLATFORM.name === "extension") startOfficeBridge();   // PC only: LibreOffice bridge (the voice browser relay lives in background.js)
})();

// ------------------------------------------------------------------ LibreOffice menu: "Kash Moni AI"
// The LibreOffice extension (Writer / Calc / Impress menu) cannot use the browser and has no key
// of its own: its bridge on 127.0.0.1:8766 queues each request, and this panel - with the same
// key, model and settings as your chats - picks it up here and posts the answer back. Nothing
// extra is billed and no second account is needed; keep the side panel open while using the menu.
const LO_BRIDGE = "http://127.0.0.1:8766";
const LO_SYSTEM = "You are Kash Moni AI working inside LibreOffice (Writer, Calc, Impress, Draw). " +
  "The user's message holds an INSTRUCTION and the TEXT to work on between <<< and >>>. " +
  "Do what the instruction says and reply with the replacement text ONLY: no preamble, no " +
  "explanation, no surrounding quotes or code fence. Keep the language and the line breaks, " +
  "list markers and paragraph structure of the original.";
const LO_MINUTES = 4;             // the macro's curl waits 240 s, so stay a little under

function loEndpoint(path, body) {
  return fetch(LO_BRIDGE + path, body === undefined
    ? { cache: "no-store" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
}

async function loAnswer(job) {
  try {
    if (!settings.apiKey) return { ok: false, error: "Add your OpenRouter API key in Kash Moni Settings." };
    let model = currentModel();
    if (!model || model === "auto") model = settings.model || settings.freeModel || "";   // "auto" is a chat-only pick
    if (!model) return { ok: false, error: "Pick a model in Kash Moni Settings." };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), LO_MINUTES * 60000);
    try {
      // max_tokens as set for chats can be far too small for rewriting a whole page.
      const s = { ...settings, maxTokens: Math.max(Number(settings.maxTokens) || 0, 8000) };
      const res = await callModel(s, model,
        [{ role: "system", content: LO_SYSTEM }, { role: "user", content: String(job.prompt || "") }],
        [], ctrl.signal, PLATFORM, null, 2);
      let text = String(res.content || "").trim();
      const fenced = text.match(/^```[a-zA-Z]*\n([\s\S]*?)\n?```$/);
      if (fenced) text = fenced[1].trim();
      const u = res.usage || {};
      recordCost(Number(u.cost) || 0, model, u);
      if (!text) return { ok: false, error: "The model sent an empty answer." };
      return { ok: true, text, model };
    } catch (e) {
      return { ok: false, error: e.name === "AbortError"
        ? "Kash Moni took longer than " + LO_MINUTES + " minutes. Select a shorter text."
        : String(e.message || e) };
    } finally {
      clearTimeout(timer);      // one timer per request, cleared either way
    }
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

async function startOfficeBridge() {
  let down = false;
  for (;;) {
    try {
      const r = await loEndpoint("/next?wait=20");
      if (!r.ok) throw new Error("HTTP " + r.status);
      if (down) { down = false; kmtrace("office bridge is back"); }
      const job = (await r.json()).job;
      if (job && job.id) {
        kmtrace("office job", job.id, String(job.prompt || "").length + " chars");
        const ans = await loAnswer(job);
        try { await loEndpoint("/answer", { id: job.id, ...ans }); } catch (e) { /* the bridge may be gone */ }
      }
    } catch (e) {
      if (!down) { down = true; kmtrace("office bridge not running:", String(e.message || e)); }
      await new Promise((r) => setTimeout(r, 5000));   // LibreOffice is closed: look again soon
    }
  }
}

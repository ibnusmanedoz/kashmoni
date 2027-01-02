// Kash Moni AI - local agent daemon (voice / hands-free host around the shared agent brain).
// Runs on 127.0.0.1:8791. Its only client is the voice sidecar (pc/voice/km_voice.py).
//
//   POST /turn    {text}  -> NDJSON stream of events:
//                            {"t":"status","text":...}   what the agent is doing
//                            {"t":"say","text":...}      a speakable sentence of the reply
//                            {"t":"done","text":...,"ms":...}
//                            {"t":"error","error":...}
//   GET  /health          -> {ok, busy, pid}
//   POST /reset           -> forget the voice conversation
//   POST /cancel          -> abort the running turn (barge-in: Kash cut the answer off)
//
// Shared brain: ../extension/js/agent.js + tools.js (the same files the extension and phone app use).
// Config: ~/.kashmoni/agent/config.json (0600) written by km_agent_import.mjs from the extension's
// settings (OpenRouter key, helper token, memories), token: ~/.kashmoni/agent/token.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { runAgent, fixDangling } from "../extension/js/agent.js";
import { runTool, BROWSER_TOOLS, WEB_TOOLS, WORKSPACE_TOOLS } from "../extension/js/tools.js";

const VERSION = "0.1.0";
const DIR = process.env.KM_AGENT_DIR || path.join(os.homedir(), ".kashmoni", "agent");
const CFG_PATH = path.join(DIR, "config.json");
const CFG = JSON.parse(fs.readFileSync(CFG_PATH, "utf8"));
const settings = (CFG.settings = CFG.settings || {});
settings.taskWarn = 0;                                  // no "this task is getting expensive" prompts by voice
// Approval is built in and cannot be switched off: every tool call that changes anything
// is put to Kash by voice (held push-to-talk key + "approve <code>"), every time.  "safe"
// = read-only tools run, everything else asks; "always" = even read-only tools ask.
// A "never" or "risky" value in config.json is ignored on purpose.
settings.confirmMode = CFG.confirmMode === "always" ? "always" : "safe";
const PORT = Number(CFG.port) || 8791;
const VOICE = String(CFG.voiceUrl || "http://127.0.0.1:8790").replace(/\/$/, "");
const MODEL = CFG.model || "auto";
const TOKEN = fs.readFileSync(path.join(DIR, "token"), "utf8").trim();
const chatPath = path.join(DIR, "chats", "voice.json");

function saveConfig() {
  try { fs.writeFileSync(CFG_PATH, JSON.stringify(CFG, null, 1), { mode: 0o600 }); } catch (e) { log("config save failed: " + e.message); }
}
function log(...a) { console.log(new Date().toISOString(), ...a); }

// ------------------------------------------------------------------ chat (one persistent voice conversation)
function loadChat() {
  try {
    const c = JSON.parse(fs.readFileSync(chatPath, "utf8"));
    if (c && Array.isArray(c.messages)) return c;
  } catch { /* first run */ }
  return { id: "voice", title: "Voice", created: Date.now(), updated: Date.now(), messages: [] };
}
let chat = loadChat();
function saveChat() {
  chat.updated = Date.now();
  try { fs.mkdirSync(path.dirname(chatPath), { recursive: true }); fs.writeFileSync(chatPath, JSON.stringify(chat)); }
  catch (e) { log("chat save failed: " + e.message); }
}

// ------------------------------------------------------------------ workspace helper status
let helperAt = 0, helperOk = false, helperBrowser = false;   // helperBrowser: the Kash Moni side panel is open and can run browser tools
async function checkHelper() {
  if (Date.now() - helperAt < 60000) return helperOk;
  helperAt = Date.now(); helperOk = false; helperBrowser = false;
  try {
    const r = await fetch(String(settings.helperUrl || "").replace(/\/$/, "") + "/info", {
      method: "POST", headers: { "X-KashMoni-Token": settings.helperToken || "", "Content-Type": "application/json" },
      body: "{}", signal: AbortSignal.timeout(2500),
    });
    const j = await r.json();
    helperOk = !!j.ok;
    helperBrowser = !!j.browser_relay;
  } catch { helperOk = false; helperBrowser = false; }
  return helperOk;
}

// ------------------------------------------------------------------ speech text
// Markdown -> something a TTS voice can read naturally.
function toSpeech(md) {
  let t = String(md || "");
  t = t.replace(/```[\s\S]*?```/g, " (code, shown on screen) ");
  t = t.replace(/`([^`]*)`/g, "$1");
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  t = t.replace(/(\*\*|__)(.+?)\1/g, "$2");
  t = t.replace(/(^|\W)[*_]([^*_\n]+)[*_](?=\W|$)/g, "$1$2");
  t = t.replace(/^#{1,6}\s*/gm, "");
  t = t.replace(/^\s*[-*+]\s+/gm, "");
  t = t.replace(/^\s*\d+[.)]\s+/gm, "");
  t = t.replace(/\|/g, ", ").replace(/^\s*[-: ,]+\s*$/gm, "");
  t = t.replace(/https?:\/\/\S+/g, "link");
  t = t.replace(/\s+/g, " ").trim();
  return t;
}

// ------------------------------------------------------------------ user confirmation (voice, then a desktop dialog)
function voiceToken() {
  for (const p of [path.join(os.homedir(), ".kashmoni", "voice", "token"), process.env.KM_VOICE_TOKEN_FILE]) {
    try { if (p) { const t = fs.readFileSync(p, "utf8").trim(); if (t) return t; } } catch { /* next */ }
  }
  return "";
}
// Easy, different-every-time words: they go on screen and Kash says them back.  Whisper
// hears these reliably, and two of them cannot be guessed from the prompt.
const CODE_WORDS = ["apple", "river", "house", "table", "chair", "bread", "water", "stone", "garden", "market",
  "lemon", "mango", "pepper", "falcon", "bridge", "window", "candle", "morning", "paper", "silver"];
function approveCode() {
  const pick = () => CODE_WORDS[Math.floor(Math.random() * CODE_WORDS.length)];
  const a = pick();
  let b = pick();
  while (b === a) b = pick();
  return a + " " + b;
}
function showCode(code, question) {
  // the spoken prompt only says "the code shown on your screen" - this is where it is shown
  try {
    execFile("notify-send", ["-u", "critical", "-a", "Kash Moni AI", "-t", "0", "-i", "dialog-password",
      "Approve: " + code, question.slice(0, 400)], (err) => { if (err) log("notify-send failed: " + err.message); });
  } catch (e) { log("notify-send failed: " + e.message); }
}
async function askUser(question) {
  const plain = toSpeech(question);
  const code = approveCode();
  showCode(code, plain);
  // The voice sidecar speaks the question and accepts ONE answer: the push-to-talk key held
  // right down while the enrolled voice says "approve <code>".  A bare "yes", the wrong
  // voice or an unenrolled voiceprint is refused.  Any error below = not approved.
  try {
    const r = await fetch(VOICE + "/approve", {
      method: "POST", headers: { "Content-Type": "application/json", "X-KM-Token": voiceToken() },
      body: JSON.stringify({ question: plain, code }), signal: AbortSignal.timeout(120000),
    });
    const j = await r.json().catch(() => ({}));
    if (j && j.answer === true) return true;
    log("approval refused:", j.reason || j.error || ("http " + r.status), "code:", code);
    return false;
  } catch (e) {
    log("approval failed (voice sidecar unreachable): " + e.message, "code:", code);
    return false;                                     // nobody to ask -> refuse (fail closed)
  }
}

// ------------------------------------------------------------------ local tools (memories etc.)
let extChats = null;
function loadExtChats() {
  if (extChats) return extChats;
  try { extChats = JSON.parse(fs.readFileSync(path.join(DIR, "extension-chats.json"), "utf8")) || {}; } catch { extChats = {}; }
  return extChats;
}
async function localTool(name, args) {
  args = args || {};
  settings.memories = settings.memories || [];
  if (name === "remember") {
    const t = String(args.text || "").trim().slice(0, 500);
    if (!t) throw new Error("Nothing to remember.");
    if (settings.memories.some((m) => m.text.toLowerCase() === t.toLowerCase())) return "Already in memory.";
    const id = "m" + (Math.max(0, ...settings.memories.map((m) => parseInt(String(m.id).slice(1), 10) || 0)) + 1);
    settings.memories.push({ id, text: t, created: Date.now() });
    saveConfig();
    return `Saved to memory as ${id}.`;
  }
  if (name === "forget") {
    const n = settings.memories.length;
    settings.memories = settings.memories.filter((m) => m.id !== String(args.id));
    saveConfig();
    return n === settings.memories.length ? `No memory with id ${args.id}.` : `Forgot ${args.id}.`;
  }
  if (name === "search_chats") {
    const terms = String(args.query || "").toLowerCase().split(/\W+/).filter((w) => w.length > 2);
    if (!terms.length) return "Give a more specific search.";
    const hits = [];
    for (const c of Object.values(loadExtChats())) {
      if (!c || c.id === chat.id || !Array.isArray(c.messages)) continue;
      const texts = c.messages.filter((m) => (m.role === "user" && !m.auto) || (m.role === "assistant" && typeof m.content === "string"))
        .map((m) => (m.role === "user" ? "User: " : "AI: ") + (typeof m.content === "string" ? m.content : ""));
      const all = (c.title || "") + "\n" + texts.join("\n");
      const low = all.toLowerCase();
      const score = terms.reduce((n, t) => n + (low.split(t).length - 1), 0);
      if (!score) continue;
      const at = Math.max(0, low.indexOf(terms.find((t) => low.includes(t))) - 120);
      hits.push({ score, text: `"${c.title}" (${new Date(c.updated || 0).toLocaleDateString()}): …${all.slice(at, at + 400).replace(/\s+/g, " ")}…` });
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

// ------------------------------------------------------------------ platform
const BROWSER_NAMES = new Set(BROWSER_TOOLS.map((t) => t.function.name));
const relayReady = () => helperBrowser && !!(settings.helperUrl && settings.helperToken);
// Browser tools run where the browser is: the open Kash Moni side panel picks the call up through the helper
// (POST /browser/call) and answers with the result.
async function browserRelay(name, args) {
  const base = String(settings.helperUrl || "").replace(/\/$/, "");
  const r = await fetch(base + "/browser/call", {
    method: "POST", headers: { "X-KashMoni-Token": settings.helperToken || "", "Content-Type": "application/json" },
    body: JSON.stringify({ name, args: args || {}, timeout: 75, approved: "voice" }), signal: AbortSignal.timeout(90000),
  });
  const j = await r.json();
  if (!j.ok) return "Error: " + (j.error || "the browser call failed");
  return String(j.result || "");
}
async function daemonRunTool(name, args, ctx) {
  if (BROWSER_NAMES.has(name)) {
    if (relayReady()) return browserRelay(name, args);
    return "Error: The browser tools need the Kash Moni side panel open in Brave (its icon in the toolbar). Tell the user to open it and ask again, or use web_search / fetch_url instead.";
  }
  if (name === "create_3d_model") return "Error: a 3D model viewer needs a screen, so it can't be shown in a voice session. Tell the user to ask for it in the Kash Moni side panel.";
  if (name === "generate_image") {
    // same image model as the side panel, but a voice session has no screen: always keep the picture in the
    // workspace and hand back only the spoken result (no base64 in the voice chat, no image sent to the model)
    const a = { ...(args || {}) };
    if (!a.save_path) {
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      const slug = String(a.prompt || "image").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "image";
      a.save_path = `images/${slug}-${stamp}.png`;
    }
    const out = await runTool(name, a, ctx);
    const text = out && typeof out === "object" ? out.text : String(out);
    return `${text} Tell the user where it was saved (a voice session has no screen, so say they can open that file in the workspace or ask for it in the Kash Moni side panel).`;
  }
  // the helper ports / http stub: tools.js calls ctx.http || fetch
  return runTool(name, args, ctx);
}
const PLATFORM_INTRO = "You run as Kash Moni's local voice daemon on the user's Linux computer: the user talks to you through a microphone and your reply is read aloud. Keep replies short, plain and speakable - no markdown, no lists, no tables, no code unless asked. Say numbers and dates the way a person would. This is one long, persistent voice conversation (same as a chat in the side panel): you keep the whole history, and it stays open until the user says \"I am done\". So behave like the assistant there: after answering, if a next step would help, offer one short suggestion in a single sentence (\"Shall I also...\" / \"Next I could...\") and wait for the reply.";
const PLATFORM = {
  name: "daemon",
  get intro() { return PLATFORM_INTRO + (relayReady() ? " You also have the browser tools: they run inside the user's open Kash Moni side panel, on the real Brave tabs, so you can read the page the user is looking at, click, type and run scripts there. Say briefly what you are doing in the browser before a slow call." : ""); },
  get noBrowser() { return !relayReady(); },
  workspaceWhere: "on the user's computer (served by kashmoni_helper.py)",
  toolList: (ok) => [...(relayReady() ? BROWSER_TOOLS : []), ...WEB_TOOLS, ...(ok ? WORKSPACE_TOOLS : [])],
  runTool: daemonRunTool,
  http: (url, opts) => fetch(url, opts),
};

// ------------------------------------------------------------------ one turn
let busy = false;
let turnAC = null;          // AbortController of the running turn (POST /cancel = barge-in)
let cancelled = false;
// sent as a normal user line when the voice session has gone quiet, so the reply is spoken and saved
const NUDGE_TEXT = "[The voice session is quiet - the user has not said anything. Offer one short, concrete next step or question in a single speakable sentence, no preamble.]";

async function turn(text, emit) {
  chat.messages.push({ role: "user", content: text });
  const ac = new AbortController();
  turnAC = ac;
  cancelled = false;
  const st = { draft: null, raw: "", spokenAt: 0 };
  const sayMore = (raw, end) => {
    if (raw.length < st.spokenAt) st.spokenAt = 0;
    const rest = raw.slice(st.spokenAt);
    let cut = 0;
    if (end) cut = rest.length;
    else {
      for (const m of rest.matchAll(/[.!?…](?=\s)|\n+/g)) cut = m.index + m[0].length;
      if (rest.length - cut < 40) cut = 0;             // too little left to be worth a separate utterance
    }
    if (!cut) return;
    st.spokenAt += cut;
    const part = toSpeech(rest.slice(0, cut));
    if (part) emit({ t: "say", text: part });
  };
  const hooks = {
    onStatus: (s) => emit({ t: "status", text: String(s) }),
    onUpdate: () => {},
    onStream: (acc) => {
      if (!acc || acc.error || !acc.content) return;
      if (acc !== st.draft) { st.draft = acc; st.spokenAt = 0; }
      st.raw = acc.content;
      sayMore(acc.content, false);
    },
    onStreamEnd: () => {},
    confirm: (q) => askUser(q),
    localTool: (name, args) => localTool(name, args),
    onCost: (c, m, u) => { if (c) log("cost", Number(c).toFixed(5), m || "", u ? `${u.prompt_tokens || 0}+${u.completion_tokens || 0}tok` : ""); },
  };
  const ok = await checkHelper();
  let error = "";
  try {
    await runAgent(chat, settings, MODEL, ok, ac.signal, hooks, PLATFORM);
  } catch (e) {
    error = e && e.message ? e.message : String(e);
  }
  if (cancelled || ac.signal.aborted) {
    // Kash cut in mid-answer: keep the half reply (and the question) as context so the
    // correction that follows ("no, I meant Tuesday") still makes sense.
    fixDangling(chat);
    saveChat();
    log("turn cancelled (barge-in)");
    turnAC = null;
    return { error: "", finalText: st.raw, cancelled: true };
  }
  fixDangling(chat);
  const last = [...chat.messages].reverse().find((m) => m.role === "assistant");
  const finalText = last && typeof last.content === "string" ? last.content : "";
  if (error) {
    chat.messages.pop();                                // drop the user message of a failed turn
    if (/401|invalid.*key|No auth/i.test(error)) error = "The OpenRouter key was refused. Check the key in the Kash Moni settings and run the import again.";
    log("turn failed:", error);
  } else {
    if (finalText !== st.raw) st.spokenAt = 0;         // reply came without streaming: speak it now
    sayMore(finalText, true);
  }
  saveChat();
  turnAC = null;
  return { error, finalText };
}

// ------------------------------------------------------------------ http server
function json(res, code, obj) { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); }
function readBody(req, max = 1 << 20) {
  return new Promise((resolve) => {
    let n = 0; const parts = [];
    req.on("data", (c) => { n += c.length; if (n <= max) parts.push(c); });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", () => resolve(""));
  });
}
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  if (req.headers["x-km-agent-token"] !== TOKEN) return json(res, 401, { error: "unauthorized" });
  if (req.method === "GET" && u.pathname === "/health") return json(res, 200, { ok: true, busy, pid: process.pid, version: VERSION });
  if (req.method === "POST" && u.pathname === "/cancel") {
    // barge-in: the voice sidecar heard the wake word while the answer was playing
    if (!busy || !turnAC) return json(res, 200, { ok: true, busy: false });
    cancelled = true;
    try { turnAC.abort(); } catch { /* ignore */ }
    log("cancel requested (barge-in)");
    return json(res, 200, { ok: true, busy: true });
  }
  if (req.method === "POST" && u.pathname === "/reset") {
    if (busy) return json(res, 409, { error: "busy" });
    chat = { id: "voice", title: "Voice", created: Date.now(), updated: Date.now(), messages: [] };
    saveChat();
    return json(res, 200, { ok: true });
  }
  if (req.method === "POST" && u.pathname === "/turn") {
    let body = {};
    try { body = JSON.parse((await readBody(req)) || "{}"); } catch { return json(res, 400, { error: "bad json" }); }
    const nudge = body.nudge === true;      // voice mode: the user went quiet, offer a next step
    const text = nudge ? NUDGE_TEXT : String(body.text || "").trim();
    if (!text) return json(res, 400, { error: "empty text" });
    if (busy) return json(res, 409, { error: "busy" });
    busy = true;
    const t0 = Date.now();
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    const emit = (ev) => { try { res.write(JSON.stringify(ev) + "\n"); } catch { /* client gone */ } };
    try {
      log("turn:", text.slice(0, 160));
      const r = await turn(text, emit);
      emit({ t: "done", text: r.error ? "" : r.finalText, error: r.error || undefined, ms: Date.now() - t0 });
    } catch (e) {
      log("turn crashed:", e && e.stack || e);
      emit({ t: "error", error: "The agent crashed: " + (e && e.message || e) });
    }
    busy = false;
    try { res.end(); } catch { /* ignore */ }
    return;
  }
  json(res, 404, { error: "not found" });
});
server.listen(PORT, "127.0.0.1", () => log(`kashmoni agent daemon ${VERSION} listening on 127.0.0.1:${PORT} (model ${MODEL})`));
server.on("error", (e) => { log("server error:", e.message); process.exit(1); });
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { saveChat(); log("stopping"); process.exit(0); });

#!/usr/bin/env node
// Imports the Kash Moni extension's settings from Brave into ~/.kashmoni/agent/ for the agent daemon.
// Reads chrome.storage.local (LevelDB: "Local Extension Settings/<extension id>") from a COPY of the
// folder, so Brave can keep running. Writes (all 0600):
//   ~/.kashmoni/agent/config.json            settings (OpenRouter key, helper token, memories...) + port/model
//   ~/.kashmoni/agent/extension-chats.json   a copy of the extension's chats (for the search_chats tool)
//   ~/.kashmoni/agent/token                  the daemon's own access token (created once)
// Run again whenever the key, helper token or memories change in the extension.
//   node km_agent_import.mjs [--store <folder>] [--profile <Brave profile dir>]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const DIR = process.env.KM_AGENT_DIR || path.join(os.homedir(), ".kashmoni", "agent");
const EXT_ID = "dngghbchpofhhcdnhnfbglkchphdlkkk";
const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ""; };

function findStore() {
  if (arg("--store")) return arg("--store");
  const base = arg("--profile") || path.join(os.homedir(), ".config", "BraveSoftware", "Brave-Browser");
  for (const prof of ["Default", ...fs.readdirSync(base).filter((d) => /^Profile \d+$/.test(d))]) {
    const p = path.join(base, prof, "Local Extension Settings", EXT_ID);
    if (fs.existsSync(p)) return p;
  }
  throw new Error("Kash Moni extension storage not found under " + base + " (is the extension installed in Brave?)");
}

function loadClassicLevel() {
  const tries = [path.join(DIR, "node_modules", "classic-level"), "classic-level"];
  for (const t of tries) { try { return require(t).ClassicLevel; } catch { /* next */ } }
  throw new Error("classic-level is missing. Run: npm install --prefix " + DIR + " classic-level");
}

const store = findStore();
const copy = fs.mkdtempSync(path.join(os.tmpdir(), "km-store-"));
fs.cpSync(store, copy, { recursive: true });
// a stale LOCK file from the running browser makes the open fail
try { fs.rmSync(path.join(copy, "LOCK"), { force: true }); } catch { /* ignore */ }

const ClassicLevel = loadClassicLevel();
const db = new ClassicLevel(copy, { keyEncoding: "utf8", valueEncoding: "utf8" });
let settings, chats = null;
try {
  settings = JSON.parse(await db.get("km_settings"));
  try { chats = JSON.parse(await db.get("km_chats")); } catch { /* none yet */ }
} finally {
  await db.close();
  fs.rmSync(copy, { recursive: true, force: true });
}

fs.mkdirSync(path.join(DIR, "chats"), { recursive: true });
fs.chmodSync(DIR, 0o700);

const cfgPath = path.join(DIR, "config.json");
let old = {};
try { old = JSON.parse(fs.readFileSync(cfgPath, "utf8")); } catch { /* first import */ }
// memories the voice session saved (in the daemon's own copy) stay: add them to the extension's list
const merged = { ...(old.settings || {}), ...settings };
if (Array.isArray(old.settings && old.settings.memories) && old.settings.memories.length) {
  merged.memories = Array.isArray(settings.memories) ? [...settings.memories] : [];
  const have = new Set(merged.memories.map((m) => String(m.text || "").toLowerCase().trim()));
  let next = Math.max(0, ...merged.memories.map((m) => parseInt(String(m.id || "").slice(1), 10) || 0)) + 1;
  for (const m of old.settings.memories) {
    const t = String((m && m.text) || "").trim();
    if (!t || have.has(t.toLowerCase())) continue;
    have.add(t.toLowerCase());
    merged.memories.push({ id: "m" + next++, text: t, created: (m && m.created) || Date.now(), from: "voice" });
  }
}
const cfg = {
  port: old.port || 8791,
  voiceUrl: old.voiceUrl || "http://127.0.0.1:8792",
  model: old.model || "auto",
  confirmMode: old.confirmMode || undefined,
  settings: merged,
};
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 1), { mode: 0o600 });
fs.chmodSync(cfgPath, 0o600);

const tokenPath = path.join(DIR, "token");
if (!fs.existsSync(tokenPath) || !fs.readFileSync(tokenPath, "utf8").trim()) {
  fs.writeFileSync(tokenPath, crypto.randomBytes(24).toString("hex") + "\n", { mode: 0o600 });
}

if (chats) {
  const chatsPath = path.join(DIR, "extension-chats.json");
  fs.writeFileSync(chatsPath, JSON.stringify(chats), { mode: 0o600 });
  fs.chmodSync(chatsPath, 0o600);
}

const s = cfg.settings;
const say = (k, v) => console.log("  " + k.padEnd(18), v);
console.log("Imported into " + DIR);
say("apiKey", s.apiKey ? "set (" + String(s.apiKey).length + " chars)" : "MISSING");
say("helper", (s.helperUrl || "?") + (s.helperToken ? " token set" : " token MISSING"));
say("model", s.model || "(none)");
say("confirmMode", s.confirmMode === "always" ? "always" : "safe");
say("memories", (s.memories || []).length);
say("chats", chats ? Object.keys(chats).length : 0);
say("connections", Object.keys(s.connections || {}).length);
if (!s.apiKey) { console.error("No OpenRouter key in the extension settings - the daemon cannot answer."); process.exit(1); }

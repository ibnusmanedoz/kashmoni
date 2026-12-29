// Benchmark runner: runs the 10-task suite through the real agent loop and prints pass rate, steps, tokens, cost.
//
//   node bench/run.mjs --label baseline            full suite on the model in settings
//   node bench/run.mjs --label x --only t3,t5      a subset
//   node bench/run.mjs --check                     seed fixtures + verify WITHOUT the model (every task must FAIL)
//   options: --model <id>  --compactAt <n>  --maxSteps <n>  --timeout <sec>
//
// Results land in bench/results/<label>.json. Dev-only; nothing here ships.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAgent } from "../pc/extension/js/agent.js";
import { WORKSPACE_TOOLS, runTool } from "../pc/extension/js/tools.js";
import { TASKS, EXPECT } from "./tasks.mjs";

const arg = (name, dflt) => {
  const i = process.argv.indexOf("--" + name);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : dflt;
};
const flag = (name) => process.argv.includes("--" + name);

const WS = process.env.KM_WORKSPACE || path.join(os.homedir(), "KashMoniProjects");
const WORKBASE = path.join(WS, "bench-work");
const MODEL = arg("model", "deepseek/deepseek-v4.1-flash-1214");
const LABEL = arg("label", "run");
const COMPACT_AT = Number(arg("compactAt", 30000));
const MAX_STEPS = Number(arg("maxSteps", 40));
const TIMEOUT = Number(arg("timeout", 300)) * 1000;
const ONLY = arg("only", "") ? arg("only", "").split(",").map((s) => s.trim()) : null;
const CHECK = flag("check");
const KEY = process.env.OPENROUTER_KEY || "";
if (!KEY) { console.error("OPENROUTER_KEY is not set"); process.exit(1); }
const HELPER_URL = process.env.KM_HELPER_URL || "http://127.0.0.1:8765";
const HELPER_TOKEN = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".kashmoni", "config.json"), "utf8")).token;

// ---------------------------------------------------------------- fetch instrumentation
// Reads the OpenRouter SSE stream in a parallel copy to learn which provider served the call
// and the usage block (cached tokens, cost). The agent itself is untouched.
let RECS = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (!String(url).includes("openrouter.ai")) return realFetch(url, opts);
  let body = null; try { body = JSON.parse(opts.body); } catch { /* none */ }
  const rec = { kind: body && body.tools ? "agent" : "summary", model: body && body.model, provider: null, served: null, usage: null, err: null, ms: 0 };
  const t0 = Date.now();
  const resp = await realFetch(url, opts);
  rec.http = resp.status;
  if (!resp.ok) {
    const txt = await resp.clone().text().catch(() => "");
    rec.err = txt.slice(0, 300); rec.ms = Date.now() - t0; RECS.push(rec);
    return resp;
  }
  const [forAgent, forMe] = resp.body.tee();
  (async () => {
    const rd = forMe.getReader(); const dec = new TextDecoder(); let buf = "";
    try {
      for (;;) {
        const { value, done } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.startsWith("data:")) continue;
          const d = line.slice(5).trim(); if (!d || d === "[DONE]") continue;
          let j; try { j = JSON.parse(d); } catch { continue; }
          if (j.provider) rec.provider = j.provider;
          if (j.usage) rec.usage = j.usage;
          if (j.error) rec.err = JSON.stringify(j.error).slice(0, 300);
        }
      }
    } catch { /* stream cut */ }
  })();
  rec.ms = Date.now() - t0; RECS.push(rec);
  return new Response(forAgent, { status: 200, headers: resp.headers });
};

// ---------------------------------------------------------------- helpers
function seed(task) {
  const dir = path.join(WORKBASE, task.id);
  const guard = path.resolve(dir);
  if (!guard.startsWith(path.resolve(WORKBASE) + path.sep)) throw new Error("refusing to clean " + guard);
  fs.rmSync(guard, { recursive: true, force: true });
  for (const [rel, content] of Object.entries(task.files)) {
    const p = path.join(guard, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return guard;
}
const lastReply = (msgs) => {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === "assistant" && !m.tool_calls && typeof m.content === "string" && m.content.trim()) return m.content;
  }
  return "";
};
const settingsFor = () => ({
  apiKey: KEY, model: MODEL, reasoning: "default", compactAt: COMPACT_AT, maxSteps: MAX_STEPS,
  memoryOn: true, confirmMode: "never", connections: [], projects: [], fallbackModel: undefined,
  providerOrder: arg("providerOrder", "") || undefined, providerSort: arg("providerSort", "") || undefined,
  helperUrl: HELPER_URL, helperToken: HELPER_TOKEN,
});

async function runOne(task) {
  const dir = seed(task);
  if (CHECK) {
    let v; try { v = task.verify(dir, "", {}); } catch (e) { v = { pass: false, detail: "verify error " + e.message }; }
    return { id: task.id, title: task.title, pass: v.pass, detail: "check-only: " + v.detail };
  }
  const settings = settingsFor();
  const seeded = task.seed ? task.seed() : [];
  const chat = { id: "bench-" + task.id, messages: [...seeded, { role: "user", content: task.prompt }], cost: 0, tokens: 0 };
  RECS = [];
  const platform = {
    name: "bench",
    intro: "You are running in a test bench. The workspace tools work as usual on the folder named in the task; the browser, phone and connected services are not part of this run.",
    toolList: () => WORKSPACE_TOOLS,
    runTool: (name, args, ctx) => runTool(name, args, { ...ctx, settings }),
    http: realFetch,
  };
  const statuses = [];
  const hooks = {
    onUpdate() {}, onStatus(s) { statuses.push(s); }, onStream() {}, onStreamEnd() {},
    localTool: async () => "Saved.",
    confirm: async () => true,
  };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT);
  const t0 = Date.now();
  let error = null;
  try {
    await runAgent(chat, settings, MODEL, true, ac.signal, hooks, platform);
  } catch (e) { error = e.name === "AbortError" ? `timeout after ${TIMEOUT / 1000}s` : (e.message || String(e)); }
  clearTimeout(timer);
  await new Promise((r) => setTimeout(r, 400));           // let the SSE readers finish
  const secs = (Date.now() - t0) / 1000;
  const recs = RECS.slice();
  const reply = lastReply(chat.messages);
  let v; try { v = task.verify(dir, reply, { chat }); } catch (e) { v = { pass: false, detail: "verify error " + e.message }; }
  const sum = (f) => recs.reduce((a, r) => a + Number((r.usage || {})[f] || 0), 0);
  const agentCalls = recs.filter((r) => r.kind === "agent");
  return {
    id: task.id, title: task.title, pass: v.pass, detail: v.detail, error,
    steps: agentCalls.length, summaryCalls: recs.filter((r) => r.kind === "summary").length,
    toolCalls: chat.messages.filter((m) => m.role === "tool").length,
    prompt_tokens: sum("prompt_tokens"), completion_tokens: sum("completion_tokens"),
    cached_tokens: recs.reduce((a, r) => a + Number(((r.usage || {}).prompt_tokens_details || {}).cached_tokens || 0), 0),
    cost: recs.reduce((a, r) => a + Number((r.usage || {}).cost || 0), 0),
    seconds: Math.round(secs * 10) / 10,
    providers: [...new Set(recs.map((r) => r.provider || (r.err ? "ERR:" + r.http : "?")))],
    models: [...new Set(recs.map((r) => r.model))],
    reply: reply.slice(0, 300), errorText: recs.map((r) => r.err).filter(Boolean).slice(0, 2),
  };
}

// ---------------------------------------------------------------- main
const list = TASKS.filter((t) => !ONLY || ONLY.includes(t.id));
console.log(`suite "${LABEL}" | model ${MODEL} | compactAt ${COMPACT_AT} | maxSteps ${MAX_STEPS} | ${CHECK ? "CHECK ONLY" : "live"} | ${list.length} tasks`);
const rows = [];
for (const task of list) {
  const r = await runOne(task);
  rows.push(r);
  console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id} ${r.title}\n      steps=${r.steps ?? "-"} tools=${r.toolCalls ?? "-"} tok=${(r.prompt_tokens || 0) + (r.completion_tokens || 0)} cached=${r.cached_tokens ?? "-"} cost=$${(r.cost || 0).toFixed(5)} ${r.seconds ?? ""}s ${r.error ? "ERR " + r.error : ""}${r.pass ? "" : "\n      -> " + r.detail}`);
}
if (CHECK) process.exit(rows.some((r) => r.pass) ? 1 : 0);

const pass = rows.filter((r) => r.pass).length;
const total = {
  tasks: rows.length, pass, passRate: +(pass / rows.length).toFixed(3),
  steps: rows.reduce((a, r) => a + r.steps, 0), toolCalls: rows.reduce((a, r) => a + r.toolCalls, 0),
  prompt_tokens: rows.reduce((a, r) => a + r.prompt_tokens, 0), completion_tokens: rows.reduce((a, r) => a + r.completion_tokens, 0),
  cached_tokens: rows.reduce((a, r) => a + r.cached_tokens, 0), cost: rows.reduce((a, r) => a + r.cost, 0),
  seconds: rows.reduce((a, r) => a + r.seconds, 0),
};
console.log(`\n== ${LABEL}: ${pass}/${rows.length} passed | ${total.steps} steps | ${total.toolCalls} tool calls | ${total.prompt_tokens} prompt + ${total.completion_tokens} completion tokens (${total.cached_tokens} cached) | $${total.cost.toFixed(4)} | ${total.seconds.toFixed(0)}s`);
console.log(`expectations: logErrors=${EXPECT.logErrors} quotesClean=${EXPECT.quotesClean} quotesRemoved=${EXPECT.quotesRemoved}`);
const outFile = path.join(import.meta.dirname, "results", `${LABEL}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify({ label: LABEL, when: new Date().toISOString(), model: MODEL, compactAt: COMPACT_AT, maxSteps: MAX_STEPS, total, rows }, null, 1));
console.log("saved " + outFile);
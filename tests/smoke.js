// Runs the built phone app against a fake phone and a fake AI, and loads the PC panel.
// Run: bash build-web.sh && node tests/smoke.js   (needs jsdom and esbuild)
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function page(html) {
  const w = new JSDOM(read(html).replace(/<script[\s\S]*?<\/script>/g, ""), { runScripts: "outside-only", pretendToBeVisual: true, url: "https://x.test/" }).window;
  w.errors = [];
  w.addEventListener("error", (e) => w.errors.push(e.message));
  w.addEventListener("unhandledrejection", (e) => w.errors.push(String(e.reason)));
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  w.HTMLElement.prototype.scrollTo = w.HTMLElement.prototype.scrollIntoView = () => {};
  Object.assign(w, { DOMException, AbortController, AbortSignal });
  w.console.info = () => {};
  return w;
}

async function phone() {
  const w = page("app/src/main/assets/app/index.html");
  const later = (f) => setTimeout(f, 5);
  let state = JSON.stringify({ km_settings: { apiKey: "k", pick: "m/x", pickV2: 1, helperUrl: "http://h", helperToken: "t" } });
  let calls = 0, runTimeout = 0, foreground = true;
  const say = (id, delta) => { w.KMNative.chunk(id, "data: " + JSON.stringify({ choices: [{ delta }] })); w.KMNative.done(id, '{"status":200}'); };
  w.KMAndroid = {
    loadState: () => state, saveState: (j) => { state = j; }, appBuild: () => 1, isForeground: () => foreground,
    taskBusy() {}, cancelAll() {}, cancel() {}, toast() {}, notifyDone() {},
    browser: (id) => later(() => w.KMNative.done(id, "{}")),
    http: (id, method, url, headers, body, timeout) => later(() => {
      if (url.endsWith("/run")) runTimeout = timeout;
      w.KMNative.done(id, JSON.stringify({ status: 200, body: '{"ok":true,"data":[]}' }));
    }),
    httpStream: (id) => later(() => {
      if (++calls === 1) say(id, { tool_calls: [{ index: 0, id: "c1", function: { name: "run_command", arguments: '{"command":"sleep 900","timeout":900}' } }] });
      else say(id, { content: "Reply number " + calls + "." });
    }),
  };
  w.eval(read("app/src/main/assets/app/app.bundle.js"));
  await wait(800);
  const d = w.document, input = d.getElementById("input");
  const send = async (text) => { input.value = text; input.dispatchEvent(new w.Event("input")); d.getElementById("btn-send").click(); await wait(1500); };

  await send("long line\n".repeat(30));
  assert(d.getElementById("messages").textContent.includes("Reply number 2"), "phone: reply after a tool call is shown");
  assert(runTimeout >= 900, `phone: a 900 s command must be waited for, got ${runTimeout}`);
  const more = d.querySelector("[data-more]");
  assert(more && more.previousElementSibling.classList.contains("folded"), "phone: a long message is folded");
  more.click();
  assert(!more.previousElementSibling.classList.contains("folded"), "phone: Show more unfolds it");

  foreground = false;
  await send("again");
  foreground = true; w.KMResume(); await wait(500);
  assert(d.getElementById("messages").textContent.includes("Reply number 3"), "phone: reply that arrived in the background is shown");
  assert(state.includes("Reply number 3"), "phone: chat is saved");
  assert.deepStrictEqual(w.errors, [], "phone: no errors");
}

async function panel() {
  const w = page("pc/extension/sidepanel.html");
  const code = require("esbuild").buildSync({ entryPoints: [path.join(root, "pc/extension/sidepanel.js")], bundle: true, format: "iife", write: false, logLevel: "silent" }).outputFiles[0].text;
  const event = { addListener() {} };
  w.chrome = { storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: event }, runtime: { getManifest: () => ({ version: "0" }), getURL: () => "", onMessage: event, sendMessage: async () => {} }, tabs: { getCurrent: async () => null, query: async () => [] }, windows: { getCurrent: async () => ({ id: 1 }) } };
  w.fetch = async () => { throw new TypeError("offline"); };
  w.eval(code);
  await wait(800);
  assert(w.document.querySelector(".welcome"), "PC panel: home screen appears");
  assert.deepStrictEqual(w.errors, [], "PC panel: no errors");
}

(async () => { await phone(); await panel(); console.log("Smoke tests passed"); process.exit(0); })()
  .catch((e) => { console.error(e.stack || e); process.exit(1); });

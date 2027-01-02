// Kash Moni AI - background service worker.
// Opens the side panel when you click the toolbar icon (or press Alt+K).
// All the AI work happens in the side panel itself.
// Two exceptions that must work even when the panel is closed:
//  - "task finished" notices (the panel asks us to show them here). Tapping one focuses the
//    browser window, reopens the panel and switches to that chat.
//  - the voice browser relay: the voice daemon has no browser, so it asks the helper
//    (/browser/call). This worker long-polls /browser/next, runs the browser tool on the real
//    tabs and posts the result to /browser/answer - so voice control works with the panel shut.
import { runTool } from "./js/tools.js";

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  startBrowserRelay();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  startBrowserRelay();
});

// The worker is woken by the alarm every minute, so the relay comes back after a sleep.
if (chrome.alarms) {
  chrome.alarms.get("km-relay", (a) => { if (!a) chrome.alarms.create("km-relay", { periodInMinutes: 1 }); });
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === "km-relay") startBrowserRelay(); });
}

// ------------------------------------------------------------ voice browser relay
let relayRunning = false;
async function relaySettings() {
  try { const o = await chrome.storage.local.get(["km_settings"]); return o.km_settings || {}; } catch { return {}; }
}
// Ask in the browser when a relayed job was not approved by voice: a notification with Approve / Deny.
// No answer within 90 s, or notifications unavailable -> refused (fail closed).
function askFromNotification(tool, question) {
  return new Promise((resolve) => {
    if (!chrome.notifications) return resolve(false);
    const id = "km-relay-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    let done = false;
    const finish = (v) => {
      if (done) return; done = true;
      clearTimeout(timer);
      chrome.notifications.onButtonClicked.removeListener(onBtn);
      chrome.notifications.onClicked.removeListener(onClick);
      chrome.notifications.clear(id).catch(() => {});
      resolve(v);
    };
    const onBtn = (nid, idx) => { if (nid === id) finish(idx === 0); };
    const onClick = (nid) => { if (nid === id) finish(true); };
    const timer = setTimeout(() => finish(false), 90000);
    chrome.notifications.onButtonClicked.addListener(onBtn);
    chrome.notifications.onClicked.addListener(onClick);
    chrome.notifications.create(id, {
      type: "basic", iconUrl: chrome.runtime.getURL("icons/icon128.png"), requireInteraction: true, priority: 2,
      title: "Kash Moni wants to: " + String(tool).replace(/_/g, " "),
      message: String(question || "").slice(0, 180),
      buttons: [{ title: "Approve" }, { title: "Deny" }],
    }, () => {
      if (chrome.runtime.lastError) {
        console.warn("km relay: approval notification failed: " + chrome.runtime.lastError.message);
        finish(false);
      }
    });
  });
}
async function startBrowserRelay() {
  if (relayRunning) return;
  relayRunning = true;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (;;) {
    const settings = await relaySettings();
    const base = String(settings.helperUrl || "").replace(/\/$/, "");
    const token = settings.helperToken || "";
    if (!base || !token) { await sleep(5000); continue; }
    try {
      const r = await fetch(base + "/browser/next?wait=20", { headers: { "X-KashMoni-Token": token }, cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const job = (await r.json()).job;
      if (!job || !job.id) continue;
      let ans;
      try {
        // A job is only auto-approved when the voice daemon says its spoken gate passed (job.approved === "voice").
        // Anything else asks the user right here, with a notification that has Approve / Deny buttons.
        const confirm = job.approved === "voice" ? async () => true : (q) => askFromNotification(job.name, q);
        // mode "safe": relayed jobs always use the gate above, even if the side panel itself is set to "never".
        const out = await runTool(job.name, job.args || {}, { settings, mode: "safe", http: fetch, helperOk: true, confirm });
        ans = { ok: true, result: typeof out === "string" ? out : JSON.stringify(out) };
      } catch (e) {
        ans = { ok: false, error: String((e && e.message) || e) };
      }
      await fetch(base + "/browser/answer", {
        method: "POST", headers: { "Content-Type": "application/json", "X-KashMoni-Token": token },
        body: JSON.stringify({ id: job.id, ...ans }),
      }).catch(() => {});
    } catch (e) {
      await sleep(5000);
    }
  }
}
startBrowserRelay();

// Fallback for browsers without side panel support: open the app in a tab.
chrome.action.onClicked.addListener(async () => {
  if (!chrome.sidePanel) {
    chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html?tab=1") });
  }
});

// ------------------------------------------------------------ notifications
// Notice ids look like "km-ask" (a question) or "km-<chatId>" (a task); see PLATFORM.notify.
const notifyMeta = {};   // id -> { chatId, windowId }  (service worker memory is enough)

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  const n = msg && msg.kmNotify;
  if (!n || !chrome.notifications) return;
  const id = "km-" + (n.tag || "task").replace(/^km-/, "").slice(0, 40) || "km-task";
  notifyMeta[id] = { chatId: n.chatId || "", windowId: n.windowId || null };
  chrome.notifications.create(id, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: n.title || "Kash Moni",
    message: n.body || "",
    priority: 2,
    silent: false,
  }, () => { void chrome.runtime.lastError; });
  reply({ ok: true });
  return true;
});

chrome.notifications.onClicked.addListener(async (id) => {
  const meta = notifyMeta[id] || {};
  chrome.notifications.clear(id);
  try {
    // Bring the browser window forward (and the panel with it).
    if (meta.windowId != null) await chrome.windows.update(meta.windowId, { focused: true, drawAttention: false }).catch(() => {});
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
    // Reopen the side panel (allowed for a little while after the click gesture).
    if (chrome.sidePanel && chrome.sidePanel.open && tab && tab.windowId != null)
      await chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    // Ask an open panel to switch to the chat the notice was about.
    if (meta.chatId) chrome.runtime.sendMessage({ kmOpenChat: meta.chatId }).catch(() => {});
  } catch { /* the click still just dismissed the notice */ }
});

chrome.notifications.onClosed.addListener((id) => { delete notifyMeta[id]; });

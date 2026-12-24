// Kash Moni AI - background service worker.
// Opens the side panel when you click the toolbar icon (or press Alt+K).
// All the AI work happens in the side panel itself.
// One exception: "task finished" notices. The panel asks us to show them here, because the
// notification must still appear when the panel itself is closed. Tapping it focuses the
// browser window, reopens the panel and switches to that chat.

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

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

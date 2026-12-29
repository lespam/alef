import { api, checkHealth, getApiBase } from "./config.js";

/**
 * Service worker: the only part that talks to the LuminaRead backend. Pages never do, so a
 * site's security policy can't break the reader and a site never sees the backend.
 *   content.js  → { to: "background", type: "speak" | "play" | "pause" | "lookup" | "clip" }
 *   offscreen.js plays the sound and reports time; it is relayed to the tab being read.
 */

async function refreshBadge() {
  const health = await checkHealth();
  await chrome.action.setBadgeText({ text: health.ok ? "" : "off" });
  await chrome.action.setBadgeBackgroundColor({ color: "#D97706" });
  return health;
}

chrome.runtime.onInstalled.addListener(() => {
  void refreshBadge();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "read-selection", title: "Read aloud with LuminaRead", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "lookup", title: "Look up “%s”", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "read-page", title: "Read this page aloud", contexts: ["page"] });
    chrome.contextMenus.create({ id: "clip", title: "Save this page to LuminaRead", contexts: ["page", "selection"] });
  });
});
chrome.runtime.onStartup.addListener(refreshBadge);

/** Load the reader into a tab (once) and tell it what to do. */
export async function runInTab(tabId, command) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["src/content.js"] });
  await chrome.tabs.sendMessage(tabId, { to: "content", ...command });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  const command = {
    "read-selection": { type: "read", selection: true },
    "read-page": { type: "read", selection: false },
    lookup: { type: "lookup", term: (info.selectionText ?? "").trim().slice(0, 120) },
    clip: { type: "clip" },
  }[info.menuItemId];
  if (command) runInTab(tab.id, command).catch(() => undefined); // browser pages can't be scripted
});

// ------------------------------------------------------------------ audio

let creating = null;
async function ensurePlayer() {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: "src/offscreen.html",
      reasons: ["AUDIO_PLAYBACK"],
      justification: "Plays the read-aloud voice, even on pages that block outside sound.",
    })
    .finally(() => (creating = null));
  await creating;
}

const handlers = {
  health: () => refreshBadge(),
  run: ({ tabId, command }) => runInTab(tabId, command),
  speak: async ({ text, language }) => {
    const r = await api("/tts/speak", { text, language });
    return { audio: r.audio_url, timings: r.timings.map((t) => [t.start_ts, t.end_ts]) };
  },
  play: async ({ audio, from, rate, session }, tabId) => {
    await ensurePlayer();
    const url = (await getApiBase()) + audio;
    await chrome.runtime.sendMessage({ to: "offscreen", type: "play", url, from, rate, session, tabId });
  },
  pause: async () => {
    if (await chrome.offscreen.hasDocument()) await chrome.runtime.sendMessage({ to: "offscreen", type: "pause" });
  },
  lookup: ({ term, context, language }) =>
    api(`/reference/lookup?${new URLSearchParams({ term, context, language })}`),
  clip: async (msg) => {
    const { toObsidian } = await chrome.storage.sync.get({ toObsidian: false });
    return api("/clips", { ...msg.page, to_obsidian: toObsidian });
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.to === "background-relay") {
    // From the player: pass time and end events on. If the tab is gone, stop the sound.
    chrome.tabs
      .sendMessage(msg.tabId, { to: "content", type: msg.type, time: msg.time, session: msg.session, error: msg.error })
      .catch(() => handlers.pause());
    return false;
  }
  if (msg?.to !== "background" || !Object.hasOwn(handlers, msg.type)) return false;
  Promise.resolve(handlers[msg.type](msg, sender.tab?.id))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: err.message }));
  return true; // async response
});

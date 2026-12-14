import { checkHealth } from "./config.js";

/**
 * Service worker. Step 1: keeps a connection badge in sync with the local backend.
 * Read-aloud overlay and article clipping are added in later steps (see CLAUDE.md).
 */

async function refreshBadge() {
  const health = await checkHealth();
  await chrome.action.setBadgeText({ text: health.ok ? "" : "off" });
  await chrome.action.setBadgeBackgroundColor({ color: "#D97706" });
  return health;
}

chrome.runtime.onInstalled.addListener(refreshBadge);
chrome.runtime.onStartup.addListener(refreshBadge);

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "lumina:health") {
    refreshBadge().then(sendResponse);
    return true; // async response
  }
  return false;
});

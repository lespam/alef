import { DEFAULT_API_BASE, getApiBase } from "./config.js";

const statusEl = document.getElementById("status");
const textEl = document.getElementById("status-text");
const input = document.getElementById("api-base");

async function refresh() {
  const health = await chrome.runtime.sendMessage({ type: "lumina:health" });
  statusEl.className = `status ${health.ok ? "ok" : "off"}`;
  textEl.textContent = health.ok
    ? `Connected to LuminaRead ${health.version}`
    : `Backend not reachable at ${health.base}`;
}

document.getElementById("save").addEventListener("click", async () => {
  await chrome.storage.sync.set({ apiBase: input.value.trim() || DEFAULT_API_BASE });
  await refresh();
});

input.value = await getApiBase();
await refresh();

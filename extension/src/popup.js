import { DEFAULT_API_BASE, getApiBase } from "./config.js";

const $ = (id) => document.getElementById(id);
const input = $("api-base");

async function send(msg) {
  const r = await chrome.runtime.sendMessage({ to: "background", ...msg });
  if (!r?.ok) throw new Error(r?.error ?? "Something went wrong.");
  return r.data;
}

async function refresh() {
  const health = await send({ type: "health" });
  $("status").className = `status ${health.ok ? "ok" : "off"}`;
  $("status-text").textContent = health.ok
    ? `Connected to LuminaRead ${health.version}`
    : `LuminaRead isn't running at ${health.base}`;
  $("read").disabled = $("clip").disabled = !health.ok;
}

async function inPage(command) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    await send({ type: "run", tabId: tab.id, command });
    window.close();
  } catch {
    $("message").textContent = "This page can't be read. Try it on a normal web page.";
  }
}

$("read").addEventListener("click", () => inPage({ type: "read", selection: false }));
$("clip").addEventListener("click", () => inPage({ type: "clip" }));

$("obsidian").addEventListener("change", (e) => chrome.storage.sync.set({ toObsidian: e.target.checked }));
$("obsidian").checked = (await chrome.storage.sync.get({ toObsidian: false })).toObsidian;

$("save").addEventListener("click", async () => {
  const base = input.value.trim() || DEFAULT_API_BASE;
  let origin;
  try {
    origin = `${new URL(base).origin}/*`;
  } catch {
    $("message").textContent = "That address isn't valid. Example: http://localhost:8000";
    return;
  }
  // Any address other than this computer needs the person's permission, once.
  if (!(await chrome.permissions.request({ origins: [origin] }))) return;
  await chrome.storage.sync.set({ apiBase: base });
  $("message").textContent = "";
  await refresh();
});

input.value = await getApiBase();
await refresh();

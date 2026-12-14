/** Shared extension config. The API base can be overridden from the popup (chrome.storage.sync). */
export const DEFAULT_API_BASE = "http://localhost:8000";

export async function getApiBase() {
  const { apiBase } = await chrome.storage.sync.get({ apiBase: DEFAULT_API_BASE });
  return apiBase.replace(/\/+$/, "");
}

export async function checkHealth() {
  const base = await getApiBase();
  try {
    const res = await fetch(`${base}/api/health`, { cache: "no-store" });
    if (!res.ok) return { ok: false, base, error: `HTTP ${res.status}` };
    return { ok: true, base, ...(await res.json()) };
  } catch (err) {
    return { ok: false, base, error: String(err) };
  }
}

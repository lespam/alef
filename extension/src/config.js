/** Shared extension config. The API base can be overridden from the popup (chrome.storage.sync). */
export const DEFAULT_API_BASE = "http://localhost:8000";

export async function getApiBase() {
  const { apiBase } = await chrome.storage.sync.get({ apiBase: DEFAULT_API_BASE });
  return apiBase.replace(/\/+$/, "");
}

/** JSON request to the backend. Throws an Error with a sentence the person can act on. */
export async function api(path, body) {
  const base = await getApiBase();
  let res;
  try {
    res = await fetch(`${base}/api${path}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new Error("LuminaRead isn't running. Start it and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(typeof data?.detail === "string" ? data.detail : `LuminaRead answered with an error (${res.status}).`);
  }
  return data;
}

export async function checkHealth() {
  const base = await getApiBase();
  try {
    return { ok: true, base, ...(await api("/health")) };
  } catch (err) {
    return { ok: false, base, error: err.message };
  }
}

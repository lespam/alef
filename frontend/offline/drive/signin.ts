/**
 * Google sign-in for a site without a server: the whole page goes to Google and comes back with
 * an access token (1 hour) in the address. No Google script runs here, and no popup is needed
 * (popups fail in apps installed on an iPhone). Scope `drive.file`: LuminaRead sees only the files
 * it made and the ones the person picks.
 *
 * Importing this module takes the answer out of the address, so main.tsx imports it first.
 */

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID ?? "";
export const driveAvailable = !!CLIENT_ID;

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const TOKEN = "luminaread.drive.token"; // sessionStorage: gone when the app closes
const PENDING = "luminaread.drive.pending"; // localStorage: the installed app may come back in another tab
const PENDING_MS = 15 * 60_000;

export type DriveAction = "sync" | "open";
interface Pending {
  state: string;
  action: DriveAction;
  until: number;
}
export interface SignInResult {
  action: DriveAction;
  /** Drive ids of the files the person picked. */
  picked: string[];
  error: string | null;
}

/** Google's answer in `hash`, or null when it isn't one we asked for. */
export function readAnswer(hash: string, pending: Pending | null, time = Date.now()) {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  if (!q.has("access_token") && !q.has("error")) return null;
  if (!pending || pending.until < time || q.get("state") !== pending.state)
    return { action: "sync" as const, picked: [], error: "That Google sign-in expired. Please try again.", token: null };
  const { action } = pending;
  const fail = (error: string) => ({ action, picked: [], error, token: null });
  if (q.has("error")) return fail(q.get("error") === "access_denied" ? "Google Drive was not connected." : `Google refused the sign-in (${q.get("error")}).`);
  if (q.has("scope") && !q.get("scope")!.split(" ").includes(SCOPE)) return fail("LuminaRead needs your permission to use its files in Google Drive.");
  const token = { value: q.get("access_token")!, until: time + (Number(q.get("expires_in")) || 3600) * 1000 - 60_000 };
  return { action, picked: q.get("picked_file_ids")?.split(",").filter(Boolean) ?? [], error: null, token };
}

function take(): SignInResult | null {
  if (typeof window === "undefined" || !driveAvailable) return null;
  const stored = localStorage.getItem(PENDING);
  const answer = readAnswer(window.location.hash, stored ? JSON.parse(stored) : null);
  if (!answer) return null;
  localStorage.removeItem(PENDING);
  const { token, ...result } = answer;
  if (token) sessionStorage.setItem(TOKEN, JSON.stringify(token));
  // The token must not stay in the address or in the history.
  history.replaceState(null, "", result.action === "open" ? "#/" : "#/settings");
  return result;
}
export const returned = take();

export function accessToken(): string | null {
  const t = JSON.parse(sessionStorage.getItem(TOKEN) ?? "null") as { value: string; until: number } | null;
  return t && t.until > Date.now() ? t.value : null;
}
export const forgetToken = () => sessionStorage.removeItem(TOKEN);

export function authUrl(action: DriveAction, state: string, redirect: string, account?: string, mimeTypes: string[] = []) {
  const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: redirect, response_type: "token", scope: SCOPE, state });
  if (account) q.set("login_hint", account);
  if (action === "open") {
    // Google's own file picker, as part of the sign-in page.
    q.set("prompt", "consent");
    q.set("trigger_onepick", "true");
    q.set("allow_multiple", "true");
    q.set("mimetypes", mimeTypes.join(","));
  }
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

/** Leaves the page; the app starts again when Google sends the person back. */
export function goToGoogle(action: DriveAction, account?: string, mimeTypes?: string[]) {
  const state = crypto.randomUUID();
  localStorage.setItem(PENDING, JSON.stringify({ state, action, until: Date.now() + PENDING_MS } satisfies Pending));
  window.location.assign(authUrl(action, state, new URL("./", document.baseURI).href, account, mimeTypes));
}

/**
 * What differs between the full app (FastAPI backend) and the offline web app
 * (frontend/offline), where the same /api calls are answered inside the browser.
 */

/** True in the offline web app. Set at build time by offline/vite.config.mts. */
export const OFFLINE = process.env.NEXT_PUBLIC_OFFLINE === "1";

/** Features that need the backend, a cloud key or a local model. */
const NEEDS_BACKEND = new Set(["ai_chat", "translation", "connectors"]);
export const unavailable = (feature: string) => OFFLINE && NEEDS_BACKEND.has(feature);

type Transport = (path: string, init?: RequestInit) => Promise<Response>;
let transport: Transport = (path, init) => fetch(path, init);

/** Every /api request goes through here. */
export const apiFetch: Transport = (path, init) => transport(path, init);
export const setTransport = (t: Transport) => {
  transport = t;
};

/** The part of HTMLAudioElement that read-aloud uses; the offline app speaks through it. */
export type SpeechPlayer = Pick<
  HTMLAudioElement,
  | "src" | "currentTime" | "playbackRate" | "preservesPitch" | "preload" | "readyState" | "ended"
  | "play" | "pause" | "addEventListener" | "removeAttribute"
> & {
  /** Speech engines only: does reading pause after word `i`? They speak up to that word. */
  stopAfter?: (i: number) => boolean;
};
let makePlayer = (src?: string): SpeechPlayer => new Audio(src);
export const createPlayer = (src?: string) => makePlayer(src);
export const setPlayerFactory = (f: typeof makePlayer) => {
  makePlayer = f;
};

/** A URL that media elements can load; the offline app turns its files into blob: URLs. */
export async function mediaUrl(path: string): Promise<string> {
  if (!OFFLINE) return path;
  const res = await apiFetch(path);
  if (!res.ok) throw new Error("File not found");
  return URL.createObjectURL(await res.blob());
}

/** Query string of the current page (the offline app keeps its route in the hash). */
export function currentSearch(): string {
  if (!OFFLINE) return window.location.search;
  const i = window.location.hash.indexOf("?");
  return i < 0 ? "" : window.location.hash.slice(i);
}

/** Full navigation to an app path. */
export function goTo(path: string) {
  if (OFFLINE) window.location.hash = path;
  else window.location.href = path;
}

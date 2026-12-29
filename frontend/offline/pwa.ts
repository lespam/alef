/** Service worker, installation and storage state for the page. */

import { create } from "zustand";

interface InstallPrompt extends Event {
  prompt: () => Promise<unknown>;
}
interface PwaState {
  /** Files kept on the device: done of total. */
  saved: number;
  total: number;
  failed: boolean;
  updateReady: ServiceWorker | null;
  install: InstallPrompt | null;
}
export const usePwa = create<PwaState>(() => ({ saved: 0, total: 0, failed: false, updateReady: null, install: null }));

export const installed = () =>
  matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

export function applyUpdate() {
  usePwa.getState().updateReady?.postMessage("activate");
}

/** Ask the worker to download whatever is missing (dictionaries and fonts come last). */
export async function saveForOffline() {
  const reg = await navigator.serviceWorker?.ready;
  usePwa.setState({ failed: false });
  reg?.active?.postMessage("save-all");
}

export async function startPwa() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // the button in Settings and on the library page shows it
    usePwa.setState({ install: e as InstallPrompt });
  });
  window.addEventListener("appinstalled", () => usePwa.setState({ install: null }));
  if (!("serviceWorker" in navigator)) return;
  let hadWorker = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadWorker) window.location.reload();
    hadWorker = true;
  });
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent<Partial<PwaState>>) => {
    usePwa.setState(e.data);
    // One file can fail on a weak connection: try the missing ones again.
    if (e.data.failed && navigator.onLine) setTimeout(() => void saveForOffline(), 30_000);
  });
  try {
    const reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
    const watch = () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => {
        if (w.state === "installed" && reg.active && reg.active !== w) usePwa.setState({ updateReady: w });
      });
    };
    if (reg.waiting && reg.active) usePwa.setState({ updateReady: reg.waiting });
    watch();
    reg.addEventListener("updatefound", watch);
    await saveForOffline();
    window.addEventListener("online", () => void saveForOffline());
  } catch (e) {
    console.warn("The app can't be saved on this device", e);
  }
}

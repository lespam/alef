"use client";

import { useSyncExternalStore } from "react";

export const PHONE = "(max-width: 767px), (max-height: 500px)";

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", changed);
      return () => m.removeEventListener("change", changed);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

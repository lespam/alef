"use client";

import { useCallback, useEffect, useState } from "react";

import { ttsApi, type VoicesResponse } from "@/lib/api";

let cache: VoicesResponse | null = null;
const listeners = new Set<(v: VoicesResponse) => void>();

export async function refreshVoices() {
  cache = await ttsApi.voices();
  listeners.forEach((l) => l(cache!));
  return cache;
}

/** Voices and engine status, shared across components; call refresh() after key changes. */
export function useVoices() {
  const [data, setData] = useState<VoicesResponse | null>(cache);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    listeners.add(setData);
    if (!cache) refreshVoices().catch((e) => setError(String(e)));
    return () => {
      listeners.delete(setData);
    };
  }, []);
  const refresh = useCallback(() => refreshVoices().catch((e) => setError(String(e))), []);
  return { data, error, refresh };
}

const LANG_NAMES: Record<string, string> = {
  "en-US": "English (US)",
  "en-GB": "English (UK)",
  es: "Spanish",
  "fr-FR": "French",
  hi: "Hindi",
  it: "Italian",
  ja: "Japanese",
  "pt-BR": "Portuguese (BR)",
  "zh-CN": "Chinese",
  multi: "Any language",
};

export const languageName = (tag: string) => LANG_NAMES[tag] ?? tag;

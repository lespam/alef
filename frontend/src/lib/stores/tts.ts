"use client";

import { create } from "zustand";

/** Live read-aloud state. Written by the TTS controller, read by highlight layers. */
export type PlaybackStatus = "idle" | "loading" | "playing" | "paused" | "waiting";

export interface TtsState {
  status: PlaybackStatus;
  zoneId: string | null;
  wordId: string | null;
  /** sentence_index of the active word within the active zone */
  sentence: number | null;
  /** line_index of the active word within the active zone */
  line: number | null;
  estimated: boolean;
  error: string | null;
}

export const useTts = create<TtsState>()(() => ({
  status: "idle",
  zoneId: null,
  wordId: null,
  sentence: null,
  line: null,
  estimated: false,
  error: null,
}));

"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { OverlayName, ReadingFont, ThemeName } from "@/lib/theme";

export type ReadingMode = "continuous" | "self_paced" | "word_by_word";
export type ReadingUnit = "word" | "phrase" | "line" | "sentence" | "paragraph" | "heading";

export interface ReaderPreferences {
  theme: ThemeName;
  overlay: OverlayName;
  font: ReadingFont;
  fontSizePx: number;
  lineHeight: number;
  trackingEm: number;
  wordSpacingEm: number;
  measureCh: number;
  bionic: boolean;
  railCollapsed: boolean;
  inspectorOpen: boolean;
  /** "<engine>:<voice>"; null = backend default */
  ttsVoice: string | null;
  /** Playback speed multiplier, 0.5–3.5 */
  ttsRate: number;
  /** Semitones, -6..6 */
  ttsPitch: number;
  readingMode: ReadingMode;
  readingUnit: ReadingUnit;
  focusStrip: boolean;
}

interface PreferencesStore extends ReaderPreferences {
  set: <K extends keyof ReaderPreferences>(key: K, value: ReaderPreferences[K]) => void;
  reset: () => void;
}

export const DEFAULT_PREFERENCES: ReaderPreferences = {
  theme: "paper",
  overlay: "none",
  font: "newsreader",
  fontSizePx: 20,
  lineHeight: 1.6,
  trackingEm: 0,
  wordSpacingEm: 0.04,
  measureCh: 68,
  bionic: false,
  railCollapsed: false,
  inspectorOpen: false,
  ttsVoice: null,
  ttsRate: 1,
  ttsPitch: 0,
  readingMode: "continuous",
  readingUnit: "sentence",
  focusStrip: false,
};

export const usePreferences = create<PreferencesStore>()(
  persist(
    (set) => ({
      ...DEFAULT_PREFERENCES,
      set: (key, value) => set({ [key]: value } as Partial<ReaderPreferences>),
      // Resets reading typography only; theme, layout and voice settings are kept.
      reset: () =>
        set({
          overlay: DEFAULT_PREFERENCES.overlay,
          font: DEFAULT_PREFERENCES.font,
          fontSizePx: DEFAULT_PREFERENCES.fontSizePx,
          lineHeight: DEFAULT_PREFERENCES.lineHeight,
          trackingEm: DEFAULT_PREFERENCES.trackingEm,
          wordSpacingEm: DEFAULT_PREFERENCES.wordSpacingEm,
          measureCh: DEFAULT_PREFERENCES.measureCh,
          bionic: DEFAULT_PREFERENCES.bionic,
        }),
    }),
    {
      name: "luminaread.preferences",
      version: 2,
      // v1 → v2 added TTS fields; fill them from defaults.
      migrate: (state) => ({ ...DEFAULT_PREFERENCES, ...(state as Partial<ReaderPreferences>) }),
    },
  ),
);

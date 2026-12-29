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
  /** Line at the top of the reader that fills up as you read. */
  progressLine: boolean;
  /** Clicking a word starts reading aloud from it. */
  clickToRead: boolean;
  /** Language code to translate looked-up words into; "" = no translation. */
  translateTo: string;
  /** Allow the cloud dictionary (Gemini) when a key is configured. */
  dictionaryCloud: boolean;
  /** Wording language for the Talking Calculator. */
  calcLanguage: "en" | "es";
  /** Speak each calculator key as it is pressed. */
  calcSpeakKeys: boolean;
  /** Writing Studio: language of the draft (prediction, spell-check, dictation). */
  writingLanguage: string;
  /** Writing Studio: echo typing aloud — off, each word, or each sentence. */
  speakAsYouType: "off" | "word" | "sentence" | "both";
  /** Writing Studio: show the word-prediction bar. */
  wordPrediction: boolean;
  /** Writing Studio: let Gemini add context-aware predictions (needs a key). */
  predictionCloud: boolean;
  /** Writing Studio: citation style for in-text citations and the reference list. */
  citationStyle: "apa" | "mla";
  /** AI copilot: answer language and reading level. */
  aiLanguage: string;
  aiLevel: "simple" | "standard" | "detailed";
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
  progressLine: true,
  clickToRead: true,
  translateTo: "",
  dictionaryCloud: true,
  calcLanguage: "en",
  calcSpeakKeys: true,
  writingLanguage: "en",
  speakAsYouType: "off",
  wordPrediction: true,
  predictionCloud: false,
  citationStyle: "apa",
  aiLanguage: "en",
  aiLevel: "standard",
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
      version: 4,
      // v1 → v2 added TTS fields, v2 → v3 dictionary fields, v3 → v4 progress line; fill them from defaults.
      migrate: (state) => ({ ...DEFAULT_PREFERENCES, ...(state as Partial<ReaderPreferences>) }),
    },
  ),
);

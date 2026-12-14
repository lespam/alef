"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { OverlayName, ReadingFont, ThemeName } from "@/lib/theme";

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
};

export const usePreferences = create<PreferencesStore>()(
  persist(
    (set) => ({
      ...DEFAULT_PREFERENCES,
      set: (key, value) => set({ [key]: value } as Partial<ReaderPreferences>),
      reset: () => set(DEFAULT_PREFERENCES),
    }),
    { name: "luminaread.preferences", version: 1 },
  ),
);

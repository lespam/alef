"use client";

import { create } from "zustand";

/**
 * Bridge between the draft textarea and the Writing Studio side panels (spell-check,
 * citations): panels insert text or select a range without owning the editor.
 */
interface EditorBridge {
  insert: (text: string) => void;
  replace: (start: number, end: number, text: string) => void;
  select: (start: number, end: number) => void;
  /** The text selected in the draft ("" when nothing is). */
  selection: () => string;
}

interface WritingState {
  bridge: EditorBridge | null;
  setBridge: (b: EditorBridge | null) => void;
}

export const useWriting = create<WritingState>()((set) => ({
  bridge: null,
  setBridge: (bridge) => set({ bridge }),
}));

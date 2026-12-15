"use client";

import { create } from "zustand";

/** Lets any component bring an Inspector tab to the front (e.g. "Explain with AI"). */
interface InspectorState {
  requested: { id: string; tick: number } | null;
  show: (id: string) => void;
}

export const useInspector = create<InspectorState>()((set, get) => ({
  requested: null,
  show: (id) => set({ requested: { id, tick: (get().requested?.tick ?? 0) + 1 } }),
}));

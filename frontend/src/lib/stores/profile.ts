"use client";

import { create } from "zustand";

import { profilesApi, type ActiveProfileState } from "@/lib/api";
import { unavailable } from "@/lib/platform";
import { usePreferences, type ReaderPreferences } from "@/lib/stores/preferences";

/** The active accommodation profile. The server enforces locks; this only hides tools. */
interface ProfileStore {
  state: ActiveProfileState | null;
  refresh: () => Promise<void>;
  isLocked: (feature: string) => boolean;
}

export const useProfile = create<ProfileStore>((set, get) => ({
  state: null,
  refresh: async () => {
    try {
      const state = await profilesApi.active();
      const prev = get().state?.profile?.id;
      set({ state });
      // Apply the profile's fixed reading settings when it starts.
      if (state.profile && state.profile.id !== prev) {
        const prefs = usePreferences.getState();
        for (const [k, v] of Object.entries(state.profile.reader_prefs ?? {})) {
          if (k in prefs && k !== "set" && k !== "reset") prefs.set(k as keyof ReaderPreferences, v as never);
        }
      }
    } catch {
      /* backend offline: keep the last known state */
    }
  },
  isLocked: (feature) => unavailable(feature) || !!get().state?.locked.includes(feature),
}));

/** Hook form: re-renders when the locks change. Also true for tools this build does not have. */
export function useLocked(feature: string): boolean {
  return useProfile((s) => !!s.state?.locked.includes(feature)) || unavailable(feature);
}

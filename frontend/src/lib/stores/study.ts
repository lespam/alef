"use client";

import { create } from "zustand";

import { studyApi, type CornellNote, type VocabEntry } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";

/** Cornell sheets and vocabulary for the open document (Study tab, dictionary). */
interface StudyState {
  documentId: string | null;
  cornell: CornellNote[];
  vocab: VocabEntry[];
  busy: boolean;
  error: string | null;
  message: string;
  load: (documentId: string) => Promise<void>;
  addVocab: (body: Parameters<typeof studyApi.vocabCreate>[0]) => Promise<VocabEntry | null>;
  vocabFromHighlights: (colorKey?: string) => Promise<void>;
  updateVocab: (id: string, patch: Parameters<typeof studyApi.vocabUpdate>[1]) => Promise<void>;
  removeVocab: (id: string) => Promise<void>;
  createCornell: () => Promise<CornellNote | null>;
  clearError: () => void;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const useStudy = create<StudyState>()((set, get) => {
  async function run<T>(fn: () => Promise<T>): Promise<T | null> {
    set({ busy: true, error: null });
    try {
      return await fn();
    } catch (e) {
      set({ error: errText(e) });
      return null;
    } finally {
      set({ busy: false });
    }
  }
  const cloudPrefs = () => {
    const p = usePreferences.getState();
    return { translate_to: p.translateTo, cloud: p.dictionaryCloud };
  };

  return {
    documentId: null,
    cornell: [],
    vocab: [],
    busy: false,
    error: null,
    message: "",

    load: async (documentId) => {
      set({ documentId, cornell: [], vocab: [], error: null, message: "" });
      await run(async () => {
        const [cornell, vocab] = await Promise.all([studyApi.cornellList(documentId), studyApi.vocabList(documentId)]);
        if (get().documentId === documentId) set({ cornell, vocab });
      });
    },

    addVocab: (body) =>
      run(async () => {
        const e = await studyApi.vocabCreate({ ...cloudPrefs(), ...body, document_id: body.document_id ?? get().documentId });
        set((s) => ({
          vocab: [...s.vocab, e].sort((a, b) => a.term.localeCompare(b.term)),
          message: `“${e.term}” added to vocabulary`,
        }));
        return e;
      }),

    vocabFromHighlights: async (colorKey = "vocabulary") => {
      const documentId = get().documentId;
      if (!documentId) return;
      await run(async () => {
        const made = await studyApi.vocabFromAnnotations({ document_id: documentId, color_key: colorKey, ...cloudPrefs() });
        set((s) => ({
          vocab: [...s.vocab, ...made].sort((a, b) => a.term.localeCompare(b.term)),
          message: made.length ? `${made.length} new word${made.length === 1 ? "" : "s"} added` : "No new highlighted words to add",
        }));
      });
    },

    updateVocab: async (id, patch) => {
      await run(async () => {
        const e = await studyApi.vocabUpdate(id, patch);
        set((s) => ({ vocab: s.vocab.map((x) => (x.id === id ? e : x)) }));
      });
    },

    removeVocab: async (id) => {
      await run(async () => {
        await studyApi.vocabDelete(id);
        set((s) => ({ vocab: s.vocab.filter((x) => x.id !== id), message: "Word removed" }));
      });
    },

    createCornell: () =>
      run(async () => {
        const n = await studyApi.cornellCreate({ document_id: get().documentId });
        set((s) => ({ cornell: [n, ...s.cornell] }));
        return n;
      }),

    clearError: () => set({ error: null }),
  };
});

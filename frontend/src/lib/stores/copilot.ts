"use client";

import { create } from "zustand";

import { aiApi, type AIAnswer, type BBox } from "@/lib/api";
import { useInspector } from "@/lib/stores/inspector";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";

export interface CopilotMessage {
  id: string;
  role: "user" | "assistant";
  /** What the student sees for their own turn (e.g. "Explain: …"). */
  text: string;
  answer?: AIAnswer;
  error?: string;
}

interface CopilotState {
  documentId: string | null;
  messages: CopilotMessage[];
  busy: boolean;
  reset: (documentId: string | null) => void;
  ask: (question: string, scope: "document" | "library") => Promise<void>;
  summarize: (pageIndex: number | null) => Promise<void>;
  explain: (text: string, context?: string) => Promise<void>;
  explainPicture: (pageIndex: number, bbox: BBox) => Promise<void>;
}

const id = () => Math.random().toString(36).slice(2, 10);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const useCopilot = create<CopilotState>()((set, get) => {
  async function run(userText: string, call: () => Promise<AIAnswer>) {
    get().reset(useReader.getState().doc?.id ?? null); // the panel may be opening just now
    const prefsOpen = usePreferences.getState();
    if (!prefsOpen.inspectorOpen) prefsOpen.set("inspectorOpen", true);
    useInspector.getState().show("ai");
    const userMsg: CopilotMessage = { id: id(), role: "user", text: userText };
    set((s) => ({ messages: [...s.messages, userMsg], busy: true }));
    try {
      const answer = await call();
      set((s) => ({ messages: [...s.messages, { id: id(), role: "assistant", text: answer.answer, answer }] }));
    } catch (e) {
      set((s) => ({ messages: [...s.messages, { id: id(), role: "assistant", text: "", error: errText(e) }] }));
    } finally {
      set({ busy: false });
    }
  }
  const prefs = () => {
    const p = usePreferences.getState();
    return { language: p.aiLanguage, level: p.aiLevel };
  };

  return {
    documentId: null,
    messages: [],
    busy: false,
    reset: (documentId) => {
      if (get().documentId !== documentId) set({ documentId, messages: [] });
    },
    ask: async (question, scope) => {
      const history = get()
        .messages.filter((m) => !m.error && m.text)
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.text }));
      await run(question, () =>
        aiApi.ask({ question, document_id: scope === "document" ? get().documentId : null, history, ...prefs() }),
      );
    },
    summarize: async (pageIndex) => {
      const doc = get().documentId;
      if (!doc) return;
      await run(pageIndex === null ? "Summarize the whole document" : `Summarize page ${pageIndex + 1}`, () =>
        aiApi.summarize({ document_id: doc, page_index: pageIndex, ...prefs() }),
      );
    },
    explain: async (text, context) => {
      const short = text.length > 80 ? `${text.slice(0, 80)}…` : text;
      await run(`Explain: “${short}”`, () => aiApi.explain({ text, context, ...prefs() }));
    },
    explainPicture: async (pageIndex, bbox) => {
      const doc = get().documentId ?? useReader.getState().doc?.id;
      if (!doc) return;
      await run(`Explain the picture on page ${pageIndex + 1}`, () =>
        aiApi.explainPicture({ document_id: doc, page_index: pageIndex, bbox, ...prefs() }),
      );
    },
  };
});

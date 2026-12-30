"use client";

import { create } from "zustand";

import {
  annotationsApi,
  type Annotation,
  type AnnotationType,
  type HighlightColor,
  type NewAnnotation,
  type PageLayout,
  type Word,
  type Zone,
} from "@/lib/api";
import { useReader } from "@/lib/stores/reader";

/** Point-placed tools: the next click on a page drops one of these. */
export type NoteTool = "sticky_note" | "text_box" | "voice_note";
/** "picture" selects an area to explain instead of dropping a note. */
export type PlaceTool = NoteTool | "picture";

export interface LookupRequest {
  term: string;
  /** The sentence around the term, to pick the right sense. */
  context: string;
  pageIndex: number | null;
  annotationId?: string | null;
  /** Screen rect to anchor the popover (client coordinates). */
  anchor: { left: number; top: number; bottom: number } | null;
}

export interface MarkMenuState {
  /** Marks under the click, topmost (newest) first. */
  ids: string[];
  /** The clicked word, so the menu can still offer "read from here". */
  zoneId: string;
  wordId: string;
  x: number;
  y: number;
}

export interface WordSelection {
  pageIndex: number;
  /** In reading order. */
  wordIds: string[];
}

interface AnnotationState {
  documentId: string | null;
  items: Annotation[];
  palette: HighlightColor[];
  selection: WordSelection | null;
  /** A finger is still dragging the selection: keep menus out of the way. */
  selecting: boolean;
  placeTool: PlaceTool | null;
  /** Annotation whose editor popover is open. */
  editing: string | null;
  /** Small action menu for a clicked mark (highlight, circle, strike), at the click. */
  markMenu: MarkMenuState | null;
  openMarkMenu: (m: MarkMenuState | null) => void;
  /** Screen point the editor opens beside when its annotation has no marker element. */
  editorAt: { x: number; y: number } | null;
  error: string | null;
  /** Polite live-region text after an action. */
  announcement: string;
  lookup: LookupRequest | null;
  openLookup: (l: LookupRequest | null) => void;
  /** Look up the current selection (term + sentence context). */
  lookupSelection: () => void;

  load: (documentId: string) => Promise<void>;
  setSelection: (s: WordSelection | null) => void;
  setPlaceTool: (t: PlaceTool | null) => void;
  openEditor: (id: string | null) => void;
  /** Annotate the current word selection. */
  annotateSelection: (type: AnnotationType, colorKey?: string, body?: Record<string, unknown>) => Promise<Annotation | null>;
  place: (pageIndex: number, point: [number, number]) => Promise<Annotation | null>;
  update: (id: string, patch: Parameters<typeof annotationsApi.update>[1]) => Promise<void>;
  replace: (a: Annotation) => void;
  remove: (id: string) => Promise<void>;
  renameColor: (key: string, label: string) => Promise<void>;
  clearError: () => void;
}

const TYPE_LABEL: Record<AnnotationType, string> = {
  highlight: "Highlight",
  circle: "Circle",
  strike: "Strikethrough",
  sticky_note: "Sticky note",
  text_box: "Text box",
  bubble_note: "Question",
  footnote: "Footnote",
  voice_note: "Voice note",
};
export const annotationLabel = (t: AnnotationType) => TYPE_LABEL[t];

const MARK_TYPES: AnnotationType[] = ["highlight", "circle", "strike"];

/** Highlights, circles and strikethroughs covering a word, newest first. */
export function marksAtWord(items: Annotation[], wordId: string): string[] {
  return items
    .filter((a) => MARK_TYPES.includes(a.type) && a.anchor.word_ids.includes(wordId))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .map((a) => a.id);
}

/** A plain click on a marked word opens its mark menu. Returns false if the word has no marks. */
export function openMarksAt(zoneId: string, wordId: string, x: number, y: number): boolean {
  const s = useAnnotations.getState();
  const ids = marksAtWord(s.items, wordId);
  if (ids.length) s.openMarkMenu({ ids, zoneId, wordId, x, y });
  return ids.length > 0;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const useAnnotations = create<AnnotationState>()((set, get) => ({
  documentId: null,
  items: [],
  palette: [],
  selection: null,
  selecting: false,
  placeTool: null,
  editing: null,
  markMenu: null,
  openMarkMenu: (markMenu) => set({ markMenu }),
  editorAt: null,
  error: null,
  announcement: "",
  lookup: null,
  openLookup: (lookup) => set({ lookup }),
  lookupSelection: () => {
    const sel = get().selection;
    if (!sel) return;
    const idx = indexWords(useReader.getState().layouts);
    const refs = sel.wordIds.map((id) => idx.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
    if (!refs.length) return;
    const term = refs
      .slice(0, 6)
      .map((r) => r.word.text)
      .join(" ");
    const first = refs[0];
    const context = first.zone.words
      .filter((w) => w.sentence_index === first.word.sentence_index)
      .map((w) => w.text)
      .join(" ");
    const r = document.querySelector("[data-sel-end]")?.getBoundingClientRect();
    set({
      lookup: {
        term,
        context,
        pageIndex: sel.pageIndex,
        anchor: r ? { left: r.left, top: r.top, bottom: r.bottom } : null,
      },
    });
  },

  load: async (documentId) => {
    set({ documentId, items: [], selection: null, placeTool: null, editing: null, markMenu: null, error: null, lookup: null });
    try {
      const [items, palette] = await Promise.all([
        annotationsApi.list(documentId),
        get().palette.length ? Promise.resolve(get().palette) : annotationsApi.colors(),
      ]);
      if (get().documentId === documentId) set({ items, palette });
    } catch (e) {
      set({ error: errText(e) });
    }
  },

  setSelection: (selection) => set({ selection: selection?.wordIds.length ? selection : null }),
  setPlaceTool: (placeTool) => set({ placeTool, selection: null }),
  openEditor: (editing) => set(editing ? { editing } : { editing, editorAt: null }),

  annotateSelection: async (type, colorKey, body) => {
    const { selection, documentId } = get();
    if (!selection || !documentId) return null;
    try {
      const a = await annotationsApi.create({
        document_id: documentId,
        page_index: selection.pageIndex,
        type,
        color_key: colorKey ?? null,
        anchor: { word_ids: selection.wordIds },
        body,
      });
      set((s) => ({
        items: [...s.items, a],
        // Keep a selection the reader made while this request was in flight.
        selection: s.selection === selection ? null : s.selection,
        announcement: `${TYPE_LABEL[type]} added`,
        // Notes with content open their editor right away.
        editing: type === "footnote" || type === "bubble_note" ? a.id : s.editing,
      }));
      if (get().selection === null) window.getSelection()?.removeAllRanges();
      return a;
    } catch (e) {
      set({ error: errText(e) });
      return null;
    }
  },

  place: async (pageIndex, [x, y]) => {
    const { placeTool, documentId } = get();
    if (!placeTool || placeTool === "picture" || !documentId) return null;
    const req: NewAnnotation = { document_id: documentId, page_index: pageIndex, type: placeTool, anchor: {} };
    if (placeTool === "text_box") req.anchor = { rects: [[x, y - 4, x + 220, y + 26]] };
    else req.anchor = { point: [x, y] };
    try {
      const a = await annotationsApi.create(req);
      set((s) => ({
        items: [...s.items, a],
        placeTool: null,
        editing: placeTool === "text_box" ? null : a.id,
        announcement: `${TYPE_LABEL[placeTool]} added on page ${pageIndex + 1}`,
      }));
      return a;
    } catch (e) {
      set({ error: errText(e) });
      return null;
    }
  },

  update: async (id, patch) => {
    try {
      const a = await annotationsApi.update(id, patch);
      get().replace(a);
    } catch (e) {
      set({ error: errText(e) });
    }
  },

  replace: (a) => set((s) => ({ items: s.items.map((x) => (x.id === a.id ? a : x)) })),

  remove: async (id) => {
    const a = get().items.find((x) => x.id === id);
    try {
      await annotationsApi.remove(id);
      set((s) => ({
        items: s.items.filter((x) => x.id !== id),
        editing: s.editing === id ? null : s.editing,
        announcement: a ? `${TYPE_LABEL[a.type]} deleted` : "Deleted",
      }));
    } catch (e) {
      set({ error: errText(e) });
    }
  },

  renameColor: async (key, label) => {
    try {
      const c = await annotationsApi.updateColor(key, { label });
      set((s) => ({ palette: s.palette.map((p) => (p.key === key ? c : p)) }));
    } catch (e) {
      set({ error: errText(e) });
    }
  },

  clearError: () => set({ error: null }),
}));

// ------------------------------------------------------------------ word helpers

export interface WordRef {
  zone: Zone;
  word: Word;
  index: number; // index in zone.words
}

/** All words of a page in reading order (zone order, then word order). */
export function pageWords(layout: PageLayout): WordRef[] {
  return [...layout.zones]
    .sort((a, b) => a.order_index - b.order_index)
    .flatMap((zone) => zone.words.map((word, index) => ({ zone, word, index })));
}

/** Look up words by id across loaded layouts. */
export function indexWords(layouts: Record<number, PageLayout>): Map<string, WordRef & { pageIndex: number }> {
  const out = new Map<string, WordRef & { pageIndex: number }>();
  for (const [p, layout] of Object.entries(layouts)) {
    for (const zone of layout.zones) {
      zone.words.forEach((word, index) => out.set(word.id, { zone, word, index, pageIndex: Number(p) }));
    }
  }
  return out;
}

export interface WordRange {
  zone: Zone;
  from: number;
  to: number; // inclusive
}

/**
 * Turn word-id lists into per-zone contiguous ranges in reading order (overlaps merged).
 * Used to read a selection or highlights aloud.
 */
export function wordRanges(wordIdLists: string[][]): WordRange[] {
  const idx = indexWords(useReader.getState().layouts);
  const byZone = new Map<string, { zone: Zone; marks: Set<number> }>();
  for (const ids of wordIdLists) {
    for (const id of ids) {
      const ref = idx.get(id);
      if (!ref) continue;
      const entry = byZone.get(ref.zone.id) ?? { zone: ref.zone, marks: new Set<number>() };
      entry.marks.add(ref.index);
      byZone.set(ref.zone.id, entry);
    }
  }
  const out: WordRange[] = [];
  for (const { zone, marks } of [...byZone.values()].sort((a, b) => a.zone.order_index - b.zone.order_index)) {
    const sorted = [...marks].sort((a, b) => a - b);
    let start = sorted[0];
    let prev = sorted[0];
    for (const i of sorted.slice(1)) {
      if (i !== prev + 1) {
        out.push({ zone, from: start, to: prev });
        start = i;
      }
      prev = i;
    }
    out.push({ zone, from: start, to: prev });
  }
  return out;
}

"use client";

import { create } from "zustand";

import { bookmarksApi, type Bookmark } from "@/lib/api";
import { readingPosition, type ReadingPosition } from "@/lib/readingPosition";

/** Where the reader is in the open document, and its bookmarks. */
interface PlaceState {
  documentId: string | null;
  position: ReadingPosition | null;
  bookmarks: Bookmark[];
  error: string | null;
  load: (documentId: string) => Promise<void>;
  setPosition: (p: ReadingPosition | null) => void;
  /** Add a bookmark here, or remove the one on this page. */
  toggle: () => Promise<void>;
  remove: (id: string) => Promise<void>;
  rename: (id: string, label: string) => Promise<void>;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const usePlace = create<PlaceState>()((set, get) => {
  const attempt = async (run: () => Promise<void>) => {
    set({ error: null });
    try {
      await run();
    } catch (e) {
      set({ error: errText(e) });
    }
  };
  return {
    documentId: null,
    position: null,
    bookmarks: [],
    error: null,
    load: async (documentId) => {
      set({ documentId, position: null, bookmarks: [] });
      await attempt(async () => {
        const bookmarks = await bookmarksApi.list(documentId);
        if (get().documentId === documentId) set({ bookmarks });
      });
    },
    setPosition: (position) => set({ position }),
    toggle: async () => {
      const { documentId, bookmarks } = get();
      const here = readingPosition(true) ?? get().position;
      if (!documentId || !here) return;
      const existing = bookmarks.find((b) => b.page_index === here.pageIndex);
      if (existing) return get().remove(existing.id);
      await attempt(async () => {
        const b = await bookmarksApi.add({
          document_id: documentId,
          page_index: here.pageIndex,
          zone_id: here.zoneId,
          y: here.y,
        });
        set((s) => ({ bookmarks: [...s.bookmarks, b].sort((a, c) => a.page_index - c.page_index) }));
      });
    },
    remove: (id) =>
      attempt(async () => {
        await bookmarksApi.remove(id);
        set((s) => ({ bookmarks: s.bookmarks.filter((b) => b.id !== id) }));
      }),
    rename: (id, label) =>
      attempt(async () => {
        const b = await bookmarksApi.rename(id, label);
        set((s) => ({ bookmarks: s.bookmarks.map((x) => (x.id === id ? b : x)) }));
      }),
  };
});

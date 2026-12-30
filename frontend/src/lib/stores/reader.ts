"use client";

import { create } from "zustand";

import { api, type BBox, type DocumentDetail, type PageInfo, type PageLayout, type ZoneBehavior } from "@/lib/api";
import { OFFLINE } from "@/lib/platform";
import { PHONE } from "@/lib/useMedia";

export type ViewMode = "page" | "reflow";
export type EditorTool = "select" | "draw" | "split";

interface ReaderState {
  doc: DocumentDetail | null;
  pages: PageInfo[];
  layouts: Record<number, PageLayout>;
  viewMode: ViewMode;
  zoom: number;
  /** Phones: the page fills the width; this is also the smallest zoom. */
  fitZoom: number | null;
  fitWidth: () => void;
  editMode: boolean;
  tool: EditorTool;
  selected: string[]; // zone ids, all on one page
  busy: boolean;
  error: string | null;
  /** Polite live-region message for screen readers after an edit. */
  announcement: string;

  open: (documentId: string) => Promise<void>;
  loadLayout: (pageIndex: number) => Promise<PageLayout>;
  loadAllLayouts: () => Promise<void>;
  setViewMode: (m: ViewMode) => void;
  setZoom: (z: number) => void;
  setEditMode: (on: boolean) => void;
  setTool: (t: EditorTool) => void;
  select: (zoneId: string, additive: boolean) => void;
  clearSelection: () => void;
  clearError: () => void;

  setBehavior: (zoneIds: string[], behavior: ZoneBehavior) => Promise<void>;
  moveZone: (zoneId: string, bbox: BBox) => Promise<void>;
  drawZone: (pageIndex: number, bbox: BBox) => Promise<void>;
  mergeSelected: () => Promise<void>;
  splitAt: (zoneId: string, wordId: string) => Promise<void>;
  deleteSelected: () => Promise<void>;
  reorder: (pageIndex: number, zoneIds: string[]) => Promise<void>;
}

function pageIndexOfZone(layouts: Record<number, PageLayout>, zoneId: string): number | null {
  for (const [idx, layout] of Object.entries(layouts)) {
    if (layout.zones.some((z) => z.id === zoneId)) return Number(idx);
  }
  return null;
}

export const useReader = create<ReaderState>()((set, get) => {
  /** Run an edit, reload the page it touched, and surface errors without throwing. */
  async function edit(pageIndex: number | null, run: () => Promise<unknown>, message: string) {
    if (pageIndex === null) return;
    set({ busy: true, error: null });
    try {
      await run();
      await get().loadLayout(pageIndex);
      set({ announcement: message });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      await get().loadLayout(pageIndex); // drop any optimistic state
    } finally {
      set({ busy: false });
    }
  }

  return {
    doc: null,
    pages: [],
    layouts: {},
    viewMode: "page",
    zoom: 1.25,
    fitZoom: null,
    fitWidth: () => {
      const { pages, zoom, fitZoom } = get();
      if (!OFFLINE || !pages.length) return;
      if (!window.matchMedia(PHONE).matches) return set({ fitZoom: null });
      // Rounded down so the page never ends up wider than the screen.
      const next = Math.floor(((window.innerWidth - 16) / Math.max(...pages.map((p) => p.width))) * 1000) / 1000;
      set({ fitZoom: next, zoom: fitZoom === null || zoom <= fitZoom ? next : Math.max(zoom, next) });
    },
    editMode: false,
    tool: "select",
    selected: [],
    busy: false,
    error: null,
    announcement: "",

    open: async (documentId) => {
      set({ doc: null, pages: [], layouts: {}, selected: [], error: null, fitZoom: null });
      try {
        const [doc, pages] = await Promise.all([api.document(documentId), api.pages(documentId)]);
        // A page that fits on a phone is too small to read: start in Reflow there.
        const phone = OFFLINE && window.matchMedia(PHONE).matches;
        set({ doc, pages, viewMode: doc.has_pdf && !phone ? "page" : "reflow" });
        get().fitWidth();
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    },

    loadLayout: async (pageIndex) => {
      const doc = get().doc;
      if (!doc) throw new Error("No document open");
      const layout = await api.layout(doc.id, pageIndex);
      set((s) => ({
        layouts: { ...s.layouts, [pageIndex]: layout },
        selected: s.selected.filter(
          (id) => layout.zones.some((z) => z.id === id) || pageIndexOfZone(s.layouts, id) !== pageIndex,
        ),
      }));
      return layout;
    },

    loadAllLayouts: async () => {
      const { pages, layouts, loadLayout } = get();
      await Promise.all(pages.filter((p) => !layouts[p.page_index]).map((p) => loadLayout(p.page_index)));
    },

    setViewMode: (viewMode) => set({ viewMode, editMode: viewMode === "page" && get().editMode }),
    setZoom: (zoom) => {
      const fit = get().fitZoom;
      if (fit !== null && zoom <= fit) return set({ zoom: fit });
      set({ zoom: Math.min(3, Math.max(fit ?? 0.5, Math.round(zoom * 100) / 100)) });
    },
    setEditMode: (editMode) => set({ editMode, tool: "select", selected: [] }),
    setTool: (tool) => set({ tool }),
    select: (zoneId, additive) =>
      set((s) => {
        if (!additive) return { selected: [zoneId] };
        // Multi-select only within one page (merge requires it).
        const page = pageIndexOfZone(s.layouts, zoneId);
        const samePage = s.selected.filter((id) => pageIndexOfZone(s.layouts, id) === page);
        return {
          selected: samePage.includes(zoneId)
            ? samePage.filter((id) => id !== zoneId)
            : [...samePage, zoneId],
        };
      }),
    clearSelection: () => set({ selected: [] }),
    clearError: () => set({ error: null }),

    setBehavior: (zoneIds, behavior) =>
      edit(
        zoneIds.length ? pageIndexOfZone(get().layouts, zoneIds[0]) : null,
        () => Promise.all(zoneIds.map((id) => api.updateZone(id, { behavior }))),
        `Zone set to ${behavior.replace("_", " ").toLowerCase()}`,
      ),

    moveZone: (zoneId, bbox) =>
      edit(pageIndexOfZone(get().layouts, zoneId), () => api.updateZone(zoneId, { bbox }), "Zone resized"),

    drawZone: (pageIndex, bbox) => {
      const pageId = get().layouts[pageIndex]?.page.id;
      return edit(
        pageIndex,
        async () => {
          if (!pageId) return;
          const z = await api.createZone(pageId, bbox);
          set({ selected: [z.id], tool: "select" });
        },
        "New zone created",
      );
    },

    mergeSelected: () => {
      const ids = get().selected;
      return edit(
        ids.length > 1 ? pageIndexOfZone(get().layouts, ids[0]) : null,
        async () => {
          const z = await api.mergeZones(ids);
          set({ selected: [z.id] });
        },
        `${ids.length} zones merged`,
      );
    },

    splitAt: (zoneId, wordId) =>
      edit(
        pageIndexOfZone(get().layouts, zoneId),
        async () => {
          const [, second] = await api.splitZone(zoneId, wordId);
          set({ selected: [second.id], tool: "select" });
        },
        "Zone split in two",
      ),

    deleteSelected: () => {
      const ids = get().selected;
      return edit(
        ids.length ? pageIndexOfZone(get().layouts, ids[0]) : null,
        async () => {
          await Promise.all(ids.map((id) => api.deleteZone(id)));
          set({ selected: [] });
        },
        ids.length === 1 ? "Zone deleted" : `${ids.length} zones deleted`,
      );
    },

    reorder: (pageIndex, zoneIds) => {
      const layout = get().layouts[pageIndex];
      if (layout) {
        // Optimistic: show the new order immediately.
        const byId = new Map(layout.zones.map((z) => [z.id, z]));
        set((s) => ({
          layouts: {
            ...s.layouts,
            [pageIndex]: { ...layout, zones: zoneIds.map((id) => byId.get(id)!).filter(Boolean) },
          },
        }));
      }
      return edit(
        pageIndex,
        () => api.reorderZones(layout?.page.id ?? "", zoneIds),
        "Reading order updated",
      );
    },
  };
});

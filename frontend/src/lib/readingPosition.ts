import { useReader } from "@/lib/stores/reader";
import { useTts } from "@/lib/stores/tts";

export interface ReadingPosition {
  /** 0–1 through the whole document. */
  fraction: number;
  pageIndex: number;
  /** The zone being read, when known. */
  zoneId: string | null;
  /** 0–1 down the page (page view only). */
  y: number | null;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const scroller = () => document.getElementById("main");

/**
 * Where the reader is. While a word is being spoken, that word; otherwise a line that slides
 * from the top of the window (start of the document) to its bottom (end), so scrolling all
 * the way always reaches exactly 0 and 100%.
 */
export function readingPosition(followVoice: boolean): ReadingPosition | null {
  const main = scroller();
  const { pages, layouts, viewMode } = useReader.getState();
  if (!main || !pages.length) return null;
  const voice = followVoice ? useTts.getState() : null;
  const box = main.getBoundingClientRect();
  const max = main.scrollHeight - main.clientHeight;
  const scrolled = max > 1 ? clamp(main.scrollTop / max) : 1;
  const line = box.top + scrolled * main.clientHeight;

  if (viewMode === "page") {
    const total = pages.reduce((n, p) => n + p.height, 0) || 1;
    const before = (index: number) => pages.reduce((n, p) => (p.page_index < index ? n + p.height : n), 0);
    if (voice?.wordId) {
      for (const p of pages) {
        const zone = layouts[p.page_index]?.zones.find((z) => z.id === voice.zoneId);
        const word = zone?.words.find((w) => w.id === voice.wordId);
        if (!zone || !word || word.y1 === null) continue;
        const y = clamp(word.y1 / p.height);
        return { fraction: clamp((before(p.page_index) + y * p.height) / total), pageIndex: p.page_index, zoneId: zone.id, y };
      }
    }
    let current = pages[0];
    let y = 0;
    for (const p of pages) {
      const r = main.querySelector(`[data-page-index="${p.page_index}"]`)?.getBoundingClientRect();
      if (!r || r.top > line) break;
      current = p;
      y = clamp((line - r.top) / r.height);
    }
    // The longest text at that height (not a margin label beside it), else the next one below.
    const at = y * current.height;
    const zones = layouts[current.page_index]?.zones.filter((z) => z.behavior !== "IGNORE" && z.y0 !== null && z.y1! >= at) ?? [];
    const zone =
      zones.filter((z) => z.y0! <= at).sort((a, b) => b.words.length - a.words.length)[0] ??
      zones.sort((a, b) => a.y0! - b.y0!)[0];
    return {
      fraction: clamp((before(current.page_index) + at) / total),
      pageIndex: current.page_index,
      zoneId: zone?.id ?? null,
      y,
    };
  }

  const blocks = [...main.querySelectorAll<HTMLElement>("article [data-zone-id]")];
  if (!blocks.length) return null;
  const word = voice?.wordId ? main.querySelector(`[data-word-id="${voice.wordId}"]`) : null;
  const at = word ? word.getBoundingClientRect().bottom : line;
  const top = blocks[0].getBoundingClientRect().top;
  const bottom = blocks[blocks.length - 1].getBoundingClientRect().bottom;
  let i = blocks.findIndex((b) => b.getBoundingClientRect().bottom >= at);
  if (i < 0) i = blocks.length - 1;
  return {
    fraction: clamp((at - top) / Math.max(bottom - top, 1)),
    pageIndex: Number(blocks[i].dataset.zonePage ?? 0),
    zoneId: blocks[i].dataset.zoneId ?? null,
    y: null,
  };
}

/** Scroll the open document to a place (bookmark, or the same page of a translation). */
export async function goToPlace(place: { pageIndex: number; zoneId?: string | null; y?: number | null }) {
  const reader = useReader.getState();
  const main = scroller();
  const page = reader.pages.find((p) => p.page_index === place.pageIndex) ?? reader.pages.at(-1);
  if (!main || !page) return;
  if (reader.viewMode === "reflow") await reader.loadAllLayouts();
  else if (!reader.layouts[page.page_index]) await reader.loadLayout(page.page_index);
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);

  // A page alone goes to the top of the window. An exact place goes back to the reading line
  // (see readingPosition), so it shows where it was and the progress reads the same.
  const offset = (el: Element) => el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
  const toLine = (at: number) => main.scrollTo({ top: (at * (main.scrollHeight - main.clientHeight)) / main.scrollHeight });
  const toTop = (at: number) => main.scrollTo({ top: Math.max(0, at - 24) });
  if (reader.viewMode === "page") {
    const el = main.querySelector<HTMLElement>(`[data-page-index="${page.page_index}"]`);
    if (!el) return;
    const zone = useReader.getState().layouts[page.page_index]?.zones.find((z) => z.id === place.zoneId);
    const y = place.y ?? (zone?.y0 != null ? zone.y0 / page.height : null);
    if (y === null) toTop(offset(el));
    else toLine(offset(el) + y * el.offsetHeight);
  } else {
    const exact = place.zoneId ? main.querySelector(`[data-zone-id="${place.zoneId}"]`) : null;
    const el = exact ?? main.querySelector(`[data-zone-page="${page.page_index}"]`);
    if (el) (exact ? toLine : toTop)(offset(el));
  }
}

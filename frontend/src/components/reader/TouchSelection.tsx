"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { bboxOf } from "@/lib/api";
import { indexWords, pageWords, useAnnotations } from "@/lib/stores/annotations";
import { useReader } from "@/lib/stores/reader";
import { readAloud } from "@/lib/tts/controller";

const HOLD_MS = 380;
/** Moving more than this before the hold ends means the person is scrolling. */
const SLOP = 10;
/** Dragging this close to the top or bottom scrolls (less on a phone held sideways). */
const EDGE = 70;

/** The word under a screen point, in Page or Reflow. `reach` = how far a finger may miss (px). */
function wordAt(x: number, y: number, reach: number): string | null {
  const under = (px: number, py: number) => {
    for (const el of document.elementsFromPoint(px, py)) {
      const id = (el as HTMLElement).dataset?.wordId;
      if (id) return id;
    }
    return null;
  };
  const page = document
    .elementsFromPoint(x, y)
    .map((el) => el.closest<HTMLElement>("[data-page-index]"))
    .find(Boolean);
  if (page) {
    const { layouts } = useReader.getState();
    const layout = layouts[Number(page.dataset.pageIndex)];
    if (!layout) return null;
    const r = page.getBoundingClientRect();
    const scale = r.width / layout.page.width;
    let best: string | null = null;
    let bestD = reach;
    for (const { word } of pageWords(layout)) {
      const b = bboxOf(word);
      if (!b) continue;
      const dx = Math.max(r.left + b[0] * scale - x, 0, x - r.left - b[2] * scale);
      const dy = Math.max(r.top + b[1] * scale - y, 0, y - r.top - b[3] * scale);
      const d = Math.hypot(dx, dy * 2); // the line matters more than the column
      if (d < bestD) [best, bestD] = [word.id, d];
    }
    return best;
  }
  const direct = under(x, y);
  if (direct) return direct;
  for (let d = 12; d <= reach; d += 12) {
    const near = under(x - d, y) ?? under(x + d, y) ?? (d <= 24 ? (under(x, y - d) ?? under(x, y + d)) : null);
    if (near) return near;
  }
  return null;
}

/** Select every word between two words of one page. Words of other pages are ignored. */
function selectBetween(a: string, b: string) {
  const { layouts, viewMode } = useReader.getState();
  const idx = indexWords(layouts);
  const page = idx.get(a)?.pageIndex;
  if (page === undefined || idx.get(b)?.pageIndex !== page) return;
  const ids = pageWords(layouts[page])
    .filter((r) => viewMode === "page" || r.zone.behavior !== "IGNORE")
    .map((r) => r.word.id);
  const [i, j] = [ids.indexOf(a), ids.indexOf(b)];
  if (i < 0 || j < 0) return;
  const wordIds = ids.slice(Math.min(i, j), Math.max(i, j) + 1);
  const now = useAnnotations.getState().selection?.wordIds;
  if (now && now.length === wordIds.length && now[0] === wordIds[0]) return;
  useAnnotations.getState().setSelection({ pageIndex: page, wordIds });
}

interface Grip {
  /** The end of the selection that stays put. */
  anchor: string;
  /** From the finger to the point being tested (handles sit below the text). */
  dx: number;
  dy: number;
  x: number;
  y: number;
  /** Holding still near an edge must not scroll. */
  moved?: boolean;
}

/**
 * Selecting text with a finger, in Page and Reflow. Swiping scrolls as usual; holding a word
 * selects it, dragging on extends the selection, and two handles adjust it afterwards.
 * Near the top or bottom edge the text scrolls by itself.
 */
export function TouchSelection() {
  const selection = useAnnotations((s) => s.selection);
  const selecting = useAnnotations((s) => s.selecting);
  const zoom = useReader((s) => s.zoom);
  const viewMode = useReader((s) => s.viewMode);
  const root = useRef<HTMLDivElement>(null);
  const [byTouch, setByTouch] = useState(false);
  const [ends, setEnds] = useState<{ x: number; y: number }[] | null>(null);

  useEffect(() => {
    const main = root.current?.closest("main");
    if (!main) return;
    let timer = 0;
    let frame = 0;
    let from: { x: number; y: number } | null = null;
    let grip: Grip | null = null;

    const extend = () => {
      if (!grip) return;
      const id = wordAt(grip.x + grip.dx, grip.y + grip.dy, 400);
      if (id) selectBetween(grip.anchor, id);
    };
    const autoScroll = () => {
      if (!grip) return;
      const r = main.getBoundingClientRect();
      const y = grip.y;
      const edge = Math.min(EDGE, r.height * 0.15);
      const by = y < r.top + edge ? y - r.top - edge : y > r.bottom - edge ? y - r.bottom + edge : 0;
      if (by && grip.moved) {
        main.scrollTop += by / 6;
        extend();
      }
      frame = requestAnimationFrame(autoScroll);
    };
    const begin = (g: Grip) => {
      grip = g;
      setByTouch(true);
      useAnnotations.setState({ selecting: true });
      frame = requestAnimationFrame(autoScroll);
    };
    const finish = () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      from = null;
      if (!grip) return;
      grip = null;
      useAnnotations.setState({ selecting: false });
    };

    const onStart = (e: TouchEvent) => {
      finish();
      const { placeTool, selection: sel } = useAnnotations.getState();
      if (e.touches.length > 1 || placeTool || useReader.getState().editMode) return;
      const { clientX: x, clientY: y } = e.touches[0];
      const target = e.target as HTMLElement;
      const handle = target.closest<HTMLElement>("[data-sel-handle]");
      if (handle && sel) {
        e.preventDefault();
        const start = handle.dataset.selHandle === "start";
        const r = document.querySelector(start ? "[data-sel-start]" : "[data-sel-end]")?.getBoundingClientRect();
        if (!r) return;
        const [px, py] = [start ? r.left + 2 : r.right - 2, (r.top + r.bottom) / 2];
        begin({ anchor: start ? sel.wordIds.at(-1)! : sel.wordIds[0], dx: px - x, dy: py - y, x, y });
        return;
      }
      if (!target.closest("article, [data-page-index]") || target.closest("button, a, input, textarea, select")) return;
      from = { x, y };
      timer = window.setTimeout(() => {
        const id = wordAt(x, y, 24);
        if (!id) return;
        readAloud.pause();
        useAnnotations.getState().openMarkMenu(null);
        begin({ anchor: id, dx: 0, dy: 0, x, y });
        selectBetween(id, id);
        navigator.vibrate?.(10);
      }, HOLD_MS);
    };
    const onMove = (e: TouchEvent) => {
      const { clientX: x, clientY: y } = e.touches[0];
      if (grip) {
        e.preventDefault(); // selecting, not scrolling
        grip.moved ||= Math.hypot(x - grip.x, y - grip.y) > SLOP;
        if (!grip.moved) return;
        grip.x = x;
        grip.y = y;
        extend();
      } else if (from && Math.hypot(x - from.x, y - from.y) > SLOP) {
        window.clearTimeout(timer);
        from = null;
      }
    };
    const onEnd = (e: TouchEvent) => {
      if (grip) e.preventDefault(); // no click after a selection
      finish();
    };
    // Holding would also open the phone's own menu over the text.
    const onMenu = (e: Event) => {
      if (from || grip) e.preventDefault();
    };

    main.addEventListener("touchstart", onStart, { passive: false });
    main.addEventListener("touchmove", onMove, { passive: false });
    main.addEventListener("touchend", onEnd, { passive: false });
    main.addEventListener("touchcancel", finish);
    main.addEventListener("contextmenu", onMenu);
    return () => {
      finish();
      main.removeEventListener("touchstart", onStart);
      main.removeEventListener("touchmove", onMove);
      main.removeEventListener("touchend", onEnd);
      main.removeEventListener("touchcancel", finish);
      main.removeEventListener("contextmenu", onMenu);
    };
  }, []);

  useEffect(() => {
    if (!selection) setByTouch(false);
  }, [selection]);

  // Handles live inside the scrolling area, so they move with the text.
  useLayoutEffect(() => {
    if (!selection || !byTouch) return setEnds(null);
    const measure = () => {
      const main = root.current?.closest("main");
      const a = document.querySelector("[data-sel-start]")?.getBoundingClientRect();
      const b = document.querySelector("[data-sel-end]")?.getBoundingClientRect();
      if (!main || !a || !b) return setEnds(null);
      const m = main.getBoundingClientRect();
      const [ox, oy] = [main.scrollLeft - m.left, main.scrollTop - m.top];
      setEnds([
        { x: a.left + ox, y: a.bottom + oy },
        { x: b.right + ox, y: b.bottom + oy },
      ]);
    };
    const id = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("resize", measure);
    };
  }, [selection, byTouch, zoom, viewMode]);

  return (
    <div ref={root} aria-hidden="true">
      {ends?.map((p, i) => (
        <div
          key={i}
          data-sel-handle={i ? "end" : "start"}
          className={`absolute z-10 grid size-11 touch-none justify-items-center ${selecting ? "opacity-60" : ""}`}
          style={{ left: p.x - 22, top: p.y - 4 }}
        >
          <span className="h-2 w-0.5 bg-accent" />
          <span className="-mt-7 size-5 rounded-full bg-accent shadow ring-2 ring-white" />
        </div>
      ))}
    </div>
  );
}

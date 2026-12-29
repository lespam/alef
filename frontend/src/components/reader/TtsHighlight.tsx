"use client";

import { useEffect, useMemo, useRef, type PointerEvent } from "react";

import { bboxOf, type BBox, type PageLayout, type Word } from "@/lib/api";
import { openMarksAt, pageWords, useAnnotations } from "@/lib/stores/annotations";
import { usePreferences } from "@/lib/stores/preferences";
import { useTts } from "@/lib/stores/tts";
import { readAloud } from "@/lib/tts/controller";

export function union(boxes: BBox[]): BBox {
  return [
    Math.min(...boxes.map((b) => b[0])),
    Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])),
    Math.max(...boxes.map((b) => b[3])),
  ];
}

const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Keep the active word on screen without jumping when it is already visible. */
export function followIntoView(el: Element | null) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  const margin = 120;
  if (r.top < margin || r.bottom > window.innerHeight - margin) {
    el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }
}

/** One rect per visual line of the given words (PDF space). */
export function lineRects(words: { word: Word; zoneId: string }[]): BBox[] {
  const lines = new Map<string, BBox[]>();
  for (const { word, zoneId } of words) {
    const b = bboxOf(word);
    if (!b) continue;
    const key = `${zoneId}:${word.line_index}`;
    lines.set(key, [...(lines.get(key) ?? []), b]);
  }
  return [...lines.values()].map(union);
}

/**
 * Interaction + dual-color TTS highlight over a PDF page, in PDF point space.
 * - Click a word: read aloud from there (preference "click to read"); click a marked word:
 *   mark menu (edit, recolor, read, delete).  - Drag across words: select them (annotation pill).
 * - With a placement tool active (sticky, text box, voice): click drops the note.
 * `mix-blend-mode: multiply` keeps the page ink readable under the colors.
 */
export function TtsHighlight({ layout }: { layout: PageLayout }) {
  const zoneId = useTts((s) => (layout.zones.some((z) => z.id === s.zoneId) ? s.zoneId : null));
  const wordId = useTts((s) => (zoneId ? s.wordId : null));
  const sentence = useTts((s) => (zoneId ? s.sentence : null));
  const svgRef = useRef<SVGSVGElement>(null);
  const wordRef = useRef<SVGRectElement>(null);
  const { width, height } = layout.page;

  const zone = zoneId ? layout.zones.find((z) => z.id === zoneId) : undefined;
  const sentenceRects = useMemo(() => {
    if (!zone || sentence === null) return [];
    const byLine = new Map<number, BBox[]>();
    for (const w of zone.words) {
      const b = bboxOf(w);
      if (!b || w.sentence_index !== sentence) continue;
      byLine.set(w.line_index, [...(byLine.get(w.line_index) ?? []), b]);
    }
    return [...byLine.values()].map(union);
  }, [zone, sentence]);
  const word = zone?.words.find((w) => w.id === wordId);
  const wordBox = word ? bboxOf(word) : null;

  useEffect(() => {
    if (wordBox) followIntoView(wordRef.current);
  }, [wordId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- selection & placement
  const pageIndex = layout.page.page_index;
  const ordered = useMemo(() => pageWords(layout), [layout]);
  const selection = useAnnotations((s) => (s.selection?.pageIndex === pageIndex ? s.selection : null));
  const placeTool = useAnnotations((s) => s.placeTool);
  const drag = useRef<{ start: number; end: number; moved: boolean; x: number; y: number } | null>(null);

  const toPage = (e: PointerEvent) => {
    const ctm = svgRef.current?.getScreenCTM();
    return ctm ? new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse()) : null;
  };
  const hit = (e: PointerEvent): number => {
    const p = toPage(e);
    if (!p) return -1;
    return ordered.findIndex(({ word }) => {
      const b = bboxOf(word);
      return b !== null && p.x >= b[0] - 1.5 && p.x <= b[2] + 1.5 && p.y >= b[1] - 1.5 && p.y <= b[3] + 1.5;
    });
  };
  const select = (a: number, b: number) => {
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    useAnnotations.getState().setSelection({
      pageIndex,
      wordIds: ordered.slice(lo, hi + 1).map((r) => r.word.id),
    });
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if (placeTool) {
      const p = toPage(e);
      if (p) void useAnnotations.getState().place(pageIndex, [Math.round(p.x), Math.round(p.y)]);
      return;
    }
    const i = hit(e);
    useAnnotations.getState().setSelection(null);
    if (i < 0) return;
    e.preventDefault(); // no native text selection / focus jump
    svgRef.current?.setPointerCapture(e.pointerId);
    drag.current = { start: i, end: i, moved: false, x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const i = hit(e);
    // A short drag inside one word selects that word.
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) {
      d.moved = true;
      select(d.start, i < 0 ? d.end : i);
    }
    if (i < 0 || i === d.end) return;
    d.end = i;
    d.moved = true;
    select(d.start, d.end);
  };
  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) {
      const { zone, word } = ordered[d.start];
      if (openMarksAt(zone.id, word.id, e.clientX, e.clientY)) return;
      if (usePreferences.getState().clickToRead) void readAloud.start(zone.id, word.id);
    }
  };

  const selRects = useMemo(() => {
    if (!selection) return [];
    const ids = new Set(selection.wordIds);
    return lineRects(ordered.filter((r) => ids.has(r.word.id)).map((r) => ({ word: r.word, zoneId: r.zone.id })));
  }, [selection, ordered]);

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${width} ${height}`}
      className={`absolute inset-0 h-full w-full touch-none mix-blend-multiply ${placeTool ? "cursor-crosshair" : "cursor-text"}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={(e) => {
        // Double-click selects one word (the first click started reading: pause it).
        const i = hit(e as unknown as PointerEvent);
        if (i < 0 || placeTool) return;
        readAloud.pause();
        select(i, i);
      }}
      aria-hidden="true"
    >
      {selRects.map((b, i) => (
        <rect
          key={`sel${i}`}
          data-sel-end={i === selRects.length - 1 ? "" : undefined}
          x={b[0] - 1}
          y={b[1] - 1}
          width={b[2] - b[0] + 2}
          height={b[3] - b[1] + 2}
          fill="var(--selection-on-page)"
        />
      ))}
      {sentenceRects.map((b, i) => (
        <rect key={i} x={b[0] - 1} y={b[1] - 1} width={b[2] - b[0] + 2} height={b[3] - b[1] + 2} rx={2} fill="var(--tts-sentence-on-page)" />
      ))}
      {wordBox && (
        <rect
          ref={wordRef}
          x={wordBox[0] - 1.5}
          y={wordBox[1] - 1}
          width={wordBox[2] - wordBox[0] + 3}
          height={wordBox[3] - wordBox[1] + 2}
          rx={3}
          fill="var(--tts-word-on-page)"
        />
      )}
    </svg>
  );
}

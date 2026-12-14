"use client";

import { useEffect, useMemo, useRef, type MouseEvent } from "react";

import { bboxOf, type BBox, type PageLayout } from "@/lib/api";
import { useTts } from "@/lib/stores/tts";
import { readAloud } from "@/lib/tts/controller";

function union(boxes: BBox[]): BBox {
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

/**
 * Dual-color TTS highlight over a PDF page (sentence wash + active-word pill), in PDF
 * point space. `mix-blend-mode: multiply` keeps the page ink readable under the pill.
 * Clicking a word starts reading from that word.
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

  const onClick = (e: MouseEvent<SVGSVGElement>) => {
    const ctm = svgRef.current?.getScreenCTM();
    if (!ctm) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    for (const z of layout.zones) {
      for (const w of z.words) {
        const b = bboxOf(w);
        if (b && p.x >= b[0] - 1 && p.x <= b[2] + 1 && p.y >= b[1] - 1 && p.y <= b[3] + 1) {
          void readAloud.start(z.id, w.id);
          return;
        }
      }
    }
  };

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${width} ${height}`}
      className="absolute inset-0 h-full w-full cursor-text mix-blend-multiply"
      onClick={onClick}
      aria-hidden="true"
    >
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

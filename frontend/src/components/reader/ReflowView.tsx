"use client";

import { Fragment, memo, useEffect, useMemo, useRef, type CSSProperties } from "react";

import { BionicText } from "@/components/BionicText";
import type { Annotation, Zone } from "@/lib/api";
import { indexWords, openMarksAt, useAnnotations } from "@/lib/stores/annotations";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";
import { useTts } from "@/lib/stores/tts";
import { readAloud } from "@/lib/tts/controller";

import { useFootnoteNumbers, usePaletteColor } from "./AnnotationLayer";
import { followIntoView } from "./TtsHighlight";

interface WordMarks {
  highlight?: string; // css color
  circle?: string;
  strike?: boolean;
  noted?: boolean;
  /** Footnote / question markers to render after this word. */
  after?: Annotation[];
}

/** Per-word annotation styling for one zone. */
function useZoneMarks(zone: Zone): Map<string, WordMarks> {
  const items = useAnnotations((s) => s.items);
  const color = usePaletteColor();
  return useMemo(() => {
    const ids = new Set(zone.words.map((w) => w.id));
    const out = new Map<string, WordMarks>();
    const get = (id: string) => out.get(id) ?? (out.set(id, {}), out.get(id)!);
    for (const a of items) {
      const hits = a.anchor.word_ids.filter((id) => ids.has(id));
      if (!hits.length) continue;
      for (const id of hits) {
        const m = get(id);
        if (a.type === "highlight") m.highlight = color(a.color_key)?.color;
        else if (a.type === "circle") m.circle = color(a.color_key)?.color;
        else if (a.type === "strike") m.strike = true;
        else if (a.type === "footnote" || a.type === "bubble_note") m.noted = true;
      }
      if ((a.type === "footnote" || a.type === "bubble_note") && ids.has(a.anchor.word_ids.at(-1)!)) {
        const m = get(a.anchor.word_ids.at(-1)!);
        m.after = [...(m.after ?? []), a];
      }
    }
    return out;
  }, [items, zone, color]);
}

function NoteMarker({ a }: { a: Annotation }) {
  const openEditor = useAnnotations((s) => s.openEditor);
  const numbers = useFootnoteNumbers();
  const isFootnote = a.type === "footnote";
  const label = isFootnote ? `Footnote ${numbers.get(a.id)}` : `Question: ${String(a.body.prompt ?? "")}`;
  return (
    <button
      type="button"
      data-annotation-id={a.id}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        openEditor(a.id);
      }}
      className="mx-0.5 inline-grid min-w-[1.3em] place-items-center rounded bg-accent px-1 align-super font-ui text-[0.6em] font-semibold leading-[1.4] text-accent-ink"
    >
      {isFootnote ? numbers.get(a.id) : "?"}
    </button>
  );
}

/** Words as spans so the TTS highlight can target them; only the active zone re-renders. */
const ZoneWords = memo(function ZoneWords({ zone, bionic }: { zone: Zone; bionic: boolean }) {
  const wordId = useTts((s) => (s.zoneId === zone.id ? s.wordId : null));
  const sentence = useTts((s) => (s.zoneId === zone.id ? s.sentence : null));
  const activeRef = useRef<HTMLSpanElement>(null);
  const marks = useZoneMarks(zone);
  const selected = useAnnotations((s) => s.selection?.wordIds);
  const selSet = useMemo(() => {
    const own = selected?.filter((id) => zone.words.some((w) => w.id === id));
    return own?.length ? new Set(own) : null;
  }, [selected, zone]);
  const selStart = selected?.[0];
  const selEnd = selected?.at(-1);

  useEffect(() => {
    if (wordId) followIntoView(activeRef.current);
  }, [wordId]);

  if (!zone.words.length) return <>{bionic ? <BionicText text={zone.text} /> : zone.text}</>;
  return (
    <>
      {zone.words.map((w, i) => {
        const inSentence = sentence !== null && w.sentence_index === sentence;
        const active = w.id === wordId;
        const nextInSentence = inSentence && zone.words[i + 1]?.sentence_index === sentence;
        const m = marks.get(w.id);
        const next = zone.words[i + 1];
        const isSel = selSet?.has(w.id) ?? false;
        const nextSel = isSel && next ? selSet!.has(next.id) : false;
        const nextHl = m?.highlight && next ? marks.get(next.id)?.highlight === m.highlight : false;
        const style: CSSProperties = {};
        if (m?.highlight && !active) style.background = m.highlight;
        if (m?.circle) style.boxShadow = `0 0 0 2px ${m.circle}`;
        return (
          <Fragment key={w.id}>
            <span
              ref={active ? activeRef : undefined}
              data-word-id={w.id}
              data-sel-start={w.id === selStart ? "" : undefined}
              data-sel-end={w.id === selEnd ? "" : undefined}
              onClick={(e) => {
                if (window.getSelection()?.isCollapsed === false) return; // finishing a drag-select
                if (useAnnotations.getState().selection) return; // a tap that only clears the selection
                if (openMarksAt(zone.id, w.id, e.clientX, e.clientY)) return;
                if (usePreferences.getState().clickToRead) void readAloud.start(zone.id, w.id);
              }}
              style={style}
              className={`cursor-text ${m?.highlight && !active ? "" : "rounded-[0.25em]"} ${
                active
                  ? "bg-tts-word text-tts-word-ink"
                  : isSel
                    ? "bg-selection"
                    : m?.highlight
                      ? "text-tts-word-ink"
                      : inSentence
                        ? "bg-tts-sentence"
                        : ""
              } ${m?.strike ? "line-through decoration-annot-strike decoration-2" : ""} ${
                m?.noted && !m.strike ? "underline decoration-accent decoration-dotted underline-offset-4" : ""
              }`}
            >
              {bionic ? <BionicText text={w.text} /> : w.text}
            </span>
            {m?.after?.map((a) => <NoteMarker key={a.id} a={a} />)}
            {i < zone.words.length - 1 && (
              <span
                className={nextSel ? "bg-selection" : nextHl ? undefined : nextInSentence ? "bg-tts-sentence" : undefined}
                style={nextHl && !nextSel ? { background: m!.highlight } : undefined}
              >
                {" "}
              </span>
            )}
          </Fragment>
        );
      })}
    </>
  );
});

function ZoneBlock({ zone }: { zone: Zone }) {
  const bionic = usePreferences((s) => s.bionic);
  const body = <ZoneWords zone={zone} bionic={bionic} />;
  const silent = zone.behavior === "SILENT";
  const common = `mb-[0.9em] ${silent ? "border-l-4 border-dashed border-zone-silent pl-3" : ""}`;
  const title = silent ? "Silent zone: not read aloud" : undefined;

  switch (zone.kind) {
    case "heading": {
      const level = Math.min(Math.max(zone.heading_level ?? 2, 1), 6);
      const Tag = `h${level}` as "h1";
      const size = [1.75, 1.45, 1.25, 1.1, 1.05, 1][level - 1];
      return (
        <Tag className={`${common} font-semibold`} style={{ fontSize: `${size}em`, lineHeight: 1.25 }} title={title}>
          {body}
        </Tag>
      );
    }
    case "list_item":
      return (
        <p className={`${common} pl-6 -indent-4`} title={title}>
          <span aria-hidden="true">•&nbsp;&nbsp;</span>
          {body}
        </p>
      );
    case "code":
    case "table":
    case "equation":
      return (
        <pre
          className={`${common} overflow-x-auto whitespace-pre-wrap rounded-md bg-panel p-3 font-mono text-[0.85em]`}
          title={title}
        >
          {zone.kind === "table" ? zone.text : body}
        </pre>
      );
    case "figure":
      return zone.text ? (
        <figure className={`${common} italic text-ink-muted`} title={title}>
          {body}
        </figure>
      ) : null;
    default:
      return (
        <p className={common} title={title}>
          {body}
        </p>
      );
  }
}

/** Clean, single-column view of all zones in reading order (IGNORE zones omitted). */
export function ReflowView() {
  const pages = useReader((s) => s.pages);
  const layouts = useReader((s) => s.layouts);
  const loadAllLayouts = useReader((s) => s.loadAllLayouts);

  useEffect(() => {
    void loadAllLayouts().catch(() => undefined);
  }, [loadAllLayouts, pages]);

  const zones = pages
    .flatMap((p) => layouts[p.page_index]?.zones ?? [])
    .filter((z) => z.behavior !== "IGNORE")
    .sort((a, b) => a.order_index - b.order_index);
  const pageOf = new Map(pages.map((p) => [p.id, p.page_index]));
  const loading = pages.some((p) => !layouts[p.page_index]);
  const setSelection = useAnnotations((s) => s.setSelection);

  /** Touch selects with TouchSelection, not with the native text selection. */
  const touch = useRef(false);

  /** Map the native text selection to word ids (first page of the selection only). */
  const captureSelection = () => {
    if (touch.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      if (useAnnotations.getState().selection) setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const spans = [...document.querySelectorAll<HTMLElement>("article [data-word-id]")].filter((el) =>
      range.intersectsNode(el),
    );
    if (!spans.length) return;
    const idx = indexWords(useReader.getState().layouts);
    const ids = spans.map((el) => el.dataset.wordId!);
    const page = idx.get(ids[0])?.pageIndex;
    if (page === undefined) return;
    setSelection({ pageIndex: page, wordIds: ids.filter((id) => idx.get(id)?.pageIndex === page) });
  };

  return (
    <article
      className="reading-surface mx-auto min-h-full pointer-coarse:select-none px-8 pb-32 pt-12"
      aria-busy={loading}
      onPointerDown={(e) => {
        touch.current = e.pointerType !== "mouse";
      }}
      onClick={() => touch.current && useAnnotations.getState().selection && setSelection(null)}
      onMouseUp={captureSelection}
      onKeyUp={(e) => e.shiftKey && captureSelection()}
    >
      {zones.map((z) => (
        <div key={z.id} data-zone-id={z.id} data-zone-page={pageOf.get(z.page_id)}>
          <ZoneBlock zone={z} />
        </div>
      ))}
      {loading && <p className="text-ink-muted">Loading text…</p>}
      {!loading && zones.length === 0 && <p className="text-ink-muted">This document has no readable text yet.</p>}
    </article>
  );
}

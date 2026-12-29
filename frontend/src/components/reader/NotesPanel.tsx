"use client";

import { useMemo, useState } from "react";

import { BookmarkItem } from "@/components/bookmarks/BookmarkItem";
import { annotationsApi, type Annotation, type AnnotationType, type StudyOutline } from "@/lib/api";
import { annotationLabel, indexWords, useAnnotations, wordRanges } from "@/lib/stores/annotations";
import { goToPlace } from "@/lib/readingPosition";
import { usePlace } from "@/lib/stores/place";
import { OFFLINE } from "@/lib/platform";
import { useLocked } from "@/lib/stores/profile";
import { useReader } from "@/lib/stores/reader";
import { readAloud } from "@/lib/tts/controller";
import { NOTE_COLORS } from "@/lib/theme";

import { usePaletteColor } from "./AnnotationLayer";

type Filter = "all" | "marks" | "notes" | "questions" | "voice";
const FILTERS: { id: Filter; label: string; types: AnnotationType[] }[] = [
  { id: "all", label: "All", types: [] },
  { id: "marks", label: "Highlights", types: ["highlight", "circle", "strike"] },
  { id: "notes", label: "Notes", types: ["sticky_note", "text_box", "footnote"] },
  { id: "questions", label: "Questions", types: ["bubble_note"] },
  { id: "voice", label: "Voice", types: ["voice_note"] },
];

const btn = "rounded-md px-2.5 py-1.5 text-sm";

function summary(a: Annotation): string {
  const text = String(a.body.text ?? a.body.note ?? a.body.prompt ?? a.body.transcript ?? "");
  if (a.quoted_text) return a.quoted_text;
  if (text) return text;
  if (a.type === "voice_note") return a.has_audio ? `${Math.round(Number(a.body.duration_s ?? 0))} s recording` : "Not recorded yet";
  return "(empty)";
}

/** Scroll the annotation into view and open its editor. */
function reveal(a: Annotation) {
  const { viewMode } = useReader.getState();
  const target =
    (a.anchor.word_ids[0] && viewMode === "reflow"
      ? document.querySelector(`[data-word-id="${a.anchor.word_ids[0]}"]`)
      : document.querySelector(`[data-annotation-id="${a.id}"]`)) ??
    document.querySelector(`[data-page-index="${a.page_index}"]`);
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  // Let the scroll settle so the popover anchors to the marker's final position.
  window.setTimeout(() => useAnnotations.getState().openEditor(a.id), reduce ? 0 : 350);
}

function download(name: string, data: string | Blob) {
  const blob = typeof data === "string" ? new Blob([data], { type: "text/markdown;charset=utf-8" }) : data;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** Inspector tab: every annotation, filters, highlights-only reading and study-outline extraction. */
export function NotesPanel() {
  const items = useAnnotations((s) => s.items);
  const palette = useAnnotations((s) => s.palette);
  const renameColor = useAnnotations((s) => s.renameColor);
  const documentId = useAnnotations((s) => s.documentId);
  const doc = useReader((s) => s.doc);
  const layouts = useReader((s) => s.layouts);
  const bookmarks = usePlace((s) => s.bookmarks);
  const color = usePaletteColor();
  const [filter, setFilter] = useState<Filter>("all");
  const [colors, setColors] = useState<string[]>([]); // empty = all colors
  const [outline, setOutline] = useState<StudyOutline | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const exportLocked = useLocked("connectors");
  const [pdfBusy, setPdfBusy] = useState(false);

  // Reading order: page, then position of the first word (or the note's y).
  const sorted = useMemo(() => {
    const idx = indexWords(layouts);
    const key = (a: Annotation) => {
      const w = a.anchor.word_ids[0] ? idx.get(a.anchor.word_ids[0]) : undefined;
      const y = a.anchor.point?.[1] ?? a.anchor.rects[0]?.[1] ?? 0;
      return [a.page_index, w ? w.zone.order_index : Infinity, w ? w.index : y] as const;
    };
    return [...items].sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      return ka[0] - kb[0] || ka[2] - kb[2] || 0;
    });
  }, [items, layouts]);

  const types = FILTERS.find((f) => f.id === filter)!.types;
  const visible = sorted.filter(
    (a) =>
      (!types.length || types.includes(a.type)) &&
      (!colors.length || (a.color_key !== null && colors.includes(a.color_key))),
  );
  const byPage = new Map<number, Annotation[]>();
  for (const a of visible) byPage.set(a.page_index, [...(byPage.get(a.page_index) ?? []), a]);

  const highlights = sorted.filter((a) => a.type === "highlight" && (!colors.length || colors.includes(a.color_key ?? "")));

  const toggleColor = (key: string) =>
    setColors((cs) => (cs.includes(key) ? cs.filter((c) => c !== key) : [...cs, key]));

  const downloadPdf = async () => {
    if (!documentId) return;
    setPdfBusy(true);
    setMsg("");
    try {
      const { blob, filename, count } = await annotationsApi.annotatedPdf(documentId);
      download(filename, blob);
      setMsg(`Saved ${filename} with ${count} PDF annotation${count === 1 ? "" : "s"}.`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setPdfBusy(false);
    }
  };

  const buildOutline = async () => {
    if (!documentId) return;
    setBusy(true);
    setMsg("");
    try {
      setOutline(await annotationsApi.outline(documentId, colors));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const fileName = `${(doc?.title ?? "notes").replace(/[^\w\- ]+/g, "").trim() || "notes"} - study outline.md`;

  return (
    <div className="space-y-5 text-sm">
      {bookmarks.length > 0 && (
        <section aria-labelledby="notes-bookmarks">
          <h3 id="notes-bookmarks" className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
            Bookmarks
          </h3>
          <ul className="space-y-1">
            {bookmarks.map((b) => (
              <li key={b.id}>
                <BookmarkItem
                  b={b}
                  onOpen={() => void goToPlace({ pageIndex: b.page_index, zoneId: b.zone_id, y: b.y })}
                  onRename={(label) => void usePlace.getState().rename(b.id, label)}
                  onRemove={() => void usePlace.getState().remove(b.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="notes-colors">
        <h3 id="notes-colors" className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
          Colors
        </h3>
        <div className="flex flex-wrap gap-1.5">
          {palette.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={colors.includes(p.key)}
              onClick={() => toggleColor(p.key)}
              className={`flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${
                colors.includes(p.key) ? "border-accent bg-elevated font-medium" : "border-line"
              }`}
            >
              {p.tool === "circle" ? (
                <span className="h-2.5 w-3.5 rounded-[50%] border-2" style={{ borderColor: p.color }} />
              ) : (
                <span className="size-3 rounded-full ring-1 ring-ink/30" style={{ background: p.color }} />
              )}
              {p.label}
            </button>
          ))}
        </div>
        <p className="mt-1 text-xs text-ink-muted">{colors.length ? "Filtering by the selected colors." : "No color filter: showing all."}</p>
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-accent-text">Rename colors</summary>
          <div className="mt-2 space-y-1.5">
            {palette.map((p) => (
              <label key={p.key} className="flex items-center gap-2 text-xs">
                <span className="size-3 shrink-0 rounded-full ring-1 ring-ink/30" style={{ background: p.color }} />
                <input
                  defaultValue={p.label}
                  aria-label={`Label for ${p.label}`}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== p.label) void renameColor(p.key, v);
                  }}
                  className="w-full rounded-md border border-line bg-canvas px-2 py-1 text-ink"
                />
              </label>
            ))}
          </div>
        </details>
      </section>

      <section aria-labelledby="notes-study" className="space-y-2">
        <h3 id="notes-study" className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
          Study
        </h3>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!highlights.length}
            onClick={() => void readAloud.startRanges(wordRanges(highlights.map((a) => a.anchor.word_ids)), "highlights")}
            className={`${btn} bg-accent text-accent-ink hover:opacity-90 disabled:opacity-50`}
          >
            Read highlights aloud
          </button>
          <button type="button" disabled={busy || !items.length} onClick={() => void buildOutline()} className={`${btn} border border-line hover:bg-elevated disabled:opacity-50`}>
            Extract study outline
          </button>
          {doc?.has_pdf && !OFFLINE && (
            <button
              type="button"
              disabled={pdfBusy || exportLocked}
              title={exportLocked ? "Export is locked by the active profile" : "Download the PDF with your highlights and notes on it"}
              onClick={() => void downloadPdf()}
              className={`${btn} border border-line hover:bg-elevated disabled:opacity-50`}
            >
              {pdfBusy ? "Preparing PDF…" : "Download PDF with notes"}
            </button>
          )}
        </div>
        {msg && <p role="alert">{msg}</p>}
        {outline && (
          <div className="rounded-lg border border-line bg-elevated p-3">
            <div className="mb-2 flex items-center gap-2">
              <p className="flex-1 text-xs text-ink-muted" role="status">
                {outline.groups.reduce((n, g) => n + g.items.length, 0)} items in {outline.groups.length} groups
              </p>
              <button
                type="button"
                className={`${btn} py-1 text-xs hover:bg-panel`}
                onClick={() => void navigator.clipboard.writeText(outline.markdown).then(() => setMsg("Outline copied."))}
              >
                Copy
              </button>
              <button type="button" className={`${btn} py-1 text-xs hover:bg-panel`} onClick={() => download(fileName, outline.markdown)}>
                Download .md
              </button>
            </div>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-ink">{outline.markdown}</pre>
          </div>
        )}
      </section>

      <section aria-labelledby="notes-list">
        <h3 id="notes-list" className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
          Annotations ({items.length})
        </h3>
        <div role="radiogroup" aria-label="Show" className="mb-3 flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded-md px-2 py-1 text-xs ${filter === f.id ? "bg-elevated font-medium text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        {!items.length && (
          <p className="text-ink-muted">
            Select words on the page to highlight, circle or add a note. Use the note tools in the top bar to place sticky
            notes, text boxes and voice notes.
          </p>
        )}
        {items.length > 0 && !visible.length && <p className="text-ink-muted">Nothing matches these filters.</p>}
        {[...byPage.entries()].map(([page, list]) => (
          <div key={page} className="mb-3">
            <h4 className="mb-1 text-xs font-medium text-ink-muted">Page {page + 1}</h4>
            <ul className="space-y-1">
              {list.map((a) => {
                const c = color(a.color_key);
                const swatch =
                  a.type === "sticky_note"
                    ? NOTE_COLORS[(a.body.color as keyof typeof NOTE_COLORS) ?? "yellow"]?.fill
                    : c?.color;
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      onClick={() => reveal(a)}
                      className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-elevated"
                    >
                      <span
                        className="mt-1 size-3 shrink-0 rounded-sm ring-1 ring-ink/30"
                        style={{ background: swatch ?? "transparent" }}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs text-ink-muted">
                          {c && a.type !== "strike" ? c.label : annotationLabel(a.type)}
                        </span>
                        <span className={`line-clamp-2 ${a.type === "strike" ? "line-through" : ""}`}>{summary(a)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </section>
    </div>
  );
}

"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type { Annotation, BBox, PageLayout } from "@/lib/api";
import { useAnnotations } from "@/lib/stores/annotations";
import { NOTE_COLORS } from "@/lib/theme";


/** Footnotes are numbered in reading order across the document. */
export function useFootnoteNumbers(): Map<string, number> {
  const items = useAnnotations((s) => s.items);
  return useMemo(() => {
    const notes = items
      .filter((a) => a.type === "footnote")
      .sort((a, b) => a.page_index - b.page_index || (a.anchor.rects[0]?.[1] ?? 0) - (b.anchor.rects[0]?.[1] ?? 0));
    return new Map(notes.map((a, i) => [a.id, i + 1]));
  }, [items]);
}

export function usePaletteColor() {
  const palette = useAnnotations((s) => s.palette);
  return useMemo(() => {
    const m = new Map(palette.map((p) => [p.key, p]));
    return (key: string | null) => (key ? m.get(key) : undefined);
  }, [palette]);
}

/**
 * Drawn marks under the interaction layer (PDF point space): highlights (multiply blend,
 * like a real highlighter), circles, strikethroughs and dotted underlines for notes.
 */
export function AnnotationMarks({ layout }: { layout: PageLayout }) {
  const pageIndex = layout.page.page_index;
  const items = useAnnotations((s) => s.items);
  const color = usePaletteColor();
  const mine = items.filter((a) => a.page_index === pageIndex && a.anchor.rects.length);
  const { width, height } = layout.page;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      <g className="mix-blend-multiply">
        {mine
          .filter((a) => a.type === "highlight")
          .flatMap((a) =>
            a.anchor.rects.map((b, i) => (
              <rect
                key={`${a.id}${i}`}
                x={b[0] - 1}
                y={b[1] - 0.5}
                width={b[2] - b[0] + 2}
                height={b[3] - b[1] + 1}
                fill={color(a.color_key)?.color ?? "var(--tts-word-on-page)"}
              />
            )),
          )}
      </g>
      {mine.map((a) => {
        if (a.type === "circle") {
          // One ellipse per line, so a phrase that wraps doesn't circle the whole paragraph.
          return a.anchor.rects.map((u, i) => (
            <ellipse
              key={`${a.id}${i}`}
              cx={(u[0] + u[2]) / 2}
              cy={(u[1] + u[3]) / 2}
              rx={(u[2] - u[0]) / 2 + 5}
              ry={(u[3] - u[1]) / 2 + 3}
              fill="none"
              stroke={color(a.color_key)?.color ?? "var(--accent)"}
              strokeWidth={1.75}
            />
          ));
        }
        if (a.type === "strike") {
          return a.anchor.rects.map((b, i) => (
            <line key={`${a.id}${i}`} x1={b[0]} x2={b[2]} y1={(b[1] + b[3]) / 2} y2={(b[1] + b[3]) / 2} stroke="var(--annot-strike)" strokeWidth={1.5} />
          ));
        }
        if (a.type === "footnote" || a.type === "bubble_note") {
          return a.anchor.rects.map((b, i) => (
            <line key={`${a.id}${i}`} x1={b[0]} x2={b[2]} y1={b[3] + 1.2} y2={b[3] + 1.2} stroke="var(--accent)" strokeWidth={1} strokeDasharray="1.5 1.5" />
          ));
        }
        return null;
      })}
    </svg>
  );
}

const pct = (v: number, of: number) => `${(v / of) * 100}%`;

function lastRect(a: Annotation): BBox | undefined {
  return a.anchor.rects[a.anchor.rects.length - 1];
}

/** In-place, typeable text box (fill-in-the-blank worksheets). Saves on blur. */
function TextBox({ a, layout, zoom }: { a: Annotation; layout: PageLayout; zoom: number }) {
  const { update, remove } = useAnnotations.getState();
  const text = String(a.body.text ?? "");
  const fontSize = Number(a.body.font_size ?? 14);
  const [value, setValue] = useState(text);
  const ref = useRef<HTMLTextAreaElement>(null);
  const b = a.anchor.rects[0];
  const { width, height } = layout.page;

  useEffect(() => setValue(text), [text]);
  useEffect(() => {
    // Newly placed (empty) boxes get focus so the reader can type at once.
    if (!text && Date.now() - Date.parse(a.created_at) < 5000) ref.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!b) return null;
  return (
    <div
      className="group pointer-events-auto absolute"
      style={{ left: pct(b[0], width), top: pct(b[1], height), width: pct(b[2] - b[0], width), minHeight: pct(b[3] - b[1], height) }}
      data-annotation-id={a.id}
    >
      <textarea
        ref={ref}
        aria-label="Text box"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => value !== text && void update(a.id, { body: { text: value } })}
        rows={Math.max(1, value.split("\n").length)}
        className="block w-full resize-none rounded-sm border border-dashed border-accent/60 bg-transparent px-1 font-ui text-note-ink outline-none focus:border-solid focus:border-accent"
        style={{ fontSize: fontSize * zoom, lineHeight: 1.3 }}
      />
      <button
        type="button"
        aria-label="Delete text box"
        onClick={() => void remove(a.id)}
        className="absolute -right-2 -top-2 hidden size-5 place-items-center rounded-full bg-ink text-[11px] leading-none text-canvas group-focus-within:grid group-hover:grid"
      >
        ×
      </button>
    </div>
  );
}

function Marker({
  a,
  x,
  y,
  label,
  className,
  children,
}: {
  a: Annotation;
  x: string;
  y: string;
  label: string;
  className: string;
  children: React.ReactNode;
}) {
  const openEditor = useAnnotations((s) => s.openEditor);
  return (
    <button
      type="button"
      data-annotation-id={a.id}
      aria-label={label}
      title={label}
      onClick={() => openEditor(a.id)}
      className={`pointer-events-auto absolute -translate-y-1/2 shadow-sm ring-1 ring-ink/30 ${className}`}
      style={{ left: x, top: y }}
    >
      {children}
    </button>
  );
}

/** Clickable markers and text boxes above the interaction layer. */
export function AnnotationMarkers({ layout, zoom }: { layout: PageLayout; zoom: number }) {
  const pageIndex = layout.page.page_index;
  const items = useAnnotations((s) => s.items);
  const numbers = useFootnoteNumbers();
  const { width, height } = layout.page;
  const mine = items.filter((a) => a.page_index === pageIndex);

  return (
    <div className="pointer-events-none absolute inset-0">
      {mine.map((a) => {
        switch (a.type) {
          case "text_box":
            return <TextBox key={a.id} a={a} layout={layout} zoom={zoom} />;
          case "footnote": {
            const b = lastRect(a);
            if (!b) return null;
            return (
              <Marker key={a.id} a={a} x={pct(b[2] + 1, width)} y={pct(b[1], height)} label={`Footnote ${numbers.get(a.id)}`}
                className="min-w-4 rounded bg-accent px-1 text-[10px] font-semibold leading-4 text-accent-ink">
                {numbers.get(a.id)}
              </Marker>
            );
          }
          case "bubble_note": {
            const b = lastRect(a);
            if (!b) return null;
            const prompt = String(a.body.prompt ?? "");
            return (
              <Marker key={a.id} a={a} x={pct(b[2] + 1, width)} y={pct(b[1], height)} label={`Question: ${prompt}`}
                className="grid size-5 place-items-center rounded-full bg-accent text-xs font-bold text-accent-ink">
                ?
              </Marker>
            );
          }
          case "sticky_note": {
            const p = a.anchor.point;
            if (!p) return null;
            const c = NOTE_COLORS[(a.body.color as keyof typeof NOTE_COLORS) ?? "yellow"] ?? NOTE_COLORS.yellow;
            const text = String(a.body.text ?? "");
            const collapsed = Boolean(a.body.collapsed) || !text;
            return (
              <Marker key={a.id} a={a} x={pct(p[0], width)} y={pct(p[1], height)}
                label={`Sticky note${text ? `: ${text.slice(0, 80)}` : ""}`}
                className={`${c.bg} rounded-sm text-left text-note-ink ${collapsed ? "size-6" : "max-w-48 p-2"}`}>
                {collapsed ? (
                  <svg viewBox="0 0 24 24" className="m-auto size-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path d="M5 4h14v11l-5 5H5zM14 20v-5h5" />
                  </svg>
                ) : (
                  <span className="line-clamp-6 block whitespace-pre-wrap font-ui text-[11px] leading-snug" style={{ fontSize: Math.max(10, 11 * zoom * 0.8) }}>
                    {text}
                  </span>
                )}
              </Marker>
            );
          }
          case "voice_note": {
            const p = a.anchor.point;
            if (!p) return null;
            const d = Number(a.body.duration_s ?? 0);
            return (
              <Marker key={a.id} a={a} x={pct(p[0], width)} y={pct(p[1], height)}
                label={a.has_audio ? `Voice note, ${Math.round(d)} seconds` : "Voice note (not recorded yet)"}
                className="grid size-7 place-items-center rounded-full bg-note-purple text-note-ink">
                <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" />
                </svg>
              </Marker>
            );
          }
          default:
            return null;
        }
      })}
    </div>
  );
}

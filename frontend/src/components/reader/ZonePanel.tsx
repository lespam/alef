"use client";

import { useState } from "react";

import type { ZoneBehavior } from "@/lib/api";
import { useReader } from "@/lib/stores/reader";

import { BEHAVIOR_LABEL } from "./ZoneOverlay";

const BEHAVIORS: ZoneBehavior[] = ["READ_ALOUD", "SILENT", "IGNORE"];
const BEHAVIOR_HELP: Record<ZoneBehavior, string> = {
  READ_ALOUD: "Shown and spoken.",
  SILENT: "Shown but skipped by speech, for comprehension checks.",
  IGNORE: "Skipped by speech, search and AI (headers, footers).",
};
const SWATCH: Record<ZoneBehavior, string> = {
  READ_ALOUD: "bg-zone-read",
  SILENT: "bg-zone-silent",
  IGNORE: "bg-zone-ignore",
};

/** Inspector panel for the Zone Editor: behavior, merge/split/delete and reading order. */
export function ZonePanel() {
  const { layouts, selected, busy, tool, setTool, setBehavior, mergeSelected, deleteSelected, reorder, select } =
    useReader();
  const [dragId, setDragId] = useState<string | null>(null);

  const pageIndex = Object.entries(layouts).find(([, l]) => l.zones.some((z) => selected.includes(z.id)))?.[0];
  const layout = pageIndex !== undefined ? layouts[Number(pageIndex)] : undefined;
  const chosen = layout?.zones.filter((z) => selected.includes(z.id)) ?? [];
  const common = chosen.length && chosen.every((z) => z.behavior === chosen[0].behavior) ? chosen[0].behavior : null;

  const move = (id: string, delta: number) => {
    if (!layout) return;
    const ids = layout.zones.map((z) => z.id);
    const from = ids.indexOf(id);
    const to = from + delta;
    if (to < 0 || to >= ids.length) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    void reorder(layout.page.page_index, ids);
  };

  const dropOn = (targetId: string) => {
    if (!layout || !dragId || dragId === targetId) return;
    const ids = layout.zones.map((z) => z.id).filter((id) => id !== dragId);
    ids.splice(ids.indexOf(targetId), 0, dragId);
    setDragId(null);
    void reorder(layout.page.page_index, ids);
  };

  return (
    <div className="flex flex-col gap-5 text-sm">
      <fieldset>
        <legend className="mb-2 font-medium">Tool</legend>
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-canvas p-1" role="radiogroup" aria-label="Zone tool">
          {(
            [
              ["select", "Select"],
              ["draw", "Draw"],
              ["split", "Split"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={tool === id}
              onClick={() => setTool(id)}
              className={`rounded-md px-2 py-1.5 ${tool === id ? "bg-elevated font-medium text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-muted">
          {tool === "draw" && "Drag on the page to draw a new zone. It takes the words inside it."}
          {tool === "split" && "Select one zone, then click the word where the new zone should start."}
          {tool === "select" &&
            "Click a zone to select it. Shift-click to select more. Drag to move, drag corners to resize. Arrow keys nudge."}
        </p>
      </fieldset>

      {chosen.length > 0 ? (
        <>
          <fieldset>
            <legend className="mb-2 font-medium">
              {chosen.length === 1 ? "Zone behavior" : `${chosen.length} zones selected`}
            </legend>
            <div className="flex flex-col gap-1">
              {BEHAVIORS.map((b) => (
                <button
                  key={b}
                  type="button"
                  disabled={busy}
                  aria-pressed={common === b}
                  onClick={() => void setBehavior(chosen.map((z) => z.id), b)}
                  className={`flex items-start gap-2.5 rounded-md border px-2.5 py-2 text-left ${
                    common === b ? "border-accent bg-elevated" : "border-line hover:bg-elevated"
                  }`}
                >
                  <span className={`mt-1 size-2.5 shrink-0 rounded-full ${SWATCH[b]}`} aria-hidden="true" />
                  <span>
                    <span className="block font-medium">{BEHAVIOR_LABEL[b]}</span>
                    <span className="block text-xs text-ink-muted">{BEHAVIOR_HELP[b]}</span>
                  </span>
                </button>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || chosen.length < 2}
              onClick={() => void mergeSelected()}
              className="rounded-md border border-line px-3 py-1.5 enabled:hover:bg-elevated disabled:opacity-50"
            >
              Merge
            </button>
            <button
              type="button"
              disabled={busy || chosen.length !== 1}
              onClick={() => setTool("split")}
              className="rounded-md border border-line px-3 py-1.5 enabled:hover:bg-elevated disabled:opacity-50"
            >
              Split…
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void deleteSelected()}
              className="rounded-md border border-line px-3 py-1.5 text-ink enabled:hover:bg-elevated"
            >
              Delete
            </button>
          </div>
        </>
      ) : (
        <p className="text-ink-muted">Select a zone on the page to change it.</p>
      )}

      {layout && (
        <section aria-labelledby="order-heading">
          <h3 id="order-heading" className="mb-2 font-medium">
            Reading order, page {layout.page.page_index + 1}
          </h3>
          <ol className="flex flex-col gap-1">
            {layout.zones.map((z, i) => (
              <li
                key={z.id}
                draggable
                onDragStart={() => setDragId(z.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => dropOn(z.id)}
                className={`flex items-center gap-2 rounded-md border px-2 py-1.5 ${
                  selected.includes(z.id) ? "border-accent bg-elevated" : "border-line"
                } ${dragId === z.id ? "opacity-50" : ""}`}
              >
                <span className={`size-2 shrink-0 rounded-full ${SWATCH[z.behavior]}`} aria-hidden="true" />
                <button
                  type="button"
                  onClick={(e) => select(z.id, e.shiftKey)}
                  className="min-w-0 flex-1 truncate text-left"
                  title={z.text}
                >
                  <span className="font-mono text-xs text-ink-muted">{i + 1}.</span> {z.text || `(${z.kind})`}
                </button>
                <button
                  type="button"
                  aria-label={`Move zone ${i + 1} earlier`}
                  disabled={busy || i === 0}
                  onClick={() => move(z.id, -1)}
                  className="rounded px-1 text-ink-muted enabled:hover:text-ink disabled:opacity-30"
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move zone ${i + 1} later`}
                  disabled={busy || i === layout.zones.length - 1}
                  onClick={() => move(z.id, 1)}
                  className="rounded px-1 text-ink-muted enabled:hover:text-ink disabled:opacity-30"
                >
                  ↓
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

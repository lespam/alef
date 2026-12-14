"use client";

import { useEffect } from "react";

import { BionicText } from "@/components/BionicText";
import type { Zone } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";

function ZoneBlock({ zone }: { zone: Zone }) {
  const bionic = usePreferences((s) => s.bionic);
  const body = bionic ? <BionicText text={zone.text} /> : zone.text;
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
        <pre className={`${common} overflow-x-auto whitespace-pre-wrap rounded-md bg-panel p-3 font-mono text-[0.85em]`} title={title}>
          {zone.text}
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
  const loading = pages.some((p) => !layouts[p.page_index]);

  return (
    <article className="reading-surface mx-auto min-h-full px-8 py-12" aria-busy={loading}>
      {zones.map((z) => (
        <ZoneBlock key={z.id} zone={z} />
      ))}
      {loading && <p className="text-ink-muted">Loading text…</p>}
      {!loading && zones.length === 0 && (
        <p className="text-ink-muted">This document has no readable text yet.</p>
      )}
    </article>
  );
}

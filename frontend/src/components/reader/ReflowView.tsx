"use client";

import { Fragment, memo, useEffect, useRef } from "react";

import { BionicText } from "@/components/BionicText";
import type { Zone } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";
import { useTts } from "@/lib/stores/tts";
import { readAloud } from "@/lib/tts/controller";

import { followIntoView } from "./TtsHighlight";

/** Words as spans so the TTS highlight can target them; only the active zone re-renders. */
const ZoneWords = memo(function ZoneWords({ zone, bionic }: { zone: Zone; bionic: boolean }) {
  const wordId = useTts((s) => (s.zoneId === zone.id ? s.wordId : null));
  const sentence = useTts((s) => (s.zoneId === zone.id ? s.sentence : null));
  const activeRef = useRef<HTMLSpanElement>(null);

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
        return (
          <Fragment key={w.id}>
            <span
              ref={active ? activeRef : undefined}
              data-word-id={w.id}
              onClick={() => void readAloud.start(zone.id, w.id)}
              className={`cursor-text rounded-[0.25em] ${
                active ? "bg-tts-word text-tts-word-ink" : inSentence ? "bg-tts-sentence" : ""
              }`}
            >
              {bionic ? <BionicText text={w.text} /> : w.text}
            </span>
            {i < zone.words.length - 1 && (
              <span className={nextInSentence ? "bg-tts-sentence" : undefined}> </span>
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
  const loading = pages.some((p) => !layouts[p.page_index]);

  return (
    <article className="reading-surface mx-auto min-h-full px-8 pb-32 pt-12" aria-busy={loading}>
      {zones.map((z) => (
        <ZoneBlock key={z.id} zone={z} />
      ))}
      {loading && <p className="text-ink-muted">Loading text…</p>}
      {!loading && zones.length === 0 && <p className="text-ink-muted">This document has no readable text yet.</p>}
    </article>
  );
}

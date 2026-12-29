"use client";

import { useReader } from "@/lib/stores/reader";
import { useTts } from "@/lib/stores/tts";

/**
 * Magnified Focus Strip: the line (page view) or sentence (reflow) being spoken, in
 * oversized high-contrast type with the active word marked.
 */
export function FocusStrip() {
  const { zoneId, wordId, line, sentence } = useTts();
  const layouts = useReader((s) => s.layouts);
  const byLine = useReader((s) => s.viewMode === "page");
  const zone = zoneId
    ? Object.values(layouts).flatMap((l) => l.zones).find((z) => z.id === zoneId)
    : undefined;
  const words = zone?.words.filter((w) => (byLine ? w.line_index === line : w.sentence_index === sentence)) ?? [];

  return (
    <div
      className="sticky top-0 z-10 border-b border-line bg-elevated px-6 py-4"
      role="region"
      aria-label="Focus strip"
    >
      <p
        className="mx-auto max-w-5xl text-center text-ink"
        style={{ fontFamily: "var(--reader-font)", fontSize: "clamp(1.75rem, 3.2vw, 2.75rem)", lineHeight: 1.3 }}
      >
        {words.length === 0 ? (
          <span className="text-ink-muted" style={{ fontSize: "0.6em" }}>
            Press play to see the spoken line here.
          </span>
        ) : (
          words.map((w) => (
            <span key={w.id}>
              <span className={w.id === wordId ? "rounded-md bg-tts-word px-1 text-tts-word-ink" : undefined}>
                {w.text}
              </span>{" "}
            </span>
          ))
        )}
      </p>
    </div>
  );
}

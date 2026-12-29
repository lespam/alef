"use client";

import { useEffect } from "react";

import { readingPosition } from "@/lib/readingPosition";
import { usePlace } from "@/lib/stores/place";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";
import { useTts } from "@/lib/stores/tts";

/**
 * Keeps the reading position up to date and shows it as a line that fills from left to right.
 * Follows the spoken word while reading aloud, and the scroll position otherwise.
 */
export function ReadingProgress() {
  const position = usePlace((s) => s.position);
  const shown = usePreferences((s) => s.progressLine);
  const pages = useReader((s) => s.pages);

  useEffect(() => {
    const main = document.getElementById("main");
    if (!main) return;
    let frame = 0;
    // After pausing, the line stays on the last spoken word until the reader scrolls.
    let voice = false;
    const update = () => {
      frame = 0;
      const p = readingPosition(voice);
      const old = usePlace.getState().position;
      if (p?.pageIndex !== old?.pageIndex || p?.fraction !== old?.fraction || p?.zoneId !== old?.zoneId)
        usePlace.getState().setPosition(p);
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(update);
    };
    const byHand = () => {
      const { status } = useTts.getState();
      if (status === "paused" || status === "idle") voice = false;
      schedule();
    };
    const offTts = useTts.subscribe((s, prev) => {
      if (s.wordId !== prev.wordId || s.status !== prev.status) {
        if (s.wordId && (s.status === "playing" || s.status === "waiting")) voice = true;
        schedule();
      }
    });
    const offReader = useReader.subscribe(schedule);
    const size = new ResizeObserver(schedule);
    size.observe(main);
    main.addEventListener("scroll", schedule, { passive: true });
    for (const e of ["wheel", "touchmove", "keydown", "pointerdown"]) main.addEventListener(e, byHand, { passive: true });
    schedule();
    return () => {
      offTts();
      offReader();
      size.disconnect();
      cancelAnimationFrame(frame);
      main.removeEventListener("scroll", schedule);
      for (const e of ["wheel", "touchmove", "keydown", "pointerdown"]) main.removeEventListener(e, byHand);
    };
  }, []);

  if (!shown || !position || !pages.length) return null;
  const percent = Math.round(position.fraction * 100);
  const text = `${percent}% · Page ${position.pageIndex + 1} of ${pages.length}`;
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-line bg-canvas px-4 py-1">
      <div
        role="progressbar"
        aria-label="Reading progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={text}
        className="h-1 flex-1 overflow-hidden rounded-full bg-line"
      >
        <div
          className="h-full origin-left rounded-full bg-accent motion-safe:transition-transform motion-safe:duration-150"
          style={{ transform: `scaleX(${position.fraction})` }}
        />
      </div>
      <span className="shrink-0 text-xs tabular-nums text-ink-muted" aria-hidden="true">
        {text}
      </span>
    </div>
  );
}

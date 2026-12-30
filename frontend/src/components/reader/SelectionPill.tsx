"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { indexWords, useAnnotations, wordRanges } from "@/lib/stores/annotations";
import { useCopilot } from "@/lib/stores/copilot";
import { useLocked } from "@/lib/stores/profile";
import { useReader } from "@/lib/stores/reader";
import { useTts } from "@/lib/stores/tts";
import { PHONE, useMedia } from "@/lib/useMedia";
import { readAloud } from "@/lib/tts/controller";

function Tool({
  label,
  onClick,
  children,
  shortcut,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  shortcut?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-keyshortcuts={shortcut}
      onClick={onClick}
      className="grid size-8 [.docked_&]:h-11 [.docked_&]:w-full place-items-center rounded-md text-ink hover:bg-panel"
    >
      {children}
    </button>
  );
}

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d={d} />
  </svg>
);

/**
 * Floating toolbar for a word selection: 6 semantic highlighters, 2 circle colors,
 * strikethrough, footnote, question bubble, and read-selection-aloud.
 * On a phone it docks at the bottom, over the player, so it never covers the selected text.
 * Keyboard: Alt+S selects the sentence being read, Alt+A focuses this toolbar, Esc clears.
 */
export function SelectionPill() {
  const selection = useAnnotations((s) => s.selection);
  const aiLocked = useLocked("ai_chat");
  const dictLocked = useLocked("dictionary");
  const palette = useAnnotations((s) => s.palette);
  const annotate = useAnnotations((s) => s.annotateSelection);
  const setSelection = useAnnotations((s) => s.setSelection);
  const lookupSelection = useAnnotations((s) => s.lookupSelection);
  const ref = useRef<HTMLDivElement>(null);
  const phone = useMedia(PHONE);
  const selecting = useAnnotations((s) => s.selecting);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  /** Move focus into the toolbar once it is positioned (hidden elements can't take focus). */
  const wantFocus = useRef(false);

  useEffect(() => {
    if (pos && wantFocus.current) {
      wantFocus.current = false;
      ref.current?.querySelector("button")?.focus();
    }
  }, [pos]);

  const place = useCallback(() => {
    if (phone) return setPos({ left: 0, top: 0 });
    const end = document.querySelector("[data-sel-end]");
    const pill = ref.current;
    if (!end || !pill) return setPos(null);
    const r = end.getBoundingClientRect();
    const w = pill.offsetWidth;
    const h = pill.offsetHeight;
    let top = r.bottom + 8;
    if (top + h > window.innerHeight - 96) top = r.top - h - 8; // keep clear of the player bar
    const left = Math.min(Math.max(8, r.right - w / 2), window.innerWidth - w - 8);
    setPos({ left, top });
  }, [phone]);

  useLayoutEffect(() => {
    if (!selection || selecting) return setPos(null);
    // Wait a frame so the selection rects have rendered.
    const id = requestAnimationFrame(place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [selection, selecting, place]);

  // Docked: bring the end of the selection above the toolbar.
  useEffect(() => {
    if (!phone || !selection || selecting) return;
    const id = requestAnimationFrame(() => {
      const end = document.querySelector("[data-sel-end]");
      const top = ref.current?.getBoundingClientRect().top;
      const over = end && top ? end.getBoundingClientRect().bottom + 40 - top : 0;
      if (over > 0) end!.closest("main")?.scrollBy({ top: over });
    });
    return () => cancelAnimationFrame(id);
  }, [phone, selection, selecting]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === "s" || e.key === "S" || e.code === "KeyS")) {
        // Select the sentence being read (keyboard path to annotation).
        const { zoneId, sentence } = useTts.getState();
        if (!zoneId || sentence === null) return;
        const { layouts } = useReader.getState();
        for (const [p, layout] of Object.entries(layouts)) {
          const zone = layout.zones.find((z) => z.id === zoneId);
          if (!zone) continue;
          e.preventDefault();
          readAloud.pause();
          setSelection({
            pageIndex: Number(p),
            wordIds: zone.words.filter((w) => w.sentence_index === sentence).map((w) => w.id),
          });
          wantFocus.current = true;
        }
      } else if (e.altKey && (e.key === "a" || e.code === "KeyA")) {
        if (!useAnnotations.getState().selection) return;
        e.preventDefault();
        if (ref.current?.style.visibility === "hidden") wantFocus.current = true;
        else ref.current?.querySelector("button")?.focus();
      } else if (e.key === "Escape" && useAnnotations.getState().selection) {
        setSelection(null);
        window.getSelection()?.removeAllRanges();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setSelection]);

  if (!selection || selecting) return null;
  const highlighters = palette.filter((p) => p.tool === "highlight");
  const circles = palette.filter((p) => p.tool === "circle");
  const count = selection.wordIds.length;

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={`Annotate ${count} selected word${count === 1 ? "" : "s"}`}
      className={`fixed z-40 rounded-xl border border-line bg-elevated p-1 shadow-lg ${
        phone ? "bottom-[calc(0.5rem+env(safe-area-inset-bottom))] left-2 right-2 docked grid grid-cols-8 landscape:grid-cols-[repeat(15,1fr)]" : "flex items-center gap-0.5"
      }`}
      style={phone ? undefined : pos ? { left: pos.left, top: pos.top } : { visibility: "hidden", left: 0, top: 0 }}
      onMouseDown={(e) => e.preventDefault()} // keep the native selection while clicking
      onKeyDown={(e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const buttons = [...(ref.current?.querySelectorAll("button") ?? [])];
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = buttons[(i + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length];
        next?.focus();
        e.preventDefault();
      }}
    >
      {highlighters.map((c) => (
        <button
          key={c.key}
          type="button"
          aria-label={`Highlight: ${c.label}`}
          title={`Highlight: ${c.label}`}
          onClick={() => void annotate("highlight", c.key)}
          className="grid size-8 place-items-center rounded-md [.docked_&]:h-11 [.docked_&]:w-full hover:bg-panel"
        >
          <span className="block size-5 rounded-full ring-1 ring-ink/30" style={{ background: c.color }} />
        </button>
      ))}
      {!phone && <span className="mx-1 h-6 w-px bg-line" aria-hidden="true" />}
      {circles.map((c) => (
        <button
          key={c.key}
          type="button"
          aria-label={c.label}
          title={c.label}
          onClick={() => void annotate("circle", c.key)}
          className="grid size-8 place-items-center rounded-md [.docked_&]:h-11 [.docked_&]:w-full hover:bg-panel"
        >
          <span className="block h-4 w-6 rounded-[50%] border-2" style={{ borderColor: c.color }} />
        </button>
      ))}
      <Tool label="Strikethrough" onClick={() => void annotate("strike")}>
        {icon("M5 12h14M8 6.5C8 5 9.8 4 12 4s4 1 4 2.5M16 17.5c0 1.5-1.8 2.5-4 2.5s-4-1-4-2.5")}
      </Tool>
      {!phone && <span className="mx-1 h-6 w-px bg-line" aria-hidden="true" />}
      <Tool label="Add footnote" onClick={() => void annotate("footnote", undefined, { text: "" })}>
        <span className="font-semibold">
          a<sup>1</sup>
        </span>
      </Tool>
      <Tool
        label="Add question bubble"
        onClick={() => void annotate("bubble_note", undefined, { question_type: "essay", prompt: "Explain this passage in your own words." })}
      >
        {icon("M4 5h16v11H9l-5 4zM10 9a2 2 0 1 1 2 2v1M12 14h0")}
      </Tool>
      {!dictLocked && (
      <Tool label="Look up in the dictionary" onClick={lookupSelection}>
        {icon("M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11M9 8h6")}
      </Tool>
      )}
      {!aiLocked && (
      <Tool
        label="Explain with AI"
        onClick={() => {
          const idx = indexWords(useReader.getState().layouts);
          const refs = selection.wordIds.map((id) => idx.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
          const text = refs.map((r) => r.word.text).join(" ");
          const context = refs[0]?.zone.text ?? "";
          if (text) void useCopilot.getState().explain(text, context);
        }}
      >
        {icon("M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6")}
      </Tool>
      )}
      <Tool
        label="Copy text"
        onClick={() => {
          const idx = indexWords(useReader.getState().layouts);
          const text = selection.wordIds.map((id) => idx.get(id)?.word.text ?? "").join(" ");
          void navigator.clipboard?.writeText(text).then(
            () => useAnnotations.setState({ announcement: "Copied", selection: null }),
            () => useAnnotations.setState({ error: "The text could not be copied." }),
          );
        }}
      >
        {icon("M9 9h11v11H9zM5 15H4V4h11v1")}
      </Tool>
      <Tool
        label="Read selection aloud"
        onClick={() => {
          void readAloud.startRanges(wordRanges([selection.wordIds]), "selection");
        }}
      >
        {icon("M4 10v4h4l5 4V6L8 10zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11")}
      </Tool>
      <Tool
        label="Clear selection"
        shortcut="Escape"
        onClick={() => {
          setSelection(null);
          window.getSelection()?.removeAllRanges();
        }}
      >
        {icon("M6 6l12 12M18 6 6 18")}
      </Tool>
    </div>
  );
}

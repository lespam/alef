"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { annotationLabel, useAnnotations, wordRanges } from "@/lib/stores/annotations";
import { readAloud } from "@/lib/tts/controller";

const item = "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-ink hover:bg-panel focus:bg-panel";

/**
 * Small menu right beside a clicked highlight, circle or strikethrough: quick recolor,
 * edit (note + color), read it aloud, read from the clicked word, delete.
 * Esc or a click elsewhere closes it; arrows move between its buttons.
 */
export function MarkMenu() {
  const menu = useAnnotations((s) => s.markMenu);
  const items = useAnnotations((s) => s.items);
  const palette = useAnnotations((s) => s.palette);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [index, setIndex] = useState(0);

  const ids = menu?.ids.filter((id) => items.some((a) => a.id === id)) ?? [];
  const a = items.find((x) => x.id === ids[Math.min(index, ids.length - 1)]);
  const close = () => useAnnotations.getState().openMarkMenu(null);

  useEffect(() => setIndex(0), [menu]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!menu || !el) return setPos(null);
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = menu.x + 10;
    if (left + w > window.innerWidth - 8) left = Math.max(8, menu.x - w - 10);
    let top = menu.y + 10;
    if (top + h > window.innerHeight - 8) top = Math.max(8, menu.y - h - 10);
    setPos({ left, top });
    requestAnimationFrame(() => el.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }));
  }, [menu, a?.id]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onScroll = () => close();
    // Capture so the click that opened the menu (already handled) doesn't close it.
    const t = window.setTimeout(() => window.addEventListener("pointerdown", onDown, true), 0);
    window.addEventListener("resize", onScroll);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu]);

  // A deleted mark (or one removed elsewhere) closes the menu.
  useEffect(() => {
    if (menu && !a) close();
  }, [menu, a]);

  if (!menu || !a) return null;

  const { update, remove, openEditor } = useAnnotations.getState();
  const tool = a.type === "circle" ? "circle" : "highlight";
  const colors = a.type === "strike" ? [] : palette.filter((p) => p.tool === tool);
  const color = palette.find((p) => p.key === a.color_key);
  const note = String(a.body.note ?? "");

  const edit = () => {
    useAnnotations.setState({ editorAt: { x: menu.x, y: menu.y } });
    openEditor(a.id);
    close();
    // Land in the note field: that's what "Add a note" promises.
    window.setTimeout(() => document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')?.focus(), 80);
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={`${annotationLabel(a.type)} options`}
      className="fixed z-50 w-60 rounded-xl border border-line bg-elevated p-1.5 shadow-xl"
      style={pos ?? { visibility: "hidden", left: 0, top: 0 }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          close();
          return;
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const buttons = [...(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        const i = buttons.indexOf(document.activeElement as HTMLElement);
        buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }}
    >
      <div className="flex items-center gap-2 px-2.5 pb-1.5 pt-1 text-xs text-ink-muted">
        {color && <span className="size-3 shrink-0 rounded-full ring-1 ring-ink/30" style={{ background: color.color }} />}
        <span className="flex-1 truncate">
          {annotationLabel(a.type)}
          {color ? ` · ${color.label}` : ""}
        </span>
        {ids.length > 1 && (
          <button
            type="button"
            role="menuitem"
            onClick={() => setIndex((i) => (i + 1) % ids.length)}
            className="rounded px-1.5 py-0.5 hover:bg-panel hover:text-ink"
            title="Another mark on this word"
          >
            {index + 1}/{ids.length} ›
          </button>
        )}
      </div>
      {note && <p className="mx-2.5 mb-1.5 line-clamp-2 text-xs italic text-ink-muted">{note}</p>}
      {colors.length > 0 && (
        <div role="group" aria-label="Change color" className="flex flex-wrap gap-1 px-2 pb-1.5">
          {colors.map((p) => (
            <button
              key={p.key}
              type="button"
              role="menuitemradio"
              aria-checked={a.color_key === p.key}
              aria-label={p.label}
              title={p.label}
              onClick={() => void update(a.id, { color_key: p.key })}
              className={`grid size-7 place-items-center rounded-full ${a.color_key === p.key ? "ring-2 ring-accent" : "hover:ring-1 hover:ring-line"}`}
            >
              <span className="size-4 rounded-full ring-1 ring-ink/30" style={{ background: p.color }} />
            </button>
          ))}
        </div>
      )}
      <div className="border-t border-line pt-1">
        <button type="button" role="menuitem" className={item} onClick={edit}>
          {note ? "Edit note…" : "Add a note…"}
        </button>
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={() => {
            void readAloud.startRanges(wordRanges([a.anchor.word_ids]), "selection");
            close();
          }}
        >
          Read this aloud
        </button>
        <button
          type="button"
          role="menuitem"
          className={item}
          onClick={() => {
            void readAloud.start(menu.zoneId, menu.wordId);
            close();
          }}
        >
          Read from here
        </button>
        <button
          type="button"
          role="menuitem"
          className={`${item} hover:text-annot-strike`}
          onClick={() => {
            void remove(a.id);
            close();
          }}
        >
          Delete {annotationLabel(a.type).toLowerCase()}
        </button>
      </div>
    </div>
  );
}

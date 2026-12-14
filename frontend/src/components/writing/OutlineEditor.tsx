"use client";

import { useRef } from "react";

import { Icon } from "@/components/Icon";
import type { OutlineItem } from "@/lib/api";
import { speak } from "@/lib/tts/speak";

export interface FlatItem {
  id: string;
  node_id: string | null;
  text: string;
  notes: string;
  depth: number;
}

export function flatten(items: OutlineItem[], depth = 0, out: FlatItem[] = []): FlatItem[] {
  for (const it of items) {
    out.push({ id: it.id, node_id: it.node_id, text: it.text, notes: it.notes, depth });
    flatten(it.children ?? [], depth + 1, out);
  }
  return out;
}

export function unflatten(flat: FlatItem[]): OutlineItem[] {
  const root: OutlineItem[] = [];
  const stack: { depth: number; children: OutlineItem[] }[] = [{ depth: -1, children: root }];
  for (const f of flat) {
    const item: OutlineItem = { id: f.id, node_id: f.node_id, text: f.text, notes: f.notes, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].depth >= f.depth) stack.pop();
    stack[stack.length - 1].children.push(item);
    stack.push({ depth: f.depth, children: item.children });
  }
  return root;
}

const roman = (n: number) =>
  [
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ].reduce<[number, string]>(
    ([rest, s], [v, r]) => {
      let out = s;
      let x = rest;
      while (x >= (v as number)) {
        out += r;
        x -= v as number;
      }
      return [x, out];
    },
    [n, ""],
  )[1];

export function outlineLabels(flat: FlatItem[]): string[] {
  const counters: number[] = [];
  return flat.map((f) => {
    counters.length = f.depth + 1;
    counters[f.depth] = (counters[f.depth] ?? 0) + 1;
    const i = counters[f.depth];
    if (f.depth === 0) return `${roman(i)}.`;
    if (f.depth === 1) return `${String.fromCharCode(64 + ((i - 1) % 26) + 1)}.`;
    if (f.depth === 2) return `${i}.`;
    return `${String.fromCharCode(96 + ((i - 1) % 26) + 1)}.`;
  });
}

const newId = () => Math.random().toString(36).slice(2, 12);

/**
 * Keyboard outline editor. Enter = new item, Tab / Shift+Tab = indent / outdent,
 * Alt+↑/↓ = move, Backspace on an empty item = delete.
 */
export function OutlineEditor({
  outline,
  onChange,
  compact = false,
  onJump,
}: {
  outline: OutlineItem[];
  onChange: (outline: OutlineItem[]) => void;
  compact?: boolean;
  onJump?: (text: string) => void;
}) {
  const flat = flatten(outline);
  const labels = outlineLabels(flat);
  const refs = useRef<Record<string, HTMLInputElement | null>>({});

  const commit = (next: FlatItem[], focusId?: string) => {
    onChange(unflatten(next));
    if (focusId) window.setTimeout(() => refs.current[focusId]?.focus(), 20);
  };

  const update = (i: number, patch: Partial<FlatItem>) => commit(flat.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  const onKey = (i: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    const f = flat[i];
    if (e.key === "Enter") {
      e.preventDefault();
      const item: FlatItem = { id: newId(), node_id: null, text: "", notes: "", depth: f.depth };
      commit([...flat.slice(0, i + 1), item, ...flat.slice(i + 1)], item.id);
    } else if (e.key === "Tab") {
      e.preventDefault();
      const max = i === 0 ? 0 : flat[i - 1].depth + 1;
      const depth = e.shiftKey ? Math.max(0, f.depth - 1) : Math.min(max, f.depth + 1);
      if (depth !== f.depth) commit(flat.map((x, j) => (j === i ? { ...x, depth } : x)), f.id);
    } else if (e.key === "Backspace" && !f.text && flat.length > 1) {
      e.preventDefault();
      commit(
        flat.filter((_, j) => j !== i),
        flat[Math.max(0, i - 1)].id,
      );
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const j = e.key === "ArrowUp" ? i - 1 : i + 1;
      if (j < 0 || j >= flat.length) return;
      const next = [...flat];
      [next[i], next[j]] = [next[j], next[i]];
      if (next[0].depth > 0) next[0] = { ...next[0], depth: 0 };
      commit(next, f.id);
    } else if (e.key === "ArrowUp" && i > 0) {
      e.preventDefault();
      refs.current[flat[i - 1].id]?.focus();
    } else if (e.key === "ArrowDown" && i < flat.length - 1) {
      e.preventDefault();
      refs.current[flat[i + 1].id]?.focus();
    }
  };

  const addAtEnd = () => {
    const item: FlatItem = { id: newId(), node_id: null, text: "", notes: "", depth: flat.length ? 1 : 0 };
    commit([...flat, item], item.id);
  };

  return (
    <div className={compact ? "space-y-0.5" : "space-y-1"}>
      <ol aria-label="Outline" className="space-y-0.5">
        {flat.map((f, i) => (
          <li key={f.id} style={{ paddingLeft: `${f.depth * (compact ? 1 : 1.75)}rem` }} className="group">
            <div className="flex items-center gap-1.5">
              <span className={`shrink-0 text-right font-mono text-ink-muted ${compact ? "w-7 text-xs" : "w-9 text-sm"}`}>{labels[i]}</span>
              <input
                ref={(el) => {
                  refs.current[f.id] = el;
                }}
                aria-label={`Outline item ${labels[i]}`}
                value={f.text}
                placeholder="Type an idea…"
                onChange={(e) => update(i, { text: e.target.value })}
                onKeyDown={(e) => onKey(i, e)}
                className={`min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 hover:border-line focus:border-accent focus:bg-canvas ${
                  f.depth === 0 ? "font-semibold" : ""
                } ${compact ? "text-sm" : ""}`}
              />
              {onJump && f.text && (
                <button
                  type="button"
                  onClick={() => onJump(f.text)}
                  aria-label={`Go to “${f.text}” in the draft`}
                  title="Go to this part of the draft"
                  className="rounded px-1 text-xs text-accent-text opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                >
                  Go
                </button>
              )}
              <button
                type="button"
                aria-label={`Read “${f.text || "item"}” aloud`}
                onClick={() => void speak([f.text, f.notes].filter(Boolean).join(". ")).catch(() => undefined)}
                className="grid size-7 place-items-center rounded-md text-ink-muted opacity-0 hover:bg-panel hover:text-ink group-focus-within:opacity-100 group-hover:opacity-100"
              >
                <Icon name="speaker" className="size-4" />
              </button>
            </div>
            {f.notes && !compact && (
              <input
                aria-label={`Note for ${labels[i]}`}
                value={f.notes}
                onChange={(e) => update(i, { notes: e.target.value })}
                className="ml-10 mt-0.5 block w-[calc(100%-2.5rem)] rounded-md border border-transparent bg-transparent px-2 py-0.5 text-sm italic text-ink-muted hover:border-line focus:border-accent"
              />
            )}
          </li>
        ))}
      </ol>
      {!compact && (
        <>
          <button type="button" onClick={addAtEnd} className="mt-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-accent-text hover:bg-panel">
            <Icon name="plus" className="size-4" /> Add item
          </button>
          <p className="text-xs text-ink-muted">
            <kbd>Enter</kbd> new item · <kbd>Tab</kbd> / <kbd>Shift+Tab</kbd> indent · <kbd>Alt+↑↓</kbd> move · <kbd>Backspace</kbd> on an
            empty item deletes it
          </p>
        </>
      )}
    </div>
  );
}

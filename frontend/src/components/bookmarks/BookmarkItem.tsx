"use client";

import { useState } from "react";

import type { Bookmark } from "@/lib/api";

/** One saved place: open it, rename it, delete it. */
export function BookmarkItem({
  b,
  onOpen,
  onRename,
  onRemove,
}: {
  b: Bookmark;
  onOpen: () => void;
  onRename: (label: string) => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const name = b.label || `Page ${b.page_index + 1}`;
  const small = "rounded-md px-2 py-1 text-xs text-ink-muted hover:bg-panel hover:text-ink";
  if (editing) {
    return (
      <form
        className="flex items-center gap-2 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          onRename(String(new FormData(e.currentTarget).get("label") ?? ""));
          setEditing(false);
        }}
      >
        <input
          name="label"
          autoFocus
          defaultValue={b.label}
          maxLength={200}
          aria-label={`Name for the bookmark on page ${b.page_index + 1}`}
          onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
          className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2 py-1 text-sm"
        />
        <button type="submit" className={small}>
          Save
        </button>
      </form>
    );
  }
  return (
    <div className="flex items-start gap-1 rounded-md hover:bg-elevated">
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 px-2 py-1.5 text-left">
        <span className="block text-sm font-medium text-accent-text">
          {name}
          {b.label && <span className="font-normal text-ink-muted"> · page {b.page_index + 1}</span>}
        </span>
        {b.snippet && <span className="line-clamp-2 text-xs text-ink-muted">{b.snippet}</span>}
      </button>
      <button type="button" onClick={() => setEditing(true)} aria-label={`Rename bookmark ${name}`} className={`${small} mt-1`}>
        Rename
      </button>
      <button type="button" onClick={onRemove} aria-label={`Delete bookmark ${name}`} className={`${small} mt-1`}>
        Delete
      </button>
    </div>
  );
}

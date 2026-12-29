"use client";

import { usePlace } from "@/lib/stores/place";

/** Top-bar toggle: bookmark the place being read, or remove this page's bookmark. */
export function BookmarkButton() {
  const position = usePlace((s) => s.position);
  const on = usePlace((s) => s.bookmarks.some((b) => b.page_index === s.position?.pageIndex));
  const toggle = usePlace((s) => s.toggle);
  const page = (position?.pageIndex ?? 0) + 1;
  const label = on ? `Remove the bookmark on page ${page}` : `Bookmark this place (page ${page})`;
  return (
    <button
      type="button"
      disabled={!position}
      aria-label={label}
      title={label}
      aria-pressed={on}
      onClick={() => void toggle()}
      className={`grid size-8 shrink-0 place-items-center rounded-md hover:bg-panel disabled:opacity-40 ${
        on ? "text-accent-text" : "text-ink-muted hover:text-ink"
      }`}
    >
      <svg viewBox="0 0 24 24" className="size-[18px]" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 4h12v16l-6-4-6 4z" />
      </svg>
    </button>
  );
}

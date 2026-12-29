/** Minimal stroke icon set (24px grid, currentColor). Avoids an icon-font dependency. */

const PATHS = {
  library: "M4 19V5m4 14V5m4 14 4-14 4 14",
  bookmark: "M6 4h12v16l-6-4-6 4z",
  notes: "M5 4h14v16H5zM8 8h8M8 12h8M8 16h5",
  mindmap: "M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M5 6h3M16 18h3M5 18h3M16 6h3M10 11 8 7M14 13l2 4M10 13l-2 4M14 11l2-4",
  pen: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
  sparkle: "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2",
  moon: "M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z",
  chevron: "M15 6l-6 6 6 6",
  calculator: "M6 3h12v18H6zM9 7h6M9 11h0M12 11h0M15 11h0M9 14h0M12 14h0M15 14h0M9 17h0M12 17h3",
  type: "M4 7V5h16v2M9 19h6M12 5v14",
  speaker: "M4 10v4h4l5 4V6L8 10zM16 9a4 4 0 0 1 0 6",
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
  plus: "M12 5v14M5 12h14",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  outline: "M4 6h2M9 6h11M7 12h2M12 12h8M7 18h2M12 18h8",
  split: "M4 4h16v16H4zM12 4v16",
  check: "M5 12l5 5L20 7",
  quote: "M7 7h4v4c0 3-2 5-4 6M14 7h4v4c0 3-2 5-4 6",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  translate: "M3 5h10M8 3v2M11 5c-1 4-4 7-7 8M5.5 8c1 2.5 3.5 4.5 6 5M12 20l4.5-10L21 20M13.7 16.5h5.6",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  sketch: "M4 20c4-1 6-6 9-9s5-4 7-3M14 6l4 4M4 20l2-5 9-9 3 3-9 9z",
  cloud: "M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9.5 4.3 4.3 0 0 0 7 18z",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = "size-5" }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

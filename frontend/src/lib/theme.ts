/** Design tokens mirrored from globals.css for use in TS (canvas/SVG overlays, tests). */

export const THEMES = {
  paper: {
    canvas: "#FAF9F6",
    panel: "#F2F0EA",
    ink: "#1C1C1E",
    inkMuted: "#4B4B54", // AAA-adjusted from spec #5C5C66
    accent: "#2563EB",
    focus: "#D97706",
    ttsSentence: "rgba(37, 99, 235, 0.12)",
    ttsWord: "#FDE047",
  },
  dark: {
    canvas: "#111215",
    panel: "#181A1F",
    ink: "#ECECEF",
    inkMuted: "#B4B4BC",
    accent: "#60A5FA",
    focus: "#F59E0B",
    ttsSentence: "rgba(96, 165, 250, 0.16)",
    ttsWord: "#60A5FA", // AAA-adjusted from spec #3B82F6
  },
} as const;

export type ThemeName = keyof typeof THEMES;

export const OVERLAYS = {
  none: { label: "No tint", color: "transparent" },
  cream: { label: "Soft Cream", color: "#FDF6E3" },
  sage: { label: "Sage Mist", color: "#EEF5F0" },
  slate: { label: "Powder Slate", color: "#EEF2F7" },
} as const;

export type OverlayName = keyof typeof OVERLAYS;

export const READING_FONTS = {
  newsreader: { label: "Newsreader", stack: '"Newsreader Variable", Georgia, serif' },
  literata: { label: "Literata", stack: '"Literata Variable", Georgia, serif' },
  lexend: { label: "Lexend", stack: '"Lexend Variable", system-ui, sans-serif' },
  atkinson: {
    label: "Atkinson Hyperlegible",
    stack: '"Atkinson Hyperlegible", system-ui, sans-serif',
  },
  opendyslexic: { label: "OpenDyslexic", stack: '"OpenDyslexic", system-ui, sans-serif' },
  inter: { label: "Inter", stack: '"Inter Variable", system-ui, sans-serif' },
} as const;

export type ReadingFont = keyof typeof READING_FONTS;

/** Slider ranges for live typography controls. */
export const TYPE_RANGES = {
  fontSizePx: { min: 14, max: 40, step: 1 },
  lineHeight: { min: 1.2, max: 2.2, step: 0.05 },
  trackingEm: { min: -0.02, max: 0.2, step: 0.01 },
  wordSpacingEm: { min: 0, max: 0.6, step: 0.02 },
  measureCh: { min: 40, max: 100, step: 2 },
} as const;

/** Sticky-note papers (tokens in globals.css). Classes are literal so Tailwind keeps them. */
export const NOTE_COLORS = {
  yellow: { label: "Yellow", bg: "bg-note-yellow", fill: "var(--note-yellow)" },
  pink: { label: "Pink", bg: "bg-note-pink", fill: "var(--note-pink)" },
  blue: { label: "Blue", bg: "bg-note-blue", fill: "var(--note-blue)" },
  green: { label: "Green", bg: "bg-note-green", fill: "var(--note-green)" },
  orange: { label: "Orange", bg: "bg-note-orange", fill: "var(--note-orange)" },
  purple: { label: "Purple", bg: "bg-note-purple", fill: "var(--note-purple)" },
} as const;

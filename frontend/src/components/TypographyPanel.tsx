"use client";

import { usePreferences, type ReaderPreferences } from "@/lib/stores/preferences";
import { OVERLAYS, READING_FONTS, TYPE_RANGES, type OverlayName, type ReadingFont } from "@/lib/theme";

type NumericKey = keyof typeof TYPE_RANGES & keyof ReaderPreferences;

const SLIDERS: { key: NumericKey; label: string; format: (v: number) => string }[] = [
  { key: "fontSizePx", label: "Font size", format: (v) => `${v}px` },
  { key: "lineHeight", label: "Line height", format: (v) => `${v.toFixed(2)}×` },
  { key: "trackingEm", label: "Letter tracking", format: (v) => `${v.toFixed(2)}em` },
  { key: "wordSpacingEm", label: "Word spacing", format: (v) => `${v.toFixed(2)}em` },
  { key: "measureCh", label: "Column width", format: (v) => `${v}ch` },
];

export function TypographyPanel() {
  const p = usePreferences();

  return (
    <div className="flex flex-col gap-5 text-sm">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-medium">Reading font</legend>
        <select
          value={p.font}
          onChange={(e) => p.set("font", e.target.value as ReadingFont)}
          className="rounded-md border border-line bg-elevated px-2 py-1.5"
        >
          {Object.entries(READING_FONTS).map(([id, f]) => (
            <option key={id} value={id}>
              {f.label}
            </option>
          ))}
        </select>
      </fieldset>

      {SLIDERS.map(({ key, label, format }) => {
        const range = TYPE_RANGES[key];
        const value = p[key];
        return (
          <label key={key} className="flex flex-col gap-1.5">
            <span className="flex justify-between">
              <span>{label}</span>
              <span className="font-mono text-xs text-ink-muted">{format(value)}</span>
            </span>
            <input
              type="range"
              min={range.min}
              max={range.max}
              step={range.step}
              value={value}
              onChange={(e) => p.set(key, Number(e.target.value))}
              className="accent-accent"
            />
          </label>
        );
      })}

      <label className="flex items-center justify-between">
        <span>Bionic / focus-weight</span>
        <input
          type="checkbox"
          checked={p.bionic}
          onChange={(e) => p.set("bionic", e.target.checked)}
          className="size-4 accent-accent"
        />
      </label>

      <label className="flex items-center justify-between">
        <span>Reading progress line</span>
        <input
          type="checkbox"
          checked={p.progressLine}
          onChange={(e) => p.set("progressLine", e.target.checked)}
          className="size-4 accent-accent"
        />
      </label>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-medium">Color overlay</legend>
        <div className="grid grid-cols-4 gap-2">
          {(Object.keys(OVERLAYS) as OverlayName[]).map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => p.set("overlay", id)}
              aria-pressed={p.overlay === id}
              title={OVERLAYS[id].label}
              className={`h-9 rounded-md border ${p.overlay === id ? "border-accent ring-2 ring-accent" : "border-line"}`}
              style={{ background: id === "none" ? "var(--canvas)" : OVERLAYS[id].color }}
            >
              <span className="sr-only">{OVERLAYS[id].label}</span>
            </button>
          ))}
        </div>
        {p.theme === "dark" && (
          <p className="text-xs text-ink-muted">Tints apply in the Warm Paper theme.</p>
        )}
      </fieldset>

      <button
        type="button"
        onClick={p.reset}
        className="self-start rounded-md border border-line px-3 py-1.5 text-ink-muted hover:text-ink"
      >
        Reset to defaults
      </button>
    </div>
  );
}

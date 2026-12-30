"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ttsApi, type ExportFormat } from "@/lib/api";
import { OFFLINE } from "@/lib/platform";
import { usePreferences, type ReadingMode, type ReadingUnit } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";
import { useTts } from "@/lib/stores/tts";
import { readAloud } from "@/lib/tts/controller";
import { UNIT_LABEL } from "@/lib/tts/units";

import { VoiceSelect } from "./VoiceSelect";

const MODES: { id: ReadingMode; label: string }[] = [
  { id: "continuous", label: "Continuous" },
  { id: "self_paced", label: "Self-paced (pause after each unit)" },
  { id: "word_by_word", label: "Word by word" },
];
const BASE_WPM = 160;

function IconButton({
  label,
  onClick,
  children,
  primary,
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={
        primary
          ? "grid size-10 place-items-center rounded-full bg-accent text-accent-ink hover:opacity-90 disabled:opacity-50"
          : "grid size-9 place-items-center rounded-full text-ink-muted hover:bg-panel hover:text-ink disabled:opacity-40"
      }
    >
      {children}
    </button>
  );
}

const svg = (d: string) => (
  <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true">
    <path d={d} />
  </svg>
);

/** Floating read-aloud controls: play, skip, speed, voice, reading mode, export. */
export function PlayerBar() {
  const p = usePreferences();
  const { status, error, estimated, scope } = useTts();
  const doc = useReader((s) => s.doc);
  const [panel, setPanel] = useState<"none" | "options" | "export">("none");
  const [exporting, setExporting] = useState(false);
  const [exportFmt, setExportFmt] = useState<ExportFormat>("mp3");
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const playing = status === "playing" || status === "loading";

  // Space toggles play/pause unless the user is typing or on a control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, button, [contenteditable], [role=button]")) return;
      if (e.code === "Space") {
        e.preventDefault();
        void readAloud.toggle();
      } else if (e.altKey && e.key === "ArrowRight") {
        void readAloud.skip(1);
      } else if (e.altKey && e.key === "ArrowLeft") {
        void readAloud.skip(-1);
      } else if (e.key === "Escape" && status !== "idle") {
        readAloud.stop();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [status]);

  const doExport = async () => {
    if (!doc) return;
    setExporting(true);
    setExportMsg(null);
    try {
      const { blob, filename } = await ttsApi.export({
        document_id: doc.id,
        format: exportFmt,
        voice: p.ttsVoice,
        rate: p.ttsRate,
        pitch: p.ttsPitch,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setExportMsg(`Saved ${filename}`);
    } catch (e) {
      setExportMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  const statusText =
    status === "loading"
      ? "Preparing voice…"
      : status === "waiting"
        ? p.readingMode === "self_paced"
          ? "Paused at end of unit. Press Space to continue."
          : "…"
        : [
            status !== "idle" && scope === "highlights" ? "Reading highlights only." : "",
            status !== "idle" && scope === "selection" ? "Reading the selection." : "",
            estimated && status === "playing" ? "Word timing is approximate for this voice." : "",
          ]
            .filter(Boolean)
            .join(" ");

  return (
    <div data-player className="pointer-events-none sticky bottom-4 z-20 flex flex-col items-center gap-2 px-4">
      {(panel !== "none" || error || statusText) && (
        <div className="pointer-events-auto w-full max-w-xl rounded-xl border border-line bg-elevated p-4 text-sm shadow-lg">
          {error && (
            <p role="alert" className="mb-2">
              {error}{" "}
              {/Gemini|Kokoro|voice/i.test(error) && (
                <Link href="/settings" className="text-accent-text underline">
                  Open voice settings
                </Link>
              )}
            </p>
          )}
          {statusText && !error && (
            <p className="text-ink-muted" role="status" aria-live="polite">
              {statusText}
            </p>
          )}
          {panel === "options" && (
            <div className="mt-1 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-3">
              <label htmlFor="tts-voice">Voice</label>
              <div className="flex items-center gap-2">
                <VoiceSelect
                  id="tts-voice"
                  value={p.ttsVoice}
                  onChange={(v) => {
                    p.set("ttsVoice", v);
                    void readAloud.reload();
                  }}
                  className="min-w-0 flex-1"
                />
                <Link href="/settings" className="whitespace-nowrap text-accent-text underline">
                  Manage
                </Link>
              </div>
              <label htmlFor="tts-mode">Reading mode</label>
              <select
                id="tts-mode"
                value={p.readingMode}
                onChange={(e) => p.set("readingMode", e.target.value as ReadingMode)}
                className="rounded-md border border-line bg-elevated px-2 py-1.5"
              >
                {MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <label htmlFor="tts-unit">Unit</label>
              <select
                id="tts-unit"
                value={p.readingUnit}
                disabled={p.readingMode !== "self_paced"}
                onChange={(e) => p.set("readingUnit", e.target.value as ReadingUnit)}
                className="rounded-md border border-line bg-elevated px-2 py-1.5 disabled:opacity-50"
              >
                {(Object.keys(UNIT_LABEL) as ReadingUnit[]).map((u) => (
                  <option key={u} value={u}>
                    {UNIT_LABEL[u]}
                  </option>
                ))}
              </select>
              <label htmlFor="tts-pitch">Pitch</label>
              <div className="flex items-center gap-2">
                <input
                  id="tts-pitch"
                  type="range"
                  min={-6}
                  max={6}
                  step={1}
                  value={p.ttsPitch}
                  onChange={(e) => p.set("ttsPitch", Number(e.target.value))}
                  onPointerUp={() => void readAloud.reload()}
                  onKeyUp={() => void readAloud.reload()}
                  className="flex-1 accent-accent"
                />
                <span className="w-10 text-right font-mono text-xs">{p.ttsPitch > 0 ? `+${p.ttsPitch}` : p.ttsPitch}</span>
              </div>
              <span>Focus strip</span>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={p.focusStrip}
                  onChange={(e) => p.set("focusStrip", e.target.checked)}
                  className="size-4 accent-accent"
                />
                Show the spoken line in large type
              </label>
              <span>Click to read</span>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={p.clickToRead}
                  onChange={(e) => p.set("clickToRead", e.target.checked)}
                  className="size-4 accent-accent"
                />
                Start reading aloud when I click a word
              </label>
            </div>
          )}
          {panel === "export" && (
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <label htmlFor="export-fmt">Export audio as</label>
              <select
                id="export-fmt"
                value={exportFmt}
                onChange={(e) => setExportFmt(e.target.value as ExportFormat)}
                className="rounded-md border border-line bg-elevated px-2 py-1.5"
              >
                <option value="mp3">MP3</option>
                <option value="m4b">M4B audiobook (chapters)</option>
                <option value="wav">WAV</option>
              </select>
              <button
                type="button"
                onClick={() => void doExport()}
                disabled={exporting}
                className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-ink disabled:opacity-60"
              >
                {exporting ? "Exporting…" : "Export document"}
              </button>
              <p className="w-full text-xs text-ink-muted">
                Uses the current voice, speed and pitch. Zones set to Silent or Ignore are skipped.
              </p>
              {exportMsg && (
                <p className="w-full" role="status">
                  {exportMsg}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <div
        role="toolbar"
        aria-label="Read aloud"
        className="pointer-events-auto flex items-center gap-1 rounded-full border border-line bg-elevated px-2 py-1.5 shadow-lg"
      >
        <IconButton label="Previous paragraph" onClick={() => void readAloud.skip(-1)} disabled={status === "idle"}>
          {svg("M6 6h2v12H6zM9.5 12l8.5 6V6z")}
        </IconButton>
        <IconButton label={playing ? "Pause" : "Read aloud"} onClick={() => void readAloud.toggle()} primary>
          {playing ? svg("M6 5h4v14H6zM14 5h4v14h-4z") : svg("M8 5v14l11-7z")}
        </IconButton>
        <IconButton label="Next paragraph" onClick={() => void readAloud.skip(1)} disabled={status === "idle"}>
          {svg("M16 6h2v12h-2zM6 18l8.5-6L6 6z")}
        </IconButton>
        <IconButton label="Stop" onClick={() => readAloud.stop()} disabled={status === "idle"}>
          {svg("M6 6h12v12H6z")}
        </IconButton>
        <label className="ml-2 flex items-center gap-2 text-sm">
          <span className="sr-only">Speed</span>
          <input
            type="range"
            min={0.5}
            max={3.5}
            step={0.1}
            value={p.ttsRate}
            onChange={(e) => {
              p.set("ttsRate", Number(e.target.value));
              readAloud.setRate();
            }}
            className="w-28 accent-accent"
            aria-valuetext={`${p.ttsRate.toFixed(1)} times, about ${Math.round(p.ttsRate * BASE_WPM)} words per minute`}
          />
          <span className="w-24 font-mono text-xs text-ink-muted">
            {p.ttsRate.toFixed(1)}× ~{Math.round(p.ttsRate * BASE_WPM)}wpm
          </span>
        </label>
        <button
          type="button"
          aria-expanded={panel === "options"}
          onClick={() => setPanel(panel === "options" ? "none" : "options")}
          className="rounded-full px-3 py-1.5 text-sm text-ink-muted hover:bg-panel hover:text-ink aria-expanded:bg-panel aria-expanded:text-ink"
        >
          Voice & mode
        </button>
        {!OFFLINE && (
          <button
            type="button"
            aria-expanded={panel === "export"}
            onClick={() => setPanel(panel === "export" ? "none" : "export")}
            className="rounded-full px-3 py-1.5 text-sm text-ink-muted hover:bg-panel hover:text-ink aria-expanded:bg-panel aria-expanded:text-ink"
          >
            Export
          </button>
        )}
      </div>
    </div>
  );
}

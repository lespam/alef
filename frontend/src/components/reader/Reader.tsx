"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import Link from "next/link";
import { useEffect, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { Icon } from "@/components/Icon";
import { api } from "@/lib/api";
import { openPdf } from "@/lib/pdf";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";
import { readAloud } from "@/lib/tts/controller";

import { FocusStrip } from "./FocusStrip";
import { PdfPage } from "./PdfPage";
import { PlayerBar } from "./PlayerBar";
import { ReflowView } from "./ReflowView";
import { ZonePanel } from "./ZonePanel";

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { id: T; label: string; disabled?: boolean }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-lg bg-panel p-0.5 text-sm">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          disabled={o.disabled}
          onClick={() => onChange(o.id)}
          className={`rounded-md px-2.5 py-1 ${
            value === o.id ? "bg-elevated font-medium text-ink shadow-sm" : "text-ink-muted enabled:hover:text-ink"
          } disabled:opacity-40`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Reader({ documentId }: { documentId: string }) {
  const r = useReader();
  const setPref = usePreferences((s) => s.set);
  const focusStrip = usePreferences((s) => s.focusStrip);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);

  useEffect(() => {
    readAloud.reset();
    void r.open(documentId);
    return () => readAloud.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);

  useEffect(() => {
    if (!r.doc?.has_pdf) return;
    const loaded: { doc?: PDFDocumentProxy } = {};
    openPdf(api.fileUrl(r.doc.id))
      .then((d) => {
        loaded.doc = d;
        setPdf(d);
      })
      .catch((e) => setPdfError(String(e)));
    return () => {
      void loaded.doc?.loadingTask.destroy();
      setPdf(null);
    };
  }, [r.doc?.id, r.doc?.has_pdf]);

  const toggleEdit = () => {
    const on = !r.editMode;
    if (on) readAloud.pause();
    r.setEditMode(on);
    if (on) setPref("inspectorOpen", true);
  };

  const toolbar = (
    <>
      <Link
        href="/"
        className="rounded-md p-2 text-ink-muted hover:bg-panel hover:text-ink"
        aria-label="Back to library"
      >
        <Icon name="chevron" />
      </Link>
      <h1 className="mr-3 min-w-0 truncate text-sm font-medium">{r.doc?.title ?? "Loading…"}</h1>
      {r.doc && (
        <>
          <Segmented
            label="View"
            value={r.viewMode}
            onChange={r.setViewMode}
            options={[
              { id: "page", label: "Page", disabled: !r.doc.has_pdf },
              { id: "reflow", label: "Reflow" },
            ]}
          />
          {r.viewMode === "page" && (
            <>
              <button
                type="button"
                onClick={toggleEdit}
                aria-pressed={r.editMode}
                className={`ml-2 rounded-md px-2.5 py-1 text-sm ${
                  r.editMode ? "bg-accent text-accent-ink" : "text-ink-muted hover:bg-panel hover:text-ink"
                }`}
              >
                Zone Editor
              </button>
              <div className="ml-auto flex items-center gap-1 text-sm" role="group" aria-label="Zoom">
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => r.setZoom(r.zoom - 0.25)}
                  className="rounded-md px-2 py-1 text-ink-muted hover:bg-panel hover:text-ink"
                >
                  −
                </button>
                <span className="w-12 text-center font-mono text-xs" aria-live="polite">
                  {Math.round(r.zoom * 100)}%
                </span>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => r.setZoom(r.zoom + 0.25)}
                  className="rounded-md px-2 py-1 text-ink-muted hover:bg-panel hover:text-ink"
                >
                  +
                </button>
              </div>
            </>
          )}
        </>
      )}
    </>
  );

  const needsOcr = r.doc?.meta.needs_ocr ?? [];

  return (
    <AppShell
      toolbar={toolbar}
      inspectorTabs={r.editMode ? [{ id: "zones", label: "Zones", content: <ZonePanel /> }] : []}
    >
      {focusStrip && !r.editMode && <FocusStrip />}
      <div className="sr-only" role="status" aria-live="polite">
        {r.announcement}
      </div>
      {(r.error || pdfError) && (
        <div role="alert" className="mx-auto mt-4 flex max-w-2xl items-start gap-3 rounded-lg border border-focus bg-elevated px-4 py-3 text-sm">
          <span className="flex-1">{r.error ?? pdfError}</span>
          <button type="button" onClick={r.clearError} className="text-ink-muted hover:text-ink">
            Dismiss
          </button>
        </div>
      )}
      {needsOcr.length > 0 && r.viewMode === "page" && (
        <p className="mx-auto mt-4 max-w-2xl rounded-lg bg-panel px-4 py-3 text-sm">
          {needsOcr.length === 1 ? "1 page has" : `${needsOcr.length} pages have`} no text layer. Install the
          OCR extra (Docling or Tesseract) and reprocess the document to read them aloud.
        </p>
      )}
      {r.viewMode === "reflow" ? (
        <ReflowView />
      ) : (
        <div className="flex flex-col gap-6 px-6 pb-32 pt-8">
          {r.pages.map((p) => (
            <PdfPage key={p.id} pdf={pdf} info={p} />
          ))}
        </div>
      )}
      {r.doc && !r.editMode && <PlayerBar />}
    </AppShell>
  );
}

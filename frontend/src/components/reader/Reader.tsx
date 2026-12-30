"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import Link from "next/link";
import { useEffect, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { Icon } from "@/components/Icon";
import { api, bookmarksApi } from "@/lib/api";
import { currentSearch, OFFLINE } from "@/lib/platform";
import { openPdf } from "@/lib/pdf";
import { goToPlace, readingPosition } from "@/lib/readingPosition";
import { StudyPanel } from "@/components/study/StudyPanel";
import { useAnnotations, type PlaceTool } from "@/lib/stores/annotations";
import { usePlace } from "@/lib/stores/place";
import { useStudy } from "@/lib/stores/study";
import { usePreferences } from "@/lib/stores/preferences";
import { useLocked } from "@/lib/stores/profile";
import { useReader, type ViewMode } from "@/lib/stores/reader";
import { readAloud } from "@/lib/tts/controller";

import { AnnotationEditor } from "./AnnotationEditor";
import { BookmarkButton } from "./BookmarkButton";
import { FocusStrip } from "./FocusStrip";
import { CopilotPanel } from "@/components/ai/CopilotPanel";
import { NotesPanel } from "./NotesPanel";
import { PdfPage } from "./PdfPage";
import { PlayerBar } from "./PlayerBar";
import { ReadingProgress } from "./ReadingProgress";
import { ReflowView } from "./ReflowView";
import { MarkMenu } from "./MarkMenu";
import { SelectionPill } from "./SelectionPill";
import { TouchSelection } from "./TouchSelection";
import { TranslateMenu } from "./TranslateMenu";
import { WordLookup } from "./WordLookup";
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

const PICTURE_TOOL = {
  id: "picture" as PlaceTool,
  label: "Explain a picture",
  d: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9h0",
};
const PLACE_TOOLS: { id: PlaceTool; label: string; d: string }[] = [
  { id: "sticky_note", label: "Sticky note", d: "M5 4h14v11l-5 5H5zM14 20v-5h5" },
  { id: "text_box", label: "Text box", d: "M4 6h16v12H4zM8 10h8M8 14h5" },
  { id: "voice_note", label: "Voice note", d: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" },
];

export function Reader({ documentId }: { documentId: string }) {
  const r = useReader();
  const aiLocked = useLocked("ai_chat");
  const setPref = usePreferences((s) => s.set);
  const focusStrip = usePreferences((s) => s.focusStrip);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const notes = useAnnotations();
  const placeError = usePlace((s) => s.error);

  useEffect(() => {
    void useAnnotations.getState().load(documentId);
    void useStudy.getState().load(documentId);
    void usePlace.getState().load(documentId);
  }, [documentId]);

  // Turning the phone changes the width the page has to fit.
  useEffect(() => {
    const fit = () => useReader.getState().fitWidth();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  // Esc cancels a placement tool.
  useEffect(() => {
    if (!notes.placeTool) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && notes.setPlaceTool(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [notes.placeTool]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // Open at a page (?page=3) or a bookmark (?bookmark=id).
  const ready = r.doc?.id === documentId && r.pages.length > 0;
  useEffect(() => {
    if (!ready) return;
    const q = new URLSearchParams(currentSearch());
    const page = Number(q.get("page"));
    const bookmark = q.get("bookmark");
    if (bookmark) {
      bookmarksApi
        .list(documentId)
        .then((all) => all.find((b) => b.id === bookmark))
        .then((b) => b && goToPlace({ pageIndex: b.page_index, zoneId: b.zone_id, y: b.y }))
        .catch(() => undefined);
    } else if (page > 1) void goToPlace({ pageIndex: page - 1 }).catch(() => undefined);
  }, [ready, documentId]);

  /** Page and Reflow have different heights: stay at the same text when switching. */
  const changeView = (mode: ViewMode) => {
    const here = readingPosition(false);
    r.setViewMode(mode);
    if (here && here.fraction > 0) void goToPlace(here).catch(() => undefined);
  };

  const tools = aiLocked ? PLACE_TOOLS : [...PLACE_TOOLS, PICTURE_TOOL];
  const hint = (id: PlaceTool) => (id === "picture" ? "click a picture or drag a box around it" : "click on the page to place it");

  const toggleEdit = () => {
    const on = !r.editMode;
    if (on) {
      readAloud.pause();
      notes.setPlaceTool(null);
      notes.openEditor(null);
    }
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
      <h1 data-reader-title className="mr-3 min-w-0 max-w-xs truncate text-sm font-medium">{r.doc?.title ?? "Loading…"}</h1>
      {r.doc && (
        <>
          <Segmented
            label="View"
            value={r.viewMode}
            onChange={changeView}
            options={[
              { id: "page", label: "Page", disabled: !r.doc.has_pdf },
              { id: "reflow", label: "Reflow" },
            ]}
          />
          <TranslateMenu doc={r.doc} />
          <BookmarkButton />
          {r.viewMode === "page" && (
            <>
              {!r.editMode && (
                <div role="group" aria-label="Place a note" className="ml-2 flex items-center gap-0.5">
                  {tools.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={notes.placeTool === t.id}
                      aria-label={`${t.label}: ${hint(t.id)}`}
                      title={`${t.label} (${hint(t.id)}; Esc cancels)`}
                      onClick={() => notes.setPlaceTool(notes.placeTool === t.id ? null : t.id)}
                      className={`grid size-8 place-items-center rounded-md ${
                        notes.placeTool === t.id ? "bg-accent text-accent-ink" : "text-ink-muted hover:bg-panel hover:text-ink"
                      }`}
                    >
                      <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                        <path d={t.d} />
                      </svg>
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                data-zone-editor
                onClick={toggleEdit}
                aria-pressed={r.editMode}
                className={`ml-2 shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-sm ${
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
      belowToolbar={<ReadingProgress />}
      inspectorTabs={
        r.editMode
          ? [{ id: "zones", label: "Zones", content: <ZonePanel /> }]
          : [
              { id: "notes", label: "Notes", content: <NotesPanel /> },
              ...(aiLocked ? [] : [{ id: "ai", label: "Ask AI", content: <CopilotPanel /> }]),
              { id: "study", label: "Study", content: <StudyPanel /> },
            ]
      }
    >
      {focusStrip && !r.editMode && <FocusStrip />}
      <div className="sr-only" role="status" aria-live="polite">
        {r.announcement} {notes.announcement}
      </div>
      {notes.placeTool && (
        <p role="status" className="sticky top-2 z-30 mx-auto mt-2 w-fit rounded-full bg-ink px-4 py-1.5 text-sm text-canvas shadow">
          {notes.placeTool === "picture"
            ? "Click a picture, or drag a box around it, to have it explained."
            : `Click on a page to place the ${PLACE_TOOLS.find((t) => t.id === notes.placeTool)?.label.toLowerCase()}.`}{" "}
          Esc cancels.
        </p>
      )}
      {placeError && (
        <p role="alert" className="mx-auto mt-4 max-w-2xl rounded-lg border border-focus bg-elevated px-4 py-3 text-sm">
          {placeError}
        </p>
      )}
      {notes.error && (
        <div role="alert" className="mx-auto mt-4 flex max-w-2xl items-start gap-3 rounded-lg border border-focus bg-elevated px-4 py-3 text-sm">
          <span className="flex-1">{notes.error}</span>
          <button type="button" onClick={notes.clearError} className="text-ink-muted hover:text-ink">
            Dismiss
          </button>
        </div>
      )}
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
          {needsOcr.length === 1 ? "1 page has" : `${needsOcr.length} pages have`} no text layer.{" "}
          {OFFLINE
            ? "This version can't read scanned pages aloud. The version on your computer can."
            : "Install the OCR extra (Docling or Tesseract) and reprocess the document to read them aloud."}
        </p>
      )}
      {r.viewMode === "reflow" ? (
        <ReflowView />
      ) : (
        <div data-pages className="flex flex-col gap-6 px-6 pb-32 pt-8">
          {r.pages.map((p) => (
            <PdfPage key={p.id} pdf={pdf} info={p} />
          ))}
        </div>
      )}
      {r.doc && !r.editMode && <PlayerBar />}
      {!r.editMode && (
        <>
          <TouchSelection />
          <SelectionPill />
          <AnnotationEditor />
          <MarkMenu />
          <WordLookup />
        </>
      )}
    </AppShell>
  );
}

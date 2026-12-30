"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { api, type DocumentSummary } from "@/lib/api";
import { OFFLINE } from "@/lib/platform";
import { languageName } from "@/lib/languages";

const ACCEPT = `.pdf,.epub,.docx,.md,.markdown,.txt,.html,.htm${OFFLINE ? "" : ",.png,.jpg,.jpeg,.tif,.tiff,.bmp,.gif,.webp"}`;
const STATUS_LABEL: Record<DocumentSummary["status"], string> = {
  pending: "Queued",
  processing: "Processing…",
  ready: "Ready",
  failed: "Failed",
};

/** `extra`: more ways to import, shown under "Choose files". */
export function LibraryView({ extra }: { extra?: ReactNode }) {
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      setDocs(await api.documents());
    } catch (e) {
      setError(
        OFFLINE
          ? `Can't open the library on this device. (${String(e)})`
          : `Can't reach the LuminaRead backend. Start it with "make dev-backend". (${String(e)})`,
      );
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll while anything is still being processed.
  const busy = docs?.some((d) => d.status === "pending" || d.status === "processing");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void refresh(), 1500);
    return () => clearInterval(t);
  }, [busy, refresh]);

  const upload = async (files: FileList | File[]) => {
    setError(null);
    for (const file of Array.from(files)) {
      setUploading((n) => n + 1);
      try {
        await api.importDocument(file);
      } catch (e) {
        setError(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    await refresh();
  };

  const remove = async (id: string) => {
    setConfirmDelete(null);
    await api.deleteDocument(id).catch((e) => setError(String(e)));
    await refresh();
  };

  return (
    <div className="mx-auto max-w-4xl px-8 py-10">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void upload(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
          dragOver ? "border-accent bg-panel" : "border-line"
        }`}
      >
        <p className="text-base font-medium">Drop documents here to import</p>
        <p className="text-sm text-ink-muted">PDF, EPUB, Word, Markdown, text{OFFLINE ? " and web pages. They stay on this device." : ", web pages and scanned images"}</p>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="mt-1 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-ink hover:opacity-90"
        >
          Choose files
        </button>
        {extra}
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          aria-label="Choose files to import"
          onChange={(e) => {
            if (e.target.files?.length) void upload(e.target.files);
            e.target.value = "";
          }}
        />
        <p className="sr-only" role="status" aria-live="polite">
          {uploading ? `Uploading ${uploading} file${uploading > 1 ? "s" : ""}` : ""}
        </p>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-lg border border-focus bg-elevated px-4 py-3 text-sm">
          {error}
        </p>
      )}

      <h2 className="mb-3 mt-10 text-xs font-semibold uppercase tracking-wider text-ink-muted">Documents</h2>
      {docs === null && !error && <p className="text-ink-muted">Loading…</p>}
      {docs?.length === 0 && <p className="text-ink-muted">No documents yet. Import one to start reading.</p>}
      <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-elevated">
        {docs?.map((d) => (
          <li key={d.id} className="flex items-center gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
              {d.status === "ready" ? (
                <Link href={`/read/${d.id}`} className="block truncate font-medium text-accent-text hover:underline">
                  {d.title}
                </Link>
              ) : (
                <span className="block truncate font-medium">{d.title}</span>
              )}
              <span className="text-xs text-ink-muted">
                {d.source_type.toUpperCase()} · {d.page_count} {d.page_count === 1 ? "page" : "pages"}
                {d.author ? ` · ${d.author}` : ""}
                {d.translated_from ? ` · ${languageName(d.language)} translation of “${d.translated_from}”` : ""}
              </span>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs ${
                d.status === "failed" ? "bg-panel text-ink ring-1 ring-focus" : "bg-panel text-ink-muted"
              }`}
            >
              {STATUS_LABEL[d.status]}
            </span>
            {confirmDelete === d.id ? (
              <span className="flex gap-1 text-sm">
                <button type="button" onClick={() => void remove(d.id)} className="rounded-md px-2 py-1 font-medium hover:bg-panel">
                  Confirm delete
                </button>
                <button type="button" onClick={() => setConfirmDelete(null)} className="rounded-md px-2 py-1 text-ink-muted hover:bg-panel">
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(d.id)}
                className="rounded-md px-2 py-1 text-sm text-ink-muted hover:bg-panel hover:text-ink"
                aria-label={`Delete ${d.title}`}
              >
                Delete
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

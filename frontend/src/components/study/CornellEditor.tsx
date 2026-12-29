"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { Icon } from "@/components/Icon";
import { studyApi, type CornellNote, type CornellRow } from "@/lib/api";
import { speak, stopSpeaking } from "@/lib/tts/speak";

const area =
  "block w-full resize-none rounded-md border border-transparent bg-transparent px-2 py-1.5 text-ink hover:border-line focus:border-accent focus:bg-canvas";
const btn = "rounded-md px-2.5 py-1.5 text-sm";

function AutoText({
  value,
  onChange,
  label,
  className = "",
  minRows = 2,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  className?: string;
  minRows?: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  return (
    <textarea ref={ref} aria-label={label} rows={minRows} value={value} onChange={(e) => onChange(e.target.value)} className={`${area} ${className}`} />
  );
}

const newRow = (): CornellRow => ({ id: crypto.randomUUID(), cue: "", note: "", source: null });

/** Full-page Cornell notes: cues | notes, summary, autosave, read aloud, Markdown export. */
export function CornellEditor({ noteId }: { noteId: string }) {
  const router = useRouter();
  const [note, setNote] = useState<CornellNote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving">("saved");
  const [speaking, setSpeaking] = useState<number | null>(null); // row index, -1 = summary
  const timer = useRef(0);
  const latest = useRef<CornellNote | null>(null);
  const speakGen = useRef(0);

  useEffect(() => {
    studyApi
      .cornell(noteId)
      .then((n) => {
        latest.current = n;
        setNote(n);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    return () => stopSpeaking();
  }, [noteId]);

  const save = useCallback(async () => {
    const n = latest.current;
    if (!n) return;
    setSaveState("saving");
    try {
      await studyApi.cornellUpdate(n.id, { title: n.title || "Untitled", rows: n.rows, summary: n.summary });
      setSaveState((s) => (s === "saving" ? "saved" : s));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaveState("dirty");
    }
  }, []);

  // Save pending edits when leaving the page.
  useEffect(() => {
    const flush = () => {
      if (timer.current) {
        window.clearTimeout(timer.current);
        timer.current = 0;
        void save();
      }
    };
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [save]);

  const change = (patch: Partial<CornellNote>) => {
    setNote((n) => {
      if (!n) return n;
      const next = { ...n, ...patch };
      latest.current = next;
      return next;
    });
    setSaveState("dirty");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      void save();
    }, 700);
  };

  const setRow = (i: number, patch: Partial<CornellRow>) =>
    note && change({ rows: note.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const move = (i: number, d: number) => {
    if (!note) return;
    const rows = [...note.rows];
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j], rows[i]];
    change({ rows });
  };

  const sync = async () => {
    if (!note) return;
    await save();
    try {
      const n = await studyApi.cornellSync(note.id);
      latest.current = n;
      setNote(n);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const readAloud = async () => {
    if (!note) return;
    if (speaking !== null) {
      speakGen.current++;
      stopSpeaking();
      setSpeaking(null);
      return;
    }
    const gen = ++speakGen.current;
    try {
      for (let i = 0; i < note.rows.length; i++) {
        const r = note.rows[i];
        const text = [r.cue, r.note].filter((x) => x.trim()).join(". ");
        if (!text) continue;
        setSpeaking(i);
        await speak(text);
        if (gen !== speakGen.current) return;
      }
      if (note.summary.trim()) {
        setSpeaking(-1);
        await speak(`Summary. ${note.summary}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (gen === speakGen.current) setSpeaking(null);
    }
  };

  const remove = async () => {
    if (!note) return;
    window.clearTimeout(timer.current);
    timer.current = 0;
    await studyApi.cornellDelete(note.id);
    router.push(note.document_id ? `/read/${note.document_id}` : "/study");
  };

  const toolbar = (
    <>
      <Link
        href={note?.document_id ? `/read/${note.document_id}` : "/study"}
        className="rounded-md p-2 text-ink-muted hover:bg-panel hover:text-ink"
        aria-label={note?.document_id ? "Back to the document" : "Back to Extracted Notes"}
      >
        <Icon name="chevron" />
      </Link>
      <h1 className="mr-3 min-w-0 truncate text-sm font-medium">Cornell notes</h1>
      <span role="status" className="text-xs text-ink-muted">
        {saveState === "saving" ? "Saving…" : saveState === "dirty" ? "Unsaved changes" : note ? "All changes saved" : ""}
      </span>
      {note && (
        <div className="ml-auto flex items-center gap-1">
          <button type="button" onClick={() => void readAloud()} aria-pressed={speaking !== null} className={`${btn} text-ink-muted hover:bg-panel hover:text-ink`}>
            {speaking !== null ? "Stop reading" : "Read aloud"}
          </button>
          {note.document_id && (
            <button type="button" onClick={() => void sync()} className={`${btn} text-ink-muted hover:bg-panel hover:text-ink`} title="Add rows for notes you made after creating this sheet">
              Add new notes
            </button>
          )}
          <a href={studyApi.cornellExportUrl(note.id)} download onClick={() => void save()} className={`${btn} text-ink-muted hover:bg-panel hover:text-ink`}>
            Download .md
          </a>
          <button type="button" onClick={() => void remove()} className={`${btn} text-ink-muted hover:bg-panel hover:text-annot-strike`}>
            Delete
          </button>
        </div>
      )}
    </>
  );

  return (
    <AppShell toolbar={toolbar}>
      <div className="mx-auto max-w-5xl px-8 pb-24 pt-8">
        {error && (
          <p role="alert" className="mb-4 rounded-lg border border-focus bg-elevated px-4 py-3 text-sm">
            {error}
          </p>
        )}
        {!note && !error && <p className="text-ink-muted">Loading…</p>}
        {note && (
          <>
            <input
              aria-label="Title"
              value={note.title}
              onChange={(e) => change({ title: e.target.value })}
              className="mb-6 w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-2xl font-semibold hover:border-line focus:border-accent"
            />
            <div className="overflow-hidden rounded-xl border border-line bg-elevated">
              <div className="grid grid-cols-[minmax(10rem,30%)_1fr_auto] border-b border-line bg-panel text-xs font-semibold uppercase tracking-wider text-ink-muted">
                <div className="px-4 py-2">Cues and questions</div>
                <div className="border-l border-line px-4 py-2">Notes</div>
                <div className="w-28" />
              </div>
              <ol>
                {note.rows.map((r, i) => (
                  <li
                    key={r.id}
                    className={`grid grid-cols-[minmax(10rem,30%)_1fr_auto] border-b border-line last:border-b-0 ${speaking === i ? "bg-tts-sentence" : ""}`}
                  >
                    <div className="p-2">
                      <AutoText label={`Cue ${i + 1}`} value={r.cue} onChange={(v) => setRow(i, { cue: v })} className="font-medium" />
                    </div>
                    <div className="border-l border-line p-2">
                      <AutoText label={`Note ${i + 1}`} value={r.note} onChange={(v) => setRow(i, { note: v })} />
                      {typeof r.source?.page_index === "number" && note.document_id && (
                        <Link href={`/read/${note.document_id}`} className="ml-2 text-xs text-accent-text hover:underline">
                          from page {r.source.page_index + 1}
                        </Link>
                      )}
                    </div>
                    <div className="flex w-28 items-start justify-end gap-0.5 p-2 text-ink-muted">
                      <button type="button" aria-label={`Move row ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)} className="rounded px-1.5 py-1 hover:bg-panel hover:text-ink disabled:opacity-30">
                        ↑
                      </button>
                      <button type="button" aria-label={`Move row ${i + 1} down`} disabled={i === note.rows.length - 1} onClick={() => move(i, 1)} className="rounded px-1.5 py-1 hover:bg-panel hover:text-ink disabled:opacity-30">
                        ↓
                      </button>
                      <button type="button" aria-label={`Delete row ${i + 1}`} onClick={() => change({ rows: note.rows.filter((_, j) => j !== i) })} className="rounded px-1.5 py-1 hover:bg-panel hover:text-annot-strike">
                        ×
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            <button type="button" onClick={() => change({ rows: [...note.rows, newRow()] })} className={`${btn} mt-3 text-accent-text hover:bg-panel`}>
              + Add row
            </button>
            <section aria-labelledby="cornell-summary" className={`mt-8 rounded-xl border border-line bg-elevated p-4 ${speaking === -1 ? "bg-tts-sentence" : ""}`}>
              <h2 id="cornell-summary" className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                Summary
              </h2>
              <AutoText label="Summary" minRows={4} value={note.summary} onChange={(v) => change({ summary: v })} />
              {!note.summary && <p className="px-2 text-sm text-ink-muted">Write the main ideas in your own words.</p>}
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}

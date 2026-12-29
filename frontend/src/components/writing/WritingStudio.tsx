"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { Icon } from "@/components/Icon";
import { CitationsPanel } from "@/components/writing/CitationsPanel";
import { DraftEditor, type DraftEditorHandle } from "@/components/writing/DraftEditor";
import { MindMapCanvas } from "@/components/writing/MindMapCanvas";
import { OutlineEditor } from "@/components/writing/OutlineEditor";
import { SpellCheckPanel } from "@/components/writing/SpellCheckPanel";
import { WritingHelpPanel } from "@/components/writing/WritingHelpPanel";
import { writingApi, type MindMap } from "@/lib/api";
import { LANGUAGES } from "@/lib/languages";
import { usePreferences } from "@/lib/stores/preferences";
import { OFFLINE } from "@/lib/platform";
import { useLocked } from "@/lib/stores/profile";

type View = "map" | "outline" | "draft";
type Editable = Pick<MindMap, "title" | "nodes" | "edges" | "outline" | "draft_markdown">;

const STEPS: { id: View; n: number; label: string }[] = [
  { id: "map", n: 1, label: "Brainstorm" },
  { id: "outline", n: 2, label: "Outline" },
  { id: "draft", n: 3, label: "Draft" },
];

function WritingSettings() {
  const p = usePreferences();
  return (
    <div className="space-y-4 p-4 text-sm">
      <label className="block">
        <span className="text-xs font-medium text-ink-muted">Writing language</span>
        <select
          value={p.writingLanguage}
          onChange={(e) => p.set("writingLanguage", e.target.value)}
          className="mt-1 block w-full rounded-md border border-line bg-canvas px-2 py-1.5"
        >
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-xs text-ink-muted">Used for predictions, spelling, dictation and speech.</span>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={p.wordPrediction} onChange={(e) => p.set("wordPrediction", e.target.checked)} />
        Show word prediction
      </label>
      {!OFFLINE && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={p.predictionCloud} onChange={(e) => p.set("predictionCloud", e.target.checked)} />
          Smarter predictions with Gemini (cloud)
        </label>
      )}
    </div>
  );
}

/** Brainstorm → Outline → Split-screen Draft, with autosave. */
export function WritingStudio({ mapId }: { mapId: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const aiLocked = useLocked("ai_chat");
  const [map, setMap] = useState<MindMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving">("saved");
  const view = (params.get("view") as View) || "map";
  const pending = useRef<Partial<Editable>>({});
  const timer = useRef(0);
  const draftRef = useRef<DraftEditorHandle>(null);

  useEffect(() => {
    writingApi
      .get(mapId)
      .then(setMap)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [mapId]);

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    const patch = pending.current;
    pending.current = {};
    if (!Object.keys(patch).length) return;
    setSaveState("saving");
    try {
      // Topic words follow the map, so prediction learns new idea labels.
      const saved = await writingApi.update(mapId, patch);
      setMap((m) => (m ? { ...m, topic_words: saved.topic_words, updated_at: saved.updated_at } : m));
      setSaveState(Object.keys(pending.current).length ? "dirty" : "saved");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaveState("dirty");
    }
  }, [mapId]);

  useEffect(() => {
    const onUnload = () => void flush();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      void flush();
    };
  }, [flush]);

  const change = useCallback(
    (patch: Partial<Editable>) => {
      setMap((m) => (m ? { ...m, ...patch } : m));
      // Selection state is UI-only: strip it before saving.
      const clean = { ...patch };
      if (clean.nodes) clean.nodes = clean.nodes.map(({ selected: _s, dragging: _d, measured: _m, ...n }) => n) as typeof clean.nodes;
      if (clean.edges) clean.edges = clean.edges.map(({ selected: _s, ...e }) => e) as typeof clean.edges;
      pending.current = { ...pending.current, ...clean };
      setSaveState("dirty");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), 800);
    },
    [flush],
  );

  const setView = (v: View) => router.replace(`/write/${mapId}?view=${v}`);

  const convert = async () => {
    await flush();
    try {
      const m = await writingApi.toOutline(mapId);
      setMap((cur) => (cur ? { ...cur, outline: m.outline } : m));
      setView("outline");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const insertOutline = async () => {
    await flush();
    const { markdown } = await writingApi.scaffold(mapId);
    change({ draft_markdown: markdown });
  };

  if (error && !map) {
    return (
      <AppShell>
        <p className="p-8 text-annot-strike">{error}</p>
      </AppShell>
    );
  }
  if (!map) {
    return (
      <AppShell>
        <p className="p-8 text-ink-muted">Loading…</p>
      </AppShell>
    );
  }

  const tabs =
    view === "draft"
      ? [
          ...(aiLocked ? [] : [{ id: "help", label: "Help", content: <WritingHelpPanel text={map.draft_markdown} /> }]),
          { id: "spelling", label: "Spelling", content: <SpellCheckPanel text={map.draft_markdown} /> },
          { id: "citations", label: "Citations", content: <CitationsPanel draft={map.draft_markdown} /> },
          { id: "writing", label: "Writing", content: <WritingSettings /> },
        ]
      : [{ id: "writing", label: "Writing", content: <WritingSettings /> }];

  return (
    <AppShell
      inspectorTabs={tabs}
      toolbar={
        <a href={writingApi.exportUrl(mapId)} className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm hover:bg-panel">
          <Icon name="download" className="size-4" /> Export
        </a>
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
          <Link href="/write" className="text-sm text-accent-text hover:underline">
            ← Writing Studio
          </Link>
          <input
            aria-label="Title"
            value={map.title}
            onChange={(e) => change({ title: e.target.value || "Untitled" })}
            className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 text-lg font-semibold hover:border-line focus:border-accent"
          />
          <nav aria-label="Writing steps" className="flex items-center gap-1">
            {STEPS.map((s, i) => (
              <span key={s.id} className="flex items-center gap-1">
                {i > 0 && <span className="text-ink-muted" aria-hidden="true">→</span>}
                <button
                  type="button"
                  aria-current={view === s.id ? "step" : undefined}
                  onClick={() => setView(s.id)}
                  className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm ${
                    view === s.id ? "bg-accent font-medium text-accent-ink" : "text-ink-muted hover:bg-panel hover:text-ink"
                  }`}
                >
                  <span className="font-mono text-xs">{s.n}</span> {s.label}
                </button>
              </span>
            ))}
          </nav>
          <span className="w-16 text-right text-xs text-ink-muted" aria-live="polite">
            {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : "Edited"}
          </span>
        </header>
        {error && <p className="border-b border-line px-5 py-1 text-sm text-annot-strike">{error}</p>}

        <div className="min-h-0 flex-1">
          {view === "map" && (
            <MindMapCanvas nodes={map.nodes} edges={map.edges} onChange={(nodes, edges) => change({ nodes, edges })} onConvert={() => void convert()} />
          )}
          {view === "outline" && (
            <div className="mx-auto max-w-3xl overflow-y-auto px-6 py-6">
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <p className="flex-1 text-sm text-ink-muted">Your map as an outline. Edit, reorder and indent freely.</p>
                <button type="button" onClick={() => void convert()} className="rounded-md border border-line px-3 py-1.5 text-sm hover:bg-panel">
                  Rebuild from map
                </button>
                <button type="button" onClick={() => setView("draft")} className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink">
                  <Icon name="split" className="size-4" /> Open outline + draft
                </button>
              </div>
              <OutlineEditor outline={map.outline} onChange={(outline) => change({ outline })} />
            </div>
          )}
          {view === "draft" && (
            <div className="grid h-full min-h-0 grid-cols-[minmax(14rem,22rem)_1fr]">
              <aside aria-label="Outline" className="min-h-0 overflow-y-auto border-r border-line bg-panel p-3">
                <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">Outline</h2>
                {map.outline.length ? (
                  <OutlineEditor compact outline={map.outline} onChange={(outline) => change({ outline })} onJump={(t) => draftRef.current?.jumpTo(t)} />
                ) : (
                  <p className="px-1 text-sm text-ink-muted">No outline yet. Build one from the map in step 2.</p>
                )}
              </aside>
              <DraftEditor
                ref={draftRef}
                mapId={mapId}
                value={map.draft_markdown}
                onChange={(draft_markdown) => change({ draft_markdown })}
                onInsertOutline={() => void insertOutline()}
                hasOutline={map.outline.length > 0}
              />
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}

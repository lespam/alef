"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { Icon } from "@/components/Icon";
import { sketchesApi, type SketchSummary } from "@/lib/api";

/** Sketch boards home: new board, reopen or delete one. */
export function SketchLibrary() {
  const router = useRouter();
  const [list, setList] = useState<SketchSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = () => sketchesApi.list().then(setList).catch((e) => setError(String(e)));
  useEffect(() => {
    void load();
  }, []);

  return (
    <AppShell toolbar={<h1 className="px-2 text-sm font-medium">Sketches</h1>}>
      <div className="mx-auto max-w-4xl space-y-6 px-8 py-8">
        <div className="flex items-center gap-3">
          <p className="flex-1 text-sm text-ink-muted">Draw diagrams, timelines and ideas freely. Boards save on this computer and go to Obsidian with your notes.</p>
          <button
            type="button"
            onClick={async () => {
              const s = await sketchesApi.create("Untitled sketch");
              router.push(`/sketch/${s.id}`);
            }}
            className="inline-flex items-center gap-1 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink"
          >
            <Icon name="plus" className="size-4" />
            New sketch
          </button>
        </div>
        {error && <p className="text-sm text-annot-strike">{error}</p>}
        <ul className="divide-y divide-line rounded-xl border border-line bg-elevated">
          {list.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-3 text-sm">
              <Link href={`/sketch/${s.id}`} className="flex-1 font-medium hover:underline">
                {s.title}
              </Link>
              <span className="text-xs text-ink-muted">{new Date(s.updated_at).toLocaleDateString()}</span>
              <button
                type="button"
                aria-label={`Delete ${s.title}`}
                onClick={() => void sketchesApi.remove(s.id).then(load)}
                className="rounded-md p-1.5 text-ink-muted hover:bg-panel hover:text-ink"
              >
                <Icon name="trash" className="size-4" />
              </button>
            </li>
          ))}
          {list.length === 0 && <li className="px-4 py-3 text-sm text-ink-muted">No sketches yet.</li>}
        </ul>
      </div>
    </AppShell>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { Icon } from "@/components/Icon";
import { writingApi, type MindMapSummary } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";

const DESCRIPTIONS: Record<string, string> = {
  blank: "Start with one idea and branch out.",
  essay: "Thesis, three reasons with evidence, conclusion.",
  research: "Question, background, sources, findings, analysis.",
  compare: "Two subjects, what is alike and what is different.",
  cause_effect: "An event, its causes, effects and solutions.",
  narrative: "Characters, setting, problem, events, resolution.",
};

/** Writing Studio home: start a map from a template, reopen a project. */
export function WritingLibrary() {
  const router = useRouter();
  const lang = usePreferences((s) => s.writingLanguage);
  const [templates, setTemplates] = useState<{ key: string; label: string }[]>([]);
  const [maps, setMaps] = useState<MindMapSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    writingApi.templates(lang).then(setTemplates).catch(() => undefined);
    writingApi.list().then(setMaps).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [lang]);

  const create = async (template: string) => {
    setBusy(true);
    try {
      const m = await writingApi.create({ template, language: lang });
      router.push(`/write/${m.id}?view=map`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    await writingApi.remove(id);
    setMaps((l) => l.filter((m) => m.id !== id));
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-5xl space-y-10 px-6 py-8">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">Writing Studio</h1>
          <p className="mt-1 text-ink-muted">Brainstorm on a mind map, turn it into an outline, then write your draft beside it.</p>
        </header>
        {error && <p className="text-annot-strike">{error}</p>}

        <section aria-labelledby="start-heading">
          <h2 id="start-heading" className="mb-3 text-sm font-semibold uppercase tracking-wide text-ink-muted">
            Start something new
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {templates.map((t) => (
              <li key={t.key}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void create(t.key)}
                  className="flex h-full w-full flex-col items-start gap-1 rounded-xl border border-line bg-elevated p-4 text-left hover:border-accent"
                >
                  <span className="flex items-center gap-2 font-medium">
                    <Icon name={t.key === "blank" ? "plus" : "mindmap"} className="size-4" /> {t.label}
                  </span>
                  <span className="text-sm text-ink-muted">{DESCRIPTIONS[t.key]}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="recent-heading">
          <h2 id="recent-heading" className="mb-3 text-sm font-semibold uppercase tracking-wide text-ink-muted">
            Your writing
          </h2>
          {maps.length === 0 ? (
            <p className="text-ink-muted">Nothing yet. Pick a template above.</p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line bg-elevated">
              {maps.map((m) => (
                <li key={m.id} className="flex items-center gap-3 px-4 py-3">
                  <Link href={`/write/${m.id}?view=map`} className="flex-1 font-medium hover:underline">
                    {m.title}
                  </Link>
                  <span className="text-xs text-ink-muted">{new Date(m.updated_at).toLocaleDateString()}</span>
                  <Link href={`/write/${m.id}?view=draft`} className="rounded-md px-2 py-1 text-sm text-accent-text hover:bg-panel">
                    Draft
                  </Link>
                  <button type="button" aria-label={`Delete ${m.title}`} onClick={() => void remove(m.id)} className="grid size-8 place-items-center rounded-md text-ink-muted hover:bg-panel hover:text-ink">
                    <Icon name="trash" className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}

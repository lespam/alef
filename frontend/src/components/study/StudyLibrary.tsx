"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { api, studyApi, type CornellNote, type DocumentSummary, type VocabEntry } from "@/lib/api";
import { goTo } from "@/lib/platform";

import { VocabCard } from "./VocabCard";

const btn = "rounded-md px-2.5 py-1.5 text-sm";

/** "Extracted Notes": every Cornell sheet and vocabulary word, filterable by document. */
export function StudyLibrary() {
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [cornell, setCornell] = useState<CornellNote[]>([]);
  const [vocab, setVocab] = useState<VocabEntry[]>([]);
  const [docFilter, setDocFilter] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.documents(), studyApi.cornellList(), studyApi.vocabList()])
      .then(([d, c, v]) => {
        setDocs(d);
        setCornell(c);
        setVocab(v);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const titles = useMemo(() => new Map(docs.map((d) => [d.id, d.title])), [docs]);
  const match = (id: string | null) => !docFilter || id === docFilter;
  const sheets = cornell.filter((n) => match(n.document_id));
  const words = vocab.filter((v) => match(v.document_id));

  const newBlank = async () => {
    const n = await studyApi.cornellCreate({ document_id: docFilter || null, from_annotations: !!docFilter });
    goTo(`/study/cornell/${n.id}`);
  };

  return (
    <AppShell toolbar={<h1 className="px-2 text-sm font-medium">Extracted Notes</h1>}>
      <div className="mx-auto max-w-5xl space-y-8 px-8 pb-24 pt-8">
        {error && (
          <p role="alert" className="rounded-lg border border-focus bg-elevated px-4 py-3 text-sm">
            {error}
          </p>
        )}
        <label className="flex items-center gap-2 text-sm">
          <span className="text-ink-muted">Document</span>
          <select value={docFilter} onChange={(e) => setDocFilter(e.target.value)} className="rounded-md border border-line bg-canvas px-2 py-1">
            <option value="">All documents</option>
            {docs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </label>

        <section aria-labelledby="lib-cornell">
          <div className="mb-3 flex items-center gap-3">
            <h2 id="lib-cornell" className="flex-1 text-lg font-semibold">
              Cornell notes
            </h2>
            <button type="button" onClick={() => void newBlank()} className={`${btn} bg-accent text-accent-ink hover:opacity-90`}>
              {docFilter ? "New sheet from this document's notes" : "New blank sheet"}
            </button>
          </div>
          {!sheets.length && <p className="text-sm text-ink-muted">No Cornell notes yet. Open a document and use the Study tab.</p>}
          <ul className="grid gap-3 sm:grid-cols-2">
            {sheets.map((n) => (
              <li key={n.id}>
                <Link href={`/study/cornell/${n.id}`} className="block rounded-xl border border-line bg-elevated p-4 hover:border-accent">
                  <p className="font-medium">{n.title}</p>
                  <p className="mt-1 text-sm text-ink-muted">
                    {n.rows.length} rows · {n.document_id ? titles.get(n.document_id) ?? "Document" : "No document"}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="lib-vocab">
          <div className="mb-3 flex items-center gap-3">
            <h2 id="lib-vocab" className="flex-1 text-lg font-semibold">
              Vocabulary ({words.length})
            </h2>
            {words.length > 0 && (
              <>
                <a href={studyApi.vocabExportUrl(docFilter || undefined, "md")} download className={`${btn} text-accent-text hover:bg-panel`}>
                  Download .md
                </a>
                <a href={studyApi.vocabExportUrl(docFilter || undefined, "csv")} download className={`${btn} text-accent-text hover:bg-panel`}>
                  Download .csv
                </a>
              </>
            )}
          </div>
          {!words.length && <p className="text-sm text-ink-muted">No words yet. Select a word while reading and open the dictionary.</p>}
          <ul className="grid gap-3 sm:grid-cols-2">
            {words.map((e) => (
              <VocabCard
                key={e.id}
                e={e}
                onSave={async (p) => {
                  const u = await studyApi.vocabUpdate(e.id, p);
                  setVocab((vs) => vs.map((x) => (x.id === e.id ? u : x)));
                }}
                onDelete={() => void studyApi.vocabDelete(e.id).then(() => setVocab((vs) => vs.filter((x) => x.id !== e.id)))}
              />
            ))}
          </ul>
        </section>
      </div>
    </AppShell>
  );
}

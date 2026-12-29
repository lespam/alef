"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { studyApi } from "@/lib/api";
import { useLocked } from "@/lib/stores/profile";
import { useStudy } from "@/lib/stores/study";

import { PracticeQuestions } from "./PracticeQuestions";
import { VocabCard } from "./VocabCard";

const h3 = "mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted";
const btn = "rounded-md px-2.5 py-1.5 text-sm";

/** Reader inspector tab: this document's Cornell notes and vocabulary. */
export function StudyPanel() {
  const s = useStudy();
  const router = useRouter();
  const aiLocked = useLocked("ai_chat");

  const newCornell = async () => {
    const n = await s.createCornell();
    if (n) router.push(`/study/cornell/${n.id}`);
  };

  return (
    <div className="space-y-6 text-sm">
      {s.error && (
        <p role="alert" className="rounded-md border border-focus px-3 py-2">
          {s.error}{" "}
          <button type="button" onClick={s.clearError} className="text-ink-muted underline">
            Dismiss
          </button>
        </p>
      )}

      {!aiLocked && <PracticeQuestions />}

      <section aria-labelledby="study-cornell">
        <h3 id="study-cornell" className={h3}>
          Cornell notes
        </h3>
        <p className="mb-2 text-ink-muted">
          Turns your highlights, footnotes, questions and sticky notes into a cue and notes sheet with a summary.
        </p>
        <button type="button" disabled={s.busy || !s.documentId} onClick={() => void newCornell()} className={`${btn} bg-accent text-accent-ink hover:opacity-90 disabled:opacity-50`}>
          New Cornell notes from my notes
        </button>
        {s.cornell.length > 0 && (
          <ul className="mt-3 space-y-1">
            {s.cornell.map((n) => (
              <li key={n.id}>
                <Link href={`/study/cornell/${n.id}`} className="flex items-center justify-between rounded-md px-2 py-1.5 hover:bg-elevated">
                  <span className="truncate">{n.title}</span>
                  <span className="ml-2 shrink-0 text-xs text-ink-muted">{n.rows.length} rows</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="study-vocab">
        <h3 id="study-vocab" className={h3}>
          Vocabulary ({s.vocab.length})
        </h3>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={s.busy} onClick={() => void s.vocabFromHighlights()} className={`${btn} border border-line hover:bg-elevated disabled:opacity-50`}>
            Add words highlighted as Vocabulary
          </button>
          {s.vocab.length > 0 && s.documentId && (
            <>
              <a href={studyApi.vocabExportUrl(s.documentId, "md")} download className={`${btn} text-accent-text hover:bg-elevated`}>
                Download .md
              </a>
              <a href={studyApi.vocabExportUrl(s.documentId, "csv")} download className={`${btn} text-accent-text hover:bg-elevated`}>
                Download .csv
              </a>
            </>
          )}
        </div>
        <p role="status" className="mt-2 text-xs text-ink-muted">
          {s.message}
        </p>
        {!s.vocab.length && (
          <p className="mt-2 text-ink-muted">Select a word and choose the dictionary button to look it up and add it here.</p>
        )}
        <ul className="mt-3 space-y-2">
          {s.vocab.map((e) => (
            <VocabCard key={e.id} e={e} onSave={(p) => s.updateVocab(e.id, p)} onDelete={() => void s.removeVocab(e.id)} />
          ))}
        </ul>
      </section>
    </div>
  );
}

"use client";

import { useState } from "react";

import { aiApi, annotationsApi, type QuizQuestion } from "@/lib/api";
import { useAnnotations } from "@/lib/stores/annotations";
import { usePlace } from "@/lib/stores/place";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";

const btn = "rounded-md px-2.5 py-1.5 text-sm";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const TYPE_LABEL = { multiple_choice: "Multiple choice", true_false: "True or false", short_answer: "Short answer" };

function answerText(q: QuizQuestion) {
  const { question_type, answer, choices } = q.body;
  if (question_type === "multiple_choice") return choices[answer as number];
  if (question_type === "true_false") return answer ? "True" : "False";
  return (answer as string[]).join(" / ");
}

/** The AI suggests questions; the person picks which ones become question bubbles. */
export function PracticeQuestions() {
  const doc = useReader((s) => s.doc);
  const page = usePlace((s) => s.position?.pageIndex ?? 0);
  const [scope, setScope] = useState<"page" | "document">("page");
  const [count, setCount] = useState(5);
  const [found, setFound] = useState<{ q: QuizQuestion; keep: boolean }[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  if (!doc) return null;

  const suggest = async () => {
    setBusy(true);
    setMsg("");
    const { aiLanguage, aiLevel } = usePreferences.getState();
    try {
      const r = await aiApi.quiz({
        document_id: doc.id,
        page_index: scope === "page" ? page : null,
        count,
        language: aiLanguage,
        level: aiLevel,
      });
      setFound(r.questions.map((q) => ({ q, keep: true })));
      setNote(`${r.local ? "On this device" : "Cloud"} · ${r.provider} ${r.model}`);
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    setBusy(true);
    setMsg("");
    let left = found;
    let n = 0;
    try {
      for (const item of found.filter((f) => f.keep)) {
        await annotationsApi.create({
          document_id: doc.id,
          page_index: item.q.page_index,
          type: "bubble_note",
          anchor: { word_ids: item.q.word_ids },
          body: item.q.body,
        });
        n += 1;
        left = left.filter((f) => f !== item);
      }
      left = [];
      setMsg(`Added ${n} ${n === 1 ? "question" : "questions"}. Click a “?” in the text to answer it.`);
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setFound(left); // on an error, what wasn't added stays in the list
      if (n) await useAnnotations.getState().load(doc.id);
      setBusy(false);
    }
  };

  const kept = found.filter((f) => f.keep).length;
  return (
    <section aria-labelledby="study-quiz">
      <h3 id="study-quiz" className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
        Practice questions
      </h3>
      <p className="mb-2 text-ink-muted">AI suggests questions about the text. You choose which ones to add as question bubbles.</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-ink-muted">
          About
          <select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} className="rounded-md border border-line bg-canvas px-2 py-1.5 text-sm text-ink">
            <option value="page">This page ({page + 1})</option>
            <option value="document">Whole document</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-muted">
          How many
          <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="rounded-md border border-line bg-canvas px-2 py-1.5 text-sm text-ink">
            {[3, 5, 8, 12].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button type="button" disabled={busy} onClick={() => void suggest()} className={`${btn} bg-accent text-accent-ink hover:opacity-90 disabled:opacity-50`}>
          {busy ? "Working…" : "Suggest questions"}
        </button>
      </div>
      <p role="status" className="mt-2">
        {msg}
      </p>
      {found.length > 0 && (
        <>
          <ul className="mt-2 space-y-2">
            {found.map((f, i) => (
              <li key={i} className="rounded-lg border border-line bg-elevated p-3">
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={f.keep}
                    onChange={(e) => setFound(found.map((x) => (x === f ? { ...x, keep: e.target.checked } : x)))}
                    className="mt-1 size-4 shrink-0 accent-accent"
                  />
                  <span>
                    {f.q.body.prompt}
                    <span className="block text-xs text-ink-muted">
                      {TYPE_LABEL[f.q.body.question_type]} · page {f.q.page_index + 1}
                    </span>
                  </span>
                </label>
                <details className="ml-6 mt-1 text-xs">
                  <summary className="cursor-pointer text-accent-text">Answer</summary>
                  <p className="mt-1 font-medium">{answerText(f.q)}</p>
                  {f.q.body.explanation && <p className="text-ink-muted">{f.q.body.explanation}</p>}
                </details>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex items-center gap-2">
            <button type="button" disabled={busy || !kept} onClick={() => void add()} className={`${btn} bg-accent text-accent-ink disabled:opacity-50`}>
              Add {kept} to my document
            </button>
            <button type="button" disabled={busy} onClick={() => setFound([])} className={`${btn} text-ink-muted hover:bg-elevated`}>
              Discard
            </button>
          </div>
          <p className="mt-1 text-xs text-ink-muted">AI can be wrong: check the answers. {note}</p>
        </>
      )}
    </section>
  );
}

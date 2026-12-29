"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { AnswerText, speakableAnswer } from "@/components/ai/AnswerText";
import { Icon } from "@/components/Icon";
import type { AICitation } from "@/lib/api";
import { languageLabel, TRANSLATE_LANGUAGES } from "@/lib/languages";
import { goTo } from "@/lib/platform";
import { useCopilot } from "@/lib/stores/copilot";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";
import { speak, stopSpeaking } from "@/lib/tts/speak";

function jumpTo(c: AICitation, currentDoc: string | null) {
  if (c.document_id !== currentDoc) {
    goTo(`/read/${c.document_id}`);
    return;
  }
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const zone = document.querySelector(`[data-zone-id="${c.zone_id}"]`) ?? document.querySelector(`[data-page-index="${c.page_index}"]`);
  zone?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
}

/** Reader Inspector tab: ask the document or library, summarize a page, explain a selection. */
export function CopilotPanel() {
  const doc = useReader((s) => s.doc);
  const pages = useReader((s) => s.pages);
  const { messages, busy, reset, ask, summarize } = useCopilot();
  const lang = usePreferences((s) => s.aiLanguage);
  const level = usePreferences((s) => s.aiLevel);
  const setPref = usePreferences((s) => s.set);
  const [question, setQuestion] = useState("");
  const [scope, setScope] = useState<"document" | "library">("document");
  const [page, setPage] = useState<string>("0");
  const [speaking, setSpeaking] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const fid = useId();

  useEffect(() => {
    reset(doc?.id ?? null);
  }, [doc?.id, reset]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length, busy]);
  useEffect(() => () => stopSpeaking(), []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q || busy) return;
    setQuestion("");
    void ask(q, scope);
  };

  const sayAnswer = async (mid: string, text: string) => {
    if (speaking === mid) {
      stopSpeaking();
      setSpeaking(null);
      return;
    }
    setSpeaking(mid);
    try {
      await speak(speakableAnswer(text), lang);
    } finally {
      setSpeaking((s) => (s === mid ? null : s));
    }
  };

  const select = "rounded-md border border-line bg-canvas px-2 py-1 text-sm";

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 text-xs">
        <label className="flex flex-col gap-1 text-ink-muted">
          Answer in
          <select value={lang} onChange={(e) => setPref("aiLanguage", e.target.value)} className={select}>
            {TRANSLATE_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {languageLabel(l)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-ink-muted">
          Reading level
          <select value={level} onChange={(e) => setPref("aiLevel", e.target.value as typeof level)} className={select}>
            <option value="simple">Simple</option>
            <option value="standard">Standard</option>
            <option value="detailed">Detailed</option>
          </select>
        </label>
      </div>

      <div className="flex items-end gap-1">
        <label className="flex flex-1 flex-col gap-1 text-xs text-ink-muted" htmlFor={`${fid}-page`}>
          Summarize
          <select id={`${fid}-page`} value={page} onChange={(e) => setPage(e.target.value)} className={select}>
            <option value="all">Whole document</option>
            {pages.map((p) => (
              <option key={p.id} value={String(p.page_index)}>
                Page {p.page_index + 1}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={busy || !doc}
          onClick={() => void summarize(page === "all" ? null : Number(page))}
          className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-60"
        >
          Summarize
        </button>
      </div>

      <div className="min-h-40 flex-1 space-y-3 overflow-y-auto" aria-live="polite" aria-busy={busy}>
        {messages.length === 0 && (
          <div className="rounded-lg border border-dashed border-line p-3 text-sm text-ink-muted">
            <p className="font-medium text-ink">Ask about what you are reading.</p>
            <p className="mt-1">Answers only use your documents and show the page each fact comes from. Select words on the page and choose “Explain with AI” for a simpler explanation.</p>
          </div>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <p key={m.id} className="ml-6 rounded-lg bg-accent/10 px-3 py-2 text-sm text-ink">
              {m.text}
            </p>
          ) : (
            <div key={m.id} className="rounded-lg border border-line bg-elevated p-3 text-sm text-ink">
              {m.error ? (
                <p role="alert" className="text-annot-strike">
                  {m.error}
                  {m.error.includes("Settings") && (
                    <>
                      {" "}
                      <Link href="/settings" className="underline">
                        Open Settings
                      </Link>
                    </>
                  )}
                </p>
              ) : (
                <>
                  <AnswerText text={m.text} citations={m.answer?.citations} onCite={(c) => jumpTo(c, doc?.id ?? null)} />
                  {!!m.answer?.citations.filter((c) => c.cited).length && (
                    <ul className="mt-2 space-y-1 border-t border-line pt-2 text-xs">
                      {m.answer.citations
                        .filter((c) => c.cited)
                        .map((c) => (
                          <li key={c.n}>
                            <button type="button" onClick={() => jumpTo(c, doc?.id ?? null)} className="text-left hover:underline">
                              <span className="font-mono text-accent-text">[{c.n}]</span> {c.title}, p. {c.page_index + 1} — <span className="text-ink-muted">{c.snippet.slice(0, 90)}…</span>
                            </button>
                          </li>
                        ))}
                    </ul>
                  )}
                  <div className="mt-2 flex items-center gap-2 text-xs text-ink-muted">
                    <button
                      type="button"
                      onClick={() => void sayAnswer(m.id, m.text)}
                      aria-pressed={speaking === m.id}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 hover:bg-panel hover:text-ink"
                    >
                      <Icon name="speaker" className="size-4" /> {speaking === m.id ? "Stop" : "Read aloud"}
                    </button>
                    <span className="ml-auto truncate" title={m.answer?.note ?? undefined}>
                      {m.answer?.local ? "On this device" : "Cloud"} · {m.answer?.provider} {m.answer?.model}
                    </span>
                  </div>
                  {(m.answer?.note || m.answer?.notice) && <p className="mt-1 text-xs text-ink-muted">{m.answer?.note ?? m.answer?.notice}</p>}
                </>
              )}
            </div>
          ),
        )}
        {busy && <p className="text-sm text-ink-muted">Thinking…</p>}
        <div ref={end} />
      </div>

      <form onSubmit={submit} className="space-y-2 border-t border-line pt-3">
        <div role="radiogroup" aria-label="Search in" className="flex gap-1 text-xs">
          {(["document", "library"] as const).map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={scope === s}
              onClick={() => setScope(s)}
              className={`rounded-full border px-2.5 py-1 ${scope === s ? "border-accent font-medium text-ink" : "border-line text-ink-muted"}`}
            >
              {s === "document" ? "This document" : "Whole library"}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          <label htmlFor={`${fid}-q`} className="sr-only">
            Question
          </label>
          <textarea
            id={`${fid}-q`}
            rows={2}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) submit(e);
            }}
            placeholder="Ask a question…"
            className="min-w-0 flex-1 resize-none rounded-md border border-line bg-canvas px-2 py-1.5 text-sm"
          />
          <button type="submit" disabled={busy || !question.trim()} className="self-end rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-ink disabled:opacity-60">
            Ask
          </button>
        </div>
      </form>
    </div>
  );
}

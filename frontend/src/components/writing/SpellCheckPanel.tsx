"use client";

import { useState } from "react";

import { Icon } from "@/components/Icon";
import { writingApi, type SpellIssue } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";
import { useWriting } from "@/lib/stores/writing";
import { speak } from "@/lib/tts/speak";

/** Talking spell-check: hear the word, hear it spelled, hear and pick a suggestion. */
export function SpellCheckPanel({ text }: { text: string }) {
  const lang = usePreferences((s) => s.writingLanguage);
  const bridge = useWriting((s) => s.bridge);
  const [issues, setIssues] = useState<SpellIssue[] | null>(null);
  const [index, setIndex] = useState(0);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [available, setAvailable] = useState(true);

  const check = async (ignore = ignored, keepIndex = false) => {
    setBusy(true);
    setError(null);
    try {
      const r = await writingApi.spellcheck({ text, language: lang, ignore });
      setAvailable(r.available);
      setIssues(r.issues);
      setIndex((i) => (keepIndex ? Math.min(i, Math.max(0, r.issues.length - 1)) : 0));
      if (r.issues[0] && !keepIndex) bridge?.select(r.issues[0].start, r.issues[0].end);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const cur = issues?.[index];
  const say = (t: string) => void speak(t, lang).catch(() => undefined);
  const spellOut = (w: string) => say(Array.from(w.replace(/\s+/g, " ")).map((c) => (c === " " ? "," : c)).join(", "));

  const go = (i: number) => {
    if (!issues?.length) return;
    const j = (i + issues.length) % issues.length;
    setIndex(j);
    bridge?.select(issues[j].start, issues[j].end);
  };

  const replace = async (s: string) => {
    if (!cur || !bridge) return;
    bridge.replace(cur.start, cur.end, s);
    // Offsets shift after a replacement: re-check the new text once the editor updates.
    setIssues((list) => {
      if (!list) return list;
      const delta = s.length - (cur.end - cur.start);
      return list
        .filter((x) => x !== cur)
        .map((x) => (x.start > cur.start ? { ...x, start: x.start + delta, end: x.end + delta } : x));
    });
  };

  const ignore = () => {
    if (!cur) return;
    const next = [...ignored, cur.word.toLowerCase()];
    setIgnored(next);
    setIssues((list) => list?.filter((x) => x.word.toLowerCase() !== cur.word.toLowerCase() || x.kind !== "spelling") ?? null);
  };

  const btn = "inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-sm hover:bg-canvas";

  return (
    <div className="space-y-3 p-4">
      <button type="button" onClick={() => void check()} disabled={busy} className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-70">
        <Icon name="check" className="size-4" /> {busy ? "Checking…" : issues ? "Check again" : "Check spelling"}
      </button>
      {error && <p className="text-sm text-annot-strike">{error}</p>}
      {!available && <p className="text-xs text-ink-muted">No spelling dictionary for this language; only repeated words are checked.</p>}
      {issues && issues.length === 0 && <p className="text-sm">No spelling problems found. 🎉</p>}
      {cur && (
        <div className="space-y-3 rounded-lg border border-line bg-elevated p-3" aria-live="polite">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>
              {index + 1} of {issues!.length} · {cur.kind === "repeated" ? "Repeated word" : "Not in the dictionary"}
            </span>
            <span className="flex gap-1">
              <button type="button" className="rounded px-1.5 hover:bg-canvas" onClick={() => go(index - 1)} aria-label="Previous problem">
                ‹
              </button>
              <button type="button" className="rounded px-1.5 hover:bg-canvas" onClick={() => go(index + 1)} aria-label="Next problem">
                ›
              </button>
            </span>
          </div>
          <p className="text-2xl font-semibold text-ink">{cur.word}</p>
          <div className="flex flex-wrap gap-1">
            <button type="button" className={btn} onClick={() => say(cur.word)}>
              <Icon name="speaker" className="size-4" /> Say it
            </button>
            <button type="button" className={btn} onClick={() => spellOut(cur.word)}>
              <Icon name="speaker" className="size-4" /> Spell it
            </button>
          </div>
          <div>
            <p className="mb-1 text-xs font-medium text-ink-muted">{cur.suggestions.length ? "Did you mean" : "No suggestions"}</p>
            <ul className="space-y-1">
              {cur.suggestions.map((s) => (
                <li key={s} className="flex items-center gap-1">
                  <button type="button" onClick={() => void replace(s)} className="flex-1 rounded-md border border-line px-3 py-1.5 text-left text-base hover:bg-canvas">
                    {s}
                  </button>
                  <button type="button" aria-label={`Hear “${s}”`} onClick={() => say(s)} className="grid size-8 place-items-center rounded-md text-ink-muted hover:bg-canvas hover:text-ink">
                    <Icon name="speaker" className="size-4" />
                  </button>
                  <button type="button" aria-label={`Spell “${s}”`} title="Spell it" onClick={() => spellOut(s)} className="rounded-md px-1.5 py-1 text-xs text-ink-muted hover:bg-canvas hover:text-ink">
                    a-b-c
                  </button>
                </li>
              ))}
            </ul>
          </div>
          {cur.kind === "spelling" && (
            <button type="button" className={btn} onClick={ignore}>
              Ignore “{cur.word}”
            </button>
          )}
        </div>
      )}
    </div>
  );
}

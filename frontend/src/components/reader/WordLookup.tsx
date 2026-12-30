"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { studyApi, type LookupResult } from "@/lib/api";
import { LANGUAGES, languageLabel, TRANSLATE_LANGUAGES } from "@/lib/languages";
import { OFFLINE } from "@/lib/platform";
import { useAnnotations } from "@/lib/stores/annotations";
import { usePreferences } from "@/lib/stores/preferences";
import { useReader } from "@/lib/stores/reader";
import { useStudy } from "@/lib/stores/study";
import { speak } from "@/lib/tts/speak";

const btn = "rounded-md px-2.5 py-1 text-sm";

function SpeakButton({ text, label, lang }: { text: string; label: string; lang: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => void speak(text, lang).catch(() => undefined)}
      className="grid size-8 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-panel hover:text-ink"
    >
      <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M4 10v4h4l5 4V6L8 10zM16 9a4 4 0 0 1 0 6" />
      </svg>
    </button>
  );
}

/** Dictionary popover: syllables, pronunciation, definitions, synonyms, translation. */
export function WordLookup() {
  const req = useAnnotations((s) => s.lookup);
  const openLookup = useAnnotations((s) => s.openLookup);
  const doc = useReader((s) => s.doc);
  const translateTo = usePreferences((s) => s.translateTo);
  const cloud = usePreferences((s) => s.dictionaryCloud);
  const setPref = usePreferences((s) => s.set);
  const addVocab = useStudy((s) => s.addVocab);
  const vocab = useStudy((s) => s.vocab);
  const [result, setResult] = useState<LookupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [added, setAdded] = useState(false);
  const [term, setTerm] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const titleId = useId();
  const [langOverride, setLangOverride] = useState<string | null>(null);
  const lang = langOverride ?? doc?.language ?? "en";
  const current = term ?? req?.term ?? "";
  const shown = result?.term ?? current;
  const inVocab = vocab.some((v) => v.term.toLowerCase() === shown.toLowerCase());

  useEffect(() => {
    setTerm(null);
    setAdded(false);
  }, [req]);

  useEffect(() => {
    if (!req || !current) return;
    let live = true;
    setLoading(true);
    setError(null);
    studyApi
      .lookup({ term: current, language: lang, context: term ? "" : req.context, translate_to: translateTo, cloud })
      .then((r) => live && setResult(r))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [req, current, term, lang, translateTo, cloud]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!req || !el) return setPos(null);
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const a = req.anchor;
    if (!a) return setPos({ left: window.innerWidth - w - 24, top: 72 });
    let top = a.bottom + 56; // below the selection pill
    if (top + h > window.innerHeight - 8) top = Math.max(8, a.top - h - 8);
    setPos({ left: Math.min(Math.max(8, a.left - w / 2), window.innerWidth - w - 8), top });
  }, [req, result, loading]);

  useEffect(() => {
    if (!req) return;
    const id = requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        openLookup(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [req, openLookup]);

  if (!req) return null;
  const r = result;

  const add = async () => {
    const e = await addVocab({
      term: current,
      page_index: req.pageIndex,
      annotation_id: req.annotationId ?? null,
      language: lang,
      context: term ? "" : req.context,
    });
    if (e) setAdded(true);
  };

  return (
    <div
      ref={ref}
      role="dialog"
      aria-labelledby={titleId}
      aria-busy={loading}
      className="fixed z-50 max-h-[70vh] w-96 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-line bg-elevated p-4 shadow-xl"
      style={pos ?? { visibility: "hidden", left: 0, top: 0 }}
    >
      <div className="flex items-start gap-2">
        {r?.icon && (
          <span className="text-3xl leading-none" role="img" aria-label="Picture">
            {r.icon}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="truncate text-xl font-semibold">
            {r?.term ?? current}
          </h2>
          {r && (
            <p className="text-sm text-ink-muted">
              {r.syllables.length > 1 && <span aria-label={`Syllables: ${r.syllables.join(", ")}`}>{r.syllables.join(" · ")}</span>}
              {r.phonetic && (
                <span
                  className="ml-2 whitespace-nowrap font-mono"
                  title={`IPA pronunciation (${r.phonetic_source ?? "dictionary"})`}
                  aria-label={`Pronunciation, IPA: ${r.phonetic}`}
                >
                  /{r.phonetic}/
                </span>
              )}
            </p>
          )}
        </div>
        <SpeakButton text={current} label="Say the word" lang={lang} />
        {r && r.syllables.length > 1 && (
          <button
            type="button"
            onClick={() => void speak(r.syllables.join(", "), lang).catch(() => undefined)}
            className={`${btn} text-ink-muted hover:bg-panel hover:text-ink`}
          >
            Syllables
          </button>
        )}
        <button
          type="button"
          aria-label="Close dictionary"
          onClick={() => openLookup(null)}
          className="rounded-md px-2 text-lg leading-none text-ink-muted hover:text-ink"
        >
          ×
        </button>
      </div>

      {loading && !r && <p className="mt-3 text-sm text-ink-muted">Looking up…</p>}
      {error && (
        <p role="alert" className="mt-3 text-sm">
          {error}
        </p>
      )}

      {r && (
        <div className="mt-3 space-y-3 text-sm">
          {r.simple_definition && (
            <div className="flex items-start gap-1 rounded-lg bg-panel p-3">
              <p className="flex-1 text-base">{r.simple_definition}</p>
              <SpeakButton text={r.simple_definition} label="Read the simple definition" lang={lang} />
            </div>
          )}
          {r.definitions.length > 0 && (
            <ol className="list-decimal space-y-1.5 pl-5">
              {r.definitions.map((d, i) => (
                <li key={i}>
                  {d.pos && <span className="mr-1 italic text-ink-muted">{d.pos}</span>}
                  {d.text}
                  {d.examples[0] && <span className="block text-ink-muted">“{d.examples[0]}”</span>}
                </li>
              ))}
            </ol>
          )}
          {r.synonyms.length > 0 && (
            <div>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-ink-muted">Synonyms</h3>
              <div className="flex flex-wrap gap-1">
                {r.synonyms.map((s) => (
                  <button key={s} type="button" onClick={() => setTerm(s)} className="rounded-full border border-line px-2 py-0.5 hover:bg-panel" title={`Look up “${s}”`}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="flex items-center gap-2">
            <label className="text-xs text-ink-muted" htmlFor={`${titleId}-wordlang`}>
              Word language
            </label>
            <select
              id={`${titleId}-wordlang`}
              value={lang}
              onChange={(e) => setLangOverride(e.target.value)}
              className="rounded-md border border-line bg-canvas px-2 py-1 text-sm"
            >
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-ink-muted" htmlFor={`${titleId}-lang`}>
              Translate to
            </label>
            <select
              id={`${titleId}-lang`}
              value={translateTo}
              onChange={(e) => setPref("translateTo", e.target.value)}
              className="rounded-md border border-line bg-canvas px-2 py-1 text-sm"
            >
              <option value="">No translation</option>
              {TRANSLATE_LANGUAGES.filter((l) => l.code !== lang).map((l) => (
                <option key={l.code} value={l.code}>
                  {languageLabel(l)}
                </option>
              ))}
            </select>
          </div>
          {r.translation && (
            <div className="flex items-center gap-1 rounded-lg border border-line p-2">
              <p className="flex-1 text-base">{r.translation}</p>
              <SpeakButton text={r.translation} label="Say the translation" lang={r.translation_language ?? "en"} />
            </div>
          )}
          {r.notice && <p className="text-xs text-ink-muted">{r.notice}</p>}
          {!OFFLINE && (
            <label className="flex items-center gap-2 text-xs text-ink-muted">
              <input type="checkbox" checked={cloud} onChange={(e) => setPref("dictionaryCloud", e.target.checked)} />
              Use the cloud dictionary (Gemini) when a key is set
            </label>
          )}
        </div>
      )}

      <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
        <p className="text-xs text-ink-muted">{r ? `Sources: ${r.sources.join(", ")}` : ""}</p>
        <button
          type="button"
          data-autofocus
          disabled={added || inVocab || !current}
          onClick={() => void add()}
          className={`${btn} bg-accent text-accent-ink hover:opacity-90 disabled:opacity-50`}
        >
          {added || inVocab ? "In vocabulary" : "Add to vocabulary"}
        </button>
      </div>
    </div>
  );
}

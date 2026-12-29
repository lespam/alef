"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";

import { Icon } from "@/components/Icon";
import { writingApi, type Prediction } from "@/lib/api";
import { useLocked } from "@/lib/stores/profile";
import { usePreferences } from "@/lib/stores/preferences";
import { useWriting } from "@/lib/stores/writing";
import { speak, stopSpeaking } from "@/lib/tts/speak";
import { startDictation, type DictationSession } from "@/lib/writing/dictation";

const WORD_AT_END = /[\p{L}\p{M}'’-]+$/u;
const LAST_WORD = /([\p{L}\p{M}'’-]+)[^\p{L}\p{M}]*$/u;
const SENTENCE_END = /[.!?…]/;

export interface DraftEditorHandle {
  jumpTo: (text: string) => void;
}

/** Split-screen draft: word prediction, speak-as-you-type, dictation, read aloud. */
export const DraftEditor = forwardRef<DraftEditorHandle, {
  mapId: string;
  value: string;
  onChange: (v: string) => void;
  onInsertOutline: () => void;
  hasOutline: boolean;
}>(function DraftEditor({ mapId, value, onChange, onInsertOutline, hasOutline }, handle) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const lang = usePreferences((s) => s.writingLanguage);
  const echo = usePreferences((s) => s.speakAsYouType);
  const predictionsOn = usePreferences((s) => s.wordPrediction);
  const showPredictions = predictionsOn && !useLocked("word_prediction");
  const cloud = usePreferences((s) => s.predictionCloud);
  const setBridge = useWriting((s) => s.setBridge);
  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [dictation, setDictation] = useState<"idle" | "listening" | "transcribing">("idle");
  const [interim, setInterim] = useState("");
  const [reading, setReading] = useState(false);
  const session = useRef<DictationSession | null>(null);
  const predictTimer = useRef(0);
  const predictAbort = useRef<AbortController | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  // ---------------------------------------------------------------- text edits

  const setText = useCallback(
    (text: string, caret: number) => {
      onChange(text);
      requestAnimationFrame(() => {
        const el = ref.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(caret, caret);
      });
    },
    [onChange],
  );

  const insertAtCaret = useCallback(
    (raw: string) => {
      const el = ref.current;
      const v = valueRef.current;
      const start = el?.selectionStart ?? v.length;
      const end = el?.selectionEnd ?? v.length;
      const before = v.slice(0, start);
      const needsSpace = before && !/\s$/.test(before) && !/^[\s.,;:!?)]/.test(raw);
      const text = (needsSpace ? " " : "") + raw;
      setText(before + text + v.slice(end), start + text.length);
    },
    [setText],
  );

  useEffect(() => {
    setBridge({
      insert: insertAtCaret,
      replace: (start, end, text) => {
        const v = valueRef.current;
        setText(v.slice(0, start) + text + v.slice(end), start + text.length);
      },
      selection: () => {
        const el = ref.current;
        return el ? el.value.slice(el.selectionStart, el.selectionEnd) : "";
      },
      select: (start, end) => {
        const el = ref.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(start, end);
        // Scroll the selection into view: measure with the caret line.
        const line = valueRef.current.slice(0, start).split("\n").length;
        el.scrollTop = Math.max(0, (line - 3) * parseFloat(getComputedStyle(el).lineHeight || "28"));
      },
    });
    return () => setBridge(null);
  }, [insertAtCaret, setBridge, setText]);

  useImperativeHandle(handle, () => ({
    jumpTo: (heading: string) => {
      const v = valueRef.current;
      const re = new RegExp(`^#{1,6}\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");
      const m = re.exec(v);
      if (!m) return;
      useWriting.getState().bridge?.select(m.index, m.index + m[0].length);
    },
  }));

  // ---------------------------------------------------------------- prediction

  const requestPredictions = useCallback(() => {
    if (!showPredictions) return;
    window.clearTimeout(predictTimer.current);
    predictTimer.current = window.setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      const upTo = el.value.slice(Math.max(0, el.selectionStart - 2000), el.selectionStart);
      predictAbort.current?.abort();
      const ctrl = new AbortController();
      predictAbort.current = ctrl;
      writingApi
        .predict({ text: upTo, language: lang, mind_map_id: mapId, limit: 6, cloud }, ctrl.signal)
        .then((r) => {
          setPredictions(r.predictions);
          setNotice(r.offline_dictionary ? r.notice : "Install the reference extra for dictionary predictions.");
        })
        .catch(() => undefined);
    }, cloud ? 350 : 120);
  }, [showPredictions, lang, mapId, cloud]);

  const choose = (word: string) => {
    const el = ref.current;
    if (!el) return;
    const v = valueRef.current;
    const caret = el.selectionStart;
    const partial = WORD_AT_END.exec(v.slice(0, caret))?.[0] ?? "";
    const start = caret - partial.length;
    const next = v.slice(0, start) + word + " " + v.slice(caret);
    setText(next, start + word.length + 1);
    if (echo === "word" || echo === "both") void speak(word, lang).catch(() => undefined);
    window.setTimeout(requestPredictions, 0);
  };

  // ---------------------------------------------------------- speak as you type

  const onInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const ne = e.nativeEvent as InputEvent;
    const typed = ne.data ?? "";
    const el = e.currentTarget;
    requestPredictions();
    if (echo === "off" || !typed || ne.inputType !== "insertText") return;
    const before = el.value.slice(0, el.selectionStart - typed.length);
    if (SENTENCE_END.test(typed) && (echo === "sentence" || echo === "both")) {
      const start = Math.max(before.search(/[^.!?…\n]*$/), 0);
      const sentence = (before.slice(start) + typed).trim();
      if (sentence) void speak(sentence, lang).catch(() => undefined);
    } else if (/[\s,;:]/.test(typed) && (echo === "word" || echo === "both")) {
      const word = LAST_WORD.exec(before)?.[1];
      if (word) void speak(word, lang).catch(() => undefined);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Alt+1…6 picks a prediction.
    if (e.altKey && /^[1-6]$/.test(e.key) && predictions[Number(e.key) - 1]) {
      e.preventDefault();
      choose(predictions[Number(e.key) - 1].word);
    }
  };

  // --------------------------------------------------------------- dictation

  const toggleDictation = async () => {
    if (session.current) {
      session.current.stop();
      session.current = null;
      return;
    }
    try {
      session.current = await startDictation(lang, {
        onText: (t) => insertAtCaret(t),
        onInterim: setInterim,
        onState: (s) => {
          setDictation(s);
          if (s === "idle") session.current = null;
        },
        onError: (m) => setNotice(m),
      });
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => () => session.current?.stop(), []);

  // -------------------------------------------------------------- read aloud

  const readAloud = async () => {
    if (reading) {
      stopSpeaking();
      setReading(false);
      return;
    }
    const el = ref.current;
    const sel = el && el.selectionEnd > el.selectionStart ? el.value.slice(el.selectionStart, el.selectionEnd) : value;
    const text = sel.replace(/^#+\s*/gm, "").replace(/[*_>`]/g, "");
    if (!text.trim()) return;
    setReading(true);
    try {
      await speak(text, lang);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  };

  const words = value.trim() ? value.trim().split(/\s+/).length : 0;
  const bar = "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm hover:bg-panel";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2" role="toolbar" aria-label="Draft tools">
        <button
          type="button"
          onClick={() => void toggleDictation()}
          aria-pressed={dictation !== "idle"}
          className={`${bar} ${dictation === "listening" ? "bg-annot-strike/15 font-medium text-ink" : ""}`}
        >
          <Icon name="mic" className="size-4" />
          {dictation === "listening" ? "Stop dictation" : dictation === "transcribing" ? "Transcribing…" : "Dictate"}
        </button>
        <button type="button" onClick={() => void readAloud()} aria-pressed={reading} className={bar}>
          <Icon name="speaker" className="size-4" /> {reading ? "Stop reading" : "Read aloud"}
        </button>
        <label className={`${bar} cursor-pointer`}>
          <span>Speak as I type</span>
          <select
            value={echo}
            onChange={(e) => usePreferences.getState().set("speakAsYouType", e.target.value as typeof echo)}
            className="rounded border border-line bg-canvas px-1 py-0.5 text-sm"
          >
            <option value="off">Off</option>
            <option value="word">Each word</option>
            <option value="sentence">Each sentence</option>
            <option value="both">Words + sentences</option>
          </select>
        </label>
        {hasOutline && !value.trim() && (
          <button type="button" onClick={onInsertOutline} className={`${bar} text-accent-text`}>
            <Icon name="outline" className="size-4" /> Start from my outline
          </button>
        )}
        <span className="ml-auto text-xs text-ink-muted" aria-live="polite">
          {words} {words === 1 ? "word" : "words"}
        </span>
      </div>

      <textarea
        ref={ref}
        aria-label="Draft"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onInput={onInput}
        onKeyDown={onKeyDown}
        onClick={requestPredictions}
        onKeyUp={(e) => (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") && requestPredictions()}
        spellCheck={false}
        placeholder="Start writing here. Predictions appear below as you type; press Alt+1 to Alt+6 to pick one."
        className="reading-surface min-h-0 w-full flex-1 resize-none bg-canvas px-8 py-6 text-ink focus:outline-none"
      />

      {interim && (
        <p className="border-t border-line px-4 py-1 text-sm italic text-ink-muted" aria-live="polite">
          {interim}
        </p>
      )}

      {showPredictions && (
        <div className="border-t border-line bg-panel px-3 py-2" aria-label="Word predictions" role="group">
          <div className="flex flex-wrap items-center gap-1.5">
            {predictions.length === 0 && <span className="text-sm text-ink-muted">Predictions appear as you type.</span>}
            {predictions.map((p, i) => (
              <span key={`${p.word}-${i}`} className="inline-flex items-center overflow-hidden rounded-full border border-line bg-elevated">
                <button
                  type="button"
                  onClick={() => choose(p.word)}
                  title={`Alt+${i + 1} · from ${p.source}`}
                  className="px-3 py-1 text-base hover:bg-canvas"
                >
                  <span className="mr-1.5 font-mono text-xs text-ink-muted">{i + 1}</span>
                  {p.word}
                  {p.source === "topic" && <span className="sr-only"> (topic word)</span>}
                </button>
                <button
                  type="button"
                  aria-label={`Hear “${p.word}”`}
                  onClick={() => void speak(p.word, lang).catch(() => undefined)}
                  className="grid size-8 place-items-center border-l border-line text-ink-muted hover:bg-canvas hover:text-ink"
                >
                  <Icon name="speaker" className="size-4" />
                </button>
              </span>
            ))}
          </div>
          {notice && <p className="mt-1 text-xs text-ink-muted">{notice}</p>}
        </div>
      )}
      {!showPredictions && notice && <p className="border-t border-line px-3 py-1 text-xs text-ink-muted">{notice}</p>}
    </div>
  );
});

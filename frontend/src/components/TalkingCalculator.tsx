"use client";

import { useEffect, useId, useRef, useState } from "react";

import { studyApi } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";
import { speak, stopSpeaking } from "@/lib/tts/speak";

type Lang = "en" | "es";
const KEY_WORDS: Record<Lang, Record<string, string>> = {
  en: { "+": "plus", "−": "minus", "×": "times", "÷": "divided by", "^": "to the power of", "%": "percent", "(": "open parenthesis", ")": "close parenthesis", "√": "square root", ".": "point", C: "clear", "⌫": "delete" },
  es: { "+": "más", "−": "menos", "×": "por", "÷": "dividido entre", "^": "elevado a", "%": "por ciento", "(": "abre paréntesis", ")": "cierra paréntesis", "√": "raíz cuadrada", ".": "coma", C: "borrar todo", "⌫": "borrar" },
};

const KEYS = [
  ["C", "(", ")", "⌫"],
  ["7", "8", "9", "÷"],
  ["4", "5", "6", "×"],
  ["1", "2", "3", "−"],
  ["0", ".", "%", "+"],
  ["√", "^", "="],
];

const OPS = new Set(["+", "−", "×", "÷", "^", "%", "="]);

/** Floating Talking Calculator: speaks keys, the expression and the answer. */
export function TalkingCalculator({ onClose }: { onClose: () => void }) {
  const lang = usePreferences((s) => s.calcLanguage);
  const speakKeys = usePreferences((s) => s.calcSpeakKeys);
  const setPref = usePreferences((s) => s.set);
  const [expr, setExpr] = useState("");
  const [result, setResult] = useState<{ display: string; spoken: string } | null>(null);
  const [history, setHistory] = useState<{ expr: string; display: string }[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stopSpeaking();
    };
  }, [onClose]);

  const say = (text: string) => void speak(text, lang).catch((e) => setErr(e instanceof Error ? e.message : String(e)));

  const evaluate = async (expression = expr) => {
    if (!expression.trim()) return;
    try {
      const r = await studyApi.calculate(expression, lang);
      setResult({ display: r.display, spoken: r.spoken });
      if (!r.error) {
        setHistory((h) => [{ expr: expression, display: r.display }, ...h].slice(0, 8));
        setExpr(r.display);
      }
      say(r.spoken);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const press = (k: string) => {
    setErr(null);
    if (k === "=") return void evaluate();
    if (speakKeys) say(KEY_WORDS[lang][k] ?? k);
    if (k === "C") {
      setExpr("");
      setResult(null);
    } else if (k === "⌫") setExpr((x) => x.slice(0, -1));
    else {
      // Typing a digit right after an answer starts a new calculation.
      setExpr((x) => (result && x === result.display && !OPS.has(k) && k !== ")" ? k : x + k));
      setResult(null);
    }
    inputRef.current?.focus();
  };

  return (
    <div
      role="dialog"
      aria-labelledby={titleId}
      className="fixed bottom-24 right-6 z-50 w-80 rounded-2xl border border-line bg-elevated p-4 shadow-xl"
    >
      <div className="mb-3 flex items-center gap-2">
        <h2 id={titleId} className="flex-1 text-sm font-semibold">
          Talking Calculator
        </h2>
        <select
          aria-label="Voice language"
          value={lang}
          onChange={(e) => setPref("calcLanguage", e.target.value as Lang)}
          className="rounded-md border border-line bg-canvas px-1.5 py-0.5 text-xs"
        >
          <option value="en">English</option>
          <option value="es">Español</option>
        </select>
        <button type="button" aria-label="Close calculator" onClick={onClose} className="rounded-md px-2 text-lg leading-none text-ink-muted hover:text-ink">
          ×
        </button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void evaluate();
        }}
      >
        <input
          ref={inputRef}
          aria-label="Expression"
          inputMode="decimal"
          value={expr}
          onChange={(e) => {
            setExpr(e.target.value);
            setResult(null);
          }}
          className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-right font-mono text-2xl text-ink focus:border-accent"
        />
      </form>
      <p aria-live="polite" className="mt-1 min-h-5 text-right text-sm text-ink-muted">
        {result ? (result.display === "Error" ? result.spoken : `= ${result.display}`) : ""}
      </p>
      <div className="mt-2 grid grid-cols-4 gap-1.5">
        {KEYS.flat().map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => press(k)}
            aria-label={k === "=" ? "Equals" : KEY_WORDS.en[k] ?? k}
            className={`rounded-lg py-2.5 font-mono text-lg ${
              k === "=" ? "col-span-2 bg-accent text-accent-ink hover:opacity-90" : OPS.has(k) || k === "√" ? "bg-panel text-accent-text hover:bg-canvas" : "bg-panel text-ink hover:bg-canvas"
            }`}
          >
            {k}
          </button>
        ))}
      </div>
      <div className="mt-3 flex items-center justify-between text-xs text-ink-muted">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={speakKeys} onChange={(e) => setPref("calcSpeakKeys", e.target.checked)} />
          Speak each key
        </label>
        <button type="button" disabled={!result} onClick={() => result && say(result.spoken)} className="rounded px-2 py-1 hover:bg-panel hover:text-ink disabled:opacity-40">
          Repeat answer
        </button>
      </div>
      {err && (
        <p role="alert" className="mt-2 text-sm">
          {err}
        </p>
      )}
      {history.length > 0 && (
        <ul aria-label="History" className="mt-3 max-h-28 space-y-0.5 overflow-y-auto border-t border-line pt-2 font-mono text-xs text-ink-muted">
          {history.map((h, i) => (
            <li key={i}>
              <button type="button" onClick={() => setExpr(h.expr)} className="w-full text-right hover:text-ink">
                {h.expr} = {h.display}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

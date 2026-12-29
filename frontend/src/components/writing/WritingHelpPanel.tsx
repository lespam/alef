"use client";

import { useState } from "react";

import { AnswerText, speakableAnswer } from "@/components/ai/AnswerText";
import { Icon } from "@/components/Icon";
import { aiApi, type AIAnswer, type WritingHelpAction } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";
import { useWriting } from "@/lib/stores/writing";
import { speak } from "@/lib/tts/speak";

const ACTIONS: { id: WritingHelpAction; label: string; hint: string }[] = [
  { id: "feedback", label: "Give me feedback", hint: "What works, and what to improve first." },
  { id: "next", label: "Help me continue", hint: "Questions and sentence starters to get unstuck." },
  { id: "clearer", label: "Make my selection clearer", hint: "Select some sentences in your draft first." },
];

/** Coaching on the draft. Only "clearer" rewrites, and only what the person selected and accepts. */
export function WritingHelpPanel({ text }: { text: string }) {
  const lang = usePreferences((s) => s.writingLanguage);
  const [busy, setBusy] = useState<WritingHelpAction | null>(null);
  const [result, setResult] = useState<{ action: WritingHelpAction; answer: AIAnswer; original: string } | null>(null);
  const [msg, setMsg] = useState("");

  const run = async (action: WritingHelpAction) => {
    const selection = useWriting.getState().bridge?.selection() ?? "";
    setMsg("");
    if (action === "clearer" && !selection.trim()) return setMsg("Select some sentences in your draft first.");
    const source = action === "clearer" ? selection : text;
    if (!source.trim()) return setMsg("Write a few sentences first.");
    setBusy(action);
    setResult(null);
    try {
      const { aiLevel } = usePreferences.getState();
      setResult({ action, original: selection, answer: await aiApi.writingHelp({ action, text: source, language: lang, level: aiLevel }) });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const accept = () => {
    if (!result) return;
    const at = text.indexOf(result.original);
    if (at < 0) return setMsg("That part of your draft has changed. Select it again.");
    useWriting.getState().bridge?.replace(at, at + result.original.length, result.answer.answer);
    setResult(null);
    setMsg("Replaced.");
  };

  const btn = "rounded-md px-3 py-1.5 text-sm";
  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-2">
        {ACTIONS.map((a) => (
          <button
            key={a.id}
            type="button"
            disabled={!!busy}
            onMouseDown={(e) => e.preventDefault()} // keep the draft's selection
            onClick={() => void run(a.id)}
            className="block w-full rounded-lg border border-line bg-elevated px-3 py-2 text-left hover:border-accent disabled:opacity-60"
          >
            <span className="block font-medium">{busy === a.id ? "Thinking…" : a.label}</span>
            <span className="text-xs text-ink-muted">{a.hint}</span>
          </button>
        ))}
      </div>
      <p role="status">{msg}</p>
      {result && (
        <div className="space-y-2 rounded-lg border border-line bg-elevated p-3" aria-live="polite">
          {result.action === "clearer" ? (
            <p className="whitespace-pre-wrap">{result.answer.answer}</p>
          ) : (
            <AnswerText text={result.answer.answer} citations={[]} onCite={() => undefined} />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {result.action === "clearer" && (
              <button type="button" onClick={accept} className={`${btn} bg-accent text-accent-ink`}>
                Use this
              </button>
            )}
            <button
              type="button"
              onClick={() => void speak(speakableAnswer(result.answer.answer), lang).catch((e) => setMsg(String(e.message ?? e)))}
              className={`${btn} inline-flex items-center gap-1 hover:bg-panel`}
            >
              <Icon name="speaker" className="size-4" /> Read aloud
            </button>
            <button type="button" onClick={() => setResult(null)} className={`${btn} text-ink-muted hover:bg-panel`}>
              Dismiss
            </button>
          </div>
          <p className="text-xs text-ink-muted">
            {result.answer.local ? "On this device" : "Cloud"} · {result.answer.provider} {result.answer.model}
          </p>
        </div>
      )}
    </div>
  );
}

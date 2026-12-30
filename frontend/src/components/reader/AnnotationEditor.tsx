"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { annotationsApi, type Annotation, type BubbleBody, type NoteColor, type QuestionType } from "@/lib/api";
import { mediaUrl } from "@/lib/platform";
import { annotationLabel, useAnnotations, wordRanges } from "@/lib/stores/annotations";
import { readAloud } from "@/lib/tts/controller";
import { NOTE_COLORS } from "@/lib/theme";

const field =
  "w-full rounded-md border border-line bg-canvas px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-muted focus:border-accent";
const btn = "rounded-md px-3 py-1.5 text-sm";
const btnPrimary = `${btn} bg-accent text-accent-ink hover:opacity-90 disabled:opacity-50`;
const btnQuiet = `${btn} text-ink-muted hover:bg-panel hover:text-ink`;

type Patch = Parameters<typeof annotationsApi.update>[1];

// --------------------------------------------------------------- highlight / circle / strike

function MarkEditor({ a, onPatch }: { a: Annotation; onPatch: (p: Patch) => void }) {
  const palette = useAnnotations((s) => s.palette);
  const tool = a.type === "circle" ? "circle" : "highlight";
  const [note, setNote] = useState(String(a.body.note ?? ""));
  useEffect(() => onPatch({ body: { note } }), [note]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {a.type !== "strike" && (
        <fieldset className="mb-3">
          <legend className="mb-1 text-xs font-medium text-ink-muted">Color</legend>
          <div className="flex flex-wrap gap-1.5">
            {palette
              .filter((p) => p.tool === tool)
              .map((p) => (
                <button
                  key={p.key}
                  type="button"
                  aria-pressed={a.color_key === p.key}
                  onClick={() => onPatch({ color_key: p.key })}
                  className={`flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${
                    a.color_key === p.key ? "border-accent bg-panel font-medium" : "border-line"
                  }`}
                >
                  <span className="size-3 rounded-full ring-1 ring-ink/30" style={{ background: p.color }} />
                  {p.label}
                </button>
              ))}
          </div>
        </fieldset>
      )}
      <label className="block text-xs font-medium text-ink-muted">
        Note
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={`${field} mt-1`} />
      </label>
    </>
  );
}

// --------------------------------------------------------------------------- sticky

function StickyEditor({ a, onPatch }: { a: Annotation; onPatch: (p: Patch) => void }) {
  const [text, setText] = useState(String(a.body.text ?? ""));
  const color = (a.body.color as NoteColor) ?? "yellow";
  useEffect(() => onPatch({ body: { text } }), [text]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <textarea
        aria-label="Sticky note text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={5}
        className={`w-full rounded-md border border-line px-2.5 py-1.5 text-sm text-note-ink ${NOTE_COLORS[color].bg}`}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <div role="radiogroup" aria-label="Note color" className="flex gap-1">
          {(Object.keys(NOTE_COLORS) as NoteColor[]).map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              aria-label={NOTE_COLORS[c].label}
              onClick={() => onPatch({ body: { color: c } })}
              className={`size-6 rounded-sm ring-1 ring-ink/30 ${NOTE_COLORS[c].bg} ${color === c ? "outline-2 outline-offset-1 outline-accent" : ""}`}
            />
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-ink-muted">
          <input type="checkbox" checked={Boolean(a.body.collapsed)} onChange={(e) => onPatch({ body: { collapsed: e.target.checked } })} />
          Show as icon
        </label>
      </div>
    </>
  );
}

// ------------------------------------------------------------------------- footnote

function FootnoteEditor({ a, onPatch }: { a: Annotation; onPatch: (p: Patch) => void }) {
  const [text, setText] = useState(String(a.body.text ?? ""));
  useEffect(() => onPatch({ body: { text } }), [text]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <label className="block text-xs font-medium text-ink-muted">
      Footnote text
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} className={`${field} mt-1`} placeholder="Source, comment or reference…" />
    </label>
  );
}

// ------------------------------------------------------------------- bubble (quiz)

const QTYPES: { id: QuestionType; label: string }[] = [
  { id: "multiple_choice", label: "Multiple choice" },
  { id: "true_false", label: "True / false" },
  { id: "short_answer", label: "Short answer" },
  { id: "matching", label: "Matching" },
  { id: "essay", label: "Open answer (not graded)" },
];

function shuffled<T>(xs: T[], seed: string): T[] {
  // Stable per-question shuffle so the order doesn't jump between renders.
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) | 0;
  return xs
    .map((x, i) => ({ x, k: Math.sin(h + i) }))
    .sort((p, q) => p.k - q.k)
    .map((p) => p.x);
}

function BubbleAnswer({ a, body }: { a: Annotation; body: BubbleBody }) {
  const [response, setResponse] = useState<unknown>(body.question_type === "matching" ? {} : null);
  const [result, setResult] = useState<{ graded: boolean; correct: boolean | null; explanation: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const name = useId();
  useEffect(() => setResult(null), [response]);

  const check = async () => {
    setBusy(true);
    try {
      setResult(await annotationsApi.check(a.id, response));
    } finally {
      setBusy(false);
    }
  };

  const rights = shuffled(body.pairs.map((p) => p[1]), a.id);
  return (
    <div>
      <p className="mb-3 text-sm font-medium text-ink">{body.prompt}</p>
      {body.question_type === "multiple_choice" && (
        <div role="radiogroup" className="space-y-1">
          {body.choices.map((c, i) => (
            <label key={i} className="flex items-start gap-2 text-sm">
              <input type="radio" name={name} checked={response === i} onChange={() => setResponse(i)} className="mt-1" />
              {c}
            </label>
          ))}
        </div>
      )}
      {body.question_type === "true_false" && (
        <div role="radiogroup" className="flex gap-4 text-sm">
          {[true, false].map((v) => (
            <label key={String(v)} className="flex items-center gap-2">
              <input type="radio" name={name} checked={response === v} onChange={() => setResponse(v)} />
              {v ? "True" : "False"}
            </label>
          ))}
        </div>
      )}
      {(body.question_type === "short_answer" || body.question_type === "essay") && (
        <textarea
          aria-label="Your answer"
          rows={body.question_type === "essay" ? 5 : 2}
          value={String(response ?? "")}
          onChange={(e) => setResponse(e.target.value)}
          className={field}
        />
      )}
      {body.question_type === "matching" && (
        <div className="space-y-1.5">
          {body.pairs.map(([left]) => (
            <label key={left} className="grid grid-cols-2 items-center gap-2 text-sm">
              <span>{left}</span>
              <select
                className={field}
                value={(response as Record<string, string>)[left] ?? ""}
                onChange={(e) => setResponse({ ...(response as Record<string, string>), [left]: e.target.value })}
              >
                <option value="">Choose…</option>
                {rights.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-center gap-3">
        {body.question_type !== "essay" && (
          <button type="button" onClick={() => void check()} disabled={busy || response === null} className={btnPrimary}>
            Check answer
          </button>
        )}
        <p role="status" className="text-sm">
          {result?.graded && (result.correct ? "Correct!" : "Not quite. Try again.")}
        </p>
      </div>
      {result?.graded && result.explanation && <p className="mt-2 text-sm text-ink-muted">{result.explanation}</p>}
    </div>
  );
}

function BubbleAuthor({ body, onChange }: { body: BubbleBody; onChange: (b: BubbleBody) => void }) {
  const set = (p: Partial<BubbleBody>) => onChange({ ...body, ...p });
  const accepted = Array.isArray(body.answer) ? body.answer.join("\n") : "";
  return (
    <div className="space-y-3">
      <label className="block text-xs font-medium text-ink-muted">
        Question type
        <select
          className={`${field} mt-1`}
          value={body.question_type}
          onChange={(e) => {
            const qt = e.target.value as QuestionType;
            set({
              question_type: qt,
              answer: qt === "true_false" ? true : qt === "multiple_choice" ? 0 : qt === "short_answer" ? [] : null,
              choices: qt === "multiple_choice" && body.choices.length < 2 ? ["", ""] : body.choices,
              pairs: qt === "matching" && !body.pairs.length ? [["", ""], ["", ""]] : body.pairs,
            });
          }}
        >
          {QTYPES.map((q) => (
            <option key={q.id} value={q.id}>
              {q.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-xs font-medium text-ink-muted">
        Question
        <textarea className={`${field} mt-1`} rows={2} value={body.prompt} onChange={(e) => set({ prompt: e.target.value })} />
      </label>
      {body.question_type === "multiple_choice" && (
        <fieldset>
          <legend className="mb-1 text-xs font-medium text-ink-muted">Choices (select the correct one)</legend>
          {body.choices.map((c, i) => (
            <div key={i} className="mb-1 flex items-center gap-2">
              <input type="radio" aria-label={`Choice ${i + 1} is correct`} checked={body.answer === i} onChange={() => set({ answer: i })} />
              <input
                aria-label={`Choice ${i + 1}`}
                className={field}
                value={c}
                onChange={(e) => set({ choices: body.choices.map((x, j) => (j === i ? e.target.value : x)) })}
              />
              <button
                type="button"
                aria-label={`Remove choice ${i + 1}`}
                disabled={body.choices.length <= 2}
                onClick={() =>
                  set({
                    choices: body.choices.filter((_, j) => j !== i),
                    answer: typeof body.answer === "number" && body.answer >= i ? Math.max(0, body.answer - 1) : body.answer,
                  })
                }
                className={btnQuiet}
              >
                ×
              </button>
            </div>
          ))}
          {body.choices.length < 12 && (
            <button type="button" onClick={() => set({ choices: [...body.choices, ""] })} className={btnQuiet}>
              + Add choice
            </button>
          )}
        </fieldset>
      )}
      {body.question_type === "true_false" && (
        <fieldset className="flex gap-4 text-sm">
          <legend className="mb-1 text-xs font-medium text-ink-muted">Correct answer</legend>
          {[true, false].map((v) => (
            <label key={String(v)} className="flex items-center gap-2">
              <input type="radio" checked={body.answer === v} onChange={() => set({ answer: v })} />
              {v ? "True" : "False"}
            </label>
          ))}
        </fieldset>
      )}
      {body.question_type === "short_answer" && (
        <label className="block text-xs font-medium text-ink-muted">
          Accepted answers (one per line; case and final punctuation are ignored)
          <textarea
            className={`${field} mt-1`}
            rows={2}
            value={accepted}
            onChange={(e) => set({ answer: e.target.value.split("\n") })}
          />
        </label>
      )}
      {body.question_type === "matching" && (
        <fieldset>
          <legend className="mb-1 text-xs font-medium text-ink-muted">Pairs</legend>
          {body.pairs.map(([l, r], i) => (
            <div key={i} className="mb-1 grid grid-cols-[1fr_1fr_auto] gap-1">
              <input aria-label={`Pair ${i + 1} left`} className={field} value={l}
                onChange={(e) => set({ pairs: body.pairs.map((p, j) => (j === i ? [e.target.value, p[1]] : p)) })} />
              <input aria-label={`Pair ${i + 1} right`} className={field} value={r}
                onChange={(e) => set({ pairs: body.pairs.map((p, j) => (j === i ? [p[0], e.target.value] : p)) })} />
              <button type="button" aria-label={`Remove pair ${i + 1}`} disabled={body.pairs.length <= 2}
                onClick={() => set({ pairs: body.pairs.filter((_, j) => j !== i) })} className={btnQuiet}>
                ×
              </button>
            </div>
          ))}
          {body.pairs.length < 12 && (
            <button type="button" onClick={() => set({ pairs: [...body.pairs, ["", ""]] })} className={btnQuiet}>
              + Add pair
            </button>
          )}
        </fieldset>
      )}
      {body.question_type !== "essay" && (
        <label className="block text-xs font-medium text-ink-muted">
          Explanation shown after checking (optional)
          <textarea className={`${field} mt-1`} rows={2} value={body.explanation} onChange={(e) => set({ explanation: e.target.value })} />
        </label>
      )}
    </div>
  );
}

function normalizeBubble(raw: Record<string, unknown>): BubbleBody {
  return {
    question_type: (raw.question_type as QuestionType) ?? "essay",
    prompt: String(raw.prompt ?? ""),
    choices: (raw.choices as string[]) ?? [],
    answer: (raw.answer as BubbleBody["answer"]) ?? null,
    pairs: (raw.pairs as [string, string][]) ?? [],
    explanation: String(raw.explanation ?? ""),
  };
}

function BubbleEditor({ a, onPatch, fresh }: { a: Annotation; onPatch: (p: Patch) => void; fresh: boolean }) {
  const [mode, setMode] = useState<"answer" | "edit">(fresh ? "edit" : "answer");
  const [draft, setDraft] = useState(() => normalizeBubble(a.body));
  useEffect(() => {
    if (mode === "answer") setDraft(normalizeBubble(a.body));
  }, [a.body, mode]);

  const cleaned = (): BubbleBody => ({
    ...draft,
    choices: draft.choices.map((c) => c.trim()).filter(Boolean),
    pairs: draft.pairs.filter(([l, r]) => l.trim() && r.trim()),
    answer: Array.isArray(draft.answer) ? draft.answer.map((x) => x.trim()).filter(Boolean) : draft.answer,
  });

  return (
    <>
      <div role="tablist" aria-label="Question mode" className="mb-3 flex gap-1 rounded-lg bg-panel p-0.5 text-sm">
        {(["answer", "edit"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => {
              if (m === "answer" && mode === "edit") onPatch({ body: { ...cleaned() } });
              setMode(m);
            }}
            className={`flex-1 rounded-md px-2 py-1 ${mode === m ? "bg-elevated font-medium shadow-sm" : "text-ink-muted"}`}
          >
            {m === "answer" ? "Answer" : "Edit question"}
          </button>
        ))}
      </div>
      {mode === "answer" ? (
        <BubbleAnswer a={a} body={normalizeBubble(a.body)} />
      ) : (
        <>
          <BubbleAuthor body={draft} onChange={setDraft} />
          <button
            type="button"
            className={`${btnPrimary} mt-3`}
            disabled={!draft.prompt.trim()}
            onClick={() => {
              onPatch({ body: { ...cleaned() } });
              setMode("answer");
            }}
          >
            Save question
          </button>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------- voice note

function VoiceEditor({ a, onPatch }: { a: Annotation; onPatch: (p: Patch) => void }) {
  const replace = useAnnotations((s) => s.replace);
  const [state, setState] = useState<"idle" | "recording" | "saving">("idle");
  const [err, setErr] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [transcript, setTranscript] = useState(String(a.body.transcript ?? ""));
  const [audioSrc, setAudioSrc] = useState<string>();
  useEffect(() => {
    if (!a.has_audio) return;
    let url: string | undefined;
    let live = true;
    mediaUrl(annotationsApi.audioUrl(a.id, a.updated_at))
      .then((u) => {
        url = u;
        if (live) setAudioSrc(u);
      })
      .catch(() => live && setErr("The recording could not be loaded."));
    return () => {
      live = false;
      if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
    };
  }, [a.id, a.has_audio, a.updated_at]);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; started: number; timer: number } | null>(null);
  useEffect(() => onPatch({ body: { transcript } }), [transcript]); // eslint-disable-line react-hooks/exhaustive-deps

  const stopAll = useCallback(() => {
    const r = rec.current;
    if (!r) return;
    window.clearInterval(r.timer);
    if (r.mr.state !== "inactive") r.mr.stop();
    r.stream.getTracks().forEach((t) => t.stop());
  }, []);
  useEffect(() => stopAll, [stopAll]);

  const start = async () => {
    setErr(null);
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setErr("This browser cannot record audio.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      mr.onstop = async () => {
        const started = rec.current?.started ?? Date.now();
        rec.current = null;
        const blob = new Blob(chunks, { type: mr.mimeType || "audio/webm" });
        setState("saving");
        try {
          replace(await annotationsApi.uploadAudio(a.id, blob, (Date.now() - started) / 1000));
        } catch (e) {
          setErr(e instanceof Error ? e.message : String(e));
        } finally {
          setState("idle");
        }
      };
      const started = Date.now();
      const timer = window.setInterval(() => setElapsed((Date.now() - started) / 1000), 250);
      rec.current = { mr, stream, started, timer };
      mr.start();
      setElapsed(0);
      setState("recording");
    } catch {
      setErr("Microphone permission was denied or no microphone was found.");
    }
  };

  return (
    <>
      {a.has_audio && state === "idle" && (
        <audio controls src={audioSrc} className="mb-3 w-full">
          <track kind="captions" />
        </audio>
      )}
      <div className="flex items-center gap-3">
        {state === "recording" ? (
          <button type="button" onClick={stopAll} aria-label="Stop recording" className={`${btn} bg-ink text-canvas`}>
            ■ Stop ({Math.floor(elapsed)}s)
          </button>
        ) : (
          <button type="button" onClick={() => void start()} disabled={state === "saving"} className={btnPrimary}>
            ● {a.has_audio ? "Record again" : "Record"}
          </button>
        )}
        <span role="status" className="text-sm text-ink-muted">
          {state === "recording" ? "Recording…" : state === "saving" ? "Saving…" : ""}
        </span>
      </div>
      {err && (
        <p role="alert" className="mt-2 text-sm">
          {err}
        </p>
      )}
      <label className="mt-3 block text-xs font-medium text-ink-muted">
        Transcript or summary (optional)
        <textarea className={`${field} mt-1`} rows={2} value={transcript} onChange={(e) => setTranscript(e.target.value)} />
      </label>
    </>
  );
}

// -------------------------------------------------------------------------- shell

/** Popover editor for the annotation in `useAnnotations.editing`, anchored to its marker. */
export function AnnotationEditor() {
  const editing = useAnnotations((s) => s.editing);
  const a = useAnnotations((s) => s.items.find((x) => x.id === s.editing));
  const { openEditor, update, remove } = useAnnotations.getState();
  const ref = useRef<HTMLDivElement>(null);
  const pending = useRef<Patch>({});
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const titleId = useId();
  const fresh = a ? Date.now() - Date.parse(a.created_at) < 5000 : false;

  /** Coalesce body edits and send them on close. Color/flag changes go out at once. */
  const onPatch = useCallback(
    (p: Patch) => {
      if (!a) return;
      const isText = p.body && Object.values(p.body).every((v) => typeof v === "string") && !p.color_key;
      if (isText) {
        pending.current = { ...pending.current, body: { ...(pending.current.body ?? {}), ...p.body } };
      } else {
        void update(a.id, p);
      }
    },
    [a, update],
  );

  const flush = useCallback(() => {
    const p = pending.current;
    pending.current = {};
    if (!a || !p.body) return;
    const changed = Object.entries(p.body).some(([k, v]) => a.body[k] !== v);
    if (changed) void update(a.id, p);
  }, [a, update]);

  const close = useCallback(() => {
    flush();
    const id = editing;
    openEditor(null);
    // Return focus to the marker that opened the editor.
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-annotation-id="${id}"]`)?.focus());
  }, [flush, editing, openEditor]);

  const place = useCallback(() => {
    const el = ref.current;
    if (!el || !editing) return;
    const anchor = document.querySelector(`[data-annotation-id="${editing}"]`);
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const at = useAnnotations.getState().editorAt;
    if (!anchor && at) {
      // Opened from the mark menu: stay beside the click.
      let left = at.x + 12;
      if (left + w > window.innerWidth - 8) left = Math.max(8, at.x - w - 12);
      setPos({ left, top: Math.min(Math.max(8, at.y - 16), window.innerHeight - h - 8) });
      return;
    }
    if (!anchor) {
      setPos({ left: window.innerWidth - w - 24, top: Math.max(16, (window.innerHeight - h) / 2) });
      return;
    }
    const r = anchor.getBoundingClientRect();
    let left = r.right + 10;
    if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 10);
    const top = Math.min(Math.max(8, r.top - 12), window.innerHeight - h - 8);
    setPos({ left, top });
  }, [editing]);

  useLayoutEffect(() => {
    pending.current = {};
    if (!editing) return setPos(null);
    const id = requestAnimationFrame(() => {
      place();
      ref.current?.querySelector<HTMLElement>("textarea, input, select, button:not([data-close])")?.focus();
    });
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("resize", place);
    };
  }, [editing, place]);

  if (!editing || !a) return null;

  const readQuoted = () => void readAloud.startRanges(wordRanges([a.anchor.word_ids]), "selection");

  return (
    <div
      ref={ref}
      role="dialog"
      aria-labelledby={titleId}
      className="fixed z-50 max-h-[calc(100dvh-1rem)] w-80 overflow-y-auto rounded-xl border border-line bg-elevated p-4 shadow-xl"
      style={pos ?? { visibility: "hidden", left: 0, top: 0 }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          close();
        }
      }}
    >
      <div className="mb-3 flex items-center gap-2">
        <h2 id={titleId} className="flex-1 text-sm font-semibold">
          {annotationLabel(a.type)} <span className="font-normal text-ink-muted">· page {a.page_index + 1}</span>
        </h2>
        <button type="button" data-close aria-label="Close" onClick={close} className="rounded-md px-2 text-lg leading-none text-ink-muted hover:text-ink">
          ×
        </button>
      </div>
      {a.quoted_text && (
        <blockquote className="mb-3 line-clamp-3 border-l-2 border-line pl-2 text-sm italic text-ink-muted">“{a.quoted_text}”</blockquote>
      )}
      {(a.type === "highlight" || a.type === "circle" || a.type === "strike") && <MarkEditor a={a} onPatch={onPatch} />}
      {a.type === "sticky_note" && <StickyEditor a={a} onPatch={onPatch} />}
      {a.type === "footnote" && <FootnoteEditor a={a} onPatch={onPatch} />}
      {a.type === "bubble_note" && <BubbleEditor a={a} onPatch={onPatch} fresh={fresh} />}
      {a.type === "voice_note" && <VoiceEditor a={a} onPatch={onPatch} />}
      <div className="mt-4 flex items-center justify-between border-t border-line pt-3">
        <button type="button" onClick={() => void remove(a.id)} className={`${btnQuiet} hover:text-annot-strike`}>
          Delete
        </button>
        <div className="flex gap-2">
          {a.anchor.word_ids.length > 0 && (
            <button type="button" onClick={readQuoted} className={btnQuiet}>
              Read aloud
            </button>
          )}
          <button type="button" onClick={close} className={btnPrimary}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

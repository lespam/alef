"use client";

import { useState } from "react";

import type { VocabEntry } from "@/lib/api";
import { speak } from "@/lib/tts/speak";

const field = "w-full rounded-md border border-line bg-canvas px-2 py-1 text-sm text-ink";

/** One vocabulary word: picture, syllables, definition; editable in place. */
export function VocabCard({
  e,
  onSave,
  onDelete,
}: {
  e: VocabEntry;
  onSave: (patch: Partial<VocabEntry>) => Promise<void> | void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ definition: "", icon: "", translation: "", syllables: "" });

  const startEdit = () => {
    setDraft({
      definition: e.definition ?? "",
      icon: e.icon ?? "",
      translation: e.translation ?? "",
      syllables: e.syllables.join("-"),
    });
    setEditing(true);
  };

  return (
    <li className="rounded-lg border border-line bg-elevated p-3 text-sm">
      <div className="flex items-start gap-2">
        {e.icon && (
          <span className="text-2xl leading-none" role="img" aria-label="Picture">
            {e.icon}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-ink">{e.term}</p>
          {(e.syllables.length > 1 || e.phonetic) && (
            <p className="text-xs text-ink-muted">
              {e.syllables.length > 1 && e.syllables.join(" · ")}
              {e.phonetic && <span className="ml-2 font-mono">/{e.phonetic}/</span>}
              {e.page_index !== null && <span className="ml-2">p. {e.page_index + 1}</span>}
            </p>
          )}
        </div>
        <button
          type="button"
          aria-label={`Say ${e.term} and its definition`}
          title="Read aloud"
          onClick={() => void speak([e.term, e.definition].filter(Boolean).join(". "), e.language).catch(() => undefined)}
          className="grid size-8 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-panel hover:text-ink"
        >
          <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M4 10v4h4l5 4V6L8 10zM16 9a4 4 0 0 1 0 6" />
          </svg>
        </button>
      </div>
      {!editing ? (
        <>
          {e.definition && <p className="mt-1.5">{e.definition}</p>}
          {e.translation && (
            <p className="mt-1 text-ink-muted">
              <span className="font-medium">{e.translation_language?.toUpperCase()}:</span> {e.translation}
            </p>
          )}
          {e.synonyms.length > 0 && <p className="mt-1 text-xs text-ink-muted">Synonyms: {e.synonyms.slice(0, 6).join(", ")}</p>}
          <div className="mt-2 flex gap-2 text-xs">
            <button type="button" onClick={startEdit} className="text-accent-text underline-offset-2 hover:underline">
              Edit
            </button>
            <button type="button" onClick={onDelete} className="text-ink-muted hover:text-annot-strike">
              Remove
            </button>
          </div>
        </>
      ) : (
        <form
          className="mt-2 space-y-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            void Promise.resolve(
              onSave({
                definition: draft.definition || null,
                icon: draft.icon || null,
                translation: draft.translation || null,
                syllables: draft.syllables.split(/[-·\s]+/).filter(Boolean),
              }),
            ).then(() => setEditing(false));
          }}
        >
          <label className="block text-xs text-ink-muted">
            Definition
            <textarea className={field} rows={2} value={draft.definition} onChange={(ev) => setDraft({ ...draft, definition: ev.target.value })} />
          </label>
          <div className="grid grid-cols-[4rem_1fr] gap-2">
            <label className="block text-xs text-ink-muted">
              Picture
              <input className={field} value={draft.icon} maxLength={8} onChange={(ev) => setDraft({ ...draft, icon: ev.target.value })} />
            </label>
            <label className="block text-xs text-ink-muted">
              Syllables (use -)
              <input className={field} value={draft.syllables} onChange={(ev) => setDraft({ ...draft, syllables: ev.target.value })} />
            </label>
          </div>
          <label className="block text-xs text-ink-muted">
            Translation
            <input className={field} value={draft.translation} onChange={(ev) => setDraft({ ...draft, translation: ev.target.value })} />
          </label>
          <div className="flex gap-2">
            <button type="submit" className="rounded-md bg-accent px-2.5 py-1 text-xs text-accent-ink">
              Save
            </button>
            <button type="button" onClick={() => setEditing(false)} className="rounded-md px-2.5 py-1 text-xs text-ink-muted hover:bg-panel">
              Cancel
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

"use client";

import { Fragment } from "react";

import type { AICitation } from "@/lib/api";

/** Minimal, safe Markdown for model answers: paragraphs, bullets, **bold**, and [n] citations. */
export function AnswerText({ text, citations, onCite }: { text: string; citations?: AICitation[]; onCite?: (c: AICitation) => void }) {
  const byN = new Map((citations ?? []).map((c) => [c.n, c]));

  const inline = (s: string, key: string) => {
    const parts = s.split(/(\*\*[^*]+\*\*|\[[\d,\s]+\])/g);
    return parts.map((p, i) => {
      if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={`${key}-${i}`}>{p.slice(2, -2)}</strong>;
      const m = /^\[([\d,\s]+)\]$/.exec(p);
      if (m) {
        const nums = m[1].split(",").map((x) => Number(x.trim())).filter((n) => byN.has(n));
        if (!nums.length) return <Fragment key={`${key}-${i}`}>{p}</Fragment>;
        return (
          <span key={`${key}-${i}`} className="whitespace-nowrap">
            {nums.map((n) => {
              const c = byN.get(n)!;
              return (
                <button
                  key={n}
                  type="button"
                  onClick={() => onCite?.(c)}
                  title={`${c.title}, page ${c.page_index + 1}`}
                  aria-label={`Source ${n}: ${c.title}, page ${c.page_index + 1}`}
                  className="mx-0.5 rounded bg-accent/15 px-1 font-mono text-xs text-accent-text hover:bg-accent/25"
                >
                  {n}
                </button>
              );
            })}
          </span>
        );
      }
      return <Fragment key={`${key}-${i}`}>{p.replace(/\*(?!\s)([^*]+)\*/g, "$1")}</Fragment>;
    });
  };

  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = (k: number) => {
    if (list.length) {
      blocks.push(
        <ul key={`ul-${k}`} className="my-1 list-disc space-y-1 pl-5">
          {list.map((li, j) => (
            <li key={j}>{inline(li, `li-${k}-${j}`)}</li>
          ))}
        </ul>,
      );
      list = [];
    }
  };
  text.split("\n").forEach((raw, k) => {
    const line = raw.trim();
    if (/^(\*\*\*|---)$/.test(line)) return flush(k);
    const bullet = /^[*\-•]\s+(.*)$/.exec(line) ?? /^\d+\.\s+(.*)$/.exec(line);
    if (bullet) return void list.push(bullet[1]);
    flush(k);
    if (!line) return;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    blocks.push(
      heading ? (
        <p key={k} className="mt-2 font-semibold">
          {inline(heading[1], `h-${k}`)}
        </p>
      ) : (
        <p key={k} className="my-1">
          {inline(line, `p-${k}`)}
        </p>
      ),
    );
  });
  flush(-1);
  return <div className="leading-relaxed">{blocks}</div>;
}

/** Plain text for speech: no Markdown marks, no citation numbers. */
export function speakableAnswer(text: string): string {
  return text
    .replace(/\[[\d,\s]+\]/g, "")
    .replace(/[*#_>`]/g, "")
    .replace(/\s+\n/g, "\n")
    .trim();
}

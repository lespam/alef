"use client";

import { Fragment } from "react";

import { usePreferences } from "@/lib/stores/preferences";

const SAMPLE = [
  "Reading is not a single skill but a braid of many: decoding the marks on the page, holding a sentence in working memory, and connecting each new idea to what came before.",
  "LuminaRead supports every strand of that braid. It reads aloud with word-level highlighting, lets you reshape the page to suit your eyes, and turns highlights into study notes you can keep.",
];

/** Bold the leading ~45% of each word to guide fixation (Bionic / focus-weight mode). */
function BionicText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\s+)/).map((token, i) => {
        if (/^\s+$/.test(token) || token.length < 2) return <Fragment key={i}>{token}</Fragment>;
        const cut = Math.ceil(token.length * 0.45);
        return (
          <Fragment key={i}>
            <span className="bionic-lead">{token.slice(0, cut)}</span>
            <span className="bionic-tail">{token.slice(cut)}</span>
          </Fragment>
        );
      })}
    </>
  );
}

/** Static preview of the reading surface and TTS highlight tokens (real reader ships in Step 2/3). */
export function ReadingPreview() {
  const bionic = usePreferences((s) => s.bionic);
  const [first, ...rest] = SAMPLE[0].split(/(?<=:)/);

  return (
    <article className="reading-surface mx-auto min-h-full px-10 py-14">
      <h1 className="mb-6 font-semibold" style={{ fontSize: "1.6em", lineHeight: 1.2 }}>
        Welcome to LuminaRead
      </h1>
      <p className="mb-[1em]">
        <span className="rounded-sm bg-tts-sentence">
          {first.split(" ").map((w, i, arr) =>
            i === 3 ? (
              <Fragment key={i}>
                <mark className="rounded-[0.3em] bg-tts-word px-[0.15em] text-tts-word-ink">{w}</mark>{" "}
              </Fragment>
            ) : (
              <Fragment key={i}>{bionic ? <BionicText text={w} /> : w}{i < arr.length - 1 ? " " : ""}</Fragment>
            ),
          )}
        </span>
        {bionic ? <BionicText text={rest.join("")} /> : rest.join("")}
      </p>
      <p>{bionic ? <BionicText text={SAMPLE[1]} /> : SAMPLE[1]}</p>
    </article>
  );
}

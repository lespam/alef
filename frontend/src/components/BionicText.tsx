import { Fragment } from "react";

/** Bold the leading ~45% of each word to guide fixation (Bionic / focus-weight mode). */
export function BionicText({ text }: { text: string }) {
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

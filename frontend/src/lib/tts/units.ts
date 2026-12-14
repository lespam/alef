import type { Word, Zone } from "@/lib/api";
import type { ReadingUnit } from "@/lib/stores/preferences";

const PHRASE_END = /[,;:.!?…)"”’\]]$/;

/** Is there a reading-unit boundary right after word `i` of `zone`? */
export function boundaryAfter(unit: ReadingUnit, zone: Zone, i: number, nextZone: Zone | undefined): boolean {
  const words: Word[] = zone.words;
  const w = words[i];
  const next = words[i + 1];
  if (!next) {
    // End of zone
    if (unit === "heading") return nextZone?.kind === "heading";
    return true;
  }
  switch (unit) {
    case "word":
      return true;
    case "phrase":
      return PHRASE_END.test(w.text) || next.sentence_index !== w.sentence_index;
    case "line":
      return next.line_index !== w.line_index;
    case "sentence":
      return next.sentence_index !== w.sentence_index;
    case "paragraph":
    case "heading":
      return false;
  }
}

export const UNIT_LABEL: Record<ReadingUnit, string> = {
  word: "Word",
  phrase: "Phrase",
  line: "Line",
  sentence: "Sentence",
  paragraph: "Paragraph",
  heading: "Section (to next heading)",
};

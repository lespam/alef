/** Offline dictionary, word prediction and spell-check, from the files in public/data. */

import type { LookupResult, Prediction, SpellIssue } from "@/lib/api";

/** [syllables, ipa, [[pos, text, example?]], synonyms, translation]; missing tails are empty. */
type Entry = [string?, string?, [string, string, string?][]?, string[]?, string?];
export const LANGS = ["en", "es"];

/** Replaced in tests, which read the files from disk. */
export const source = {
  load: async (path: string): Promise<unknown> => {
    const res = await fetch(new URL(`data/${path}.json`, document.baseURI));
    if (!res.ok) throw new Error(`Dictionary file missing: ${path}`);
    return res.json();
  },
};

const cache = new Map<string, Promise<unknown>>();
function file<T>(path: string): Promise<T | null> {
  let p = cache.get(path);
  if (!p) {
    p = source.load(path).catch(() => {
      cache.delete(path);
      return null;
    });
    cache.set(path, p);
  }
  return p as Promise<T | null>;
}

const base = (language: string) => (language || "en").slice(0, 2).toLowerCase();

/** Same key as shard() in backend/scripts/offline_data.py. */
const shard = (word: string) => {
  const c = word.normalize("NFD")[0]?.toLowerCase() ?? "_";
  return c >= "a" && c <= "z" ? c : "_";
};

export async function entry(word: string, lang: string): Promise<Entry | null> {
  if (!LANGS.includes(lang) || !word) return null;
  const words = await file<Record<string, Entry>>(`${lang}/${shard(word)}`);
  return words && Object.hasOwn(words, word) ? words[word] : null;
}

export const cleanTerm = (t: string) => (t.match(/\p{L}+(?:['’-]\p{L}+)*/gu) ?? [t.trim()]).join(" ");

/** Forms to try when a word itself has no definition: plurals and common endings. */
function baseForms(w: string, lang: string): string[] {
  const rules: [RegExp, string][] =
    lang === "es"
      ? [[/ces$/, "z"], [/es$/, ""], [/s$/, ""], [/as$/, "o"], [/a$/, "o"]]
      : [[/ies$/, "y"], [/es$/, ""], [/s$/, ""], [/(.)\1ing$/, "$1"], [/ing$/, "e"], [/ing$/, ""], [/(.)\1ed$/, "$1"], [/ed$/, "e"], [/ed$/, ""], [/ied$/, "y"]]; // prettier-ignore
  return rules.filter(([re]) => re.test(w)).map(([re, to]) => w.replace(re, to));
}

export async function lookup(rawTerm: string, language = "en", translateTo = ""): Promise<LookupResult> {
  const term = cleanTerm(rawTerm);
  const lang = base(language);
  const out: LookupResult = {
    term,
    language: lang,
    syllables: [],
    phonetic: null,
    phonetic_source: null,
    simple_definition: null,
    definitions: [],
    synonyms: [],
    translation: null,
    translation_language: translateTo || null,
    icon: null,
    sources: [],
    notice: null,
  };
  const words = term.toLowerCase().replaceAll("’", "'").split(" ");
  const parts = await Promise.all(words.map((w) => entry(w, lang)));
  out.syllables = words.flatMap((w, i) => parts[i]?.[0]?.split("·") ?? [w]);
  if (parts.every((p) => p?.[1])) {
    out.phonetic = parts.map((p) => p![1]).join(" ");
    out.phonetic_source = "dictionary";
  }
  let found = words.length === 1 ? parts[0] : null;
  if (words.length === 1 && !found?.[2]?.length) {
    for (const w of baseForms(words[0], lang)) {
      const e = await entry(w, lang);
      if (!e?.[2]?.length) continue;
      found = e;
      out.notice = `Showing the meaning of “${w}”.`;
      break;
    }
  }
  if (found?.[2]?.length) {
    out.definitions = found[2].map(([pos, text, example]) => ({ pos, text, examples: example ? [example] : [] }));
    out.sources.push(lang === "es" ? "Wiktionary (CC BY-SA)" : "Open English WordNet (CC BY)");
  }
  out.synonyms = found?.[3] ?? [];
  const target = base(translateTo);
  if (translateTo && target !== lang && LANGS.includes(target)) out.translation = found?.[4] || null;
  if (!out.definitions.length) {
    out.notice = LANGS.includes(lang)
      ? words.length > 1
        ? "Look up one word at a time."
        : "This word is not in the offline dictionary."
      : "The offline dictionary has English and Spanish words.";
  } else if (translateTo && target !== lang && !out.translation) {
    out.notice = LANGS.includes(target) ? "No offline translation for this word." : "Offline translations are English ↔ Spanish.";
  }
  return out;
}

// ------------------------------------------------------------------- word lists

interface Words {
  common: string[];
  rank: Map<string, number>;
  spell: Map<string, number>;
}
const lists = new Map<string, Promise<Words | null>>();

function wordList(language: string): Promise<Words | null> {
  const lang = base(language);
  if (!LANGS.includes(lang)) return Promise.resolve(null);
  let p = lists.get(lang);
  if (!p) {
    p = file<{ common: string; spell: string }>(`${lang}/words`).then((d) => {
      if (!d) {
        lists.delete(lang);
        return null;
      }
      const index = (s: string) => new Map(s.split(" ").map((w, i) => [w, i]));
      return { common: d.common.split(" "), rank: index(d.common), spell: index(d.spell) };
    });
    lists.set(lang, p);
  }
  return p;
}

const WORD = /\p{L}[\p{L}\p{N}_'’-]*/gu;
const matchCase = (word: string, partial: string, start: boolean) =>
  /^\p{Lu}/u.test(partial) || (start && !partial) ? word.slice(0, 1).toUpperCase() + word.slice(1) : word;

export async function predict(body: { text: string; language: string; limit?: number }, topic: string[], own: string) {
  const { text, limit = 6 } = body;
  const list = await wordList(body.language);
  const words = text.match(WORD) ?? [];
  const partial = words.length && text.endsWith(words.at(-1)!) ? words.pop()! : "";
  const p = partial.toLowerCase();
  const start = !words.length || /[.!?¡¿]\s*$/.test(text.slice(0, text.length - partial.length));
  const last = words.at(-1)?.toLowerCase();
  const mine = (own.match(WORD) ?? []).map((w) => w.toLowerCase());
  const counts = new Map<string, number>();
  const next = new Map<string, number>();
  mine.forEach((w, i) => {
    counts.set(w, (counts.get(w) ?? 0) + 1);
    if (last && mine[i - 1] === last) next.set(w, (next.get(w) ?? 0) + 1);
  });
  const found = new Map<string, { score: number; source: string; show: string }>();
  const add = (word: string, score: number, source: string) => {
    const w = word.toLowerCase();
    if (p && (!w.startsWith(p) || w === p)) return;
    if (score > (found.get(w)?.score ?? -1)) found.set(w, { score, source, show: source === "topic" ? word : (found.get(w)?.show ?? w) });
  };
  for (const [w, n] of next) add(w, 10 + n * 3, "your writing");
  for (const w of topic) add(w, counts.has(w.toLowerCase()) ? 10 : 8, "topic");
  if (p) {
    for (const [w, n] of counts) if (w.length > 2) add(w, 6 + Math.min(n, 4), "your writing");
    let left = limit * 4;
    list?.common.every((w, i) => {
      if (w.startsWith(p) && w !== p) {
        add(w, 5 - i / 10_000, "dictionary");
        left--;
      }
      return left > 0;
    });
  } else list?.common.slice(0, 200).forEach((w, i) => add(w, 2 - i / 1000, "common"));
  const rank = (w: string) => list?.rank.get(w) ?? 1e6;
  const predictions: Prediction[] = [...found]
    .sort(([a, x], [b, y]) => y.score - x.score || rank(a) - rank(b))
    .slice(0, limit)
    .map(([, f]) => ({ word: matchCase(f.show, partial, start), source: f.source }));
  return { predictions, offline_dictionary: !!list, notice: null };
}

const LETTERS = { en: "abcdefghijklmnopqrstuvwxyz'", es: "abcdefghijklmnopqrstuvwxyzáéíóúüñ" };

function* edits(w: string, letters: string) {
  for (let i = 0; i <= w.length; i++) {
    const [a, b] = [w.slice(0, i), w.slice(i)];
    if (b) yield a + b.slice(1);
    if (b.length > 1) yield a + b[1] + b[0] + b.slice(2);
    for (const c of letters) {
      if (b) yield a + c + b.slice(1);
      yield a + c + b;
    }
  }
}

function suggestions(w: string, known: Map<string, number>, letters: string): string[] {
  const hits = new Set<string>();
  const near = new Set(edits(w, letters));
  for (const e of near) if (known.has(e)) hits.add(e);
  // Two mistakes: only when one correction isn't enough, and not for very long words.
  if (!hits.size && w.length <= 12) for (const e of near) for (const f of edits(e, letters)) if (known.has(f)) hits.add(f);
  hits.delete(w);
  return [...hits].sort((a, b) => known.get(a)! - known.get(b)!).slice(0, 5);
}

export async function spellcheck(text: string, language: string, ignore: string[] = []) {
  const issues: SpellIssue[] = [];
  const matches = [...text.matchAll(WORD)];
  matches.forEach((m, i) => {
    const prev = matches[i - 1];
    if (!prev || m[0].length < 2 || m[0].toLowerCase() !== prev[0].toLowerCase()) return;
    const end = m.index + m[0].length;
    if (!text.slice(prev.index + prev[0].length, m.index).trim())
      issues.push({ start: prev.index, end, word: text.slice(prev.index, end), kind: "repeated", suggestions: [m[0]] });
  });
  const list = await wordList(language);
  if (!list) return { available: false, issues };
  const skip = new Set(ignore.map((w) => w.toLowerCase()));
  const letters = LETTERS[base(language) as "en"];
  const memo = new Map<string, string[]>();
  for (const m of matches) {
    const w = m[0].replace(/^['’-]+|['’-]+$/g, "");
    const lw = w.toLowerCase().replaceAll("’", "'");
    if (w.length < 2 || skip.has(lw) || /\p{Lu}/u.test(w.slice(1)) || /\d/.test(w)) continue;
    if (list.spell.has(lw) || lw.split("-").every((x) => list.spell.has(x)) || (await entry(lw, base(language)))?.[2]?.length) continue;
    if (!memo.has(lw)) memo.set(lw, suggestions(lw, list.spell, letters));
    issues.push({ start: m.index, end: m.index + m[0].length, word: m[0], kind: "spelling", suggestions: memo.get(lw)!.map((s) => matchCase(s, w, false)) });
  }
  return { available: true, issues: issues.sort((a, b) => a.start - b.start) };
}

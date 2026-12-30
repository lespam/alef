import { readFile } from "node:fs/promises";

import { describe, expect, it, vi } from "vitest";

import { authUrl, readAnswer } from "../drive/signin";
import { plan, type Snapshot } from "../drive/plan";
import { calculate } from "../server/calculator";
import { bibliography, bibtexKey, formatted, fromDocument } from "../server/citations";
import { lookup, predict, source, spellcheck } from "../server/dictionary";
import { buildPage, pageFromFragments } from "../server/layout";
import { guessLanguage, markdownBlocks, paginate, plainBlocks } from "../server/text";
import { buildTemplate, outlineFromGraph, outlineMarkdown, scaffold, templateList, topicWords } from "../server/writing";
import { chunkEnd } from "../speech";
import expected from "./expected.json";

source.load = async (path) => JSON.parse(await readFile(`${import.meta.dirname}/../public/data/${path}.json`, "utf8"));

describe("same results as the backend", () => {
  it.each(expected.calculator)("$language: $expression", ({ expression, language, result }) => {
    const got = calculate(expression, language);
    expect({ ...got, value: null }).toEqual({ ...result, value: null });
    if (result.value !== null) expect(got.value).toBeCloseTo(result.value, 9);
  });

  it.each(expected.citations)("citation: $csl.title", ({ csl, key, formatted: want }) => {
    expect(bibtexKey(csl)).toBe(key);
    expect(formatted(csl, null)).toEqual(want);
  });

  it.each(["apa", "mla", "bibtex"] as const)("bibliography in %s", (style) => {
    const items = expected.citations.map((c) => ({ csl: c.csl, bibtex_key: c.key }));
    expect(bibliography(items, style)).toBe(expected.bibliography[style]);
  });

  it("mind map to outline and draft", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { nodes, edges, ...want } = expected.writing as any;
    const outline = outlineFromGraph(nodes, edges);
    expect(outlineMarkdown(outline)).toBe(want.outline);
    expect(scaffold(outline)).toBe(want.scaffold);
    expect(topicWords(nodes)).toEqual(want.topic_words);
  });
});

describe("writing", () => {
  it("templates become one tree", () => {
    for (const { key } of templateList("es")) {
      const { nodes, edges } = buildTemplate(key, "es");
      expect(edges).toHaveLength(nodes.length - 1);
      expect(outlineFromGraph(nodes, edges)).toHaveLength(1);
    }
  });
  it("reads authors and year from a document", () => {
    expect(fromDocument("T", "Ana Ruiz; Lee, Bo", "D:20190304")).toEqual({
      type: "book",
      title: "T",
      author: [{ family: "Ruiz", given: "Ana" }, { family: "Lee", given: "Bo" }],
      issued: { "date-parts": [[2019]] },
    });
  });
});

describe("offline dictionary", () => {
  it("defines and translates Spanish words", async () => {
    const r = await lookup("Casa,", "es", "en");
    expect(r.syllables).toEqual(["ca", "sa"]);
    expect(r.phonetic).toBe("ˈkasa");
    expect(r.definitions.length).toBeGreaterThan(1);
    expect(r.translation).toContain("house");
  });
  it("defines and translates English words, also in the plural", async () => {
    expect((await lookup("house", "en", "es")).translation).toContain("casa");
    const r = await lookup("photographs", "en", "es");
    expect(r.definitions.length).toBeGreaterThan(0);
  });
  it("explains what is missing", async () => {
    expect((await lookup("zzxqk", "en")).notice).toMatch(/not in the offline dictionary/);
    expect((await lookup("Haus", "de")).notice).toMatch(/English and Spanish/);
  });
  it("suggests words", async () => {
    const out = await predict({ text: "The photo", language: "en" }, ["photosynthesis"], "The photo");
    expect(out.predictions[0]).toEqual({ word: "photosynthesis", source: "topic" });
    expect(out.predictions.length).toBeGreaterThan(3);
    const next = await predict({ text: "I like green ", language: "en" }, [], "green tea is good. I like green ");
    expect(next.predictions[0].word).toBe("tea");
  });
  it("finds misspelled and repeated words", async () => {
    const { issues } = await spellcheck("The the recieve house NASA", "en");
    expect(issues.map((i) => [i.word, i.kind])).toEqual([["The the", "repeated"], ["recieve", "spelling"]]);
    expect(issues[1].suggestions).toContain("receive");
    const es = await spellcheck("La nesecidad de leer", "es", []);
    expect(es.issues[0].suggestions).toContain("necesidad");
  });
});

describe("documents", () => {
  it("numbers words so that offsets match the zone text", () => {
    const [raw] = paginate([markdownBlocks("# Title\n\nHello **big** world. Bye now.\n\n- one\n- two")]);
    const page = buildPage("doc", 0, raw);
    expect(page.zones[0].kind).toBe("heading");
    for (const z of page.zones) for (const w of z.words) expect(z.text.slice(w.char_start, w.char_end)).toBe(w.text);
    const p = page.zones[1];
    expect(p.text).toBe("Hello big world. Bye now.");
    expect(p.words.map((w) => w.sentence_index)).toEqual([0, 0, 0, 1, 1]);
  });
  it("reads two columns one after the other", () => {
    const line = (text: string, x: number, y: number) =>
      text.split(" ").map((t, i) => ({ text: t, bbox: [x + i * 40, y, x + i * 40 + 35, y + 10] as [number, number, number, number], size: 10, glued: false }));
    const rows = [0, 1, 2, 3, 4, 5];
    const fragments = rows.flatMap((r) => [...line(`left${r} aa bb cc dd`, 50, 100 + r * 12), ...line(`right${r} aa bb cc dd`, 320, 100 + r * 12)]);
    const text = buildPage("d", 0, pageFromFragments(fragments, 600, 800, 0)).zones.map((z) => z.text).join(" ");
    expect(text.indexOf("left5")).toBeLessThan(text.indexOf("right0"));
  });
  it("guesses the language", () => {
    expect(guessLanguage("La casa de la abuela está en el campo y los niños juegan con el perro", "en")).toBe("es");
    expect(guessLanguage("The house is on the hill and the children play with the dog", "es")).toBe("en");
  });
  it("keeps plain paragraphs apart", () => {
    expect(paginate([plainBlocks("One.\n\nTwo.")])[0].zones).toHaveLength(2);
  });
});

describe("speech", () => {
  const words = "One two. Three four five.".split(" ");
  const s = { words, sentences: words.map(() => null) };
  it("speaks one sentence at a time and stops where the reader pauses", () => {
    expect(chunkEnd(s, 0)).toBe(1);
    expect(chunkEnd(s, 2)).toBe(4);
    expect(chunkEnd(s, 2, (i) => i === 3)).toBe(3);
  });
  it("splits very long sentences", () => {
    const long = Array.from({ length: 200 }, () => "word");
    expect(chunkEnd({ words: long, sentences: long.map(() => 0) }, 0)).toBeLessThan(45);
  });
  it("reports position, pauses and the end", async () => {
    const said: string[] = [];
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ voiceURI: "es", name: "Es", lang: "es-MX", localService: true, default: true }],
      cancel: () => {},
      speak: (u: SpeechSynthesisUtterance) => {
        said.push(u.text);
        setTimeout(() => {
          u.onstart?.({} as SpeechSynthesisEvent);
          u.onboundary?.({ name: "word", charIndex: u.text.lastIndexOf(" ") + 1 } as SpeechSynthesisEvent);
          u.onend?.({} as SpeechSynthesisEvent);
        }, 5);
      },
    });
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(public text: string) {} });
    vi.stubGlobal("navigator", { languages: ["es-MX"] });
    const { DevicePlayer, prepare } = await import("../speech");
    const synth = await prepare(words.map((text) => ({ id: null, text })), "es");
    const p = new DevicePlayer(`${synth.audio_url}?pitch=3`);
    p.playbackRate = 1;
    p.currentTime = 1.001 / Math.pow(2, 3 / 12);
    const times: number[] = [];
    p.addEventListener("chunkend", () => times.push(p.currentTime * Math.pow(2, 3 / 12)));
    const end = new Promise((r) => p.addEventListener("ended", r));
    await p.play();
    await end;
    expect(said).toEqual(["two.", "Three four five."]);
    expect(times.map((t) => +t.toFixed(2))).toEqual([1.96, 4.96]);
    expect(p.ended).toBe(true);
  });
});

describe("Google Drive", () => {
  const SCOPE = "https://www.googleapis.com/auth/drive.file";
  const pending = { state: "s1", action: "open" as const, until: 2000 };
  const ok = `#state=s1&access_token=T&expires_in=3600&scope=${encodeURIComponent(SCOPE)}&picked_file_ids=a,b`;
  it("reads Google's answer only when we asked for it", () => {
    expect(readAnswer("#/read/x?page=2", pending, 1000)).toBeNull();
    expect(readAnswer(ok, pending, 1000)).toMatchObject({ action: "open", picked: ["a", "b"], error: null, token: { value: "T" } });
    for (const p of [null, { ...pending, state: "other" }, { ...pending, until: 1 }]) {
      expect(readAnswer(ok, p, 1000)).toMatchObject({ token: null, error: expect.stringMatching(/expired/) });
    }
    expect(readAnswer("#error=access_denied&state=s1", pending, 1000)).toMatchObject({ token: null, error: "Google Drive was not connected." });
    expect(readAnswer("#state=s1&access_token=T&scope=email", pending, 1000)).toMatchObject({ token: null });
  });
  it("asks for the smallest permission", () => {
    const q = new URL(authUrl("sync", "s", "https://x/")).searchParams;
    expect(q.get("scope")).toBe(SCOPE);
    expect(q.has("trigger_onepick")).toBe(false);
  });

  const row = (id: string, updated_at?: string, document_id = "d") => ({ id, updated_at, document_id });
  const snap = (rows: Snapshot["rows"], deleted = {}): Snapshot => ({ rows, deleted });
  it("keeps the newest version of each row", () => {
    const mine = snap({ documents: [row("d", "1")], annotations: [row("a", "2"), row("b", "5")], pages: [row("p"), row("q", "3")] });
    const theirs = snap({ documents: [row("d", "1")], annotations: [row("a", "3"), row("b", "4"), row("c", "1")], pages: [row("p", "2"), row("q")] });
    const { put } = plan(mine, theirs);
    expect(put.documents).toEqual([]);
    expect(put.annotations!.map((r) => r.id)).toEqual(["a", "c"]);
    expect(put.pages!.map((r) => r.id)).toEqual(["p"]);
  });
  it("deletes on both sides unless the row changed later", () => {
    const mine = snap({ documents: [row("d", "1"), row("e", "1")], bookmarks: [row("k", "9")] }, { "documents/f": "4" });
    const theirs = snap({ documents: [row("d", "1"), row("f", "1")], pages: [row("f.0", undefined, "f")] }, { "documents/e": "3", "bookmarks/k": "5" });
    const { put, remove, deleted } = plan(mine, theirs);
    expect(remove.documents).toEqual(["e"]);
    expect(remove.bookmarks).toEqual([]);
    expect(put.documents).toEqual([]);
    expect(put.pages).toEqual([]); // pages of a document deleted here
    expect(deleted).toMatchObject({ "documents/e": "3", "documents/f": "4" });
  });
});

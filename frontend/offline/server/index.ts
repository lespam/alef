/**
 * Answers the app's /api calls inside the browser (same paths and shapes as the FastAPI
 * backend, see src/lib/api.ts). Data lives in IndexedDB and never leaves the device.
 */

import type { Annotation, Bookmark, Citation, CornellNote, Csl, DocumentDetail, MindMap, SearchHit, Sketch, VocabEntry } from "@/lib/api";

import * as speech from "../speech";
import * as ann from "./annotations";
import { calculate } from "./calculator";
import * as cite from "./citations";
import { db, type Table } from "./db";
import { cleanTerm, lookup, predict, spellcheck } from "./dictionary";
import { ApiProblem, now, uuid } from "./http";
import { importFile, ingest, removeDocument, type DocumentRow } from "./ingest";
import type { PageRow } from "./layout";
import * as profiles from "./profiles";
import * as writing from "./writing";
import * as zones from "./zones";

interface Req {
  id: string;
  /** Second path parameter. */
  sub: string;
  query: URLSearchParams;
  // Bodies come from our own typed client, so they aren't validated field by field.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  form: FormData;
}
type Handler = (r: Req) => unknown;
const routes: { method: string; re: RegExp; handler: Handler; feature?: string }[] = [];
/** `{}` in a path stands for one id. */
function on(method: string, path: string, handler: Handler, feature?: string) {
  routes.push({ method, re: new RegExp(`^${path.replaceAll("{}", "([^/]+)")}$`), handler, feature });
}

const NAMES: Partial<Record<Table, string>> = {
  documents: "Document",
  bookmarks: "Bookmark",
  cornell: "Cornell notes",
  vocabulary: "Vocabulary entry",
  mindmaps: "Mind map",
  citations: "Citation",
  sketches: "Sketch",
};
async function find<T extends { id: string }>(t: Table, id: string): Promise<T> {
  const row = await db.get<T>(t, id);
  if (!row) throw new ApiProblem(404, `${NAMES[t]} not found`);
  return row;
}
async function save<T extends { id: string }>(t: Table, row: T): Promise<T> {
  const out = { ...row, updated_at: now() };
  await db.put(t, out);
  return out;
}
const stamps = () => ({ id: uuid(), created_at: now(), updated_at: now() });
const newest = (a: { updated_at: string }, b: { updated_at: string }) => b.updated_at.localeCompare(a.updated_at);
/** Only the keys that were sent. */
const only = (body: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(keys.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
const removeFrom = (t: Table) => async (r: Req) => {
  await find(t, r.id);
  await db.remove(t, r.id);
};
function attachment(data: string | Blob, name: string, type?: string) {
  const headers: Record<string, string> = { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}` };
  if (type) headers["Content-Type"] = `${type}; charset=utf-8`;
  return new Response(data, { headers });
}
const fileName = (title: string, fallback: string) => title.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || fallback;

// ------------------------------------------------------------------- documents

const docOut = (d: DocumentRow): DocumentDetail => ({
  ...d,
  translated_from: null,
  has_pdf: d.source_type === "pdf",
  meta: d.meta as DocumentDetail["meta"],
});
const doc = (id: string) => find<DocumentRow>("documents", id);

on("GET", "/health", () => ({ status: "ok", version: "offline", fts5: false }));
on("GET", "/documents", async () =>
  (await db.all<DocumentRow>("documents")).sort(newest).map(docOut),
);
on("POST", "/documents/import", async ({ form }) => docOut(await importFile(form.get("file") as File)));
on("GET", "/documents/{}", async ({ id }) => docOut(await doc(id)));
on("DELETE", "/documents/{}", async ({ id }) => removeDocument((await doc(id)).id));
on("POST", "/documents/{}/reprocess", async ({ id }) => {
  await db.put("documents", { ...(await doc(id)), status: "pending", error: null });
  void ingest(id);
  return docOut(await doc(id));
});
const file = async (id: string) => {
  const f = await db.get<{ id: string; blob: Blob }>("files", id);
  if (!f) throw new ApiProblem(404, "File not found");
  return f.blob;
};
on("GET", "/documents/{}/file", async ({ id }) => new Response(await file(id)));
on("GET", "/documents/{}/download", async ({ id }) => attachment(await file(id), String((await doc(id)).meta.original_filename ?? "document")));
const pagesOf = async (id: string) => (await db.ofDocument<PageRow>("pages", id)).sort((a, b) => a.page.page_index - b.page.page_index);
on("GET", "/documents/{}/pages", async ({ id }) => (await pagesOf(id)).map((p) => p.page));
on("GET", "/documents/{}/pages/{}/layout", async ({ id, sub }) => {
  const p = await zones.loadPage(`${id}.${sub}`);
  return { page: p.page, zones: p.zones };
});

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
on("GET", "/search", async ({ query }) => {
  const terms: string[] = fold(query.get("q") ?? "").match(/[\p{L}\p{N}]+/gu) ?? [];
  const hits: (SearchHit & { score: number })[] = [];
  if (!terms.length) return hits;
  for (const id of await db.keys("documents")) {
    for (const p of await db.ofDocument<PageRow>("pages", id)) {
      for (const z of p.zones) {
        if (z.behavior === "IGNORE") continue;
        const words = z.text.split(/\s+/);
        const match = words.map((w) => (fold(w).match(/[\p{L}\p{N}]+/gu) ?? []).some((x) => terms.includes(x)));
        const present = new Set(words.flatMap((w) => fold(w).match(/[\p{L}\p{N}]+/gu) ?? []));
        if (!terms.every((t) => present.has(t))) continue;
        const from = Math.max(0, match.indexOf(true) - 5);
        const cut = words.slice(from, from + 12).map((w, i) => (match[from + i] ? `[${w}]` : w));
        const snippet = `${from ? "…" : ""}${cut.join(" ")}${from + 12 < words.length ? "…" : ""}`;
        hits.push({ zone_id: z.id, document_id: id, page_index: p.page.page_index, snippet, score: match.filter(Boolean).length / Math.sqrt(words.length) });
      }
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 20);
});

on("POST", "/zones", ({ body }) => zones.createZone(body));
on("POST", "/zones/merge", ({ body }) => zones.mergeZones(body.zone_ids));
on("POST", "/zones/reorder", ({ body }) => zones.reorderZones(body.page_id, body.zone_ids));
on("POST", "/zones/{}/split", ({ id, body }) => zones.splitZone(id, body.at_word_id));
on("PATCH", "/zones/{}", ({ id, body }) => zones.updateZone(id, body));
on("DELETE", "/zones/{}", ({ id }) => zones.deleteZone(id));

// Nothing to translate here, but the reader asks for the list of versions.
on("GET", "/documents/{}/translations", async ({ id }) => {
  const d = await doc(id);
  return { documents: [{ id, title: d.title, language: d.language, original: true }], jobs: [], kept_original: 0 };
});

// ------------------------------------------------------------------- annotations

on("GET", "/highlight-colors", ann.palette);
on("PATCH", "/highlight-colors/{}", ({ id, body }) => ann.updateColor(id, body));
on("GET", "/documents/{}/annotations", async ({ id }) =>
  (await db.ofDocument<Annotation>("annotations", id)).sort((a, b) => a.page_index - b.page_index || a.created_at.localeCompare(b.created_at)),
);
on("POST", "/annotations", ({ body }) => ann.createAnnotation(body));
on("PATCH", "/annotations/{}", ({ id, body }) => ann.updateAnnotation(id, body));
on("DELETE", "/annotations/{}", async ({ id }) => {
  await ann.getAnnotation(id);
  await db.remove("audio", id);
  await db.remove("annotations", id);
});
on("POST", "/annotations/{}/audio", async ({ id, form, query }) => {
  const a = await ann.getAnnotation(id);
  if (a.type !== "voice_note") throw new ApiProblem(422, "Only voice notes have audio");
  const blob = form.get("file") as Blob;
  if (!blob.size) throw new ApiProblem(422, "The recording is empty");
  await db.put("audio", { id, blob: new Blob([blob], { type: blob.type }) });
  const duration_s = Number(query.get("duration_s")) || 0;
  return save("annotations", { ...a, has_audio: true, body: { ...a.body, duration_s, mime: blob.type } });
});
on("GET", "/annotations/{}/audio", async ({ id }) => {
  const a = await db.get<{ id: string; blob: Blob }>("audio", id);
  if (!a) throw new ApiProblem(404, "No audio for this note");
  return new Response(a.blob);
});
on("POST", "/annotations/{}/check", async ({ id, body }) => {
  const a = await ann.getAnnotation(id);
  if (a.type !== "bubble_note") throw new ApiProblem(422, "Only questions can be checked");
  return ann.checkAnswer(a.body, body.response);
});
on("GET", "/documents/{}/study-outline", async ({ id, query }) => ann.studyOutline(await doc(id), query.getAll("color")));

// ------------------------------------------------------------------- bookmarks

on("GET", "/bookmarks", async ({ query }) => {
  const id = query.get("document_id");
  const rows = id ? await db.ofDocument<Bookmark>("bookmarks", id) : await db.all<Bookmark>("bookmarks");
  const titles = new Map((await db.all<DocumentRow>("documents")).map((d) => [d.id, d.title]));
  return rows
    .map((b) => ({ ...b, document_title: titles.get(b.document_id) ?? "" }))
    .sort((a, b) => a.document_title.localeCompare(b.document_title) || a.document_id.localeCompare(b.document_id) || a.page_index - b.page_index);
});
on("POST", "/bookmarks", async ({ body }) => {
  const d = await doc(body.document_id);
  const page = await db.get<PageRow>("pages", `${d.id}.${body.page_index}`);
  if (!page) throw new ApiProblem(422, "That page doesn't exist");
  const zone = page.zones.find((z) => z.id === body.zone_id);
  const old = (await db.ofDocument<Bookmark>("bookmarks", d.id)).find((b) => b.page_index === body.page_index);
  return save("bookmarks", {
    ...stamps(),
    label: "",
    ...old,
    document_id: d.id,
    document_title: d.title,
    page_index: body.page_index,
    zone_id: zone?.id ?? null,
    y: body.y ?? null,
    snippet: zone?.text.split(/\s+/).join(" ").slice(0, 200) ?? "",
  });
});
on("PATCH", "/bookmarks/{}", async ({ id, body }) => save("bookmarks", { ...(await find<Bookmark>("bookmarks", id)), label: body.label.trim() }));
on("DELETE", "/bookmarks/{}", removeFrom("bookmarks"));

// ------------------------------------------------------------------- study tools

const ofDoc = <T extends { document_id: string | null }>(rows: T[], id: string | null) => (id ? rows.filter((r) => r.document_id === id) : rows);
const titleOf = async (id: string | null) => (id && (await db.get<DocumentRow>("documents", id))?.title) || null;

on("GET", "/cornell", async ({ query }) => ofDoc((await db.all<CornellNote>("cornell")).sort(newest), query.get("document_id")));
on("POST", "/cornell", async ({ body }) => {
  const d = body.document_id ? await doc(body.document_id) : null;
  const rows = d && body.from_annotations !== false ? await ann.cornellRows(d.id, body.colors) : [];
  const title = body.title || (d ? `Notes: ${d.title}` : "Cornell notes");
  return save("cornell", { ...stamps(), document_id: d?.id ?? null, title, rows: rows.length ? rows : [ann.newRow()], summary: "" });
});
on("GET", "/cornell/{}", ({ id }) => find("cornell", id));
on("PATCH", "/cornell/{}", async ({ id, body }) => save("cornell", { ...(await find<CornellNote>("cornell", id)), ...only(body, "title", "summary", "rows") }));
on("POST", "/cornell/{}/sync", async ({ id }) => {
  const note = await find<CornellNote>("cornell", id);
  if (!note.document_id) return note;
  const have = new Set(note.rows.map((r) => r.source?.annotation_id));
  const fresh = (await ann.cornellRows(note.document_id)).filter((r) => !have.has(r.source?.annotation_id));
  return fresh.length ? save("cornell", { ...note, rows: [...note.rows.filter((r) => r.cue || r.note), ...fresh] }) : note;
});
on("DELETE", "/cornell/{}", removeFrom("cornell"));
on("GET", "/cornell/{}/export", async ({ id }) => {
  const note = await find<CornellNote>("cornell", id);
  return attachment(ann.cornellMarkdown(note, await titleOf(note.document_id)), `${fileName(note.title, "cornell")}.md`, "text/markdown");
});

const vocabulary = async (id: string | null) =>
  ofDoc((await db.all<VocabEntry>("vocabulary")).sort((a, b) => a.term.localeCompare(b.term)), id);
async function vocabEntry(term: string, language: string, translateTo: string | undefined, rest: Partial<VocabEntry>): Promise<VocabEntry> {
  const info = await lookup(term, language, translateTo);
  const d = info.definitions[0];
  return {
    ...stamps(),
    document_id: null,
    annotation_id: null,
    page_index: null,
    ...rest,
    term: info.term,
    language,
    definition: d ? (d.pos ? `(${d.pos}) ${d.text}` : d.text) : null,
    syllables: info.syllables,
    phonetic: info.phonetic,
    synonyms: info.synonyms,
    icon: null,
    translation: info.translation,
    translation_language: info.translation_language,
  };
}
on("GET", "/vocabulary", ({ query }) => vocabulary(query.get("document_id")));
on("GET", "/vocabulary/export", async ({ query }) => {
  const id = query.get("document_id");
  const format = query.get("format") ?? "md";
  const text = ann.vocabularyExport(await vocabulary(id), format, (await titleOf(id)) ?? "All documents");
  return attachment(text, `vocabulary.${format}`, format === "csv" ? "text/csv" : "text/markdown");
});
on("POST", "/vocabulary", async ({ body }) => {
  const d = body.document_id ? await doc(body.document_id) : null;
  const rest = { document_id: d?.id ?? null, annotation_id: body.annotation_id ?? null, page_index: body.page_index ?? null };
  return save("vocabulary", await vocabEntry(body.term, body.language || d?.language || "en", body.translate_to, rest));
});
on("POST", "/vocabulary/from-annotations", async ({ body }) => {
  const d = await doc(body.document_id);
  const have = new Set((await vocabulary(d.id)).map((e) => e.term.toLowerCase()));
  const created: VocabEntry[] = [];
  for (const a of await ann.vocabularyTerms(d.id, body.color_key ?? "vocabulary")) {
    const term = cleanTerm(a.quoted_text!);
    if (!term || term.length > 256 || have.has(term.toLowerCase())) continue;
    have.add(term.toLowerCase());
    created.push(await vocabEntry(term, d.language, body.translate_to, { document_id: d.id, annotation_id: a.id, page_index: a.page_index }));
  }
  if (created.length) await db.put("vocabulary", ...created);
  return created;
});
on("PATCH", "/vocabulary/{}", async ({ id, body }) => save("vocabulary", { ...(await find<VocabEntry>("vocabulary", id)), ...body, id }));
on("DELETE", "/vocabulary/{}", removeFrom("vocabulary"));

on("GET", "/reference/status", () => ({
  syllables: true,
  phonetic: true,
  phonetic_languages: "en, es",
  dictionaries: { en: true, es: true },
  wordnet: true,
  wordnet_reason: null,
  cloud: false,
}));
on("GET", "/reference/lookup", ({ query: q }) => lookup(q.get("term") ?? "", q.get("language") ?? "en", q.get("translate_to") ?? ""), "dictionary");
on("POST", "/calculator/evaluate", ({ body }) => calculate(body.expression, body.language), "calculator");

// ------------------------------------------------------------------- writing studio

const map = (id: string) => find<MindMap>("mindmaps", id);
on("GET", "/mindmaps/templates", ({ query }) => writing.templateList(query.get("language") ?? "en"));
on("GET", "/mindmaps", async () => (await db.all<MindMap>("mindmaps")).sort(newest));
on("POST", "/mindmaps", ({ body }) => {
  const { nodes, edges } = writing.buildTemplate(body.template, body.language);
  const label = writing.templateList(body.language).find((t) => t.key === body.template)!.label;
  return save("mindmaps", {
    ...stamps(),
    title: body.title || (body.template === "blank" ? "Untitled map" : label),
    template: body.template,
    nodes,
    edges,
    outline: writing.outlineFromGraph(nodes, edges),
    draft_markdown: "",
    topic_words: writing.topicWords(nodes),
  });
});
on("GET", "/mindmaps/{}", ({ id }) => map(id));
on("PATCH", "/mindmaps/{}", async ({ id, body }) =>
  save("mindmaps", {
    ...(await map(id)),
    ...(body.nodes ? { topic_words: writing.topicWords(body.nodes) } : {}),
    ...only(body, "title", "nodes", "edges", "outline", "draft_markdown", "topic_words"),
  }),
);
on("DELETE", "/mindmaps/{}", removeFrom("mindmaps"));
on("POST", "/mindmaps/{}/outline", async ({ id }) => {
  const m = await map(id);
  return save("mindmaps", { ...m, outline: writing.outlineFromGraph(m.nodes, m.edges) });
});
on("GET", "/mindmaps/{}/scaffold", async ({ id }) => ({ markdown: writing.scaffold((await map(id)).outline) }));
on("GET", "/mindmaps/{}/export", async ({ id, query }) => {
  const m = await map(id);
  const part = query.get("part") ?? "all";
  const chunks = [`# ${m.title}\n`];
  if (part !== "draft") chunks.push(`## Outline\n\n${writing.outlineMarkdown(m.outline)}`);
  if (part !== "outline" && m.draft_markdown.trim()) chunks.push(`${part === "all" ? "## Draft\n\n" : ""}${m.draft_markdown.trim()}\n`);
  return attachment(chunks.join("\n"), `${fileName(m.title, "draft")}.md`, "text/markdown");
});
on(
  "POST",
  "/writing/predict",
  async ({ body }) => {
    const m = body.mind_map_id ? await db.get<MindMap>("mindmaps", body.mind_map_id) : undefined;
    return predict(body, m?.topic_words ?? [], `${m?.draft_markdown ?? ""}\n${body.text}`);
  },
  "word_prediction",
);
on("POST", "/writing/spellcheck", ({ body }) => spellcheck(body.text, body.language, body.ignore), "spell_check");
on("GET", "/stt/status", () => ({ local: false, model: "", cloud: false }));

type CitationRow = Omit<Citation, "formatted">;
const citeOut = (c: CitationRow): Citation => ({ ...c, formatted: cite.formatted(c.csl, c.bibtex_key) });
const cleanCsl = (csl: Csl): Csl => {
  if (!String(csl.title ?? "").trim()) throw new ApiProblem(422, "A citation needs a title");
  return { type: "book", ...csl };
};
const newCitation = async (csl: Csl, document_id: string | null = null) =>
  citeOut(await save<CitationRow>("citations", { ...stamps(), document_id, csl, bibtex_key: cite.bibtexKey(csl) }));
const citations = async () => (await db.all<CitationRow>("citations")).sort((a, b) => a.created_at.localeCompare(b.created_at));
on("GET", "/citations", async ({ query }) => ofDoc(await citations(), query.get("document_id")).map(citeOut));
on("POST", "/citations", ({ body }) => newCitation(cleanCsl(body.csl), body.document_id ?? null));
on("POST", "/citations/doi", async ({ body }) => newCitation(cleanCsl(await cite.fetchDoi(body.doi))));
on("POST", "/citations/from-document", async ({ body }) => {
  const d = await doc(body.document_id);
  const old = (await citations()).find((c) => c.document_id === d.id);
  const created = (d.meta.pdf_metadata as { creationDate?: string } | undefined)?.creationDate;
  return old ? citeOut(old) : newCitation(cite.fromDocument(d.title, d.author, created), d.id);
});
on("POST", "/citations/bibliography", async ({ body }) => {
  const items = (await citations()).filter((c) => !body.ids?.length || body.ids.includes(c.id));
  return { style: body.style, text: cite.bibliography(items, body.style) };
});
on("PATCH", "/citations/{}", async ({ id, body }) => {
  const c = await find<CitationRow>("citations", id);
  const csl = body.csl ? cleanCsl(body.csl) : c.csl;
  const bibtex_key = body.bibtex_key || (body.csl || body.bibtex_key === "" ? cite.bibtexKey(csl) : c.bibtex_key);
  return citeOut(await save("citations", { ...c, csl, bibtex_key }));
});
on("DELETE", "/citations/{}", removeFrom("citations"));

// ------------------------------------------------------------------- sketches

function cleanScene(scene: Sketch["scene"] = {}): Sketch["scene"] {
  return {
    elements: (scene.elements ?? []).filter((e) => !(e as { isDeleted?: boolean }).isDeleted),
    appState: only(scene.appState ?? {}, "viewBackgroundColor", "gridSize", "theme", "currentItemFontFamily"),
    files: scene.files ?? {},
  };
}
on("GET", "/sketches", async () => (await db.all<Sketch>("sketches")).sort(newest).map(({ scene: _, ...s }) => s));
on("POST", "/sketches", ({ body }) => save("sketches", { ...stamps(), title: body.title, document_id: body.document_id ?? null, scene: cleanScene(body.scene) }));
on("GET", "/sketches/{}", ({ id }) => find("sketches", id));
on("PATCH", "/sketches/{}", async ({ id, body }) =>
  save("sketches", { ...(await find<Sketch>("sketches", id)), ...only(body, "title"), ...(body.scene ? { scene: cleanScene(body.scene) } : {}) }),
);
on("DELETE", "/sketches/{}", removeFrom("sketches"));

// ------------------------------------------------------------------- profiles

on("GET", "/profiles", profiles.listProfiles);
on("GET", "/profiles/active", profiles.activeProfile);
on("POST", "/profiles", ({ body }) => profiles.createProfile(body));
on("POST", "/profiles/deactivate", ({ body }) => profiles.deactivate(body.password ?? ""));
on("POST", "/profiles/{}/activate", ({ id }) => profiles.activate(id));
on("DELETE", "/profiles/{}", ({ id }) => profiles.deleteProfile(id));

// ------------------------------------------------------------------- read aloud

on("GET", "/tts/voices", () => speech.voicesResponse());
on(
  "POST",
  "/tts/synthesize",
  async ({ body }) => {
    const p = await zones.loadPage(body.zone_id);
    const zone = p.zones.find((z) => z.id === body.zone_id);
    if (!zone) throw new ApiProblem(404, "Zone not found");
    return { zone_id: zone.id, ...(await speech.prepare(zone.words, (await doc(p.document_id)).language, body.voice)) };
  },
  "tts",
);
on(
  "POST",
  "/tts/speak",
  ({ body }) => {
    const words = (String(body.text).match(/\S+/g) ?? []).map((text) => ({ id: null, text }));
    return speech.prepare(words, body.language ?? "en", body.voice);
  },
  "tts",
);
on("GET", "/settings/tts", () => ({ voice: null, gemini_model: null, gemini_style: null }));
on("GET", "/settings/keys", () => []);

// ------------------------------------------------------------------- dispatch

const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

export async function handle(path: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(path, "http://app");
  const method = (init.method ?? "GET").toUpperCase();
  const route = url.pathname.replace(/^\/api/, "");
  try {
    for (const { method: m, re, handler, feature } of routes) {
      const match = m === method && re.exec(route);
      if (!match) continue;
      if (feature) await profiles.guard(feature);
      const out = await handler({
        id: decodeURIComponent(match[1] ?? ""),
        sub: decodeURIComponent(match[2] ?? ""),
        query: url.searchParams,
        body: typeof init.body === "string" ? JSON.parse(init.body) : {},
        form: init.body instanceof FormData ? init.body : new FormData(),
      });
      if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (out instanceof Response) return out;
      return out === undefined ? new Response(null, { status: 204 }) : json(200, out);
    }
    return json(404, { detail: "This needs the LuminaRead version on your computer." });
  } catch (e) {
    if (e instanceof ApiProblem) return json(e.status, { detail: e.message });
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    console.error(`${method} ${route}`, e);
    return json(500, { detail: e instanceof Error ? e.message : String(e) });
  }
}

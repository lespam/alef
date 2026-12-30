/** Annotations, study outline and Cornell rows. Port of backend annotations.py and study.py. */

import type { Annotation, AnnotationType, BBox, CornellNote, CornellRow, HighlightColor, StudyOutline, VocabEntry } from "@/lib/api";

import { db } from "./db";
import { ApiProblem, now, uuid } from "./http";
import type { DocumentRow } from "./ingest";
import type { PageRow } from "./layout";

const PALETTE: [string, string, string, "highlight" | "circle"][] = [
  ["main_claim", "Main Claim", "#FDE047", "highlight"],
  ["evidence", "Evidence", "#86EFAC", "highlight"],
  ["vocabulary", "Vocabulary", "#93C5FD", "highlight"],
  ["question", "Question", "#F9A8D4", "highlight"],
  ["definition", "Definition", "#C4B5FD", "highlight"],
  ["example", "Example", "#FDBA74", "highlight"],
  ["circle_primary", "Circle: Key Term", "#2563EB", "circle"],
  ["circle_secondary", "Circle: Revisit", "#D97706", "circle"],
];

export async function palette(): Promise<HighlightColor[]> {
  const saved = new Map((await db.all<HighlightColor & { id: string }>("colors")).map((c) => [c.key, c]));
  return PALETTE.map(([key, label, color, tool], i) => ({
    key,
    label: saved.get(key)?.label ?? label,
    color: saved.get(key)?.color ?? color,
    tool,
    order_index: i,
  }));
}

export async function updateColor(key: string, patch: { label?: string; color?: string }): Promise<HighlightColor> {
  const c = (await palette()).find((x) => x.key === key);
  if (!c) throw new ApiProblem(404, "Color not found");
  const out = { ...c, label: patch.label ?? c.label, color: (patch.color ?? c.color).toUpperCase() };
  await db.put("colors", { ...out, id: key, updated_at: now() });
  return out;
}

const TEXT_ANCHORED: AnnotationType[] = ["highlight", "circle", "strike", "bubble_note", "footnote"];
const DEFAULT_BODY: Record<AnnotationType, Record<string, unknown>> = {
  highlight: { note: "" },
  circle: { note: "" },
  strike: { note: "" },
  sticky_note: { text: "", color: "yellow", collapsed: false },
  text_box: { text: "", font_size: 14 },
  bubble_note: { choices: [], answer: null, pairs: [], explanation: "" },
  footnote: { text: "", citation_id: null },
  voice_note: { duration_s: 0, transcript: "" },
};

function checkBody(type: AnnotationType, body: Record<string, unknown>) {
  if (type !== "bubble_note") return;
  const { question_type: q, answer, choices, prompt } = body;
  if (!String(prompt ?? "").trim()) throw new ApiProblem(422, "The question needs text");
  if (answer === null || answer === undefined) return;
  const ok =
    q === "multiple_choice"
      ? Number.isInteger(answer) && (answer as number) >= 0 && (answer as number) < (choices as string[]).length
      : q === "true_false"
        ? typeof answer === "boolean"
        : q === "short_answer"
          ? Array.isArray(answer)
          : true;
  if (!ok) throw new ApiProblem(422, "The answer does not fit this type of question");
}

/** Word id → its place in the document, from the pages the ids belong to. */
async function locate(documentId: string) {
  const pages = await db.ofDocument<PageRow>("pages", documentId);
  return new Map(pages.flatMap((p) => p.zones.flatMap((zone) => zone.words.map((word) => [word.id, { zone, word }] as const))));
}

async function resolveAnchor(documentId: string, type: AnnotationType, anchor: Partial<Annotation["anchor"]>) {
  const out: Annotation["anchor"] = { rects: anchor.rects ?? [], word_ids: [...new Set(anchor.word_ids ?? [])] };
  if (anchor.point) out.point = anchor.point;
  if (TEXT_ANCHORED.includes(type)) {
    const at = await locate(documentId);
    const refs = out.word_ids.map((id) => at.get(id));
    if (!refs.length) throw new ApiProblem(422, "Select some words first");
    if (refs.some((r) => !r)) throw new ApiProblem(422, "Some selected words do not belong to this document");
    const sorted = refs
      .map((r) => r!)
      .sort((a, b) => a.zone.order_index - b.zone.order_index || a.word.order_index - b.word.order_index);
    const lines = new Map<string, BBox>();
    for (const { zone, word: w } of sorted) {
      if (w.x0 === null) continue;
      const key = `${zone.id}:${w.line_index}`;
      const l = lines.get(key) ?? [Infinity, Infinity, -Infinity, -Infinity];
      lines.set(key, [Math.min(l[0], w.x0), Math.min(l[1], w.y0!), Math.max(l[2], w.x1!), Math.max(l[3], w.y1!)]);
    }
    return {
      anchor: { ...out, word_ids: sorted.map((r) => r.word.id), rects: [...lines.values()] },
      quoted: sorted.map((r) => r.word.text).join(" "),
    };
  }
  if (type === "text_box") {
    const [r] = out.rects;
    if (r?.length !== 4) throw new ApiProblem(422, "A text box needs a box on the page");
    out.rects = [[Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])]];
  } else if (out.point?.length !== 2) throw new ApiProblem(422, "This note needs a position on the page");
  return { anchor: out, quoted: null };
}

async function checkColor(type: AnnotationType, key: string | null | undefined) {
  if (!key) {
    if (type === "highlight" || type === "circle") throw new ApiProblem(422, "Choose a color");
  } else if (!(await palette()).some((c) => c.key === key)) throw new ApiProblem(422, `Unknown color '${key}'`);
}

export async function getAnnotation(id: string): Promise<Annotation> {
  const a = await db.get<Annotation>("annotations", id);
  if (!a) throw new ApiProblem(404, "Annotation not found");
  return a;
}

export async function createAnnotation(body: Partial<Annotation> & { document_id: string; type: AnnotationType; page_index: number }) {
  if (!(await db.get("documents", body.document_id))) throw new ApiProblem(404, "Document not found");
  await checkColor(body.type, body.color_key);
  const { anchor, quoted } = await resolveAnchor(body.document_id, body.type, body.anchor ?? {});
  const payload = { ...DEFAULT_BODY[body.type], ...body.body };
  checkBody(body.type, payload);
  const a: Annotation = {
    id: uuid(),
    document_id: body.document_id,
    page_index: body.page_index,
    type: body.type,
    color_key: body.color_key ?? null,
    quoted_text: quoted,
    anchor,
    body: payload,
    tags: body.tags ?? [],
    has_audio: false,
    created_at: now(),
    updated_at: now(),
  };
  await db.put("annotations", a);
  return a;
}

export async function updateAnnotation(id: string, patch: Partial<Annotation>) {
  const a = await getAnnotation(id);
  if ("color_key" in patch) {
    await checkColor(a.type, patch.color_key);
    a.color_key = patch.color_key ?? null;
  }
  if (patch.anchor) {
    const r = await resolveAnchor(a.document_id, a.type, patch.anchor);
    a.anchor = r.anchor;
    a.quoted_text = r.quoted ?? a.quoted_text;
  }
  if (patch.body) {
    a.body = { ...a.body, ...patch.body };
    checkBody(a.type, a.body);
  }
  if (patch.tags) a.tags = patch.tags;
  a.updated_at = now();
  await db.put("annotations", a);
  return a;
}

const norm = (s: string) => s.toLowerCase().trim().replace(/[.!?]+$/, "").split(/\s+/).join(" ");

export function checkAnswer(body: Record<string, unknown>, response: unknown) {
  const { question_type: q, answer } = body;
  const explanation = (body.explanation as string) || null;
  if (q === "essay" || (answer == null && q !== "matching")) return { graded: false, correct: null, explanation };
  let correct = false;
  if (q === "multiple_choice" || q === "true_false") correct = response === answer;
  else if (q === "short_answer") correct = typeof response === "string" && (answer as string[]).some((a) => norm(a) === norm(response));
  else if (q === "matching") {
    const pairs = body.pairs as [string, string][];
    const given = (response ?? {}) as Record<string, string>;
    correct = pairs.length > 0 && pairs.every(([k, v]) => given[k] === v);
  }
  return { graded: true, correct, explanation };
}

/** The document's annotations in reading order. */
async function inReadingOrder(documentId: string): Promise<Annotation[]> {
  const items = await db.ofDocument<Annotation>("annotations", documentId);
  const at = await locate(documentId);
  const key = (a: Annotation) => {
    const r = at.get(a.anchor.word_ids[0]);
    if (r) return [a.page_index, r.zone.order_index, r.word.order_index];
    return [a.page_index, Infinity, a.anchor.point?.[1] ?? a.anchor.rects[0]?.[1] ?? 0];
  };
  return items
    .map((a) => ({ a, k: key(a) }))
    .sort((x, y) => x.k[0] - y.k[0] || (x.k[1] === y.k[1] ? 0 : x.k[1] - y.k[1]) || x.k[2] - y.k[2])
    .map((x) => x.a);
}

export async function studyOutline(doc: DocumentRow, colors: string[]): Promise<StudyOutline> {
  const items = (await inReadingOrder(doc.id)).filter(
    (a) => (a.type === "highlight" || a.type === "circle") && (!colors.length || colors.includes(a.color_key ?? "")),
  );
  const groups = (await palette())
    .map((c) => ({
      color_key: c.key,
      label: c.label,
      color: c.color,
      items: items
        .filter((a) => a.color_key === c.key)
        .map((a) => ({ annotation_id: a.id, page_index: a.page_index, text: a.quoted_text ?? "", note: String(a.body.note ?? ""), type: a.type })),
    }))
    .filter((g) => g.items.length);
  const md = [`# Study outline: ${doc.title}`, ""];
  for (const g of groups) {
    md.push(`## ${g.label}`, "");
    for (const it of g.items) md.push(`- “${it.text}” (p. ${it.page_index + 1})${it.note ? ` — ${it.note}` : ""}`);
    md.push("");
  }
  if (!groups.length) md.push("_No highlights match these filters yet._");
  return { document_id: doc.id, title: doc.title, groups, markdown: `${md.join("\n").trim()}\n` };
}

export const newRow = (cue = "", note = "", source: CornellRow["source"] = null): CornellRow => ({ id: uuid(), cue, note, source });

export async function cornellRows(documentId: string, colors?: string[]): Promise<CornellRow[]> {
  const labels = new Map((await palette()).map((c) => [c.key, c.label]));
  const rows: CornellRow[] = [];
  for (const a of await inReadingOrder(documentId)) {
    if (colors?.length && !colors.includes(a.color_key ?? "")) continue;
    const source = { annotation_id: a.id, page_index: a.page_index };
    const quoted = a.quoted_text ?? "";
    const b = a.body as Record<string, string>;
    if (a.type === "highlight" || a.type === "circle") rows.push(newRow(b.note || labels.get(a.color_key ?? "") || "", quoted, source));
    else if (a.type === "footnote") rows.push(newRow(quoted, b.text ?? "", source));
    else if (a.type === "bubble_note") rows.push(newRow(b.prompt ?? "", quoted, source));
    else if (a.type === "sticky_note" && b.text) rows.push(newRow("Note", b.text, source));
  }
  return rows;
}

export async function vocabularyTerms(documentId: string, colorKey: string): Promise<Annotation[]> {
  return (await inReadingOrder(documentId)).filter(
    (a) => a.color_key === colorKey && (a.type === "highlight" || a.type === "circle") && a.quoted_text,
  );
}

export function cornellMarkdown(note: CornellNote, docTitle: string | null): string {
  const cell = (s: string) => (s || "").replaceAll("|", "\\|").replaceAll("\n", "<br>");
  const md = [`# ${note.title}`, ""];
  if (docTitle) md.push(`Source: ${docTitle}`, "");
  md.push("| Cues | Notes |", "|---|---|");
  for (const r of note.rows) {
    const page = r.source?.page_index;
    md.push(`| ${cell(r.cue)} | ${cell(r.note)}${typeof page === "number" ? ` (p. ${page + 1})` : ""} |`);
  }
  md.push("", "## Summary", "", note.summary || "_Write a summary in your own words._", "");
  return md.join("\n");
}

export function vocabularyExport(entries: VocabEntry[], format: string, title: string): string {
  if (format === "csv") {
    const q = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
    const rows = entries.map((e) => [
      e.term, e.definition ?? "", e.syllables.join("-"), e.phonetic ?? "", e.synonyms.join(", "),
      e.translation ?? "", e.icon ?? "", e.page_index === null ? "" : String(e.page_index + 1),
    ]); // prettier-ignore
    const head = ["term", "definition", "syllables", "phonetic", "synonyms", "translation", "icon", "page"];
    return [head, ...rows].map((r) => `${r.map(q).join(",")}\r\n`).join("");
  }
  const md = [`# Vocabulary: ${title}`, ""];
  for (const e of entries) {
    md.push(`## ${e.icon ? `${e.icon} ` : ""}${e.term}`);
    const meta = [e.syllables.join("·"), e.phonetic && `/${e.phonetic}/`, e.page_index !== null && `p. ${e.page_index + 1}`].filter(Boolean);
    if (meta.length) md.push(meta.join(" | "));
    md.push("");
    if (e.definition) md.push(e.definition, "");
    if (e.translation) md.push(`**Translation (${e.translation_language ?? ""}):** ${e.translation}`, "");
    if (e.synonyms.length) md.push(`**Synonyms:** ${e.synonyms.join(", ")}`, "");
  }
  return `${md.join("\n").trim()}\n`;
}

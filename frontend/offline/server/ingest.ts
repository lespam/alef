/** Import pipeline: store the file, then read its layout in the background. */

import type { DocumentStatus } from "@/lib/api";

import { pdfjs, pdfOptions } from "../pdf";
import { db, type Row } from "./db";
import { ApiProblem, now } from "./http";
import { buildPage, markRunningHeads, pageFromFragments, type Fragment, type PageRow, type RawPage } from "./layout";
import { docx, epub, guessLanguage, html, markdownBlocks, paginate, plainBlocks, type Extracted } from "./text";

export interface DocumentRow extends Row {
  title: string;
  author: string | null;
  language: string;
  source_type: string;
  source_uri: string | null;
  page_count: number;
  status: DocumentStatus;
  error: string | null;
  meta: Record<string, unknown>;
  sha256: string;
  created_at: string;
  updated_at: string;
}

const TYPES: Record<string, string> = {
  pdf: "pdf", epub: "epub", docx: "docx", md: "markdown", markdown: "markdown", txt: "txt", text: "txt", html: "html", htm: "html",
}; // prettier-ignore
const IMAGES = /^(png|jpe?g|tiff?|bmp|gif|webp|heic)$/;

async function sha256(data: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function importFile(file: File): Promise<DocumentRow> {
  const ext = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? "";
  if (IMAGES.test(ext)) throw new ApiProblem(415, "This version can't read text in pictures. The version on your computer can.");
  const type = TYPES[ext];
  if (!type) throw new ApiProblem(415, `Unsupported file type ".${ext}". Use PDF, EPUB, Word, Markdown, text or HTML.`);
  if (!file.size) throw new ApiProblem(400, "The file is empty.");
  const data = await file.arrayBuffer();
  const hash = await sha256(data);
  const same = (await db.all<DocumentRow>("documents")).find((d) => d.sha256 === hash);
  if (same && same.status !== "failed") return same;
  if (same) await removeDocument(same.id);
  const doc: DocumentRow = {
    // From the content: the same file imported on two devices is one document after a sync.
    id: hash.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-"),
    title: file.name.replace(/\.[^.]+$/, "").replaceAll("_", " ").trim() || "Untitled",
    author: null,
    language: "en",
    source_type: type,
    source_uri: null,
    page_count: 0,
    status: "pending",
    error: null,
    meta: { original_filename: file.name },
    sha256: hash,
    created_at: now(),
    updated_at: now(),
  };
  await db.put("files", { id: doc.id, blob: new Blob([data], { type: file.type }) });
  await db.put("documents", doc);
  void ingest(doc.id);
  return doc;
}

/** Imports that a closed tab interrupted start again when the app opens. */
export async function resumeIngestion() {
  for (const d of await db.all<DocumentRow>("documents")) {
    if (d.status === "pending" || d.status === "processing") await ingest(d.id);
  }
}

const running = new Set<string>();

export async function ingest(id: string): Promise<void> {
  const doc = await db.get<DocumentRow>("documents", id);
  const file = await db.get<{ id: string; blob: Blob }>("files", id);
  if (!doc || !file || running.has(id)) return;
  running.add(id);
  try {
    await db.put("documents", { ...doc, status: "processing", error: null });
    const bytes = new Uint8Array(await file.blob.arrayBuffer());
    const { pages, ...info } = doc.source_type === "pdf" ? await readPdf(bytes) : readText(doc.source_type, bytes);
    const rows = pages.map((p, i) => buildPage(id, i, p));
    const text = rows.slice(0, 40).flatMap((r) => r.zones.map((z) => z.text)).join(" ");
    const declared = info.language?.slice(0, 2).toLowerCase();
    if (!(await db.get("documents", id))) return; // deleted meanwhile
    const stale = (await db.ofDocument<PageRow>("pages", id)).map((p) => p.id);
    await db.remove("pages", ...stale);
    for (let i = 0; i < rows.length; i += 50) await db.put("pages", ...rows.slice(i, i + 50));
    const needsOcr = rows.filter((r) => !r.zones.some((z) => z.words.length)).map((r) => r.page.page_index);
    await db.put<DocumentRow>("documents", {
      ...doc,
      title: info.title?.slice(0, 512) || doc.title,
      author: info.author?.slice(0, 512) || null,
      language: guessLanguage(text, declared && /^[a-z]{2}$/.test(declared) ? declared : "en"),
      page_count: rows.length,
      status: "ready",
      error: null,
      meta: { ...doc.meta, layout_engine: doc.source_type === "pdf" ? "pdfjs" : "reflow", needs_ocr: needsOcr, pdf_metadata: info.metadata ?? {} },
      updated_at: now(),
    });
  } catch (e) {
    console.error("Import failed", e);
    const locked = e instanceof Error && e.name === "PasswordException";
    const error = locked ? "This PDF needs a password." : e instanceof Error ? e.message : String(e);
    if (await db.get("documents", id)) await db.put("documents", { ...doc, status: "failed", error, updated_at: now() });
  } finally {
    running.delete(id);
  }
}

type Reading = { pages: RawPage[]; title?: string; author?: string; language?: string; metadata?: Record<string, unknown> };

function readText(type: string, bytes: Uint8Array): Reading {
  const decode = () => {
    const start = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
    try {
      return new TextDecoder(start, { fatal: true }).decode(bytes);
    } catch {
      return new TextDecoder("windows-1252").decode(bytes); // older Windows text files
    }
  };
  let out: Extracted;
  if (type === "docx") out = docx(bytes);
  else if (type === "epub") out = epub(bytes);
  else if (type === "html") out = html(decode());
  else out = { chapters: [type === "markdown" ? markdownBlocks(decode()) : plainBlocks(decode())] };
  const { chapters, ...info } = out;
  return { pages: paginate(chapters), ...info };
}

async function readPdf(data: Uint8Array): Promise<Reading> {
  const lib = await pdfjs();
  const pdf = await lib.getDocument({ data, ...pdfOptions }).promise;
  try {
    const pages: RawPage[] = [];
    const measure = document.createElement("canvas").getContext("2d")!;
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const fragments: Fragment[] = [];
      let glued = false;
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const style = content.styles[item.fontName];
        const m = lib.Util.transform(view.transform, item.transform) as number[];
        const size = Math.hypot(m[2], m[3]);
        if (!size || !item.str) {
          if (item.hasEOL) glued = false;
          continue;
        }
        // Unit vectors along the text and up from its baseline (handles rotated text).
        const len = Math.hypot(m[0], m[1]) || 1;
        const along = [m[0] / len, m[1] / len];
        const up = [m[2] / size, m[3] / size];
        const ascent = (style?.ascent || 0.8) * size;
        const descent = (style?.descent || -0.2) * size;
        measure.font = `100px ${style?.fontFamily || "sans-serif"}`;
        const total = measure.measureText(item.str).width || 1;
        const at = (chars: number) => (measure.measureText(item.str.slice(0, chars)).width / total) * item.width;
        if (/^\s/.test(item.str)) glued = false;
        for (const w of item.str.matchAll(/\S+/g)) {
          const [from, to] = [at(w.index), at(w.index + w[0].length)];
          const corners = [from, to].flatMap((d) =>
            [ascent, descent].map((h) => [m[4] + along[0] * d + up[0] * h, m[5] + along[1] * d + up[1] * h]),
          );
          const xs = corners.map((c) => c[0]);
          const ys = corners.map((c) => c[1]);
          fragments.push({
            text: w[0].normalize("NFC"),
            bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
            size,
            glued,
          });
          glued = false;
        }
        glued = !item.hasEOL && !/\s$/.test(item.str);
      }
      pages.push(pageFromFragments(fragments, view.width, view.height, view.rotation));
      page.cleanup();
    }
    markRunningHeads(pages);
    const { info } = await pdf.getMetadata().catch(() => ({ info: {} }));
    const meta = info as Record<string, unknown>;
    const str = (k: string) => (typeof meta[k] === "string" && (meta[k] as string).trim()) || undefined;
    return { pages, title: str("Title"), author: str("Author"), language: str("Language"), metadata: { creationDate: str("CreationDate") } };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export async function removeDocument(id: string) {
  const [pages, annotations, bookmarks] = await Promise.all([
    db.ofDocument("pages", id),
    db.ofDocument("annotations", id),
    db.ofDocument("bookmarks", id),
  ]);
  await db.remove("documents", id);
  await db.remove("files", id);
  await db.remove("pages", ...pages.map((r) => r.id));
  await db.remove("audio", ...annotations.map((r) => r.id));
  await db.remove("annotations", ...annotations.map((r) => r.id));
  await db.remove("bookmarks", ...bookmarks.map((r) => r.id));
  // Study material outlives its document, as in the backend.
  for (const t of ["cornell", "vocabulary", "citations", "sketches"] as const) {
    const rows = (await db.all<Row & { document_id: string | null }>(t)).filter((r) => r.document_id === id);
    await db.put(t, ...rows.map((r) => ({ ...r, document_id: null })));
  }
}

/** Reflowable formats → blocks → virtual pages. Port of backend services/text_extract.py. */

import { strFromU8, unzipSync } from "fflate";

import type { ZoneKind } from "@/lib/api";

import type { RawPage, RawZone } from "./layout";

export type Block = { kind: ZoneKind; text: string; level?: number };
const ZONES_PER_PAGE = 40;

/** `chapters`: each one starts on a new virtual page, like every top-level heading. */
export function paginate(chapters: Block[][]): RawPage[] {
  const pages: RawPage[] = [];
  let zones: RawZone[] = [];
  const flush = () => {
    if (zones.length) pages.push({ width: 0, height: 0, rotation: 0, zones });
    zones = [];
  };
  for (const blocks of chapters) {
    for (const { kind, text, level } of blocks) {
      const words = text.split(/\r?\n/).flatMap((l, line) => (l.match(/\S+/g) ?? []).map((t) => ({ text: t, bbox: null, line })));
      if (!words.length) continue;
      if (kind === "heading" && (level ?? 1) <= 1) flush();
      zones.push({ kind, bbox: null, words, level });
      if (zones.length >= ZONES_PER_PAGE) flush();
    }
    flush();
  }
  return pages.length ? pages : [{ width: 0, height: 0, rotation: 0, zones: [] }];
}

export const plainBlocks = (text: string): Block[] =>
  text
    .split(/\r?\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => ({ kind: "paragraph", text: p.trim().split(/\s+/).join(" ") }));

const inline = (s: string) =>
  s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1");

export function markdownBlocks(text: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  let code: string[] | null = null;
  const flush = () => {
    if (para.length) out.push({ kind: "paragraph", text: inline(para.join(" ")) });
    para = [];
  };
  let lines = text.split(/\r?\n/);
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) lines = lines.slice(end + 1);
  }
  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (code) out.push({ kind: "code", text: code.join("\n") });
      else flush();
      code = code ? null : [];
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    const li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (!line.trim()) flush();
    else if (h) {
      flush();
      out.push({ kind: "heading", text: inline(h[2]), level: h[1].length });
    } else if (li) {
      flush();
      out.push({ kind: "list_item", text: inline(li[1]) });
    } else para.push(line.trim().replace(/^>+/, "").trim());
  }
  flush();
  return out;
}

const BLOCK = new Set("p li pre blockquote figcaption td th dd dt div section article main br tr".split(" "));
const SKIP = new Set("script style noscript nav footer header aside form svg title head".split(" "));

export function domBlocks(root: Element): Block[] {
  const out: Block[] = [];
  let buf = "";
  let kind: ZoneKind = "paragraph";
  let level: number | undefined;
  const flush = () => {
    const text = kind === "code" ? buf.replace(/^\n+|\s+$/g, "") : buf.trim().split(/\s+/).join(" ");
    if (text.trim()) out.push({ kind, text, level });
    buf = "";
    kind = "paragraph";
    level = undefined;
  };
  const walk = (node: Node) => {
    if (node.nodeType === 3 || node.nodeType === 4) {
      buf += node.nodeValue ?? "";
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node as Element).localName.toLowerCase();
    if (SKIP.has(tag)) return;
    const h = /^h([1-6])$/.exec(tag);
    const block = !!h || BLOCK.has(tag);
    if (block) flush();
    if (h) {
      kind = "heading";
      level = Number(h[1]);
    } else if (tag === "li") kind = "list_item";
    else if (tag === "pre") kind = "code";
    node.childNodes.forEach(walk);
    if (block) flush();
  };
  walk(root);
  flush();
  return out;
}

export interface Extracted {
  chapters: Block[][];
  title?: string;
  author?: string;
  language?: string;
}

export function html(text: string): Extracted {
  const doc = new DOMParser().parseFromString(text, "text/html");
  return { chapters: [domBlocks(doc.body)], title: doc.title.trim() || undefined, language: doc.documentElement.lang };
}

const xml = (bytes: Uint8Array | undefined) => {
  if (!bytes) throw new Error("The file is damaged or is not the format its name says.");
  return new DOMParser().parseFromString(strFromU8(bytes), "application/xml");
};
const tags = (el: Document | Element, name: string) => [...el.getElementsByTagNameNS("*", name)];
const first = (el: Document | Element, name: string) => tags(el, name)[0]?.textContent?.trim() || undefined;

export function docx(data: Uint8Array): Extracted {
  const zip = unzipSync(data, { filter: (f) => ["word/document.xml", "docProps/core.xml"].includes(f.name) });
  const blocks: Block[] = [];
  for (const p of tags(xml(zip["word/document.xml"]), "p")) {
    const text = tags(p, "t").map((t) => t.textContent ?? "").join("").trim();
    if (!text) continue;
    const props = [...p.children].find((c) => c.localName === "pPr");
    const styleEl = props && tags(props, "pStyle")[0];
    const style = styleEl?.getAttribute("w:val") ?? "";
    const h = /^heading\s?(\d)/i.exec(style) ?? /^t[ií]tulo\s?(\d)/i.exec(style);
    if (h) blocks.push({ kind: "heading", text, level: Number(h[1]) });
    else if (/^(title|ttulo|título)$/i.test(style)) blocks.push({ kind: "heading", text, level: 1 });
    else if ((props && tags(props, "numPr").length) || /list/i.test(style)) blocks.push({ kind: "list_item", text });
    else blocks.push({ kind: "paragraph", text });
  }
  const core = zip["docProps/core.xml"] && xml(zip["docProps/core.xml"]);
  return { chapters: [blocks], title: core ? first(core, "title") : undefined, author: core ? first(core, "creator") : undefined };
}

export function epub(data: Uint8Array): Extracted {
  const zip = unzipSync(data, { filter: (f) => /\.(xml|opf|x?html?)$/i.test(f.name) });
  const rootfile = tags(xml(zip["META-INF/container.xml"]), "rootfile")[0]?.getAttribute("full-path") ?? "";
  const opf = xml(zip[rootfile]);
  const base = new URL(rootfile, "epub://book/");
  const items = new Map(tags(opf, "item").map((i) => [i.getAttribute("id"), i]));
  const chapters: Block[][] = [];
  for (const ref of tags(opf, "itemref")) {
    const item = items.get(ref.getAttribute("idref"));
    if (!item || item.getAttribute("properties")?.split(" ").includes("nav")) continue;
    const path = decodeURIComponent(new URL(item.getAttribute("href") ?? "", base).pathname.replace(/^\/+(book\/)?/, ""));
    const file = zip[path];
    if (!file) continue;
    // HTML parsing accepts the many EPUBs whose XHTML isn't well formed; it only needs
    // self-closed tags opened up ("<title/>" would swallow the page).
    const source = strFromU8(file).replace(/<(title|script|a|p|div|span)\b([^>]*)\/>/gi, "<$1$2></$1>");
    chapters.push(domBlocks(new DOMParser().parseFromString(source, "text/html").body));
  }
  if (!chapters.some((c) => c.length)) throw new Error("This book has no readable text. It may be copy-protected.");
  return { chapters, title: first(opf, "title"), author: first(opf, "creator"), language: first(opf, "language") };
}

// ---------------------------------------------------------------- language guess

const COMMON: Record<string, string> = {
  es: "de la que el en y los se del las un por con una su para es al lo como más pero sus",
  en: "the of and to in is that it was for on are as with his they at be this from have or",
  fr: "de la le et les des en un du une que est pour qui dans par plus pas au sur ne se ce",
  pt: "de a o que e do da em um para com não uma os no se na por mais as dos como mas ao",
  de: "der die und in den von zu das mit sich des auf für ist im dem nicht ein eine als auch",
  it: "di che è la il un a per in una non sono mi si ma ho lo ha le con ti se da come ci",
};

/** Language by how many of its most common words appear; `fallback` for very short texts. */
export function guessLanguage(text: string, fallback = "en"): string {
  const words = text.toLowerCase().slice(0, 60_000).match(/\p{L}+/gu) ?? [];
  if (words.length < 8) return fallback;
  let best = fallback;
  let top = 0;
  for (const [lang, list] of Object.entries(COMMON)) {
    const set = new Set(list.split(" "));
    const score = words.filter((w) => set.has(w)).length / words.length;
    if (score > top) [best, top] = [lang, score];
  }
  return top > 0.08 ? best : fallback;
}

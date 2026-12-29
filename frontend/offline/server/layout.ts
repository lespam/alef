/**
 * Page layout: words → lines → blocks → zones. Port of backend services/layout.py and
 * pdf_extract.py, starting from PDF.js text runs instead of PyMuPDF blocks.
 * Boxes are [x0, y0, x1, y1] in PDF points, origin top-left.
 */

import type { BBox, PageInfo, Word, Zone, ZoneBehavior, ZoneKind } from "@/lib/api";

export interface RawWord {
  text: string;
  bbox: BBox | null;
  line: number;
}
export interface RawZone {
  kind: ZoneKind;
  behavior?: ZoneBehavior;
  bbox: BBox | null;
  words: RawWord[];
  level?: number | null;
  /** Font size, used for headings. */
  size?: number;
}
export interface RawPage {
  width: number;
  height: number;
  rotation: number;
  zones: RawZone[];
}
/** One page as stored. Zone and word ids start with "<document>.<page>.". */
export interface PageRow {
  id: string;
  document_id: string;
  page: PageInfo;
  zones: Zone[];
}

const SENTENCE_END = /[.!?…।॥]["'”’)\]]*$/;
const BAND = 0.08;

/** order_index leaves room per page, so editing one page never renumbers the others. */
export const orderIndex = (pageIndex: number, i: number) => pageIndex * 100_000 + i;

export function union(boxes: (BBox | null)[]): BBox | null {
  const real = boxes.filter((b): b is BBox => !!b);
  if (!real.length) return null;
  return [
    Math.min(...real.map((b) => b[0])),
    Math.min(...real.map((b) => b[1])),
    Math.max(...real.map((b) => b[2])),
    Math.max(...real.map((b) => b[3])),
  ];
}

export const boxFields = (b: BBox | null) => ({
  x0: b?.[0] ?? null,
  y0: b?.[1] ?? null,
  x1: b?.[2] ?? null,
  y1: b?.[3] ?? null,
});

/** Recompute order, offsets, line and sentence numbers of `words`; returns the zone text. */
export function numberWords(words: Word[]): string {
  let pos = 0;
  let line = -1;
  let last: number | null = null;
  let sentence = 0;
  words.forEach((w, i) => {
    if (w.line_index !== last) {
      line++;
      last = w.line_index;
    }
    if (i) pos++;
    w.order_index = i;
    w.line_index = line;
    w.sentence_index = sentence;
    w.char_start = pos;
    pos += w.text.length;
    w.char_end = pos;
    if (SENTENCE_END.test(w.text)) sentence++;
  });
  return words.map((w) => w.text).join(" ");
}

export function buildPage(documentId: string, index: number, raw: RawPage): PageRow {
  const id = `${documentId}.${index}`;
  let n = 0;
  const zones = raw.zones.map((z, i): Zone => {
    const words = z.words.map(
      (w): Word => ({
        id: `${id}.w${n++}`,
        order_index: 0,
        line_index: w.line,
        sentence_index: 0,
        char_start: 0,
        char_end: 0,
        text: w.text,
        ...boxFields(w.bbox),
      }),
    );
    return {
      id: `${id}.z${i}`,
      page_id: id,
      order_index: orderIndex(index, i),
      kind: z.kind,
      behavior: z.behavior ?? "READ_ALOUD",
      heading_level: z.level ?? null,
      text: numberWords(words),
      user_edited: false,
      words,
      ...boxFields(z.bbox),
    };
  });
  return {
    id,
    document_id: documentId,
    page: { id, page_index: index, width: raw.width, height: raw.height, rotation: raw.rotation, ocr_applied: false },
    zones,
  };
}

// ------------------------------------------------------------------ PDF text runs

/** A piece of text without spaces, as placed on the page (already in view coordinates). */
export interface Fragment {
  text: string;
  bbox: BBox;
  size: number;
  /** No space between this fragment and the one before it. */
  glued: boolean;
}

interface Line {
  words: { text: string; bbox: BBox }[];
  bbox: BBox;
  size: number;
}

const midY = (b: BBox) => (b[1] + b[3]) / 2;

function toLines(fragments: Fragment[]): Line[] {
  const lines: Line[] = [];
  for (const f of fragments) {
    const line = lines.at(-1);
    const last = line?.words.at(-1);
    const sameRow = !!line && Math.abs(midY(f.bbox) - midY(line.bbox)) < 0.5 * Math.max(f.size, line.size);
    const gap = last ? f.bbox[0] - last.bbox[2] : 0;
    // A wide gap is another column or table cell; going back left is a new line.
    if (line && last && sameRow && gap > -0.5 * f.size && gap < 2.5 * f.size) {
      if (f.glued && Math.abs(gap) < 0.18 * f.size) {
        last.text += f.text;
        last.bbox = union([last.bbox, f.bbox])!;
      } else line.words.push({ text: f.text, bbox: f.bbox });
      line.bbox = union([line.bbox, f.bbox])!;
      line.size = Math.max(line.size, f.size);
    } else lines.push({ words: [{ text: f.text, bbox: f.bbox }], bbox: f.bbox, size: f.size });
  }
  return lines;
}

/** Group consecutive lines that sit close below each other and share size and column. */
function toBlocks(lines: Line[]): RawZone[] {
  const blocks: { lines: Line[]; bbox: BBox; size: number }[] = [];
  for (const line of lines) {
    const b = blocks.at(-1);
    const prev = b?.lines.at(-1);
    const joins =
      b &&
      prev &&
      line.bbox[1] >= prev.bbox[1] - 1 &&
      line.bbox[1] - prev.bbox[3] < 0.75 * line.size &&
      Math.abs(line.size - prev.size) <= 0.15 * Math.max(line.size, prev.size) &&
      line.bbox[0] < b.bbox[2] &&
      line.bbox[2] > b.bbox[0];
    if (joins) {
      b.lines.push(line);
      b.bbox = union([b.bbox, line.bbox])!;
      b.size = Math.max(b.size, line.size);
    } else blocks.push({ lines: [line], bbox: line.bbox, size: line.size });
  }
  return blocks.map((b) => ({
    kind: "paragraph",
    bbox: b.bbox,
    size: b.size,
    words: b.lines.flatMap((l, i) => l.words.map((w) => ({ ...w, line: i }))),
  }));
}

/** Full-width blocks split the page into bands; inside a band, the left column comes first. */
function orderBlocks(blocks: RawZone[], width: number, height: number): RawZone[] {
  const box = (z: RawZone) => z.bbox!;
  const byPos = (a: RawZone, b: RawZone) => box(a)[1] - box(b)[1] || box(a)[0] - box(b)[0];
  const head = blocks.filter((b) => box(b)[3] <= height * BAND);
  const foot = blocks.filter((b) => box(b)[1] >= height * (1 - BAND));
  const body = blocks.filter((b) => !head.includes(b) && !foot.includes(b)).sort(byPos);
  const out: RawZone[] = [];
  let band: RawZone[] = [];
  const flush = () => {
    const isLeft = (b: RawZone) => (box(b)[0] + box(b)[2]) / 2 < width / 2;
    out.push(...band.filter(isLeft), ...band.filter((b) => !isLeft(b)));
    band = [];
  };
  for (const b of body) {
    if (box(b)[2] - box(b)[0] >= width * 0.6) {
      flush();
      out.push(b);
    } else band.push(b);
  }
  flush();
  return [...head.sort(byPos), ...out, ...foot.sort(byPos)];
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0;
}

export function pageFromFragments(fragments: Fragment[], width: number, height: number, rotation = 0): RawPage {
  const zones = orderBlocks(toBlocks(toLines(fragments)), width, height);
  // Body size = the size most words use, so a page with many short titles isn't misjudged.
  const body = median(zones.flatMap((z) => z.words.map(() => z.size!)));
  const isHeading = (z: RawZone) => z.size! >= body * 1.18 && z.words.length <= 24;
  const sizes = [...new Set(zones.filter(isHeading).map((z) => Math.round(z.size!)))].sort((a, b) => b - a);
  for (const z of zones) {
    if (!isHeading(z)) continue;
    z.kind = "heading";
    z.level = Math.min(sizes.indexOf(Math.round(z.size!)) + 1, 6);
  }
  return { width, height, rotation, zones };
}

/** Text repeated in the top/bottom band of ≥ 2 pages, or a bare page number → IGNORE. */
export function markRunningHeads(pages: RawPage[]): void {
  const seen = new Map<string, number>();
  const found: { z: RawZone; key: string; kind: ZoneKind }[] = [];
  for (const p of pages) {
    for (const z of p.zones) {
      if (!z.bbox || z.kind !== "paragraph" || !p.height) continue;
      const kind = z.bbox[3] <= p.height * BAND ? "page_header" : z.bbox[1] >= p.height * (1 - BAND) ? "page_footer" : null;
      if (!kind) continue;
      const key = z.words.map((w) => w.text).join(" ").trim().toLowerCase().replace(/\d+/g, "#");
      seen.set(key, (seen.get(key) ?? 0) + 1);
      found.push({ z, key, kind });
    }
  }
  for (const { z, key, kind } of found) {
    if (seen.get(key)! < 2 && !/^[#\s\-–—|.]*(page|p\.|página|pág\.)?[#\s\-–—|.]*$/.test(key)) continue;
    z.kind = kind;
    z.behavior = "IGNORE";
  }
}

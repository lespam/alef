/** Zone Editor operations on one page. Port of backend services/zones.py. */

import type { BBox, Word, Zone, ZoneBehavior, ZoneKind } from "@/lib/api";

import { db } from "./db";
import { ApiProblem, now, uuid } from "./http";
import { boxFields, numberWords, orderIndex, union, type PageRow } from "./layout";

const box = (r: { x0: number | null; y0: number | null; x1: number | null; y1: number | null }): BBox | null =>
  r.x0 === null || r.y0 === null || r.x1 === null || r.y1 === null ? null : [r.x0, r.y0, r.x1, r.y1];

function inside(words: Word[], b: BBox) {
  return words.filter((w) => {
    const wb = box(w);
    if (!wb) return false;
    const [x, y] = [(wb[0] + wb[2]) / 2, (wb[1] + wb[3]) / 2];
    return b[0] <= x && x <= b[2] && b[1] <= y && y <= b[3];
  });
}

/** Ids start with "<document>.<page>." */
export const pageIdOf = (id: string) => id.split(".").slice(0, 2).join(".");

export async function loadPage(id: string): Promise<PageRow> {
  const p = await db.get<PageRow>("pages", pageIdOf(id));
  if (!p) throw new ApiProblem(404, "Page not found");
  return p;
}

async function pageWithZone(id: string): Promise<[PageRow, Zone]> {
  const p = await loadPage(id);
  const z = p.zones.find((x) => x.id === id);
  if (!z) throw new ApiProblem(404, "Zone not found");
  return [p, z];
}

function rebuild(z: Zone, keepBox = false) {
  // Words from several zones may share a line number; numberWords only looks at changes.
  z.text = numberWords(z.words);
  const b = keepBox ? null : union(z.words.map(box));
  if (b) Object.assign(z, boxFields(b));
}

async function save(p: PageRow, touched: Zone[] = []) {
  p.zones = p.zones.filter((z) => z.words.length || !touched.includes(z) || z.kind === "figure" || z.kind === "table");
  p.zones.forEach((z, i) => (z.order_index = orderIndex(p.page.page_index, i)));
  await db.put("pages", { ...p, updated_at: now() });
}

const blank = (p: PageRow, from: Partial<Zone>): Zone => ({
  id: `${p.id}.z${uuid()}`,
  page_id: p.id,
  order_index: 0,
  kind: "paragraph",
  behavior: "READ_ALOUD",
  heading_level: null,
  text: "",
  user_edited: true,
  words: [],
  ...boxFields(null),
  ...from,
});

export async function createZone(body: { page_id: string; bbox: BBox; behavior?: ZoneBehavior; kind?: ZoneKind }): Promise<Zone> {
  const p = await loadPage(body.page_id);
  const sources = p.zones.filter((z) => inside(z.words, body.bbox).length);
  const words = sources.flatMap((z) => inside(z.words, body.bbox));
  const only = sources.length === 1 ? sources[0] : null;
  const zone = blank(p, {
    behavior: body.behavior ?? "READ_ALOUD",
    kind: body.kind ?? only?.kind ?? "paragraph",
    heading_level: body.kind ? null : (only?.heading_level ?? null),
    words,
    ...boxFields(body.bbox),
  });
  const above = p.zones.filter((z) => z.y0 !== null && z.y0 <= body.bbox[1]).at(-1);
  const at = sources.length ? p.zones.indexOf(sources[0]) : above ? p.zones.indexOf(above) + 1 : 0;
  for (const s of sources) {
    s.words = s.words.filter((w) => !words.includes(w));
    rebuild(s, s.user_edited);
  }
  rebuild(zone, true);
  p.zones.splice(at, 0, zone);
  await save(p, sources);
  return zone;
}

export async function updateZone(
  id: string,
  patch: { behavior?: ZoneBehavior; kind?: ZoneKind; heading_level?: number; bbox?: BBox },
): Promise<Zone> {
  const [p, zone] = await pageWithZone(id);
  if (patch.behavior) zone.behavior = patch.behavior;
  if (patch.kind) zone.kind = patch.kind;
  if (patch.heading_level !== undefined) zone.heading_level = patch.heading_level;
  const touched: Zone[] = [];
  if (patch.bbox) {
    const b = patch.bbox;
    const incoming: Word[] = [];
    for (const z of p.zones) {
      const taken = z === zone ? [] : inside(z.words, b);
      if (!taken.length) continue;
      incoming.push(...taken);
      z.words = z.words.filter((w) => !taken.includes(w));
      rebuild(z, z.user_edited);
      touched.push(z);
    }
    const keep = inside(zone.words, b);
    const outgoing = zone.words.filter((w) => !keep.includes(w) && box(w));
    zone.words = incoming.length ? [...keep, ...incoming].sort((a, c) => a.y0! - c.y0! || a.x0! - c.x0!) : keep;
    if (outgoing.length) {
      const spill = blank(p, { kind: zone.kind, behavior: zone.behavior, words: outgoing });
      rebuild(spill);
      p.zones.splice(p.zones.indexOf(zone) + 1, 0, spill);
    }
    Object.assign(zone, boxFields(b));
    rebuild(zone, true);
  }
  zone.user_edited = true;
  await save(p, touched);
  return zone;
}

export async function deleteZone(id: string) {
  const [p, zone] = await pageWithZone(id);
  p.zones = p.zones.filter((z) => z !== zone);
  await save(p);
}

export async function mergeZones(ids: string[]): Promise<Zone> {
  if (new Set(ids).size < 2) throw new ApiProblem(422, "Select at least two zones to merge");
  if (new Set(ids.map(pageIdOf)).size !== 1) throw new ApiProblem(422, "Zones must be on the same page");
  const p = await loadPage(ids[0]);
  const zones = p.zones.filter((z) => ids.includes(z.id));
  if (zones.length < 2) throw new ApiProblem(404, "Zone not found");
  const [target, ...others] = zones;
  target.words = zones.flatMap((z) => z.words);
  Object.assign(target, boxFields(union(zones.map(box))));
  rebuild(target, true);
  target.user_edited = true;
  p.zones = p.zones.filter((z) => !others.includes(z));
  await save(p);
  return target;
}

export async function splitZone(id: string, wordId: string): Promise<Zone[]> {
  const [p, zone] = await pageWithZone(id);
  const i = zone.words.findIndex((w) => w.id === wordId);
  if (i < 0) throw new ApiProblem(422, "Word does not belong to this zone");
  if (!i) throw new ApiProblem(422, "Cannot split before the first word");
  const next = blank(p, { kind: zone.kind, behavior: zone.behavior, words: zone.words.slice(i) });
  zone.words = zone.words.slice(0, i);
  zone.user_edited = true;
  rebuild(zone);
  rebuild(next);
  p.zones.splice(p.zones.indexOf(zone) + 1, 0, next);
  await save(p);
  return [zone, next];
}

export async function reorderZones(pageId: string, ids: string[]): Promise<Zone[]> {
  const p = await loadPage(pageId);
  if ([...ids].sort().join() !== p.zones.map((z) => z.id).sort().join())
    throw new ApiProblem(422, "zone_ids must list every zone on the page exactly once");
  p.zones = ids.map((id) => p.zones.find((z) => z.id === id)!);
  await save(p);
  return p.zones;
}

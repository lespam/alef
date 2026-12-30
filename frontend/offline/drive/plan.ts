/** How two copies of the data become one. */

import { SAVED } from "../backup";
import type { Row, Table } from "../server/db";

/** Documents go last: once one is in the library, everything it needs is there. */
export const ROWS = [...SAVED.filter((t) => t !== "documents" && t !== "files" && t !== "audio"), "documents"] as const satisfies readonly Table[];
export const BY_DOCUMENT: Table[] = ["pages", "annotations", "bookmarks"];

export type AnyRow = Row & { document_id?: string | null; has_audio?: boolean };
export type Snapshot = { rows: Partial<Record<Table, AnyRow[]>>; deleted: Record<string, string> };

const time = (r?: Row) => r?.updated_at ?? "";

/** What this device has to change to include `theirs`. Pure, so it can be tested. */
export function plan(mine: Snapshot, theirs: Snapshot) {
  const deleted = { ...theirs.deleted };
  for (const [k, at] of Object.entries(mine.deleted)) if (at > (deleted[k] ?? "")) deleted[k] = at;
  const gone = (t: Table, r: Row) => (deleted[`${t}/${r.id}`] ?? "") >= (time(r) || "0");
  const put: Partial<Record<Table, AnyRow[]>> = {};
  const remove: Partial<Record<Table, string[]>> = {};
  const documents = new Set<string>();
  for (const s of [mine, theirs]) for (const d of s.rows.documents ?? []) if (!gone("documents", d)) documents.add(d.id);
  for (const t of ROWS) {
    const have = new Map((mine.rows[t] ?? []).map((r) => [r.id, r]));
    remove[t] = [...have.values()].filter((r) => gone(t, r)).map((r) => r.id);
    put[t] = (theirs.rows[t] ?? []).filter((r) => {
      if (gone(t, r) || (BY_DOCUMENT.includes(t) && !documents.has(r.document_id!))) return false;
      const old = have.get(r.id);
      return !old || time(r) > time(old);
    });
  }
  return { put, remove, deleted };
}

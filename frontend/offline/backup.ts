/** Backup file: a ZIP with one JSON file per table plus the documents and recordings. */

import { strFromU8, strToU8, unzipSync, zip, type Zippable } from "fflate";

import { db, DELETED, TABLES, type Row, type Table } from "./server/db";
import { guard } from "./server/profiles";

const FORMAT = "luminaread-backup";
const PREFS = "luminaread.preferences";
/** Exam profiles stay on the device: their passwords don't belong in a file. */
export const SAVED = TABLES.filter((t) => t !== "profiles" && t !== "settings");
const BLOBS: Table[] = ["files", "audio"];
type BlobRow = Row & { blob: Blob };

export async function makeBackup(): Promise<Blob> {
  const out: Zippable = {
    "backup.json": strToU8(JSON.stringify({ format: FORMAT, version: 1, created_at: new Date().toISOString(), preferences: localStorage.getItem(PREFS) })),
  };
  for (const t of SAVED) {
    if (BLOBS.includes(t)) {
      const types: Record<string, string> = {};
      for (const id of await db.keys(t)) {
        const row = await db.get<BlobRow>(t, id);
        if (!row) continue;
        types[id] = row.blob.type;
        out[`${t}/${id}`] = [new Uint8Array(await row.blob.arrayBuffer()), { level: 0 }]; // already compressed formats
      }
      out[`${t}.json`] = strToU8(JSON.stringify(types));
    } else out[`${t}.json`] = strToU8(JSON.stringify(await db.all(t)));
  }
  return new Promise((resolve, reject) =>
    zip(out, { level: 6 }, (err, data) => (err ? reject(err) : resolve(new Blob([data as Uint8Array<ArrayBuffer>], { type: "application/zip" })))),
  );
}

/** Adds everything from the file; items with the same id are replaced, others stay. */
export async function restoreBackup(file: Blob): Promise<number> {
  await guard();
  const bad = new Error("This is not a LuminaRead backup file.");
  let files: Record<string, Uint8Array>;
  let info: { format?: string; version?: number; preferences?: string | null };
  try {
    files = unzipSync(new Uint8Array(await file.arrayBuffer()));
    info = JSON.parse(strFromU8(files["backup.json"]));
  } catch {
    throw bad;
  }
  if (info.format !== FORMAT) throw bad;
  if (info.version !== 1) throw new Error("This backup comes from a newer version. Update the app first.");
  // Read everything before writing anything, so that a damaged file changes nothing.
  const tables = SAVED.map((t) => {
    const data = JSON.parse(files[`${t}.json`] ? strFromU8(files[`${t}.json`]) : "[]") as Row[] | Record<string, string>;
    if (Array.isArray(data)) return { t, rows: data };
    const rows = Object.entries(data).map(([id, type]) => ({ id, blob: new Blob([files[`${t}/${id}`] as Uint8Array<ArrayBuffer>], { type }) }));
    return { t, rows: rows as Row[] };
  });
  if (tables.some(({ rows }) => rows.some((r) => typeof r?.id !== "string"))) throw bad;
  // What was deleted here and comes back counts as new, or the next Drive sync would delete it again.
  const deleted = new Set((await db.keys("settings")).filter((k) => k.startsWith(DELETED)));
  const time = new Date().toISOString();
  for (const { t, rows } of tables) for (const r of rows) if (deleted.has(`${DELETED}${t}/${r.id}`)) r.updated_at = time;
  for (const { t, rows } of tables) for (let i = 0; i < rows.length; i += 50) await db.put(t, ...rows.slice(i, i + 50));
  if (info.preferences) localStorage.setItem(PREFS, info.preferences);
  return tables.find(({ t }) => t === "documents")!.rows.length;
}

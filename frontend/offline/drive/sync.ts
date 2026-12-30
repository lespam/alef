/**
 * Two-way sync with the person's Drive, folder "LuminaRead":
 *   LuminaRead data.zip   one JSON file per table, plus what was deleted and when
 *   Documents/, Recordings/   the imported files and voice notes, as normal files, sent once
 * Each row keeps its newest version; a deletion counts as a change. If another device saves in
 * the meantime, its changes are merged first, so nothing is overwritten unseen.
 */

import { strFromU8, strToU8, unzipSync, zip, type Zippable } from "fflate";

import { db, DELETED, type Deletion, type Row } from "../server/db";
import { removeDocument, type DocumentRow } from "../server/ingest";
import { guard } from "../server/profiles";
import * as drive from "./api";
import { BY_DOCUMENT, plan, ROWS, type AnyRow, type Snapshot } from "./plan";

const VERSION = 1;
const DATA = "data";
const BLOBS = ["files", "audio"] as const;
type BlobRow = Row & { blob: Blob };

async function snapshot(): Promise<Snapshot> {
  const rows: Snapshot["rows"] = {};
  for (const t of ROWS) rows[t] = await db.all<AnyRow>(t);
  // Unfinished or failed imports stay on this device.
  rows.documents = (rows.documents as DocumentRow[]).filter((d) => d.status === "ready");
  const ready = new Set(rows.documents.map((d) => d.id));
  for (const t of BY_DOCUMENT) rows[t] = rows[t]!.filter((r) => ready.has(r.document_id!));
  const deleted: Record<string, string> = {};
  for (const r of await db.all<Deletion>("settings")) if (r.id.startsWith(DELETED)) deleted[r.id.slice(DELETED.length)] = r.value;
  return { rows, deleted };
}

function pack(s: Snapshot): Promise<Blob> {
  const out: Zippable = { "info.json": strToU8(JSON.stringify({ format: "luminaread-drive", version: VERSION, deleted: s.deleted })) };
  for (const t of ROWS) out[`${t}.json`] = strToU8(JSON.stringify(s.rows[t]));
  return new Promise((resolve, reject) =>
    zip(out, { level: 6 }, (err, data) => (err ? reject(err) : resolve(new Blob([data as Uint8Array<ArrayBuffer>], { type: "application/zip" })))),
  );
}

async function unpack(blob: Blob): Promise<Snapshot> {
  let files: Record<string, Uint8Array>;
  let info: { format?: string; version?: number; deleted?: Record<string, string> };
  try {
    files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    info = JSON.parse(strFromU8(files["info.json"]));
  } catch {
    throw new Error("“LuminaRead data.zip” in your Google Drive is damaged. In Drive you can go back to an earlier version of it.");
  }
  if (info.version !== VERSION) throw new Error("Your Google Drive has data from a newer version. Update the app first.");
  const rows: Snapshot["rows"] = {};
  for (const t of ROWS) rows[t] = files[`${t}.json`] ? JSON.parse(strFromU8(files[`${t}.json`])) : [];
  return { rows, deleted: info.deleted ?? {} };
}

type Remote = Map<string, drive.RemoteFile>;

/** Downloads the files that `rows` need; false = the file isn't in Drive either. */
async function fetchBlob(t: (typeof BLOBS)[number], id: string, remote: Remote) {
  if (await db.get(t, id)) return true;
  const f = remote.get(`${t}/${id}`);
  if (!f) return false;
  const blob = await drive.download(f.id);
  await db.put<BlobRow>(t, { id, blob: blob.type === f.mimeType ? blob : new Blob([blob], { type: f.mimeType }) });
  return true;
}

async function merge(theirs: Snapshot, remote: Remote, say: (s: string) => void) {
  const { put, remove, deleted } = plan(await snapshot(), theirs);
  const missing = new Set<string>();
  const docs = put.documents as DocumentRow[];
  for (const [i, d] of docs.entries()) {
    say(`Getting document ${i + 1} of ${docs.length}…`);
    if (!(await fetchBlob("files", d.id, remote))) missing.add(d.id);
  }
  put.documents = docs.filter((d) => !missing.has(d.id));
  for (const t of BY_DOCUMENT) put[t] = put[t]!.filter((r) => !missing.has(r.document_id!));
  for (const a of put.annotations!) if (a.has_audio) await fetchBlob("audio", a.id, remote);

  for (const id of remove.documents ?? []) await removeDocument(id);
  await db.remove("audio", ...(remove.annotations ?? []));
  for (const t of ROWS) if (t !== "documents" && remove[t]?.length) await db.remove(t, ...remove[t]);
  for (const t of ROWS) for (let i = 0; i < put[t]!.length; i += 50) await db.put(t, ...put[t]!.slice(i, i + 50));
  // Keep the original times of the deletions, for the devices that haven't seen them yet.
  const alive = new Set(ROWS.flatMap((t) => put[t]!.map((r) => `${t}/${r.id}`)));
  const rows = Object.entries(deleted).filter(([k]) => !alive.has(k)).map(([k, value]) => ({ id: DELETED + k, value }));
  if (rows.length) await db.put<Deletion>("settings", ...rows);
}

async function sendBlobs(s: Snapshot, remote: Remote, root: string, say: (s: string) => void) {
  const names = new Map((s.rows.documents as DocumentRow[]).map((d) => [d.id, String(d.meta.original_filename ?? d.title)]));
  const wanted = [
    ...[...names].map(([id, name]) => ({ t: "files" as const, id, name, folder: "Documents" })),
    ...s.rows.annotations!.filter((a) => a.has_audio).map((a) => ({ t: "audio" as const, id: a.id, name: `Voice note ${a.id.slice(0, 8)}`, folder: "Recordings" })),
  ].filter((w) => !remote.has(`${w.t}/${w.id}`));
  for (const [i, w] of wanted.entries()) {
    const row = await db.get<BlobRow>(w.t, w.id);
    if (!row) continue;
    say(`Saving file ${i + 1} of ${wanted.length}…`);
    const what = `folder/${w.folder}`;
    if (!remote.has(what)) remote.set(what, await drive.createFolder(w.folder, what, root));
    remote.set(`${w.t}/${w.id}`, await drive.upload(row.blob, { name: w.name, what: `${w.t}/${w.id}`, parent: remote.get(what)!.id }));
  }
}

/** Copies of what the person deleted go to Drive's trash, where they can be recovered for 30 days. */
async function trashBlobs(s: Snapshot, remote: Remote) {
  const alive = new Set((["documents", "annotations"] as const).flatMap((t) => s.rows[t]!.map((r) => `${t}/${r.id}`)));
  for (const key of Object.keys(s.deleted)) {
    if (alive.has(key)) continue; // deleted once, then added again
    const f = remote.get(key.replace(/^documents\//, "files/").replace(/^annotations\//, "audio/"));
    if (f && /^(files|audio)\//.test(f.appProperties?.lumina ?? "")) await drive.trash(f.id);
  }
}

/** `seen`: checksum of the data file after this device's last sync. Returns the new one. */
export async function syncDrive(seen: string | undefined, say: (s: string) => void): Promise<string> {
  await guard();
  say("Looking in your Google Drive…");
  const remote = await drive.ownFiles();
  if (!remote.has("folder/root")) remote.set("folder/root", await drive.createFolder("LuminaRead", "folder/root"));
  const root = remote.get("folder/root")!.id;
  for (let attempt = 0; attempt < 4; attempt++) {
    const data = remote.get(DATA);
    if (data && data.md5Checksum !== seen) {
      await merge(await unpack(await drive.download(data.id)), remote, say);
      seen = data.md5Checksum;
    }
    const s = await snapshot();
    await sendBlobs(s, remote, root, say);
    say("Saving your notes…");
    const zipped = await pack(s);
    if (data) {
      const latest = await drive.fileInfo(data.id);
      if (latest.md5Checksum !== seen) {
        remote.set(DATA, latest); // another device saved just now: include its changes first
        for (const [k, f] of await drive.ownFiles()) if (k !== DATA) remote.set(k, f);
        continue;
      }
    }
    const saved = await drive.upload(zipped, data ? { id: data.id } : { name: "LuminaRead data.zip", what: DATA, parent: root });
    await trashBlobs(s, remote);
    return saved.md5Checksum!;
  }
  throw new Error("Another device is saving at the same time. Try again in a moment.");
}

/** Minimal IndexedDB wrapper: one object store per table, records keyed by `id`. */

export const TABLES = [
  "documents", // DocumentRow
  "files", // {id, blob}: the imported file, same id as its document
  "pages", // {id: "<doc>.<page>", document_id, page, zones}: one page with its zones and words
  "annotations",
  "audio", // {id, blob}: voice notes, same id as their annotation
  "bookmarks",
  "cornell",
  "vocabulary",
  "mindmaps",
  "citations",
  "sketches",
  "profiles",
  "colors", // {id: key, …}
  "settings", // {id, value}
] as const;
export type Table = (typeof TABLES)[number];
export interface Row {
  id: string;
  /** ISO time of the last change; Drive sync keeps the newest version of a row. */
  updated_at?: string;
}

/** Deletions in these tables are remembered in `settings`, so that sync doesn't bring the rows back. */
const REMEMBERED = new Set<Table>(["documents", "annotations", "bookmarks", "cornell", "vocabulary", "mindmaps", "citations", "sketches"]);
export const DELETED = "deleted:";
/** Settings row of a deletion: value = ISO time. */
export interface Deletion extends Row {
  value: string;
}
const deletionId = (t: Table, id: string) => `${DELETED}${t}/${id}`;
const withDeletions = (t: Table): Table[] => (REMEMBERED.has(t) ? [t, "settings"] : [t]);

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("luminaread", 1);
    req.onupgradeneeded = () => {
      for (const t of TABLES) {
        const store = req.result.createObjectStore(t, { keyPath: "id" });
        if (["pages", "annotations", "bookmarks"].includes(t)) store.createIndex("document_id", "document_id");
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another tab may upgrade the database later: let go of it instead of blocking.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

async function run<T>(tables: Table[], mode: IDBTransactionMode, body: (tx: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(tables, mode);
    const req = body(tx);
    tx.oncomplete = () => resolve(req ? req.result : (undefined as T));
    const fail = () => {
      const full = tx.error?.name === "QuotaExceededError";
      reject(full ? new Error("There is no space left for LuminaRead on this device.") : tx.error);
    };
    tx.onabort = fail;
    tx.onerror = fail;
  });
}

export const db = {
  get: <T extends Row>(t: Table, id: string) => run<T | undefined>([t], "readonly", (tx) => tx.objectStore(t).get(id)),
  all: <T extends Row>(t: Table) => run<T[]>([t], "readonly", (tx) => tx.objectStore(t).getAll()),
  keys: (t: Table) => run<string[]>([t], "readonly", (tx) => tx.objectStore(t).getAllKeys() as IDBRequest<string[]>),
  ofDocument: <T extends Row>(t: "pages" | "annotations" | "bookmarks", documentId: string) =>
    run<T[]>([t], "readonly", (tx) => tx.objectStore(t).index("document_id").getAll(documentId)),
  put: <T extends Row>(t: Table, ...rows: T[]) =>
    run<void>(withDeletions(t), "readwrite", (tx) => {
      for (const r of rows) {
        tx.objectStore(t).put(r);
        if (REMEMBERED.has(t)) tx.objectStore("settings").delete(deletionId(t, r.id));
      }
    }),
  remove: (t: Table, ...ids: string[]) =>
    run<void>(withDeletions(t), "readwrite", (tx) => {
      const value = new Date().toISOString();
      for (const id of ids) {
        tx.objectStore(t).delete(id);
        if (REMEMBERED.has(t)) tx.objectStore("settings").put({ id: deletionId(t, id), value } satisfies Deletion);
      }
    }),
};

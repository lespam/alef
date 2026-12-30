/** The few Google Drive REST calls the app needs. */

import { accessToken, forgetToken } from "./signin";

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
const GOOGLE_DOC = "application/vnd.google-apps.document";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** What the library can import, by Drive type. Google Docs arrive as Word files. */
export const OPENABLE: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/epub+zip": ".epub",
  [DOCX]: ".docx",
  [GOOGLE_DOC]: ".docx",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/html": ".html",
};

export class SignInNeeded extends Error {
  constructor() {
    super("Your Google sign-in ended. Please try again.");
  }
}

export interface RemoteFile {
  id: string;
  name: string;
  mimeType: string;
  md5Checksum?: string;
  /** Our own files carry `lumina`: what they are, such as "files/<document id>". */
  appProperties?: { lumina?: string };
}
const FIELDS = "id,name,mimeType,md5Checksum,appProperties";

async function call(url: string, init: RequestInit = {}): Promise<Response> {
  const token = accessToken();
  if (!token) throw new SignInNeeded();
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  } catch {
    throw new Error("Can't reach Google Drive. Check your internet connection.");
  }
  if (res.status === 401) {
    forgetToken();
    throw new SignInNeeded();
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null;
    if (body?.error?.errors?.some((e) => e.reason === "storageQuotaExceeded")) throw new Error("Your Google Drive is full.");
    throw new Error(`Google Drive: ${body?.error?.message ?? `error ${res.status}`}`);
  }
  return res;
}
const json = { "Content-Type": "application/json" };

export async function account(): Promise<string | undefined> {
  const { user } = await (await call(`${API}/about?fields=user(emailAddress)`)).json();
  return user?.emailAddress;
}

/** Our own files by what they are, wherever the person moved them. Files in the trash don't count. */
export async function ownFiles(): Promise<Map<string, RemoteFile>> {
  const found = new Map<string, RemoteFile>();
  let page = "";
  do {
    const q = new URLSearchParams({ q: "trashed = false", pageSize: "1000", orderBy: "createdTime", fields: `nextPageToken,files(${FIELDS})` });
    if (page) q.set("pageToken", page);
    const data = (await (await call(`${API}/files?${q}`)).json()) as { files: RemoteFile[]; nextPageToken?: string };
    for (const f of data.files) {
      const what = f.appProperties?.lumina;
      if (what && !found.has(what)) found.set(what, f); // two devices may have made one each: the oldest counts
    }
    page = data.nextPageToken ?? "";
  } while (page);
  return found;
}

export const fileInfo = async (id: string): Promise<RemoteFile> => (await call(`${API}/files/${id}?fields=${FIELDS}`)).json();
export const download = async (id: string) => (await call(`${API}/files/${id}?alt=media`)).blob();
export const trash = (id: string) => call(`${API}/files/${id}?fields=id`, { method: "PATCH", headers: json, body: '{"trashed":true}' });

export async function createFolder(name: string, what: string, parent?: string): Promise<RemoteFile> {
  const body = JSON.stringify({ name, mimeType: FOLDER, appProperties: { lumina: what }, ...(parent ? { parents: [parent] } : {}) });
  return (await call(`${API}/files?fields=${FIELDS}`, { method: "POST", headers: json, body })).json();
}

/** Creates a file, or replaces the content of `id`. Two steps, as Drive asks for files over 5 MB. */
export async function upload(blob: Blob, target: { id: string } | { name: string; what: string; parent: string }): Promise<RemoteFile> {
  const update = "id" in target;
  const start = await call(`${UPLOAD}${update ? `/${target.id}` : ""}?uploadType=resumable&fields=${FIELDS}`, {
    method: update ? "PATCH" : "POST",
    headers: { ...json, "X-Upload-Content-Type": blob.type || "application/octet-stream" },
    body: JSON.stringify(update ? {} : { name: target.name, parents: [target.parent], appProperties: { lumina: target.what } }),
  });
  const to = start.headers.get("location");
  if (!to) throw new Error("Google Drive didn't start the upload.");
  return (await call(to, { method: "PUT", body: blob })).json();
}

/** A file the person picked, ready for the library. */
export async function openable(id: string): Promise<File> {
  const f = await fileInfo(id);
  const ext = OPENABLE[f.mimeType];
  if (!ext) throw new Error(`“${f.name}”: LuminaRead can't open this kind of file.`);
  const isDoc = f.mimeType === GOOGLE_DOC;
  const blob = isDoc ? await (await call(`${API}/files/${id}/export?mimeType=${encodeURIComponent(DOCX)}`)).blob() : await download(id);
  const known = isDoc ? f.name.toLowerCase().endsWith(ext) : /\.(pdf|epub|docx|md|markdown|txt|text|html?)$/i.test(f.name);
  return new File([blob], known ? f.name : f.name + ext, { type: isDoc ? DOCX : f.mimeType });
}

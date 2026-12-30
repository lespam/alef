/** What the Drive buttons do, and what they show while working. */

import { create } from "zustand";

import { apiFetch } from "@/lib/platform";

import { db, type Row } from "../server/db";
import { guard } from "../server/profiles";
import * as drive from "./api";
import { accessToken, forgetToken, goToGoogle, returned, type DriveAction } from "./signin";
import { syncDrive } from "./sync";

interface DriveInfo {
  account?: string;
  seen?: string;
  /** ISO time of the last sync. */
  at?: string;
}
interface DriveState {
  busy: DriveAction | null;
  message: string | null;
  info: DriveInfo;
  /** Goes up when the library got new documents. */
  changes: number;
}
export const useDrive = create<DriveState>(() => ({ busy: null, message: null, info: {}, changes: 0 }));

type InfoRow = Row & { value: DriveInfo };
const load = async () => (await db.get<InfoRow>("settings", "gdrive"))?.value ?? {};
async function save(value: DriveInfo) {
  await db.put<InfoRow>("settings", { id: "gdrive", value });
  useDrive.setState({ info: value });
}
const say = (message: string) => useDrive.setState({ message });

async function run(action: DriveAction, work: () => Promise<string>) {
  if (useDrive.getState().busy) return;
  useDrive.setState({ busy: action, message: "Connecting…" });
  let message: string;
  try {
    message = await work();
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  useDrive.setState((s) => ({ busy: null, message, changes: s.changes + 1 }));
}

async function sync() {
  let info = await load();
  const account = await drive.account();
  // Another account has another copy of the data: compare from the start.
  if (account !== info.account) info = { account };
  const seen = await syncDrive(info.seen, say);
  await save({ account, seen, at: new Date().toISOString() });
  return "Done. This device and your Google Drive have the same documents and notes.";
}

async function importPicked(ids: string[]) {
  if (!ids.length) return "No file was chosen.";
  const problems: string[] = [];
  for (const [i, id] of ids.entries()) {
    say(`Opening ${i + 1} of ${ids.length}…`);
    try {
      const form = new FormData();
      const file = await drive.openable(id);
      form.append("file", file);
      const res = await apiFetch("/api/documents/import", { method: "POST", body: form });
      if (!res.ok) problems.push(`${file.name}: ${((await res.json()) as { detail: string }).detail}`);
    } catch (e) {
      problems.push(e instanceof Error ? e.message : String(e));
    }
  }
  const n = ids.length - problems.length;
  return [n ? `Added from Google Drive: ${n} ${n === 1 ? "document" : "documents"}.` : "", ...problems].filter(Boolean).join(" ");
}

async function leave(action: DriveAction) {
  try {
    await guard();
    if (!navigator.onLine) throw new Error("Google Drive needs an internet connection.");
    goToGoogle(action, (await load()).account, Object.keys(drive.OPENABLE));
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
  }
}

export const openFromDrive = () => leave("open");
export const syncNow = () => (accessToken() ? run("sync", sync) : leave("sync"));

export async function disconnect() {
  forgetToken();
  await save({});
  say("This device is disconnected. Your files in Google Drive are still there.");
}

/** After the app starts: finish what the person asked for before going to Google. */
export async function resumeDrive() {
  useDrive.setState({ info: await load() });
  if (!returned) return;
  const { action, error, picked } = returned;
  if (error) say(error);
  else await run(action, action === "sync" ? sync : () => importPicked(picked));
}

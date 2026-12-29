"use client";

import { useCallback, useEffect, useState } from "react";

import { connectorsApi, type DriveStatus, type ObsidianStatus } from "@/lib/api";

const PRIMARY = "rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-60";
const SECONDARY = "rounded-md border border-line px-3 py-1.5 text-sm hover:bg-panel disabled:opacity-60";

function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

function when(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function ResultList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-ink-muted">
        {title} ({items.length})
      </summary>
      <ul className="mt-1 max-h-40 list-disc overflow-auto pl-5 font-mono">
        {items.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </details>
  );
}

function ObsidianCard() {
  const [status, setStatus] = useState<ObsidianStatus | null>(null);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [result, setResult] = useState<{ written: string[]; conflicts: string[]; moved: string[] } | null>(null);

  const load = useCallback(() => {
    connectorsApi
      .obsidian()
      .then((s) => {
        setStatus(s);
        setPath((p) => p || s.vault_path || "");
      })
      .catch((e) => setMsg(errorText(e)));
  }, []);
  useEffect(load, [load]);

  const saveVault = async () => {
    setMsg(null);
    try {
      setStatus(await connectorsApi.setVault(path.trim()));
      setMsg("Vault folder saved.");
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  const run = async (overwrite = false) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await connectorsApi.exportObsidian({}, overwrite);
      setResult(r);
      const parts = [`${r.written.length} notes written`, `${r.unchanged} unchanged`];
      if (r.conflicts.length) parts.push(`${r.conflicts.length} skipped because you edited them in Obsidian`);
      setMsg(parts.join(", ") + ".");
      load();
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-line bg-elevated p-5" aria-labelledby="obsidian-h">
      <h3 id="obsidian-h" className="font-semibold">
        Obsidian
      </h3>
      <p className="text-sm text-ink-muted">
        Copies your highlights, notes, Cornell sheets, vocabulary and mind maps into your vault as Markdown, in a folder called
        LuminaRead. Mind maps also become Obsidian canvases. Write your own thoughts below the line at the end of a note: LuminaRead keeps
        them every time it updates the note.
      </p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (path.trim()) void saveVault();
        }}
      >
        <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm">
          <span className="font-medium">Vault folder on this computer</span>
          <input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="/Users/you/Documents/My Vault"
            className="rounded-md border border-line bg-canvas px-2 py-1.5 font-mono text-xs"
          />
        </label>
        <button type="submit" className={SECONDARY}>
          Save folder
        </button>
      </form>
      {status && !status.vault_ok && status.vault_path && <p className="text-sm text-annot-strike">{status.problem}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || !status?.vault_ok} onClick={() => void run()} className={PRIMARY}>
          {busy ? "Exporting…" : "Export to vault"}
        </button>
        <a href={connectorsApi.zipUrl} className={SECONDARY} download>
          Download as .zip
        </a>
        {status?.last_export && <span className="text-xs text-ink-muted">Last export: {when(status.last_export.at)}</span>}
      </div>
      {status?.vault_ok && (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span>Export automatically</span>
          <select
            value={status.auto_minutes}
            onChange={(e) =>
              connectorsApi.setObsidianAuto(Number(e.target.value)).then(setStatus, (err) => setMsg(errorText(err)))
            }
            className="rounded-md border border-line bg-canvas px-2 py-1"
          >
            <option value={0}>Off</option>
            <option value={15}>Every 15 minutes</option>
            <option value={60}>Every hour</option>
            <option value={1440}>Once a day</option>
          </select>
          <span className="text-xs text-ink-muted">While LuminaRead is running. Notes you edited in Obsidian are never overwritten.</span>
        </label>
      )}
      {status?.auto_error && (
        <p role="alert" className="text-sm">
          The last automatic export didn’t work: {status.auto_error}
        </p>
      )}
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
      {result && (
        <div className="space-y-1">
          <ResultList title="Written" items={result.written} />
          <ResultList title="Moved after a rename" items={result.moved} />
          <ResultList title="Edited in Obsidian (not changed)" items={result.conflicts} />
          {result.conflicts.length > 0 && (
            <button type="button" disabled={busy} onClick={() => void run(true)} className={SECONDARY}>
              Replace those notes (your notes below the line are kept)
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function DriveCard() {
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [clientJson, setClientJson] = useState("");
  const [allowImport, setAllowImport] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [result, setResult] = useState<{ uploaded: string[]; conflicts: string[] } | null>(null);

  const load = useCallback(() => {
    connectorsApi
      .drive()
      .then(setStatus)
      .catch((e) => setMsg(errorText(e)));
  }, []);
  useEffect(() => {
    load();
    const flag = new URLSearchParams(window.location.search).get("drive");
    if (flag === "connected") setMsg("Google Drive is connected.");
    else if (flag === "failed") setMsg("Google didn't finish the sign-in. Try again.");
    else if (flag === "cancelled") setMsg("Sign-in cancelled.");
  }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
      load();
    }
  };

  const readFile = async (file: File) => setClientJson(await file.text());

  return (
    <section className="space-y-3 rounded-xl border border-line bg-elevated p-5" aria-labelledby="drive-h">
      <h3 id="drive-h" className="font-semibold">
        Google Drive
      </h3>
      <p className="text-sm text-ink-muted">
        Backs up the same notes to a LuminaRead folder in your Drive, and lets you import your own PDFs, EPUBs and Google Docs. Your
        library stays on this computer; Drive gets a copy.
      </p>

      {status && !status.client_configured && (
        <div className="space-y-2 rounded-lg border border-line p-3 text-sm">
          <p className="font-medium">Step 1: add your Google sign-in file</p>
          <ol className="list-decimal space-y-1 pl-5 text-ink-muted">
            <li>In Google Cloud Console, turn on the Google Drive API.</li>
            <li>Create an OAuth client ID of type &quot;Desktop app&quot; and download its JSON file.</li>
            <li>Choose the file below, or paste its text.</li>
          </ol>
          <input
            type="file"
            accept="application/json,.json"
            aria-label="OAuth client JSON file"
            onChange={(e) => e.target.files?.[0] && void readFile(e.target.files[0])}
            className="text-sm"
          />
          <textarea
            aria-label="OAuth client JSON"
            value={clientJson}
            onChange={(e) => setClientJson(e.target.value)}
            rows={3}
            placeholder='{"installed": {"client_id": "…", "client_secret": "…"}}'
            className="w-full rounded-md border border-line bg-canvas px-2 py-1.5 font-mono text-xs"
          />
          <button
            type="button"
            disabled={busy || !clientJson.trim()}
            onClick={() =>
              void act(async () => {
                setStatus(await connectorsApi.setDriveClient(clientJson));
                setClientJson("");
              })
            }
            className={PRIMARY}
          >
            Save sign-in file
          </button>
        </div>
      )}

      {status?.client_configured && !status.connected && (
        <div className="space-y-2 text-sm">
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={allowImport} onChange={(e) => setAllowImport(e.target.checked)} />
            <span>
              Also let LuminaRead see my own files, so I can import them.
              <span className="block text-xs text-ink-muted">Without this, LuminaRead only sees the files it creates.</span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const { url } = await connectorsApi.authorizeDrive(window.location.origin, allowImport);
                  window.location.assign(url);
                })
              }
              className={PRIMARY}
            >
              Connect Google Drive
            </button>
            <button type="button" disabled={busy} onClick={() => void act(connectorsApi.forgetDriveClient)} className={SECONDARY}>
              Use a different sign-in file
            </button>
          </div>
        </div>
      )}

      {status?.connected && (
        <div className="space-y-2 text-sm">
          <p>
            Connected{status.account ? ` as ${status.account}` : ""}.
            {status.can_import ? " You can import your files from Find Books." : " Import of your own files is off."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const r = await connectorsApi.syncDrive();
                  setResult(r);
                  const parts = [`${r.uploaded.length} files uploaded`, `${r.unchanged} unchanged`];
                  if (r.conflicts.length) parts.push(`${r.conflicts.length} skipped because they were edited in Drive`);
                  setMsg(parts.join(", ") + ".");
                })
              }
              className={PRIMARY}
            >
              {busy ? "Syncing…" : "Back up to Drive now"}
            </button>
            <button type="button" disabled={busy} onClick={() => void act(connectorsApi.disconnectDrive)} className={SECONDARY}>
              Disconnect
            </button>
            {status.last_sync && <span className="text-xs text-ink-muted">Last backup: {when(status.last_sync.at)}</span>}
          </div>
        </div>
      )}
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
      {result && (
        <div className="space-y-1">
          <ResultList title="Uploaded" items={result.uploaded} />
          <ResultList title="Edited in Drive (not changed)" items={result.conflicts} />
        </div>
      )}
    </section>
  );
}

/** Settings → Connections: Obsidian vault export and Google Drive backup/import. */
export function ConnectorSettings() {
  return (
    <div id="connections" className="mx-auto flex max-w-3xl scroll-mt-4 flex-col gap-6 px-8 pb-12">
      <div>
        <h2 className="text-xl font-semibold">Connections</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Your library lives on this computer. These send copies of your notes to other apps; nothing is deleted there.
        </p>
      </div>
      <ObsidianCard />
      <DriveCard />
    </div>
  );
}

/** Google Drive in the library ("Open from Google Drive") and in Settings. */

import { useProfile } from "@/lib/stores/profile";

import { driveAvailable } from "./signin";
import { disconnect, openFromDrive, syncNow, useDrive } from "./store";

const SECONDARY = "min-h-11 rounded-lg border border-line px-4 py-2 text-sm font-medium hover:bg-panel disabled:opacity-60";

export function DriveOpen() {
  const { busy, message } = useDrive();
  const locked = useProfile((s) => !!s.state?.profile);
  if (!driveAvailable || locked) return null;
  return (
    <>
      <button type="button" disabled={!!busy} onClick={() => void openFromDrive()} className={SECONDARY}>
        Open from Google Drive
      </button>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </>
  );
}

export function DriveCard() {
  const { busy, message, info } = useDrive();
  const locked = useProfile((s) => !!s.state?.profile);
  if (!driveAvailable) return null;
  return (
    <section className="space-y-3 rounded-xl border border-line bg-elevated p-5 text-sm">
      <h2 className="text-base font-semibold">Google Drive</h2>
      <p className="text-ink-muted">
        Save your documents and notes in a “LuminaRead” folder in your Drive. Press the same button on your other devices to have everything there too.
      </p>
      <p className="text-ink-muted">
        LuminaRead can only see the files it saves and the ones you choose. If you delete a document here, its copy goes to the trash in Drive.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!!busy || locked}
          onClick={() => void syncNow()}
          className="min-h-11 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-60"
        >
          {busy === "sync" ? "Working…" : "Sync with Google Drive"}
        </button>
        {info.account && (
          <button type="button" disabled={!!busy || locked} onClick={() => void disconnect()} className={SECONDARY}>
            Disconnect
          </button>
        )}
      </div>
      {info.at && (
        <p className="text-ink-muted">
          {info.account}. Last sync: {new Date(info.at).toLocaleString()}.
        </p>
      )}
      {locked && <p>Google Drive is not available while an exam profile is active.</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

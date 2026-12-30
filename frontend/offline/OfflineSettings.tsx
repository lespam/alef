/** Settings of the offline app: voice, offline copy, backup, exam profiles, credits. */

import { useEffect, useRef, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { VoiceSelect } from "@/components/reader/VoiceSelect";
import { ProfileSettings } from "@/components/settings/ProfileSettings";
import { useVoices } from "@/lib/hooks/useVoices";
import { usePreferences } from "@/lib/stores/preferences";
import { useProfile } from "@/lib/stores/profile";
import { speak } from "@/lib/tts/speak";

import { makeBackup, restoreBackup } from "./backup";
import { DriveCard } from "./drive/DriveControls";
import { driveAvailable } from "./drive/signin";
import { installed, saveForOffline, usePwa } from "./pwa";

const PRIMARY = "rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-60";
const SECONDARY = "rounded-md border border-line px-3 py-1.5 text-sm hover:bg-panel disabled:opacity-60";
const SAMPLES: Record<string, string> = { es: "Hola. Así suena esta voz.", en: "Hello. This is how this voice sounds." };

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-xl border border-line bg-elevated p-5 text-sm">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function VoiceCard() {
  const { data } = useVoices();
  const voice = usePreferences((s) => s.ttsVoice);
  const set = usePreferences((s) => s.set);
  const [error, setError] = useState<string | null>(null);
  const lang = (data?.voices.find((v) => v.id === voice)?.language ?? navigator.language).slice(0, 2);
  const reason = data?.engines[0].reason;
  return (
    <Card title="Voice">
      <p className="text-ink-muted">LuminaRead reads with the voices of your device. You can add more voices in the settings of your phone or computer.</p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="voice" className="font-medium">
          Read aloud with
        </label>
        <VoiceSelect id="voice" value={voice} onChange={(v) => set("ttsVoice", v)} className="max-w-full" />
        <button
          type="button"
          className={SECONDARY}
          onClick={() => {
            setError(null);
            speak(SAMPLES[lang] ?? SAMPLES.en, SAMPLES[lang] ? lang : "en").catch((e) => setError(e instanceof Error ? e.message : String(e)));
          }}
        >
          Listen
        </button>
      </div>
      {(error || reason) && <p role="status">{error || reason}</p>}
    </Card>
  );
}

function OfflineCard() {
  const { saved, total, failed, install } = usePwa();
  const [space, setSpace] = useState<string | null>(null);
  const [safe, setSafe] = useState(true);
  useEffect(() => {
    void navigator.storage?.estimate?.().then((e) => setSpace(`${Math.round((e.usage ?? 0) / 1e6)} MB`));
    void navigator.storage?.persisted?.().then(setSafe);
  }, [saved]);
  const ready = total > 0 && saved === total;
  return (
    <Card title="Use without internet">
      <p role="status">
        {!("serviceWorker" in navigator)
          ? "This browser can't keep the app for use without internet."
          : ready
            ? "Ready. Everything, including the dictionaries, is on this device."
            : failed
              ? "Some files are not on this device yet."
              : total
                ? `Saving the app on this device: ${Math.floor((saved / total) * 100)}%`
                : "Saving the app on this device…"}
        {space && <span className="text-ink-muted"> Space used: {space}.</span>}
      </p>
      {failed && (
        <button type="button" className={SECONDARY} onClick={() => void saveForOffline()}>
          Try again
        </button>
      )}
      {installed() ? (
        <p className="text-ink-muted">The app is installed on this device.</p>
      ) : install ? (
        <button type="button" className={PRIMARY} onClick={() => void install.prompt()}>
          Install LuminaRead
        </button>
      ) : (
        <p className="text-ink-muted">
          To install it on an iPhone or iPad, open this page in Safari, press Share, then “Add to Home Screen”. In Chrome or Edge, use the menu, then “Install”.
        </p>
      )}
      {!safe && (
        <p className="text-ink-muted">
          Your browser may delete saved data when the device runs out of space. Installing the app lowers that risk. A backup is the safest.
        </p>
      )}
    </Card>
  );
}

function BackupCard() {
  const locked = useProfile((s) => !!s.state?.profile);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg(await fn());
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Backup">
      <p className="text-ink-muted">
        Your documents and notes exist only on this device. Save a backup file to protect them or to move them to another device.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || locked}
          className={PRIMARY}
          onClick={() =>
            void act(async () => {
              const url = URL.createObjectURL(await makeBackup());
              const a = document.createElement("a");
              a.href = url;
              a.download = `LuminaRead backup ${new Date().toLocaleDateString("sv")}.zip`;
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 60_000);
              return "Backup saved in your downloads.";
            })
          }
        >
          Save a backup
        </button>
        <button type="button" disabled={busy || locked} className={SECONDARY} onClick={() => input.current?.click()}>
          Restore a backup
        </button>
        <input
          ref={input}
          type="file"
          accept=".zip,application/zip"
          hidden
          aria-label="Backup file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void act(async () => {
              const n = await restoreBackup(file);
              await usePreferences.persist.rehydrate();
              return `Backup restored: ${n} ${n === 1 ? "document" : "documents"}. What you already had is still here.`;
            });
          }}
        />
      </div>
      {locked && <p>Backups are not available while an exam profile is active.</p>}
      {busy && <p role="status">Working…</p>}
      {msg && <p role="status">{msg}</p>}
    </Card>
  );
}

const link = "text-accent-text underline";

export function OfflineSettings() {
  return (
    <AppShell toolbar={<h1 className="px-2 text-sm font-medium">Settings</h1>}>
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-8 py-8">
        <OfflineCard />
        <DriveCard />
        <BackupCard />
        <VoiceCard />
      </div>
      <ProfileSettings />
      <div className="mx-auto max-w-3xl px-8 pb-12">
        <Card title="About this version">
          <p>
            Your documents, notes and recordings stay on this device. {driveAvailable ? "Nothing is uploaded unless you save to your own Google Drive." : "Nothing is uploaded."} Looking up a DOI and
            voices marked “needs internet” also use the internet.
          </p>
          <p className="text-ink-muted">
            Dictionaries: English from{" "}
            <a className={link} href="https://en-word.net/" target="_blank" rel="noreferrer">
              Open English WordNet
            </a>{" "}
            (CC BY 4.0). Spanish and translations from{" "}
            <a className={link} href="https://es.wiktionary.org/" target="_blank" rel="noreferrer">
              Wiktionary
            </a>{" "}
            through{" "}
            <a className={link} href="https://kaikki.org/" target="_blank" rel="noreferrer">
              kaikki.org
            </a>
            , shortened (
            <a className={link} href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer">
              CC BY-SA 4.0
            </a>
            ). English pronunciation from the CMU Pronouncing Dictionary. Word lists from{" "}
            <a className={link} href="https://github.com/rspeer/wordfreq" target="_blank" rel="noreferrer">
              wordfreq
            </a>{" "}
            (CC BY-SA 4.0) and pyspellchecker (MIT).
          </p>
        </Card>
      </div>
    </AppShell>
  );
}

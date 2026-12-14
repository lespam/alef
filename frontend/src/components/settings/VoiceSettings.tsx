"use client";

import { useEffect, useRef, useState } from "react";

import { VoiceSelect } from "@/components/reader/VoiceSelect";
import { settingsApi, ttsApi, type SecretStatus, type TTSPrefs } from "@/lib/api";
import { useVoices } from "@/lib/hooks/useVoices";
import { usePreferences } from "@/lib/stores/preferences";

const SOURCE_LABEL = { env: "environment variable", keyring: "system keychain", file: "local secrets file" };

function GeminiKeyCard({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState<SecretStatus | null>(null);
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const keys = await settingsApi.keys();
    setStatus(keys.find((k) => k.name === "gemini_api_key") ?? null);
  };
  useEffect(() => {
    void load().catch((e) => setMsg({ ok: false, text: String(e) }));
  }, []);

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await settingsApi.putKey("gemini_api_key", value.trim());
      setValue("");
      const test = await settingsApi.testKey("gemini_api_key");
      setMsg({ ok: test.ok, text: test.ok ? "Key saved and verified with Google." : test.message });
      await load();
      onChange();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    await settingsApi.deleteKey("gemini_api_key");
    setMsg({ ok: true, text: "Key removed." });
    await load();
    onChange();
    setBusy(false);
  };

  return (
    <section className="rounded-xl border border-line bg-elevated p-5" aria-labelledby="gemini-h">
      <h3 id="gemini-h" className="font-medium">
        Google Gemini API key
      </h3>
      <p className="mt-1 text-sm text-ink-muted">
        Unlocks 30 Gemini voices that speak 100+ languages. The same key will power image, chart and equation
        explanations in the AI copilot. Text you read with a Gemini voice is sent to Google.
      </p>
      <p className="mt-3 text-sm" role="status">
        {status?.configured ? (
          <>
            Saved ({status.hint}) in your {SOURCE_LABEL[status.source!]}.
          </>
        ) : (
          "No key saved yet."
        )}
      </p>
      {status?.read_only ? (
        <p className="mt-2 text-sm text-ink-muted">
          This key comes from the LUMINA_GEMINI_API_KEY environment variable. Change it there.
        </p>
      ) : (
        <form
          className="mt-3 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label htmlFor="gemini-key" className="sr-only">
            Gemini API key
          </label>
          <input
            id="gemini-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={status?.configured ? "Paste a new key to replace it" : "Paste your API key"}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="min-w-64 flex-1 rounded-md border border-line bg-canvas px-3 py-2 font-mono text-sm"
          />
          <button
            type="submit"
            disabled={busy || value.trim().length < 8}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-50"
          >
            {busy ? "Checking…" : "Save key"}
          </button>
          {status?.configured && (
            <button type="button" onClick={() => void remove()} disabled={busy} className="rounded-md border border-line px-4 py-2 text-sm">
              Remove
            </button>
          )}
        </form>
      )}
      {msg && (
        <p role={msg.ok ? "status" : "alert"} className={`mt-2 text-sm ${msg.ok ? "" : "font-medium"}`}>
          {msg.text}
        </p>
      )}
      <p className="mt-3 text-xs text-ink-muted">
        Get a key at aistudio.google.com → Get API key. It is stored only on this computer.
      </p>
    </section>
  );
}

export function VoiceSettings() {
  const { data, refresh } = useVoices();
  const p = usePreferences();
  const [prefs, setPrefs] = useState<TTSPrefs | null>(null);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    void settingsApi.tts().then(setPrefs).catch(() => undefined);
  }, []);

  const saveDefault = async (voice: string | null) => {
    p.set("ttsVoice", voice);
    setPrefs(await settingsApi.putTts({ voice: voice ?? "" }));
    void refresh();
  };

  const saveStyle = async (style: string) => {
    setPrefs(await settingsApi.putTts({ gemini_style: style }));
  };

  const preview = async () => {
    setTestMsg("Generating sample…");
    try {
      const s = await ttsApi.speak("Hello! This is how I sound when I read to you.", p.ttsVoice);
      audioRef.current?.pause();
      audioRef.current = new Audio(s.audio_url);
      audioRef.current.playbackRate = p.ttsRate;
      await audioRef.current.play();
      setTestMsg(`Playing ${s.voice}`);
    } catch (e) {
      setTestMsg(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-8 py-10">
      <div>
        <h2 className="text-xl font-semibold">Voices</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Kokoro runs on this computer and keeps your reading private. Gemini voices run in Google&apos;s cloud.
        </p>
      </div>

      <section aria-labelledby="engines-h">
        <h3 id="engines-h" className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
          Voice engines
        </h3>
        <ul className="grid gap-2 sm:grid-cols-2">
          {data?.engines.map((e) => (
            <li key={e.name} className="rounded-xl border border-line bg-elevated p-4">
              <p className="flex items-center gap-2 font-medium">
                <span className={`size-2.5 rounded-full ${e.available ? "bg-zone-read" : "bg-zone-ignore"}`} aria-hidden="true" />
                {e.label}
              </p>
              <p className="mt-1 text-sm text-ink-muted">{e.available ? "Ready" : e.reason}</p>
            </li>
          ))}
        </ul>
      </section>

      <GeminiKeyCard onChange={() => void refresh()} />

      <section className="rounded-xl border border-line bg-elevated p-5" aria-labelledby="default-h">
        <h3 id="default-h" className="font-medium">
          Reading voice
        </h3>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label htmlFor="default-voice" className="sr-only">
            Reading voice
          </label>
          <VoiceSelect id="default-voice" value={p.ttsVoice} onChange={(v) => void saveDefault(v)} className="min-w-72 flex-1" />
          <button type="button" onClick={() => void preview()} className="rounded-md border border-line px-3 py-1.5 text-sm hover:bg-panel">
            Play sample
          </button>
        </div>
        {testMsg && (
          <p className="mt-2 text-sm" role="status">
            {testMsg}
          </p>
        )}
        {prefs && (
          <div className="mt-4">
            <label htmlFor="gemini-style" className="text-sm font-medium">
              Gemini speaking style <span className="font-normal text-ink-muted">(optional)</span>
            </label>
            <input
              id="gemini-style"
              defaultValue={prefs.gemini_style ?? ""}
              placeholder="e.g. calm and clear, like a patient teacher"
              onBlur={(e) => void saveStyle(e.target.value)}
              className="mt-1 w-full rounded-md border border-line bg-canvas px-3 py-2 text-sm"
              maxLength={300}
            />
          </div>
        )}
      </section>
    </div>
  );
}

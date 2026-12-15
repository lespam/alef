"use client";

import { useCallback, useEffect, useState } from "react";

import { aiApi, settingsApi, type AIProviderName, type AIStatus, type SecretStatus } from "@/lib/api";

const PROVIDERS: { id: AIProviderName; label: string }[] = [
  { id: "ollama", label: "Ollama (on this computer)" },
  { id: "gemini", label: "Google Gemini (cloud)" },
  { id: "anthropic", label: "Anthropic Claude (cloud)" },
  { id: "openai", label: "OpenAI (cloud)" },
];

function KeyField({ name, label, status, onSaved }: { name: string; label: string; status?: SecretStatus; onSaved: () => void }) {
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const save = async () => {
    setMsg(null);
    try {
      await settingsApi.putKey(name, value.trim());
      setValue("");
      setMsg("Saved");
      onSaved();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="w-32 font-medium">{label}</span>
      {status?.configured ? (
        <span className="text-ink-muted">
          Set ({status.source}
          {status.hint ? `, ${status.hint}` : ""})
        </span>
      ) : (
        <span className="text-ink-muted">Not set</span>
      )}
      {!status?.read_only && (
        <form
          className="ml-auto flex gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) void save();
          }}
        >
          <input
            type="password"
            aria-label={`${label} API key`}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Paste key"
            autoComplete="off"
            className="w-48 rounded-md border border-line bg-canvas px-2 py-1"
          />
          <button type="submit" className="rounded-md border border-line px-2.5 py-1 hover:bg-panel">
            Save
          </button>
        </form>
      )}
      {msg && <span className="w-full text-xs text-ink-muted">{msg}</span>}
    </div>
  );
}

/** Settings → AI: keys, which model does each task, cloud fallback, search index. */
export function AISettings() {
  const [status, setStatus] = useState<AIStatus | null>(null);
  const [keys, setKeys] = useState<SecretStatus[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    aiApi.status().then(setStatus).catch((e) => setMsg(e instanceof Error ? e.message : String(e)));
    settingsApi.keys().then(setKeys).catch(() => undefined);
  }, []);
  useEffect(load, [load]);

  const setRoute = async (task: string, provider: AIProviderName, model: string) => {
    try {
      await aiApi.setRoute(task, provider, model);
      load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const index = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await aiApi.index();
      setMsg(`Search index ready: ${r.embedded} new passages embedded with ${r.provider} ${r.model}.`);
      load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!status) return <p className="mx-auto max-w-3xl px-8 text-sm text-ink-muted">{msg ?? "Loading AI settings…"}</p>;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-8 pb-12">
      <div>
        <h2 className="text-xl font-semibold">AI copilot</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Ollama keeps everything on this computer. Cloud providers are used only for the tasks you choose, or as a fallback when Ollama
          isn&apos;t running.
        </p>
      </div>

      <section className="space-y-3 rounded-xl border border-line bg-elevated p-5" aria-labelledby="prov-h">
        <h3 id="prov-h" className="font-semibold">
          Providers
        </h3>
        <ul className="space-y-1 text-sm">
          {PROVIDERS.map((p) => (
            <li key={p.id} className="flex items-center gap-2">
              <span aria-hidden="true" className={`size-2.5 rounded-full ${status.providers[p.id].available ? "bg-note-green ring-1 ring-ink/40" : "bg-line"}`} />
              <span className="flex-1">{p.label}</span>
              <span className="text-ink-muted">{status.providers[p.id].available ? "Ready" : status.providers[p.id].reason}</span>
            </li>
          ))}
        </ul>
        <div className="space-y-2 border-t border-line pt-3">
          <KeyField name="anthropic_api_key" label="Claude key" status={keys.find((k) => k.name === "anthropic_api_key")} onSaved={load} />
          <KeyField name="openai_api_key" label="OpenAI key" status={keys.find((k) => k.name === "openai_api_key")} onSaved={load} />
          <p className="text-xs text-ink-muted">The Gemini key is set in the Voices section above.</p>
        </div>
        <label className="flex items-start gap-2 border-t border-line pt-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={status.settings.cloud_fallback}
            onChange={(e) => void aiApi.setSettings({ cloud_fallback: e.target.checked }).then(load)}
          />
          <span>
            When Ollama isn&apos;t running, use a cloud provider that has a key.
            <span className="block text-xs text-ink-muted">Turn this off to keep every document on this computer.</span>
          </span>
        </label>
      </section>

      <section className="space-y-3 rounded-xl border border-line bg-elevated p-5" aria-labelledby="routes-h">
        <h3 id="routes-h" className="font-semibold">
          Which model does each task
        </h3>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-ink-muted">
            <tr>
              <th className="pb-1 font-medium">Task</th>
              <th className="pb-1 font-medium">Provider</th>
              <th className="pb-1 font-medium">Model</th>
            </tr>
          </thead>
          <tbody>
            {status.routes.map((r) => (
              <tr key={r.task} className="border-t border-line align-top">
                <td className="py-2 pr-2">
                  {r.label}
                  {r.effective?.note && <span className="block text-xs text-ink-muted">Now: {r.effective.provider} {r.effective.model}</span>}
                  {r.error && <span className="block text-xs text-annot-strike">{r.error}</span>}
                </td>
                <td className="py-2 pr-2">
                  <select
                    aria-label={`Provider for ${r.label}`}
                    value={r.provider}
                    onChange={(e) => {
                      const p = e.target.value as AIProviderName;
                      const table = r.task === "embeddings" ? status.defaults.embeddings : status.defaults.chat;
                      void setRoute(r.task, p, table[p] ?? r.model);
                    }}
                    className="rounded-md border border-line bg-canvas px-2 py-1"
                  >
                    {PROVIDERS.filter((p) => r.task !== "embeddings" || status.defaults.embeddings[p.id]).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-2">
                  <input
                    aria-label={`Model for ${r.label}`}
                    defaultValue={r.model}
                    key={`${r.provider}-${r.model}`}
                    onBlur={(e) => e.target.value.trim() && e.target.value !== r.model && void setRoute(r.task, r.provider, e.target.value.trim())}
                    className="w-full rounded-md border border-line bg-canvas px-2 py-1 font-mono text-xs"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="space-y-2 rounded-xl border border-line bg-elevated p-5" aria-labelledby="index-h">
        <h3 id="index-h" className="font-semibold">
          Search by meaning
        </h3>
        <p className="text-sm text-ink-muted">
          {status.index.embedded} of {status.index.zones} passages are indexed. Word search always works offline; meaning search also finds
          answers worded differently, even across languages.
        </p>
        <button type="button" disabled={busy} onClick={() => void index()} className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-60">
          {busy ? "Indexing…" : "Index my library"}
        </button>
      </section>
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";

import { profilesApi, type AccommodationProfile } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";
import { useProfile } from "@/lib/stores/profile";

const READER_KEYS = ["theme", "overlay", "font", "fontSizePx", "lineHeight", "trackingEm", "wordSpacingEm", "measureCh", "bionic", "ttsVoice", "ttsRate"] as const;
const PRIMARY = "rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-60";
const SECONDARY = "rounded-md border border-line px-3 py-1.5 text-sm hover:bg-panel disabled:opacity-60";

/** Settings → Exam profiles: create, start, delete. Leaving a profile is in the banner. */
export function ProfileSettings() {
  const state = useProfile((s) => s.state);
  const refresh = useProfile((s) => s.refresh);
  const [list, setList] = useState<AccommodationProfile[]>([]);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [locked, setLocked] = useState<string[]>(["ai_chat", "translation", "word_prediction"]);
  const [minutes, setMinutes] = useState("");
  const [keepPrefs, setKeepPrefs] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    profilesApi.list().then(setList).catch((e) => setMsg(String(e)));
    void refresh();
  }, [refresh]);
  useEffect(load, [load]);

  const features = state?.features ?? {};
  const active = state?.profile;
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setMsg(null);
    try {
      await fn();
      if (done) setMsg(done);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      load();
    }
  };

  return (
    <div id="profiles" className="mx-auto flex max-w-3xl scroll-mt-4 flex-col gap-6 px-8 pb-12">
      <div>
        <h2 className="text-xl font-semibold">Exam profiles</h2>
        <p className="mt-1 text-sm text-ink-muted">
          A profile locks chosen tools, can set a time limit and fixes the reading settings. Leaving it needs its password.
        </p>
      </div>
      {active && <p className="rounded-lg border border-line bg-panel p-3 text-sm">“{active.name}” is active. Profiles can&apos;t be changed until someone leaves it with the password.</p>}

      {list.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line bg-elevated">
          {list.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <span className="font-medium">{p.name}</span>
              <span className="flex-1 text-ink-muted">
                {p.locked_features.map((f) => features[f] ?? f).join(", ") || "No tools locked"}
                {p.time_limit_minutes ? ` · ${p.time_limit_minutes} min` : ""}
              </span>
              <button type="button" disabled={!!active} onClick={() => void act(() => profilesApi.activate(p.id))} className={PRIMARY}>
                Start
              </button>
              <button type="button" disabled={!!active} onClick={() => void act(() => profilesApi.remove(p.id))} className={SECONDARY} aria-label={`Delete ${p.name}`}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="space-y-3 rounded-xl border border-line bg-elevated p-5"
        aria-labelledby="new-profile-h"
        onSubmit={(e) => {
          e.preventDefault();
          const prefs = usePreferences.getState();
          void act(async () => {
            await profilesApi.create({
              name: name.trim(),
              password,
              locked_features: locked,
              time_limit_minutes: minutes ? Number(minutes) : null,
              reader_prefs: keepPrefs ? Object.fromEntries(READER_KEYS.map((k) => [k, prefs[k]])) : {},
            });
            setName("");
            setPassword("");
          }, "Profile created.");
        }}
      >
        <h3 id="new-profile-h" className="font-semibold">
          New profile
        </h3>
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-1 flex-col gap-1 text-sm">
            <span className="font-medium">Name</span>
            <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Science exam" className="rounded-md border border-line bg-canvas px-2 py-1.5" />
          </label>
          <label className="flex flex-1 flex-col gap-1 text-sm">
            <span className="font-medium">Password to leave</span>
            <input required minLength={4} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="rounded-md border border-line bg-canvas px-2 py-1.5" />
          </label>
          <label className="flex w-36 flex-col gap-1 text-sm">
            <span className="font-medium">Time limit (min)</span>
            <input type="number" min={1} max={600} value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="None" className="rounded-md border border-line bg-canvas px-2 py-1.5" />
          </label>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Lock these tools</legend>
          <div className="grid gap-1 sm:grid-cols-2">
            {Object.entries(features).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={locked.includes(key)} onChange={(e) => setLocked((l) => (e.target.checked ? [...l, key] : l.filter((x) => x !== key)))} />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={keepPrefs} onChange={(e) => setKeepPrefs(e.target.checked)} />
          Use my current reading settings (font, size, colors, voice) during the profile
        </label>
        <button type="submit" disabled={!!active} className={PRIMARY}>
          Create profile
        </button>
        {msg && (
          <p role="status" className="text-sm">
            {msg}
          </p>
        )}
      </form>
    </div>
  );
}

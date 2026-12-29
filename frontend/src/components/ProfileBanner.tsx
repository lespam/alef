"use client";

import { useEffect, useState } from "react";

import { profilesApi } from "@/lib/api";
import { useProfile } from "@/lib/stores/profile";

function clock(s: number) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(sec).padStart(2, "0")}`;
}

/** Shown on every page while an accommodation / exam profile is active. */
export function ProfileBanner() {
  const state = useProfile((s) => s.state);
  const refresh = useProfile((s) => s.refresh);
  const [now, setNow] = useState(() => Date.now());
  const [leaving, setLeaving] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void refresh();
    const poll = setInterval(() => void refresh(), 30_000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [refresh]);

  if (!state?.profile) return null;
  const left = state.ends_at ? Math.max(0, Math.round((Date.parse(state.ends_at) - now) / 1000)) : null;
  const ending = left !== null && left <= 300;

  return (
    <div role="region" aria-label="Exam profile" className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-4 py-2 text-sm">
      <span className="font-medium">{state.profile.name}</span>
      <span className="text-ink-muted">{state.locked.length ? `${state.locked.length} tools locked` : "No tools locked"}</span>
      {left !== null && (
        <span role="timer" aria-live={ending ? "polite" : "off"} className={`font-mono ${ending ? "font-semibold text-annot-strike" : ""}`}>
          {left === 0 ? "Time is up" : `${clock(left)} left`}
        </span>
      )}
      {leaving ? (
        <form
          className="ml-auto flex items-center gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              await profilesApi.deactivate(password);
              setPassword("");
              setLeaving(false);
              await refresh();
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
        >
          <input
            type="password"
            aria-label="Profile password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-40 rounded-md border border-line bg-canvas px-2 py-1"
          />
          <button type="submit" className="rounded-md border border-line px-2.5 py-1 hover:bg-canvas">
            Unlock
          </button>
          <button type="button" onClick={() => setLeaving(false)} className="rounded-md px-2 py-1 text-ink-muted hover:text-ink">
            Cancel
          </button>
          {error && <span className="text-annot-strike">{error}</span>}
        </form>
      ) : (
        <button type="button" onClick={() => setLeaving(true)} className="ml-auto rounded-md border border-line px-2.5 py-1 hover:bg-canvas">
          Leave profile
        </button>
      )}
    </div>
  );
}

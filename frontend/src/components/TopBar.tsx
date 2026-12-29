"use client";

import { useState } from "react";

import { Icon } from "@/components/Icon";
import { TalkingCalculator } from "@/components/TalkingCalculator";
import { usePreferences } from "@/lib/stores/preferences";
import { useLocked } from "@/lib/stores/profile";

export function TopBar({ children }: { children?: React.ReactNode }) {
  const theme = usePreferences((s) => s.theme);
  const inspectorOpen = usePreferences((s) => s.inspectorOpen);
  const set = usePreferences((s) => s.set);
  const [calc, setCalc] = useState(false);
  const calcLocked = useLocked("calculator");

  return (
    <header className="flex min-h-12 shrink-0 items-center gap-1 border-b border-line px-3">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 py-1">{children}</div>
      {!calcLocked && (
      <button
        type="button"
        onClick={() => setCalc(!calc)}
        aria-label="Talking Calculator"
        aria-pressed={calc}
        className="rounded-md p-2 text-ink-muted hover:bg-panel hover:text-ink aria-pressed:bg-panel aria-pressed:text-ink"
      >
        <Icon name="calculator" />
      </button>
      )}
      {calc && !calcLocked && <TalkingCalculator onClose={() => setCalc(false)} />}
      <button
        type="button"
        onClick={() => set("theme", theme === "dark" ? "paper" : "dark")}
        aria-label={theme === "dark" ? "Switch to Warm Paper theme" : "Switch to Night theme"}
        className="rounded-md p-2 text-ink-muted hover:bg-panel hover:text-ink"
      >
        <Icon name={theme === "dark" ? "sun" : "moon"} />
      </button>
      <button
        type="button"
        onClick={() => set("inspectorOpen", !inspectorOpen)}
        aria-label="Toggle side panel"
        title="Notes and reading settings"
        aria-pressed={inspectorOpen}
        className="rounded-md p-2 text-ink-muted hover:bg-panel hover:text-ink aria-pressed:bg-panel aria-pressed:text-ink"
      >
        <Icon name="type" />
      </button>
    </header>
  );
}

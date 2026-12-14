"use client";

import { Icon } from "@/components/Icon";
import { usePreferences } from "@/lib/stores/preferences";

export function TopBar({ children }: { children?: React.ReactNode }) {
  const theme = usePreferences((s) => s.theme);
  const inspectorOpen = usePreferences((s) => s.inspectorOpen);
  const set = usePreferences((s) => s.set);

  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-3">
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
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

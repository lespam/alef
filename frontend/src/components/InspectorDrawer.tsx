"use client";

import { TypographyPanel } from "@/components/TypographyPanel";
import { usePreferences } from "@/lib/stores/preferences";

/** Right-hand drawer. Step 1 hosts typography; AI copilot and study tabs land in later steps. */
export function InspectorDrawer() {
  const open = usePreferences((s) => s.inspectorOpen);
  if (!open) return null;

  return (
    <aside
      aria-label="Inspector"
      className="w-80 shrink-0 overflow-y-auto border-l border-line bg-panel p-5"
    >
      <h2 className="mb-4 text-xs font-semibold uppercase tracking-wider text-ink-muted">
        Reading settings
      </h2>
      <TypographyPanel />
    </aside>
  );
}

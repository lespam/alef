"use client";

import { useEffect, useState } from "react";

import { TypographyPanel } from "@/components/TypographyPanel";
import { useInspector } from "@/lib/stores/inspector";
import { usePreferences } from "@/lib/stores/preferences";

export interface InspectorTab {
  id: string;
  label: string;
  content: React.ReactNode;
}

/** Right-hand drawer. Pages contribute extra tabs; "Reading" settings are always present. */
export function InspectorDrawer({ tabs = [] }: { tabs?: InspectorTab[] }) {
  const open = usePreferences((s) => s.inspectorOpen);
  const all: InspectorTab[] = [...tabs, { id: "reading", label: "Reading", content: <TypographyPanel /> }];
  const [active, setActive] = useState(all[0].id);
  const firstId = all[0].id;
  // When a page adds a tab (e.g. Zone Editor turns on), bring it to the front.
  useEffect(() => setActive(firstId), [firstId]);
  // Another component asked for a tab (e.g. "Explain with AI" in the selection pill).
  const requested = useInspector((s) => s.requested);
  useEffect(() => {
    if (requested) setActive(requested.id);
  }, [requested]);
  if (!open) return null;
  const current = all.find((t) => t.id === active) ?? all[0];

  return (
    <aside aria-label="Inspector" className="flex w-80 shrink-0 flex-col border-l border-line bg-panel">
      {all.length > 1 && (
        <div role="tablist" aria-label="Inspector sections" className="flex gap-1 border-b border-line px-3 pt-3">
          {all.map((t) => (
            <button
              key={t.id}
              role="tab"
              type="button"
              id={`tab-${t.id}`}
              aria-selected={current.id === t.id}
              aria-controls={`panel-${t.id}`}
              onClick={() => setActive(t.id)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${
                current.id === t.id ? "border-accent font-medium text-ink" : "border-transparent text-ink-muted hover:text-ink"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div
        role="tabpanel"
        id={`panel-${current.id}`}
        aria-labelledby={all.length > 1 ? `tab-${current.id}` : undefined}
        className="flex-1 overflow-y-auto p-5"
      >
        {all.length === 1 && (
          <h2 className="mb-4 text-xs font-semibold uppercase tracking-wider text-ink-muted">Reading settings</h2>
        )}
        {current.content}
      </div>
    </aside>
  );
}

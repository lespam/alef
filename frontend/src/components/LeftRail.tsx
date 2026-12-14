"use client";

import { Icon, type IconName } from "@/components/Icon";
import { usePreferences } from "@/lib/stores/preferences";

const ITEMS: { id: string; label: string; icon: IconName }[] = [
  { id: "library", label: "Library", icon: "library" },
  { id: "bookmarks", label: "Bookmarks", icon: "bookmark" },
  { id: "notes", label: "Extracted Notes", icon: "notes" },
  { id: "mindmaps", label: "Mind Maps", icon: "mindmap" },
  { id: "writing", label: "Writing Studio", icon: "pen" },
];

export function LeftRail() {
  const collapsed = usePreferences((s) => s.railCollapsed);
  const set = usePreferences((s) => s.set);

  return (
    <nav
      aria-label="Workspace"
      className={`flex shrink-0 flex-col gap-1 border-r border-line bg-panel p-2 transition-[width] duration-200 ${
        collapsed ? "w-14" : "w-56"
      }`}
    >
      <div className="mb-3 flex items-center justify-between px-2 pt-1">
        {!collapsed && <span className="text-sm font-semibold tracking-tight">LuminaRead</span>}
        <button
          type="button"
          onClick={() => set("railCollapsed", !collapsed)}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          className="rounded-md p-1 text-ink-muted hover:bg-canvas hover:text-ink"
        >
          <Icon name="chevron" className={`size-4 transition-transform ${collapsed ? "rotate-180" : ""}`} />
        </button>
      </div>
      {ITEMS.map((item) => (
        <a
          key={item.id}
          href={`#${item.id}`}
          title={collapsed ? item.label : undefined}
          className="flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm text-ink-muted hover:bg-canvas hover:text-ink"
        >
          <Icon name={item.icon} />
          {!collapsed && <span>{item.label}</span>}
        </a>
      ))}
    </nav>
  );
}

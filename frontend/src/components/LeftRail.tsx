"use client";

import Link from "next/link";

import { Icon, type IconName } from "@/components/Icon";
import { usePreferences } from "@/lib/stores/preferences";

// href === null: section not built yet; shown disabled so the layout is stable.
const ITEMS: { id: string; label: string; icon: IconName; href: string | null }[] = [
  { id: "library", label: "Library", icon: "library", href: "/" },
  { id: "bookmarks", label: "Bookmarks", icon: "bookmark", href: null },
  { id: "catalogs", label: "Find Books", icon: "globe", href: "/catalogs" },
  { id: "notes", label: "Extracted Notes", icon: "notes", href: "/study" },
  { id: "mindmaps", label: "Mind Maps", icon: "mindmap", href: "/write" },
  { id: "writing", label: "Writing Studio", icon: "pen", href: "/write" },
  { id: "sketches", label: "Sketches", icon: "sketch", href: "/sketch" },
  { id: "settings", label: "Settings", icon: "gear", href: "/settings" },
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
      {ITEMS.map((item) =>
        item.href ? (
          <Link
            key={item.id}
            href={item.href}
            title={collapsed ? item.label : undefined}
            className="flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm text-ink-muted hover:bg-canvas hover:text-ink"
          >
            <Icon name={item.icon} />
            {!collapsed && <span>{item.label}</span>}
          </Link>
        ) : (
          <span
            key={item.id}
            aria-disabled="true"
            title={`${item.label} (coming soon)`}
            className="flex cursor-not-allowed items-center gap-3 rounded-lg px-2.5 py-2 text-sm text-ink-muted opacity-60"
          >
            <Icon name={item.icon} />
            {!collapsed && <span>{item.label}</span>}
          </span>
        ),
      )}
    </nav>
  );
}

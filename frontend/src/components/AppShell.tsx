import { InspectorDrawer, type InspectorTab } from "@/components/InspectorDrawer";
import { LeftRail } from "@/components/LeftRail";
import { ProfileBanner } from "@/components/ProfileBanner";
import { ThemeSync } from "@/components/ThemeSync";
import { TopBar } from "@/components/TopBar";

export function AppShell({
  children,
  toolbar,
  belowToolbar,
  inspectorTabs,
}: {
  children: React.ReactNode;
  toolbar?: React.ReactNode;
  /** Fixed strip between the top bar and the scrolling content (reading progress). */
  belowToolbar?: React.ReactNode;
  inspectorTabs?: InspectorTab[];
}) {
  return (
    <div className="flex h-screen overflow-hidden">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-elevated focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <ThemeSync />
      <LeftRail />
      <div className="flex min-w-0 flex-1 flex-col">
        <ProfileBanner />
        <TopBar>{toolbar}</TopBar>
        {belowToolbar}
        <main id="main" className="relative flex-1 overflow-y-auto">
          {children}
        </main>
      </div>
      <InspectorDrawer tabs={inspectorTabs} />
    </div>
  );
}

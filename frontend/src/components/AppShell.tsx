import { InspectorDrawer } from "@/components/InspectorDrawer";
import { LeftRail } from "@/components/LeftRail";
import { ThemeSync } from "@/components/ThemeSync";
import { TopBar } from "@/components/TopBar";

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-screen overflow-hidden">
      <ThemeSync />
      <LeftRail />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main id="main" className="flex-1 overflow-y-auto">
          {children}
        </main>
      </div>
      <InspectorDrawer />
    </div>
  );
}

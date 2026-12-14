import { AppShell } from "@/components/AppShell";
import { LibraryView } from "@/components/library/LibraryView";

export default function Home() {
  return (
    <AppShell toolbar={<h1 className="px-2 text-sm font-medium">Library</h1>}>
      <LibraryView />
    </AppShell>
  );
}

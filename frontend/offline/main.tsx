/** Offline app: the same screens as the full app, answered by server/ inside the browser. */

import "./drive/signin"; // first: it takes Google's answer out of the address before the router reads it
import "@fontsource-variable/inter";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/newsreader";
import "@fontsource-variable/literata";
import "@fontsource-variable/lexend";
import "@fontsource/atkinson-hyperlegible/400.css";
import "@fontsource/atkinson-hyperlegible/700.css";
import "@fontsource/opendyslexic/400.css";
import "@fontsource/opendyslexic/700.css";
import "@fontsource-variable/jetbrains-mono";
import "./offline.css";

import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";

import { AppShell } from "@/components/AppShell";
import { BookmarksView } from "@/components/bookmarks/BookmarksView";
import { LibraryView } from "@/components/library/LibraryView";
import { Reader } from "@/components/reader/Reader";
import { SketchBoard } from "@/components/sketch/SketchBoard";
import { SketchLibrary } from "@/components/sketch/SketchLibrary";
import { CornellEditor } from "@/components/study/CornellEditor";
import { StudyLibrary } from "@/components/study/StudyLibrary";
import { WritingLibrary } from "@/components/writing/WritingLibrary";
import { WritingStudio } from "@/components/writing/WritingStudio";
import { refreshVoices } from "@/lib/hooks/useVoices";
import { setPlayerFactory, setTransport } from "@/lib/platform";
import { usePreferences } from "@/lib/stores/preferences";

import { DriveOpen } from "./drive/DriveControls";
import { resumeDrive, useDrive } from "./drive/store";
import { OfflineSettings } from "./OfflineSettings";
import { applyUpdate, startPwa, usePwa } from "./pwa";
import { useRoute } from "./router";
import { handle } from "./server";
import { resumeIngestion } from "./server/ingest";
import { DevicePlayer, unlockSpeech } from "./speech";

// Browsers allow offline storage and file checks only over HTTPS.
if (window.location.protocol === "http:" && !window.isSecureContext) window.location.protocol = "https:";

(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = new URL("excalidraw/", document.baseURI).href;
setTransport(handle);
setPlayerFactory((src) => new DevicePlayer(src));
unlockSpeech();
if (typeof speechSynthesis !== "undefined") speechSynthesis.addEventListener?.("voiceschanged", () => void refreshVoices());

// Phones start with the icon-only menu.
if (!localStorage.getItem("luminaread.preferences") && innerWidth < 768) {
  usePreferences.getState().set("railCollapsed", true);
}

// Links to /api files (exports) have no server behind them: build the file and save it.
document.addEventListener("click", (e) => {
  const a = (e.target as Element).closest?.<HTMLAnchorElement>('a[href^="/api/"]');
  if (!a) return;
  e.preventDefault();
  void handle(a.getAttribute("href")!).then(async (res) => {
    if (!res.ok) return console.error("Export failed", await res.text());
    const name = /filename\*=UTF-8''(.+)$/.exec(res.headers.get("content-disposition") ?? "")?.[1];
    const save = document.createElement("a");
    save.href = URL.createObjectURL(await res.blob());
    save.download = decodeURIComponent(name ?? "LuminaRead");
    save.click();
    setTimeout(() => URL.revokeObjectURL(save.href), 60_000);
  });
});

function Screen({ path }: { path: string }) {
  const [, section, a, b] = path.split("/").map(decodeURIComponent);
  if (section === "read" && a) return <Reader key={a} documentId={a} />;
  if (section === "bookmarks") return <BookmarksView />;
  if (section === "study") return a === "cornell" && b ? <CornellEditor key={b} noteId={b} /> : <StudyLibrary />;
  if (section === "write") return a ? <WritingStudio key={a} mapId={a} /> : <WritingLibrary />;
  if (section === "sketch") return a ? <SketchBoard key={a} id={a} /> : <SketchLibrary />;
  if (section === "settings") return <OfflineSettings />;
  return <Library />;
}

function Library() {
  const changes = useDrive((s) => s.changes); // new documents from Drive: read the list again
  return (
    <AppShell toolbar={<h1 className="px-2 text-sm font-medium">Library</h1>}>
      <LibraryView key={changes} extra={<DriveOpen />} />
    </AppShell>
  );
}

function UpdateNotice() {
  const ready = usePwa((s) => s.updateReady);
  if (!ready) return null;
  return (
    <div role="status" className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-line bg-elevated px-4 py-3 text-sm shadow-lg">
      A new version is ready.
      <button type="button" onClick={applyUpdate} className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-ink">
        Update
      </button>
    </div>
  );
}

function App() {
  const { path, query, anchor } = useRoute();
  useEffect(() => {
    if (anchor) document.getElementById(anchor)?.scrollIntoView();
  }, [path, anchor]);
  // The reader takes its place from the address when it opens, so a new address opens it again.
  return (
    <>
      <Screen key={path.startsWith("/read/") ? `${path}?${query}` : path} path={path} />
      <UpdateNotice />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

void startPwa();
void resumeIngestion();
void resumeDrive();
void navigator.storage?.persist?.();

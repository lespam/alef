"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { AppShell } from "@/components/AppShell";
import { Icon } from "@/components/Icon";
import { sketchesApi, type Sketch } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";

import type { CanvasHandle } from "./ExcalidrawCanvas";

const Canvas = dynamic(() => import("./ExcalidrawCanvas"), {
  ssr: false,
  loading: () => <p className="p-8 text-sm text-ink-muted">Loading the drawing board…</p>,
});

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One Excalidraw sketch board: autosaves, exports PNG / SVG / .excalidraw. */
export function SketchBoard({ id }: { id: string }) {
  const dark = usePreferences((s) => s.theme === "dark");
  const [sketch, setSketch] = useState<Sketch | null>(null);
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState("");
  const handle = useRef<CanvasHandle | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    sketchesApi
      .get(id)
      .then((s) => {
        setSketch(s);
        setTitle(s.title);
      })
      .catch((e) => setStatus(e instanceof Error ? e.message : String(e)));
  }, [id]);

  const save = useCallback(
    (scene: Sketch["scene"]) => {
      if (timer.current) clearTimeout(timer.current);
      setStatus("Saving…");
      timer.current = setTimeout(() => {
        sketchesApi
          .update(id, { scene })
          .then(() => setStatus("Saved"))
          .catch((e) => setStatus(e instanceof Error ? e.message : String(e)));
      }, 1000);
    },
    [id],
  );
  const onReady = useCallback((h: CanvasHandle) => {
    handle.current = h;
  }, []);

  const name = (title || "sketch").replace(/[\\/:*?"<>|]+/g, "-");
  const btn = "rounded-md px-2.5 py-1.5 text-sm text-ink-muted hover:bg-panel hover:text-ink";

  return (
    <AppShell
      toolbar={
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Link href="/sketch" aria-label="All sketches" className="rounded-md p-1.5 text-ink-muted hover:bg-panel hover:text-ink">
            <Icon name="chevron" className="size-4" />
          </Link>
          <input
            aria-label="Sketch title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() && title !== sketch?.title && void sketchesApi.update(id, { title: title.trim() })}
            className="min-w-0 max-w-sm flex-1 rounded-md bg-transparent px-2 py-1 text-sm font-medium hover:bg-panel focus:bg-canvas"
          />
          <span role="status" className="text-xs text-ink-muted">
            {status}
          </span>
          <div className="ml-auto flex gap-1">
            <button type="button" className={btn} onClick={async () => handle.current && download(`${name}.png`, await handle.current.png())}>
              PNG
            </button>
            <button type="button" className={btn} onClick={async () => handle.current && download(`${name}.svg`, new Blob([await handle.current.svg()], { type: "image/svg+xml" }))}>
              SVG
            </button>
            <button type="button" className={btn} onClick={() => handle.current && download(`${name}.excalidraw`, new Blob([handle.current.json()], { type: "application/json" }))}>
              .excalidraw
            </button>
          </div>
        </div>
      }
    >
      <div className="h-full min-h-[480px]">{sketch && <Canvas scene={sketch.scene} dark={dark} onChange={save} onReady={onReady} />}</div>
    </AppShell>
  );
}

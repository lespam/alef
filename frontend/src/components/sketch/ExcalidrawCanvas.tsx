"use client";

import "@excalidraw/excalidraw/index.css";

import { Excalidraw, exportToBlob, exportToSvg, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useEffect, useRef } from "react";

import type { Sketch } from "@/lib/api";

export interface CanvasHandle {
  png: () => Promise<Blob>;
  svg: () => Promise<string>;
  json: () => string;
}

/** Excalidraw editor. Loaded with next/dynamic (ssr: false): it needs window. */
export default function ExcalidrawCanvas({
  scene,
  dark,
  onChange,
  onReady,
}: {
  scene: Sketch["scene"];
  dark: boolean;
  onChange: (scene: Sketch["scene"]) => void;
  onReady: (handle: CanvasHandle) => void;
}) {
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  // Excalidraw calls onChange on every pointer move; save only when the drawing changed.
  const lastVersion = useRef<number | null>(null);

  useEffect(() => {
    onReady({
      png: () => {
        const a = api.current!;
        return exportToBlob({ elements: a.getSceneElements(), appState: { ...a.getAppState(), exportBackground: true }, files: a.getFiles(), mimeType: "image/png" });
      },
      svg: async () => {
        const a = api.current!;
        const svg = await exportToSvg({ elements: a.getSceneElements(), appState: { ...a.getAppState(), exportBackground: true }, files: a.getFiles() });
        return new XMLSerializer().serializeToString(svg);
      },
      json: () => {
        const a = api.current!;
        return serializeAsJSON(a.getSceneElements(), a.getAppState(), a.getFiles(), "local");
      },
    });
  }, [onReady]);

  return (
    <Excalidraw
      excalidrawAPI={(a) => {
        api.current = a;
      }}
      theme={dark ? "dark" : "light"}
      initialData={{ elements: (scene.elements ?? []) as never, appState: scene.appState as never, files: (scene.files ?? {}) as never }}
      onChange={(elements, appState, files) => {
        const version = elements.reduce((sum, el) => sum + el.version, 0) + elements.length;
        const changed = lastVersion.current !== null && version !== lastVersion.current;
        lastVersion.current = version;
        if (!changed) return;
        onChange({ elements: elements as unknown[], appState: { viewBackgroundColor: appState.viewBackgroundColor, gridSize: appState.gridSize }, files: files as Record<string, unknown> });
      }}
    />
  );
}

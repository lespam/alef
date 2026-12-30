"use client";

import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";

import type { PageInfo } from "@/lib/api";
import { useAnnotations } from "@/lib/stores/annotations";
import { useReader } from "@/lib/stores/reader";

import { AnnotationMarkers, AnnotationMarks } from "./AnnotationLayer";
import { PictureTool } from "./PictureTool";
import { TtsHighlight } from "./TtsHighlight";
import { ZoneOverlay } from "./ZoneOverlay";

/**
 * One PDF page: a PDF.js canvas plus an SVG overlay in PDF point space.
 * Renders only when near the viewport and re-renders at device pixel ratio on zoom.
 */
export function PdfPage({ pdf, info }: { pdf: PDFDocumentProxy | null; info: PageInfo }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const zoom = useReader((s) => s.zoom);
  const editMode = useReader((s) => s.editMode);
  const picking = useAnnotations((s) => s.placeTool === "picture");
  const layout = useReader((s) => s.layouts[info.page_index]);
  const loadLayout = useReader((s) => s.loadLayout);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      rootMargin: "800px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (visible && !layout) void loadLayout(info.page_index).catch(() => undefined);
  }, [visible, layout, loadLayout, info.page_index]);

  useEffect(() => {
    if (!visible || !pdf || !canvasRef.current) return;
    let task: RenderTask | null = null;
    let cancelled = false;
    (async () => {
      const page = await pdf.getPage(info.page_index + 1);
      if (cancelled || !canvasRef.current) return;
      const dpr = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: zoom });
      const canvas = canvasRef.current;
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      task = page.render({ canvas, viewport, transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0] });
      await task.promise.catch(() => undefined); // cancelled renders reject
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, pdf, zoom, info.page_index]);

  return (
    <div
      ref={wrapRef}
      className="relative mx-auto select-none bg-white shadow-sm ring-1 ring-line"
      style={{ width: info.width * zoom, height: info.height * zoom }}
      aria-label={`Page ${info.page_index + 1}`}
      data-page-index={info.page_index}
      role="region"
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
      {layout && !editMode && (
        <>
          <AnnotationMarks layout={layout} />
          <TtsHighlight layout={layout} />
          <AnnotationMarkers layout={layout} zoom={zoom} />
          {picking && <PictureTool layout={layout} />}
        </>
      )}
      {editMode && layout && <ZoneOverlay pageIndex={info.page_index} layout={layout} />}
    </div>
  );
}

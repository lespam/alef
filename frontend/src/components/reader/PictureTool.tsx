"use client";

import { useRef, useState, type PointerEvent } from "react";

import { bboxOf, type BBox, type PageLayout } from "@/lib/api";
import { useAnnotations } from "@/lib/stores/annotations";
import { useCopilot } from "@/lib/stores/copilot";

const MIN = 12; // PDF points

/** "Explain a picture": choose a picture found on the page, or drag a box around any drawing. */
export function PictureTool({ layout }: { layout: PageLayout }) {
  const { page_index: pageIndex, width, height } = layout.page;
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ start: [number, number]; box: BBox } | null>(null);
  const figures = layout.zones.filter((z) => z.kind === "figure" && bboxOf(z));

  const explain = (box: BBox) => {
    useAnnotations.getState().setPlaceTool(null);
    void useCopilot.getState().explainPicture(pageIndex, box);
  };
  const point = (e: PointerEvent): [number, number] => {
    const ctm = svg.current?.getScreenCTM();
    if (!ctm) return [0, 0];
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return [Math.max(0, Math.min(width, p.x)), Math.max(0, Math.min(height, p.y))];
  };
  const finish = (e: PointerEvent) => {
    if (!drag) return;
    const [x0, y0, x1, y1] = drag.box;
    setDrag(null);
    if (x1 - x0 >= MIN && y1 - y0 >= MIN) return explain(drag.box);
    const [x, y] = point(e); // a plain click picks the picture under it
    const hit = figures.map((z) => bboxOf(z)!).find((b) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]);
    if (hit) explain(hit);
  };

  return (
    <div className="absolute inset-0 z-20">
      <svg
        ref={svg}
        viewBox={`0 0 ${width} ${height}`}
        className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
        aria-hidden="true"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = point(e);
          setDrag({ start: p, box: [p[0], p[1], p[0], p[1]] });
        }}
        onPointerMove={(e) => {
          if (!drag) return;
          const [x, y] = point(e);
          const [a, b] = drag.start;
          setDrag({ ...drag, box: [Math.min(a, x), Math.min(b, y), Math.max(a, x), Math.max(b, y)] });
        }}
        onPointerUp={finish}
        onPointerCancel={() => setDrag(null)}
      >
        <rect width={width} height={height} fill="transparent" />
        {[...figures.map((z) => bboxOf(z)!), ...(drag ? [drag.box] : [])].map((b, i) => (
          <rect
            key={i}
            x={b[0]}
            y={b[1]}
            width={b[2] - b[0]}
            height={b[3] - b[1]}
            fill="var(--zone-read)"
            fillOpacity={0.1}
            stroke="var(--zone-read)"
            strokeWidth={2}
            strokeDasharray="5 3"
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
          />
        ))}
      </svg>
      {/* Keyboard path: the pictures found on this page, then the whole page. */}
      <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap gap-1">
        {figures.map((z, i) => (
          <button
            key={z.id}
            type="button"
            onClick={() => explain(bboxOf(z)!)}
            className="pointer-events-auto rounded-md bg-ink px-2 py-1 text-xs text-canvas"
          >
            Explain picture {i + 1}
          </button>
        ))}
        <button
          type="button"
          onClick={() => explain([0, 0, width, height])}
          className="pointer-events-auto rounded-md bg-ink px-2 py-1 text-xs text-canvas"
        >
          Explain the whole page
        </button>
      </div>
    </div>
  );
}

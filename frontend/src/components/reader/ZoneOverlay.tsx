"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { bboxOf, type BBox, type PageLayout, type Zone, type ZoneBehavior } from "@/lib/api";
import { useReader } from "@/lib/stores/reader";

const BEHAVIOR_VAR: Record<ZoneBehavior, string> = {
  READ_ALOUD: "var(--zone-read)",
  SILENT: "var(--zone-silent)",
  IGNORE: "var(--zone-ignore)",
};
export const BEHAVIOR_LABEL: Record<ZoneBehavior, string> = {
  READ_ALOUD: "Read aloud",
  SILENT: "Silent",
  IGNORE: "Ignore",
};
const MIN_SIZE = 6; // PDF points
const HANDLE = 5;

type Corner = "nw" | "ne" | "sw" | "se";
type Drag =
  | { mode: "move"; zoneId: string; start: [number, number]; orig: BBox; draft: BBox }
  | { mode: "resize"; corner: Corner; zoneId: string; start: [number, number]; orig: BBox; draft: BBox }
  | { mode: "draw"; start: [number, number]; draft: BBox };

function normalize([x0, y0, x1, y1]: BBox): BBox {
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

function resize(orig: BBox, corner: Corner, dx: number, dy: number): BBox {
  const [x0, y0, x1, y1] = orig;
  return normalize([
    corner.includes("w") ? x0 + dx : x0,
    corner.includes("n") ? y0 + dy : y0,
    corner.includes("e") ? x1 + dx : x1,
    corner.includes("s") ? y1 + dy : y1,
  ]);
}

/**
 * Zone Editor overlay. The SVG viewBox is PDF page space, so every box from the API is
 * drawn as-is and the browser scales it to any zoom (resolution independent).
 */
export function ZoneOverlay({ pageIndex, layout }: { pageIndex: number; layout: PageLayout }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const { tool, selected, select, clearSelection, moveZone, drawZone, splitAt, deleteSelected } =
    useReader();
  const { width, height } = layout.page;

  const toPdf = (e: { clientX: number; clientY: number }): [number, number] => {
    const ctm = svgRef.current?.getScreenCTM();
    if (!ctm) return [0, 0];
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return [Math.max(0, Math.min(width, p.x)), Math.max(0, Math.min(height, p.y))];
  };

  const onBackgroundDown = (e: PointerEvent<SVGRectElement>) => {
    if (tool === "draw") {
      const p = toPdf(e);
      (e.target as Element).setPointerCapture(e.pointerId);
      setDrag({ mode: "draw", start: p, draft: [p[0], p[1], p[0], p[1]] });
    } else if (!e.shiftKey) {
      clearSelection();
    }
  };

  const onZoneDown = (e: PointerEvent<SVGElement>, zone: Zone, corner?: Corner) => {
    if (tool !== "select") return;
    e.stopPropagation();
    const box = bboxOf(zone);
    if (!corner) select(zone.id, e.shiftKey || e.metaKey || e.ctrlKey);
    if (!box || e.shiftKey) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    const start = toPdf(e);
    setDrag(
      corner
        ? { mode: "resize", corner, zoneId: zone.id, start, orig: box, draft: box }
        : { mode: "move", zoneId: zone.id, start, orig: box, draft: box },
    );
  };

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const [x, y] = toPdf(e);
    if (drag.mode === "draw") {
      setDrag({ ...drag, draft: normalize([drag.start[0], drag.start[1], x, y]) });
      return;
    }
    const dx = x - drag.start[0];
    const dy = y - drag.start[1];
    const [x0, y0, x1, y1] = drag.orig;
    const draft: BBox =
      drag.mode === "move" ? [x0 + dx, y0 + dy, x1 + dx, y1 + dy] : resize(drag.orig, drag.corner, dx, dy);
    setDrag({ ...drag, draft });
  };

  const onUp = () => {
    if (!drag) return;
    const [x0, y0, x1, y1] = drag.draft;
    const bigEnough = x1 - x0 >= MIN_SIZE && y1 - y0 >= MIN_SIZE;
    if (drag.mode === "draw") {
      if (bigEnough) void drawZone(pageIndex, drag.draft);
    } else {
      const moved = drag.draft.some((v, i) => Math.abs(v - drag.orig[i]) > 0.5);
      if (moved && bigEnough) void moveZone(drag.zoneId, drag.draft);
    }
    setDrag(null);
  };

  const onZoneKey = (e: KeyboardEvent<SVGGElement>, zone: Zone) => {
    const box = bboxOf(zone);
    const step = e.shiftKey ? 10 : 2;
    const nudge: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      select(zone.id, e.shiftKey);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (!selected.includes(zone.id)) select(zone.id, false);
      void deleteSelected();
    } else if (e.key === "Escape") {
      clearSelection();
    } else if (nudge[e.key] && box && selected.includes(zone.id)) {
      e.preventDefault();
      const [dx, dy] = nudge[e.key];
      void moveZone(zone.id, [box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy]);
    }
  };

  const splitTarget =
    tool === "split" && selected.length === 1 ? layout.zones.find((z) => z.id === selected[0]) : undefined;

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${width} ${height}`}
      className="absolute inset-0 h-full w-full touch-none select-none"
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => setDrag(null)}
      onMouseDown={(e) => e.shiftKey && e.preventDefault()} // shift-click must not select text
      role="group"
      aria-label={`Reading zones, page ${pageIndex + 1}`}
    >
      <rect
        width={width}
        height={height}
        fill="transparent"
        className={tool === "draw" ? "cursor-crosshair" : undefined}
        onPointerDown={onBackgroundDown}
      />
      {layout.zones.map((zone, i) => {
        const live = drag && drag.mode !== "draw" && drag.zoneId === zone.id ? drag.draft : bboxOf(zone);
        if (!live) return null;
        const [x0, y0, x1, y1] = live;
        const isSel = selected.includes(zone.id);
        const color = BEHAVIOR_VAR[zone.behavior];
        const label = `Zone ${i + 1}, ${zone.kind.replace("_", " ")}, ${BEHAVIOR_LABEL[zone.behavior]}${
          isSel ? ", selected" : ""
        }. ${zone.text.slice(0, 80)}`;
        return (
          <g
            key={zone.id}
            tabIndex={0}
            role="button"
            aria-pressed={isSel}
            aria-label={label}
            onKeyDown={(e) => onZoneKey(e, zone)}
            className="outline-none [&:focus-visible>rect:first-child]:stroke-[var(--focus)]"
          >
            <rect
              x={x0}
              y={y0}
              width={x1 - x0}
              height={y1 - y0}
              rx={2}
              fill={color}
              fillOpacity={zone.behavior === "IGNORE" ? 0.06 : isSel ? 0.18 : 0.08}
              stroke={color}
              strokeWidth={isSel ? 2 : 1}
              strokeDasharray={zone.behavior === "IGNORE" ? "4 3" : zone.behavior === "SILENT" ? "1.5 2.5" : undefined}
              vectorEffect="non-scaling-stroke"
              className={tool === "select" ? "cursor-move" : undefined}
              onPointerDown={(e) => onZoneDown(e, zone)}
            />
            <g pointerEvents="none">
              <rect x={x0 - 1} y={y0 - 11} width={i + 1 >= 10 ? 18 : 12} height={10} rx={2} fill="var(--ink)" />
              <text
                x={x0 + (i + 1 >= 10 ? 8 : 5)}
                y={y0 - 3.2}
                fontSize={7.5}
                textAnchor="middle"
                fontWeight={700}
                fill="var(--canvas)"
                fontFamily="var(--font-ui)"
              >
                {i + 1}
              </text>
            </g>
            {isSel && tool === "select" && selected.length === 1 &&
              (["nw", "ne", "sw", "se"] as Corner[]).map((c) => (
                <rect
                  key={c}
                  x={(c.includes("w") ? x0 : x1) - HANDLE / 2}
                  y={(c.includes("n") ? y0 : y1) - HANDLE / 2}
                  width={HANDLE}
                  height={HANDLE}
                  fill="var(--canvas)"
                  stroke={color}
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                  className={c === "nw" || c === "se" ? "cursor-nwse-resize" : "cursor-nesw-resize"}
                  onPointerDown={(e) => onZoneDown(e, zone, c)}
                />
              ))}
          </g>
        );
      })}

      {splitTarget?.words.map((w, i) => {
        const b = bboxOf(w);
        if (!b || i === 0) return null;
        return (
          <rect
            key={w.id}
            x={b[0] - 1}
            y={b[1]}
            width={b[2] - b[0] + 2}
            height={b[3] - b[1]}
            fill="var(--zone-silent)"
            fillOpacity={0.35}
            className="cursor-col-resize opacity-50 hover:opacity-100"
            onPointerDown={(e) => {
              e.stopPropagation();
              void splitAt(splitTarget.id, w.id);
            }}
          >
            <title>{`Split before “${w.text}”`}</title>
          </rect>
        );
      })}

      {drag?.mode === "draw" && (
        <rect
          x={drag.draft[0]}
          y={drag.draft[1]}
          width={drag.draft[2] - drag.draft[0]}
          height={drag.draft[3] - drag.draft[1]}
          fill="var(--zone-read)"
          fillOpacity={0.12}
          stroke="var(--zone-read)"
          strokeDasharray="4 3"
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
      )}
    </svg>
  );
}

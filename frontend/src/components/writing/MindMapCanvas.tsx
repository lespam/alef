"use client";

import "@xyflow/react/dist/style.css";

import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChangeset,
  type Node,
  type NodeChangeset,
  type NodeProps,
} from "@xyflow/react";
import { memo, useCallback, useEffect, useId, useMemo, useRef } from "react";

import { Icon } from "@/components/Icon";
import type { IdeaData, MapEdge, MapNode, NodeColor, NodeShape } from "@/lib/api";
import { usePreferences } from "@/lib/stores/preferences";
import { speak } from "@/lib/tts/speak";

export const NODE_COLORS: { key: NodeColor; label: string; className: string }[] = [
  { key: "blue", label: "Blue", className: "bg-note-blue" },
  { key: "green", label: "Green", className: "bg-note-green" },
  { key: "orange", label: "Orange", className: "bg-note-orange" },
  { key: "pink", label: "Pink", className: "bg-note-pink" },
  { key: "purple", label: "Purple", className: "bg-note-purple" },
  { key: "yellow", label: "Yellow", className: "bg-note-yellow" },
];

export const NODE_SHAPES: { key: NodeShape; label: string }[] = [
  { key: "rounded", label: "Rounded box" },
  { key: "pill", label: "Pill" },
  { key: "rectangle", label: "Rectangle" },
  { key: "circle", label: "Circle" },
  { key: "diamond", label: "Diamond" },
  { key: "note", label: "Side note" },
];

const SHAPE_CLASS: Record<NodeShape, string> = {
  rounded: "rounded-xl px-4 py-3 min-w-36",
  pill: "rounded-full px-6 py-3 min-w-40",
  rectangle: "rounded-none px-4 py-3 min-w-36",
  circle: "rounded-full size-32 grid place-items-center p-3",
  diamond: "size-36 grid place-items-center p-6 [clip-path:polygon(50%_0,100%_50%,50%_100%,0_50%)]",
  note: "rounded-md border-dashed px-3 py-2 min-w-32 text-sm",
};

type IdeaNode = Node<IdeaData, "idea">;

const IdeaNodeView = memo(function IdeaNodeView({ data, selected }: NodeProps<IdeaNode>) {
  const color = NODE_COLORS.find((c) => c.key === data.color)?.className ?? "bg-note-blue";
  const shape = SHAPE_CLASS[data.shape] ?? SHAPE_CLASS.rounded;
  return (
    <div className="relative max-w-64">
      <Handle type="target" position={Position.Top} className="!size-2.5 !bg-ink-muted" />
      <div
        className={`${shape} ${color} border-2 text-center text-note-ink shadow-sm ${
          selected ? "border-focus ring-2 ring-focus" : "border-black/15"
        }`}
      >
        <span className="block font-medium leading-snug break-words">{data.label || "…"}</span>
      </div>
      {data.notes && data.shape !== "note" && (
        <div
          className={`mt-1 rounded-md border border-line bg-elevated px-2 py-1 text-left text-xs text-ink ${
            data.collapsed ? "line-clamp-1 opacity-80" : ""
          }`}
        >
          {data.notes}
        </div>
      )}
      <Handle type="source" position={Position.Bottom} className="!size-2.5 !bg-ink-muted" />
    </div>
  );
});

const nodeTypes = { idea: IdeaNodeView };

const newId = () => Math.random().toString(36).slice(2, 12);

function Canvas({
  nodes,
  edges,
  onChange,
  onConvert,
}: {
  nodes: MapNode[];
  edges: MapEdge[];
  onChange: (nodes: MapNode[], edges: MapEdge[]) => void;
  onConvert: () => void;
}) {
  const flow = useReactFlow();
  const theme = usePreferences((s) => s.theme);
  const labelRef = useRef<HTMLInputElement>(null);
  const fid = useId();
  const rfNodes = nodes as unknown as IdeaNode[];
  const rfEdges = edges as unknown as Edge[];
  const selected = useMemo(() => rfNodes.filter((n) => n.selected), [rfNodes]);
  const one = selected.length === 1 ? selected[0] : null;

  // Keep the latest props for callbacks fired by React Flow.
  const latest = useRef({ nodes, edges });
  latest.current = { nodes, edges };

  const onNodesChange = useCallback(
    (changes: NodeChangeset<IdeaNode>) => {
      const next = changes.applyTo(latest.current.nodes as unknown as IdeaNode[]);
      const ids = new Set(next.map((n) => n.id));
      const keptEdges = latest.current.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
      onChange(next as unknown as MapNode[], keptEdges);
    },
    [onChange],
  );
  const onEdgesChange = useCallback(
    (changes: EdgeChangeset<Edge>) =>
      onChange(latest.current.nodes, changes.applyTo(latest.current.edges as unknown as Edge[]) as unknown as MapEdge[]),
    [onChange],
  );
  const onConnect = useCallback(
    (c: Connection) => {
      // An idea has one parent: a new link into a node replaces its old parent link.
      const others = (latest.current.edges as unknown as Edge[]).filter((e) => e.target !== c.target);
      onChange(latest.current.nodes, addEdge({ ...c, id: `e-${c.source}-${c.target}` }, others) as unknown as MapEdge[]);
    },
    [onChange],
  );

  const select = (id: string, list: MapNode[]) => list.map((n) => ({ ...n, selected: n.id === id }));

  const addNode = (mode: "child" | "sibling") => {
    const { nodes: ns, edges: es } = latest.current;
    const base = one as unknown as MapNode | null;
    const parentId = mode === "child" ? base?.id : es.find((e) => e.target === base?.id)?.source;
    const parent = ns.find((n) => n.id === parentId);
    const siblings = es.filter((e) => e.source === parentId).length;
    const id = newId();
    const position = parent
      ? { x: parent.position.x + (siblings - 0.5) * 200, y: parent.position.y + 160 }
      : base
        ? { x: base.position.x + 240, y: base.position.y }
        : (() => {
            const c = flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
            return { x: c.x - 70, y: c.y - 20 };
          })();
    const node: MapNode = {
      id,
      type: "idea",
      position,
      data: { label: "New idea", shape: "rounded", color: parent?.data.color ?? "blue", notes: "", collapsed: false },
    };
    const nextEdges = parent ? [...es, { id: `e-${parent.id}-${id}`, source: parent.id, target: id }] : es;
    onChange(select(id, [...ns, node]), nextEdges);
    window.setTimeout(() => {
      labelRef.current?.focus();
      labelRef.current?.select();
    }, 30);
  };

  const patchSelected = (patch: Partial<IdeaData>) => {
    if (!one) return;
    onChange(
      latest.current.nodes.map((n) => (n.id === one.id ? { ...n, data: { ...n.data, ...patch } } : n)),
      latest.current.edges,
    );
  };

  const removeSelected = () => {
    const ids = new Set(selected.map((n) => n.id));
    onChange(
      latest.current.nodes.filter((n) => !ids.has(n.id)),
      latest.current.edges.filter((e) => !ids.has(e.source) && !ids.has(e.target)),
    );
  };

  // Keyboard: Tab = child, Enter = sibling, F2 = rename, Space = read aloud.
  const onKeyDown = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable]")) return;
    if (e.key === "Tab" && one) {
      e.preventDefault();
      addNode("child");
    } else if (e.key === "Enter" && one) {
      e.preventDefault();
      addNode("sibling");
    } else if (e.key === "F2" && one) {
      e.preventDefault();
      labelRef.current?.focus();
    } else if (e.key === " " && one) {
      e.preventDefault();
      void speak([one.data.label, one.data.notes].filter(Boolean).join(". ")).catch(() => undefined);
    }
  };

  useEffect(() => {
    const t = window.setTimeout(() => flow.fitView({ padding: 0.2, duration: 0 }), 50);
    return () => window.clearTimeout(t);
    // Fit once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tool = "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm hover:bg-panel disabled:opacity-50";

  return (
    <div className="flex h-full min-h-0" onKeyDown={onKeyDown}>
      <div className="relative min-w-0 flex-1" aria-label="Mind map canvas" role="application">
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeDoubleClick={() => labelRef.current?.focus()}
          deleteKeyCode={["Delete", "Backspace"]}
          defaultEdgeOptions={{ style: { strokeWidth: 2 } }}
          proOptions={{ hideAttribution: true }}
          minZoom={0.2}
          forceColorMode={theme === "dark" ? "dark" : "light"}
        >
          <Background gap={24} />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable className="!bg-panel" />
          <Panel position="top-left" className="flex flex-wrap gap-1 rounded-lg border border-line bg-elevated p-1 shadow-sm">
            <button type="button" className={tool} onClick={() => addNode("child")} title="Add a connected idea (Tab)">
              <Icon name="plus" className="size-4" /> {one ? "Add child" : "Add idea"}
            </button>
            <button type="button" className={tool} disabled={!one} onClick={() => addNode("sibling")} title="Add an idea next to this one (Enter)">
              <Icon name="plus" className="size-4" /> Add sibling
            </button>
            <button type="button" className={tool} disabled={!selected.length} onClick={removeSelected} title="Delete (Delete key)">
              <Icon name="trash" className="size-4" /> Delete
            </button>
            <button type="button" className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-sm font-medium text-accent-ink" onClick={onConvert}>
              <Icon name="outline" className="size-4" /> Convert to outline
            </button>
          </Panel>
        </ReactFlow>
      </div>

      <aside aria-label="Selected idea" className="w-72 shrink-0 space-y-3 overflow-y-auto border-l border-line bg-panel p-4">
        {one ? (
          <>
            <div>
              <label htmlFor={`${fid}-label`} className="text-xs font-medium text-ink-muted">
                Idea
              </label>
              <div className="mt-1 flex gap-1">
                <input
                  id={`${fid}-label`}
                  ref={labelRef}
                  value={one.data.label}
                  onChange={(e) => patchSelected({ label: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
                  className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2 py-1.5"
                />
                <button
                  type="button"
                  aria-label="Read the idea aloud"
                  title="Read aloud (Space)"
                  onClick={() => void speak([one.data.label, one.data.notes].filter(Boolean).join(". ")).catch(() => undefined)}
                  className="grid size-9 place-items-center rounded-md text-ink-muted hover:bg-canvas hover:text-ink"
                >
                  <Icon name="speaker" className="size-[18px]" />
                </button>
              </div>
            </div>
            <div>
              <label htmlFor={`${fid}-notes`} className="text-xs font-medium text-ink-muted">
                Side note
              </label>
              <textarea
                id={`${fid}-notes`}
                rows={4}
                value={one.data.notes}
                onChange={(e) => patchSelected({ notes: e.target.value })}
                placeholder="Details, evidence, a quote…"
                className="mt-1 block w-full resize-y rounded-md border border-line bg-canvas px-2 py-1.5 text-sm"
              />
              <label className="mt-1 flex items-center gap-2 text-xs text-ink-muted">
                <input type="checkbox" checked={one.data.collapsed} onChange={(e) => patchSelected({ collapsed: e.target.checked })} />
                Collapse the note on the map
              </label>
            </div>
            <fieldset>
              <legend className="text-xs font-medium text-ink-muted">Shape</legend>
              <div className="mt-1 grid grid-cols-2 gap-1">
                {NODE_SHAPES.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    aria-pressed={one.data.shape === s.key}
                    onClick={() => patchSelected({ shape: s.key })}
                    className={`rounded-md border px-2 py-1 text-sm ${
                      one.data.shape === s.key ? "border-accent bg-canvas font-medium" : "border-line hover:bg-canvas"
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className="text-xs font-medium text-ink-muted">Color</legend>
              <div className="mt-1 flex gap-1.5">
                {NODE_COLORS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    aria-label={c.label}
                    aria-pressed={one.data.color === c.key}
                    onClick={() => patchSelected({ color: c.key })}
                    className={`size-8 rounded-full border-2 ${c.className} ${one.data.color === c.key ? "border-ink" : "border-transparent"}`}
                  />
                ))}
              </div>
            </fieldset>
          </>
        ) : (
          <div className="space-y-2 text-sm text-ink-muted">
            <p className="font-medium text-ink">Brainstorm</p>
            <p>Select an idea to edit its words, side note, shape and color.</p>
            <ul className="list-disc space-y-1 pl-4">
              <li>Drag from the bottom dot of an idea to the top dot of another to connect them.</li>
              <li>
                <kbd>Tab</kbd> adds a child, <kbd>Enter</kbd> a sibling, <kbd>F2</kbd> renames, <kbd>Space</kbd> reads it aloud.
              </li>
              <li>Ideas are ordered top to bottom, then left to right, in the outline.</li>
            </ul>
          </div>
        )}
      </aside>
    </div>
  );
}

export function MindMapCanvas(props: {
  nodes: MapNode[];
  edges: MapEdge[];
  onChange: (nodes: MapNode[], edges: MapEdge[]) => void;
  onConvert: () => void;
}) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

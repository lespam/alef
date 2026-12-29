/** Mind-map templates, map → outline, outline → draft. Port of backend services/writing.py. */

import type { IdeaData, MapEdge, MapNode, NodeColor, NodeShape, OutlineItem } from "@/lib/api";

import { ApiProblem, uuid } from "./http";

const newId = () => uuid().replaceAll("-", "").slice(0, 10);

/** [English, Spanish, shape, color, English note, Spanish note, children] */
type T = [string, string, NodeShape, NodeColor, string?, string?, T[]?];
const BODY: T[] = [
  ["Evidence", "Evidencia", "note", "green", "A quote, fact or example.", "Una cita, dato o ejemplo."],
  ["Explain", "Explica", "note", "green", "How does it prove your point?", "¿Cómo prueba tu idea?"],
];
const TEMPLATES: Record<string, { label: [string, string]; root: T }> = {
  blank: { label: ["Blank map", "Mapa en blanco"], root: ["Main idea", "Idea principal", "pill", "blue"] },
  essay: {
    label: ["Five-paragraph essay", "Ensayo de cinco párrafos"],
    root: ["Thesis", "Tesis", "pill", "blue", "Your main claim in one sentence.", "Tu idea principal en una oración.", [
      ["Introduction", "Introducción", "rounded", "orange", "Hook, background, thesis.", "Gancho, contexto, tesis."],
      ["Reason 1", "Razón 1", "rounded", "green", "", "", BODY],
      ["Reason 2", "Razón 2", "rounded", "green", "", "", BODY],
      ["Reason 3", "Razón 3", "rounded", "green", "", "", BODY],
      ["Conclusion", "Conclusión", "rounded", "orange", "Restate the thesis and why it matters.", "Repite la tesis y por qué importa."],
    ]],
  },
  research: {
    label: ["Research report", "Informe de investigación"],
    root: ["Research question", "Pregunta de investigación", "pill", "blue", "What do you want to find out?", "¿Qué quieres averiguar?", [
      ["Background", "Contexto", "rounded", "yellow"],
      ["Sources", "Fuentes", "rounded", "purple", "Add a citation for each source.", "Añade una cita por cada fuente."],
      ["Findings", "Hallazgos", "rounded", "green"],
      ["Analysis", "Análisis", "rounded", "orange"],
      ["Conclusion", "Conclusión", "rounded", "blue"],
    ]],
  },
  compare: {
    label: ["Compare and contrast", "Comparar y contrastar"],
    root: ["Topic", "Tema", "pill", "blue", "", "", [
      ["Subject A", "Tema A", "rounded", "green"],
      ["Subject B", "Tema B", "rounded", "purple"],
      ["Similarities", "Semejanzas", "diamond", "orange"],
      ["Differences", "Diferencias", "diamond", "pink"],
    ]],
  },
  cause_effect: {
    label: ["Cause and effect", "Causa y efecto"],
    root: ["Event", "Suceso", "pill", "blue", "", "", [
      ["Causes", "Causas", "rounded", "orange"],
      ["Effects", "Efectos", "rounded", "green"],
      ["Solutions", "Soluciones", "rounded", "purple"],
    ]],
  },
  narrative: {
    label: ["Story planner", "Planificador de historia"],
    root: ["Story", "Historia", "pill", "blue", "", "", [
      ["Characters", "Personajes", "circle", "purple"],
      ["Setting", "Lugar y tiempo", "circle", "yellow"],
      ["Problem", "Problema", "rounded", "pink"],
      ["Events", "Sucesos", "rounded", "orange"],
      ["Resolution", "Desenlace", "rounded", "green"],
    ]],
  },
}; // prettier-ignore

const col = (language: string) => (language.startsWith("es") ? 1 : 0);
export const templateList = (language = "en") => Object.entries(TEMPLATES).map(([key, t]) => ({ key, label: t.label[col(language)] }));

export function buildTemplate(key: string, language = "en") {
  const template = TEMPLATES[key];
  if (!template) throw new ApiProblem(422, "Unknown template");
  const i = col(language);
  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];
  const [xGap, yGap] = [220, 160];
  const leaves = (t: T): number => Math.max(1, (t[6] ?? []).reduce((n, c) => n + leaves(c), 0));
  const place = (t: T, depth: number, left: number, parent: string | null) => {
    const id = newId();
    const data: IdeaData = { label: t[i], shape: t[2], color: t[3], notes: (i ? t[5] : t[4]) ?? "", collapsed: false };
    nodes.push({ id, type: "idea", position: { x: left + (leaves(t) * xGap) / 2 - xGap / 2, y: depth * yGap }, data });
    if (parent) edges.push({ id: `e-${parent}-${id}`, source: parent, target: id });
    let x = left;
    for (const c of t[6] ?? []) {
      place(c, depth + 1, x, id);
      x += leaves(c) * xGap;
    }
  };
  place(template.root, 0, 0, null);
  return { nodes, edges };
}

export function outlineFromGraph(nodes: MapNode[], edges: MapEdge[]): OutlineItem[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const hasParent = new Set<string>();
  for (const { source: s, target: t } of edges) {
    if (!byId.has(s) || !byId.has(t) || s === t || hasParent.has(t)) continue;
    children.get(s)!.push(t);
    hasParent.add(t);
  }
  const pos = (id: string) => byId.get(id)!.position;
  const order = (a: string, b: string) => Math.round(pos(a).y / 40) - Math.round(pos(b).y / 40) || pos(a).x - pos(b).x;
  const seen = new Set<string>();
  const walk = (id: string): OutlineItem | null => {
    if (seen.has(id)) return null;
    seen.add(id);
    const { label, notes } = byId.get(id)!.data;
    const kids = children.get(id)!.sort(order).map(walk).filter((k) => k !== null);
    return { id: newId(), node_id: id, text: String(label ?? "").trim(), notes: String(notes ?? "").trim(), children: kids };
  };
  const all = [...byId.keys()].sort(order);
  // Roots first, then nodes only reachable through a cycle.
  return [...all.filter((id) => !hasParent.has(id)), ...all].map(walk).filter((k) => k !== null);
}

const ROMAN: [number, string][] = [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]]; // prettier-ignore
function roman(n: number) {
  let out = "";
  for (const [v, s] of ROMAN) for (; n >= v; n -= v) out += s;
  return out;
}

export function outlineMarkdown(outline: OutlineItem[]): string {
  const lines: string[] = [];
  const letter = (base: string, i: number) => String.fromCharCode(base.charCodeAt(0) + (i % 26));
  const label = (depth: number, i: number) => [`${roman(i + 1)}.`, `${letter("A", i)}.`, `${i + 1}.`][depth] ?? `${letter("a", i)}.`;
  const walk = (items: OutlineItem[], depth: number) =>
    items.forEach((it, i) => {
      lines.push(`${"    ".repeat(depth)}${label(depth, i)} ${it.text || "…"}`);
      if (it.notes) lines.push(`${"    ".repeat(depth + 1)}_${it.notes}_`);
      walk(it.children ?? [], depth + 1);
    });
  walk(outline, 0);
  return lines.length ? `${lines.join("\n")}\n` : "";
}

export function scaffold(outline: OutlineItem[]): string {
  const parts: string[] = [];
  const walk = (items: OutlineItem[], depth: number) => {
    for (const it of items) {
      const text = it.text || "…";
      if (depth <= 2) {
        parts.push(`${"#".repeat(depth + 1)} ${text}\n`);
        if (it.notes) parts.push(`> ${it.notes}\n`);
        parts.push("");
      } else parts.push(`- ${text}${it.notes ? ` — ${it.notes}` : ""}`);
      walk(it.children ?? [], depth + 1);
    }
    if (depth > 2 && items.length) parts.push("");
  };
  walk(outline, 0);
  return parts.length ? `${parts.join("\n").trim()}\n` : "";
}

export function topicWords(nodes: MapNode[]): string[] {
  const words = nodes.flatMap((n) => `${n.data?.label ?? ""} ${n.data?.notes ?? ""}`.match(/\p{L}[\p{L}\p{N}_'’-]*/gu) ?? []);
  return [...new Set(words.filter((w) => w.length >= 4))].slice(0, 200);
}

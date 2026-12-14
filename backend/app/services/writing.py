"""Writing Studio: mind-map templates, graph → outline conversion, outline → draft scaffold.

Mind maps are stored as React Flow JSON. A node looks like::

    {"id": "n1", "type": "idea", "position": {"x": 0, "y": 0},
     "data": {"label": "Thesis", "shape": "rounded", "color": "blue",
              "notes": "side note", "collapsed": false}}

Edges are ``{"id", "source", "target"}``; the parent is the edge source.
"""

from __future__ import annotations

import uuid
from typing import Any

SHAPES = ("rounded", "pill", "rectangle", "diamond", "circle", "note")
COLORS = ("blue", "orange", "green", "pink", "purple", "yellow")


def _id() -> str:
    return uuid.uuid4().hex[:10]


# ------------------------------------------------------------------ templates

# (label_en, label_es, shape, color, notes_en, notes_es, children)
_T = tuple[str, str, str, str, str, str, list]


def _n(en, es, shape="rounded", color="blue", nen="", nes="", children=None) -> _T:
    return (en, es, shape, color, nen, nes, children or [])


_BODY = [
    _n(
        "Evidence",
        "Evidencia",
        "note",
        "green",
        "A quote, fact or example.",
        "Una cita, dato o ejemplo.",
    ),
    _n(
        "Explain",
        "Explica",
        "note",
        "green",
        "How does it prove your point?",
        "¿Cómo prueba tu idea?",
    ),
]

TEMPLATES: dict[str, dict[str, Any]] = {
    "blank": {
        "label": ("Blank map", "Mapa en blanco"),
        "root": _n("Main idea", "Idea principal", "pill"),
    },
    "essay": {
        "label": ("Five-paragraph essay", "Ensayo de cinco párrafos"),
        "root": _n(
            "Thesis",
            "Tesis",
            "pill",
            "blue",
            "Your main claim in one sentence.",
            "Tu idea principal en una oración.",
            [
                _n(
                    "Introduction",
                    "Introducción",
                    "rounded",
                    "orange",
                    "Hook, background, thesis.",
                    "Gancho, contexto, tesis.",
                ),
                _n("Reason 1", "Razón 1", "rounded", "green", children=list(_BODY)),
                _n("Reason 2", "Razón 2", "rounded", "green", children=list(_BODY)),
                _n("Reason 3", "Razón 3", "rounded", "green", children=list(_BODY)),
                _n(
                    "Conclusion",
                    "Conclusión",
                    "rounded",
                    "orange",
                    "Restate the thesis and why it matters.",
                    "Repite la tesis y por qué importa.",
                ),
            ],
        ),
    },
    "research": {
        "label": ("Research report", "Informe de investigación"),
        "root": _n(
            "Research question",
            "Pregunta de investigación",
            "pill",
            "blue",
            "What do you want to find out?",
            "¿Qué quieres averiguar?",
            [
                _n("Background", "Contexto", "rounded", "yellow"),
                _n(
                    "Sources",
                    "Fuentes",
                    "rounded",
                    "purple",
                    "Add a citation for each source.",
                    "Añade una cita por cada fuente.",
                ),
                _n("Findings", "Hallazgos", "rounded", "green"),
                _n("Analysis", "Análisis", "rounded", "orange"),
                _n("Conclusion", "Conclusión", "rounded", "blue"),
            ],
        ),
    },
    "compare": {
        "label": ("Compare and contrast", "Comparar y contrastar"),
        "root": _n(
            "Topic",
            "Tema",
            "pill",
            "blue",
            children=[
                _n("Subject A", "Tema A", "rounded", "green"),
                _n("Subject B", "Tema B", "rounded", "purple"),
                _n("Similarities", "Semejanzas", "diamond", "orange"),
                _n("Differences", "Diferencias", "diamond", "pink"),
            ],
        ),
    },
    "cause_effect": {
        "label": ("Cause and effect", "Causa y efecto"),
        "root": _n(
            "Event",
            "Suceso",
            "pill",
            "blue",
            children=[
                _n("Causes", "Causas", "rounded", "orange"),
                _n("Effects", "Efectos", "rounded", "green"),
                _n("Solutions", "Soluciones", "rounded", "purple"),
            ],
        ),
    },
    "narrative": {
        "label": ("Story planner", "Planificador de historia"),
        "root": _n(
            "Story",
            "Historia",
            "pill",
            "blue",
            children=[
                _n("Characters", "Personajes", "circle", "purple"),
                _n("Setting", "Lugar y tiempo", "circle", "yellow"),
                _n("Problem", "Problema", "rounded", "pink"),
                _n("Events", "Sucesos", "rounded", "orange"),
                _n("Resolution", "Desenlace", "rounded", "green"),
            ],
        ),
    },
}


def template_list(language: str = "en") -> list[dict[str, str]]:
    i = 1 if language.startswith("es") else 0
    return [{"key": k, "label": t["label"][i]} for k, t in TEMPLATES.items()]


def build_template(key: str, language: str = "en") -> tuple[list[dict], list[dict]]:
    """Lay the template out as a top-down tree; returns React Flow (nodes, edges)."""
    if key not in TEMPLATES:
        raise KeyError(key)
    i = 1 if language.startswith("es") else 0
    nodes: list[dict] = []
    edges: list[dict] = []
    x_gap, y_gap = 220.0, 160.0

    def leaves(t: _T) -> int:
        return max(1, sum(leaves(c) for c in t[6]))

    def place(t: _T, depth: int, left: float, parent: str | None) -> None:
        width = leaves(t) * x_gap
        nid = _id()
        nodes.append(
            {
                "id": nid,
                "type": "idea",
                "position": {"x": left + width / 2 - x_gap / 2, "y": depth * y_gap},
                "data": {
                    "label": t[i],
                    "shape": t[2],
                    "color": t[3],
                    "notes": t[4 + i],
                    "collapsed": False,
                },
            }
        )
        if parent:
            edges.append({"id": f"e-{parent}-{nid}", "source": parent, "target": nid})
        cursor = left
        for child in t[6]:
            place(child, depth + 1, cursor, nid)
            cursor += leaves(child) * x_gap

    place(TEMPLATES[key]["root"], 0, 0.0, None)
    return nodes, edges


# --------------------------------------------------------------- graph → outline


def outline_from_graph(nodes: list[dict], edges: list[dict]) -> list[dict]:
    """Turn the map into an outline tree.

    Parent = edge source. Roots are nodes nobody points to (a cycle with no root falls
    back to its top-most node). Siblings are ordered top-to-bottom, then left-to-right, so
    the outline follows how the map is drawn. Every node appears once.
    """
    by_id = {n["id"]: n for n in nodes if n.get("id")}
    children: dict[str, list[str]] = {k: [] for k in by_id}
    has_parent: set[str] = set()
    for e in edges:
        s, t = e.get("source"), e.get("target")
        if s in by_id and t in by_id and s != t and t not in has_parent:
            children[s].append(t)
            has_parent.add(t)

    def pos(nid: str) -> tuple[float, float]:
        p = by_id[nid].get("position") or {}
        return (round(float(p.get("y", 0)) / 40), float(p.get("x", 0)))

    seen: set[str] = set()

    def walk(nid: str) -> dict | None:
        if nid in seen:
            return None
        seen.add(nid)
        data = by_id[nid].get("data") or {}
        kids = [k for k in (walk(c) for c in sorted(children[nid], key=pos)) if k]
        return {
            "id": _id(),
            "node_id": nid,
            "text": str(data.get("label", "")).strip(),
            "notes": str(data.get("notes", "")).strip(),
            "children": kids,
        }

    roots = sorted((k for k in by_id if k not in has_parent), key=pos)
    out = [r for r in (walk(k) for k in roots) if r]
    # Nodes only reachable through a cycle.
    for k in sorted(by_id, key=pos):
        if k not in seen and (item := walk(k)):
            out.append(item)
    return out


def outline_to_markdown(outline: list[dict], numbered: bool = True) -> str:
    """Indented outline (I. / A. / 1. / a. numbering, like a school outline)."""
    lines: list[str] = []

    def label(depth: int, i: int) -> str:
        if not numbered:
            return "-"
        if depth == 0:
            return _roman(i + 1) + "."
        if depth == 1:
            return chr(ord("A") + i % 26) + "."
        if depth == 2:
            return f"{i + 1}."
        return chr(ord("a") + i % 26) + "."

    def walk(items: list[dict], depth: int) -> None:
        for i, it in enumerate(items):
            text = it.get("text") or "…"
            lines.append(f"{'    ' * depth}{label(depth, i)} {text}")
            if it.get("notes"):
                lines.append(f"{'    ' * (depth + 1)}_{it['notes']}_")
            walk(it.get("children") or [], depth + 1)

    walk(outline, 0)
    return "\n".join(lines) + ("\n" if lines else "")


def _roman(n: int) -> str:
    vals = [(10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")]
    out = ""
    for v, s in vals:
        while n >= v:
            out += s
            n -= v
    return out or "I"


def draft_scaffold(outline: list[dict]) -> str:
    """Markdown draft skeleton: one heading per outline item down to level 3, with the
    item's notes as a writing prompt (a blockquote the writer replaces)."""
    parts: list[str] = []

    def walk(items: list[dict], depth: int) -> None:
        for it in items:
            text = it.get("text") or "…"
            if depth <= 2:
                parts.append(f"{'#' * (depth + 1)} {text}\n")
                if it.get("notes"):
                    parts.append(f"> {it['notes']}\n")
                parts.append("")
            else:
                parts.append(f"- {text}" + (f" — {it['notes']}" if it.get("notes") else ""))
            walk(it.get("children") or [], depth + 1)
        if depth > 2 and items:
            parts.append("")

    walk(outline, 0)
    return "\n".join(parts).strip() + "\n" if parts else ""


def topic_words_from(nodes: list[dict], outline: list[dict] | None = None) -> list[str]:
    """Words from node labels and notes, used to boost word prediction."""
    import re

    words: dict[str, None] = {}
    texts = [str((n.get("data") or {}).get(k, "")) for n in nodes for k in ("label", "notes")]
    for t in texts:
        for w in re.findall(r"[^\W\d_][\w'’-]*", t):
            if len(w) >= 4:
                words.setdefault(w, None)
    return list(words)[:200]

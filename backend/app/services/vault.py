"""Render LuminaRead study material as Markdown notes (Obsidian flavor).

Obsidian and Google Drive both sync these files, so the renderer is shared and pure:
it reads the database and returns ``VaultFile`` objects, it never writes anything.

Every Markdown note has two parts. LuminaRead owns everything above ``MARKER``;
anything a person writes below it is kept on the next export (see ``merge``).
"""

from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import (
    Annotation,
    AnnotationType,
    CornellNote,
    Document,
    HighlightColor,
    MindMap,
    SketchBoard,
    VocabularyEntry,
)
from app.services import writing
from app.services.annotations import reading_order_key
from app.services.study import cornell_markdown

MARKER = "%% luminaread:end — write your own notes below this line, they are kept %%"
ROOT = "LuminaRead"

# React Flow color names → Obsidian Canvas preset colors ("1" red … "6" purple).
CANVAS_COLORS = {"pink": "1", "orange": "2", "yellow": "3", "green": "4", "blue": "5"}
CANVAS_COLORS["purple"] = "6"


@dataclass
class VaultFile:
    path: str  # relative to the vault root, always under ROOT/
    entity_type: str  # document | cornell | vocabulary | mindmap | canvas | audio | original
    entity_id: str
    content: bytes
    markdown: bool = True  # Markdown notes get the "keep my notes" section

    @property
    def sha256(self) -> str:
        return sha(self.content)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


_BAD = re.compile(r'[\\/:*?"<>|#^\[\]\x00-\x1f]+')


def safe_name(name: str, fallback: str = "Untitled") -> str:
    """A file name that is valid on Windows, macOS, Linux and in Obsidian links."""
    cleaned = _BAD.sub("-", name or "").strip(" .-")
    cleaned = re.sub(r"\s+", " ", cleaned)
    return (cleaned or fallback)[:120]


def _yaml(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)  # JSON scalars and lists are valid YAML


def frontmatter(**fields: Any) -> str:
    lines = ["---"]
    for k, v in fields.items():
        if v is None or v == [] or v == "":
            continue
        lines.append(f"{k}: {_yaml(v)}")
    return "\n".join([*lines, "---", ""])


def note(front: dict[str, Any], body: str) -> bytes:
    text = frontmatter(**front) + body.rstrip() + "\n\n" + MARKER + "\n"
    return text.encode()


# --------------------------------------------------------------- managed sections


def split(text: str) -> tuple[str, str]:
    """(managed part including the marker line, the person's own notes after it)."""
    idx = text.find(MARKER)
    if idx < 0:
        return text, ""
    end = idx + len(MARKER)
    if text[end : end + 1] == "\n":
        end += 1
    return text[:end], text[end:]


def managed_sha(data: bytes) -> str:
    return sha(split(data.decode(errors="replace"))[0].encode())


def merge(new: bytes, existing: bytes | None) -> bytes:
    """New managed part + the person's notes from the existing file."""
    if existing is None:
        return new
    _, tail = split(existing.decode(errors="replace"))
    return new + tail.encode() if tail else new


# ------------------------------------------------------------------- rendering


def _quote(text: str) -> str:
    return "\n".join("> " + line for line in (text or "").splitlines() or [""])


def _inline(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _quoted(text: str) -> str:
    """Quoted words without the comma or colon the selection happened to end on."""
    return _inline(text).rstrip(",;:")


def _callout(kind: str, title: str, body: str, folded: bool = False) -> str:
    head = f"> [!{kind}]{'-' if folded else ''} {title}".rstrip()
    return head + ("\n" + _quote(body) if body else "")


LIST_TYPES = {
    AnnotationType.HIGHLIGHT,
    AnnotationType.CIRCLE,
    AnnotationType.STRIKE,
    AnnotationType.FOOTNOTE,
}


class Names:
    """Unique, stable note names per folder (two documents may share a title)."""

    def __init__(self) -> None:
        self.used: dict[str, set[str]] = defaultdict(set)

    def take(self, folder: str, title: str, entity_id: str, ext: str = ".md") -> str:
        base = safe_name(title)
        name = base
        if name.lower() in self.used[folder]:
            name = f"{base} ({entity_id[:6]})"
        self.used[folder].add(name.lower())
        return f"{ROOT}/{folder}/{name}{ext}"


def _annotation_lines(
    a: Annotation, palette: dict[str, HighlightColor], footnotes: list[str], audio: dict[str, str]
) -> str:
    q = _quoted(a.quoted_text or "")
    body = a.body or {}
    label = palette[a.color_key].label if a.color_key in palette else None
    tag = f" #lumina/{a.color_key}" if a.color_key else ""
    extra = f" — {_inline(body['note'])}" if body.get("note") else ""
    match a.type:
        case AnnotationType.HIGHLIGHT:
            return f"- =={q}=={extra} *({label})*{tag}" if label else f"- =={q}=={extra}"
        case AnnotationType.CIRCLE:
            return f"- **{q}**{extra} *(circled{', ' + label if label else ''})*{tag}"
        case AnnotationType.STRIKE:
            return f"- ~~{q}~~{extra}"
        case AnnotationType.FOOTNOTE:
            footnotes.append(body.get("text") or "")
            return f"- {q}[^{len(footnotes)}]"
        case AnnotationType.STICKY_NOTE:
            return _callout("note", "Sticky note", body.get("text") or "")
        case AnnotationType.TEXT_BOX:
            return _callout("note", "Text box", body.get("text") or "")
        case AnnotationType.BUBBLE_NOTE:
            return _bubble(body, q)
        case AnnotationType.VOICE_NOTE:
            secs = body.get("duration_s")
            title = (
                f"Voice note ({round(secs)} s)" if isinstance(secs, int | float) else "Voice note"
            )
            parts = []
            if a.id in audio:
                parts.append(f"![[{audio[a.id]}]]")
            if body.get("transcript"):
                parts.append(body["transcript"])
            return _callout("info", title, "\n".join(parts))
    return f"- {q}"


def _bubble(body: dict[str, Any], quoted: str) -> str:
    qtype = body.get("question_type") or "short_answer"
    lines = []
    if quoted:
        lines.append(f"About: “{quoted}”")
    choices = body.get("choices") or []
    for i, c in enumerate(choices):
        lines.append(f"{chr(65 + i)}. {c}")
    for left, right in body.get("pairs") or []:
        lines.append(f"- {left} ↔ {right}")
    answer = body.get("answer")
    shown: str | None = None
    if qtype == "multiple_choice" and isinstance(answer, int) and 0 <= answer < len(choices):
        shown = f"{chr(65 + answer)}. {choices[answer]}"
    elif qtype == "true_false" and isinstance(answer, bool):
        shown = "True" if answer else "False"
    elif qtype == "short_answer" and answer:
        shown = " / ".join(answer) if isinstance(answer, list) else str(answer)
    text = _callout("question", body.get("prompt") or "Question", "\n".join(lines))
    if shown:
        text += "\n>\n" + _quote(_callout("success", "Answer", shown, folded=True))
    return text


async def render_document(
    session: AsyncSession,
    doc: Document,
    path: str,
    links: list[str],
    palette: dict[str, HighlightColor],
    audio: dict[str, str],
) -> VaultFile:
    anns = list(await session.scalars(select(Annotation).where(Annotation.document_id == doc.id)))
    key = await reading_order_key(session, anns)
    footnotes: list[str] = []
    body = [f"# {doc.title}", ""]
    if doc.author:
        body += [f"*{doc.author}*", ""]
    if links:
        body += ["Related: " + " · ".join(f"[[{link}]]" for link in links), ""]
    if not anns:
        body += ["_No highlights or notes yet._"]
    page = None
    for a in sorted(anns, key=key):
        if a.page_index != page:
            page = a.page_index
            body += ["", f"## Page {page + 1}", ""]
        block = a.type not in LIST_TYPES
        if block and body[-1] != "":
            body.append("")  # a callout right after a list item would join the list
        body.append(_annotation_lines(a, palette, footnotes, audio))
        if block:
            body.append("")
    if footnotes:
        body += ["", *[f"[^{i}]: {_inline(t)}" for i, t in enumerate(footnotes, 1)]]
    front = {
        "title": doc.title,
        "author": doc.author,
        "pages": doc.page_count,
        "source": doc.source_uri or (doc.meta or {}).get("original_filename"),
        "luminaread_type": "document",
        "luminaread_id": doc.id,
        "tags": ["luminaread"],
    }
    return VaultFile(path, "document", doc.id, note(front, "\n".join(body)))


def render_cornell(c: CornellNote, path: str, doc_link: str | None) -> VaultFile:
    md = cornell_markdown(c, None)
    if doc_link:
        md = md.replace("\n\n", f"\n\nSource: [[{doc_link}]]\n\n", 1)
    front = {
        "title": c.title,
        "luminaread_type": "cornell",
        "luminaread_id": c.id,
        "tags": ["luminaread", "cornell"],
    }
    return VaultFile(path, "cornell", c.id, note(front, md))


def render_vocabulary(
    entries: list[VocabularyEntry], title: str, path: str, entity_id: str, doc_link: str | None
) -> VaultFile:
    body = [f"# Vocabulary: {title}", ""]
    if doc_link:
        body += [f"From [[{doc_link}]]", ""]
    for e in sorted(entries, key=lambda e: e.term.lower()):
        head = f"## {e.icon + ' ' if e.icon else ''}{e.term}"
        body += [head, ""]
        facts = []
        if e.syllables:
            facts.append("Syllables: " + "·".join(str(s) for s in e.syllables))
        if e.phonetic:
            facts.append(f"Say it: /{e.phonetic.strip('/')}/")
        if e.translation:
            lang = f" ({e.translation_language})" if e.translation_language else ""
            facts.append(f"Translation{lang}: {e.translation}")
        if e.synonyms:
            facts.append("Synonyms: " + ", ".join(str(s) for s in e.synonyms))
        if isinstance(e.page_index, int):
            facts.append(f"Page {e.page_index + 1}")
        if e.definition:
            body += [e.definition, ""]
        body += [f"- {f}" for f in facts] + [""]
    front = {
        "title": f"Vocabulary: {title}",
        "luminaread_type": "vocabulary",
        "luminaread_id": entity_id,
        "terms": len(entries),
        "tags": ["luminaread", "vocabulary"],
    }
    return VaultFile(path, "vocabulary", entity_id, note(front, "\n".join(body)))


def render_mindmap(m: MindMap, path: str, canvas_name: str) -> VaultFile:
    outline = m.outline or writing.outline_from_graph(m.nodes or [], m.edges or [])
    body = [f"# {m.title}", "", f"Map: [[{canvas_name}]]", "", "## Outline", ""]
    body.append(writing.outline_to_markdown(outline) or "_Empty outline._")
    if (m.draft_markdown or "").strip():
        body += ["", "## Draft", "", m.draft_markdown.strip()]
    front = {
        "title": m.title,
        "template": m.template,
        "luminaread_type": "mindmap",
        "luminaread_id": m.id,
        "tags": ["luminaread", "mind-map"],
    }
    return VaultFile(path, "mindmap", m.id, note(front, "\n".join(body)))


def render_canvas(m: MindMap, path: str) -> VaultFile:
    """Obsidian Canvas (JSON Canvas 1.0) with the same layout as the React Flow map."""
    nodes = []
    for n in m.nodes or []:
        data = n.get("data") or {}
        pos = n.get("position") or {}
        text = data.get("label") or ""
        if data.get("notes"):
            text += "\n\n" + data["notes"]
        item = {
            "id": str(n.get("id")),
            "type": "text",
            "text": text,
            "x": round(float(pos.get("x", 0))),
            "y": round(float(pos.get("y", 0))),
            "width": 240,
            "height": 80 if not data.get("notes") else 140,
        }
        if color := CANVAS_COLORS.get(data.get("color") or ""):
            item["color"] = color
        nodes.append(item)
    ids = {n["id"] for n in nodes}
    edges = [
        {"id": str(e.get("id")), "fromNode": str(e["source"]), "toNode": str(e["target"])}
        for e in m.edges or []
        if str(e.get("source")) in ids and str(e.get("target")) in ids
    ]
    content = json.dumps({"nodes": nodes, "edges": edges}, ensure_ascii=False, indent=2)
    return VaultFile(path, "canvas", m.id, content.encode(), markdown=False)


@dataclass
class ExportOptions:
    documents: bool = True
    cornell: bool = True
    vocabulary: bool = True
    mindmaps: bool = True
    audio: bool = True
    originals: bool = False  # the imported files themselves (Drive backup)
    sketches: bool = True


def _link(path: str) -> str:
    """Obsidian wiki-link target: vault path without ROOT/ and extension."""
    return str(Path(path).with_suffix("")).removeprefix(ROOT + "/")


async def render_all(session: AsyncSession, opts: ExportOptions | None = None) -> list[VaultFile]:
    opts = opts or ExportOptions()
    names = Names()
    files: list[VaultFile] = []
    data_dir = get_settings().data_dir
    palette = {c.key: c for c in await session.scalars(select(HighlightColor))}
    docs = list(await session.scalars(select(Document).order_by(Document.created_at)))
    doc_paths = {d.id: names.take("Documents", d.title, d.id) for d in docs}

    cornells = list(await session.scalars(select(CornellNote).order_by(CornellNote.created_at)))
    vocab = list(await session.scalars(select(VocabularyEntry)))
    vocab_groups: dict[str | None, list[VocabularyEntry]] = defaultdict(list)
    for v in vocab:
        vocab_groups[v.document_id if v.document_id in doc_paths else None].append(v)

    links: dict[str, list[str]] = defaultdict(list)
    if opts.cornell:
        for c in cornells:
            path = names.take("Cornell notes", c.title, c.id)
            doc_link = _link(doc_paths[c.document_id]) if c.document_id in doc_paths else None
            files.append(render_cornell(c, path, doc_link if opts.documents else None))
            if c.document_id in doc_paths:
                links[c.document_id].append(_link(path))
    if opts.vocabulary:
        titles = {d.id: d.title for d in docs}
        for doc_id, entries in vocab_groups.items():
            title = titles.get(doc_id, "My words") if doc_id else "My words"
            entity = doc_id or "all"
            path = names.take("Vocabulary", title, entity)
            doc_link = _link(doc_paths[doc_id]) if doc_id and opts.documents else None
            files.append(render_vocabulary(entries, title, path, entity, doc_link))
            if doc_id:
                links[doc_id].append(_link(path))

    if opts.documents:
        for d in docs:
            audio: dict[str, str] = {}
            if opts.audio:
                voice = await session.scalars(
                    select(Annotation).where(
                        Annotation.document_id == d.id,
                        Annotation.type == AnnotationType.VOICE_NOTE,
                        Annotation.audio_path.is_not(None),
                    )
                )
                for a in voice:
                    src = data_dir / (a.audio_path or "")
                    if src.is_file():
                        name = f"voice-{a.id[:8]}{src.suffix}"
                        audio[a.id] = name
                        rel = f"{ROOT}/Attachments/{name}"
                        files.append(VaultFile(rel, "audio", a.id, src.read_bytes(), False))
            files.append(
                await render_document(session, d, doc_paths[d.id], links[d.id], palette, audio)
            )
            if opts.originals and d.file_path and (data_dir / d.file_path).is_file():
                src = data_dir / d.file_path
                name = safe_name(d.title) + src.suffix
                rel = f"{ROOT}/Originals/{d.id[:8]} {name}"
                files.append(VaultFile(rel, "original", d.id, src.read_bytes(), False))

    if opts.mindmaps:
        for m in await session.scalars(select(MindMap).order_by(MindMap.created_at)):
            md_path = names.take("Mind maps", m.title, m.id)
            canvas_path = names.take("Mind maps", m.title + " (map)", m.id, ".canvas")
            canvas_link = str(Path(canvas_path).name)
            files.append(render_mindmap(m, md_path, canvas_link))
            files.append(render_canvas(m, canvas_path))
    if opts.sketches:
        for sk in await session.scalars(select(SketchBoard).order_by(SketchBoard.created_at)):
            path = names.take("Sketches", sk.title, sk.id, ".excalidraw")
            files.append(render_sketch(sk, path))
    return files


def render_sketch(sk: SketchBoard, path: str) -> VaultFile:
    """Plain .excalidraw JSON: opens in excalidraw.com and the Obsidian Excalidraw plugin."""
    scene = sk.scene or {}
    data = {
        "type": "excalidraw",
        "version": 2,
        "source": "https://github.com/lespam/alef",
        "elements": scene.get("elements") or [],
        "appState": scene.get("appState") or {},
        "files": scene.get("files") or {},
    }
    content = json.dumps(data, ensure_ascii=False, indent=2).encode()
    return VaultFile(path, "sketch", sk.id, content, markdown=False)

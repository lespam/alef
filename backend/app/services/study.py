"""Study tools: Cornell notes built from annotations, and the Vocabulary Builder."""

from __future__ import annotations

import csv
import io
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Annotation,
    AnnotationType,
    CornellNote,
    Document,
    HighlightColor,
    VocabularyEntry,
)
from app.services.annotations import reading_order_key

CORNELL_TYPES = [
    AnnotationType.HIGHLIGHT,
    AnnotationType.CIRCLE,
    AnnotationType.FOOTNOTE,
    AnnotationType.BUBBLE_NOTE,
    AnnotationType.STICKY_NOTE,
]


def new_row(cue: str = "", note: str = "", source: dict | None = None) -> dict[str, Any]:
    return {"id": str(uuid.uuid4()), "cue": cue, "note": note, "source": source}


async def cornell_rows_from_annotations(
    session: AsyncSession, document_id: str, colors: list[str] | None = None
) -> list[dict[str, Any]]:
    """One row per annotation, in reading order.

    Cue column = the reader's own label for it (note, question, palette label);
    Notes column = the text from the page (or the note's text).
    """
    q = select(Annotation).where(
        Annotation.document_id == document_id, Annotation.type.in_(CORNELL_TYPES)
    )
    anns = list(await session.scalars(q))
    if colors:
        anns = [a for a in anns if a.color_key in colors]
    key = await reading_order_key(session, anns)
    palette = {c.key: c.label for c in await session.scalars(select(HighlightColor))}
    rows = []
    for a in sorted(anns, key=key):
        body = a.body or {}
        quoted = a.quoted_text or ""
        if a.type in (AnnotationType.HIGHLIGHT, AnnotationType.CIRCLE):
            cue, note = body.get("note") or palette.get(a.color_key or "", ""), quoted
        elif a.type == AnnotationType.FOOTNOTE:
            cue, note = quoted, body.get("text") or ""
        elif a.type == AnnotationType.BUBBLE_NOTE:
            cue, note = body.get("prompt") or "", quoted
        else:  # sticky note
            if not body.get("text"):
                continue
            cue, note = "Note", body["text"]
        rows.append(new_row(cue, note, {"annotation_id": a.id, "page_index": a.page_index}))
    return rows


def cornell_markdown(note: CornellNote, doc_title: str | None) -> str:
    md = [f"# {note.title}", ""]
    if doc_title:
        md += [f"Source: {doc_title}", ""]
    md += ["| Cues | Notes |", "|---|---|"]

    def cell(s: str) -> str:
        return (s or "").replace("|", "\\|").replace("\n", "<br>")

    for r in note.rows or []:
        page = (r.get("source") or {}).get("page_index")
        suffix = f" (p. {page + 1})" if isinstance(page, int) else ""
        md.append(f"| {cell(r.get('cue', ''))} | {cell(r.get('note', ''))}{suffix} |")
    md += ["", "## Summary", "", note.summary or "_Write a summary in your own words._", ""]
    return "\n".join(md)


def cornell_spoken(note: CornellNote) -> str:
    parts = [note.title + "."]
    for r in note.rows or []:
        if r.get("cue"):
            parts.append(f"{r['cue']}.")
        if r.get("note"):
            parts.append(f"{r['note']}.")
    if note.summary:
        parts.append(f"Summary. {note.summary}")
    return " ".join(p.replace("..", ".") for p in parts)


# ---------------------------------------------------------------- vocabulary


async def vocabulary_terms_from_annotations(
    session: AsyncSession, document_id: str, color_key: str
) -> list[tuple[str, Annotation]]:
    q = select(Annotation).where(
        Annotation.document_id == document_id,
        Annotation.color_key == color_key,
        Annotation.type.in_([AnnotationType.HIGHLIGHT, AnnotationType.CIRCLE]),
    )
    anns = list(await session.scalars(q))
    key = await reading_order_key(session, anns)
    return [(a.quoted_text or "", a) for a in sorted(anns, key=key) if a.quoted_text]


async def existing_terms(session: AsyncSession, document_id: str | None) -> set[str]:
    q = select(VocabularyEntry.term)
    if document_id:
        q = q.where(VocabularyEntry.document_id == document_id)
    return {t.lower() for t in await session.scalars(q)}


def vocabulary_export(entries: list[VocabularyEntry], fmt: str, title: str) -> str:
    if fmt == "csv":
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(
            [
                "term",
                "definition",
                "syllables",
                "phonetic",
                "synonyms",
                "translation",
                "icon",
                "page",
            ]
        )
        for e in entries:
            w.writerow(
                [
                    e.term,
                    e.definition or "",
                    "-".join(e.syllables or []),
                    e.phonetic or "",
                    ", ".join(e.synonyms or []),
                    e.translation or "",
                    e.icon or "",
                    "" if e.page_index is None else e.page_index + 1,
                ]
            )
        return buf.getvalue()
    md = [f"# Vocabulary: {title}", ""]
    for e in entries:
        head = f"## {e.icon + ' ' if e.icon else ''}{e.term}"
        md.append(head)
        meta = []
        if e.syllables:
            meta.append("·".join(e.syllables))
        if e.phonetic:
            meta.append(f"/{e.phonetic}/")
        if e.page_index is not None:
            meta.append(f"p. {e.page_index + 1}")
        if meta:
            md.append(" | ".join(meta))
        md.append("")
        if e.definition:
            md += [e.definition, ""]
        if e.translation:
            md += [f"**Translation ({e.translation_language or ''}):** {e.translation}", ""]
        if e.synonyms:
            md += [f"**Synonyms:** {', '.join(e.synonyms)}", ""]
    return "\n".join(md).strip() + "\n"


async def document_title(session: AsyncSession, document_id: str | None) -> str | None:
    if not document_id:
        return None
    doc = await session.get(Document, document_id)
    return doc.title if doc else None

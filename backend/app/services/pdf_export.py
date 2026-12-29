"""Annotated PDF export: the document's PDF with the reader's marks as real PDF annotations.

Highlights, strikethroughs, circles, sticky notes, text boxes, footnotes, question
bubbles and voice-note transcripts become standard annotations (editable in Acrobat,
Preview, Edge, Okular…). The stored original is never modified: we write a copy.

Anchors are in the page space LuminaRead stored for the page (``Page.width`` x
``Page.height``, top-left origin, as PyMuPDF reports words); they are scaled to the PDF
page and de-rotated for rotated pages.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

import pymupdf

from app.models import Annotation, AnnotationType, HighlightColor, Page

AUTHOR = "LuminaRead"
DEFAULT_HIGHLIGHT = "#f6e27a"
DEFAULT_INK = "#1f6f8b"
STRIKE = "#b3261e"
# Sticky-note papers (mirror --note-* in frontend globals.css).
NOTE_COLORS = {
    "yellow": "#fef08a",
    "pink": "#fbcfe8",
    "blue": "#bfdbfe",
    "green": "#bbf7d0",
    "orange": "#fed7aa",
    "purple": "#ddd6fe",
}


def _rgb(hex_color: str | None, fallback: str) -> tuple[float, float, float]:
    h = NOTE_COLORS.get(hex_color or "", hex_color or fallback).lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    try:
        return tuple(int(h[i : i + 2], 16) / 255 for i in (0, 2, 4))  # type: ignore[return-value]
    except ValueError:
        return _rgb(fallback, DEFAULT_HIGHLIGHT)


def _question_text(body: dict[str, Any]) -> str:
    lines = [str(body.get("prompt") or "Question")]
    for i, choice in enumerate(body.get("choices") or []):
        lines.append(f"{chr(65 + i)}. {choice}")
    for a, b in body.get("pairs") or []:
        lines.append(f"{a} → {b}")
    return "\n".join(lines)


class _PageMapper:
    """Stored page space → unrotated PDF page space."""

    def __init__(self, pdf_page: pymupdf.Page, page: Page | None):
        rect = pdf_page.rect  # rotated (visual) size
        self.sx = rect.width / page.width if page and page.width else 1.0
        self.sy = rect.height / page.height if page and page.height else 1.0
        self.derotate = pdf_page.derotation_matrix
        self.rotated = bool(pdf_page.rotation)

    def rect(self, b: Iterable[float]) -> pymupdf.Rect:
        x0, y0, x1, y1 = b
        r = pymupdf.Rect(x0 * self.sx, y0 * self.sy, x1 * self.sx, y1 * self.sy)
        return r * self.derotate if self.rotated else r

    def point(self, p: Iterable[float]) -> pymupdf.Point:
        x, y = list(p)[:2]
        q = pymupdf.Point(x * self.sx, y * self.sy)
        return q * self.derotate if self.rotated else q


def _finish(annot: pymupdf.Annot, content: str = "", title: str = AUTHOR) -> None:
    annot.set_info(title=title, content=content)
    annot.update()


def _add(
    pdf_page: pymupdf.Page,
    m: _PageMapper,
    a: Annotation,
    palette: dict[str, HighlightColor],
    footnote_no: int | None,
) -> int:
    """Draw one annotation; returns how many PDF annotations were added."""
    rects = [m.rect(b) for b in (a.anchor or {}).get("rects") or [] if len(b) == 4]
    body = a.body or {}
    pc = palette.get(a.color_key or "")
    note = str(body.get("note") or "").strip()
    label = "\n".join(x for x in (pc.label if pc else "", note) if x)
    added = 0

    if a.type == AnnotationType.HIGHLIGHT and rects:
        annot = pdf_page.add_highlight_annot(rects)
        annot.set_colors(stroke=_rgb(pc.color if pc else None, DEFAULT_HIGHLIGHT))
        _finish(annot, label)
        added += 1
    elif a.type == AnnotationType.STRIKE and rects:
        annot = pdf_page.add_strikeout_annot(rects)
        annot.set_colors(stroke=_rgb(STRIKE, STRIKE))
        _finish(annot, label)
        added += 1
    elif a.type == AnnotationType.CIRCLE:
        for r in rects:  # one ellipse per line, as on screen
            annot = pdf_page.add_circle_annot(r + (-5, -3, 5, 3))
            annot.set_colors(stroke=_rgb(pc.color if pc else None, DEFAULT_INK))
            annot.set_border(width=1.5)
            _finish(annot, label)
            added += 1
    elif a.type == AnnotationType.TEXT_BOX and rects:
        text = str(body.get("text") or "")
        if text.strip():
            size = float(body.get("font_size") or 14)
            r = rects[0]
            # Grow the box so the whole text stays visible in other viewers.
            lines = max(1, text.count("\n") + 1)
            r.y1 = max(r.y1, r.y0 + lines * size * 1.3 + 4)
            annot = pdf_page.add_freetext_annot(
                r, text, fontsize=size, fontname="helv", text_color=_rgb(DEFAULT_INK, DEFAULT_INK)
            )
            _finish(annot, text)
            added += 1
    elif a.type in (AnnotationType.FOOTNOTE, AnnotationType.BUBBLE_NOTE) and rects:
        under = pdf_page.add_underline_annot(rects)
        under.set_colors(stroke=_rgb(DEFAULT_INK, DEFAULT_INK))
        if a.type == AnnotationType.FOOTNOTE:
            content = f"[{footnote_no}] {body.get('text') or ''}".strip()
            icon = "Note"
        else:
            content = _question_text(body)
            icon = "Help"
        _finish(under, content)
        last = rects[-1]
        note = pdf_page.add_text_annot(pymupdf.Point(last.x1 + 1, last.y0), content, icon=icon)
        _finish(note, content)
        added += 2
    elif a.type in (AnnotationType.STICKY_NOTE, AnnotationType.VOICE_NOTE):
        point = (a.anchor or {}).get("point") or ((a.anchor or {}).get("rects") or [None])[0]
        if point:
            if a.type == AnnotationType.STICKY_NOTE:
                content = str(body.get("text") or "")
                icon, color = "Note", body.get("color") or "yellow"
            else:
                transcript = str(body.get("transcript") or "").strip()
                content = "Voice note" + (f": {transcript}" if transcript else "")
                icon, color = "Comment", None
            note = pdf_page.add_text_annot(m.point(point), content, icon=icon)
            if color:
                note.set_colors(stroke=_rgb(str(color), DEFAULT_HIGHLIGHT))
            _finish(note, content)
            added += 1
    return added


def render(
    pdf_bytes: bytes,
    pages: list[Page],
    annotations: list[Annotation],
    palette: list[HighlightColor],
    title: str | None = None,
) -> tuple[bytes, int]:
    """Return the annotated PDF and the number of annotations written."""
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    by_index = {p.page_index: p for p in pages}
    colors = {c.key: c for c in palette}
    ordered = sorted(
        annotations,
        key=lambda a: (a.page_index, ((a.anchor or {}).get("rects") or [[0, 0]])[0][1]),
    )
    footnotes = {
        a.id: i + 1 for i, a in enumerate(x for x in ordered if x.type == AnnotationType.FOOTNOTE)
    }
    total = 0
    for a in ordered:
        if not 0 <= a.page_index < doc.page_count:
            continue
        pdf_page = doc[a.page_index]
        total += _add(
            pdf_page,
            _PageMapper(pdf_page, by_index.get(a.page_index)),
            a,
            colors,
            footnotes.get(a.id),
        )
    if title:
        meta = dict(doc.metadata or {})
        meta["title"] = meta.get("title") or title
        doc.set_metadata(meta)
    out = doc.tobytes(garbage=3, deflate=True)
    doc.close()
    return out, total

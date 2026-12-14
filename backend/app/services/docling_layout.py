"""Docling layout adapter (optional ``ingest`` extra).

Docling supplies what PyMuPDF heuristics can't: model-based region labels (title,
section header, table, formula, caption, page furniture), multi-column reading order,
table structure and OCR for scanned pages. Word boxes still come from PyMuPDF (or
Tesseract via PyMuPDF); when neither has words for a page (scan, no Tesseract), word
boxes are approximated inside Docling's OCR regions and the page is flagged.
"""

from __future__ import annotations

import logging
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.models import ZoneBehavior, ZoneKind
from app.services.layout import BBox, PageLayout, RawWord, RawZone, assign_words, union_bbox

log = logging.getLogger(__name__)

# docling label value -> (zone kind, behavior)
LABEL_MAP: dict[str, tuple[ZoneKind, ZoneBehavior]] = {
    "title": (ZoneKind.HEADING, ZoneBehavior.READ_ALOUD),
    "section_header": (ZoneKind.HEADING, ZoneBehavior.READ_ALOUD),
    "text": (ZoneKind.PARAGRAPH, ZoneBehavior.READ_ALOUD),
    "paragraph": (ZoneKind.PARAGRAPH, ZoneBehavior.READ_ALOUD),
    "reference": (ZoneKind.PARAGRAPH, ZoneBehavior.READ_ALOUD),
    "handwritten_text": (ZoneKind.PARAGRAPH, ZoneBehavior.READ_ALOUD),
    "list_item": (ZoneKind.LIST_ITEM, ZoneBehavior.READ_ALOUD),
    "table": (ZoneKind.TABLE, ZoneBehavior.READ_ALOUD),
    "picture": (ZoneKind.FIGURE, ZoneBehavior.READ_ALOUD),
    "chart": (ZoneKind.FIGURE, ZoneBehavior.READ_ALOUD),
    "formula": (ZoneKind.EQUATION, ZoneBehavior.READ_ALOUD),
    "caption": (ZoneKind.CAPTION, ZoneBehavior.READ_ALOUD),
    "footnote": (ZoneKind.FOOTNOTE, ZoneBehavior.READ_ALOUD),
    "code": (ZoneKind.CODE, ZoneBehavior.READ_ALOUD),
    "page_header": (ZoneKind.PAGE_HEADER, ZoneBehavior.IGNORE),
    "page_footer": (ZoneKind.PAGE_FOOTER, ZoneBehavior.IGNORE),
}


def docling_available() -> bool:
    try:
        import docling.document_converter  # noqa: F401
    except ImportError:
        return False
    return True


@lru_cache(maxsize=1)
def _converter() -> Any:
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption

    opts = PdfPipelineOptions()
    opts.do_ocr = True
    opts.do_table_structure = True
    return DocumentConverter(
        format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts)}
    )


def convert(path: Path) -> Any:
    """Run Docling on any supported input (PDF, DOCX, HTML, images, ...)."""
    return _converter().convert(str(path)).document


def _region_text(item: Any, doc: Any) -> str:
    if getattr(item, "label", None) is not None and item.label.value == "table":
        try:
            return item.export_to_markdown(doc)
        except Exception:  # older docling-core signatures
            return item.export_to_markdown()
    return getattr(item, "text", "") or ""


def regions_by_page(doc: Any) -> dict[int, list[tuple[RawZone, str]]]:
    """Docling items in reading order, grouped by 0-based page, boxes in top-left space."""
    from docling_core.types.doc import ContentLayer

    layers = {ContentLayer.BODY, ContentLayer.FURNITURE}
    out: dict[int, list[tuple[RawZone, str]]] = {}
    for item, _level in doc.iterate_items(included_content_layers=layers):
        label = getattr(getattr(item, "label", None), "value", None)
        if label is None or not getattr(item, "prov", None):
            continue
        kind, behavior = LABEL_MAP.get(label, (ZoneKind.PARAGRAPH, ZoneBehavior.READ_ALOUD))
        level = None
        if label == "title":
            level = 1
        elif label == "section_header":
            level = min((getattr(item, "level", 1) or 1) + 1, 6)
        text = _region_text(item, doc)
        for prov in item.prov:
            page = doc.pages.get(prov.page_no)
            if page is None:
                continue
            bb = prov.bbox.to_top_left_origin(page.size.height)
            bbox: BBox = (bb.l, bb.t, bb.r, bb.b)
            zone = RawZone(kind=kind, bbox=bbox, heading_level=level, behavior=behavior)
            if kind == ZoneKind.TABLE:
                zone.text_override = text
            out.setdefault(prov.page_no - 1, []).append((zone, text))
    return out


def approximate_words(bbox: BBox, text: str) -> list[RawWord]:
    """Lay words of ``text`` across ``bbox`` in proportional lines (OCR without boxes)."""
    tokens = text.split()
    if not tokens:
        return []
    x0, y0, x1, y1 = bbox
    width, height = max(x1 - x0, 1.0), max(y1 - y0, 1.0)
    total_chars = sum(len(t) + 1 for t in tokens)
    # Assume ~0.5em per char and ~1.25em line height to estimate the font size.
    em = max(min((width * height / (total_chars * 0.5 * 1.25)) ** 0.5, height), 4.0)
    chars_per_line = max(int(width / (em * 0.5)), 1)
    lines: list[list[str]] = [[]]
    used = 0
    for t in tokens:
        if used and used + len(t) + 1 > chars_per_line:
            lines.append([])
            used = 0
        lines[-1].append(t)
        used += len(t) + 1
    line_h = height / len(lines)
    words: list[RawWord] = []
    for li, line in enumerate(lines):
        line_chars = sum(len(t) + 1 for t in line)
        cx = x0
        for t in line:
            w = width * (len(t) + 1) / max(line_chars, chars_per_line)
            words.append(
                RawWord(
                    text=t,
                    bbox=(cx, y0 + li * line_h, cx + w, y0 + (li + 1) * line_h),
                    line_key=(li,),
                )
            )
            cx += w
    return words


def merge_with_pymupdf(doc: Any, base: list[PageLayout]) -> tuple[list[PageLayout], bool]:
    """Replace PyMuPDF regions with Docling regions, keeping PyMuPDF word boxes.

    Returns the new pages and whether any word boxes had to be approximated.
    """
    regions = regions_by_page(doc)
    approximated = False
    pages: list[PageLayout] = []
    for idx, page in enumerate(base):
        page_regions = regions.get(idx)
        if not page_regions:
            pages.append(page)
            continue
        words = [w for z in page.zones for w in z.words]
        zones = [z for z, _ in page_regions]
        if words:
            zones, leftovers = assign_words(zones, words)
            if leftovers:
                zones.append(
                    RawZone(
                        kind=ZoneKind.PARAGRAPH,
                        bbox=union_bbox(w.bbox for w in leftovers),
                        words=leftovers,
                    )
                )
        else:
            for z, text in page_regions:
                if z.kind != ZoneKind.FIGURE and z.bbox is not None:
                    z.words = approximate_words(z.bbox, z.text_override or text)
                    approximated = approximated or bool(z.words)
        kept = [z for z in zones if z.words or z.kind in (ZoneKind.FIGURE, ZoneKind.TABLE)]
        pages.append(
            PageLayout(
                width=page.width,
                height=page.height,
                rotation=page.rotation,
                zones=kept,
                ocr_applied=page.ocr_applied or (not words and approximated),
            )
        )
    return pages, approximated

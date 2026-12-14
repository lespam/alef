"""PyMuPDF layout extraction: page sizes, word boxes and column-aware text blocks.

This is the always-available path (core dependency). Docling, when installed, supplies
better regions and reading order; words still come from here because PyMuPDF gives
exact per-word boxes.
"""

from __future__ import annotations

import logging
import statistics
from pathlib import Path

import pymupdf

from app.models import ZoneKind
from app.services.layout import BBox, PageLayout, RawWord, RawZone, assign_words, union_bbox

log = logging.getLogger(__name__)

_FULL_WIDTH_RATIO = 0.6
_HEADING_SIZE_RATIO = 1.18
_HEADING_MAX_WORDS = 24


def _to_view(page: pymupdf.Page, b: BBox) -> BBox:
    """Map unrotated page coords to the rotated view that PDF.js renders."""
    if not page.rotation:
        return b
    r = pymupdf.Rect(b) * page.rotation_matrix
    r.normalize()
    return (r.x0, r.y0, r.x1, r.y1)


def page_words(page: pymupdf.Page, textpage: pymupdf.TextPage | None = None) -> list[RawWord]:
    raw = page.get_text("words", textpage=textpage, sort=False)
    return [
        RawWord(text=t, bbox=_to_view(page, (x0, y0, x1, y1)), line_key=(b, ln))
        for (x0, y0, x1, y1, t, b, ln, _wn) in raw
        if t.strip()
    ]


def try_ocr_textpage(page: pymupdf.Page, language: str = "eng") -> pymupdf.TextPage | None:
    """OCR a page with Tesseract via PyMuPDF if Tesseract is installed; else None."""
    try:
        return page.get_textpage_ocr(full=True, dpi=300, language=language)
    except Exception as exc:  # RuntimeError when tessdata is missing
        log.info("Tesseract OCR unavailable for page %s: %s", page.number, exc)
        return None


def _order_blocks(blocks: list[dict], page_width: float, page_height: float) -> list[dict]:
    """Lightweight XY-cut: full-width blocks split the page into bands; inside a band,
    narrow blocks are read column by column (left to right), top to bottom.
    Blocks inside the top/bottom margin bands (running heads, page numbers) are kept
    out of the column logic and placed first/last."""
    top_band, bottom_band = page_height * 0.08, page_height * 0.92
    head = [b for b in blocks if b["bbox"][3] <= top_band]
    foot = [b for b in blocks if b["bbox"][1] >= bottom_band]
    edge = {id(b) for b in head + foot}
    blocks = sorted(
        (b for b in blocks if id(b) not in edge), key=lambda b: (b["bbox"][1], b["bbox"][0])
    )
    ordered: list[dict] = []
    band: list[dict] = []

    def flush() -> None:
        if not band:
            return
        mid = page_width / 2
        left = [b for b in band if (b["bbox"][0] + b["bbox"][2]) / 2 < mid]
        right = [b for b in band if (b["bbox"][0] + b["bbox"][2]) / 2 >= mid]
        # Only treat as two columns if both sides really have content.
        if left and right:
            ordered.extend(sorted(left, key=lambda b: b["bbox"][1]))
            ordered.extend(sorted(right, key=lambda b: b["bbox"][1]))
        else:
            ordered.extend(band)
        band.clear()

    for b in blocks:
        width = b["bbox"][2] - b["bbox"][0]
        if width >= page_width * _FULL_WIDTH_RATIO:
            flush()
            ordered.append(b)
        else:
            band.append(b)
    flush()
    by_pos = lambda b: (b["bbox"][1], b["bbox"][0])  # noqa: E731
    return sorted(head, key=by_pos) + ordered + sorted(foot, key=by_pos)


def _block_font_size(block: dict) -> float:
    sizes = [s["size"] for line in block.get("lines", []) for s in line.get("spans", [])]
    return max(sizes) if sizes else 0.0


def extract_pymupdf(pdf_path: Path, *, ocr_language: str = "eng") -> list[PageLayout]:
    pages: list[PageLayout] = []
    with pymupdf.open(pdf_path) as doc:
        for page in doc:
            textpage = None
            words = page_words(page)
            ocr = False
            if not words and page.get_images():
                textpage = try_ocr_textpage(page, ocr_language)
                if textpage is not None:
                    words = page_words(page, textpage)
                    ocr = True

            data = page.get_text("dict", textpage=textpage, sort=False)
            text_blocks = [b for b in data["blocks"] if b.get("type") == 0 and b.get("lines")]
            image_blocks = [b for b in data["blocks"] if b.get("type") == 1]
            for b in text_blocks + image_blocks:
                b["bbox"] = _to_view(page, tuple(b["bbox"]))

            sizes = [_block_font_size(b) for b in text_blocks]
            body = statistics.median(sizes) if sizes else 0.0
            heading_sizes = sorted(
                {round(s) for s in sizes if body and s >= body * _HEADING_SIZE_RATIO},
                reverse=True,
            )

            ordered = _order_blocks(text_blocks + image_blocks, page.rect.width, page.rect.height)
            regions: list[RawZone] = []
            for b in ordered:
                if b.get("type") == 1:
                    regions.append(RawZone(kind=ZoneKind.FIGURE, bbox=b["bbox"]))
                    continue
                size = _block_font_size(b)
                n_words = sum(len(s["text"].split()) for ln in b["lines"] for s in ln["spans"])
                kind, level = ZoneKind.PARAGRAPH, None
                if body and size >= body * _HEADING_SIZE_RATIO and n_words <= _HEADING_MAX_WORDS:
                    kind = ZoneKind.HEADING
                    level = min(heading_sizes.index(round(size)) + 1, 6)
                regions.append(RawZone(kind=kind, bbox=b["bbox"], heading_level=level))

            regions, leftovers = assign_words(regions, words)
            if leftovers:
                regions.append(
                    RawZone(
                        kind=ZoneKind.PARAGRAPH,
                        bbox=union_bbox(w.bbox for w in leftovers),
                        words=leftovers,
                    )
                )
            zones = [z for z in regions if z.words or z.kind == ZoneKind.FIGURE]
            pages.append(
                PageLayout(
                    width=page.rect.width,
                    height=page.rect.height,
                    rotation=page.rotation,
                    zones=zones,
                    ocr_applied=ocr,
                )
            )
    return pages

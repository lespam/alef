"""Pure layout helpers shared by every ingestion path (no DB, no heavy deps).

All boxes are ``(x0, y0, x1, y1)`` in PDF page space, origin top-left.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

from app.models import ZoneBehavior, ZoneKind

BBox = tuple[float, float, float, float]

# Words that end a sentence (abbreviations are rare enough in body text to accept).
_SENTENCE_END = re.compile(r"[.!?…।॥][\"'”’)\]]*$")
_HEADER_FOOTER_BAND = 0.08  # top/bottom 8% of the page height


@dataclass
class RawWord:
    text: str
    bbox: BBox | None
    line_key: tuple[int, ...] = (0,)  # anything that groups words into a visual line


@dataclass
class RawZone:
    kind: ZoneKind
    bbox: BBox | None
    words: list[RawWord] = field(default_factory=list)
    heading_level: int | None = None
    behavior: ZoneBehavior = ZoneBehavior.READ_ALOUD
    text_override: str | None = None  # e.g. table markdown; words still drive highlighting


@dataclass
class PageLayout:
    width: float
    height: float
    rotation: int = 0
    zones: list[RawZone] = field(default_factory=list)
    ocr_applied: bool = False


@dataclass
class BuiltWord:
    text: str
    bbox: BBox | None
    order_index: int
    line_index: int
    sentence_index: int
    char_start: int
    char_end: int


def union_bbox(boxes: Iterable[BBox | None]) -> BBox | None:
    real = [b for b in boxes if b is not None]
    if not real:
        return None
    return (
        min(b[0] for b in real),
        min(b[1] for b in real),
        max(b[2] for b in real),
        max(b[3] for b in real),
    )


def center(b: BBox) -> tuple[float, float]:
    return ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)


def contains_point(b: BBox, p: tuple[float, float], pad: float = 0.0) -> bool:
    return b[0] - pad <= p[0] <= b[2] + pad and b[1] - pad <= p[1] <= b[3] + pad


def overlap_area(a: BBox, b: BBox) -> float:
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    return w * h if w > 0 and h > 0 else 0.0


def build_words(words: Sequence[RawWord]) -> tuple[str, list[BuiltWord]]:
    """Join words into zone text and compute char offsets, line and sentence indices."""
    out: list[BuiltWord] = []
    parts: list[str] = []
    pos = 0
    line_index = -1
    last_line_key: tuple[int, ...] | None = None
    sentence = 0
    for i, w in enumerate(words):
        if w.line_key != last_line_key:
            line_index += 1
            last_line_key = w.line_key
        if i:
            parts.append(" ")
            pos += 1
        parts.append(w.text)
        out.append(
            BuiltWord(
                text=w.text,
                bbox=w.bbox,
                order_index=i,
                line_index=line_index,
                sentence_index=sentence,
                char_start=pos,
                char_end=pos + len(w.text),
            )
        )
        pos += len(w.text)
        if _SENTENCE_END.search(w.text):
            sentence += 1
    return "".join(parts), out


def tokenize_plain(text: str) -> list[RawWord]:
    """Split reflowable text into words without boxes, one line key per source line."""
    words: list[RawWord] = []
    for li, line in enumerate(text.splitlines()):
        for tok in line.split():
            words.append(RawWord(text=tok, bbox=None, line_key=(li,)))
    return words


def assign_words(
    regions: Sequence[RawZone], words: Sequence[RawWord]
) -> tuple[list[RawZone], list[RawWord]]:
    """Distribute page words into region boxes by word center (best overlap as tie-break).

    Returns regions with words filled (in original word order) and the unassigned words.
    """
    leftovers: list[RawWord] = []
    for w in words:
        if w.bbox is None:
            leftovers.append(w)
            continue
        c = center(w.bbox)
        best: RawZone | None = None
        best_area = 0.0
        for r in regions:
            if r.bbox is None:
                continue
            if contains_point(r.bbox, c, pad=1.0):
                area = overlap_area(r.bbox, w.bbox)
                if best is None or area > best_area:
                    best, best_area = r, area
        if best is None:
            leftovers.append(w)
        else:
            best.words.append(w)
    return list(regions), leftovers


def _norm_running_text(text: str) -> str:
    # Page numbers change on every page; strip digits so running heads still match.
    return re.sub(r"\d+", "#", text.strip().lower())


def mark_running_heads(pages: Sequence[PageLayout]) -> None:
    """Tag repeated text in the top/bottom page bands as page header/footer → IGNORE.

    Docling already labels furniture; this is the fallback for the PyMuPDF-only path.
    A band zone counts as running text if its normalized text repeats on ≥2 pages, or if
    it is a bare page number.
    """
    seen: Counter[str] = Counter()
    candidates: list[tuple[RawZone, str, ZoneKind]] = []
    for page in pages:
        if page.height <= 0:
            continue
        top = page.height * _HEADER_FOOTER_BAND
        bottom = page.height * (1 - _HEADER_FOOTER_BAND)
        for z in page.zones:
            if z.bbox is None or z.kind != ZoneKind.PARAGRAPH:
                continue
            text = " ".join(w.text for w in z.words)
            if z.bbox[3] <= top:
                kind = ZoneKind.PAGE_HEADER
            elif z.bbox[1] >= bottom:
                kind = ZoneKind.PAGE_FOOTER
            else:
                continue
            key = _norm_running_text(text)
            seen[key] += 1
            candidates.append((z, key, kind))
    for z, key, kind in candidates:
        if seen[key] >= 2 or re.fullmatch(r"[#\s\-–—|.]*(page|p\.)?[#\s\-–—|.]*", key):
            z.kind = kind
            z.behavior = ZoneBehavior.IGNORE

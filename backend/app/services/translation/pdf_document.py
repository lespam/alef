"""PDF (also EPUB and scanned images, which LuminaRead renders as PDF) → translated PDF."""

from __future__ import annotations

import re
import statistics
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field

import pymupdf

from app.models import ZoneBehavior, ZoneKind
from app.services.layout import BBox, PageLayout, RawWord, RawZone, center, contains_point
from app.services.pdf_extract import page_words
from app.services.translation import pdf_render
from app.services.translation.pdf_layout import (
    Line,
    PageGraphics,
    Paragraph,
    Run,
    Style,
    find_room,
    page_paragraphs,
)
from app.services.translation.segments import Segment, escape, strip_tags, translatable


@dataclass
class SourceZone:
    """A zone of the original document: order, kind and behavior carry over."""

    kind: ZoneKind
    behavior: ZoneBehavior
    heading_level: int | None
    bbox: BBox | None
    words: list[RawWord] = field(default_factory=list)


@dataclass
class PagePlan:
    paragraphs: list[Paragraph]
    graphics: PageGraphics
    scanned: bool
    first_segment: int = 0


@dataclass
class PdfPlan:
    pages: list[PagePlan]
    segments: list[Segment]
    toc_from: int = 0

    @property
    def scanned_pages(self) -> int:
        return sum(p.scanned for p in self.pages)


def _is_scan(page: pymupdf.Page) -> bool:
    """No text at all, or an invisible OCR layer over a full-page picture."""
    if not page.get_text("text").strip():
        return True
    area = abs(page.rect.get_area())
    if not any(pymupdf.Rect(i["bbox"]).get_area() > 0.8 * area for i in page.get_image_info()):
        return False
    spans = page.get_texttrace()
    hidden = sum(len(s["chars"]) for s in spans if s["type"] == 3 or s["opacity"] == 0)
    return hidden > 0.8 * sum(len(s["chars"]) for s in spans)


def _colors(pix: pymupdf.Pixmap, box: pymupdf.Rect) -> tuple[tuple[float, ...], int]:
    """(paper color 0..1, ink color int) sampled from the scan under a paragraph."""
    seen: Counter[tuple[int, int, int]] = Counter()
    x0, y0 = max(int(box.x0), 0), max(int(box.y0), 0)
    x1, y1 = min(int(box.x1) + 1, pix.width), min(int(box.y1) + 1, pix.height)
    step = max(1, int(((x1 - x0) * (y1 - y0) / 6000) ** 0.5))
    for y in range(y0, y1, step):
        for x in range(x0, x1, step):
            r, g, b = pix.pixel(x, y)[:3]
            seen[(r >> 3, g >> 3, b >> 3)] += 1
    if not seen:
        return (1, 1, 1), 0
    paper = seen.most_common(1)[0][0]

    def far(c: tuple[int, int, int]) -> int:
        return sum(abs(a - b) for a, b in zip(c, paper, strict=True))

    ink = max(seen, key=lambda c: (far(c) > 20, far(c) * min(seen[c], 6)))
    if far(ink) < 20:
        ink = (0, 0, 0) if sum(paper) > 46 else (31, 31, 31)
    r, g, b = (min(c * 8 + 4, 255) for c in ink)
    return tuple(min(c * 8 + 7, 255) / 255 for c in paper), (r << 16) | (g << 8) | b


def _scan_paragraphs(
    page: pymupdf.Page, zones: Sequence[SourceZone], g: PageGraphics
) -> list[Paragraph]:
    pix = page.get_pixmap(alpha=False, colorspace=pymupdf.csRGB)
    found: list[Paragraph] = []
    for z in zones:
        rows: dict[tuple[int, ...], list[RawWord]] = {}
        for w in z.words:
            if w.bbox:
                rows.setdefault(w.line_key, []).append(w)
        if not rows:
            continue
        rects = []
        for ws in rows.values():
            r = pymupdf.Rect(ws[0].bbox)
            for w in ws[1:]:
                r |= pymupdf.Rect(w.bbox)
            rects.append(r)
        size = statistics.median(r.height for r in rects) * 0.82
        if len(rects) > 1:
            pitches = [b.y1 - a.y1 for a, b in zip(rects, rects[1:], strict=False) if b.y1 > a.y1]
            if pitches:
                size = min(size, statistics.median(pitches) / 1.12)
        size = max(size, 4)
        box = pymupdf.Rect(rects[0])
        for r in rects[1:]:
            box |= r
        paper, ink = _colors(pix, box)
        style = Style(
            "serif" if z.kind != ZoneKind.HEADING else "sans",
            color=ink,
            bold=z.kind == ZoneKind.HEADING,
        )
        lines = [
            Line([Run(" ".join(w.text for w in ws), style, size)], r, r.y1 - 0.2 * size, size)
            for ws, r in zip(rows.values(), rects, strict=True)
        ]
        text = " ".join(ln.text for ln in lines)
        if not translatable(escape(text)):
            continue
        leading = 1.2
        if len(rects) > 1:
            leading = min(max((rects[-1].y1 - rects[0].y1) / (len(rects) - 1) / size, 1.05), 1.8)
        p = Paragraph(lines, size=size, base=style, box=box, leading=leading, background=paper)
        # A word broken over two lines is one word again.
        p.tagged = escape(re.sub(r"(?<=[^\W\d_])- (?=[a-zà-ÿ])", "", text))
        found.append(p)
    content = pymupdf.Rect(found[0].box) if found else pymupdf.Rect()
    for p in found:
        content |= p.box
    for p in found:
        p.room = find_room(p, [q.box for q in found if q is not p], g, page.rect, content)
    return found


def plan(path: str, zones: Sequence[Sequence[SourceZone]]) -> PdfPlan:
    """Read the PDF and list everything to translate. ``zones`` = the source zones per page."""
    pages: list[PagePlan] = []
    segments: list[Segment] = []
    with pymupdf.open(path) as doc:
        for n, page in enumerate(doc):
            page.remove_rotation()
            scanned = _is_scan(page)
            if scanned:
                g = PageGraphics(page)
                paragraphs = _scan_paragraphs(page, zones[n] if n < len(zones) else [], g)
            else:
                paragraphs, g, _ = page_paragraphs(page)
            pages.append(PagePlan(paragraphs, g, scanned, len(segments)))
            segments += [Segment(len(segments) + i, p.tagged) for i, p in enumerate(paragraphs)]
        toc_from = len(segments)
        segments += [
            Segment(toc_from + i, escape(title)) for i, (_, title, *_r) in enumerate(doc.get_toc())
        ]
    return PdfPlan(pages, segments, toc_from)


def _restore_links(
    page: pymupdf.Page, links: list[dict], placed: Sequence[pdf_render.Placed]
) -> None:
    """Redaction drops links under the text: put each one back over its translated words."""
    moved: dict[int, list[pymupdf.Rect]] = {}
    for info in placed:
        for n, rect in info.links:
            moved.setdefault(n, []).append(rect)
    left = {tuple(round(v) for v in ln["from"]) for ln in page.get_links()}
    for i, link in enumerate(links):
        old = tuple(round(v) for v in link["from"])
        if i in moved:
            for ln in page.get_links():
                if tuple(round(v) for v in ln["from"]) == old:
                    page.delete_link(ln)
        elif old in left:
            continue
        for rect in moved.get(i, [link["from"]]):
            new = {k: v for k, v in link.items() if k not in ("xref", "id")}
            new["from"] = pymupdf.Rect(rect)
            try:
                page.insert_link(new)
            except Exception:  # a broken destination is not worth failing the page
                continue


def build(
    path: str,
    plan_: PdfPlan,
    zones: Sequence[Sequence[SourceZone]],
    title: str,
    language: str,
) -> tuple[bytes, list[PageLayout]]:
    """Write the translated PDF. Returns its bytes and LuminaRead's page layouts."""
    layouts: list[PageLayout] = []
    with pymupdf.open(path) as doc:
        overlay = pdf_render.Overlay()
        per_page: list[tuple[int | None, list[pdf_render.Placed]]] = []
        drawn = 0
        for n, page in enumerate(doc):
            page.remove_rotation()
            pp = plan_.pages[n]
            items = [
                (p, s.translation)
                for p, s in zip(pp.paragraphs, plan_.segments[pp.first_segment :], strict=False)
                if s.translation
            ]
            if not items:
                per_page.append((None, []))
                continue
            links = page.get_links()
            paragraphs = [p for p, _ in items]
            if pp.scanned:
                if page.get_text("text").strip():  # hidden OCR layer in the old language
                    page.add_redact_annot(page.rect, fill=False)
                    page.apply_redactions(
                        images=pymupdf.PDF_REDACT_IMAGE_NONE,
                        graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                    )
                pdf_render.cover(page, paragraphs)
            else:
                pdf_render.erase(page, paragraphs, pp.graphics)
            placed = overlay.add(page.rect, items, n)
            _restore_links(page, links, placed)
            per_page.append((drawn, placed))
            drawn += 1
        scratch = overlay.close() if drawn else None
        for n, page in enumerate(doc):
            index, placed = per_page[n]
            if index is not None and scratch is not None:
                page.show_pdf_page(page.rect, scratch, index)
            pp = plan_.pages[n]
            layouts.append(_layout(path, n, page, pp, placed, zones[n] if n < len(zones) else []))
        toc = doc.get_toc(simple=False)
        for entry, s in zip(toc, plan_.segments[plan_.toc_from :], strict=False):
            entry[1] = strip_tags(s.translation or s.text)
        if toc:
            try:
                doc.set_toc(toc)
            except Exception:  # odd outlines: keep the original one
                pass
        meta = dict(doc.metadata or {})
        meta["title"] = title
        doc.set_metadata(meta)
        doc.set_language(language)
        data = doc.tobytes(garbage=3, deflate=True)
    return data, layouts


def _layout(
    path: str,
    n: int,
    page: pymupdf.Page,
    pp: PagePlan,
    placed: Sequence[pdf_render.Placed],
    zones: Sequence[SourceZone],
) -> PageLayout:
    """Reuse the original zones (order, kinds, Silent/Ignore choices) with the new words.

    Words come from the typesetter, not from reading the PDF back: PDF text extraction
    garbles shaped scripts such as Devanagari.
    """
    out = PageLayout(width=page.rect.width, height=page.rect.height, ocr_applied=pp.scanned)
    targets = [RawZone(z.kind, z.bbox, [], z.heading_level, z.behavior) for z in zones]
    keyed: list[list[tuple[float, float, list[RawWord]]]] = [[] for _ in targets]

    def zone_at(box: BBox) -> int | None:
        c = center(box)
        hits = [i for i, z in enumerate(targets) if z.bbox and contains_point(z.bbox, c, pad=1.5)]
        return min(hits, key=lambda i: _area(targets[i].bbox)) if hits else None

    replaced = [ln.bbox for info in placed for ln in info.paragraph.lines]
    if pp.scanned:
        kept = [w for z in zones for w in z.words]
    else:
        with pymupdf.open(path) as original:  # numbers, code… that were not translated
            src = original[n]
            src.remove_rotation()
            kept = page_words(src)
    kept = [
        w for w in kept if w.bbox and not any(pymupdf.Point(center(w.bbox)) in r for r in replaced)
    ]
    pieces: list[tuple[BBox, list[RawWord]]] = [
        (pdf_render.bbox_tuple(info.paragraph.box), info.words) for info in placed if info.words
    ]
    rows: dict[tuple[int, ...], list[RawWord]] = {}
    for w in kept:
        rows.setdefault((-1, *w.line_key), []).append(w)
    for key, ws in rows.items():
        for w in ws:
            w.line_key = key
        pieces.append((ws[0].bbox, ws))  # type: ignore[arg-type]
    extra: list[RawZone] = []
    order = {id(ws): i for i, (_, ws) in enumerate(pieces)}
    for box, ws in pieces:
        i = zone_at(box)
        if i is None:
            extra.append(RawZone(ZoneKind.PARAGRAPH, _grow(box, ws), list(ws)))
        else:
            keyed[i].append((box[1], box[0], ws))
    for z, parts in zip(targets, keyed, strict=True):
        # Rows first (bullets sit left of their text), then the typesetting order.
        parts.sort(key=lambda t: (round(t[0] / 4), t[1], order[id(t[2])]))
        for _, _, ws in parts:
            z.words += ws
            z.bbox = _grow(z.bbox, ws)
    out.zones = [z for z in [*targets, *extra] if z.words or z.kind == ZoneKind.FIGURE]
    return out


def _area(b: BBox | None) -> float:
    return (b[2] - b[0]) * (b[3] - b[1]) if b else float("inf")


def _grow(box: BBox | None, words: Sequence[RawWord]) -> BBox | None:
    boxes = [b for b in [box, *(w.bbox for w in words)] if b]
    if not boxes:
        return None
    return (
        min(b[0] for b in boxes),
        min(b[1] for b in boxes),
        max(b[2] for b in boxes),
        max(b[3] for b in boxes),
    )

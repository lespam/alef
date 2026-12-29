"""Set translated paragraphs back on the page, in place of the original text."""

from __future__ import annotations

import io
import re
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import pymupdf

from app.services.layout import BBox, RawWord
from app.services.translation.pdf_layout import PageGraphics, Paragraph, Style
from app.services.translation.segments import escape, parse_tagged

MIN_SCALE = 0.35  # below this text is unreadable: let it be tiny rather than lose words
# Siblings on a page share one scale, down to these: running text, then labels and cells.
COMMON_MIN_TEXT, COMMON_MIN_LABEL = 0.78, 0.88
FONTS = Path(__file__).parents[2] / "assets" / "fonts"
_DEVANAGARI = re.compile(r"[\u0900-\u097f]")
_ASCENT = 0.8  # MuPDF's HTML engine puts the baseline 0.8 em under the top of the text


@lru_cache
def _archive() -> tuple[pymupdf.Archive, str]:
    """Base-14 look-alikes with full Latin coverage; other scripts fall back to Noto."""
    archive = pymupdf.Archive()
    css = []
    for family, names in {
        "lserif": ("tiro", "tibo", "tiit", "tibi"),
        "lsans": ("helv", "hebo", "heit", "hebi"),
        "lmono": ("cour", "cobo", "coit", "cobi"),
    }.items():
        for i, name in enumerate(names):
            archive.add(pymupdf.Font(name).buffer, f"{name}.otf")
            css.append(
                f"@font-face{{font-family:{family};src:url({name}.otf);"
                f"font-weight:{'bold' if i % 2 else 'normal'};"
                f"font-style:{'italic' if i > 1 else 'normal'}}}"
            )
    for family in ("Sans", "Serif"):
        for weight in ("Regular", "Bold"):
            name = f"Noto{family}Devanagari-{weight}.ttf"
            archive.add((FONTS / name).read_bytes(), name)
            css.append(
                f"@font-face{{font-family:deva{family.lower()};src:url({name});"
                f"font-weight:{'bold' if weight == 'Bold' else 'normal'}}}"
            )
    css.append("body,p{margin:0;padding:0} a{text-decoration:none;color:inherit}")
    return archive, "".join(css)


@dataclass
class Placed:
    """Where a paragraph ended up: exact word boxes for highlighting and link targets."""

    paragraph: Paragraph
    words: list[RawWord] = field(default_factory=list)
    links: list[tuple[int, pymupdf.Rect]] = field(default_factory=list)
    scale: float = 1.0


def _css(style: Style, size: float) -> str:
    family = {"serif": "lserif,serif", "mono": "lmono,monospace"}.get(
        style.family, "lsans,sans-serif"
    )
    out = [f"font-family:{family}", f"color:#{style.color & 0xFFFFFF:06x}"]
    out.append(f"font-weight:{'bold' if style.bold else 'normal'}")
    out.append(f"font-style:{'italic' if style.italic else 'normal'}")
    out.append(f"font-size:{size * style.ratio:.2f}px")
    if style.underline:
        out.append("text-decoration:underline")
    if style.shift:
        out.append(f"vertical-align:{style.shift}")
    return ";".join(out)


def _html(p: Paragraph, text: str, scale: float) -> tuple[str, list[str]]:
    """Paragraph markup with one ``<span id>`` per word, and the words in order."""
    size = p.size * scale
    words: list[str] = []
    out: list[str] = []
    glued = False  # the previous piece ended inside a word ("<b>semi</b>final")
    for n, piece in parse_tagged(text) or [(0, text)]:
        style = p.styles.get(n, p.base)
        chunk = []
        for tok in re.findall(r"\s+|\S+", piece):
            if tok.isspace():
                chunk.append(" ")
                glued = False
                continue
            if glued:
                words[-1] += tok
            else:
                words.append(tok)
            deva = ""
            if _DEVANAGARI.search(tok):
                deva = f' style="font-family:deva{"serif" if style.family == "serif" else "sans"}"'
            chunk.append(f'<span id="w{len(words) - 1}"{deva}>{escape(tok)}</span>')
            glued = True
        body = "".join(chunk)
        if style != p.base:
            body = f'<span style="{_css(style, size)}">{body}</span>'
        if style.link is not None:
            body = f'<a href="lnk:{style.link}">{body}</a>'
        out.append(body)
    align = p.align
    extra = ""
    if p.indent > 0:
        extra = f"text-indent:{p.indent * scale:.2f}px;"
    elif p.indent < 0:
        extra = f"text-indent:{p.indent:.2f}px;margin-left:{-p.indent:.2f}px;"
    leading = p.leading_at(scale)
    html = (
        f'<p style="{_css(p.base, size)};line-height:{leading:.3f};text-align:{align};{extra}">'
        f"{''.join(out)}</p>"
    )
    return html, words


def _origin(p: Paragraph, scale: float) -> float:
    """Top of the text box so that the first baseline stays where it was (scaled down text
    keeps the baseline too: headings next to a number or bullet stay aligned)."""
    return p.lines[0].baseline - p.size * scale * ((p.leading_at(scale) - 1) / 2 + _ASCENT)


def _story(html: str) -> pymupdf.Story:
    archive, css = _archive()
    return pymupdf.Story(html, user_css=css, archive=archive)


def _target(p: Paragraph, scale: float) -> pymupdf.Rect:
    # Half a point of slack: the original width was measured with another font.
    top = _origin(p, scale)
    descent = p.size * scale * ((p.leading_at(scale) - 1) / 2 + 0.02)
    tallest = max([1.0, *(s.ratio for s in p.styles.values())])  # one line always fits
    one_line = top + 1.05 * tallest * p.leading_at(scale) * p.size * scale
    bottom = max(p.room.y1 + descent, p.box.y1 + descent, one_line)
    return pymupdf.Rect(p.room.x0, top, p.room.x1 + 0.5, bottom)


def fits(p: Paragraph, text: str, scale: float) -> bool:
    html, _ = _html(p, text, scale)
    rect = _target(p, scale)
    if rect.is_empty:
        return False
    more, filled = _story(html).place(rect)
    return not more and pymupdf.Rect(filled).x1 <= rect.x1 + 1.5


def best_scale(p: Paragraph, text: str) -> float:
    if fits(p, text, 1.0):
        return 1.0
    if fits(p, text, 0.995):  # tighter lines alone may be enough
        return 0.995
    lo, hi = MIN_SCALE, 0.995
    for _ in range(6):
        mid = (lo + hi) / 2
        if fits(p, text, mid):
            lo = mid
        else:
            hi = mid
    return lo


def page_scales(items: Sequence[tuple[Paragraph, str]]) -> list[float]:
    """Best scale per paragraph, evened out so sibling paragraphs keep one text size."""
    own = [best_scale(p, t) for p, t in items]
    groups: dict[tuple, list[int]] = defaultdict(list)
    for i, (p, _) in enumerate(items):
        groups[(round(p.size), p.base.family, p.base.bold, len(p.lines) > 2)].append(i)
    out = list(own)
    for key, members in groups.items():
        floor = COMMON_MIN_TEXT if key[-1] else COMMON_MIN_LABEL
        common = max(min(own[i] for i in members), floor)
        for i in members:
            out[i] = min(own[i], common)
    return out


def _collector(info: Placed, boxes: dict[int, list[pymupdf.Rect]]):
    """Callback for ``Story.element_positions``: word boxes and link areas."""

    def seen(pos) -> None:
        r = pymupdf.Rect(pos.rect)
        if r.width <= 0.05:
            return
        if pos.id and str(pos.id).startswith("w"):
            boxes[int(str(pos.id)[1:])].append(r)
        if pos.href and str(pos.href).startswith("lnk:"):
            n = int(str(pos.href)[4:])
            last = info.links[-1] if info.links else None
            if last and last[0] == n and abs(last[1].y0 - r.y0) < 1:
                last[1].include_rect(r)
            else:
                info.links.append((n, r))

    return seen


def draw_page(dev, items: Sequence[tuple[Paragraph, str]], page_no: int) -> list[Placed]:
    """Draw every paragraph of one page; returns exact word and link positions."""
    placed: list[Placed] = []
    for k, ((p, text), scale) in enumerate(zip(items, page_scales(items), strict=True)):
        html, words = _html(p, text, scale)
        rect = _target(p, scale)
        story = _story(html)
        more, _ = story.place(rect)
        if more:  # nothing may be lost, even if it runs past the free space
            rect.y1 += 2000
            story = _story(html)
            story.place(rect)
        info = Placed(p, scale=scale)
        boxes: dict[int, list[pymupdf.Rect]] = defaultdict(list)

        story.element_positions(_collector(info, boxes))
        story.draw(dev)
        for i, word in enumerate(words):
            if rects := boxes.get(i):
                b = rects[0]
                for r in rects[1:]:
                    if abs(r.y0 - b.y0) < 1:  # a word broken over lines keeps its first part
                        b |= r
                info.words.append(
                    RawWord(
                        word,
                        (b.x0, b.y0 - 0.05 * b.height, b.x1, b.y1 + 0.05 * b.height),
                        (page_no, k, round(b.y0)),
                    )
                )
        placed.append(info)
    return placed


def erase(page: pymupdf.Page, items: Sequence[Paragraph], g: PageGraphics) -> None:
    """Remove the original text (and its underlines) without touching pictures or lines."""
    lines = [ln.bbox for p in items for ln in p.lines]
    old = [r for r in g.underlines if any(r.intersects(b + (-2, 0, 2, 4)) for b in lines)]
    if old:
        for r in old:
            page.add_redact_annot(r + (-0.6, -0.6, 0.6, 0.6), fill=False)
        page.apply_redactions(
            images=pymupdf.PDF_REDACT_IMAGE_NONE,
            graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED,
            text=pymupdf.PDF_REDACT_TEXT_NONE,
        )
    for p in items:
        for ln in p.lines:
            # Characters go when their box touches the area, so a thin band is enough and
            # neighbouring lines are safe. Per run: raised marks sit on another baseline.
            for run in ln.runs:
                if run.spot:
                    x0, x1, base = run.spot
                    band = pymupdf.Rect(x0, base - 0.35 * run.size, x1, base - 0.1 * run.size)
                    page.add_redact_annot(band, fill=False)
    page.apply_redactions(
        images=pymupdf.PDF_REDACT_IMAGE_NONE,
        graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
        text=pymupdf.PDF_REDACT_TEXT_REMOVE,
    )


def cover(page: pymupdf.Page, items: Sequence[Paragraph]) -> None:
    """Scans: paint the paper color over the old words."""
    shape = page.new_shape()
    for p in items:
        for ln in p.lines:
            shape.draw_rect(ln.bbox + (-1.5, -1, 1.5, 1))
            shape.finish(fill=p.background or (1, 1, 1), color=None, width=0)
    shape.commit()


class Overlay:
    """One scratch PDF for the whole document, so every page shares the same fonts."""

    def __init__(self) -> None:
        self._buf = io.BytesIO()
        self._writer = pymupdf.DocumentWriter(self._buf)

    def add(
        self, rect: pymupdf.Rect, items: Sequence[tuple[Paragraph, str]], n: int
    ) -> list[Placed]:
        dev = self._writer.begin_page(pymupdf.Rect(0, 0, rect.width, rect.height))
        placed = draw_page(dev, items, n)
        self._writer.end_page()
        return placed

    def close(self) -> pymupdf.Document:
        self._writer.close()
        return pymupdf.open(stream=self._buf.getvalue(), filetype="pdf")


def bbox_tuple(r: pymupdf.Rect) -> BBox:
    return (r.x0, r.y0, r.x1, r.y1)

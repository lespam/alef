"""PDF text → paragraphs with everything needed to set a translation in the same place.

MuPDF's own blocks are not enough: table cells, lists and columns can share a block. Lines
are regrouped from geometry (pitch, edges, size, ruling lines) and each paragraph learns how
much free space it has around it, because translations are often longer than the original.
"""

from __future__ import annotations

import re
import statistics
from dataclasses import dataclass, field, replace

import pymupdf

from app.services.translation.segments import escape, translatable

_BULLET = re.compile(r"^\s*(?:[•◦▪▫●○■□‣⁃·∙–—*\-]|\(?(?:\d{1,3}|[a-zA-Z]|[ivxIVX]{1,4})[.)])\s+\S")
_BULLET_ONLY = re.compile(
    r"^\s*(?:[•◦▪▫●○■□‣⁃·∙–—*\-➢✓❖]|\(?(?:\d{1,3}|[a-zA-Z])[.)]|\d{1,3}[a-z]?)\s*$"
)
_MATH_FONT = re.compile(
    r"(CMMI|CMSY|CMEX|MSAM|MSBM|Symbol|MathematicalPi|CambriaMath|STIXMath)", re.I
)
_SERIF = re.compile(
    r"(times|roman|serif|georgia|garamond|cambria|charter|palatino|book|minion|caslon|baskerville"
    r"|libertin|cmr|cmb|sfrm|newsreader|literata|merriweather|playfair)",
    re.I,
)
_SANS = re.compile(
    r"(sans|arial|helvetica|calibri|verdana|roboto|inter|lato|gothic|frutiger)", re.I
)


@dataclass(frozen=True)
class Style:
    family: str  # serif | sans | mono
    bold: bool = False
    italic: bool = False
    color: int = 0
    ratio: float = 1.0  # size relative to the paragraph
    shift: str = ""  # "super" | "sub"
    underline: bool = False
    link: int | None = None  # index into Page.get_links()


@dataclass
class Run:
    text: str
    style: Style
    size: float
    font: str = ""
    spot: tuple[float, float, float] | None = None  # x0, x1, baseline: where to erase


@dataclass
class Line:
    runs: list[Run]
    bbox: pymupdf.Rect
    baseline: float
    size: float
    cells: int = 1  # how many separate cells share this visual row
    item: bool = False  # follows a bullet or number that is set apart from the text
    formula: bool = False  # its block holds a built-up formula (fraction, root, sum…)

    @property
    def text(self) -> str:
        return "".join(r.text for r in self.runs)


@dataclass
class Paragraph:
    lines: list[Line]
    size: float = 0
    base: Style = field(default_factory=lambda: Style("sans"))
    align: str = "left"
    indent: float = 0  # first line relative to the others (negative = hanging)
    leading: float = 1.2
    box: pymupdf.Rect = field(default_factory=pymupdf.Rect)  # original extent
    room: pymupdf.Rect = field(default_factory=pymupdf.Rect)  # extent it may grow into
    styles: dict[int, Style] = field(default_factory=dict)  # tag number → style
    tagged: str = ""
    background: tuple[float, float, float] | None = None  # scans: paper color behind the text

    def leading_at(self, scale: float) -> float:
        """Tight pages lose a little line spacing before they lose text size."""
        return self.leading if scale >= 1 else max(self.leading * 0.93, min(self.leading, 1.12))

    @property
    def text(self) -> str:
        return " ".join(ln.text.strip() for ln in self.lines)


# ------------------------------------------------------------------------ reading a page


def _family(font: str, flags: int) -> str:
    if flags & pymupdf.TEXT_FONT_MONOSPACED or re.search(r"(mono|courier|consol|cmtt)", font, re.I):
        return "mono"
    if _SANS.search(font):
        return "sans"
    if flags & pymupdf.TEXT_FONT_SERIFED or _SERIF.search(font):
        return "serif"
    return "sans"


def _is_bold(font: str, flags: int) -> bool:
    return bool(flags & pymupdf.TEXT_FONT_BOLD) or bool(
        re.search(r"(bold|black|heavy|semibold|demi|hvcn|blk|[-,]bd|-dem|bdcn|bdou)", font, re.I)
    )


class PageGraphics:
    """Rules, filled boxes and pictures: they bound text growth and separate table rows."""

    def __init__(self, page: pymupdf.Page):
        self.hrules: list[pymupdf.Rect] = []
        self.vrules: list[pymupdf.Rect] = []
        self.boxes: list[pymupdf.Rect] = []
        self.marks: list[pymupdf.Rect] = []  # drawn bullets and check boxes
        try:
            drawings = page.get_drawings()
        except Exception:  # damaged content streams: fall back to text geometry only
            drawings = []
        area = abs(page.rect.get_area())
        for d in drawings[:20000]:
            r = pymupdf.Rect(d["rect"])
            if 1.5 < r.width < 18 and 1.5 < r.height < 18 and len(self.marks) < 3000:
                self.marks.append(r)
            for item in d["items"]:
                if item[0] == "l":
                    self._rule(pymupdf.Rect(item[1], item[2]).normalize())
                elif item[0] == "re":
                    r = pymupdf.Rect(item[1]).normalize()
                    if r.width <= 3 or r.height <= 3:
                        self._rule(r)
                    elif r.width * r.height < area * 0.9:
                        self.boxes.append(r)
        self.images = [
            pymupdf.Rect(i["bbox"])
            for i in page.get_image_info()
            if pymupdf.Rect(i["bbox"]).get_area() < area * 0.8
        ]
        self.underlines: list[pymupdf.Rect] = []

    def _rule(self, r: pymupdf.Rect) -> None:
        if r.height <= 3 and r.width > 6:
            self.hrules.append(r)
        elif r.width <= 3 and r.height > 6:
            self.vrules.append(r)

    def mark_before(self, box: pymupdf.Rect, size: float) -> bool:
        """A drawn bullet or check box right before this line."""
        mid = (box.y0 + box.y1) / 2
        return any(
            m.y0 - 1 < mid < m.y1 + 1 + 0.3 * size and -1 < box.x0 - m.x1 < 2.5 * size
            for m in self.marks
        )

    def underline_of(self, bbox: pymupdf.Rect, baseline: float, size: float) -> bool:
        for r in self.hrules:
            if (
                baseline - 0.05 * size <= r.y0 <= baseline + 0.32 * size
                and r.x0 >= bbox.x0 - 2
                and r.x1 <= bbox.x1 + 2
                and r.width >= min(bbox.width * 0.3, 12)
            ):
                if r not in self.underlines:
                    self.underlines.append(r)
                return True
        return False

    def rule_between(self, a: pymupdf.Rect, b: pymupdf.Rect) -> bool:
        top, bottom = (a.y0 + a.y1) / 2, (b.y0 + b.y1) / 2
        x0, x1 = max(a.x0, b.x0), min(a.x1, b.x1)
        return any(
            top < r.y0 < bottom and r.x0 < x1 and r.x1 > x0 and r not in self.underlines
            for r in self.hrules
        )

    def in_ruled_cell(self, box: pymupdf.Rect) -> bool:
        """Between vertical lines, or in its own drawn box: a real table cell."""
        mid = (box.y0 + box.y1) / 2
        sides = [v for v in self.vrules if v.y0 <= mid <= v.y1]
        left = any(v.x0 <= box.x0 + 1 for v in sides)
        right = any(v.x0 >= box.x1 - 1 for v in sides)
        cell = self.container(box)
        return (left and right) or (cell is not None and cell.width < box.width * 3)

    def container(self, box: pymupdf.Rect) -> pymupdf.Rect | None:
        """Smallest filled or stroked box around a paragraph (a cell, a callout, a button)."""
        around = [
            b
            for b in self.boxes
            if b.x0 <= box.x0 + 1
            and b.x1 >= box.x1 - 1
            and b.y0 <= box.y0 + 2
            and b.y1 >= box.y1 - 2
        ]
        return min(around, key=lambda b: b.get_area()) if around else None


def read_lines(page: pymupdf.Page, g: PageGraphics, links: list[dict]) -> list[Line]:
    flags = (
        pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES
    ) & ~pymupdf.TEXT_PRESERVE_LIGATURES
    data = page.get_text("dict", flags=flags, sort=False)
    link_rects = [(i, pymupdf.Rect(ln["from"])) for i, ln in enumerate(links)]
    out: list[Line] = []
    for block in data["blocks"]:
        previous: Line | None = None
        start = len(out)
        row: list[Line] = []
        for raw in block.get("lines", []):
            if abs(raw["dir"][1]) > 0.02 or raw["dir"][0] < 0:
                continue  # rotated text stays as it is
            runs: list[Run] = []
            for sp in raw["spans"]:
                if not sp["text"] or sp.get("alpha", 255) == 0:
                    continue
                bbox = pymupdf.Rect(sp["bbox"])
                mid = pymupdf.Point((bbox.x0 + bbox.x1) / 2, (bbox.y0 + bbox.y1) / 2)
                style = Style(
                    family=_family(sp["font"], sp["flags"]),
                    bold=_is_bold(sp["font"], sp["flags"]),
                    italic=bool(sp["flags"] & pymupdf.TEXT_FONT_ITALIC),
                    color=sp["color"],
                    shift="super" if sp["flags"] & pymupdf.TEXT_FONT_SUPERSCRIPT else "",
                    underline=bool(sp["text"].strip())
                    and g.underline_of(bbox, sp["origin"][1], sp["size"]),
                    link=next((i for i, r in link_rects if mid in r), None),
                )
                spot = (bbox.x0, bbox.x1, sp["origin"][1])
                runs.append(Run(sp["text"], style, sp["size"], sp["font"], spot))
            if not any(r.text.strip() for r in runs):
                continue
            main = max(runs, key=lambda r: len(r.text.strip()))
            base = next(
                sp["origin"][1] for sp in raw["spans"] if sp["size"] == main.size and sp["text"]
            )
            line = Line(runs, pymupdf.Rect(raw["bbox"]), base, main.size)
            line.item = g.mark_before(line.bbox, line.size)

            if previous is not None and abs(previous.baseline - line.baseline) < 0.35 * max(
                previous.size, line.size
            ):
                gap = line.bbox.x0 - previous.bbox.x1
                bullet = _BULLET_ONLY.match(previous.text)
                similar = max(previous.size, line.size) < 1.6 * min(previous.size, line.size)
                marks = min(len(line.text.strip()), len(previous.text.strip())) <= 1
                if -1 <= gap < 1.3 * line.size and not bullet and (similar or marks):
                    if gap > 0.12 * line.size and not previous.text.endswith(" "):
                        previous.runs.append(Run(" ", previous.runs[-1].style, previous.size))
                    previous.runs += line.runs
                    previous.bbox |= line.bbox
                    if len(line.text) > len(previous.text):
                        previous.size = line.size
                    continue
                row.append(line)
                line.item = line.item or bool(bullet)
                if not bullet:
                    for ln in row:
                        ln.cells = len(row)
            else:
                row = [line]
            out.append(line)
            previous = line
        if _has_built_up_formula(out[start:]):
            for ln in out[start:]:
                ln.formula = True
    return out


def _is_math(line: Line) -> bool:
    chars = [(r.font, c) for r in line.runs for c in r.text if not c.isspace()]
    return sum(bool(_MATH_FONT.search(f)) for f, _ in chars) > 0.45 * len(chars)


def _has_built_up_formula(lines: list[Line]) -> bool:
    """Fractions and roots inside a sentence sit off the text's baselines. Moving the words
    around them would scramble the formula, so such a block is left in the original."""
    prose = [ln for ln in lines if len(ln.text) > 25 and not _is_math(ln)]
    if prose and any(
        re.search("[√∑∏∫]", r.text) or "CMEX" in r.font for ln in lines for r in ln.runs
    ):
        return True
    return bool(prose) and any(
        _is_math(ln)
        and any(
            abs(ln.baseline - p.baseline) > 0.2 * p.size
            and p.bbox.y0 - 2 < ln.baseline < p.bbox.y1 + 4
            for p in prose
        )
        for ln in lines
    )


# --------------------------------------------------------------------- lines → paragraphs


def _dominant(line: Line) -> tuple | None:
    """(bold, family, color) when nearly the whole line shares it (small marks ignored)."""
    seen: dict[tuple, int] = {}
    for r in line.runs:
        if not r.style.shift and r.text.strip():
            key = (r.style.bold, r.style.family, r.style.color)
            seen[key] = seen.get(key, 0) + len(r.text.strip())
    if not seen:
        return None
    best = max(seen, key=lambda k: seen[k])
    return best if seen[best] >= 0.9 * sum(seen.values()) else None


def _continues(p: Paragraph, line: Line, near: list[float], g: PageGraphics) -> bool:
    last, first = p.lines[-1], p.lines[0]
    pitch = line.baseline - last.baseline
    size = max(last.size, line.size)
    if pitch <= 0.5 * size or pitch > 2.1 * size:
        return False
    if abs(last.size - line.size) > 0.12 * size:
        return False
    if len(p.lines) >= 2 and abs(pitch - (last.baseline - p.lines[-2].baseline)) > 0.3 * size:
        return False
    if line.bbox.x0 >= max(ln.bbox.x1 for ln in p.lines) or line.bbox.x1 <= first.bbox.x0 - size:
        return False
    if line.item or _BULLET.match(line.text) or _BULLET_ONLY.match(line.text):
        return False
    if not re.search(r"\w", line.text) or not re.search(r"\w", last.text):
        return False  # leader dots, dashes
    if g.rule_between(last.bbox, line.bbox):
        return False
    a, b = _dominant(last), _dominant(line)
    if a is not None and b is not None and a != b:
        return False
    if (last.cells > 1 or line.cells > 1) and not g.in_ruled_cell(line.bbox):
        return False
    left = abs(line.bbox.x0 - (p.lines[1].bbox.x0 if len(p.lines) > 1 else first.bbox.x0))
    centered = abs((line.bbox.x0 + line.bbox.x1) - (last.bbox.x0 + last.bbox.x1)) / 2 < 0.35 * size
    right = abs(line.bbox.x1 - last.bbox.x1) < 0.35 * size
    column_right = max([*near, *(ln.bbox.x1 for ln in p.lines)])
    # If the next word would have fit on the previous line, the break was intended.
    word = len(line.text.split()[0]) + 1
    word_width = line.bbox.width * word / max(len(line.text.strip()), 1)
    broken = last.bbox.x1 + word_width < column_right - 0.6 * size
    if left < 0.35 * size or (len(p.lines) == 1 and line.bbox.x0 < first.bbox.x0 + 0.35 * size):
        # Same left edge, or the paragraph's first line was indented.
        if len(p.lines) == 1 and left > 4.5 * size and not (centered or right):
            return False
        return centered or not broken
    if centered or right:
        return True
    # A hanging indent: only the second line may move right (list items).
    return len(p.lines) == 1 and bool(_BULLET.match(first.text)) and left < 4 * size and not broken


def group_paragraphs(lines: list[Line], g: PageGraphics) -> list[Paragraph]:
    paragraphs: list[Paragraph] = []
    for i, line in enumerate(lines):
        # The right edge of this column: the longest nearby line with the same left edge.
        near = [
            ln.bbox.x1
            for ln in lines[max(0, i - 12) : i + 12]
            if abs(ln.bbox.x0 - line.bbox.x0) < 0.6 * line.size
            and abs(ln.baseline - line.baseline) < 3.5 * line.size
        ]
        target = next((p for p in reversed(paragraphs[-10:]) if _continues(p, line, near, g)), None)
        if target:
            target.lines.append(line)
        else:
            paragraphs.append(Paragraph([line]))
    return _merge_drop_caps(paragraphs)


def _merge_drop_caps(paragraphs: list[Paragraph]) -> list[Paragraph]:
    out: list[Paragraph] = []
    for p in paragraphs:
        prev = out[-1] if out else None
        if prev and len(prev.lines) == 1 and len(prev.text.strip()) == 1:
            cap, first = prev.lines[0], p.lines[0]
            if (
                cap.size > 1.8 * first.size
                and cap.bbox.x1 - 2 <= first.bbox.x0 < cap.bbox.x1 + first.size
                and cap.bbox.y0 - first.size < first.bbox.y0 < cap.bbox.y1
            ):
                first.runs.insert(0, Run(cap.text.strip(), first.runs[0].style, first.size))
                first.bbox.x0 = cap.bbox.x0
                out[-1] = p
                continue
        out.append(p)
    return out


def _measure(p: Paragraph) -> None:
    """Size, base style, alignment, leading and the tagged text of a paragraph."""
    weights: dict[tuple[Style, float], int] = {}
    for ln in p.lines:
        for r in ln.runs:
            key = (r.style, round(r.size, 1))
            weights[key] = weights.get(key, 0) + len(r.text.strip())
    (p.base, p.size) = max(weights, key=lambda k: weights[k])
    boxes = [ln.bbox for ln in p.lines]
    p.box = pymupdf.Rect(boxes[0])
    for b in boxes[1:]:
        p.box |= b
    if len(p.lines) > 1:
        pitch = statistics.median(
            b.baseline - a.baseline for a, b in zip(p.lines, p.lines[1:], strict=False)
        )
        p.leading = min(max(pitch / p.size, 0.95), 2.2)
        body = p.lines[1:]
        x0 = statistics.median(ln.bbox.x0 for ln in body)
        p.indent = p.lines[0].bbox.x0 - x0 if abs(p.lines[0].bbox.x0 - x0) > 0.3 * p.size else 0
        tol = 0.4 * p.size
        lefts = max(ln.bbox.x0 for ln in body) - min(ln.bbox.x0 for ln in body) < tol
        full = p.lines[:-1]
        rights = max(ln.bbox.x1 for ln in full) - min(ln.bbox.x1 for ln in full) < tol / 2
        mids = [(ln.bbox.x0 + ln.bbox.x1) / 2 for ln in p.lines]
        ends = [ln.bbox.x1 for ln in p.lines]
        same_left = lefts and (len(p.lines) > 2 or not p.indent)
        if max(mids) - min(mids) < tol and not (same_left and rights):
            p.align, p.indent = "center", 0
        elif max(ends) - min(ends) < tol / 2 and not same_left:
            p.align, p.indent = "right", 0
        elif lefts and rights and len(p.lines) >= 4:
            p.align = "justify"

    numbers: dict[Style, int] = {}
    parts: list[tuple[int, str]] = []
    for i, ln in enumerate(p.lines):
        text_runs = [(r.text, r) for r in ln.runs]
        if i:
            tail = parts[-1][1] if parts else ""
            head = ln.text.lstrip()
            if re.search(r"[^\W\d_][-\u2010]$", tail) and head[:1].islower():
                parts[-1] = (parts[-1][0], tail[:-1])  # a word broken over two lines
            elif tail and not tail.endswith(" "):
                parts[-1] = (parts[-1][0], tail + " ")
            text_runs[0] = (text_runs[0][0].lstrip(), text_runs[0][1])
        for text, r in text_runs:
            text = text.replace("\u00ad", "").replace("\u00a0", " ")
            ratio = round(r.size / p.size, 1)
            style = replace(r.style, ratio=ratio if abs(ratio - 1) > 0.12 else 1.0)
            if r.spot and r.size < 0.85 * p.size:  # raised and lowered marks: x², H₂O
                rise = ln.baseline - r.spot[2]
                if rise > 0.12 * p.size:
                    style = replace(style, shift="super")
                elif rise < -0.06 * p.size:
                    style = replace(style, shift="sub")
            n = 0
            if style != p.base and text.strip():
                n = numbers.setdefault(style, len(numbers) + 1)
            elif not text.strip() and parts:
                n = parts[-1][0]
            if parts and parts[-1][0] == n:
                parts[-1] = (n, parts[-1][1] + text)
            else:
                parts.append((n, text))
    p.styles = {n: s for s, n in numbers.items()}
    out = []
    for n, text in parts:
        body = re.sub(r"\s+", " ", text)
        if n:
            lead = " " if body.startswith(" ") else ""
            trail = " " if body.endswith(" ") and body.strip() else ""
            out.append(f"{lead}<t{n}>{escape(body.strip())}</t{n}>{trail}")
        else:
            out.append(escape(body))
    p.tagged = re.sub(r" {2,}", " ", "".join(out)).strip()


def _is_content(p: Paragraph) -> bool:
    """Skip numbers, code listings and formulas."""
    if not translatable(p.tagged):
        return False
    chars = sum(len(r.text) for ln in p.lines for r in ln.runs) or 1
    if any(ln.formula for ln in p.lines):
        return False
    math = sum(len(r.text) for ln in p.lines for r in ln.runs if _MATH_FONT.search(r.font))
    mono = sum(len(r.text) for ln in p.lines for r in ln.runs if r.style.family == "mono")
    if len(p.lines) == 1 and "=" in p.text and math / chars > 0.1:
        return False  # a displayed equation
    return math / chars < 0.4 and not (mono / chars > 0.9 and len(p.lines) > 1)


def _overlap(a0: float, a1: float, b0: float, b1: float) -> bool:
    return min(a1, b1) - max(a0, b0) > 0.5


def find_room(
    p: Paragraph,
    others: list[pymupdf.Rect],
    g: PageGraphics,
    page: pymupdf.Rect,
    content: pymupdf.Rect,
) -> pymupdf.Rect:
    """How far the paragraph may grow without touching anything else."""
    box = p.box
    pad = 0.35 * p.size
    right = max(content.x1, box.x1)
    left = min(content.x0, box.x0)
    down = max(min(page.y1 - 0.03 * page.height, max(content.y1, box.y1) + p.size), box.y1)
    # Text lines overlap a little vertically by nature: shrink before testing.
    y0, y1 = box.y0 + 0.2 * p.size, box.y1 - 0.2 * p.size
    for r in [*others, *g.images, *g.vrules, *g.marks]:
        if _overlap(y0, y1, r.y0, r.y1):
            if r.x0 >= box.x1 - 1:
                right = min(right, r.x0 - pad)
            if r.x1 <= box.x0 + 1:
                left = max(left, r.x1 + pad)
    cell = g.container(box)
    if cell:
        inset = max(min(box.x0 - cell.x0, 0.6 * p.size), 1)
        right, left = min(right, cell.x1 - inset), max(left, cell.x0 + inset)
        down = min(down, cell.y1)
    right, left = max(right, box.x1), min(left, box.x0)
    if len(p.lines) > 1:  # keep the column; only headings and labels may widen
        if p.align in ("left", "justify"):
            right = box.x1
        left = box.x0 if p.align != "right" else left
    if p.align == "center":
        half = min((box.x0 + box.x1) / 2 - left, right - (box.x0 + box.x1) / 2)
        mid = (box.x0 + box.x1) / 2
        half = max(half, box.width / 2)
        x0, x1 = mid - half, mid + half
    elif p.align == "right":
        x0, x1 = left, box.x1
    else:
        x0, x1 = box.x0, right
    for r in [*others, *g.images, *[h for h in g.hrules if h not in g.underlines], *g.boxes]:
        if r.y0 >= box.y1 - 0.45 * p.size and _overlap(x0, x1, r.x0, r.x1):
            down = min(down, r.y0 - 0.35 * p.size)
    return pymupdf.Rect(x0, box.y0, x1, max(down, box.y1))


def _guess_single_line_alignment(p: Paragraph, g: PageGraphics, content: pymupdf.Rect) -> None:
    """One-line titles and button labels: centered if they sit in the middle of their frame."""
    frame = g.container(p.box) or content
    left, right = p.box.x0 - frame.x0, frame.x1 - p.box.x1
    if left > 1.5 * p.size and abs(left - right) < 0.6 * p.size:
        p.align = "center"
    elif frame is not content and right < 1.2 * p.size and left > 3 * p.size:
        p.align = "right"
    elif frame is content and right < 1 and left > 0.5 * frame.width:
        p.align = "right"


def page_paragraphs(page: pymupdf.Page) -> tuple[list[Paragraph], PageGraphics, list[dict]]:
    """Every translatable paragraph of an unrotated text page, measured and ready to set."""
    links = page.get_links()
    g = PageGraphics(page)
    lines = read_lines(page, g, links)
    paragraphs = group_paragraphs(lines, g)
    for p in paragraphs:
        _measure(p)
    if not paragraphs:
        return [], g, links
    content = pymupdf.Rect(paragraphs[0].box)
    for p in paragraphs[1:]:
        content |= p.box
    for p in paragraphs:
        if len(p.lines) == 1 and p.lines[0].cells == 1 and not p.lines[0].item:
            _guess_single_line_alignment(p, g, content)
    keep = []
    for p in paragraphs:
        if not _is_content(p):
            continue
        others = [q.box for q in paragraphs if q is not p]
        p.room = find_room(p, others, g, page.rect, content)
        keep.append(p)
    return keep, g, links

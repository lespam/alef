"""Reflowable formats (TXT, Markdown, HTML, DOCX) → virtual pages of zones.

Uses only the standard library so these imports work without optional extras.
Virtual pages have ``width == height == 0`` and zones carry no boxes; the frontend
shows them in the Reflowed Reader View.
"""

from __future__ import annotations

import re
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree as ET

from app.models import ZoneKind
from app.services.layout import PageLayout, RawZone, tokenize_plain

ZONES_PER_VIRTUAL_PAGE = 40

Block = tuple[ZoneKind, str, int | None]  # kind, text, heading level


def paginate(blocks: list[Block]) -> list[PageLayout]:
    pages: list[PageLayout] = []
    current: list[RawZone] = []

    def flush() -> None:
        if current:
            pages.append(PageLayout(width=0, height=0, zones=list(current)))
            current.clear()

    for kind, text, level in blocks:
        words = tokenize_plain(text)
        if not words:
            continue
        # Start a new virtual page at top-level headings once the page has content.
        if kind == ZoneKind.HEADING and (level or 1) <= 1 and current:
            flush()
        current.append(RawZone(kind=kind, bbox=None, words=words, heading_level=level))
        if len(current) >= ZONES_PER_VIRTUAL_PAGE:
            flush()
    flush()
    return pages or [PageLayout(width=0, height=0)]


# --------------------------------------------------------------------- plain/markdown

_MD_HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
_MD_LIST = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+(.*)$")
_MD_INLINE = [
    (re.compile(r"!\[([^\]]*)\]\([^)]*\)"), r"\1"),  # images -> alt text
    (re.compile(r"\[([^\]]+)\]\([^)]*\)"), r"\1"),  # links -> label
    (re.compile(r"(\*\*|__)(.+?)\1"), r"\2"),
    (re.compile(r"(\*|_)(.+?)\1"), r"\2"),
    (re.compile(r"`([^`]+)`"), r"\1"),
]


def _md_inline(text: str) -> str:
    for pattern, repl in _MD_INLINE:
        text = pattern.sub(repl, text)
    return text


def markdown_blocks(text: str) -> list[Block]:
    blocks: list[Block] = []
    para: list[str] = []
    in_code = False
    code: list[str] = []

    def flush_para() -> None:
        if para:
            blocks.append((ZoneKind.PARAGRAPH, _md_inline(" ".join(para)), None))
            para.clear()

    lines = text.splitlines()
    if lines and lines[0].strip() == "---":  # YAML frontmatter
        end = next((i for i, ln in enumerate(lines[1:], 1) if ln.strip() == "---"), None)
        if end:
            lines = lines[end + 1 :]
    for line in lines:
        if line.strip().startswith("```"):
            if in_code:
                blocks.append((ZoneKind.CODE, "\n".join(code), None))
                code.clear()
            else:
                flush_para()
            in_code = not in_code
            continue
        if in_code:
            code.append(line)
            continue
        if not line.strip():
            flush_para()
            continue
        if m := _MD_HEADING.match(line):
            flush_para()
            blocks.append((ZoneKind.HEADING, _md_inline(m.group(2)), len(m.group(1))))
        elif m := _MD_LIST.match(line):
            flush_para()
            blocks.append((ZoneKind.LIST_ITEM, _md_inline(m.group(1)), None))
        else:
            para.append(line.strip().lstrip(">").strip())
    flush_para()
    return blocks


def plain_blocks(text: str) -> list[Block]:
    return [
        (ZoneKind.PARAGRAPH, " ".join(p.split()), None)
        for p in re.split(r"\n\s*\n", text)
        if p.strip()
    ]


# ------------------------------------------------------------------------------ html


class _HTMLBlocks(HTMLParser):
    BLOCK = {"p", "li", "pre", "blockquote", "figcaption", "td", "th", "dd", "dt"}
    HEADINGS = {f"h{i}": i for i in range(1, 7)}
    SKIP = {"script", "style", "noscript", "nav", "footer", "header", "aside", "form", "svg"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.blocks: list[Block] = []
        self.title: str | None = None
        self._buf: list[str] = []
        self._kind: ZoneKind = ZoneKind.PARAGRAPH
        self._level: int | None = None
        self._skip = 0
        self._in_title = False

    def _flush(self) -> None:
        text = " ".join("".join(self._buf).split())
        if text:
            self.blocks.append((self._kind, text, self._level))
        self._buf = []
        self._kind, self._level = ZoneKind.PARAGRAPH, None

    def handle_starttag(self, tag: str, attrs) -> None:
        if tag in self.SKIP:
            self._skip += 1
        elif tag == "title":
            self._in_title = True
        elif tag in self.HEADINGS or tag in self.BLOCK or tag in {"div", "section", "br"}:
            self._flush()
            if tag in self.HEADINGS:
                self._kind, self._level = ZoneKind.HEADING, self.HEADINGS[tag]
            elif tag == "li":
                self._kind = ZoneKind.LIST_ITEM
            elif tag == "pre":
                self._kind = ZoneKind.CODE

    def handle_endtag(self, tag: str) -> None:
        if tag in self.SKIP:
            self._skip = max(self._skip - 1, 0)
        elif tag == "title":
            self._in_title = False
        elif tag in self.HEADINGS or tag in self.BLOCK or tag in {"div", "section"}:
            self._flush()

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title = (self.title or "") + data.strip()
        elif not self._skip:
            self._buf.append(data)

    def close(self) -> None:
        super().close()
        self._flush()


def html_blocks(text: str) -> tuple[list[Block], str | None]:
    parser = _HTMLBlocks()
    parser.feed(text)
    parser.close()
    return parser.blocks, parser.title


# ------------------------------------------------------------------------------ docx

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def docx_blocks(path: Path) -> tuple[list[Block], str | None]:
    with zipfile.ZipFile(path) as zf:
        root = ET.fromstring(zf.read("word/document.xml"))
        title = None
        if "docProps/core.xml" in zf.namelist():
            core = ET.fromstring(zf.read("docProps/core.xml"))
            el = core.find("{http://purl.org/dc/elements/1.1/}title")
            title = el.text if el is not None and el.text else None
    blocks: list[Block] = []
    for p in root.iter(f"{_W}p"):
        text = "".join(t.text or "" for t in p.iter(f"{_W}t")).strip()
        if not text:
            continue
        style_el = p.find(f"{_W}pPr/{_W}pStyle")
        style = (style_el.get(f"{_W}val") or "") if style_el is not None else ""
        kind, level = ZoneKind.PARAGRAPH, None
        if m := re.match(r"(?i)heading\s?(\d)", style):
            kind, level = ZoneKind.HEADING, int(m.group(1))
        elif style.lower() == "title":
            kind, level = ZoneKind.HEADING, 1
        elif p.find(f"{_W}pPr/{_W}numPr") is not None or "list" in style.lower():
            kind = ZoneKind.LIST_ITEM
        blocks.append((kind, text, level))
    return blocks, title

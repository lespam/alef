"""Word, HTML, Markdown and text → the same file in another language.

Files are edited in place as text (only the words change), so styles, tables, pictures and
anything we don't understand survive byte for byte. Each ``*_plan`` returns the segments and
a function that writes the translated file once the segments are filled in.
"""

from __future__ import annotations

import html
import io
import re
import zipfile
from collections.abc import Callable
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape as xml_escape

from app.models import SourceType
from app.services.translation.segments import (
    Segment,
    escape,
    parse_tagged,
    strip_tags,
    translatable,
)

Plan = tuple[list[Segment], Callable[[], bytes]]


class _Segments:
    def __init__(self) -> None:
        self.items: list[Segment] = []

    def add(self, text: str) -> Segment | None:
        if not translatable(text):
            return None
        self.items.append(Segment(len(self.items), text))
        return self.items[-1]


def _edges(text: str) -> tuple[str, str, str]:
    """(leading blanks, text, trailing blanks): blanks around a segment are never sent."""
    core = text.strip()
    if not core:
        return text, "", ""
    start = text.index(core)
    return text[:start], core, text[start + len(core) :]


# ------------------------------------------------------------------------------- Word

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_WT = re.compile(r"<w:t(?:\s[^>]*)?(?:/>|>(.*?)</w:t>)", re.S)
_PARTS = re.compile(r"word/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$")


def _paragraph_runs(p: ET.Element, index: dict[ET.Element, int]) -> list[list[tuple[str, int]]]:
    """Text nodes of one paragraph as (formatting key, w:t number), split at tabs and breaks."""
    groups: list[list[tuple[str, int]]] = [[]]

    def walk(node: ET.Element, link: str) -> None:
        for child in node:
            if child.tag == f"{_W}p":
                continue  # text boxes hold their own paragraphs
            if child.tag == f"{_W}r":
                props = child.find(f"{_W}rPr")
                key = link + (_format_key(props) if props is not None else "")
                for leaf in child:
                    if leaf.tag == f"{_W}t":
                        groups[-1].append((key, index[leaf]))
                    elif leaf.tag in (f"{_W}tab", f"{_W}br", f"{_W}cr"):
                        groups.append([])
                    else:
                        walk(leaf, link)
            elif child.tag == f"{_W}hyperlink":
                walk(child, f"link{id(child)}")
            elif child.tag != f"{_W}del":
                walk(child, link)

    walk(p, "")
    return [g for g in groups if g]


def _format_key(props: ET.Element) -> str:
    skip = {f"{_W}lang", f"{_W}noProof", f"{_W}proofErr"}
    return "".join(ET.tostring(c, encoding="unicode") for c in props if c.tag not in skip)


def docx_plan(data: bytes) -> Plan:
    source = zipfile.ZipFile(io.BytesIO(data))
    segs = _Segments()
    parts: dict[str, tuple[str, list[str], list[tuple[Segment, list[list[int]], str, str]]]] = {}
    for name in source.namelist():
        if not _PARTS.search(name):
            continue
        xml = source.read(name).decode("utf-8")
        root = ET.fromstring(xml)
        nodes = list(root.iter(f"{_W}t"))
        texts = [html.unescape(m.group(1) or "") for m in _WT.finditer(xml)]
        if len(nodes) != len(texts):  # an unusual namespace prefix: leave this part alone
            continue
        index = {n: i for i, n in enumerate(nodes)}
        jobs = []
        for p in root.iter(f"{_W}p"):
            for group in _paragraph_runs(p, index):
                merged: list[tuple[str, list[int]]] = []
                for key, i in group:
                    if merged and (merged[-1][0] == key or not texts[i].strip()):
                        merged[-1][1].append(i)
                    else:
                        merged.append((key, [i]))
                bodies = ["".join(texts[i] for i in ids) for _, ids in merged]
                base = max(range(len(bodies)), key=lambda k: len(bodies[k]))
                tagged, slots = "", [merged[base][1]]
                for k, body in enumerate(bodies):
                    if merged[k][0] == merged[base][0]:
                        tagged += escape(body)
                        if k != base:
                            slots[0] = sorted(slots[0] + merged[k][1])
                    else:
                        slots.append(merged[k][1])
                        a, core, b = _edges(body)
                        n = len(slots) - 1
                        tagged += f"{a}<t{n}>{escape(core)}</t{n}>{b}" if core else body
                lead, core, trail = _edges(tagged)
                if seg := segs.add(core):
                    order = [i for _, i in group]
                    jobs.append((seg, [order, *slots], lead, trail))
        parts[name] = (xml, texts, jobs)

    def write() -> bytes:
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
            for info in source.infolist():
                raw = source.read(info.filename)
                if info.filename in parts:
                    raw = _fill_part(*parts[info.filename]).encode("utf-8")
                target.writestr(info, raw)
        return out.getvalue()

    return segs.items, write


def _fill_part(xml: str, texts: list[str], jobs: list) -> str:
    new = list(texts)
    for seg, (order, *slots), lead, trail in jobs:
        if not seg.translation:
            continue
        pieces = parse_tagged(seg.translation) or [(0, strip_tags(seg.translation))]
        pieces = [(n if n < len(slots) else 0, t) for n, t in pieces]
        pieces[0] = (pieces[0][0], lead + pieces[0][1])
        pieces[-1] = (pieces[-1][0], pieces[-1][1] + trail)
        for i in order:
            new[i] = ""
        # Runs stay where they are in the file, so a piece can only use a run that comes
        # after the previous one; words that can't find one join the previous run.
        last = -1
        for n, text in pieces:
            later = [i for i in slots[n] if i > last]
            if later:
                last = later[0]
            elif last < 0:
                last = order[0]
            new[last] += text
    count = iter(range(len(new)))

    def put(m: re.Match) -> str:
        i = next(count)
        if new[i] == texts[i]:
            return m.group(0)
        return f'<w:t xml:space="preserve">{xml_escape(new[i])}</w:t>'

    return _WT.sub(put, xml)


# ------------------------------------------------------------------------------- HTML

_TOKEN = re.compile(r"<!--.*?-->|<!\[CDATA\[.*?\]\]>|<[^>]+>|[^<]+|<", re.S)
_INLINE = {
    "a", "abbr", "b", "big", "cite", "del", "dfn", "em", "font", "i", "ins", "label", "mark",
    "q", "s", "small", "span", "strong", "sub", "sup", "time", "u",
}  # fmt: skip
_RAW = {"script", "style", "pre", "code", "textarea", "svg", "math", "kbd", "samp", "noscript"}


def _tag_name(token: str) -> str:
    m = re.match(r"</?\s*([A-Za-z][\w-]*)", token)
    return m.group(1).lower() if m else ""


def _wraps(tokens: list[str]) -> bool:
    """True if the first token opens a tag that only closes at the last token."""
    name = _tag_name(tokens[0])
    if not name or tokens[0].startswith("</") or not tokens[-1].startswith("</"):
        return False
    depth = 0
    for i, tok in enumerate(tokens):
        if _tag_name(tok):
            depth += -1 if tok.startswith("</") else 1
            if depth == 0:
                return i == len(tokens) - 1 and _tag_name(tok) == name
    return False


def _tag_inline(tokens: list[str]) -> tuple[str, dict[int, tuple[str, str]]] | None:
    """Inline HTML → numbered tags. ``<b><a>x</a></b>`` becomes one tag; None if unbalanced."""
    body = ""
    tags: dict[int, tuple[str, str]] = {}
    stack: list[tuple[str, int, bool]] = []  # name, tag number, folded into the outer tag
    for tok in tokens:
        name = _tag_name(tok)
        if not name:
            body += escape(html.unescape(tok))
        elif tok.startswith("</"):
            if not stack or stack[-1][0] != name:
                return None
            _, n, folded = stack.pop()
            if not stack:
                tags[n] = (tags[n][0], tags[n][1] + tok)
                body += f"</t{n}>"
            elif folded:
                tags[n] = (tags[n][0], tags[n][1] + tok)
        elif not stack:
            n = len(tags) + 1
            tags[n] = (tok, "")
            body += f"<t{n}>"
            stack.append((name, n, False))
        else:
            n = stack[0][1]
            folded = body.endswith(f"<t{n}>")
            if folded:
                tags[n] = (tags[n][0] + tok, tags[n][1])
            stack.append((name, n, folded))
    return None if stack else (body, tags)


def html_plan(data: bytes, language: str) -> Plan:
    text = data.decode("utf-8", errors="replace")
    segs = _Segments()
    out: list[str | tuple[Segment, dict[int, tuple[str, str]], str, str]] = []
    run: list[str] = []  # raw tokens of the current run of inline content
    raw_depth: list[str] = []

    def add(body: str, tags: dict[int, tuple[str, str]], original: str) -> None:
        lead, core, trail = _edges(re.sub(r"\s+", " ", body))
        seg = segs.add(core)
        out.append((seg, tags, lead, trail) if seg else original)

    def flush() -> None:
        tokens = run[:]
        run.clear()
        tail: list[str] = []
        # Tags around the whole run are not part of the sentence: copy them as they are.
        while len(tokens) > 2 and _wraps(tokens):
            out.append(tokens.pop(0))
            tail.insert(0, tokens.pop())
        if tokens:
            if (tagged := _tag_inline(tokens)) is not None:
                add(*tagged, "".join(tokens))
            else:  # tags that open or close elsewhere: translate piece by piece
                for tok in tokens:
                    if tok.startswith("<") and tok != "<":
                        out.append(tok)
                    else:
                        add(escape(html.unescape(tok)), {}, tok)
        out.extend(tail)

    for tok in _TOKEN.findall(text):
        name = _tag_name(tok)
        if raw_depth:
            if name in _RAW and tok.startswith("</") and raw_depth[-1] == name:
                raw_depth.pop()
            out.append(tok)
        elif name in _RAW and not tok.endswith("/>") and not tok.startswith("</"):
            flush()
            raw_depth.append(name)
            out.append(tok)
        elif name in _INLINE or not tok.startswith("<") or tok == "<":
            run.append(tok)
        else:
            flush()
            if name == "html" and not tok.startswith("</"):
                tok = re.sub(r"""\slang=("[^"]*"|'[^']*'|\S+?(?=[\s>]))""", "", tok)
                tok = tok[:-1] + f' lang="{language}">'
            out.append(tok)
    flush()

    def write() -> bytes:
        done = []
        for item in out:
            if isinstance(item, str):
                done.append(item)
                continue
            seg, tags, lead, trail = item
            pieces = parse_tagged(seg.translation or seg.text) or []
            body = "".join(
                f"{tags[n][0]}{html.escape(t, quote=False)}{tags[n][1]}"
                if n in tags
                else html.escape(t, quote=False)
                for n, t in pieces
            )
            done.append(lead + body + trail)
        return "".join(done).encode("utf-8")

    return segs.items, write


# --------------------------------------------------------------------- Markdown and text

_MD_PREFIX = re.compile(r"^(\s*(?:>\s?)*\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?)")
_MD_KEEP = re.compile(r"(`[^`]+`|(?<=\]\()[^)\s]+|https?://\S+)")
_MD_RULE = re.compile(r"^[\s|:\-*_=]+$")


def _protect(text: str) -> tuple[str, list[str]]:
    """Code and link targets become ⟦n⟧ marks, which models copy unchanged."""
    kept: list[str] = []

    def hide(m: re.Match) -> str:
        kept.append(m.group(0))
        return f"⟦{len(kept) - 1}⟧"

    return _MD_KEEP.sub(hide, text), kept


def _reveal(text: str, kept: list[str]) -> str | None:
    if sorted(re.findall(r"⟦(\d+)⟧", text)) != sorted(str(i) for i in range(len(kept))):
        return None
    return re.sub(r"⟦(\d+)⟧", lambda m: kept[int(m.group(1))], text)


def text_plan(data: bytes, markdown: bool) -> Plan:
    lines = data.decode("utf-8", errors="replace").splitlines()
    segs = _Segments()
    out: list[str | tuple[str, str, Segment, list[str], str]] = []
    para: list[str] = []

    def add(prefix: str, body: str, suffix: str = "\n") -> None:
        hidden, kept = _protect(body) if markdown else (body, [])
        seg = segs.add(escape(hidden))
        out.append((prefix, body, seg, kept, suffix) if seg else prefix + body + suffix)

    def flush() -> None:
        if not para:
            return
        # Hard-wrapped prose is one paragraph; short lines (verse, addresses) stay lines.
        if len(para) > 1 and sum(map(len, para[:-1])) / (len(para) - 1) > 55:
            add("", " ".join(s.strip() for s in para))
        else:
            for s in para:
                lead, core, _ = _edges(s)
                add(lead, core, "  \n" if markdown and s.endswith("  ") else "\n")
        para.clear()

    i, fence = 0, False
    if markdown and lines and lines[0].strip() == "---":
        end = next((k for k, s in enumerate(lines[1:], 1) if s.strip() == "---"), 0)
        out += [s + "\n" for s in lines[: end + 1]] if end else []
        i = end + 1 if end else 0
    for line in lines[i:]:
        if markdown and line.strip().startswith(("```", "~~~")):
            flush()
            fence = not fence
            out.append(line + "\n")
        elif fence or not line.strip() or (markdown and _MD_RULE.match(line)):
            flush()
            out.append(line + "\n")
        elif markdown and line.strip().startswith("|"):
            flush()
            cells = re.split(r"(?<!\\)\|", line)
            for k, cell in enumerate(cells):
                lead, core, trail = _edges(cell)
                add(lead, core, trail + ("|" if k < len(cells) - 1 else "\n"))
        elif markdown and (prefix := _MD_PREFIX.match(line).group(1)).strip():  # type: ignore[union-attr]
            flush()
            add(prefix, line[len(prefix) :])
        else:
            para.append(line)
    flush()

    def write() -> bytes:
        done = []
        for item in out:
            if isinstance(item, str):
                done.append(item)
                continue
            prefix, body, seg, kept, suffix = item
            new = _reveal(strip_tags(seg.translation), kept) if seg.translation else None
            done.append(prefix + (new or body) + suffix)
        return "".join(done).encode("utf-8")

    return segs.items, write


def plan(source_type: SourceType, data: bytes, language: str) -> Plan:
    if source_type == SourceType.DOCX:
        return docx_plan(data)
    if source_type in (SourceType.HTML, SourceType.WEB_CLIP):
        return html_plan(data, language)
    return text_plan(data, markdown=source_type == SourceType.MARKDOWN)

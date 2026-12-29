"""Translation units shared by every format, inline-style tags and language detection.

A segment's text may carry numbered inline tags, ``<t1>bold words</t1>``: the format module
knows what each number means (a bold span, a link…). Models keep such tags reliably;
:func:`parse_tagged` checks them and falls back to plain text when they come back broken.
"""

from __future__ import annotations

import html
import re
from collections import Counter
from dataclasses import dataclass

# Document translation targets. To add one, check that MuPDF's built-in fonts shape it.
TARGETS: dict[str, str] = {
    "es": "Spanish",
    "en": "English",
    "fr": "French",
    "de": "German",
    "hi": "Hindi",
}
_TAG = re.compile(r"<(/?)t(\d+)>")
_URL = re.compile(r"(?:https?://|www\.)\S+|\S+@\S+\.\S+")


@dataclass
class Segment:
    id: int
    text: str
    translation: str | None = None


def escape(text: str) -> str:
    """Only our own tags may look like tags inside a segment."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def unescape(text: str) -> str:
    return html.unescape(text)


def strip_tags(text: str) -> str:
    return unescape(_TAG.sub("", text))


def parse_tagged(text: str) -> list[tuple[int, str]] | None:
    """``"a <t1>b</t1>"`` → ``[(0, "a "), (1, "b")]``; None if tags are unbalanced or nested."""
    out: list[tuple[int, str]] = []
    pos, open_tag = 0, 0
    for m in _TAG.finditer(text):
        if m.start() > pos:
            out.append((open_tag, unescape(text[pos : m.start()])))
        n = int(m.group(2))
        if m.group(1):
            if n != open_tag:
                return None
            open_tag = 0
        else:
            if open_tag:
                return None
            open_tag = n
        pos = m.end()
    if open_tag:
        return None
    if pos < len(text):
        out.append((0, unescape(text[pos:])))
    return out


def tag_numbers(text: str) -> set[int]:
    return {int(m.group(2)) for m in _TAG.finditer(text)}


def translatable(text: str) -> bool:
    """False for numbers, symbols, bare links and single letters: they stay as they are."""
    plain = _URL.sub(" ", strip_tags(text))
    return bool(re.search(r"[^\W\d_]{2,}|[\u0900-\u097f]{2,}", plain))


_STOP = {
    "en": "the of and to in is that for it with as was on are be this by from or which have not",
    "es": "el la de que y en los del se las por un para con una su al lo como más pero sus",
    "fr": "le la les de des et est un une du que en qui dans pour sur pas au avec ce il sont",
    "de": "der die das und ist von den mit zu ein eine nicht auf für im dem des sich auch als",
    "pt": "o a os as de que e do da em um uma para com não por mais dos como mas foi ao",
    "it": "il di che la e un una per non sono del con si da come le dei nel alla più gli",
}
_STOPSETS = {k: set(v.split()) for k, v in _STOP.items()}


def detect_language(text: str) -> str | None:
    """Tiny detector for the languages we translate between; None when unsure."""
    sample = text[:20000]
    letters = [c for c in sample if c.isalpha()]
    if len(letters) < 20:
        return None
    if sum("\u0900" <= c <= "\u097f" for c in letters) > len(letters) * 0.4:
        return "hi"
    words = Counter(re.findall(r"[^\W\d_]+", sample.lower()))
    total = sum(words.values())
    scores = sorted(
        ((sum(words[w] for w in stop), lang) for lang, stop in _STOPSETS.items()), reverse=True
    )
    (best, lang), (second, _) = scores[0], scores[1]
    if best < 3 or best / total < 0.08 or best < second * 1.15:
        return None
    return lang

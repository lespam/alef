"""Offline word prediction and talking spell-check helpers.

Prediction ranks candidates from three local sources:
1. bigrams learned from the writer's own draft (what they tend to write next),
2. topic words (mind-map labels/notes), boosted so subject vocabulary surfaces early,
3. a general frequency list (``wordfreq``, ``reference`` extra) for the language.

Gemini (opt-in) can add context-aware next words; failures are ignored.
"""

from __future__ import annotations

import re
from collections import Counter
from functools import lru_cache
from typing import Any

WORD_RE = re.compile(r"[^\W\d_][\w'’-]*", re.UNICODE)
_SENT_END = re.compile(r"[.!?¡¿]\s*$")


@lru_cache(maxsize=8)
def _freq_list(lang: str) -> tuple[str, ...]:
    try:
        from wordfreq import top_n_list
    except ImportError:
        return ()
    try:
        words = top_n_list(lang, 50000)
    except LookupError:
        return ()
    return tuple(w for w in words if WORD_RE.fullmatch(w))


@lru_cache(maxsize=8)
def _freq_rank(lang: str) -> dict[str, int]:
    return {w: i for i, w in enumerate(_freq_list(lang))}


def frequency_available(lang: str) -> bool:
    return bool(_freq_list(lang[:2]))


def _split(text: str) -> tuple[list[str], str]:
    """Return (previous words, partial word being typed or "")."""
    words = WORD_RE.findall(text)
    if text and not text[-1].isspace() and words and text.rstrip().endswith(words[-1]):
        return [w.lower() for w in words[:-1]], words[-1]
    return [w.lower() for w in words], ""


def _match_case(word: str, partial: str, sentence_start: bool) -> str:
    if partial[:1].isupper() or (sentence_start and not partial):
        return word[:1].upper() + word[1:]
    return word


def predict(
    text: str,
    language: str = "en",
    topic_words: list[str] | None = None,
    user_text: str = "",
    limit: int = 6,
) -> list[dict[str, Any]]:
    """Candidates for the word being typed (or the next word after a space)."""
    lang = (language or "en")[:2].lower()
    prev, partial = _split(text)
    p = partial.lower()
    sentence_start = not prev or bool(_SENT_END.search(text[: len(text) - len(partial)]))

    own = [w.lower() for w in WORD_RE.findall(user_text)]
    bigrams = Counter(zip(own, own[1:], strict=False))
    own_counts = Counter(own)
    topics = {w.lower(): w for w in (topic_words or [])}
    rank = _freq_rank(lang)
    last = prev[-1] if prev else None

    scores: dict[str, float] = {}
    sources: dict[str, str] = {}

    def add(word: str, score: float, source: str) -> None:
        lw = word.lower()
        if p and (not lw.startswith(p) or lw == p):
            return
        if score > scores.get(lw, -1):
            scores[lw] = score
            sources[lw] = source

    if last:
        for (a, b), n in bigrams.items():
            if a == last:
                add(b, 10 + n * 3, "your writing")
    for lw, orig in topics.items():
        add(orig, 8 + (2 if lw in own_counts else 0), "topic")
    if p:
        for w, n in own_counts.items():
            if len(w) > 2:
                add(w, 6 + min(n, 4), "your writing")
        for i, w in enumerate(_freq_list(lang)):
            if w.startswith(p) and w != p:
                add(w, 5 - i / 10000, "dictionary")
                if sum(1 for k in scores if k.startswith(p)) >= limit * 4:
                    break
    else:
        for i, w in enumerate(_freq_list(lang)[:200]):
            add(w, 2 - i / 1000, "common")

    # Frequency breaks ties inside a source.
    ordered = sorted(scores, key=lambda w: (-scores[w], rank.get(w, 10**6)))
    out = []
    for w in ordered[:limit]:
        display = topics.get(w, w)
        out.append({"word": _match_case(display, partial, sentence_start), "source": sources[w]})
    return out


_CLOUD_SCHEMA = {
    "type": "object",
    "properties": {"words": {"type": "array", "items": {"type": "string"}}},
    "required": ["words"],
}


def cloud_predict(text: str, language: str, limit: int) -> list[str]:
    from app.services import gemini_text

    _, partial = _split(text)
    task = (
        f"complete the partly typed word '{partial}'"
        if partial
        else "predict the most likely next word"
    )
    prompt = (
        f"You help a student with dyslexia write in language '{language}'. Given the text "
        f"below, {task}. Return up to {limit} single words, most likely first, no "
        f"punctuation.\n\nTEXT:\n{text[-1500:]}"
    )
    data = gemini_text.generate_json(prompt, _CLOUD_SCHEMA)
    words = [str(w).strip() for w in data.get("words", []) if str(w).strip()]
    if partial:
        words = [w for w in words if w.lower().startswith(partial.lower())]
    return [w for w in words if WORD_RE.fullmatch(w)][:limit]


# ----------------------------------------------------------------- spelling

SPELL_LANGS = {"en", "es", "fr", "pt", "de", "it", "nl", "ru", "ar", "eu", "lv", "fa"}


@lru_cache(maxsize=8)
def _checker(lang: str):
    from spellchecker import SpellChecker

    return SpellChecker(language=lang)


def spellcheck(
    text: str, language: str = "en", ignore: list[str] | None = None, max_suggestions: int = 5
) -> dict[str, Any]:
    """Return ``{available, issues: [{start, end, word, kind, suggestions}]}``.

    ``kind`` is ``spelling`` or ``repeated`` (same word twice in a row).
    Words with capitals inside (acronyms, names like "McDonald") and words in ``ignore``
    are skipped. Suggestions are ordered by how common the word is.
    """
    lang = (language or "en")[:2].lower()
    issues: list[dict[str, Any]] = []
    skip = {w.lower() for w in (ignore or [])}
    matches = list(WORD_RE.finditer(text))

    prev = None
    for m in matches:
        w = m.group(0)
        if prev is not None and w.lower() == prev.group(0).lower() and len(w) > 1:
            gap = text[prev.end() : m.start()]
            if gap.strip() == "":
                issues.append(
                    {
                        "start": prev.start(),
                        "end": m.end(),
                        "word": text[prev.start() : m.end()],
                        "kind": "repeated",
                        "suggestions": [w],
                    }
                )
        prev = m

    try:
        sc = _checker(lang) if lang in SPELL_LANGS else None
    except (ImportError, ValueError):
        sc = None
    if sc is None:
        return {"available": False, "issues": issues}

    candidates = {}
    for m in matches:
        w = m.group(0).strip("'’-")
        lw = w.lower().replace("’", "'")
        if len(w) < 2 or lw in skip or any(c.isupper() for c in w[1:]):
            continue
        candidates.setdefault(lw, []).append(m)
    unknown = sc.unknown(list(candidates))
    for lw in unknown:
        sugg = sorted(sc.candidates(lw) or [], key=lambda s: -sc.word_usage_frequency(s))
        sugg = [s for s in sugg if s != lw][:max_suggestions]
        for m in candidates[lw]:
            w = m.group(0)
            issues.append(
                {
                    "start": m.start(),
                    "end": m.end(),
                    "word": w,
                    "kind": "spelling",
                    "suggestions": [_match_case(s, w, False) for s in sugg],
                }
            )
    issues.sort(key=lambda i: i["start"])
    return {"available": True, "issues": issues}

"""Map engine audio to zone words: align engine tokens, or estimate when there are none.

Output timings are in seconds from the start of the zone's audio.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from difflib import SequenceMatcher

import numpy as np

from app.services.tts.base import Token

_KEEP = re.compile(r"[\w]", re.UNICODE)
_PAUSE_WEIGHT = {",": 2.0, ";": 2.5, ":": 2.5, ".": 4.0, "!": 4.0, "?": 4.0, "…": 4.0}


@dataclass
class WordTiming:
    word_id: str | None
    token: str
    start: float
    end: float


def _norm(text: str) -> str:
    return "".join(_KEEP.findall(text.lower()))


def align(tokens: Sequence[Token], words: Sequence[tuple[str, str]]) -> list[WordTiming] | None:
    """Character-level alignment of engine tokens to ``(word_id, text)`` pairs.

    Works when the engine re-tokenizes ("don't" → "do", "n't") or normalizes text
    ("1990" → "nineteen ninety"): matched characters carry exact times, unmatched words
    are interpolated between their neighbors. Returns None if too little matches.
    """
    tchars: list[str] = []
    ttimes: list[float] = []
    for t in tokens:
        chars = _norm(t.text)
        if not chars:
            continue
        step = (t.end - t.start) / len(chars)
        for k, ch in enumerate(chars):
            tchars.append(ch)
            ttimes.append(t.start + step * (k + 0.5))
    wchars: list[str] = []
    owner: list[int] = []
    for i, (_wid, text) in enumerate(words):
        for ch in _norm(text):
            wchars.append(ch)
            owner.append(i)
    if not tchars or not wchars:
        return None

    sm = SequenceMatcher(a=wchars, b=tchars, autojunk=False)
    matched = sum(b.size for b in sm.get_matching_blocks())
    if matched < 0.5 * len(wchars):
        return None
    times: list[list[float]] = [[] for _ in words]
    for block in sm.get_matching_blocks():
        for k in range(block.size):
            times[owner[block.a + k]].append(ttimes[block.b + k])

    out: list[WordTiming] = []
    for (wid, text), ts in zip(words, times, strict=True):
        if ts:
            out.append(WordTiming(wid, text, min(ts), max(ts)))
        else:
            out.append(WordTiming(wid, text, float("nan"), float("nan")))
    _interpolate(out, end_hint=max(t.end for t in tokens))
    _widen(out)
    return out


def voiced_span(
    samples: np.ndarray, sample_rate: int, threshold: float = 0.02
) -> tuple[float, float]:
    if len(samples) == 0:
        return 0.0, 0.0
    loud = np.flatnonzero(np.abs(samples) > threshold)
    if len(loud) == 0:
        return 0.0, len(samples) / sample_rate
    return loud[0] / sample_rate, (loud[-1] + 1) / sample_rate


def estimate(words: Sequence[tuple[str, str]], start: float, end: float) -> list[WordTiming]:
    """Spread words over [start, end] by character count plus punctuation pauses."""
    if not words:
        return []
    weights = []
    pauses = []
    for _wid, text in words:
        weights.append(max(len(_norm(text)), 1) + 1.0)
        pauses.append(_PAUSE_WEIGHT.get(text.rstrip("\"'”’)]")[-1:] or "", 0.0))
    total = sum(weights) + sum(pauses[:-1])
    span = max(end - start, 0.01)
    unit = span / total
    out: list[WordTiming] = []
    t = start
    for (wid, text), w, p in zip(words, weights, pauses, strict=True):
        out.append(WordTiming(wid, text, t, t + w * unit))
        t += (w + p) * unit
    return out


def _interpolate(timings: list[WordTiming], end_hint: float) -> None:
    n = len(timings)
    i = 0
    while i < n:
        if not np.isnan(timings[i].start):
            i += 1
            continue
        j = i
        while j < n and np.isnan(timings[j].start):
            j += 1
        left = timings[i - 1].end if i > 0 else 0.0
        right = timings[j].start if j < n else end_hint
        step = max(right - left, 0.0) / (j - i)
        for k in range(i, j):
            timings[k].start = left + step * (k - i)
            timings[k].end = left + step * (k - i + 1)
        i = j


def _widen(timings: list[WordTiming]) -> None:
    """Close tiny gaps so the active-word pill never flickers off between words."""
    for a, b in zip(timings, timings[1:], strict=False):
        if b.start > a.end and b.start - a.end < 0.25:
            a.end = b.start

"""Offline monolingual dictionaries built from Wiktionary (kaikki.org extracts, CC BY-SA).

``make reference-data LANGS="es fr"`` streams the Wiktionary edition for each language once
and keeps a compact SQLite file per edition in ``data/dictionaries/{edition}.sqlite``.

An edition holds entries for words of several languages, explained in the edition's
language. So the Spanish edition gives Spanish definitions of Spanish words and also
Spanish glosses of English and French words, which serve as offline translations.
"""

from __future__ import annotations

import gzip
import io
import json
import sqlite3
import unicodedata
from pathlib import Path
from typing import Any

from app.config import get_settings

EDITIONS = {
    "es": "https://kaikki.org/dictionary/downloads/es/es-extract.jsonl.gz",
    "fr": "https://kaikki.org/dictionary/downloads/fr/fr-extract.jsonl.gz",
}
# Word languages kept from each edition (its own language + common translation sources).
KEEP_LANGS = {"es", "en", "fr"}
MAX_SENSES = 8


def path_for(edition: str) -> Path:
    return get_settings().data_dir / "dictionaries" / f"{edition}.sqlite"


def installed(edition: str) -> bool:
    return path_for(edition).exists()


def _fold(s: str) -> str:
    return s.strip().lower()


def _schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS entries (
            word TEXT NOT NULL, word_lc TEXT NOT NULL, lang TEXT NOT NULL, pos TEXT,
            senses TEXT NOT NULL, ipa TEXT, synonyms TEXT, translations TEXT
        );
        CREATE INDEX IF NOT EXISTS entries_word ON entries(word_lc, lang);
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
        """
    )


def _row(obj: dict[str, Any]) -> tuple | None:
    word = obj.get("word")
    lang = obj.get("lang_code")
    if not word or lang not in KEEP_LANGS:
        return None
    senses = []
    for s in obj.get("senses") or []:
        gloss = " ".join(g for g in s.get("glosses") or [] if isinstance(g, str)).strip()
        if not gloss:
            continue
        ex = [
            e.get("text") for e in s.get("examples") or [] if isinstance(e, dict) and e.get("text")
        ]
        senses.append({"text": gloss, "examples": [e for e in ex if len(e) <= 200][:1]})
        if len(senses) >= MAX_SENSES:
            break
    if not senses:
        return None
    ipa = next(
        (s["ipa"] for s in obj.get("sounds") or [] if isinstance(s, dict) and s.get("ipa")), None
    )
    if ipa:  # editions write [ˈkasa], /ˈkasa/ or \wa.zo\
        ipa = ipa.strip("[]/\\ ")
    syns = [s.get("word") for s in obj.get("synonyms") or [] if isinstance(s, dict)]
    trans: dict[str, list[str]] = {}
    for t in obj.get("translations") or []:
        code, w = t.get("lang_code") or t.get("code"), t.get("word")
        if (
            code in KEEP_LANGS
            and w
            and len(trans.setdefault(code, [])) < 4
            and w not in trans[code]
        ):
            trans[code].append(w)
    pos = obj.get("pos_title") or obj.get("pos") or ""
    return (
        word,
        _fold(word),
        lang,
        pos,
        json.dumps(senses, ensure_ascii=False),
        ipa,
        json.dumps([s for s in syns if s][:12], ensure_ascii=False),
        json.dumps(trans, ensure_ascii=False) if trans else None,
    )


def build(edition: str, stream: io.BufferedIOBase | None = None, progress=print) -> int:
    """Download (or read ``stream``, gzip JSONL) and write the edition's SQLite file."""
    if edition not in EDITIONS:
        raise ValueError(f"No dictionary for '{edition}'. Available: {', '.join(EDITIONS)}")
    target = path_for(edition)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".partial")
    tmp.unlink(missing_ok=True)
    conn = sqlite3.connect(tmp)
    _schema(conn)
    count = 0
    batch: list[tuple] = []

    def consume(raw) -> None:
        nonlocal count, batch
        with gzip.open(raw, "rt", encoding="utf-8") as lines:
            for line in lines:
                try:
                    row = _row(json.loads(line))
                except (ValueError, AttributeError):
                    continue
                if row is None:
                    continue
                batch.append(row)
                if len(batch) >= 5000:
                    conn.executemany("INSERT INTO entries VALUES (?,?,?,?,?,?,?,?)", batch)
                    count += len(batch)
                    batch = []
                    if count % 100000 == 0:
                        progress(f"  {edition}: {count} entries…")

    if stream is not None:
        consume(stream)
    else:
        import httpx

        with httpx.stream("GET", EDITIONS[edition], timeout=120, follow_redirects=True) as res:
            res.raise_for_status()
            consume(_IterStream(res.iter_bytes()))
    if batch:
        conn.executemany("INSERT INTO entries VALUES (?,?,?,?,?,?,?,?)", batch)
        count += len(batch)
    conn.execute("INSERT OR REPLACE INTO meta VALUES ('entries', ?)", (str(count),))
    conn.commit()
    conn.execute("VACUUM")
    conn.close()
    tmp.replace(target)
    return count


class _IterStream(io.RawIOBase):
    """File-like wrapper over an iterator of bytes (for gzip streaming)."""

    def __init__(self, it):
        self._it = iter(it)
        self._buf = b""

    def readable(self) -> bool:
        return True

    def readinto(self, b) -> int:
        while not self._buf:
            try:
                self._buf = next(self._it)
            except StopIteration:
                return 0
        n = min(len(b), len(self._buf))
        b[:n] = self._buf[:n]
        self._buf = self._buf[n:]
        return n


def _strip_accents(s: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")


def lookup(word: str, word_lang: str, edition: str) -> list[dict[str, Any]]:
    """Entries for ``word`` (a ``word_lang`` word) explained in the ``edition`` language."""
    p = path_for(edition)
    if not p.exists():
        return []
    conn = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
    try:
        rows = conn.execute(
            "SELECT word, pos, senses, ipa, synonyms, translations FROM entries "
            "WHERE word_lc = ? AND lang = ? ORDER BY rowid",
            (_fold(word), word_lang),
        ).fetchall()
    finally:
        conn.close()
    exact = [r for r in rows if r[0] == word]
    rows = exact or rows
    return [
        {
            "word": r[0],
            "pos": r[1] or "",
            "senses": json.loads(r[2]),
            "ipa": r[3],
            "synonyms": json.loads(r[4] or "[]"),
            "translations": json.loads(r[5] or "{}"),
        }
        for r in rows
    ]


def status() -> dict[str, bool]:
    return {e: installed(e) for e in EDITIONS}

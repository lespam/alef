"""Compact dictionaries and word lists for the offline web app (frontend/offline).

Reads the dictionaries installed by ``scripts.reference_data`` plus the ``reference`` extra
and writes small JSON files that the app keeps on the device:

- ``{lang}/{shard}.json``: ``{word: [syllables, ipa, [[pos, text, example?]], [synonyms],
  translation]}``
- ``{lang}/words.json``: ``{"common": "w1 w2 …", "spell": "w1 w2 …"}``, both most frequent first

Usage: ``python -m scripts.offline_data ../frontend/offline/public/data``
"""

import json
import re
import sqlite3
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

from app.services import prediction, reference, wiktionary

WORD = re.compile(r"[^\W\d_]+(?:['’-][^\W\d_]+)*")
MAX_SENSES, MAX_TEXT, MIN_ZIPF = 4, 220, 1.6
FORM_OF = re.compile(
    r"^(Forma|Tercera|Primera|Segunda|Participio|Gerundio|Infinitivo|Imperativo)\b"
)


def shard(word: str) -> str:
    """First letter without accents; the app computes the same key (server/dictionary.ts)."""
    c = unicodedata.normalize("NFD", word)[0].lower()
    return c if "a" <= c <= "z" else "_"


def clip(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= MAX_TEXT else text[: MAX_TEXT - 1].rsplit(" ", 1)[0] + "…"


def keep(word: str, lang: str) -> bool:
    from wordfreq import zipf_frequency

    return bool(WORD.fullmatch(word)) and zipf_frequency(word, lang) >= MIN_ZIPF


def espeak(words: list[str], voice: str) -> dict[str, str]:
    phonemize = reference._espeak()
    out: dict[str, str] = {}
    if phonemize is None:
        return out
    for i in range(0, len(words), 5000):
        chunk = words[i : i + 5000]
        res = phonemize(chunk, language=voice, backend="espeak", with_stress=True, strip=True)
        out |= {w: reference._stress_to_onset(p.strip()) for w, p in zip(chunk, res, strict=True)}
    return out


def wiktionary_rows(conn, lang: str):
    q = "SELECT word_lc, pos, senses, ipa, synonyms, translations FROM entries WHERE lang = ?"
    for w, pos, senses, ipa, syn, tr in conn.execute(q, (lang,)):
        yield w, pos, json.loads(senses), ipa, json.loads(syn or "[]"), json.loads(tr or "{}")


def spanish(conn) -> tuple[dict, dict[str, list[str]]]:
    entries: dict[str, dict] = {}
    to_es: dict[str, list[str]] = defaultdict(list)
    for w, pos, senses, ipa, syn, tr in wiktionary_rows(conn, "es"):
        for en in tr.get("en", []):
            if w not in to_es[en.lower()]:
                to_es[en.lower()].append(w)
        if not keep(w, "es"):
            continue
        e = entries.setdefault(w, {"defs": [], "syn": [], "tr": [], "ipa": None})
        e["ipa"] = e["ipa"] or ipa
        e["syn"] += [s for s in syn if s not in e["syn"]]
        e["tr"] += [t for t in tr.get("en", []) if t not in e["tr"]]
        for s in senses:
            row = [pos, clip(s["text"])]
            if s["examples"] and not FORM_OF.match(s["text"]):
                row.append(clip(s["examples"][0]))
            e["defs"].append(row)
    return entries, to_es


def english(conn, to_es: dict[str, list[str]]) -> dict:
    import wn

    reference._wordnet_status()
    net = wn.Wordnet(reference.WORDNET_LEXICON)
    gloss: dict[str, str] = {}
    for w, _pos, senses, *_ in wiktionary_rows(conn, "en"):
        text = senses[0]["text"].strip().rstrip(".")
        if len(text) <= 60:
            gloss.setdefault(w, text)
    entries: dict[str, dict] = {}
    for word in net.words():
        w = word.lemma().lower()
        if not keep(w, "en"):
            continue
        e = entries.setdefault(w, {"defs": [], "syn": [], "tr": [], "ipa": None})
        for ss in word.synsets():
            row = [reference._POS.get(ss.pos, ss.pos), clip(ss.definition() or "")]
            if ss.examples():
                row.append(clip(str(ss.examples()[0])))
            e["defs"].append(row)
            for lemma in ss.lemmas():
                name = str(lemma).replace("_", " ")
                if name.lower() != w and name not in e["syn"]:
                    e["syn"].append(name)
    for w, e in entries.items():
        e["tr"] = to_es.get(w, [])[:3] or ([gloss[w]] if w in gloss else [])
    return entries


def spell_words(lang: str) -> list[str]:
    freq = prediction._checker(lang).word_frequency
    words = (w for w in freq.words() if WORD.fullmatch(w))
    return sorted(words, key=lambda w: -freq[w])


def write(lang: str, voice: str, entries: dict, out: Path) -> None:
    common = [w for w in prediction._freq_list(lang)]
    words = sorted({*common, *entries})
    ipa = espeak(words, voice)
    if lang == "en":  # the CMU dictionary is better than espeak for English
        for w in words:
            p, source = reference.phonetic_with_source(w, "en")
            if source == "cmudict":
                ipa[w] = p
    shards: dict[str, dict] = defaultdict(dict)
    for w in words:
        e = entries.get(w) or {"defs": [], "syn": [], "tr": [], "ipa": None}
        syl = "·".join(reference.syllables(w, lang))
        row = [syl, e["ipa"] or ipa.get(w) or "", e["defs"][:MAX_SENSES], e["syn"][:8]]
        row.append(", ".join(e["tr"][:3]))
        while row and not row[-1]:
            row.pop()
        shards[shard(w)][w] = row
    folder = out / lang
    folder.mkdir(parents=True, exist_ok=True)

    def dump(name: str, data) -> int:
        text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        (folder / f"{name}.json").write_text(text, encoding="utf-8")
        return len(text)

    size = sum(dump(k, v) for k, v in shards.items())
    size += dump("words", {"common": " ".join(common), "spell": " ".join(spell_words(lang))})
    print(f"{lang}: {len(words)} words, {len(entries)} defined, {size / 1e6:.1f} MB")


def main() -> None:
    out = Path(sys.argv[1])
    conn = sqlite3.connect(wiktionary.path_for("es"))
    es, to_es = spanish(conn)
    en = english(conn, to_es)
    write("es", "es", es, out)
    write("en", "en-us", en, out)


if __name__ == "__main__":
    main()

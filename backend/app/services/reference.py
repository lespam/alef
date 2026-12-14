"""Word reference: definitions, syllables, pronunciation, synonyms, translation.

Local first:
- Syllables: Pyphen hyphenation dictionaries (core dependency, ~70 languages).
- Pronunciation (IPA, English): eng-to-ipa / CMU dictionary (``reference`` extra).
- Definitions + synonyms (English): Open English WordNet via ``wn`` (``reference`` extra,
  data downloaded once with ``make reference-data``).
Cloud (opt-in, Gemini key): plain-language definition for the sense used in context,
translation, a picture icon (emoji), and definitions for languages WordNet doesn't cover.
"""

from __future__ import annotations

import re
import warnings
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from typing import Any

from app.config import get_settings
from app.services import gemini_text

WORDNET_LEXICON = "oewn:2024"
_LANG_NAMES = {
    "en": "English", "es": "Spanish", "fr": "French", "de": "German", "it": "Italian",
    "pt": "Portuguese", "zh": "Chinese", "ja": "Japanese", "ko": "Korean", "ar": "Arabic",
    "hi": "Hindi", "ru": "Russian", "nl": "Dutch", "pl": "Polish", "tr": "Turkish",
    "vi": "Vietnamese", "ht": "Haitian Creole", "tl": "Tagalog",
}  # fmt: skip
_POS = {"n": "noun", "v": "verb", "a": "adjective", "s": "adjective", "r": "adverb"}
_VOWEL = re.compile(r"[aeiouyáéíóúàèìòùâêîôûäëïöüãõåæœøı]", re.IGNORECASE)
_WORD = re.compile(r"[^\W\d_]+(?:['’-][^\W\d_]+)*")


def lang_name(code: str) -> str:
    return _LANG_NAMES.get(code.split("-")[0].lower(), code)


def clean_term(term: str) -> str:
    """Trim surrounding punctuation from a selection ("knowledge." → "knowledge")."""
    words = _WORD.findall(term)
    return " ".join(words) if words else term.strip()


# ------------------------------------------------------------------ syllables


@lru_cache(maxsize=32)
def _pyphen(lang: str):
    import pyphen

    base = lang.replace("-", "_")
    preferred = {"en": "en_US", "pt": "pt_BR"}.get(base.split("_")[0].lower(), base)
    code = pyphen.language_fallback(preferred) or pyphen.language_fallback(base)
    # Narrow margins: hyphenation rules avoid 1-letter breaks, syllables don't.
    return pyphen.Pyphen(lang=code, left=1, right=1) if code else None


def syllables(term: str, lang: str = "en") -> list[str]:
    dic = _pyphen(lang)
    out: list[str] = []
    for word in term.split():
        parts: list[str] = []
        for part in dic.inserted(word).split("-") if dic else [word]:
            # A fragment with no vowel ("teach-er-s") joins the syllable before it.
            if parts and part and not _VOWEL.search(part):
                parts[-1] += part
            elif part:
                parts.append(part)
        out += parts
    return out


# ---------------------------------------------------------------- pronunciation


@lru_cache(maxsize=1)
def _ipa():
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", SyntaxWarning)
            import eng_to_ipa
    except ImportError:
        return None
    return eng_to_ipa


def phonetic(term: str, lang: str = "en") -> str | None:
    mod = _ipa()
    if mod is None or not lang.startswith("en"):
        return None
    out = mod.convert(term)
    return None if "*" in out else out  # '*' marks words missing from the CMU dictionary


# --------------------------------------------------------------------- wordnet


# `wn` keeps one SQLite connection that may only be used by the thread that opened it,
# so every WordNet call runs on this single dedicated thread.
_WN_THREAD = ThreadPoolExecutor(max_workers=1, thread_name_prefix="wordnet")


def run_wn(fn, *args):
    return _WN_THREAD.submit(fn, *args).result()


def wordnet_status() -> tuple[bool, str | None]:
    return run_wn(_wordnet_status)


def _wordnet_status() -> tuple[bool, str | None]:
    try:
        import wn
    except ImportError:
        return False, "Install the reference extra: make install-backend"
    path = get_settings().data_dir / "wordnet"
    path.mkdir(parents=True, exist_ok=True)
    wn.config.data_directory = path
    if not any(lx.specifier() == WORDNET_LEXICON for lx in wn.lexicons()):
        return False, "Download the dictionary once: make reference-data"
    return True, None


def wordnet_lookup(term: str, limit: int = 6) -> tuple[list[dict[str, Any]], list[str]]:
    return run_wn(_wordnet_lookup, term, limit)


def _wordnet_lookup(term: str, limit: int) -> tuple[list[dict[str, Any]], list[str]]:
    ok, _ = _wordnet_status()
    if not ok:
        return [], []
    import wn

    w = wn.Wordnet(WORDNET_LEXICON)
    synsets = w.synsets(term) or w.synsets(term.lower())
    defs: list[dict[str, Any]] = []
    synonyms: list[str] = []
    for ss in synsets:
        if len(defs) < limit and ss.definition():
            defs.append(
                {
                    "pos": _POS.get(ss.pos, ss.pos),
                    "text": ss.definition(),
                    "examples": list(ss.examples())[:2],
                }
            )
        for lemma in ss.lemmas():
            name = str(lemma).replace("_", " ")
            if name.lower() != term.lower() and name not in synonyms:
                synonyms.append(name)
    return defs, synonyms[:12]


# ------------------------------------------------------------------------ cloud

_CLOUD_SCHEMA = {
    "type": "object",
    "properties": {
        "simple_definition": {
            "type": "string",
            "description": (
                "One short plain-language sentence for a young reader, in the word's "
                "language, for the sense used in the context."
            ),
        },
        "definitions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"pos": {"type": "string"}, "text": {"type": "string"}},
                "required": ["pos", "text"],
            },
        },
        "synonyms": {"type": "array", "items": {"type": "string"}},
        "translation": {"type": "string"},
        "icon": {"type": "string", "description": "One emoji that pictures the meaning."},
    },
    "required": ["simple_definition", "definitions", "synonyms", "icon"],
}  # fmt: skip


@lru_cache(maxsize=256)
def cloud_lookup(term: str, lang: str, context: str, translate_to: str) -> dict[str, Any]:
    prompt = (
        f"You are a dictionary for students with reading difficulties.\n"
        f"Word or phrase: {term!r} (language: {lang_name(lang)}).\n"
        + (f"It appears in this sentence: {context!r}\n" if context else "")
        + "Give a simple definition for the sense used here, up to 3 dictionary definitions "
        "with part of speech, up to 6 synonyms, and one emoji icon."
        + (f" Also translate the word into {lang_name(translate_to)}." if translate_to else "")
    )
    return gemini_text.generate_json(prompt, _CLOUD_SCHEMA)


# ----------------------------------------------------------------------- lookup


def status() -> dict[str, Any]:
    wn_ok, wn_reason = wordnet_status()
    return {
        "syllables": True,
        "phonetic": _ipa() is not None,
        "wordnet": wn_ok,
        "wordnet_reason": wn_reason,
        "cloud": gemini_text.configured(),
    }


def lookup(
    term: str,
    language: str = "en",
    context: str = "",
    translate_to: str = "",
    use_cloud: bool = True,
) -> dict[str, Any]:
    """Blocking (WordNet + optional HTTP); run it in a thread."""
    term = clean_term(term)
    lang = (language or "en").lower()
    out: dict[str, Any] = {
        "term": term,
        "language": lang,
        "syllables": syllables(term, lang),
        "phonetic": phonetic(term, lang),
        "simple_definition": None,
        "definitions": [],
        "synonyms": [],
        "translation": None,
        "translation_language": translate_to or None,
        "icon": None,
        "sources": ["pyphen"],
        "notice": None,
    }
    if out["phonetic"]:
        out["sources"].append("cmudict")
    if lang.startswith("en"):
        defs, syns = wordnet_lookup(term)
        if defs:
            out["definitions"], out["synonyms"] = defs, syns
            out["sources"].append("wordnet")

    if use_cloud and gemini_text.configured():
        try:
            cloud = cloud_lookup(term, lang, context[:600], translate_to)
        except gemini_text.CloudUnavailable as exc:
            out["notice"] = f"Cloud dictionary unavailable: {exc}"
        else:
            out["sources"].append("gemini")
            out["simple_definition"] = cloud.get("simple_definition") or None
            out["icon"] = (cloud.get("icon") or "").strip()[:8] or None
            if not out["definitions"]:
                out["definitions"] = [
                    {"pos": d.get("pos", ""), "text": d.get("text", ""), "examples": []}
                    for d in cloud.get("definitions", [])[:6]
                    if d.get("text")
                ]
            if not out["synonyms"]:
                out["synonyms"] = [s for s in cloud.get("synonyms", []) if isinstance(s, str)][:12]
            if translate_to:
                out["translation"] = cloud.get("translation") or None

    if not out["definitions"] and out["notice"] is None:
        reasons = []
        if lang.startswith("en") and not wordnet_status()[0]:
            reasons.append(wordnet_status()[1])
        if not (use_cloud and gemini_text.configured()):
            reasons.append("add a Gemini key in Settings for cloud definitions")
        why = "; ".join(r for r in reasons if r)
        out["notice"] = f"No definition found. {why[:1].upper()}{why[1:]}".strip()
    if translate_to and out["translation"] is None and out["notice"] is None:
        out["notice"] = "Translation needs the cloud dictionary (Gemini key in Settings)."
    return out

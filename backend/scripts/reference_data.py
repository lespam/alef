"""Download offline dictionaries into the LuminaRead data dir (run once, then offline).

- English: Open English WordNet (``wn``).
- Other languages: Wiktionary editions (kaikki.org extracts), e.g. ``LANGS="es fr"``.
"""

import os
import sys

from app.config import get_settings
from app.services import reference, wiktionary


def main() -> None:
    langs = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("LANGS", "es")).split()
    try:
        import wn
    except ImportError as exc:
        raise SystemExit("Install the reference extra first: make install-backend") from exc
    path = get_settings().data_dir / "wordnet"
    ok, _ = reference.wordnet_status()
    if ok:
        print(f"{reference.WORDNET_LEXICON} is already installed in {path}")
    else:
        # `wn` connections are thread-bound: download on the same thread that checked status.
        reference.run_wn(wn.download, reference.WORDNET_LEXICON)
        print(f"Installed {reference.WORDNET_LEXICON} in {path}")
    for lang in langs:
        if lang == "en":
            continue
        if wiktionary.installed(lang):
            print(f"Wiktionary ({lang}) is already installed in {wiktionary.path_for(lang)}")
            continue
        print(f"Downloading Wiktionary ({lang}); this takes a few minutes…")
        n = wiktionary.build(lang)
        print(f"Installed Wiktionary ({lang}): {n} entries in {wiktionary.path_for(lang)}")


if __name__ == "__main__":
    main()

"""Download Open English WordNet into the LuminaRead data dir (run once, then offline)."""

from app.config import get_settings
from app.services import reference


def main() -> None:
    try:
        import wn
    except ImportError as exc:
        raise SystemExit("Install the reference extra first: make install-backend") from exc
    path = get_settings().data_dir / "wordnet"
    path.mkdir(parents=True, exist_ok=True)
    wn.config.data_directory = path
    ok, _ = reference.wordnet_status()
    if ok:
        print(f"{reference.WORDNET_LEXICON} is already installed in {path}")
        return
    wn.download(reference.WORDNET_LEXICON)
    print(f"Installed {reference.WORDNET_LEXICON} in {path}")


if __name__ == "__main__":
    main()

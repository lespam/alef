"""Runtime settings, loaded from environment variables prefixed with ``LUMINA_``."""

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="LUMINA_", env_file=".env", extra="ignore")

    data_dir: Path = Path("./data")
    database_url: str = "sqlite+aiosqlite:///./data/luminaread.db"
    cors_origins: list[str] = ["http://localhost:3000"]
    # Chrome/Edge extension origins are allowed by regex (ids differ per install).
    cors_origin_regex: str = r"^(chrome|moz)-extension://.*$"

    ollama_base_url: str = "http://localhost:11434"
    gemini_api_key: str | None = None
    anthropic_api_key: str | None = None
    openai_api_key: str | None = None

    # faster-whisper model for dictation (tiny, base, small, medium, large-v3).
    whisper_model: str = "base"

    obsidian_vault_path: Path | None = None
    google_oauth_client_file: Path | None = None

    @property
    def documents_dir(self) -> Path:
        return self.data_dir / "documents"

    @property
    def audio_dir(self) -> Path:
        return self.data_dir / "audio"


@lru_cache
def get_settings() -> Settings:
    return Settings()

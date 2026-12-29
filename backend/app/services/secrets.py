"""API keys and tokens. Never stored in the ``settings`` table (CLAUDE.md §3.9).

Lookup order for a secret named ``gemini_api_key``:
1. Environment variable ``LUMINA_GEMINI_API_KEY`` (read-only from the app's view).
2. OS keyring (service ``luminaread``) when the optional ``keyring`` package works.
3. ``data_dir/secrets.json`` with 0600 permissions (local-first fallback).

The API only ever reports whether a secret is set and where from, never its value.
"""

from __future__ import annotations

import json
import os
from typing import Literal

from app.config import get_settings

SERVICE = "luminaread"
KNOWN = {
    "gemini_api_key",
    "anthropic_api_key",
    "openai_api_key",
    "google_oauth_client_secret",
    "google_drive_refresh_token",
}
PREFIXES = ("opds_password_",)  # one per saved catalog login
Source = Literal["env", "keyring", "file"]


def _env_name(name: str) -> str:
    return f"LUMINA_{name.upper()}"


def _keyring():
    try:
        import keyring
        from keyring.backends.fail import Keyring as FailKeyring

        if isinstance(keyring.get_keyring(), FailKeyring):
            return None
        return keyring
    except Exception:
        return None


def _file_path():
    return get_settings().data_dir / "secrets.json"


def _read_file() -> dict[str, str]:
    path = _file_path()
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def _write_file(data: dict[str, str]) -> None:
    path = _file_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        json.dump(data, fh)
    os.replace(tmp, path)
    os.chmod(path, 0o600)


def _check(name: str) -> None:
    if name not in KNOWN and not (name.startswith(PREFIXES) and name.isidentifier()):
        raise KeyError(f"Unknown secret '{name}'")


def get_secret(name: str) -> tuple[str | None, Source | None]:
    _check(name)
    if value := os.environ.get(_env_name(name)):
        return value, "env"
    if kr := _keyring():
        try:
            if value := kr.get_password(SERVICE, name):
                return value, "keyring"
        except Exception:
            pass
    if value := _read_file().get(name):
        return value, "file"
    return None, None


def set_secret(name: str, value: str) -> Source:
    _check(name)
    value = value.strip()
    if kr := _keyring():
        try:
            kr.set_password(SERVICE, name, value)
            return "keyring"
        except Exception:
            pass
    data = _read_file()
    data[name] = value
    _write_file(data)
    return "file"


def delete_secret(name: str) -> None:
    _check(name)
    if kr := _keyring():
        try:
            kr.delete_password(SERVICE, name)
        except Exception:
            pass
    data = _read_file()
    if data.pop(name, None) is not None:
        _write_file(data)


def status(name: str) -> dict:
    value, source = get_secret(name)
    return {
        "name": name,
        "configured": bool(value),
        "source": source,
        "hint": f"…{value[-4:]}" if value and len(value) >= 8 else None,
        "read_only": source == "env",
    }

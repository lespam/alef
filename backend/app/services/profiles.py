"""Accommodation / exam profiles: locked tools, time limit, fixed reader settings.

A teacher (or the student, for focus) creates a profile with a password. While a profile is
active, every gated endpoint refuses its locked features (CLAUDE.md §3.8) and profiles and
API keys can't be changed. Leaving the profile needs the password.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import time
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AccommodationProfile

FEATURES: dict[str, str] = {
    "ai_chat": "AI copilot (ask, summarize, explain)",
    "dictionary": "Dictionary",
    "translation": "Translation",
    "word_prediction": "Word prediction",
    "spell_check": "Spell-check",
    "calculator": "Talking calculator",
    "tts": "Read aloud",
    "dictation": "Dictation and voice-note transcripts",
    "connectors": "Import and export (catalogs, Drive, Obsidian)",
}
_N, _R, _P = 2**14, 8, 1
_failures: dict[str, tuple[int, float]] = {}  # profile id → (count, locked until)
MAX_TRIES, LOCKOUT_S = 5, 30


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=_N, r=_R, p=_P, dklen=32)
    return f"scrypt${_N}${_R}${_P}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str | None) -> bool:
    try:
        _, n, r, p, salt, digest = (stored or "").split("$")
        got = hashlib.scrypt(
            password.encode(), salt=bytes.fromhex(salt), n=int(n), r=int(r), p=int(p), dklen=32
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(got.hex(), digest)


class TooManyTries(RuntimeError):
    pass


def check_unlock(profile: AccommodationProfile, password: str) -> bool:
    count, until = _failures.get(profile.id, (0, 0.0))
    if until > time.monotonic():
        raise TooManyTries(f"Too many wrong passwords. Wait {int(until - time.monotonic()) + 1} s.")
    if verify_password(password, profile.password_hash):
        _failures.pop(profile.id, None)
        return True
    count += 1
    _failures[profile.id] = (0, time.monotonic() + LOCKOUT_S) if count >= MAX_TRIES else (count, 0)
    return False


async def active(session: AsyncSession) -> AccommodationProfile | None:
    return await session.scalar(
        select(AccommodationProfile).where(AccommodationProfile.is_active.is_(True))
    )


def timing(p: AccommodationProfile) -> dict[str, Any]:
    if not p.time_limit_minutes or not p.activated_at:
        return {"ends_at": None, "remaining_s": None, "time_up": False}
    start = p.activated_at if p.activated_at.tzinfo else p.activated_at.replace(tzinfo=UTC)
    ends = start + timedelta(minutes=p.time_limit_minutes)
    remaining = (ends - datetime.now(UTC)).total_seconds()
    return {
        "ends_at": ends.isoformat(),
        "remaining_s": max(0, int(remaining)),
        "time_up": remaining <= 0,
    }


def locked(p: AccommodationProfile | None) -> set[str]:
    return set(p.locked_features or []) & set(FEATURES) if p else set()

"""Obsidian exporter: write the rendered notes into a vault folder, idempotently.

SQLite stays the source of truth (CLAUDE.md §3.2). Each written file has a
``sync_records`` row with the hash of the LuminaRead-managed part, so:

- unchanged notes are skipped,
- a renamed title moves the note (when the old file was not edited),
- text the person writes below ``vault.MARKER`` is kept,
- if the person edited the managed part, the note is skipped as a conflict
  (``overwrite=True`` replaces it, still keeping their own section).
"""

from __future__ import annotations

import io
import json
import zipfile
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import Connector, Setting, SyncRecord
from app.services import profiles, vault

SETTINGS_KEY = "obsidian"


class VaultError(ValueError):
    pass


@dataclass
class ExportResult:
    written: list[str] = field(default_factory=list)
    unchanged: int = 0
    conflicts: list[str] = field(default_factory=list)
    moved: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "written": self.written,
            "unchanged": self.unchanged,
            "conflicts": self.conflicts,
            "moved": self.moved,
        }


async def get_config(session: AsyncSession) -> dict[str, Any]:
    row = await session.get(Setting, SETTINGS_KEY)
    value = row.value if row and isinstance(row.value, dict) else {}
    env = get_settings().obsidian_vault_path
    path = value.get("vault_path") or (str(env) if env else None)
    return {
        "vault_path": path,
        "last_export": value.get("last_export"),
        "auto_minutes": int(value.get("auto_minutes") or 0),
        "auto_error": value.get("auto_error"),
        "auto_tried_at": value.get("auto_tried_at"),
    }


async def set_config(session: AsyncSession, **values: Any) -> dict[str, Any]:
    row = await session.get(Setting, SETTINGS_KEY)
    current = dict(row.value) if row and isinstance(row.value, dict) else {}
    current.update(values)
    if row is None:
        session.add(Setting(key=SETTINGS_KEY, value=current))
    else:
        row.value = current
    await session.commit()
    return await get_config(session)


def check_vault(path: str | None) -> Path:
    if not path:
        raise VaultError("Choose your Obsidian vault folder first.")
    p = Path(path).expanduser()
    if not p.is_absolute():
        raise VaultError("Use the full path of the vault folder.")
    if not p.is_dir():
        raise VaultError(f"The folder {p} doesn't exist.")
    return p.resolve()


def _inside(root: Path, rel: str) -> Path:
    target = (root / rel).resolve()
    if root not in target.parents:
        raise VaultError(f"Refusing to write outside the vault: {rel}")
    return target


async def export(
    session: AsyncSession, root: Path, opts: vault.ExportOptions | None = None, overwrite=False
) -> ExportResult:
    files = await vault.render_all(session, opts)
    records = {
        (r.entity_type, r.entity_id): r
        for r in await session.scalars(
            select(SyncRecord).where(SyncRecord.connector == Connector.OBSIDIAN)
        )
    }
    result = ExportResult()
    now = datetime.now(UTC)
    for f in files:
        target = _inside(root, f.path)
        rec = records.get((f.entity_type, f.entity_id))
        old = _inside(root, rec.remote_path) if rec and rec.remote_path else None
        source = target if target.exists() else (old if old and old.exists() else None)
        existing = source.read_bytes() if source else None

        new_sha = vault.managed_sha(f.content) if f.markdown else f.sha256
        if existing is not None:
            cur_sha = vault.managed_sha(existing) if f.markdown else vault.sha(existing)
            edited = rec is None or cur_sha != rec.content_sha256
            if edited and cur_sha != new_sha and not overwrite:
                result.conflicts.append(str(source.relative_to(root)))
                continue
            if cur_sha == new_sha and source == target:
                result.unchanged += 1
                continue

        content = vault.merge(f.content, existing) if f.markdown else f.content
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
        if source is not None and source != target:
            source.unlink(missing_ok=True)
            result.moved.append(f"{source.relative_to(root)} → {f.path}")
        result.written.append(f.path)
        if rec is None:
            rec = SyncRecord(
                connector=Connector.OBSIDIAN, entity_type=f.entity_type, entity_id=f.entity_id
            )
            session.add(rec)
            records[(f.entity_type, f.entity_id)] = rec
        rec.remote_path = f.path
        rec.content_sha256 = new_sha
        rec.synced_at = now
    await session.commit()
    await set_config(
        session,
        last_export={
            "at": now.isoformat(),
            "written": len(result.written),
            "unchanged": result.unchanged,
            "conflicts": len(result.conflicts),
        },
    )
    return result


async def auto_export(session: AsyncSession, now: datetime | None = None) -> ExportResult | None:
    """Export if the person's schedule says it is time. Never overwrites their own edits.

    Returns None when nothing was due. A failure is kept in ``auto_error`` for Settings to show.
    """
    cfg = await get_config(session)
    if not cfg["auto_minutes"] or not cfg["vault_path"]:
        return None
    if "connectors" in profiles.locked(await profiles.active(session)):
        return None  # an exam profile locks exports
    now = now or datetime.now(UTC)
    last = max(
        filter(None, [cfg["auto_tried_at"], (cfg["last_export"] or {}).get("at")]), default=""
    )
    if last and now - datetime.fromisoformat(last) < timedelta(minutes=cfg["auto_minutes"]):
        return None
    await set_config(session, auto_tried_at=now.isoformat())
    try:
        result = await export(session, check_vault(cfg["vault_path"]))
    except (VaultError, OSError) as exc:
        await session.rollback()
        await set_config(session, auto_error=str(exc))
        return None
    if cfg["auto_error"]:
        await set_config(session, auto_error=None)
    return result


def write_clip(root: Path, title: str, url: str, markdown: str) -> str:
    """Save a clipped article as its own note. Returns the path inside the vault."""
    base = f"{vault.ROOT}/Clips/{vault.safe_name(title)}"
    rel = f"{base}.md"
    n = 2
    front = f"---\nluminaread_type: clip\nsource: {json.dumps(url)}\n---\n\n"
    content = (front + markdown.rstrip() + "\n").encode()
    while (target := _inside(root, rel)).exists():
        if target.read_bytes() == content:
            return rel  # already saved
        rel, n = f"{base} ({n}).md", n + 1
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(content)
    return rel


async def export_zip(session: AsyncSession, opts: vault.ExportOptions | None = None) -> bytes:
    """The same notes as a .zip, to unpack into any vault (no sync bookkeeping)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in await vault.render_all(session, opts):
            zf.writestr(f.path, f.content)
    return buf.getvalue()

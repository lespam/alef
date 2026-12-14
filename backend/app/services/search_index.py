"""Keeps the ``zone_fts`` FTS5 table in step with zone text and behavior."""

from __future__ import annotations

from collections.abc import Iterable

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Page, Zone, ZoneBehavior


async def reindex_zones(session: AsyncSession, zones: Iterable[Zone]) -> None:
    zones = list(zones)
    if not zones:
        return
    ids = [z.id for z in zones]
    page_ids = {z.page_id for z in zones}
    page_index = dict(
        (await session.execute(select(Page.id, Page.page_index).where(Page.id.in_(page_ids)))).all()
    )
    await session.execute(
        text("DELETE FROM zone_fts WHERE zone_id IN (SELECT value FROM json_each(:ids))"),
        {"ids": _json(ids)},
    )
    rows = [
        {
            "text": z.text,
            "zone_id": z.id,
            "document_id": z.document_id,
            "page_index": page_index.get(z.page_id, 0),
        }
        for z in zones
        if z.text.strip() and z.behavior != ZoneBehavior.IGNORE
    ]
    if rows:
        await session.execute(
            text(
                "INSERT INTO zone_fts (text, zone_id, document_id, page_index) "
                "VALUES (:text, :zone_id, :document_id, :page_index)"
            ),
            rows,
        )


async def remove_zone_ids(session: AsyncSession, zone_ids: Iterable[str]) -> None:
    await session.execute(
        text("DELETE FROM zone_fts WHERE zone_id IN (SELECT value FROM json_each(:ids))"),
        {"ids": _json(list(zone_ids))},
    )


async def remove_document(session: AsyncSession, document_id: str) -> None:
    await session.execute(text("DELETE FROM zone_fts WHERE document_id = :d"), {"d": document_id})


async def search(session: AsyncSession, query: str, limit: int = 20) -> list[dict]:
    # Quote each term so user input can't inject FTS5 syntax.
    terms = [t.replace('"', '""') for t in query.split() if t.strip()]
    if not terms:
        return []
    match = " ".join(f'"{t}"' for t in terms)
    rows = await session.execute(
        text(
            "SELECT zone_id, document_id, page_index, "
            "snippet(zone_fts, 0, '[', ']', '…', 12) AS snippet "
            "FROM zone_fts WHERE zone_fts MATCH :q ORDER BY rank LIMIT :n"
        ),
        {"q": match, "n": limit},
    )
    return [dict(r._mapping) for r in rows]


def _json(values: list[str]) -> str:
    import json

    return json.dumps(values)

"""Zone Editor operations. Words are never rewritten, only re-parented (CLAUDE.md §3.5).

Every operation leaves ``zones.order_index`` dense (0..n-1) for the document and
keeps zone text, word offsets and the FTS index in sync.
"""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models import Zone, ZoneBehavior, ZoneKind
from app.services.layout import BBox, RawWord, build_words, center, contains_point, union_bbox
from app.services.search_index import reindex_zones, remove_zone_ids


class ZoneEditError(ValueError):
    pass


def _bbox(z: Zone) -> BBox | None:
    if None in (z.x0, z.y0, z.x1, z.y1):
        return None
    return (z.x0, z.y0, z.x1, z.y1)  # type: ignore[return-value]


def _set_bbox(z: Zone, b: BBox | None) -> None:
    z.x0, z.y0, z.x1, z.y1 = b if b else (None, None, None, None)


def _word_bbox(w) -> BBox | None:
    if None in (w.x0, w.y0, w.x1, w.y1):
        return None
    return (w.x0, w.y0, w.x1, w.y1)


def _inside(words, bbox: BBox) -> list:
    return [w for w in words if (b := _word_bbox(w)) and contains_point(bbox, center(b))]


async def load_zone(session: AsyncSession, zone_id: str) -> Zone:
    zone = await session.scalar(
        select(Zone).where(Zone.id == zone_id).options(selectinload(Zone.words))
    )
    if zone is None:
        raise LookupError(zone_id)
    return zone


async def _page_zones(session: AsyncSession, page_id: str) -> list[Zone]:
    rows = await session.scalars(
        select(Zone)
        .where(Zone.page_id == page_id)
        .order_by(Zone.order_index)
        .options(selectinload(Zone.words))
    )
    return list(rows)


def rebuild(zone: Zone, *, keep_bbox: bool = False) -> None:
    """Recompute word order, offsets, line/sentence indices, text and bbox of a zone."""
    words = sorted(zone.words, key=lambda w: w.order_index)
    raw = [RawWord(text=w.text, bbox=_word_bbox(w), line_key=(w.line_index,)) for w in words]
    # line_index values from different source zones may collide; key on (position, line)
    # only when lines change, which build_words handles via line_key transitions.
    text, built = build_words(raw)
    for w, b in zip(words, built, strict=True):
        w.order_index = b.order_index
        w.line_index = b.line_index
        w.sentence_index = b.sentence_index
        w.char_start = b.char_start
        w.char_end = b.char_end
    if zone.kind != ZoneKind.TABLE or not zone.user_edited:
        zone.text = text
    if not keep_bbox:
        wb = union_bbox(r.bbox for r in raw)
        if wb is not None:
            _set_bbox(zone, wb)


async def _renumber(session: AsyncSession, document_id: str) -> None:
    rows = await session.scalars(
        select(Zone).where(Zone.document_id == document_id).order_by(Zone.order_index, Zone.id)
    )
    for i, z in enumerate(rows):
        z.order_index = i


async def _make_room_after(session: AsyncSession, document_id: str, order_index: int) -> int:
    await session.execute(
        update(Zone)
        .where(Zone.document_id == document_id, Zone.order_index > order_index)
        .values(order_index=Zone.order_index + 1)
        .execution_options(synchronize_session="fetch")
    )
    return order_index + 1


def _move_words(words, target: Zone, start_index: int = 0) -> None:
    for i, w in enumerate(words):
        w.zone = target
        w.order_index = start_index + i


async def _drop_empty(session: AsyncSession, zones: Sequence[Zone]) -> list[str]:
    removed = []
    for z in zones:
        if not z.words and z.kind not in (ZoneKind.FIGURE, ZoneKind.TABLE):
            removed.append(z.id)
            await session.delete(z)
    return removed


async def _finish(
    session: AsyncSession, document_id: str, touched: Sequence[Zone], removed: Sequence[str]
) -> None:
    await session.flush()
    await _renumber(session, document_id)
    await remove_zone_ids(session, removed)
    await reindex_zones(session, [z for z in touched if z.id not in set(removed)])
    await session.commit()


# ----------------------------------------------------------------------- operations


async def create_zone(
    session: AsyncSession,
    page_id: str,
    document_id: str,
    bbox: BBox,
    kind: ZoneKind | None = None,
    behavior: ZoneBehavior = ZoneBehavior.READ_ALOUD,
) -> Zone:
    """Draw a zone: it captures every word on the page whose center lies inside ``bbox``.

    Without an explicit ``kind``, a zone drawn inside a single source zone inherits its
    kind and heading level (redrawing a heading keeps it a heading).
    """
    page_zones = await _page_zones(session, page_id)
    captured = []
    sources: list[Zone] = []
    for z in page_zones:
        inside = _inside(z.words, bbox)
        if inside:
            captured.extend(sorted(inside, key=lambda w: w.order_index))
            sources.append(z)
    if sources:
        insert_at = min(s.order_index for s in sources)
        await _make_room_after(session, document_id, insert_at - 1)
    else:
        after = [z for z in page_zones if z.y0 is not None and z.y0 <= bbox[1]]
        anchor = (
            after[-1].order_index
            if after
            else (
                page_zones[0].order_index - 1
                if page_zones
                else await _last_order(session, document_id)
            )
        )
        insert_at = await _make_room_after(session, document_id, anchor)

    heading_level = None
    if kind is None:
        kind = sources[0].kind if len(sources) == 1 else ZoneKind.PARAGRAPH
        heading_level = sources[0].heading_level if len(sources) == 1 else None
    zone = Zone(
        document_id=document_id,
        page_id=page_id,
        order_index=insert_at,
        kind=kind,
        behavior=behavior,
        heading_level=heading_level,
        user_edited=True,
        text="",
    )
    _set_bbox(zone, bbox)
    session.add(zone)
    await session.flush()
    await session.refresh(zone, ["words"])
    _move_words(captured, zone)
    for s in sources:
        rebuild(s, keep_bbox=s.user_edited)
    rebuild(zone, keep_bbox=True)
    removed = await _drop_empty(session, sources)
    await _finish(session, document_id, [zone, *sources], removed)
    return await load_zone(session, zone.id)


async def _last_order(session: AsyncSession, document_id: str) -> int:
    rows = await session.scalars(
        select(Zone.order_index)
        .where(Zone.document_id == document_id)
        .order_by(Zone.order_index.desc())
        .limit(1)
    )
    last = rows.first()
    return last if last is not None else -1


async def update_zone(
    session: AsyncSession,
    zone_id: str,
    *,
    behavior: ZoneBehavior | None = None,
    kind: ZoneKind | None = None,
    heading_level: int | None = None,
    bbox: BBox | None = None,
) -> Zone:
    zone = await load_zone(session, zone_id)
    touched: list[Zone] = [zone]
    removed: list[str] = []
    if behavior is not None:
        zone.behavior = behavior
    if kind is not None:
        zone.kind = kind
    if heading_level is not None:
        zone.heading_level = heading_level
    if bbox is not None:
        # Resize/move: pull in words from neighbors, push out words that left the box.
        page_zones = [z for z in await _page_zones(session, zone.page_id) if z.id != zone.id]
        incoming = []
        for z in page_zones:
            inside = _inside(z.words, bbox)
            if inside:
                incoming.extend(inside)
                touched.append(z)
        keep = _inside(zone.words, bbox)
        outgoing = [w for w in zone.words if w not in keep and _word_bbox(w) is not None]
        merged = sorted(keep + incoming, key=lambda w: (w.y0 or 0, w.x0 or 0)) if incoming else keep
        _move_words(merged, zone)
        if outgoing:
            at = await _make_room_after(session, zone.document_id, zone.order_index)
            spill = Zone(
                document_id=zone.document_id,
                page_id=zone.page_id,
                order_index=at,
                kind=zone.kind,
                behavior=zone.behavior,
                user_edited=True,
                text="",
            )
            session.add(spill)
            await session.flush()
            await session.refresh(spill, ["words"])
            _move_words(sorted(outgoing, key=lambda w: w.order_index), spill)
            rebuild(spill)
            touched.append(spill)
        for z in touched[1:]:
            rebuild(z, keep_bbox=z.user_edited)
        _set_bbox(zone, bbox)
        rebuild(zone, keep_bbox=True)
        removed = await _drop_empty(session, [z for z in touched if z is not zone])
    zone.user_edited = True
    await _finish(session, zone.document_id, touched, removed)
    return await load_zone(session, zone.id)


async def merge_zones(session: AsyncSession, zone_ids: Sequence[str]) -> Zone:
    if len(set(zone_ids)) < 2:
        raise ZoneEditError("Select at least two zones to merge")
    zones = [await load_zone(session, zid) for zid in dict.fromkeys(zone_ids)]
    if len({z.document_id for z in zones}) != 1:
        raise ZoneEditError("Zones must belong to the same document")
    if len({z.page_id for z in zones}) != 1:
        raise ZoneEditError("Zones must be on the same page")
    zones.sort(key=lambda z: z.order_index)
    target, others = zones[0], zones[1:]
    words = [w for z in zones for w in sorted(z.words, key=lambda w: w.order_index)]
    boxes = [_bbox(z) for z in zones]
    _move_words(words, target)  # backref empties the other zones' collections
    removed = [z.id for z in others]
    for z in others:
        await session.delete(z)
    rebuild(target, keep_bbox=True)
    _set_bbox(target, union_bbox(boxes))
    target.user_edited = True
    await _finish(session, target.document_id, [target], removed)
    return await load_zone(session, target.id)


async def split_zone(session: AsyncSession, zone_id: str, at_word_id: str) -> tuple[Zone, Zone]:
    """Split before ``at_word_id``: that word starts the new (following) zone."""
    zone = await load_zone(session, zone_id)
    words = sorted(zone.words, key=lambda w: w.order_index)
    idx = next((i for i, w in enumerate(words) if w.id == at_word_id), None)
    if idx is None:
        raise ZoneEditError("Word does not belong to this zone")
    if idx == 0:
        raise ZoneEditError("Cannot split before the first word")
    at = await _make_room_after(session, zone.document_id, zone.order_index)
    new = Zone(
        document_id=zone.document_id,
        page_id=zone.page_id,
        order_index=at,
        kind=zone.kind,
        behavior=zone.behavior,
        user_edited=True,
        text="",
    )
    session.add(new)
    await session.flush()
    await session.refresh(new, ["words"])
    _move_words(words[idx:], new)
    rebuild(zone)
    rebuild(new)
    zone.user_edited = True
    await _finish(session, zone.document_id, [zone, new], [])
    return await load_zone(session, zone.id), await load_zone(session, new.id)


async def reorder_page(session: AsyncSession, page_id: str, zone_ids: Sequence[str]) -> list[Zone]:
    """Reorder the zones of one page. The page keeps its slots in the document order."""
    zones = await _page_zones(session, page_id)
    if sorted(zone_ids) != sorted(z.id for z in zones):
        raise ZoneEditError("zone_ids must list every zone on the page exactly once")
    slots = sorted(z.order_index for z in zones)
    by_id = {z.id: z for z in zones}
    for slot, zid in zip(slots, zone_ids, strict=True):
        by_id[zid].order_index = slot
        by_id[zid].user_edited = True
    await session.commit()
    return await _page_zones(session, page_id)


async def delete_zone(session: AsyncSession, zone_id: str) -> None:
    zone = await load_zone(session, zone_id)
    doc_id = zone.document_id
    await session.delete(zone)
    await _finish(session, doc_id, [], [zone_id])

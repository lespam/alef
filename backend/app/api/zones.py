from fastapi import APIRouter, HTTPException

from app.api.deps import Session
from app.api.schemas import ZoneCreate, ZoneMerge, ZoneOut, ZoneReorder, ZoneSplit, ZoneUpdate
from app.models import Page
from app.services import zones as svc

router = APIRouter(prefix="/zones", tags=["zones"])


def _bad(exc: Exception) -> HTTPException:
    if isinstance(exc, LookupError):
        return HTTPException(status_code=404, detail="Zone not found")
    return HTTPException(status_code=422, detail=str(exc))


@router.post("", response_model=ZoneOut, status_code=201)
async def create_zone(body: ZoneCreate, session: Session):
    page = await session.get(Page, body.page_id)
    if page is None:
        raise HTTPException(status_code=404, detail="Page not found")
    x0, y0, x1, y1 = body.bbox
    bbox = (min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
    return await svc.create_zone(session, page.id, page.document_id, bbox, body.kind, body.behavior)


@router.patch("/{zone_id}", response_model=ZoneOut)
async def update_zone(zone_id: str, body: ZoneUpdate, session: Session):
    bbox = None
    if body.bbox is not None:
        x0, y0, x1, y1 = body.bbox
        bbox = (min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
    try:
        return await svc.update_zone(
            session,
            zone_id,
            behavior=body.behavior,
            kind=body.kind,
            heading_level=body.heading_level,
            bbox=bbox,
        )
    except (LookupError, svc.ZoneEditError) as exc:
        raise _bad(exc) from exc


@router.delete("/{zone_id}", status_code=204)
async def delete_zone(zone_id: str, session: Session) -> None:
    try:
        await svc.delete_zone(session, zone_id)
    except LookupError as exc:
        raise _bad(exc) from exc


@router.post("/merge", response_model=ZoneOut)
async def merge_zones(body: ZoneMerge, session: Session):
    try:
        return await svc.merge_zones(session, body.zone_ids)
    except (LookupError, svc.ZoneEditError) as exc:
        raise _bad(exc) from exc


@router.post("/{zone_id}/split", response_model=list[ZoneOut])
async def split_zone(zone_id: str, body: ZoneSplit, session: Session):
    try:
        return list(await svc.split_zone(session, zone_id, body.at_word_id))
    except (LookupError, svc.ZoneEditError) as exc:
        raise _bad(exc) from exc


@router.post("/reorder", response_model=list[ZoneOut])
async def reorder_zones(body: ZoneReorder, session: Session):
    try:
        return await svc.reorder_page(session, body.page_id, body.zone_ids)
    except svc.ZoneEditError as exc:
        raise _bad(exc) from exc

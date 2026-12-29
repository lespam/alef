"""Bookmarks: saved places in documents, at most one per page."""

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from app.api.deps import Session
from app.api.schemas import BookmarkIn, BookmarkOut, BookmarkPatch
from app.models import Bookmark, Document, Page, Zone

router = APIRouter(tags=["bookmarks"])


async def _get(session: Session, bookmark_id: str) -> Bookmark:
    b = await session.get(Bookmark, bookmark_id)
    if b is None:
        raise HTTPException(status_code=404, detail="Bookmark not found")
    return b


def _out(b: Bookmark, title: str) -> BookmarkOut:
    out = BookmarkOut.model_validate(b)
    out.document_title = title
    return out


@router.get("/bookmarks", response_model=list[BookmarkOut])
async def list_bookmarks(session: Session, document_id: str | None = None):
    q = (
        select(Bookmark, Document.title)
        .join(Document, Document.id == Bookmark.document_id)
        .order_by(Document.title, Document.id, Bookmark.page_index)
    )
    if document_id:
        q = q.where(Bookmark.document_id == document_id)
    return [_out(b, title) for b, title in (await session.execute(q)).all()]


@router.post("/bookmarks", response_model=BookmarkOut, status_code=201)
async def add_bookmark(body: BookmarkIn, session: Session):
    """Bookmark a place. A second one on the same page moves the first."""
    doc = await session.get(Document, body.document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found")
    page = await session.scalar(
        select(Page.id).where(Page.document_id == doc.id, Page.page_index == body.page_index)
    )
    if page is None:
        raise HTTPException(status_code=422, detail="That page doesn't exist")
    zone = await session.get(Zone, body.zone_id) if body.zone_id else None
    if zone is not None and zone.page_id != page:
        zone = None
    b = await session.scalar(
        select(Bookmark).where(
            Bookmark.document_id == doc.id, Bookmark.page_index == body.page_index
        )
    )
    if b is None:
        b = Bookmark(document_id=doc.id, page_index=body.page_index, label=body.label.strip())
        session.add(b)
    elif body.label.strip():
        b.label = body.label.strip()
    b.zone_id = zone.id if zone else None
    b.y = body.y
    b.snippet = " ".join(zone.text.split())[:200] if zone else ""
    await session.commit()
    await session.refresh(b)
    return _out(b, doc.title)


@router.patch("/bookmarks/{bookmark_id}", response_model=BookmarkOut)
async def rename_bookmark(bookmark_id: str, body: BookmarkPatch, session: Session):
    b = await _get(session, bookmark_id)
    b.label = body.label.strip()
    await session.commit()
    await session.refresh(b)
    doc = await session.get(Document, b.document_id)
    return _out(b, doc.title if doc else "")


@router.delete("/bookmarks/{bookmark_id}", status_code=204)
async def delete_bookmark(bookmark_id: str, session: Session) -> None:
    await session.delete(await _get(session, bookmark_id))
    await session.commit()

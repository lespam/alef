from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from sqlalchemy import select

from app.api.deps import Session
from app.api.schemas import CornellIn, CornellOut, CornellPatch
from app.models import CornellNote, Document
from app.services import study

router = APIRouter(prefix="/cornell", tags=["cornell"])


async def _get(session, note_id: str) -> CornellNote:
    note = await session.get(CornellNote, note_id)
    if note is None:
        raise HTTPException(status_code=404, detail="Cornell notes not found")
    return note


@router.get("", response_model=list[CornellOut])
async def list_notes(session: Session, document_id: str | None = None) -> list[CornellNote]:
    q = select(CornellNote).order_by(CornellNote.updated_at.desc())
    if document_id:
        q = q.where(CornellNote.document_id == document_id)
    return list(await session.scalars(q))


@router.post("", response_model=CornellOut, status_code=201)
async def create(body: CornellIn, session: Session) -> CornellNote:
    doc = None
    if body.document_id:
        doc = await session.get(Document, body.document_id)
        if doc is None:
            raise HTTPException(status_code=404, detail="Document not found")
    rows = []
    if doc and body.from_annotations:
        rows = await study.cornell_rows_from_annotations(session, doc.id, body.colors)
    if not rows:
        rows = [study.new_row()]
    title = body.title or (f"Notes: {doc.title}" if doc else "Cornell notes")
    note = CornellNote(document_id=doc.id if doc else None, title=title, rows=rows, summary="")
    session.add(note)
    await session.commit()
    await session.refresh(note)
    return note


@router.get("/{note_id}", response_model=CornellOut)
async def get(note_id: str, session: Session) -> CornellNote:
    return await _get(session, note_id)


@router.patch("/{note_id}", response_model=CornellOut)
async def update(note_id: str, body: CornellPatch, session: Session) -> CornellNote:
    note = await _get(session, note_id)
    if body.title is not None:
        note.title = body.title
    if body.summary is not None:
        note.summary = body.summary
    if body.rows is not None:
        rows = []
        for r in body.rows:
            row = r.model_dump()
            row["id"] = row["id"] or study.new_row()["id"]
            rows.append(row)
        note.rows = rows
    await session.commit()
    await session.refresh(note)
    return note


@router.post("/{note_id}/sync", response_model=CornellOut)
async def add_new_annotations(note_id: str, session: Session) -> CornellNote:
    """Append rows for annotations made since the sheet was created (others untouched)."""
    note = await _get(session, note_id)
    if not note.document_id:
        return note
    have = {(r.get("source") or {}).get("annotation_id") for r in note.rows or []}
    fresh = [
        r
        for r in await study.cornell_rows_from_annotations(session, note.document_id)
        if r["source"]["annotation_id"] not in have
    ]
    if fresh:
        rows = [r for r in note.rows or [] if r.get("cue") or r.get("note")]
        note.rows = rows + fresh
        await session.commit()
        await session.refresh(note)
    return note


@router.delete("/{note_id}", status_code=204)
async def delete(note_id: str, session: Session) -> None:
    await session.delete(await _get(session, note_id))
    await session.commit()


@router.get("/{note_id}/export")
async def export(note_id: str, session: Session) -> Response:
    note = await _get(session, note_id)
    title = await study.document_title(session, note.document_id)
    md = study.cornell_markdown(note, title)
    safe = "".join(c for c in note.title if c.isalnum() or c in " -_").strip() or "cornell"
    return Response(
        md,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{safe}.md"'},
    )

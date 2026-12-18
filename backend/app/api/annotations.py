import asyncio
import re

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy import select

from app.api.deps import Session
from app.api.locks import require
from app.api.schemas import (
    AnnotationIn,
    AnnotationOut,
    AnnotationPatch,
    BubbleCheckIn,
    BubbleCheckOut,
    HighlightColorOut,
    HighlightColorPatch,
    StudyOutline,
)
from app.config import get_settings
from app.models import Annotation, AnnotationType, Document, HighlightColor, Page
from app.services import annotations as svc
from app.services import ingest, pdf_export

router = APIRouter(tags=["annotations"])

AUDIO_TYPES = {
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mp4": "m4a",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
}
MAX_AUDIO_BYTES = 50 * 1024 * 1024


def _out(a: Annotation) -> AnnotationOut:
    out = AnnotationOut.model_validate(a)
    out.has_audio = bool(a.audio_path)
    return out


async def _get(session, annotation_id: str) -> Annotation:
    a = await session.get(Annotation, annotation_id)
    if a is None:
        raise HTTPException(status_code=404, detail="Annotation not found")
    return a


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(status_code=422, detail=str(exc))


@router.get("/documents/{document_id}/annotations", response_model=list[AnnotationOut])
async def list_annotations(
    document_id: str,
    session: Session,
    page: int | None = None,
    type: list[AnnotationType] | None = Query(None),  # noqa: A002, B008
):
    q = select(Annotation).where(Annotation.document_id == document_id)
    if page is not None:
        q = q.where(Annotation.page_index == page)
    if type:
        q = q.where(Annotation.type.in_(type))
    rows = await session.scalars(q.order_by(Annotation.page_index, Annotation.created_at))
    return [_out(a) for a in rows]


@router.post("/annotations", response_model=AnnotationOut, status_code=201)
async def create_annotation(body: AnnotationIn, session: Session):
    if await session.get(Document, body.document_id) is None:
        raise HTTPException(status_code=404, detail="Document not found")
    try:
        await svc.check_color(session, body.type, body.color_key)
        anchor, quoted = await svc.resolve_anchor(session, body.document_id, body.type, body.anchor)
        payload = svc.validate_body(body.type, body.body)
    except svc.AnnotationError as exc:
        raise _bad(exc) from exc
    a = Annotation(
        document_id=body.document_id,
        page_index=body.page_index,
        type=body.type,
        color_key=body.color_key,
        quoted_text=quoted,
        anchor=anchor,
        body=payload,
        tags=body.tags,
    )
    session.add(a)
    await session.commit()
    await session.refresh(a)
    return _out(a)


@router.patch("/annotations/{annotation_id}", response_model=AnnotationOut)
async def update_annotation(annotation_id: str, body: AnnotationPatch, session: Session):
    a = await _get(session, annotation_id)
    try:
        if "color_key" in body.model_fields_set:
            await svc.check_color(session, a.type, body.color_key)
            a.color_key = body.color_key
        if body.anchor is not None:
            a.anchor, quoted = await svc.resolve_anchor(session, a.document_id, a.type, body.anchor)
            if quoted is not None:
                a.quoted_text = quoted
        if body.body is not None:
            a.body = svc.validate_body(a.type, {**(a.body or {}), **body.body})
        if body.tags is not None:
            a.tags = body.tags
    except svc.AnnotationError as exc:
        raise _bad(exc) from exc
    await session.commit()
    await session.refresh(a)
    return _out(a)


@router.delete("/annotations/{annotation_id}", status_code=204)
async def delete_annotation(annotation_id: str, session: Session) -> None:
    a = await _get(session, annotation_id)
    if a.audio_path:
        (get_settings().data_dir / a.audio_path).unlink(missing_ok=True)
    await session.delete(a)
    await session.commit()


@router.post("/annotations/{annotation_id}/audio", response_model=AnnotationOut)
async def upload_voice(
    annotation_id: str,
    session: Session,
    file: UploadFile = File(...),  # noqa: B008
    duration_s: float = Query(0, ge=0),
):
    a = await _get(session, annotation_id)
    if a.type != AnnotationType.VOICE_NOTE:
        raise HTTPException(status_code=422, detail="Only voice notes take audio")
    ctype = (file.content_type or "").split(";")[0].strip()
    ext = AUDIO_TYPES.get(ctype)
    if ext is None:
        raise HTTPException(status_code=415, detail=f"Unsupported audio type '{ctype}'")
    data = await file.read()
    if not data or len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Recording is empty or larger than 50 MB")
    folder = get_settings().audio_dir / "notes"
    folder.mkdir(parents=True, exist_ok=True)
    if a.audio_path:
        (get_settings().data_dir / a.audio_path).unlink(missing_ok=True)
    path = folder / f"{a.id}.{ext}"
    path.write_bytes(data)
    a.audio_path = str(path.relative_to(get_settings().data_dir))
    a.body = {**(a.body or {}), "duration_s": duration_s, "mime": ctype}
    await session.commit()
    await session.refresh(a)
    return _out(a)


@router.get("/annotations/{annotation_id}/audio")
async def voice_audio(annotation_id: str, session: Session) -> FileResponse:
    a = await _get(session, annotation_id)
    path = get_settings().data_dir / a.audio_path if a.audio_path else None
    if path is None or not path.exists():
        raise HTTPException(status_code=404, detail="No recording")
    return FileResponse(path, media_type=(a.body or {}).get("mime") or "audio/webm")


@router.post("/annotations/{annotation_id}/check", response_model=BubbleCheckOut)
async def check_bubble(annotation_id: str, body: BubbleCheckIn, session: Session) -> dict:
    a = await _get(session, annotation_id)
    if a.type != AnnotationType.BUBBLE_NOTE:
        raise HTTPException(status_code=422, detail="Only bubble notes can be checked")
    return svc.check_answer(a.body, body.response)


@router.get("/documents/{document_id}/study-outline", response_model=StudyOutline)
async def study_outline(
    document_id: str,
    session: Session,
    color: list[str] | None = Query(None),  # noqa: B008
):
    try:
        return await svc.study_outline(session, document_id, colors=color)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="Document not found") from exc


@router.patch("/highlight-colors/{key}", response_model=HighlightColorOut)
async def update_color(key: str, body: HighlightColorPatch, session: Session) -> HighlightColor:
    c = await session.get(HighlightColor, key)
    if c is None:
        raise HTTPException(status_code=404, detail="Color not found")
    if body.label is not None:
        c.label = body.label
    if body.color is not None:
        c.color = body.color.upper()
    await session.commit()
    return c


@router.post(
    "/annotations/{annotation_id}/transcribe",
    response_model=AnnotationOut,
    dependencies=[require("dictation")],
)
async def transcribe_voice_note(
    annotation_id: str, session: Session, language: str = "", cloud: bool = True
) -> AnnotationOut:
    """Transcribe a voice note (local Whisper, else Gemini) into ``body.transcript``."""
    import asyncio

    from app.services import stt

    a = await _get(session, annotation_id)
    path = get_settings().data_dir / a.audio_path if a.audio_path else None
    if path is None or not path.exists():
        raise HTTPException(status_code=404, detail="No recording")
    mime = (a.body or {}).get("mime") or "audio/webm"
    try:
        res = await asyncio.to_thread(
            stt.transcribe, path.read_bytes(), mime, language or None, cloud
        )
    except stt.SttUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    a.body = {**(a.body or {}), "transcript": res["text"]}
    await session.commit()
    await session.refresh(a)
    return _out(a)


@router.get(
    "/documents/{document_id}/annotated.pdf",
    dependencies=[require("connectors")],
    responses={200: {"content": {"application/pdf": {}}}},
)
async def annotated_pdf(document_id: str, session: Session) -> Response:
    """The document's PDF with every mark as a real PDF annotation (original untouched)."""
    doc = await session.get(Document, document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found")
    render = (doc.meta or {}).get("render_pdf")
    if not render:
        raise HTTPException(status_code=404, detail="This document has no paginated rendition")
    pages = list(await session.scalars(select(Page).where(Page.document_id == document_id)))
    items = list(
        await session.scalars(select(Annotation).where(Annotation.document_id == document_id))
    )
    palette = list(await session.scalars(select(HighlightColor)))
    data = ingest.absolute(render).read_bytes()
    out, count = await asyncio.to_thread(pdf_export.render, data, pages, items, palette, doc.title)
    stem = re.sub(r'[\\/:*?"<>|]+', " ", doc.title or "document").strip() or "document"
    ascii_name = stem.encode("ascii", "ignore").decode() or "document"
    return Response(
        out,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{ascii_name} (annotated).pdf"',
            "X-Annotation-Count": str(count),
        },
    )

from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.api.deps import Session
from app.api.schemas import (
    DocumentDetail,
    DocumentOut,
    HighlightColorOut,
    PageLayoutOut,
    PageOut,
    SearchHit,
)
from app.db import SessionLocal
from app.models import Document, HighlightColor, Page, SourceType, Zone
from app.services import ingest, search_index

router = APIRouter(tags=["library"])

MAX_UPLOAD_BYTES = 512 * 1024 * 1024


def _detail(doc: Document) -> DocumentDetail:
    out = DocumentDetail.model_validate(doc)
    out.has_pdf = bool((doc.meta or {}).get("render_pdf"))
    return out


async def _get_doc(session, document_id: str) -> Document:
    doc = await session.get(Document, document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return doc


async def _ingest_in_background(document_id: str) -> None:
    async with SessionLocal() as session:
        await ingest.run_ingestion(session, document_id)


@router.get("/documents", response_model=list[DocumentOut])
async def list_documents(session: Session) -> list[Document]:
    rows = await session.scalars(select(Document).order_by(Document.updated_at.desc()))
    return list(rows)


@router.post("/documents/import", response_model=DocumentDetail, status_code=202)
async def import_document(
    session: Session,
    background: BackgroundTasks,
    file: UploadFile = File(...),  # noqa: B008 - FastAPI idiom
    language: str = Form("en"),
) -> DocumentDetail:
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="The uploaded file is empty")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File is larger than 512 MB")
    try:
        doc, created = await ingest.create_document(
            session, file.filename or "upload", data, language
        )
    except ingest.UnsupportedFormat as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    if created:
        background.add_task(_ingest_in_background, doc.id)
    return _detail(doc)


@router.get("/documents/{document_id}", response_model=DocumentDetail)
async def get_document(document_id: str, session: Session) -> DocumentDetail:
    return _detail(await _get_doc(session, document_id))


@router.post("/documents/{document_id}/reprocess", response_model=DocumentDetail, status_code=202)
async def reprocess_document(
    document_id: str, session: Session, background: BackgroundTasks
) -> DocumentDetail:
    doc = await _get_doc(session, document_id)
    if doc.source_type == SourceType.PDF and (doc.meta or {}).get("translation"):
        # Its words come from the translator; reading them back from the PDF would be worse.
        raise HTTPException(status_code=409, detail="Translate the original again instead.")
    background.add_task(_ingest_in_background, doc.id)
    return _detail(doc)


@router.delete("/documents/{document_id}", status_code=204)
async def delete_document(document_id: str, session: Session) -> None:
    await ingest.delete_document(session, await _get_doc(session, document_id))


@router.get("/documents/{document_id}/file")
async def document_file(document_id: str, session: Session) -> FileResponse:
    """The PDF rendered by PDF.js (original PDF, or converted EPUB/image)."""
    doc = await _get_doc(session, document_id)
    render = (doc.meta or {}).get("render_pdf")
    if not render:
        raise HTTPException(status_code=404, detail="This document has no paginated rendition")
    return FileResponse(ingest.absolute(render), media_type="application/pdf")


@router.get("/documents/{document_id}/pages", response_model=list[PageOut])
async def list_pages(document_id: str, session: Session) -> list[Page]:
    await _get_doc(session, document_id)
    rows = await session.scalars(
        select(Page).where(Page.document_id == document_id).order_by(Page.page_index)
    )
    return list(rows)


@router.get("/documents/{document_id}/pages/{page_index}/layout", response_model=PageLayoutOut)
async def page_layout(document_id: str, page_index: int, session: Session) -> dict:
    page = await session.scalar(
        select(Page).where(Page.document_id == document_id, Page.page_index == page_index)
    )
    if page is None:
        raise HTTPException(status_code=404, detail="Page not found")
    zones = await session.scalars(
        select(Zone)
        .where(Zone.page_id == page.id)
        .order_by(Zone.order_index)
        .options(selectinload(Zone.words))
    )
    return {"page": page, "zones": list(zones)}


@router.get("/documents/{document_id}/pages/{page_index}/image")
async def page_image(
    document_id: str,
    page_index: int,
    session: Session,
    scale: float = Query(1.5, ge=0.25, le=4.0),
) -> FileResponse:
    """PNG render of a page (thumbnails, image-only views). Cached on disk per scale."""
    import pymupdf

    doc = await _get_doc(session, document_id)
    render = (doc.meta or {}).get("render_pdf")
    if not render or not 0 <= page_index < doc.page_count:
        raise HTTPException(status_code=404, detail="Page not found")
    out = ingest.document_dir(doc.id) / "pages" / f"{page_index}@{scale:g}x.png"
    if not out.exists():
        out.parent.mkdir(parents=True, exist_ok=True)
        with pymupdf.open(ingest.absolute(render)) as pdf:
            pix = pdf[page_index].get_pixmap(matrix=pymupdf.Matrix(scale, scale))
            pix.save(out)
    return FileResponse(out, media_type="image/png")


@router.get("/search", response_model=list[SearchHit])
async def search(session: Session, q: str = Query(min_length=1), limit: int = 20) -> list[dict]:
    return await search_index.search(session, q, min(limit, 100))


@router.get("/highlight-colors", response_model=list[HighlightColorOut])
async def list_highlight_colors(session: Session) -> list[HighlightColor]:
    rows = await session.scalars(select(HighlightColor).order_by(HighlightColor.order_index))
    return list(rows)

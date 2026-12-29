"""Document import pipeline: store → (convert to PDF) → layout → persist → index.

Paginated sources (PDF, EPUB, images) end up as a PDF that the frontend renders with
PDF.js (``Document.meta["render_pdf"]``). Reflowable sources (TXT, MD, HTML, DOCX)
become virtual pages shown in the Reflowed Reader View.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import shutil
from pathlib import Path

import pymupdf
from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import Document, DocumentStatus, Page, SourceType, Word, Zone
from app.services import docling_layout, pdf_extract, text_extract
from app.services.layout import PageLayout, build_words, mark_running_heads
from app.services.search_index import reindex_zones, remove_document

log = logging.getLogger(__name__)

EXTENSIONS: dict[str, SourceType] = {
    ".pdf": SourceType.PDF,
    ".epub": SourceType.EPUB,
    ".docx": SourceType.DOCX,
    ".md": SourceType.MARKDOWN,
    ".markdown": SourceType.MARKDOWN,
    ".txt": SourceType.TXT,
    ".text": SourceType.TXT,
    ".html": SourceType.HTML,
    ".htm": SourceType.HTML,
    ".png": SourceType.IMAGE,
    ".jpg": SourceType.IMAGE,
    ".jpeg": SourceType.IMAGE,
    ".tif": SourceType.IMAGE,
    ".tiff": SourceType.IMAGE,
    ".bmp": SourceType.IMAGE,
    ".gif": SourceType.IMAGE,
    ".webp": SourceType.IMAGE,
}
PAGINATED = {SourceType.PDF, SourceType.EPUB, SourceType.IMAGE}
TESSERACT_LANGS = {"en": "eng", "es": "spa", "fr": "fra", "de": "deu", "it": "ita", "pt": "por"}


class UnsupportedFormat(ValueError):
    pass


def detect_source_type(filename: str) -> SourceType:
    ext = Path(filename).suffix.lower()
    if ext not in EXTENSIONS:
        supported = ", ".join(sorted(EXTENSIONS))
        raise UnsupportedFormat(f"Unsupported file type '{ext}'. Supported: {supported}")
    return EXTENSIONS[ext]


def document_dir(document_id: str) -> Path:
    return get_settings().documents_dir / document_id


def rel(path: Path) -> str:
    return str(path.relative_to(get_settings().data_dir))


def absolute(rel_path: str) -> Path:
    return get_settings().data_dir / rel_path


async def create_document(
    session: AsyncSession, filename: str, data: bytes, language: str = "en"
) -> tuple[Document, bool]:
    """Store the upload and create a PENDING document. Returns (document, created).

    Identical bytes return the existing document instead of importing twice.
    """
    source_type = detect_source_type(filename)
    digest = hashlib.sha256(data).hexdigest()
    existing = await session.scalar(select(Document).where(Document.sha256 == digest))
    if existing is not None and existing.status != DocumentStatus.FAILED:
        return existing, False

    doc = Document(
        title=Path(filename).stem.replace("_", " ").strip() or "Untitled",
        source_type=source_type,
        language=language,
        sha256=digest,
        status=DocumentStatus.PENDING,
        meta={"original_filename": filename},
    )
    session.add(doc)
    await session.flush()
    folder = document_dir(doc.id)
    folder.mkdir(parents=True, exist_ok=True)
    original = folder / f"original{Path(filename).suffix.lower()}"
    original.write_bytes(data)
    doc.file_path = rel(original)
    await session.commit()
    return doc, True


# ------------------------------------------------------------------- extraction


def _to_pdf(src: Path, source_type: SourceType, out: Path) -> Path:
    if source_type == SourceType.PDF:
        return src
    with pymupdf.open(src) as d:
        pdf_bytes = d.convert_to_pdf()
    out.write_bytes(pdf_bytes)
    return out


def _pdf_metadata(pdf: Path) -> dict[str, str]:
    with pymupdf.open(pdf) as d:
        md = d.metadata or {}
    return {k: v for k, v in md.items() if isinstance(v, str) and v.strip()}


def extract_layout(doc: Document) -> tuple[list[PageLayout], dict]:
    """Synchronous, CPU-bound. Run in a worker thread."""
    src = absolute(doc.file_path or "")
    meta: dict = {}
    if doc.source_type in PAGINATED:
        pdf = _to_pdf(src, doc.source_type, src.parent / "render.pdf")
        meta["render_pdf"] = rel(pdf)
        meta["pdf_metadata"] = _pdf_metadata(pdf)
        lang = TESSERACT_LANGS.get(doc.language[:2], "eng")
        pages = pdf_extract.extract_pymupdf(pdf, ocr_language=lang)
        if docling_layout.docling_available():
            try:
                ddoc = docling_layout.convert(pdf)
                pages, approx = docling_layout.merge_with_pymupdf(ddoc, pages)
                meta["layout_engine"] = "docling"
                meta["approximate_word_boxes"] = approx
            except Exception as exc:  # keep the PyMuPDF result rather than fail
                log.exception("Docling failed, falling back to PyMuPDF heuristics")
                meta["layout_engine"] = "pymupdf"
                meta["docling_error"] = str(exc)
                mark_running_heads(pages)
        else:
            meta["layout_engine"] = "pymupdf"
            mark_running_heads(pages)
        meta["needs_ocr"] = [
            i for i, p in enumerate(pages) if not p.zones or all(not z.words for z in p.zones)
        ]
        return pages, meta

    raw = src.read_bytes()
    meta["layout_engine"] = "reflow"
    if doc.source_type == SourceType.DOCX:
        blocks, title = text_extract.docx_blocks(src)
    elif doc.source_type in (SourceType.HTML, SourceType.WEB_CLIP):
        blocks, title = text_extract.html_blocks(raw.decode("utf-8", errors="replace"))
    elif doc.source_type == SourceType.MARKDOWN:
        blocks, title = text_extract.markdown_blocks(raw.decode("utf-8", errors="replace")), None
    else:
        blocks, title = text_extract.plain_blocks(raw.decode("utf-8", errors="replace")), None
    if title:
        meta["pdf_metadata"] = {"title": title}
    return text_extract.paginate(blocks), meta


# ------------------------------------------------------------------- persistence


async def persist_layout(session: AsyncSession, doc: Document, pages: list[PageLayout]) -> None:
    await remove_document(session, doc.id)
    await session.execute(delete(Page).where(Page.document_id == doc.id))
    await session.flush()

    order = 0
    zones: list[Zone] = []
    word_rows: list[dict] = []
    for idx, layout in enumerate(pages):
        page = Page(
            document_id=doc.id,
            page_index=idx,
            width=layout.width,
            height=layout.height,
            rotation=layout.rotation,
            ocr_applied=layout.ocr_applied,
        )
        session.add(page)
        await session.flush()
        for raw in layout.zones:
            text, built = build_words(raw.words)
            bbox = raw.bbox
            zone = Zone(
                document_id=doc.id,
                page_id=page.id,
                order_index=order,
                kind=raw.kind,
                behavior=raw.behavior,
                heading_level=raw.heading_level,
                text=raw.text_override or text,
                x0=bbox[0] if bbox else None,
                y0=bbox[1] if bbox else None,
                x1=bbox[2] if bbox else None,
                y1=bbox[3] if bbox else None,
            )
            session.add(zone)
            zones.append(zone)
            order += 1
            await session.flush()
            for w in built:
                word_rows.append(
                    {
                        "id": _uuid(),
                        "zone_id": zone.id,
                        "order_index": w.order_index,
                        "line_index": w.line_index,
                        "sentence_index": w.sentence_index,
                        "char_start": w.char_start,
                        "char_end": w.char_end,
                        "text": w.text,
                        "x0": w.bbox[0] if w.bbox else None,
                        "y0": w.bbox[1] if w.bbox else None,
                        "x1": w.bbox[2] if w.bbox else None,
                        "y1": w.bbox[3] if w.bbox else None,
                    }
                )
    if word_rows:
        await session.execute(insert(Word), word_rows)
    await reindex_zones(session, zones)
    doc.page_count = len(pages)


async def run_ingestion(session: AsyncSession, document_id: str) -> Document:
    doc = await session.get(Document, document_id)
    if doc is None:
        raise LookupError(document_id)
    doc.status = DocumentStatus.PROCESSING
    doc.error = None
    await session.commit()
    try:
        pages, meta = await asyncio.to_thread(extract_layout, doc)
        await persist_layout(session, doc, pages)
        md = meta.get("pdf_metadata", {})
        if md.get("title"):
            doc.title = md["title"][:512]
        if md.get("author"):
            doc.author = md["author"][:512]
        doc.meta = {**(doc.meta or {}), **meta}
        doc.status = DocumentStatus.READY
    except Exception as exc:
        log.exception("Ingestion failed for %s", document_id)
        await session.rollback()
        doc = await session.get(Document, document_id)
        assert doc is not None
        doc.status = DocumentStatus.FAILED
        doc.error = f"{type(exc).__name__}: {exc}"
    await session.commit()
    return doc


async def delete_document(session: AsyncSession, doc: Document) -> None:
    await remove_document(session, doc.id)
    await session.delete(doc)
    await session.commit()
    shutil.rmtree(document_dir(doc.id), ignore_errors=True)


def _uuid() -> str:
    import uuid

    return str(uuid.uuid4())

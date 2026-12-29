"""Translation jobs: plan → translate (resumable) → build → a new library document."""

from __future__ import annotations

import asyncio
import hashlib
import logging
from pathlib import Path

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.db import SessionLocal
from app.models import (
    Document,
    DocumentStatus,
    JobStatus,
    Page,
    SourceType,
    TranslationJob,
    TranslationMemory,
    Zone,
)
from app.services import ingest
from app.services.ai.routing import Route
from app.services.layout import RawWord
from app.services.translation import engine, files, pdf_document
from app.services.translation.segments import (
    TARGETS,
    Segment,
    detect_language,
    escape,
    strip_tags,
    translatable,
)

log = logging.getLogger(__name__)
_tasks: dict[str, asyncio.Task] = {}
_one_at_a_time = asyncio.Semaphore(1)


class CannotTranslate(ValueError):
    """The request makes no sense for this document (message is for the reader)."""


async def source_language(session: AsyncSession, doc: Document) -> str | None:
    """Detected from the text; ``Document.language`` is only what the import form said."""
    rows = await session.scalars(
        select(Zone.text)
        .where(Zone.document_id == doc.id, func.length(Zone.text) > 40)
        .order_by(Zone.order_index)
        .limit(60)
    )
    return detect_language("\n".join(rows))


async def start(session: AsyncSession, doc: Document, target: str, route: Route) -> TranslationJob:
    if doc.status != DocumentStatus.READY:
        raise CannotTranslate("Wait until the document has finished importing.")
    if await source_language(session, doc) == target:
        raise CannotTranslate(f"This document is already in {TARGETS[target]}.")
    active = await session.scalar(
        select(TranslationJob).where(
            TranslationJob.document_id == doc.id,
            TranslationJob.target_language == target,
            TranslationJob.status.in_([JobStatus.QUEUED, JobStatus.RUNNING]),
        )
    )
    if active is not None and active.id in _tasks:
        return active
    job = TranslationJob(
        document_id=doc.id, target_language=target, provider=route.provider, model=route.model
    )
    session.add(job)
    await session.commit()
    task = asyncio.create_task(_run(job.id, route))
    _tasks[job.id] = task
    task.add_done_callback(lambda _t, jid=job.id: _tasks.pop(jid, None))
    return job


async def cancel(session: AsyncSession, job: TranslationJob) -> None:
    if task := _tasks.get(job.id):
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    await session.refresh(job)
    if job.status in (JobStatus.QUEUED, JobStatus.RUNNING):
        job.status = JobStatus.CANCELLED
        await session.commit()


async def mark_interrupted(session: AsyncSession) -> None:
    """On startup: jobs that were running when the app closed can be continued."""
    await session.execute(
        update(TranslationJob)
        .where(TranslationJob.status.in_([JobStatus.QUEUED, JobStatus.RUNNING]))
        .values(
            status=JobStatus.FAILED,
            error="The app closed before this finished. Translate again to continue.",
        )
    )
    await session.commit()


async def _run(job_id: str, route: Route) -> None:
    async with SessionLocal() as session:
        job = await session.get(TranslationJob, job_id)
        if job is None:
            return
        try:
            async with _one_at_a_time:
                job.status = JobStatus.RUNNING
                await session.commit()
                result = await _translate(session, job, route)
                job.result_document_id = result.id
                job.status = JobStatus.DONE
                await session.commit()
        except asyncio.CancelledError:
            await session.rollback()
            await _finish(job_id, JobStatus.CANCELLED, None)
            raise
        except Exception as exc:
            log.exception("Translation %s failed", job_id)
            await session.rollback()
            await _finish(job_id, JobStatus.FAILED, str(exc) or type(exc).__name__)


async def _finish(job_id: str, status: JobStatus, error: str | None) -> None:
    async with SessionLocal() as session:
        await session.execute(
            update(TranslationJob)
            .where(TranslationJob.id == job_id)
            .values(status=status, error=error)
        )
        await session.commit()


def _memory_key(text: str, route: Route, target: str) -> str:
    raw = "\x1f".join((route.provider, route.model, target, text))
    return hashlib.sha256(raw.encode()).hexdigest()


async def _fill(
    session: AsyncSession,
    job: TranslationJob,
    segments: list[Segment],
    route: Route,
    source: str | None,
) -> int:
    """Translate every distinct text once, reusing the translation memory."""
    target = job.target_language
    first: dict[str, Segment] = {}
    for s in segments:
        if translatable(s.text):
            first.setdefault(s.text, s)
    unique = list(first.values())
    keys = {s.text: _memory_key(s.text, route, target) for s in unique}
    known: dict[str, str] = {}
    wanted = list(keys.values())
    for i in range(0, len(wanted), 500):
        rows = await session.execute(
            select(TranslationMemory.key, TranslationMemory.text).where(
                TranslationMemory.key.in_(wanted[i : i + 500])
            )
        )
        known.update({key: text for key, text in rows})
    for s in unique:
        s.translation = known.get(keys[s.text])
    todo = [s for s in unique if s.translation is None]
    job.total, job.done = len(unique), len(unique) - len(todo)
    await session.commit()
    saving = asyncio.Lock()

    async def on_done(finished: list[Segment]) -> None:
        async with saving:
            for s in finished:
                await session.merge(TranslationMemory(key=keys[s.text], text=s.translation or ""))
            job.done += len(finished)
            await session.commit()

    failed = await engine.translate_segments(todo, route, source, target, on_done)
    for s in segments:
        if s.text in first:
            s.translation = first[s.text].translation
    return failed


async def _source_zones(session: AsyncSession, doc: Document):
    pages = await session.scalars(
        select(Page)
        .where(Page.document_id == doc.id)
        .order_by(Page.page_index)
        .options(selectinload(Page.zones).selectinload(Zone.words))
    )

    def box(o) -> tuple[float, float, float, float] | None:
        return None if o.x0 is None else (o.x0, o.y0, o.x1, o.y1)

    return [
        [
            pdf_document.SourceZone(
                z.kind,
                z.behavior,
                z.heading_level,
                box(z),
                [RawWord(w.text, box(w), (zi, w.line_index)) for w in z.words],
            )
            for zi, z in enumerate(sorted(p.zones, key=lambda z: z.order_index))
        ]
        for p in pages
    ]


async def _translate(session: AsyncSession, job: TranslationJob, route: Route) -> Document:
    doc = await session.get(Document, job.document_id)
    if doc is None:
        raise CannotTranslate("The original document was deleted.")
    target = job.target_language
    source = await source_language(session, doc)
    render = (doc.meta or {}).get("render_pdf")
    title = Segment(-1, escape(doc.title))
    info = {
        "source_id": doc.id,
        "source_title": doc.title,
        "source_language": source,
        "language": target,
        "provider": route.provider,
        "model": route.model,
    }

    def with_title(segments: list[Segment]) -> list[Segment]:
        numbered = [title, *segments]
        for i, s in enumerate(numbered):
            s.id = i
        return numbered

    if render:
        path = str(ingest.absolute(render))
        zones = await _source_zones(session, doc)
        plan = await asyncio.to_thread(pdf_document.plan, path, zones)
        if not plan.segments:
            raise CannotTranslate(
                "There is no readable text in this document. Scans need text recognition first."
            )
        info["kept_original"] = await _fill(session, job, with_title(plan.segments), route, source)
        name = strip_tags(title.translation or title.text)
        data, layouts = await asyncio.to_thread(pdf_document.build, path, plan, zones, name, target)
        info["scanned_pages"] = plan.scanned_pages
        return await _store_pdf(session, doc, data, layouts, name, info)

    path = ingest.absolute(doc.file_path or "")
    raw = await asyncio.to_thread(path.read_bytes)
    segments, write = await asyncio.to_thread(files.plan, doc.source_type, raw, target)
    if not segments:
        raise CannotTranslate("There is no text to translate in this document.")
    info["kept_original"] = await _fill(session, job, with_title(segments), route, source)
    data = await asyncio.to_thread(write)
    name = strip_tags(title.translation or title.text)
    out, created = await ingest.create_document(session, f"{target}{path.suffix}", data, target)
    if created:
        out.title, out.author = name[:512], doc.author
        out.meta = {**(out.meta or {}), "translation": info}
        await session.commit()
        out = await ingest.run_ingestion(session, out.id)
        out.title = name[:512]
        await session.commit()
        if out.status == DocumentStatus.FAILED:
            raise RuntimeError(out.error or "The translated file could not be opened")
    return out


async def _store_pdf(
    session: AsyncSession, doc: Document, data: bytes, layouts: list, name: str, info: dict
) -> Document:
    out = Document(
        title=name[:512],
        author=doc.author,
        source_type=SourceType.PDF,
        language=info["language"],
        sha256=hashlib.sha256(data).hexdigest(),
        status=DocumentStatus.READY,
    )
    session.add(out)
    await session.flush()
    path: Path = ingest.document_dir(out.id) / "original.pdf"
    path.parent.mkdir(parents=True, exist_ok=True)
    await asyncio.to_thread(path.write_bytes, data)
    out.file_path = ingest.rel(path)
    out.meta = {
        "render_pdf": out.file_path,
        "layout_engine": "translation",
        "translation": info,
        "needs_ocr": [i for i, p in enumerate(layouts) if not any(z.words for z in p.zones)],
    }
    await ingest.persist_layout(session, out, layouts)
    await session.commit()
    return out

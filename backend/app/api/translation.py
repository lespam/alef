"""Translate whole documents, keeping their layout. Locked by the ``translation`` feature."""

import re
from urllib.parse import quote

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy import select

from app.api.deps import Session
from app.api.library import _get_doc
from app.api.locks import require
from app.api.schemas import TranslateIn, TranslationJobOut
from app.models import Document, TranslationJob
from app.services import ingest
from app.services.ai import providers, routing
from app.services.translation import jobs
from app.services.translation.segments import TARGETS

router = APIRouter(tags=["translation"])
_NATIVE = {"es": "Español", "en": "English", "fr": "Français", "de": "Deutsch", "hi": "हिन्दी"}


@router.get("/translation/languages")
async def languages() -> list[dict]:
    return [{"code": c, "label": _NATIVE.get(c, n), "english": n} for c, n in TARGETS.items()]


@router.get("/documents/{document_id}/translations")
async def translations(document_id: str, session: Session) -> dict:
    """The document's family: original, finished translations and the latest jobs."""
    doc = await _get_doc(session, document_id)
    info = (doc.meta or {}).get("translation") or {}
    original = await session.get(Document, info["source_id"]) if info.get("source_id") else doc
    family = []
    if original is not None:
        family = [
            {
                "id": original.id,
                "title": original.title,
                "language": await jobs.source_language(session, original) or original.language,
                "original": True,
            }
        ]
        others = await session.scalars(
            select(Document)
            .where(Document.meta["translation"]["source_id"].as_string() == original.id)
            .order_by(Document.created_at)
        )
        family += [
            {"id": d.id, "title": d.title, "language": d.language, "original": False}
            for d in others
        ]
    rows = await session.scalars(
        select(TranslationJob)
        .where(TranslationJob.document_id == (original or doc).id)
        .order_by(TranslationJob.created_at.desc())
        .limit(10)
    )
    return {
        "documents": family,
        "jobs": [TranslationJobOut.model_validate(j) for j in rows],
        "kept_original": info.get("kept_original", 0),
    }


@router.post(
    "/documents/{document_id}/translate",
    response_model=TranslationJobOut,
    status_code=202,
    dependencies=[require("translation")],
)
async def translate(document_id: str, body: TranslateIn, session: Session) -> TranslationJob:
    doc = await _get_doc(session, document_id)
    if body.language not in TARGETS:
        raise HTTPException(status_code=422, detail="That language is not available yet.")
    try:
        if body.provider:  # chosen in the dialog: never fall back to another one silently
            if not providers.available(body.provider):
                raise routing.NoProvider(f"{body.provider.title()} is not available right now.")
            configured = await routing.configured(session, "translate")
            model = (
                configured.model
                if configured.provider == body.provider
                else providers.DEFAULT_CHAT_MODELS[body.provider]
            )
            route = routing.Route("translate", body.provider, model)
        else:
            route = await routing.resolve(session, "translate")
        return await jobs.start(session, doc, body.language, route)
    except routing.NoProvider as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except jobs.CannotTranslate as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


async def _job(session: Session, job_id: str) -> TranslationJob:
    job = await session.get(TranslationJob, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Translation not found")
    return job


@router.get("/translations/{job_id}", response_model=TranslationJobOut)
async def translation_status(job_id: str, session: Session) -> TranslationJob:
    return await _job(session, job_id)


@router.post("/translations/{job_id}/cancel", response_model=TranslationJobOut)
async def cancel(job_id: str, session: Session) -> TranslationJob:
    job = await _job(session, job_id)
    await jobs.cancel(session, job)
    return job


@router.get("/documents/{document_id}/download")
async def download(document_id: str, session: Session) -> FileResponse:
    """The document's own file (for a translation: the translated PDF, .docx, …)."""
    doc = await _get_doc(session, document_id)
    if not doc.file_path or not ingest.absolute(doc.file_path).exists():
        raise HTTPException(status_code=404, detail="The file is missing")
    path = ingest.absolute(doc.file_path)
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", doc.title).strip()[:120] or "document"
    if (doc.meta or {}).get("translation"):
        name += f" ({doc.language})"
    # attachment, always: a stored HTML file must never run on the app's own origin
    disposition = f"attachment; filename*=UTF-8''{quote(name + path.suffix)}"
    return FileResponse(path, headers={"Content-Disposition": disposition})

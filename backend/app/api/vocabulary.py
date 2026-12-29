import asyncio

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from sqlalchemy import select

from app.api.deps import Session
from app.api.schemas import VocabFromAnnotations, VocabIn, VocabOut, VocabPatch
from app.models import Annotation, Document, VocabularyEntry
from app.services import reference, study

router = APIRouter(prefix="/vocabulary", tags=["vocabulary"])


async def _get(session, entry_id: str) -> VocabularyEntry:
    e = await session.get(VocabularyEntry, entry_id)
    if e is None:
        raise HTTPException(status_code=404, detail="Vocabulary entry not found")
    return e


def _fill(entry: VocabularyEntry, info: dict) -> None:
    entry.term = info["term"] or entry.term
    defs = info["definitions"]
    entry.definition = info["simple_definition"] or (
        f"({defs[0]['pos']}) {defs[0]['text']}"
        if defs and defs[0]["pos"]
        else defs[0]["text"]
        if defs
        else None
    )
    entry.syllables = info["syllables"]
    entry.phonetic = info["phonetic"]
    entry.synonyms = info["synonyms"]
    entry.icon = info["icon"]
    entry.translation = info["translation"]
    entry.translation_language = info["translation_language"]


async def _doc(session, document_id: str | None) -> Document | None:
    if not document_id:
        return None
    doc = await session.get(Document, document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return doc


@router.get("", response_model=list[VocabOut])
async def list_entries(session: Session, document_id: str | None = None) -> list[VocabularyEntry]:
    q = select(VocabularyEntry).order_by(VocabularyEntry.term)
    if document_id:
        q = q.where(VocabularyEntry.document_id == document_id)
    return list(await session.scalars(q))


@router.post("", response_model=VocabOut, status_code=201)
async def create(body: VocabIn, session: Session) -> VocabularyEntry:
    doc = await _doc(session, body.document_id)
    if body.annotation_id and await session.get(Annotation, body.annotation_id) is None:
        raise HTTPException(status_code=404, detail="Annotation not found")
    language = body.language or (doc.language if doc else "en")
    entry = VocabularyEntry(
        document_id=doc.id if doc else None,
        annotation_id=body.annotation_id,
        term=reference.clean_term(body.term),
        language=language,
        page_index=body.page_index,
    )
    if body.lookup:
        info = await asyncio.to_thread(
            reference.lookup, body.term, language, body.context, body.translate_to, body.cloud
        )
        _fill(entry, info)
    session.add(entry)
    await session.commit()
    await session.refresh(entry)
    return entry


@router.post("/from-annotations", response_model=list[VocabOut])
async def from_annotations(body: VocabFromAnnotations, session: Session) -> list[VocabularyEntry]:
    """Add every highlight of one color (default: Vocabulary) as an entry; skip duplicates."""
    doc = await _doc(session, body.document_id)
    assert doc is not None
    have = await study.existing_terms(session, doc.id)
    created = []
    for text, ann in await study.vocabulary_terms_from_annotations(session, doc.id, body.color_key):
        term = reference.clean_term(text)
        if not term or term.lower() in have or len(term) > 256:
            continue
        have.add(term.lower())
        info = await asyncio.to_thread(
            reference.lookup, term, doc.language, "", body.translate_to, body.cloud
        )
        entry = VocabularyEntry(
            document_id=doc.id,
            annotation_id=ann.id,
            term=term,
            language=doc.language,
            page_index=ann.page_index,
        )
        _fill(entry, info)
        session.add(entry)
        created.append(entry)
    await session.commit()
    for e in created:
        await session.refresh(e)
    return created


@router.patch("/{entry_id}", response_model=VocabOut)
async def update(entry_id: str, body: VocabPatch, session: Session) -> VocabularyEntry:
    entry = await _get(session, entry_id)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(entry, k, v)
    await session.commit()
    await session.refresh(entry)
    return entry


@router.delete("/{entry_id}", status_code=204)
async def delete(entry_id: str, session: Session) -> None:
    await session.delete(await _get(session, entry_id))
    await session.commit()


@router.get("/export")
async def export(session: Session, document_id: str | None = None, format: str = "md") -> Response:
    if format not in ("md", "csv"):
        raise HTTPException(status_code=422, detail="format must be md or csv")
    entries = await list_entries(session, document_id)
    title = await study.document_title(session, document_id) or "All documents"
    text = study.vocabulary_export(entries, format, title)
    media = "text/csv" if format == "csv" else "text/markdown"
    return Response(
        text,
        media_type=f"{media}; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="vocabulary.{format}"'},
    )

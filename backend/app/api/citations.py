import asyncio

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from app.api.deps import Session
from app.api.schemas import (
    BibliographyIn,
    BibliographyOut,
    CitationFormats,
    CitationIn,
    CitationOut,
    CitationPatch,
    DoiIn,
    FromDocumentIn,
)
from app.models import Citation, Document
from app.services import citations as cite

router = APIRouter(prefix="/citations", tags=["citations"])


def _out(c: Citation) -> CitationOut:
    out = CitationOut.model_validate(c)
    out.formatted = CitationFormats(**cite.formatted(c.csl or {}, c.bibtex_key))
    return out


def _clean(csl: dict) -> dict:
    if not str(csl.get("title", "")).strip():
        raise HTTPException(status_code=422, detail="A citation needs a title")
    csl = dict(csl)
    csl.setdefault("type", "book")
    return csl


async def _get(session, cid: str) -> Citation:
    c = await session.get(Citation, cid)
    if c is None:
        raise HTTPException(status_code=404, detail="Citation not found")
    return c


async def _save(session, csl: dict, document_id: str | None = None) -> CitationOut:
    c = Citation(document_id=document_id, csl=csl, bibtex_key=cite.bibtex_key(csl))
    session.add(c)
    await session.commit()
    await session.refresh(c)
    return _out(c)


@router.get("", response_model=list[CitationOut])
async def list_citations(session: Session, document_id: str | None = None) -> list[CitationOut]:
    q = select(Citation).order_by(Citation.created_at)
    if document_id:
        q = q.where(Citation.document_id == document_id)
    return [_out(c) for c in await session.scalars(q)]


@router.post("", response_model=CitationOut, status_code=201)
async def create(body: CitationIn, session: Session) -> CitationOut:
    if body.document_id and await session.get(Document, body.document_id) is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return await _save(session, _clean(body.csl), body.document_id)


@router.post("/doi", response_model=CitationOut, status_code=201)
async def from_doi(body: DoiIn, session: Session) -> CitationOut:
    try:
        csl = await asyncio.to_thread(cite.fetch_doi, body.doi)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except cite.LookupFailed as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return await _save(session, _clean(csl))


@router.post("/from-document", response_model=CitationOut, status_code=201)
async def from_document(body: FromDocumentIn, session: Session) -> CitationOut:
    doc = await session.get(Document, body.document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found")
    existing = await session.scalar(select(Citation).where(Citation.document_id == doc.id))
    if existing:
        return _out(existing)
    csl = cite.from_document(doc.title, doc.author, doc.meta or {})
    if doc.source_uri and doc.source_uri.startswith("http"):
        csl.setdefault("URL", doc.source_uri)
    return await _save(session, csl, doc.id)


@router.post("/bibliography", response_model=BibliographyOut)
async def bibliography(body: BibliographyIn, session: Session) -> dict:
    q = select(Citation)
    if body.ids:
        q = q.where(Citation.id.in_(body.ids))
    items = [{**(c.csl or {}), "_key": c.bibtex_key} for c in await session.scalars(q)]
    return {"style": body.style, "text": cite.bibliography(items, body.style)}


@router.get("/{cid}", response_model=CitationOut)
async def get(cid: str, session: Session) -> CitationOut:
    return _out(await _get(session, cid))


@router.patch("/{cid}", response_model=CitationOut)
async def update(cid: str, body: CitationPatch, session: Session) -> CitationOut:
    c = await _get(session, cid)
    if body.csl is not None:
        c.csl = _clean(body.csl)
        if body.bibtex_key is None:
            c.bibtex_key = cite.bibtex_key(c.csl)
    if body.bibtex_key is not None:
        c.bibtex_key = body.bibtex_key or cite.bibtex_key(c.csl)
    await session.commit()
    await session.refresh(c)
    return _out(c)


@router.delete("/{cid}", status_code=204)
async def delete(cid: str, session: Session) -> None:
    await session.delete(await _get(session, cid))
    await session.commit()

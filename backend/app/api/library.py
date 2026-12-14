from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import DocumentOut, HighlightColorOut
from app.db import get_session
from app.models import Document, HighlightColor

router = APIRouter(tags=["library"])
Session = Annotated[AsyncSession, Depends(get_session)]


@router.get("/documents", response_model=list[DocumentOut])
async def list_documents(session: Session) -> list[Document]:
    rows = await session.scalars(select(Document).order_by(Document.updated_at.desc()))
    return list(rows)


@router.get("/documents/{document_id}", response_model=DocumentOut)
async def get_document(document_id: str, session: Session) -> Document:
    doc = await session.get(Document, document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return doc


@router.get("/highlight-colors", response_model=list[HighlightColorOut])
async def list_highlight_colors(session: Session) -> list[HighlightColor]:
    rows = await session.scalars(select(HighlightColor).order_by(HighlightColor.order_index))
    return list(rows)

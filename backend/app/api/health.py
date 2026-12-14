from fastapi import APIRouter
from sqlalchemy import text

from app import __version__
from app.db import SessionLocal

router = APIRouter(tags=["system"])


@router.get("/health")
async def health() -> dict:
    async with SessionLocal() as session:
        fts = (
            await session.execute(
                text("SELECT name FROM sqlite_master WHERE type='table' AND name='zone_fts'")
            )
        ).scalar_one_or_none()
    return {"status": "ok", "version": __version__, "fts5": fts is not None}

"""FastAPI entrypoint. Run with ``uv run uvicorn app.main:app --reload --port 8000``."""

import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import __version__
from app.api import (
    ai,
    annotations,
    bookmarks,
    citations,
    clips,
    connectors,
    cornell,
    health,
    library,
    profiles,
    reference,
    sketches,
    translation,
    tts,
    vocabulary,
    writing,
    zones,
)
from app.api import settings as settings_api
from app.config import get_settings
from app.db import SessionLocal, init_db
from app.seed import seed_defaults
from app.services.connectors import obsidian
from app.services.translation import jobs

log = logging.getLogger(__name__)


async def _auto_export_loop() -> None:
    """Once a minute, export to Obsidian if the person's schedule says so."""
    while True:
        await asyncio.sleep(60)
        try:
            async with SessionLocal() as session:
                await obsidian.auto_export(session)
        except Exception:  # keep the schedule alive whatever happens
            log.exception("Automatic Obsidian export failed")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    for d in (settings.data_dir, settings.documents_dir, settings.audio_dir):
        d.mkdir(parents=True, exist_ok=True)
    await init_db()
    async with SessionLocal() as session:
        await seed_defaults(session)
        await jobs.mark_interrupted(session)
    auto = asyncio.create_task(_auto_export_loop())
    yield
    auto.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await auto


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="LuminaRead API", version=__version__, lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_origin_regex=settings.cors_origin_regex,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.include_router(health.router, prefix="/api")
    app.include_router(library.router, prefix="/api")
    app.include_router(translation.router, prefix="/api")
    app.include_router(zones.router, prefix="/api")
    app.include_router(tts.router, prefix="/api")
    app.include_router(annotations.router, prefix="/api")
    app.include_router(settings_api.router, prefix="/api")
    app.include_router(cornell.router, prefix="/api")
    app.include_router(vocabulary.router, prefix="/api")
    app.include_router(reference.router, prefix="/api")
    app.include_router(writing.router, prefix="/api")
    app.include_router(citations.router, prefix="/api")
    app.include_router(ai.router, prefix="/api")
    app.include_router(connectors.router, prefix="/api")
    app.include_router(profiles.router, prefix="/api")
    app.include_router(sketches.router, prefix="/api")
    app.include_router(bookmarks.router, prefix="/api")
    app.include_router(clips.router, prefix="/api")
    return app


app = create_app()

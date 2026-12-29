"""Async SQLAlchemy engine, session factory and schema bootstrap.

SQLite is the single source of truth. On every connection we enable WAL mode and
foreign keys. ``init_db`` creates ORM tables plus the FTS5 virtual table used for
keyword retrieval in RAG (vector search is added in Step 5 via sqlite-vec).
"""

from collections.abc import AsyncIterator

from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import get_settings
from app.models import Base

FTS_DDL = """
CREATE VIRTUAL TABLE IF NOT EXISTS zone_fts USING fts5(
    text,
    zone_id UNINDEXED,
    document_id UNINDEXED,
    page_index UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2'
)
"""


def _make_engine(url: str) -> AsyncEngine:
    engine = create_async_engine(url, future=True)

    @event.listens_for(engine.sync_engine, "connect")
    def _sqlite_pragmas(dbapi_conn, _record):  # pragma: no cover - trivial
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.execute("PRAGMA journal_mode=WAL")
        cur.close()

    return engine


_settings = get_settings()
engine: AsyncEngine = _make_engine(_settings.database_url)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


async def init_db(target: AsyncEngine | None = None) -> None:
    eng = target or engine
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(text(FTS_DDL))


async def get_session() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        yield session

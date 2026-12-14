"""Create the SQLite schema (ORM tables + FTS5) and seed defaults.

Usage: ``uv run python -m scripts.init_db`` from ``backend/``.
"""

import asyncio

from app.config import get_settings
from app.db import SessionLocal, init_db
from app.seed import seed_defaults


async def main() -> None:
    settings = get_settings()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    await init_db()
    async with SessionLocal() as session:
        await seed_defaults(session)
    print(f"Database ready at {settings.database_url}")


if __name__ == "__main__":
    asyncio.run(main())

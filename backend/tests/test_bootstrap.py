from sqlalchemy import inspect

from app.models import Base


def test_health_reports_fts5(client):
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["fts5"] is True


def test_default_palette_seeded(client):
    res = client.get("/api/highlight-colors")
    assert res.status_code == 200
    colors = res.json()
    assert [c["tool"] for c in colors].count("highlight") == 6
    assert [c["tool"] for c in colors].count("circle") == 2


def test_documents_empty_and_404(client):
    assert client.get("/api/documents").json() == []
    assert client.get("/api/documents/nope").status_code == 404


def test_all_tables_created(client):
    from app.db import engine

    async def _tables():
        async with engine.connect() as conn:
            return await conn.run_sync(lambda c: set(inspect(c).get_table_names()))

    import asyncio

    tables = asyncio.run(_tables())
    assert set(Base.metadata.tables) <= tables

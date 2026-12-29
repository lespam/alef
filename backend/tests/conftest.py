import os
import tempfile

import pytest

# Point the app at a throwaway data dir *before* app modules are imported.
_tmp = tempfile.mkdtemp(prefix="lumina-test-")
os.environ["LUMINA_DATA_DIR"] = _tmp
os.environ["LUMINA_DATABASE_URL"] = f"sqlite+aiosqlite:///{_tmp}/test.db"


@pytest.fixture
def client():
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        yield c

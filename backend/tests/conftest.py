import os
import tempfile

import pytest

# Point the app at a throwaway data dir *before* app modules are imported.
_tmp = tempfile.mkdtemp(prefix="lumina-test-")
os.environ["LUMINA_DATA_DIR"] = _tmp
os.environ["LUMINA_DATABASE_URL"] = f"sqlite+aiosqlite:///{_tmp}/test.db"
# Tests never use real API keys from the developer's environment.
for _name in [k for k in os.environ if k.startswith("LUMINA_") and k.endswith("_API_KEY")]:
    del os.environ[_name]


@pytest.fixture
def client():
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app) as c:
        yield c

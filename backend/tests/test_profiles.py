import pytest


@pytest.fixture
def profile(client):
    r = client.post(
        "/api/profiles",
        json={
            "name": "Science exam",
            "password": "teach3r",
            "locked_features": ["ai_chat", "calculator", "translation", "word_prediction"],
            "time_limit_minutes": 45,
            "reader_prefs": {"fontSize": 22},
        },
    )
    assert r.status_code == 201, r.text
    yield r.json()
    client.post("/api/profiles/deactivate", json={"password": "teach3r"})
    client.delete(f"/api/profiles/{r.json()['id']}")


def test_password_hash_roundtrip():
    from app.services import profiles

    h = profiles.hash_password("secret")
    assert h.startswith("scrypt$") and "secret" not in h
    assert profiles.verify_password("secret", h) and not profiles.verify_password("nope", h)


def test_locks_enforced_server_side(client, profile):
    assert "password" not in profile and "password_hash" not in profile
    calc = {"expression": "2+2", "language": "en"}
    assert client.post("/api/calculator/evaluate", json=calc).status_code == 200
    bad = client.post(
        "/api/profiles", json={"name": "x", "password": "yyyy", "locked_features": ["nope"]}
    )
    assert bad.status_code == 422

    act = client.post(f"/api/profiles/{profile['id']}/activate").json()
    assert act["profile"]["name"] == "Science exam" and 2690 < act["remaining_s"] <= 2700
    assert set(act["locked"]) == {"ai_chat", "calculator", "translation", "word_prediction"}

    r = client.post("/api/calculator/evaluate", json=calc)
    assert r.status_code == 403 and "Science exam" in r.json()["detail"]
    assert client.post("/api/ai/ask", json={"question": "hi"}).status_code == 403
    assert client.post("/api/writing/predict", json={"text": "th"}).status_code == 403
    assert client.post("/api/writing/spellcheck", json={"text": "teh"}).status_code == 200
    # Settings and profiles are frozen while a profile is active.
    assert (
        client.put("/api/settings/keys/gemini_api_key", json={"value": "x" * 20}).status_code == 403
    )
    assert client.delete(f"/api/profiles/{profile['id']}").status_code == 403
    assert client.post(f"/api/profiles/{profile['id']}/activate").status_code == 403

    assert client.post("/api/profiles/deactivate", json={"password": "wrong"}).status_code == 403
    off = client.post("/api/profiles/deactivate", json={"password": "teach3r"}).json()
    assert off["profile"] is None and off["locked"] == []
    assert client.post("/api/calculator/evaluate", json=calc).status_code == 200


def test_unlock_rate_limit(client, profile):
    client.post(f"/api/profiles/{profile['id']}/activate")
    codes = [
        client.post("/api/profiles/deactivate", json={"password": "bad"}).status_code
        for _ in range(6)
    ]
    assert codes[:5] == [403] * 5 and codes[5] == 429
    from app.services import profiles

    profiles._failures.clear()


def test_sketch_crud_and_vault(client, tmp_path):
    scene = {
        "elements": [
            {"id": "a", "type": "rectangle", "x": 0, "y": 0, "width": 50, "height": 20},
            {"id": "b", "type": "text", "text": "gone", "isDeleted": True},
        ],
        "appState": {"viewBackgroundColor": "#ffffff", "selectedElementIds": {"a": True}},
    }
    s = client.post("/api/sketches", json={"title": "Leaf diagram", "scene": scene}).json()
    assert [e["id"] for e in s["scene"]["elements"]] == ["a"]
    assert "selectedElementIds" not in s["scene"]["appState"]
    client.patch(f"/api/sketches/{s['id']}", json={"title": "Leaf parts"})
    assert client.get(f"/api/sketches/{s['id']}").json()["title"] == "Leaf parts"
    assert any(x["id"] == s["id"] for x in client.get("/api/sketches").json())

    import io
    import json
    import zipfile

    z = zipfile.ZipFile(io.BytesIO(client.get("/api/connectors/obsidian/export.zip").content))
    data = json.loads(z.read("LuminaRead/Sketches/Leaf parts.excalidraw"))
    assert data["type"] == "excalidraw" and data["elements"][0]["id"] == "a"
    assert client.delete(f"/api/sketches/{s['id']}").status_code == 204

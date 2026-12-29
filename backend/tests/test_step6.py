"""Bookmarks, practice questions, picture explanations, writing help, clips, auto export."""

import asyncio
import json
from datetime import UTC, datetime, timedelta

import pymupdf
import pytest

from app.db import SessionLocal
from app.services import languages
from app.services.ai import providers, study_ai
from app.services.connectors import obsidian
from tests.fixtures import two_column_pdf
from tests.test_ai import AVAIL_GEMINI


@pytest.fixture
def doc(client):
    res = client.post(
        "/api/documents/import", files={"file": ("six.pdf", two_column_pdf(), "application/pdf")}
    )
    yield client.get(f"/api/documents/{res.json()['id']}").json()
    client.delete(f"/api/documents/{res.json()['id']}")


@pytest.fixture
def ai(monkeypatch):
    seen = {}

    def chat(provider, model, system, messages, params=None, image=None):
        seen.update(provider=provider, model=model, system=system, messages=messages, image=image)
        return seen["reply"]

    monkeypatch.setattr(providers, "availability", lambda: AVAIL_GEMINI)
    monkeypatch.setattr(providers, "chat", chat)
    seen["reply"] = "Fine."
    return seen


def zones(client, doc, page=0):
    return client.get(f"/api/documents/{doc['id']}/pages/{page}/layout").json()["zones"]


def lock(client, *features):
    p = client.post(
        "/api/profiles", json={"name": "Exam", "password": "secret1", "locked_features": features}
    ).json()
    client.post(f"/api/profiles/{p['id']}/activate")
    return p


def unlock(client, p):
    assert client.post("/api/profiles/deactivate", json={"password": "secret1"}).status_code == 200
    client.delete(f"/api/profiles/{p['id']}")


def test_bookmarks(client, doc):
    z = zones(client, doc)[0]
    body = {"document_id": doc["id"], "page_index": 0, "zone_id": z["id"], "y": 0.2}
    b = client.post("/api/bookmarks", json=body).json()
    assert b["document_title"] == doc["title"] and b["snippet"] and b["zone_id"] == z["id"]
    # the same page keeps one bookmark; a missing zone is only a hint
    again = client.post("/api/bookmarks", json={**body, "zone_id": "gone", "y": 0.7}).json()
    assert again["id"] == b["id"] and again["zone_id"] is None and again["y"] == 0.7
    patched = client.patch(f"/api/bookmarks/{b['id']}", json={"label": " Start here "}).json()
    assert patched["label"] == "Start here"
    listed = client.get("/api/bookmarks", params={"document_id": doc["id"]}).json()
    assert [x["label"] for x in listed] == ["Start here"]
    assert client.post("/api/bookmarks", json={**body, "page_index": 99}).status_code == 422
    assert client.delete(f"/api/bookmarks/{b['id']}").status_code == 204
    assert client.delete(f"/api/bookmarks/{b['id']}").status_code == 404


def test_bookmarks_go_with_their_document(client):
    res = client.post(
        "/api/documents/import", files={"file": ("gone.txt", b"One line of text.", "text/plain")}
    ).json()
    client.post("/api/bookmarks", json={"document_id": res["id"], "page_index": 0})
    client.delete(f"/api/documents/{res['id']}")
    assert client.get("/api/bookmarks", params={"document_id": res["id"]}).json() == []


def test_quiz_keeps_only_usable_questions(client, doc, ai):
    words = next(z for z in zones(client, doc) if len(z["words"]) > 8)["words"]
    quote = " ".join(w["text"] for w in words[2:6])
    good = {"passage": 1, "quote": quote, "prompt": "Which?", "explanation": "It says so."}
    ai["reply"] = "```json\n" + json.dumps(
        [
            {**good, "type": "multiple_choice", "choices": ["a", "b"], "answer": "b"},
            {**good, "type": "true_false", "answer": True, "quote": "not in the text"},
            {**good, "type": "short_answer", "answer": "water"},
            {**good, "type": "multiple_choice", "choices": ["a", "b"], "answer": 7},
            {**good, "type": "short_answer", "answer": None},
            {**good, "type": "true_false", "answer": True, "passage": 999},
        ]
    )
    r = client.post("/api/ai/quiz", json={"document_id": doc["id"], "count": 6, "language": "hi"})
    assert r.status_code == 200, r.text
    qs = r.json()["questions"]
    assert [q["body"]["answer"] for q in qs] == [1, True, ["water"]]
    assert all(q["word_ids"] for q in qs) and "Hindi" in ai["system"]
    # a kept question is an ordinary question bubble
    saved = client.post(
        "/api/annotations",
        json={
            "document_id": doc["id"],
            "page_index": qs[0]["page_index"],
            "type": "bubble_note",
            "anchor": {"word_ids": qs[0]["word_ids"]},
            "body": qs[0]["body"],
        },
    )
    assert saved.status_code == 201, saved.text
    ai["reply"] = "Sorry, I can't."
    assert client.post("/api/ai/quiz", json={"document_id": doc["id"]}).status_code == 502


def test_quiz_reply_cut_off_and_long_documents():
    reply = '[{"passage": 1, "type": "true_false", "answer": true}, {"passage": 1, "ty'
    assert len(study_ai._json_items(reply)) == 1

    class Z:
        def __init__(self, i):
            self.text = f"{i} " + "word " * 400

    picked = study_ai.pick_passages([study_ai.Passage(Z(i), i) for i in range(200)])
    assert sum(len(p.zone.text) for p in picked) <= study_ai.MAX_QUIZ_CHARS
    assert picked[-1].page_index > 150  # reaches the end of the book, not only its start


def test_explain_picture(client, doc, ai):
    body = {"document_id": doc["id"], "page_index": 0, "bbox": [50, 50, 300, 250]}
    ai["reply"] = "A drawing."
    r = client.post("/api/ai/explain-picture", json=body)
    assert r.json()["answer"] == "A drawing."
    pix = pymupdf.Pixmap(ai["image"])
    assert max(pix.width, pix.height) > 900 and doc["title"] in ai["system"]
    assert client.post(
        "/api/ai/explain-picture", json={**body, "bbox": [5, 5, 6, 6]}
    ).status_code in (200, 422)
    outside = {**body, "bbox": [9000, 9000, 9100, 9100]}
    assert client.post("/api/ai/explain-picture", json=outside).status_code == 422
    assert (
        client.post("/api/ai/explain-picture", json={**body, "page_index": 50}).status_code == 422
    )


@pytest.mark.parametrize("provider", ["ollama", "gemini", "anthropic", "openai"])
def test_pictures_reach_every_provider(monkeypatch, provider):
    import httpx

    sent = {}
    replies = {
        "ollama": {"message": {"content": "ok"}},
        "gemini": {"output_text": "ok"},
        "anthropic": {"content": [{"type": "text", "text": "ok"}]},
        "openai": {"choices": [{"message": {"content": "ok"}}]},
    }

    def handler(req):
        sent["body"] = req.content.decode()
        return httpx.Response(200, json=replies[provider])

    real = httpx.Client
    monkeypatch.setattr(
        providers.httpx, "Client", lambda **k: real(transport=httpx.MockTransport(handler))
    )
    monkeypatch.setattr(
        providers, "_client", lambda *a, **k: real(transport=httpx.MockTransport(handler))
    )
    monkeypatch.setattr(providers, "_key", lambda p: "k")
    msgs = [{"role": "user", "content": "What is it?"}]
    assert providers.chat(provider, "m", "sys", msgs, None, b"PNGDATA") == "ok"
    assert "UE5HREFUQQ==" in sent["body"] and "What is it?" in sent["body"]
    assert msgs == [{"role": "user", "content": "What is it?"}]


def test_writing_help(client, ai):
    r = client.post("/api/ai/writing-help", json={"action": "clearer", "text": "me goed home"})
    assert r.status_code == 200 and "Rewrite" in ai["system"]
    assert ai["messages"][-1]["content"] == "me goed home"
    client.post("/api/ai/writing-help", json={"action": "feedback", "text": "x", "language": "es"})
    assert "Do not rewrite" in ai["system"] and "Spanish" in ai["system"]
    assert (
        client.post("/api/ai/writing-help", json={"action": "next", "text": "  "}).status_code
        == 422
    )


def test_exam_lock_covers_the_new_ai_tools(client, doc, ai):
    p = lock(client, "ai_chat")
    try:
        pic = {"document_id": doc["id"], "page_index": 0, "bbox": [0, 0, 99, 99]}
        assert client.post("/api/ai/quiz", json={"document_id": doc["id"]}).status_code == 403
        assert client.post("/api/ai/explain-picture", json=pic).status_code == 403
        help_ = {"action": "next", "text": "x"}
        assert client.post("/api/ai/writing-help", json=help_).status_code == 403
    finally:
        unlock(client, p)


PAGE = """<nav>Menu</nav><h1>Rain &amp; rivers</h1><p onclick="x()">Rain falls <b>down</b>.</p>
<script>alert(1)</script><ul><li>One &lt;script&gt;</li></ul><h2>Rivers</h2><p>They flow.</p>"""


def test_clip(client, tmp_path):
    body = {
        "url": "https://example.org/a",
        "title": "Rain & rivers",
        "html": PAGE,
        "language": "en-US",
    }
    r = client.post("/api/clips", json=body)
    assert r.status_code == 202, r.text
    d = client.get(f"/api/documents/{r.json()['document']['id']}").json()
    assert (d["status"], d["source_type"], d["title"], d["language"]) == (
        "ready",
        "web_clip",
        "Rain & rivers",
        "en",
    )
    assert d["source_uri"] == "https://example.org/a"
    text = [z["text"] for z in zones(client, d)]
    assert text == ["Rain & rivers", "Rain falls down.", "One <script>", "Rivers", "They flow."]
    raw = client.get(f"/api/documents/{d['id']}/download").text
    assert "<script" not in raw and "onclick" not in raw and "Menu" not in raw
    # clipping again returns the same document
    assert client.post("/api/clips", json=body).json()["created"] is False

    (tmp_path / "old").mkdir()
    client.put("/api/connectors/obsidian", json={"vault_path": str(tmp_path / "old")})
    (tmp_path / "old").rmdir()
    r = client.post("/api/clips", json={**body, "to_obsidian": True}).json()
    assert r["obsidian_path"] is None and "Obsidian" in r["notice"]
    client.put("/api/connectors/obsidian", json={"vault_path": str(tmp_path)})
    for _ in range(2):  # the second time finds the same note
        r = client.post("/api/clips", json={**body, "to_obsidian": True}).json()
        assert r["obsidian_path"] == "LuminaRead/Clips/Rain & rivers.md"
    note = (tmp_path / r["obsidian_path"]).read_text()
    assert "- One <script>" in note and 'source: "https://example.org/a"' in note
    assert len(list((tmp_path / "LuminaRead/Clips").iterdir())) == 1

    assert client.post("/api/clips", json={**body, "url": "javascript:x"}).status_code == 422
    assert client.post("/api/clips", json={**body, "html": "<nav>x</nav>"}).status_code == 422


def test_auto_export(client, doc, tmp_path):
    async def tick(minutes_later=0):
        async with SessionLocal() as s:
            return await obsidian.auto_export(
                s, datetime.now(UTC) + timedelta(minutes=minutes_later)
            )

    vault_dir = tmp_path / "vault"
    vault_dir.mkdir()
    client.put("/api/connectors/obsidian", json={"vault_path": str(vault_dir)})
    assert (
        client.put("/api/connectors/obsidian/auto", json={"minutes": 0}).json()["auto_minutes"] == 0
    )
    assert asyncio.run(tick(9999)) is None  # off by default
    assert client.put("/api/connectors/obsidian/auto", json={"minutes": 7}).status_code == 422
    client.put("/api/connectors/obsidian/auto", json={"minutes": 15})
    client.post("/api/cornell", json={"document_id": doc["id"]})
    assert asyncio.run(tick(20)).written
    assert (vault_dir / "LuminaRead").is_dir()
    assert asyncio.run(tick(25)) is None  # not due yet

    p = lock(client, "connectors")
    try:
        assert asyncio.run(tick(60)) is None
    finally:
        unlock(client, p)

    vault_dir.rename(tmp_path / "moved")
    assert asyncio.run(tick(60)) is None
    assert "doesn't exist" in client.get("/api/connectors/obsidian").json()["auto_error"]
    (tmp_path / "moved").rename(vault_dir)
    assert asyncio.run(tick(120)) is not None
    assert client.get("/api/connectors/obsidian").json()["auto_error"] is None
    client.put("/api/connectors/obsidian/auto", json={"minutes": 0})


def test_languages():
    assert len(languages.NAMES) >= 70
    assert languages.name("es-MX") == "Spanish" and languages.name("zh-TW").endswith(
        "(Traditional)"
    )
    assert languages.name("xx") == "xx"


def test_translations_get_a_voice_of_their_language(monkeypatch):
    from app.services.tts import service

    fit = service.fit_language
    assert fit("kokoro:af_heart", "es") == "kokoro:ef_dora"
    assert fit("kokoro:em_alex", "es") == "kokoro:em_alex"  # already Spanish: the person's choice
    assert fit("gemini:Kore", "hi") == "gemini:Kore"
    gemini = service.ENGINES["gemini"]
    monkeypatch.setattr(gemini, "status", lambda: (True, None))
    assert fit("kokoro:af_heart", "de").startswith("gemini:")
    monkeypatch.setattr(gemini, "status", lambda: (False, "No key"))
    assert fit("kokoro:af_heart", "de") == "kokoro:af_heart"

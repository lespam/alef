import numpy as np
import pytest

from app.services.ai import providers, rag, routing
from tests.fixtures import two_column_pdf

AVAIL_GEMINI = {
    "ollama": {"available": False, "reason": "Ollama isn't running"},
    "gemini": {"available": True, "reason": None},
    "anthropic": {"available": False, "reason": "No API key"},
    "openai": {"available": False, "reason": "No API key"},
}


def test_routing_falls_back_local_to_cloud_and_respects_setting():
    r = routing.resolve_sync("rag_chat", "ollama", "llama3.1:8b", {}, True, AVAIL_GEMINI)
    assert (r.provider, r.model) == ("gemini", "gemini-3.8-flash") and "Ollama" in r.note
    with pytest.raises(routing.NoProvider, match="cloud fallback"):
        routing.resolve_sync("rag_chat", "ollama", "llama3.1:8b", {}, False, AVAIL_GEMINI)
    r = routing.resolve_sync("embeddings", "ollama", "nomic", {}, True, AVAIL_GEMINI)
    assert r.model == "gemini-embedding-2"
    ok = routing.resolve_sync("rag_chat", "gemini", "my-model", {}, False, AVAIL_GEMINI)
    assert ok.model == "my-model" and ok.note is None


def test_fts_query_drops_stopwords_and_quotes():
    assert rag.fts_query('Why are the "leaves" green?') == '"leaves" OR "green"'
    assert rag.fts_query("a of") is None


def test_rrf_and_citations():
    fused = rag.rrf(["a", "b", "c"], ["c", "a"])
    assert [z for z, _ in fused] == ["a", "c", "b"]
    assert rag.cited_numbers("Yes [2]. Also [1, 3] and [9].", 3) == [2, 1, 3]


@pytest.fixture
def fake_ai(monkeypatch):
    calls = {"chat": [], "embed": 0}
    monkeypatch.setattr(providers, "availability", lambda: AVAIL_GEMINI)

    def chat(provider, model, system, messages, params=None):
        calls["chat"].append((provider, system, messages))
        return "Plants use light [1]."

    def embed(provider, model, texts, query=False):
        calls["embed"] += len(texts)
        out = []
        for t in texts:
            v = np.zeros(8, dtype=np.float32)
            v[len(t) % 8] = 1
            v[0] += 0.5
            out.append(v.tolist())
        return out

    monkeypatch.setattr(providers, "chat", chat)
    monkeypatch.setattr(providers, "embed", embed)
    return calls


@pytest.fixture
def doc(client):
    d = client.post(
        "/api/documents/import", files={"file": ("ai-test.pdf", two_column_pdf())}
    ).json()
    yield d["id"]
    client.delete(f"/api/documents/{d['id']}")


def test_ask_indexes_retrieves_and_cites(client, doc, fake_ai):
    status = client.get(f"/api/ai/status?document_id={doc}").json()
    assert status["index"]["embedded"] == 0
    assert status["routes"][0]["effective"]["provider"] == "gemini"
    res = client.post(
        "/api/ai/ask", json={"question": "What does the Alpha column say?", "document_id": doc}
    ).json()
    assert res["answer"] == "Plants use light [1]."
    assert res["provider"] == "gemini" and res["local"] is False and "Ollama" in res["note"]
    assert res["citations"][0]["cited"] and res["citations"][0]["page_index"] == 0
    system = fake_ai["chat"][0][1]
    assert "[1]" in system and "page 1" in system
    assert client.get(f"/api/ai/status?document_id={doc}").json()["index"]["embedded"] > 0
    # Re-indexing skips unchanged zones.
    before = fake_ai["embed"]
    assert client.post("/api/ai/index", json={"document_id": doc}).json()["embedded"] == 0
    assert fake_ai["embed"] == before + 0


def test_ask_without_matches_says_so(client, doc, fake_ai):
    res = client.post("/api/ai/ask", json={"question": "zzqx", "document_id": doc}).json()
    assert "couldn't find" in res["answer"] and res["citations"] == []


def test_summarize_and_explain(client, doc, fake_ai):
    s = client.post("/api/ai/summarize", json={"document_id": doc, "page_index": 0}).json()
    assert s["answer"] and "PASSAGE" in fake_ai["chat"][-1][1]
    e = client.post("/api/ai/explain", json={"text": "Oxygen is a by-product."}).json()
    assert e["answer"] and "SELECTED TEXT" in fake_ai["chat"][-1][1]
    assert client.post("/api/ai/summarize", json={}).status_code == 422


def test_route_settings(client, monkeypatch):
    monkeypatch.setattr(providers, "availability", lambda: AVAIL_GEMINI)
    assert (
        client.put(
            "/api/ai/routes/rag_chat", json={"provider": "gemini", "model": "m1"}
        ).status_code
        == 200
    )
    st = client.get("/api/ai/status").json()
    r = next(x for x in st["routes"] if x["task"] == "rag_chat")
    assert r["provider"] == "gemini" and r["effective"]["model"] == "m1"
    bad = client.put("/api/ai/routes/embeddings", json={"provider": "anthropic", "model": "x"})
    assert bad.status_code == 422
    assert client.put("/api/ai/settings", json={"cloud_fallback": False}).json() == {
        "cloud_fallback": False
    }
    client.put("/api/ai/settings", json={"cloud_fallback": True})
    client.put("/api/ai/routes/rag_chat", json={"provider": "ollama", "model": "llama3.1:8b"})


def test_no_provider_is_503(client, monkeypatch):
    none = {k: {"available": False, "reason": "off"} for k in AVAIL_GEMINI}
    monkeypatch.setattr(providers, "availability", lambda: none)
    r = client.post("/api/ai/explain", json={"text": "hi"})
    assert r.status_code == 503 and "Ollama" in r.json()["detail"]

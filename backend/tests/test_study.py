import json

import httpx
import pytest

from app.services import reference, secrets
from app.services.tts import gemini_engine
from tests.fixtures import two_column_pdf

MINI_WN = __file__.rsplit("/", 1)[0] + "/data/mini_oewn.xml"


@pytest.fixture(scope="module")
def wordnet():
    wn = pytest.importorskip("wn")
    pytest.importorskip("eng_to_ipa")

    if not reference.wordnet_status()[0]:  # also points wn at the test data dir
        reference.run_wn(lambda: wn.add(MINI_WN, progress_handler=None))
    yield


@pytest.fixture
def gemini():
    """Fake Gemini text endpoint; records prompts."""
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls.append(body)
        assert body["response_format"]["mime_type"] == "application/json"
        out = {
            "simple_definition": "Reading smoothly and easily.",
            "definitions": [{"pos": "noun", "text": "the quality of being fluent"}],
            "synonyms": ["ease"],
            "translation": "fluidez" if "Spanish" in body["input"] else "",
            "icon": "📖",
        }
        return httpx.Response(
            200,
            json={
                "steps": [
                    {"type": "model_output", "content": [{"type": "text", "text": json.dumps(out)}]}
                ]
            },
        )

    secrets.set_secret("gemini_api_key", "AIzaTEST-key-0000")
    gemini_engine.transport = httpx.MockTransport(handler)
    reference.cloud_lookup.cache_clear()
    yield calls
    gemini_engine.transport = None
    secrets.delete_secret("gemini_api_key")
    reference.cloud_lookup.cache_clear()


@pytest.fixture
def doc(client, request):
    data = two_column_pdf(pages=1) + f"\n% {request.node.name}\n".encode()
    d = client.post(
        "/api/documents/import", files={"file": (f"{request.node.name}.pdf", data)}
    ).json()
    layout = client.get(f"/api/documents/{d['id']}/pages/0/layout").json()
    zones = sorted(layout["zones"], key=lambda z: z["order_index"])
    words = [w for z in zones for w in z["words"]]
    yield d["id"], words
    client.delete(f"/api/documents/{d['id']}")


def _ann(client, doc_id, **kw):
    r = client.post("/api/annotations", json={"document_id": doc_id, "page_index": 0, **kw})
    assert r.status_code == 201, r.text
    return r.json()


# ------------------------------------------------------------------ reference


def test_lookup_offline_wordnet(client, wordnet):
    r = client.get("/api/reference/lookup", params={"term": "Fluency.", "cloud": False}).json()
    assert r["term"] == "Fluency"
    assert r["syllables"] == ["Flu", "en", "cy"]
    assert r["phonetic"] == "ˈfluənsi"
    assert r["definitions"][0] == {
        "pos": "noun",
        "text": "powerful and effective language",
        "examples": ["his fluency impressed everyone"],
    }
    assert r["synonyms"] == ["eloquence", "fluidity"]
    assert r["sources"] == ["pyphen", "wordnet", "cmudict"]
    assert r["notice"] is None
    status = client.get("/api/reference/status").json()
    assert status["wordnet"] and status["syllables"]


def test_lookup_without_definitions_explains_why(client, wordnet):
    r = client.get("/api/reference/lookup", params={"term": "lectura", "language": "es"}).json()
    assert r["syllables"] == ["lec", "tu", "ra"]
    assert r["definitions"] == []
    assert r["phonetic"] == "lekˈtuɾa" and r["phonetic_source"] == "espeak-ng"
    assert 'LANGS="es"' in r["notice"] and "Gemini key" in r["notice"]


def test_lookup_cloud_adds_simple_definition_translation_icon(client, wordnet, gemini):
    r = client.get(
        "/api/reference/lookup",
        params={"term": "fluency", "context": "Fluency matters.", "translate_to": "es"},
    ).json()
    assert r["simple_definition"] == "Reading smoothly and easily."
    assert r["translation"] == "fluidez" and r["icon"] == "📖"
    # WordNet stays the source of the dictionary definitions when it has them
    assert r["definitions"][0]["text"] == "powerful and effective language"
    assert "Fluency matters." in gemini[0]["input"] and "Spanish" in gemini[0]["input"]
    # cloud=false never calls Gemini
    client.get("/api/reference/lookup", params={"term": "other", "cloud": False})
    assert len(gemini) == 1


def test_lookup_cloud_failure_is_a_notice(client, wordnet, gemini):
    gemini_engine.transport = httpx.MockTransport(
        lambda req: httpx.Response(500, json={"error": {"message": "boom"}})
    )
    r = client.get("/api/reference/lookup", params={"term": "fluency"}).json()
    assert r["definitions"] and "boom" in r["notice"]


# ----------------------------------------------------------------- calculator


@pytest.mark.parametrize(
    ("expr", "lang", "display", "spoken"),
    [
        ("3+4×2", "en", "11", "3 plus 4 times 2 equals 11"),
        ("(3+4)*2", "en", "14", "open parenthesis 3 plus 4 close parenthesis times 2 equals 14"),
        ("-5+2", "en", "-3", "negative 5 plus 2 equals negative 3"),
        ("2^3^2", "en", "512", "2 to the power of 3 to the power of 2 equals 512"),
        ("50%*80", "en", "40", "50 percent times 80 equals 40"),
        ("√16+1", "en", "5", "the square root of 16 plus 1 equals 5"),
        ("0.1+0.2", "en", "0.3", "0 point 1 plus 0 point 2 equals 0 point 3"),
        ("1/3", "en", "0.3333333333", None),
        ("2,5×2", "es", "5", "2 coma 5 por 2 es igual a 5"),
        ("7÷0", "es", "Error", "No se puede dividir entre cero."),
        ("3+", "en", "Error", "The expression is not complete."),
        ("2^5000", "en", "Error", "The number is too large."),
        ("2)(", "en", "Error", "That is not a valid expression."),
        ("import os", "en", "Error", "That is not a valid expression."),
    ],
)
def test_calculator(client, expr, lang, display, spoken):
    r = client.post("/api/calculator/evaluate", json={"expression": expr, "language": lang}).json()
    assert r["display"] == display
    if spoken:
        assert r["spoken"] == spoken


# ------------------------------------------------------------------- cornell


def test_cornell_from_annotations(client, doc):
    doc_id, words = doc
    ids = [w["id"] for w in words]
    _ann(client, doc_id, type="footnote", anchor={"word_ids": ids[6:8]}, body={"text": "See ch. 2"})
    _ann(
        client,
        doc_id,
        type="highlight",
        color_key="main_claim",
        anchor={"word_ids": ids[0:2]},
        body={"note": "Big idea"},
    )
    _ann(client, doc_id, type="highlight", color_key="evidence", anchor={"word_ids": ids[3:5]})
    _ann(client, doc_id, type="strike", anchor={"word_ids": ids[9:10]})  # not a Cornell row
    _ann(
        client,
        doc_id,
        type="bubble_note",
        anchor={"word_ids": ids[11:12]},
        body={"question_type": "essay", "prompt": "Why?"},
    )
    _ann(
        client,
        doc_id,
        type="sticky_note",
        anchor={"point": [10, 700]},
        body={"text": "Ask teacher"},
    )
    _ann(client, doc_id, type="sticky_note", anchor={"point": [10, 710]})  # empty: skipped

    res = client.post("/api/cornell", json={"document_id": doc_id})
    assert res.status_code == 201, res.text
    note = res.json()
    cues = [(r["cue"], r["note"]) for r in note["rows"]]
    q = lambda a, b: " ".join(w["text"] for w in words[a:b])  # noqa: E731
    assert cues == [
        ("Big idea", q(0, 2)),
        ("Evidence", q(3, 5)),
        (q(6, 8), "See ch. 2"),
        ("Why?", q(11, 12)),
        ("Note", "Ask teacher"),
    ]
    assert note["title"].startswith("Notes: ")
    assert all(r["source"]["page_index"] == 0 for r in note["rows"])

    # Edit: reorder, add a manual row, summary
    rows = note["rows"][::-1] + [{"cue": "Mine", "note": "typed"}]
    upd = client.patch(
        f"/api/cornell/{note['id']}", json={"rows": rows, "summary": "Short summary"}
    ).json()
    assert upd["rows"][0]["cue"] == "Note" and upd["rows"][-1]["id"]
    assert upd["summary"] == "Short summary"

    # New highlight → sync appends only it
    _ann(client, doc_id, type="highlight", color_key="question", anchor={"word_ids": ids[13:14]})
    synced = client.post(f"/api/cornell/{note['id']}/sync").json()
    assert len(synced["rows"]) == len(upd["rows"]) + 1 and synced["rows"][-1]["cue"] == "Question"

    md = client.get(f"/api/cornell/{note['id']}/export")
    assert md.headers["content-type"].startswith("text/markdown")
    assert "| Cues | Notes |" in md.text and "## Summary" in md.text and "Short summary" in md.text
    assert len(client.get("/api/cornell", params={"document_id": doc_id}).json()) == 1


def test_cornell_survives_document_delete(client, doc):
    doc_id, _ = doc
    note = client.post("/api/cornell", json={"document_id": doc_id, "title": "Mine"}).json()
    assert note["rows"] and note["rows"][0]["cue"] == ""  # no annotations: one empty row
    client.delete(f"/api/documents/{doc_id}")
    kept = client.get(f"/api/cornell/{note['id']}").json()
    assert kept["document_id"] is None and kept["title"] == "Mine"
    assert client.delete(f"/api/cornell/{note['id']}").status_code == 204


# ---------------------------------------------------------------- vocabulary


def test_vocabulary_builder(client, doc, wordnet):
    doc_id, words = doc
    e = client.post(
        "/api/vocabulary",
        json={"term": "fluency,", "document_id": doc_id, "page_index": 0, "cloud": False},
    )
    assert e.status_code == 201, e.text
    entry = e.json()
    assert entry["term"] == "fluency"
    assert entry["definition"] == "(noun) powerful and effective language"
    assert entry["syllables"] == ["flu", "en", "cy"] and entry["synonyms"] == [
        "eloquence",
        "fluidity",
    ]

    # Vocabulary-colored highlights become entries; duplicates and other colors are skipped
    ids = [w["id"] for w in words]
    _ann(client, doc_id, type="highlight", color_key="vocabulary", anchor={"word_ids": ids[0:1]})
    _ann(client, doc_id, type="highlight", color_key="vocabulary", anchor={"word_ids": ids[0:1]})
    _ann(client, doc_id, type="highlight", color_key="evidence", anchor={"word_ids": ids[2:3]})
    made = client.post(
        "/api/vocabulary/from-annotations", json={"document_id": doc_id, "cloud": False}
    ).json()
    assert [m["term"] for m in made] == [reference.clean_term(words[0]["text"])]
    assert made[0]["annotation_id"] and made[0]["page_index"] == 0

    upd = client.patch(
        f"/api/vocabulary/{entry['id']}", json={"icon": "🗣️", "definition": "reading well"}
    ).json()
    assert upd["icon"] == "🗣️" and upd["definition"] == "reading well"

    csv_text = client.get(
        "/api/vocabulary/export", params={"document_id": doc_id, "format": "csv"}
    ).text
    assert csv_text.splitlines()[0].startswith("term,definition,syllables")
    assert "fluency,reading well,flu-en-cy" in csv_text
    md = client.get("/api/vocabulary/export", params={"document_id": doc_id}).text
    assert "## 🗣️ fluency" in md and "flu·en·cy" in md
    assert len(client.get("/api/vocabulary", params={"document_id": doc_id}).json()) == 2
    assert client.delete(f"/api/vocabulary/{entry['id']}").status_code == 204


def test_vocabulary_cloud_translation(client, doc, gemini):
    doc_id, _ = doc
    e = client.post(
        "/api/vocabulary", json={"term": "fluency", "document_id": doc_id, "translate_to": "es"}
    ).json()
    assert e["definition"] == "Reading smoothly and easily."
    assert e["translation"] == "fluidez" and e["translation_language"] == "es" and e["icon"] == "📖"

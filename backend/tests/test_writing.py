import gzip
import io
import json

from app.services import citations as cite
from app.services import prediction, wiktionary, writing


def test_templates_build_tree_and_outline():
    nodes, edges = writing.build_template("essay", "es")
    assert nodes[0]["data"]["label"] == "Tesis"
    outline = writing.outline_from_graph(nodes, edges)
    assert len(outline) == 1 and outline[0]["text"] == "Tesis"
    kids = [c["text"] for c in outline[0]["children"]]
    assert kids == ["Introducción", "Razón 1", "Razón 2", "Razón 3", "Conclusión"]
    assert [c["text"] for c in outline[0]["children"][1]["children"]] == ["Evidencia", "Explica"]


def test_outline_orders_by_position_and_survives_cycles():
    def n(i, x, y):
        return {"id": i, "position": {"x": x, "y": y}, "data": {"label": i.upper()}}

    nodes = [n("r", 0, 0), n("b", 300, 200), n("a", 0, 200), n("c", 0, 400), n("x", 0, 900)]
    edges = [
        {"source": "r", "target": "b"},
        {"source": "r", "target": "a"},
        {"source": "a", "target": "c"},
        {"source": "c", "target": "a"},  # cycle; a already has a parent
    ]
    out = writing.outline_from_graph(nodes, edges)
    assert [o["text"] for o in out] == ["R", "X"]
    assert [c["text"] for c in out[0]["children"]] == ["A", "B"]
    assert out[0]["children"][0]["children"][0]["text"] == "C"
    md = writing.outline_to_markdown(out)
    assert md.splitlines()[0] == "I. R" and "    A. A" in md and "        1. C" in md


def test_scaffold_headings_and_prompts():
    nodes, edges = writing.build_template("compare")
    md = writing.draft_scaffold(writing.outline_from_graph(nodes, edges))
    assert md.startswith("# Topic\n") and "## Subject A" in md


def test_prediction_prefers_topic_and_own_bigrams():
    preds = prediction.predict("The photo", "en", ["photosynthesis"], "", 5)
    assert preds[0]["word"] == "photosynthesis"
    preds = prediction.predict("plants need ", "en", [], "plants need sunlight to grow", 3)
    assert preds[0] == {"word": "sunlight", "source": "your writing"}
    preds = prediction.predict("Hello. th", "en", [], "", 3)
    assert all(p["word"].startswith("th") for p in preds)


def test_prediction_capitalizes_at_sentence_start():
    preds = prediction.predict("Th", "en", [], "", 3)
    assert preds and all(p["word"][0] == "T" for p in preds)


def test_spellcheck_finds_misspelling_and_repeat():
    res = prediction.spellcheck("I recieve the the letter from NASA.", "en")
    kinds = {(i["kind"], i["word"]) for i in res["issues"]}
    assert ("spelling", "recieve") in kinds and ("repeated", "the the") in kinds
    sp = next(i for i in res["issues"] if i["word"] == "recieve")
    assert "receive" in sp["suggestions"]
    assert not any(i["word"] == "NASA" for i in res["issues"])
    es = prediction.spellcheck("La cassa es grande", "es")
    assert es["issues"][0]["word"] == "cassa" and "casa" in es["issues"][0]["suggestions"]


ARTICLE = {
    "type": "article-journal",
    "title": "Reading fluency and dyslexia: a review",
    "author": [{"family": "Shaywitz", "given": "Sally E."}, {"family": "Morris", "given": "Robin"}],
    "issued": {"date-parts": [[2008, 3]]},
    "container-title": "Annual Review of Psychology",
    "volume": "59",
    "issue": "1",
    "page": "451-475",
    "DOI": "10.1146/annurev.psych.59.103006.093633",
}


def test_apa_mla_bibtex():
    apa = cite.apa(ARTICLE)
    assert apa.startswith("Shaywitz, S. E., & Morris, R. (2008). Reading fluency and dyslexia:")
    assert "*Annual Review of Psychology*, *59*(1), 451–475." in apa
    assert apa.endswith("https://doi.org/10.1146/annurev.psych.59.103006.093633")
    assert cite.apa_in_text(ARTICLE) == "(Shaywitz & Morris, 2008)"
    mla = cite.mla(ARTICLE)
    assert mla.startswith("Shaywitz, Sally E., and Robin Morris. “Reading fluency")
    assert "vol. 59, no. 1, Mar. 2008, pp. 451–475" in mla
    bib = cite.bibtex(ARTICLE)
    assert bib.startswith("@article{shaywitz2008reading,") and "pages = {451--475}" in bib
    book = {
        "type": "book",
        "title": "Overcoming Dyslexia",
        "author": [{"family": "Shaywitz", "given": "Sally"}],
        "issued": {"date-parts": [[2003]]},
        "publisher": "Knopf",
    }
    assert cite.apa(book) == "Shaywitz, S. (2003). *Overcoming dyslexia*. Knopf."
    assert cite.mla(book) == "Shaywitz, Sally. *Overcoming Dyslexia*. Knopf, 2003."
    biblio = cite.bibliography([book, ARTICLE], "apa")
    assert biblio.startswith("## References") and biblio.index(
        "Shaywitz, S. (2003)"
    ) < biblio.index("Shaywitz, S. E.")


def test_wiktionary_build_and_lookup(tmp_path, monkeypatch):
    monkeypatch.setattr(wiktionary, "path_for", lambda e: tmp_path / f"{e}.sqlite")
    rows = [
        {"word": "casa", "lang_code": "es", "pos_title": "Sustantivo",
         "senses": [{"glosses": ["Edificio para habitar."]}], "sounds": [{"ipa": "[ˈkasa]"}],
         "synonyms": [{"word": "hogar"}], "translations": [{"lang_code": "en", "word": "house"}]},
        {"word": "house", "lang_code": "en", "senses": [{"glosses": ["casa"]}]},
        {"word": "Haus", "lang_code": "xx", "senses": [{"glosses": ["skip me"]}]},
    ]  # fmt: skip
    raw = gzip.compress("\n".join(json.dumps(r) for r in rows).encode())
    assert wiktionary.build("es", io.BytesIO(raw), progress=lambda *_: None) == 2
    e = wiktionary.lookup("Casa", "es", "es")[0]
    assert e["ipa"] == "[ˈkasa]" and e["synonyms"] == ["hogar"]
    assert e["translations"] == {"en": ["house"]}
    assert wiktionary.lookup("house", "en", "es")[0]["senses"][0]["text"] == "casa"


def test_mindmap_api_flow(client):
    tpl = client.get("/api/mindmaps/templates?language=es").json()
    assert {"key": "essay", "label": "Ensayo de cinco párrafos"} in tpl
    m = client.post("/api/mindmaps", json={"template": "research"}).json()
    assert m["title"] == "Research report" and m["outline"][0]["text"] == "Research question"
    nodes = m["nodes"]
    nodes[0]["data"]["label"] = "How do plants grow?"
    m2 = client.patch(f"/api/mindmaps/{m['id']}", json={"nodes": nodes}).json()
    assert "plants" in m2["topic_words"]
    m3 = client.post(f"/api/mindmaps/{m['id']}/outline").json()
    assert m3["outline"][0]["text"] == "How do plants grow?"
    sc = client.get(f"/api/mindmaps/{m['id']}/scaffold").json()["markdown"]
    assert sc.startswith("# How do plants grow?")
    client.patch(f"/api/mindmaps/{m['id']}", json={"draft_markdown": "Plants need light."})
    pred = client.post("/api/writing/predict", json={"text": "Pla", "mind_map_id": m["id"]}).json()
    assert pred["predictions"][0]["word"] == "Plants"
    exp = client.get(f"/api/mindmaps/{m['id']}/export")
    assert "## Outline" in exp.text and "Plants need light." in exp.text
    assert client.delete(f"/api/mindmaps/{m['id']}").status_code == 204


def test_citation_api(client):
    c = client.post("/api/citations", json={"csl": ARTICLE}).json()
    assert c["bibtex_key"] == "shaywitz2008reading"
    assert c["formatted"]["apa_in_text"] == "(Shaywitz & Morris, 2008)"
    assert client.post("/api/citations", json={"csl": {"type": "book"}}).status_code == 422
    b = client.post("/api/citations/bibliography", json={"ids": [c["id"]], "style": "mla"}).json()
    assert b["text"].startswith("## Works Cited")
    assert client.post("/api/citations/doi", json={"doi": "nope"}).status_code == 422
    assert client.delete(f"/api/citations/{c['id']}").status_code == 204


def test_spellcheck_api(client):
    r = client.post("/api/writing/spellcheck", json={"text": "teh cat", "ignore": []}).json()
    assert r["available"] and r["issues"][0]["word"] == "teh"

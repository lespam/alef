import io
import json
import re
import time
import zipfile

import pymupdf
import pytest

from app.models import SourceType
from app.services.ai import providers
from app.services.ai.routing import Route
from app.services.translation import engine, files, pdf_document
from app.services.translation.segments import (
    Segment,
    detect_language,
    parse_tagged,
    strip_tags,
    translatable,
)
from tests.fixtures import docx_bytes

WORDS = {"es": "palabra", "de": "Zusammenfassung", "hi": "शिक्षार्थी"}


def fake_text(text: str, target: str) -> str:
    """Same tags and word count, every word replaced: easy to check, longer than the source."""
    return re.sub(r"(?<![<\w/&⟦])[^\W\d_]{2,}(?![\w;]*[>⟧])", WORDS[target], text)


@pytest.fixture
def fake_ai(monkeypatch):
    calls = []

    def chat(provider, model, system, messages, params=None):
        items = json.loads(messages[0]["content"])
        calls.append(items)
        lang = next(k for k, v in engine.TARGETS.items() if f"into {v}" in system)
        return json.dumps([{"id": i["id"], "text": fake_text(i["text"], lang)} for i in items])

    monkeypatch.setattr(providers, "chat", chat)
    monkeypatch.setattr(providers, "available", lambda p: p == "gemini")
    return calls


def lesson_pdf() -> bytes:
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.draw_rect(pymupdf.Rect(0, 0, 612, 90), fill=(0.1, 0.2, 0.5), color=None)
    page.insert_text((60, 55), "The Water Cycle", fontsize=24, fontname="hebo", color=(1, 1, 1))
    page.insert_htmlbox(
        pymupdf.Rect(60, 120, 300, 300),
        "<p>Water is always moving around the planet. The Sun heats the oceans and the "
        "rivers, and some of the water becomes <b>water vapor</b> that rises into the sky.</p>",
        css="*{font-family:serif;font-size:11px}",
    )
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 50, 50), 0)
    pix.clear_with(120)
    page.insert_image(pymupdf.Rect(340, 120, 540, 260), stream=pix.tobytes("png"))
    page.insert_text((60, 420), "Read more on the website", fontsize=11)
    page.insert_link(
        {"kind": pymupdf.LINK_URI, "from": pymupdf.Rect(58, 408, 200, 424), "uri": "https://a.org/"}
    )
    page.insert_text((300, 770), "17", fontsize=9)
    doc.set_toc([[1, "Water and weather", 1]])
    return doc.tobytes()


def import_doc(client, name: str, data: bytes) -> dict:
    doc = client.post("/api/documents/import", files={"file": (name, data)}).json()
    return client.get(f"/api/documents/{doc['id']}").json()


def translate(client, doc_id: str, lang: str) -> dict:
    res = client.post(
        f"/api/documents/{doc_id}/translate", json={"language": lang, "provider": "gemini"}
    )
    assert res.status_code == 202, res.text
    for _ in range(200):
        job = client.get(f"/api/translations/{res.json()['id']}").json()
        if job["status"] not in ("queued", "running"):
            return job
        time.sleep(0.05)
    raise AssertionError("translation did not finish")


# ------------------------------------------------------------------------------- units


def test_tags_and_detection():
    assert parse_tagged("a <t1>b &amp; c</t1> d") == [(0, "a "), (1, "b & c"), (0, " d")]
    assert parse_tagged("a <t1>b") is None
    assert parse_tagged("<t1>a <t2>b</t2></t1>") is None
    assert strip_tags("<t3>x &lt; y</t3>") == "x < y"
    assert not translatable("17 · 3.5 %") and not translatable("https://example.com/page")
    assert translatable("Sí, claro")
    assert detect_language("El agua de los ríos y del mar se evapora con el calor del sol") == "es"
    assert detect_language("The water in the rivers and the sea is heated by the sun") == "en"
    assert detect_language("Das Wasser der Flüsse und des Meeres ist nicht kalt") == "de"
    assert detect_language("सूर्य महासागरों और नदियों को गर्म करता है") == "hi"
    assert detect_language("12345") is None


def test_reply_parsing_is_forgiving():
    assert engine.parse_reply('```json\n[{"id": 1, "text": "uno"}]\n```') == {1: "uno"}
    cut = '[{"id": 1, "text": "uno"}, {"id": 2, "text": "dos"}, {"id": 3, "te'
    assert engine.parse_reply(cut) == {1: "uno", 2: "dos"}
    assert engine.parse_reply("Sorry, I can't") == {}


async def test_bad_answers_are_retried_then_cleaned(monkeypatch):
    replies = iter(
        [
            '[{"id": 0, "text": "<t1>roto"}, {"id": 1, "text": "bien"}]',
            '[{"id": 0, "text": "sigue <t1>roto"}]',
        ]
    )
    monkeypatch.setattr(providers, "chat", lambda *a, **k: next(replies))
    segs = [Segment(0, "still <t1>broken</t1>"), Segment(1, "fine")]

    async def done(_):
        pass

    failed = await engine.translate_segments(segs, Route("t", "gemini", "m"), "en", "es", done)
    assert failed == 0
    assert [s.translation for s in segs] == ["sigue roto", "bien"]


async def test_temporary_errors_are_retried_but_bad_keys_are_not(monkeypatch):
    calls = []

    async def no_wait(_):
        pass

    def flaky(*a, **k):
        calls.append(1)
        if len(calls) < 3:
            raise providers.ProviderError("Gemini error 429: slow down")
        return '[{"id": 0, "text": "hola"}]'

    monkeypatch.setattr(engine.asyncio, "sleep", no_wait)
    monkeypatch.setattr(providers, "chat", flaky)
    seg = Segment(0, "hello")
    await engine.translate_segments([seg], Route("t", "gemini", "m"), "en", "es", no_wait)
    assert seg.translation == "hola" and len(calls) == 3

    def denied(*a, **k):
        calls.append(1)
        raise providers.ProviderError("Gemini error 401: bad key")

    calls.clear()
    monkeypatch.setattr(providers, "chat", denied)
    with pytest.raises(providers.ProviderError):
        await engine.translate_segments([seg], Route("t", "gemini", "m"), "en", "es", no_wait)
    assert len(calls) == 1


def fill(segments, lang="es"):
    for s in segments:
        s.translation = fake_text(s.text, lang)


def test_docx_keeps_everything_but_the_words():
    w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    xml = (
        f'<w:document xmlns:w="{w}" xmlns:w14="urn:x" xmlns:mc="urn:mc" mc:Ignorable="w14">'
        '<w:body><w:p><w:r><w:t xml:space="preserve">Rain is </w:t></w:r>'
        "<w:r><w:rPr><w:b/></w:rPr><w:t>very wet</w:t></w:r>"
        '<w:r><w:t xml:space="preserve"> water &amp; more</w:t></w:r></w:p>'
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>2024</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
        "</w:body></w:document>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("word/document.xml", xml)
        z.writestr("word/media/image1.png", b"\x89PNG")
    segs, write = files.docx_plan(buf.getvalue())
    assert [s.text for s in segs] == ["Rain is <t1>very wet</t1> water &amp; more"]
    segs[0].translation = "La lluvia es agua <t1>muy mojada</t1> &amp; más"
    with zipfile.ZipFile(io.BytesIO(write())) as z:
        out = z.read("word/document.xml").decode()
        assert z.read("word/media/image1.png") == b"\x89PNG"
    assert 'mc:Ignorable="w14"' in out and "<w:t>2024</w:t>" in out
    assert '<w:b/></w:rPr><w:t xml:space="preserve">muy mojada</w:t>' in out
    assert "La lluvia es agua </w:t>" in out and " &amp; más</w:t>" in out


def test_html_keeps_tags_scripts_and_links():
    src = (
        '<html lang="en"><head><title>Rain today</title><script>let a = "rain";</script></head>'
        '<body><p class="x">Some <b><a href="/w">warm water</a></b> falls &amp; dries</p>'
        "<p><span>Whole <i>line</i></span></p><pre>keep this code</pre></body></html>"
    )
    segs, write = files.html_plan(src.encode(), "es")
    assert [s.text for s in segs] == [
        "Rain today",
        "Some <t1>warm water</t1> falls &amp; dries",
        "Whole <t1>line</t1>",
    ]
    fill(segs)
    out = write().decode()
    assert 'lang="es"' in out and 'let a = "rain";' in out and "keep this code" in out
    assert '<b><a href="/w">palabra palabra</a></b>' in out
    assert "<p><span>palabra <i>palabra</i></span></p>" in out


def test_markdown_keeps_structure():
    src = (
        "---\ntitle: Rain\n---\n# Big title\n\n- first item with `code()`\n"
        "> quoted words\n\n| Name | Value |\n| --- | --- |\n| Rain | 12 |\n\n"
        "See [the site](https://a.org/rain) now.\n\n```\nleave me\n```\n"
    )
    segs, write = files.text_plan(src.encode(), markdown=True)
    fill(segs)
    out = write().decode().splitlines()
    assert out[:4] == ["---", "title: Rain", "---", "# palabra palabra"]
    assert "- palabra palabra palabra `code()`" in out
    assert "> palabra palabra" in out
    assert "| palabra | palabra |" in out and "| palabra | 12 |" in out
    assert "palabra [palabra palabra](https://a.org/rain) palabra." in out
    assert "leave me" in out


# --------------------------------------------------------------------------------- PDF


def _plan(data: bytes, tmp_path):
    path = tmp_path / "a.pdf"
    path.write_bytes(data)
    return str(path), pdf_document.plan(str(path), [[]])


def test_pdf_paragraphs_are_rebuilt_from_lines(tmp_path):
    _, plan = _plan(lesson_pdf(), tmp_path)
    texts = [s.text for s in plan.segments]
    assert texts[0] == "The Water Cycle"
    assert texts[1].startswith("Water is always moving") and "<t1>water vapor</t1>" in texts[1]
    assert texts[1].endswith("rises into the sky.")
    assert texts[-1] == "Water and weather"  # outline entry
    assert "17" not in texts


@pytest.mark.parametrize("lang", ["es", "de", "hi"])
def test_pdf_layout_survives(tmp_path, lang):
    data = lesson_pdf()
    path, plan = _plan(data, tmp_path)
    fill(plan.segments, lang)
    out, layouts = pdf_document.build(path, plan, [[]], "Título", lang)
    before, after = pymupdf.open(stream=data)[0], pymupdf.open(stream=out)[0]
    assert after.rect == before.rect
    assert [i["bbox"] for i in after.get_image_info()] == [
        i["bbox"] for i in before.get_image_info()
    ]
    text = after.get_text()
    assert "Water" not in text and "website" not in text and "17" in text
    # Exact words and boxes come from the typesetter, also for Devanagari.
    words = [w for z in layouts[0].zones for w in z.words]
    assert sum(w.text.strip(".,") == WORDS[lang] for w in words) > 25
    for w in words:
        assert w.bbox and 0 <= w.bbox[0] < w.bbox[2] <= 612 and w.bbox[3] <= 792
        assert not (w.bbox[2] > 345 and 120 < w.bbox[3] < 258 and w.bbox[0] < 535)  # the picture
    links = after.get_links()
    assert {ln["uri"] for ln in links} == {"https://a.org/"}  # one area per line of text
    assert abs(min(ln["from"].y1 for ln in links) - 424) < 6


def test_scan_is_covered_and_rewritten(tmp_path):
    src = pymupdf.open(stream=lesson_pdf())
    pix = src[0].get_pixmap(dpi=100)
    scan = pymupdf.open()
    page = scan.new_page(width=612, height=792)
    page.insert_image(page.rect, stream=pix.tobytes("png"))
    path = tmp_path / "scan.pdf"
    path.write_bytes(scan.tobytes())
    from app.models import ZoneBehavior, ZoneKind
    from app.services.pdf_extract import page_words

    words = [w for w in page_words(src[0]) if 120 < w.bbox[1] < 300]
    box = (60, 118, 300, 220)
    zones = [[pdf_document.SourceZone(ZoneKind.PARAGRAPH, ZoneBehavior.SILENT, None, box, words)]]
    plan = pdf_document.plan(str(path), zones)
    assert plan.scanned_pages == 1 and len(plan.segments) == 1
    fill(plan.segments)
    out, layouts = pdf_document.build(str(path), plan, zones, "T", "es")
    assert "palabra" in pymupdf.open(stream=out)[0].get_text()
    zone = layouts[0].zones[0]
    assert zone.behavior == ZoneBehavior.SILENT and zone.words[0].text == "palabra"


# --------------------------------------------------------------------------------- API


def test_translate_pdf_end_to_end(client, fake_ai):
    doc = import_doc(client, "water.pdf", lesson_pdf())
    job = translate(client, doc["id"], "hi")
    assert job["status"] == "done" and job["done"] == job["total"] > 3, job
    new = client.get(f"/api/documents/{job['result_document_id']}").json()
    assert new["language"] == "hi" and new["has_pdf"] and new["status"] == "ready"
    assert new["meta"]["translation"]["source_id"] == doc["id"]
    layout = client.get(f"/api/documents/{new['id']}/pages/0/layout").json()
    text = " ".join(z["text"] for z in layout["zones"])
    assert WORDS["hi"] in text and "Water" not in text
    assert client.get("/api/search", params={"q": WORDS["hi"]}).json()

    # Both sides of the family see each other.
    for i in (doc["id"], new["id"]):
        fam = client.get(f"/api/documents/{i}/translations").json()["documents"]
        assert [d["id"] for d in fam] == [doc["id"], new["id"]]
    res = client.get(f"/api/documents/{new['id']}/download")
    assert res.content[:4] == b"%PDF" and "attachment" in res.headers["content-disposition"]
    assert client.post(f"/api/documents/{new['id']}/reprocess").status_code == 409

    # Translating again reuses the stored segments: no new AI calls.
    n = len(fake_ai)
    assert translate(client, doc["id"], "hi")["status"] == "done"
    assert len(fake_ai) == n


def test_translate_docx_and_guards(client, fake_ai, monkeypatch):
    doc = import_doc(client, "essay.docx", docx_bytes())
    job = translate(client, doc["id"], "es")
    assert job["status"] == "done", job
    new = client.get(f"/api/documents/{job['result_document_id']}").json()
    assert new["source_type"] == "docx" and new["language"] == "es"
    url = f"/api/documents/{doc['id']}/translate"
    assert client.post(url, json={"language": "xx"}).status_code == 422
    assert client.post(url, json={"language": "es", "provider": "openai"}).status_code == 503

    text = ("The water in the rivers and the sea is heated by the sun. " * 3).encode()
    english = import_doc(client, "en.txt", text)
    res = client.post(
        f"/api/documents/{english['id']}/translate", json={"language": "en", "provider": "gemini"}
    )
    assert res.status_code == 409 and "already in English" in res.json()["detail"]

    def broken(*a, **k):
        raise providers.ProviderError("Gemini error 401: bad key")

    monkeypatch.setattr(providers, "chat", broken)
    job = translate(client, english["id"], "de")
    assert job["status"] == "failed" and "bad key" in job["error"]


def test_translation_is_locked_in_exams(client, fake_ai):
    doc = import_doc(client, "lock.txt", b"Some words to read during the exam, nothing else.")
    p = client.post(
        "/api/profiles",
        json={"name": "Exam", "password": "secret1", "locked_features": ["translation"]},
    ).json()
    client.post(f"/api/profiles/{p['id']}/activate")
    try:
        url = f"/api/documents/{doc['id']}/translate"
        assert client.post(url, json={"language": "es"}).status_code == 403
    finally:
        client.post("/api/profiles/deactivate", json={"password": "secret1"})


def test_plan_dispatch_covers_reflow_types():
    for kind in (SourceType.TXT, SourceType.MARKDOWN, SourceType.HTML):
        segs, write = files.plan(kind, b"Hello big world", "es")
        fill(segs)
        assert b"palabra palabra palabra" in write()

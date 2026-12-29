from tests.fixtures import blank_image_png, docx_bytes, two_column_pdf


def _import(client, name: str, data: bytes, mime: str = "application/octet-stream"):
    res = client.post("/api/documents/import", files={"file": (name, data, mime)})
    assert res.status_code == 202, res.text
    doc_id = res.json()["id"]
    # TestClient runs background tasks before returning, so ingestion is complete.
    doc = client.get(f"/api/documents/{doc_id}").json()
    assert doc["status"] == "ready", doc
    return doc


def _layout(client, doc_id: str, page: int = 0):
    res = client.get(f"/api/documents/{doc_id}/pages/{page}/layout")
    assert res.status_code == 200, res.text
    return res.json()


def test_pdf_import_reading_order_and_furniture(client):
    doc = _import(client, "paper.pdf", two_column_pdf(), "application/pdf")
    assert doc["page_count"] == 2
    assert doc["has_pdf"] is True
    assert doc["meta"]["layout_engine"] in {"pymupdf", "docling"}

    layout = _layout(client, doc["id"])
    assert layout["page"]["width"] == 612
    zones = layout["zones"]
    readable = [z for z in zones if z["behavior"] == "READ_ALOUD"]
    texts = [z["text"] for z in readable]
    assert texts[0] == "Chapter 1 Title"
    assert readable[0]["kind"] == "heading"
    # Left column is read before the right column.
    left = next(i for i, t in enumerate(texts) if t.startswith("Alpha"))
    right = next(i for i, t in enumerate(texts) if t.startswith("Beta"))
    assert left < right
    # Page furniture is read first/last, never between the columns.
    all_texts = [z["text"] for z in zones]
    assert all_texts[0] == "Journal of Reading Studies"
    assert all_texts[-1] == "1"

    # Running header and page number are tagged IGNORE.
    ignored = {z["text"]: z["kind"] for z in zones if z["behavior"] == "IGNORE"}
    assert ignored.get("Journal of Reading Studies") == "page_header"
    assert ignored.get("1") == "page_footer"

    # Words carry PDF-space boxes, offsets and sentence indices.
    alpha = next(z for z in zones if z["text"].startswith("Alpha"))
    w0 = alpha["words"][0]
    assert w0["text"] == "Alpha" and w0["char_start"] == 0
    assert 72 <= w0["x0"] < w0["x1"] <= 290
    assert alpha["text"][w0["char_start"] : w0["char_end"]] == "Alpha"
    assert {w["sentence_index"] for w in alpha["words"]} == {0, 1}


def test_order_index_is_dense_across_pages(client):
    doc = _import(client, "dense.pdf", two_column_pdf(pages=3), "application/pdf")
    orders = []
    for p in range(3):
        orders += [z["order_index"] for z in _layout(client, doc["id"], p)["zones"]]
    assert orders == list(range(len(orders)))


def test_search_excludes_ignored_zones(client):
    doc = _import(client, "search.pdf", two_column_pdf(), "application/pdf")
    hits = client.get("/api/search", params={"q": "Beta column"}).json()
    assert any(h["document_id"] == doc["id"] for h in hits)
    assert client.get("/api/search", params={"q": "Journal Reading Studies"}).json() == []


def test_duplicate_upload_returns_same_document(client):
    data = two_column_pdf(pages=1)
    a = _import(client, "dup.pdf", data)
    res = client.post("/api/documents/import", files={"file": ("again.pdf", data)})
    assert res.json()["id"] == a["id"]


def test_page_file_and_image_endpoints(client):
    doc = _import(client, "render.pdf", two_column_pdf(pages=1))
    pdf = client.get(f"/api/documents/{doc['id']}/file")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    png = client.get(f"/api/documents/{doc['id']}/pages/0/image", params={"scale": 0.5})
    assert png.status_code == 200 and png.content.startswith(b"\x89PNG")


def test_markdown_becomes_reflow_zones(client):
    md = b"---\ntitle: x\n---\n# Heading One\n\nA **bold** [link](http://x) here.\n\n- item one\n"
    doc = _import(client, "notes.md", md)
    assert doc["has_pdf"] is False
    zones = _layout(client, doc["id"])["zones"]
    assert [(z["kind"], z["text"]) for z in zones] == [
        ("heading", "Heading One"),
        ("paragraph", "A bold link here."),
        ("list_item", "item one"),
    ]
    assert zones[0]["heading_level"] == 1
    assert zones[1]["words"][0]["x0"] is None


def test_html_skips_chrome_and_uses_title(client):
    html = (
        b"<html><head><title>Clean Article</title><style>p{}</style></head><body>"
        b"<nav>Menu</nav><h2>Intro</h2><p>Body &amp; text.</p><script>x()</script></body></html>"
    )
    doc = _import(client, "page.html", html)
    assert doc["title"] == "Clean Article"
    texts = [z["text"] for z in _layout(client, doc["id"])["zones"]]
    assert texts == ["Intro", "Body & text."]


def test_docx_headings(client):
    doc = _import(client, "essay.docx", docx_bytes())
    zones = _layout(client, doc["id"])["zones"]
    assert zones[0]["kind"] == "heading" and zones[0]["text"] == "Essay Title"
    assert zones[1]["text"] == "First paragraph of the essay."


def test_image_without_text_is_flagged_for_ocr(client):
    doc = _import(client, "scan.png", blank_image_png(), "image/png")
    assert doc["has_pdf"] is True
    assert doc["page_count"] == 1
    assert doc["meta"]["needs_ocr"] == [0]


def test_unsupported_type_and_delete(client):
    res = client.post("/api/documents/import", files={"file": ("x.exe", b"MZ")})
    assert res.status_code == 415
    doc = _import(client, "bye.txt", b"Plain text paragraph.\n\nSecond one.")
    assert len(_layout(client, doc["id"])["zones"]) == 2
    assert client.delete(f"/api/documents/{doc['id']}").status_code == 204
    assert client.get(f"/api/documents/{doc['id']}").status_code == 404

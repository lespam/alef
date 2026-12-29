import pytest

from tests.fixtures import two_column_pdf


@pytest.fixture
def doc(client, request):
    data = two_column_pdf(pages=2) + f"\n% {request.node.name}\n".encode()
    d = client.post(
        "/api/documents/import", files={"file": (f"{request.node.name}.pdf", data)}
    ).json()
    pages = [client.get(f"/api/documents/{d['id']}/pages/{i}/layout").json() for i in range(2)]
    yield d["id"], pages
    client.delete(f"/api/documents/{d['id']}")


def _words(pages, page, prefix, n):
    zone = next(z for z in pages[page]["zones"] if z["text"].startswith(prefix))
    return zone["words"][:n]


def _create(client, **kw):
    return client.post("/api/annotations", json=kw)


def test_highlight_derives_text_and_line_rects(client, doc):
    doc_id, pages = doc
    words = _words(pages, 0, "Alpha", 7)  # spans two lines
    # send ids out of order: server restores reading order
    ids = [w["id"] for w in reversed(words)]
    res = _create(
        client,
        document_id=doc_id,
        page_index=0,
        type="highlight",
        color_key="main_claim",
        anchor={"word_ids": ids, "quoted_text": "forged"},
    )
    assert res.status_code == 201, res.text
    a = res.json()
    assert a["quoted_text"] == " ".join(w["text"] for w in words)
    assert len(a["anchor"]["rects"]) == len({w["line_index"] for w in words})
    assert a["anchor"]["word_ids"] == [w["id"] for w in words]


def test_validation_errors(client, doc):
    doc_id, pages = doc
    w = _words(pages, 0, "Alpha", 1)
    cases = [
        dict(type="highlight", anchor={"word_ids": [w[0]["id"]]}),  # no color
        dict(type="highlight", color_key="nope", anchor={"word_ids": [w[0]["id"]]}),
        dict(type="sticky_note", anchor={}),  # no point
        dict(type="text_box", anchor={"point": [1, 2]}),  # no rect
        dict(
            type="bubble_note",
            anchor={"word_ids": [w[0]["id"]]},
            body={"question_type": "multiple_choice", "prompt": "?", "choices": ["a"], "answer": 3},
        ),
        dict(type="sticky_note", anchor={"point": [1, 1]}, body={"color": "#ff0000"}),
        dict(type="footnote", anchor={"word_ids": ["not-a-word"]}),
    ]
    for c in cases:
        res = _create(client, document_id=doc_id, page_index=0, **c)
        assert res.status_code == 422, (c, res.text)


def test_all_note_types_roundtrip(client, doc):
    doc_id, pages = doc
    w = _words(pages, 0, "Beta", 3)
    ids = [x["id"] for x in w]
    made = [
        _create(
            client,
            document_id=doc_id,
            page_index=0,
            type="circle",
            color_key="circle_primary",
            anchor={"word_ids": ids[:1]},
        ),
        _create(client, document_id=doc_id, page_index=0, type="strike", anchor={"word_ids": ids}),
        _create(
            client,
            document_id=doc_id,
            page_index=0,
            type="sticky_note",
            anchor={"point": [500, 100]},
            body={"text": "Ask about this", "color": "pink"},
        ),
        _create(
            client,
            document_id=doc_id,
            page_index=0,
            type="text_box",
            anchor={"rects": [[300, 600, 100, 650]]},
            body={"text": "Answer: 42"},
        ),
        _create(
            client,
            document_id=doc_id,
            page_index=0,
            type="footnote",
            anchor={"word_ids": ids},
            body={"text": "See chapter 2"},
        ),
        _create(
            client, document_id=doc_id, page_index=1, type="voice_note", anchor={"point": [50, 50]}
        ),
    ]
    for r in made:
        assert r.status_code == 201, r.text
    box = made[3].json()
    assert box["anchor"]["rects"] == [[100, 600, 300, 650]]  # normalized
    assert box["body"]["font_size"] == 14

    listed = client.get(f"/api/documents/{doc_id}/annotations").json()
    assert len(listed) == 6
    assert len(client.get(f"/api/documents/{doc_id}/annotations", params={"page": 1}).json()) == 1
    only = client.get(
        f"/api/documents/{doc_id}/annotations", params={"type": ["sticky_note", "text_box"]}
    ).json()
    assert {a["type"] for a in only} == {"sticky_note", "text_box"}

    sticky = made[2].json()
    upd = client.patch(f"/api/annotations/{sticky['id']}", json={"body": {"collapsed": True}})
    assert upd.json()["body"] == {"text": "Ask about this", "color": "pink", "collapsed": True}
    assert client.delete(f"/api/annotations/{sticky['id']}").status_code == 204
    assert client.patch(f"/api/annotations/{sticky['id']}", json={}).status_code == 404


def test_voice_note_audio(client, doc):
    doc_id, _ = doc
    a = _create(
        client, document_id=doc_id, page_index=0, type="voice_note", anchor={"point": [10, 10]}
    ).json()
    bad = client.post(
        f"/api/annotations/{a['id']}/audio", files={"file": ("x.txt", b"hi", "text/plain")}
    )
    assert bad.status_code == 415
    ok = client.post(
        f"/api/annotations/{a['id']}/audio",
        params={"duration_s": 2.5},
        files={"file": ("note.webm", b"\x1aE\xdf\xa3fake", "audio/webm;codecs=opus")},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["has_audio"] and ok.json()["body"]["duration_s"] == 2.5
    got = client.get(f"/api/annotations/{a['id']}/audio")
    assert got.status_code == 200 and got.content.startswith(b"\x1aE")
    assert client.delete(f"/api/annotations/{a['id']}").status_code == 204


@pytest.mark.parametrize(
    ("body", "response", "correct"),
    [
        (
            {
                "question_type": "multiple_choice",
                "prompt": "Pick",
                "choices": ["a", "b"],
                "answer": 1,
            },
            1,
            True,
        ),
        (
            {
                "question_type": "multiple_choice",
                "prompt": "Pick",
                "choices": ["a", "b"],
                "answer": 1,
            },
            0,
            False,
        ),
        ({"question_type": "true_false", "prompt": "T?", "answer": False}, False, True),
        (
            {
                "question_type": "short_answer",
                "prompt": "Who?",
                "answer": ["Ada Lovelace", "Lovelace"],
            },
            "  lovelace. ",
            True,
        ),
        (
            {
                "question_type": "matching",
                "prompt": "Match",
                "pairs": [["cat", "meow"], ["dog", "woof"]],
            },
            {"cat": "meow", "dog": "woof"},
            True,
        ),
        (
            {
                "question_type": "matching",
                "prompt": "Match",
                "pairs": [["cat", "meow"], ["dog", "woof"]],
            },
            {"cat": "woof", "dog": "meow"},
            False,
        ),
        ({"question_type": "essay", "prompt": "Discuss"}, "Long answer", None),
    ],
)
def test_bubble_checks(client, doc, body, response, correct):
    doc_id, pages = doc
    w = _words(pages, 0, "Alpha", 1)
    a = _create(
        client,
        document_id=doc_id,
        page_index=0,
        type="bubble_note",
        anchor={"word_ids": [w[0]["id"]]},
        body=body,
    )
    assert a.status_code == 201, a.text
    res = client.post(
        f"/api/annotations/{a.json()['id']}/check", json={"response": response}
    ).json()
    assert res["correct"] is correct
    assert res["graded"] is (correct is not None)


def test_study_outline_groups_and_orders(client, doc):
    doc_id, pages = doc
    beta = _words(pages, 0, "Beta", 2)
    alpha = _words(pages, 0, "Alpha", 2)
    page2 = _words(pages, 1, "Alpha", 1)
    for page, words, color, note in [
        (1, page2, "main_claim", ""),
        (0, beta, "main_claim", "key idea"),
        (0, alpha, "main_claim", ""),
        (0, alpha[:1], "evidence", ""),
    ]:
        _create(
            client,
            document_id=doc_id,
            page_index=page,
            type="highlight",
            color_key=color,
            anchor={"word_ids": [w["id"] for w in words]},
            body={"note": note},
        )
    out = client.get(f"/api/documents/{doc_id}/study-outline").json()
    assert [g["label"] for g in out["groups"]] == ["Main Claim", "Evidence"]
    claims = out["groups"][0]["items"]
    assert [c["text"] for c in claims] == ["Alpha column", "Beta column", "Alpha"]
    assert [c["page_index"] for c in claims] == [0, 0, 1]
    assert "## Main Claim" in out["markdown"]
    assert "- “Beta column” (p. 1) — key idea" in out["markdown"]

    only = client.get(f"/api/documents/{doc_id}/study-outline", params={"color": "evidence"}).json()
    assert [g["color_key"] for g in only["groups"]] == ["evidence"]


def test_palette_is_customizable(client):
    res = client.patch(
        "/api/highlight-colors/question", json={"label": "Confusing", "color": "#f9a8d4"}
    )
    assert res.status_code == 200 and res.json()["color"] == "#F9A8D4"
    assert client.patch("/api/highlight-colors/question", json={"color": "red"}).status_code == 422
    client.patch("/api/highlight-colors/question", json={"label": "Question"})


def test_annotated_pdf_export(client, doc):
    import pymupdf

    doc_id, pages = doc
    ids = [w["id"] for w in _words(pages, 0, "Alpha", 7)]
    other = [w["id"] for w in _words(pages, 0, "Beta", 3)]
    for kw in (
        {"type": "highlight", "color_key": "main_claim", "anchor": {"word_ids": ids}},
        {"type": "circle", "color_key": "circle_primary", "anchor": {"word_ids": other[:1]}},
        {"type": "strike", "anchor": {"word_ids": other}},
        {
            "type": "sticky_note",
            "anchor": {"point": [500, 100]},
            "body": {"text": "Ask", "color": "pink"},
        },
        {
            "type": "text_box",
            "anchor": {"rects": [[100, 600, 300, 650]]},
            "body": {"text": "Answer: 42"},
        },
        {"type": "footnote", "anchor": {"word_ids": other[:2]}, "body": {"text": "See ch. 2"}},
    ):
        assert _create(client, document_id=doc_id, page_index=0, **kw).status_code == 201

    res = client.get(f"/api/documents/{doc_id}/annotated.pdf")
    assert res.status_code == 200, res.text
    assert res.headers["content-type"] == "application/pdf"
    assert "attachment" in res.headers["content-disposition"]
    with pymupdf.open(stream=res.content, filetype="pdf") as pdf:
        kinds = [a.type[1] for a in pdf[0].annots()]
        assert pdf[1].first_annot is None
    # highlight, circle (one per line), strike, sticky, text box, footnote underline + marker
    for kind in ("Highlight", "Circle", "StrikeOut", "Text", "FreeText", "Underline"):
        assert kind in kinds, kinds
    assert int(res.headers["x-annotation-count"]) == len(kinds)
    contents = [
        a.info["content"] for a in pymupdf.open(stream=res.content, filetype="pdf")[0].annots()
    ]
    assert "Ask" in contents and "[1] See ch. 2" in contents

    # the stored original is untouched
    original = client.get(f"/api/documents/{doc_id}/file").content
    with pymupdf.open(stream=original, filetype="pdf") as pdf:
        assert pdf[0].first_annot is None


def test_annotated_pdf_needs_a_document(client):
    assert client.get("/api/documents/nope/annotated.pdf").status_code == 404

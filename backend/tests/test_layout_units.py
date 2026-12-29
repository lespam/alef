from app.models import ZoneBehavior, ZoneKind
from app.services import docling_layout
from app.services.layout import PageLayout, RawWord, RawZone, build_words


def test_build_words_offsets_lines_sentences():
    words = [
        RawWord("Hi", (0, 0, 1, 1), (0,)),
        RawWord("there.", (1, 0, 2, 1), (0,)),
        RawWord("Next", (0, 2, 1, 3), (1,)),
    ]
    text, built = build_words(words)
    assert text == "Hi there. Next"
    assert [(b.line_index, b.sentence_index) for b in built] == [(0, 0), (0, 0), (1, 1)]
    assert [text[b.char_start : b.char_end] for b in built] == ["Hi", "there.", "Next"]


def test_approximate_words_stay_inside_region():
    box = (100.0, 200.0, 300.0, 260.0)
    words = docling_layout.approximate_words(box, "one two three four five six seven eight")
    assert [w.text for w in words][:2] == ["one", "two"]
    for w in words:
        x0, y0, x1, y1 = w.bbox
        assert 100 <= x0 < x1 <= 300.0001 and 200 <= y0 < y1 <= 260.0001


def test_docling_regions_reassign_pymupdf_words(monkeypatch):
    base = [
        PageLayout(
            width=600,
            height=800,
            zones=[
                RawZone(
                    ZoneKind.PARAGRAPH,
                    (0, 0, 600, 800),
                    words=[
                        RawWord("Header", (10, 10, 60, 20), (0,)),
                        RawWord("Body", (10, 100, 50, 110), (1,)),
                    ],
                )
            ],
        )
    ]
    regions = {
        0: [
            (RawZone(ZoneKind.PAGE_HEADER, (0, 0, 600, 40), behavior=ZoneBehavior.IGNORE), ""),
            (RawZone(ZoneKind.PARAGRAPH, (0, 90, 600, 200)), "Body"),
        ]
    }
    monkeypatch.setattr(docling_layout, "regions_by_page", lambda _doc: regions)
    pages, approx = docling_layout.merge_with_pymupdf(object(), base)
    assert not approx
    z = pages[0].zones
    assert [(r.kind, [w.text for w in r.words]) for r in z] == [
        (ZoneKind.PAGE_HEADER, ["Header"]),
        (ZoneKind.PARAGRAPH, ["Body"]),
    ]
    assert z[0].behavior == ZoneBehavior.IGNORE

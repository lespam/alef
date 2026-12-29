# ruff: noqa: E501
"""Expected values for frontend/offline/test, taken from the backend's own functions.

The offline app reimplements these services in TypeScript; its tests compare both.
Usage: ``python -m scripts.offline_fixtures > ../frontend/offline/test/expected.json``
"""

import json

from app.services import calculator, citations, writing

EXPRESSIONS = [
    ("3+4*2", "en"), ("3+4*2", "es"), ("1/3", "en"), ("2^3^2", "en"), ("-2^2", "en"), ("√9+1", "es"),
    ("sqrt(16)", "en"), ("50%", "es"), ("0,1+0,2", "es"), ("1/0", "es"), ("3+", "en"), ("(2", "en"),
    ("abc", "en"), ("9^99", "en"), ("1234567.891*10", "en"), ("-5+2", "en"), ("√(0-4)", "en"), ("200*10%", "en"),
]  # fmt: skip
SOURCES = [
    {"type": "article-journal", "title": "Reading And The Brain: A study of DNA", "container-title": "Journal of Reading",
     "author": [{"family": "García", "given": "Ana María"}, {"family": "Lee", "given": "Jean-Paul"}],
     "issued": {"date-parts": [[2021, 5, 3]]}, "volume": "12", "issue": "3", "page": "10-22", "DOI": "10.1000/xyz123"},
    {"type": "book", "title": "How We Learn", "author": [{"family": "Dehaene", "given": "Stanislas"}],
     "issued": {"date-parts": [[2020]]}, "publisher": "Viking", "edition": "2nd"},
    {"type": "chapter", "title": "Dyslexia today", "container-title": "Handbook of Literacy", "publisher": "Press & Co",
     "author": [{"family": "A", "given": "B"}, {"family": "C", "given": "D"}, {"family": "E", "given": "F"}],
     "editor": [{"family": "Ruiz", "given": "Eva"}], "issued": {"date-parts": [[2019]]}, "page": "5"},
    {"type": "webpage", "title": "What is reading?", "container-title": "Reading Hub", "URL": "https://example.org/a_b",
     "author": [{"literal": "Reading Hub"}], "issued": {"date-parts": [[2022, 1, 9]]}},
    {"type": "report", "title": "No author here"},
]  # fmt: skip


def main() -> None:
    nodes = [
        {"id": i, "position": {"x": x, "y": y}, "data": {"label": f"Idea {i}", "notes": n}}
        for i, x, y, n in [("a", 0, 0, ""), ("c", 300, 105, "note c"), ("b", 0, 110, ""), ("d", 0, 200, ""),
                           ("e", 0, 300, "deep"), ("f", 0, 400, "deeper"), ("g", 900, 50, ""), ("x", 0, 900, ""), ("y", 0, 950, "")]
    ]  # fmt: skip
    pairs = ["ac", "ab", "bd", "de", "ef", "xy", "yx", "cb"]
    edges = [{"id": p, "source": p[0], "target": p[1]} for p in pairs]
    outline = writing.outline_from_graph(nodes, edges)
    keyed = [{**c, "_key": citations.bibtex_key(c)} for c in SOURCES]
    out = {
        "calculator": [
            {"expression": e, "language": lang, "result": calculator.calculate(e, lang)}
            for e, lang in EXPRESSIONS
        ],
        "citations": [
            {"csl": c, "key": citations.bibtex_key(c), "formatted": citations.formatted(c, None)}
            for c in SOURCES
        ],
        "bibliography": {s: citations.bibliography(keyed, s) for s in ("apa", "mla", "bibtex")},
        "writing": {
            "nodes": nodes,
            "edges": edges,
            "outline": writing.outline_to_markdown(outline),
            "scaffold": writing.draft_scaffold(outline),
            "topic_words": writing.topic_words_from(nodes),
        },
    }
    print(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()

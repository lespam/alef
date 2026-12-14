"""Citations: CSL-JSON items formatted as APA 7, MLA 9 and BibTeX (no external styles).

Formatted strings use Markdown italics (``*Title*``) so the draft editor and exports keep
emphasis. Supported CSL types: book, chapter, article-journal, article-magazine,
article-newspaper, webpage, report, thesis; anything else is formatted like a book.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

import httpx

MONTHS = [
    "Jan.",
    "Feb.",
    "Mar.",
    "Apr.",
    "May",
    "June",
    "July",
    "Aug.",
    "Sept.",
    "Oct.",
    "Nov.",
    "Dec.",
]  # MLA abbreviations
MONTHS_FULL = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
]


# ------------------------------------------------------------------ helpers


def _authors(item: dict) -> list[dict]:
    return [a for a in item.get("author") or [] if a.get("family") or a.get("literal")]


def _family(a: dict) -> str:
    return a.get("family") or a.get("literal") or ""


def _initials(given: str) -> str:
    parts = re.split(r"[\s]+", given.strip())
    out = []
    for p in parts:
        if not p:
            continue
        out.append("-".join(f"{s[0]}." for s in p.split("-") if s))
    return " ".join(out)


def _date_parts(item: dict, key: str = "issued") -> list[int]:
    d = item.get(key) or {}
    parts = (d.get("date-parts") or [[]])[0] or []
    return [int(x) for x in parts if str(x).lstrip("-").isdigit()]


def year(item: dict) -> str:
    p = _date_parts(item)
    return str(p[0]) if p else "n.d."


def _end(s: str, mark: str = ".") -> str:
    s = s.rstrip()
    return s if not s or s[-1] in ".?!" else s + mark


def _sentence_case(title: str) -> str:
    """APA wants sentence case for article/book titles; keep acronyms and words after colons."""
    words = title.split(" ")
    out = []
    cap_next = True
    for w in words:
        if cap_next:
            out.append(w[:1].upper() + w[1:])
        elif w.isupper() and len(w) > 1 or any(c.isupper() for c in w[1:]):
            out.append(w)
        else:
            out.append(w.lower())
        cap_next = w.endswith((":", "?", "!"))
    return " ".join(out)


def _doi_url(item: dict) -> str:
    if item.get("DOI"):
        doi = re.sub(r"^(https?://(dx\.)?doi\.org/)", "", str(item["DOI"]).strip(), flags=re.I)
        return f"https://doi.org/{doi}"
    return str(item.get("URL") or "")


# --------------------------------------------------------------------- APA 7


def _apa_names(authors: list[dict]) -> str:
    names = []
    for a in authors:
        if a.get("literal"):
            names.append(a["literal"])
        else:
            ini = _initials(a.get("given", ""))
            names.append(f"{a['family']}, {ini}" if ini else a["family"])
    if not names:
        return ""
    if len(names) == 1:
        return names[0]
    if len(names) <= 20:
        return ", ".join(names[:-1]) + ", & " + names[-1]
    return ", ".join(names[:19]) + ", . . . " + names[-1]


def apa(item: dict) -> str:
    t = normalize_type(item.get("type", "book"))
    authors = _apa_names(_authors(item))
    p = _date_parts(item)
    date = year(item)
    if t in ("article-newspaper", "article-magazine", "webpage") and len(p) >= 2:
        date += f", {MONTHS_FULL[p[1] - 1]}" + (f" {p[2]}" if len(p) >= 3 else "")
    title = _sentence_case(str(item.get("title", "")).strip())
    container = str(item.get("container-title", "")).strip()
    link = _doi_url(item)
    lead = f"{_end(authors)} ({date})." if authors else ""

    if t.startswith("article"):
        tail = f"*{container}*" if container else ""
        if item.get("volume"):
            tail += f", *{item['volume']}*"
        if item.get("issue"):
            tail += f"({item['issue']})"
        if item.get("page"):
            tail += f", {str(item['page']).replace('-', '–')}"
        body = f"{_end(title)} {_end(tail)}" if tail else _end(title)
    elif t == "chapter":
        eds = item.get("editor") or []
        ed = ""
        if eds:
            names = [f"{_initials(e.get('given', ''))} {_family(e)}".strip() for e in eds]
            ed = f"In {' & '.join(names)} (Ed{'s' if len(eds) > 1 else ''}.), "
        else:
            ed = "In "
        pages = f" (pp. {str(item['page']).replace('-', '–')})" if item.get("page") else ""
        body = f"{_end(title)} {ed}*{container}*{pages}."
        if item.get("publisher"):
            body += f" {_end(item['publisher'])}"
    elif t == "webpage":
        body = f"*{title}*."
        if container and container not in authors:
            body += f" {_end(container)}"
    else:  # book, report, thesis…
        ed = f" ({item['edition']} ed.)" if item.get("edition") else ""
        body = f"*{title}*{ed}."
        if item.get("publisher"):
            body += f" {_end(item['publisher'])}"
    if not lead:  # no author: title moves to the author slot
        return f"{body.rstrip('.')} ({date}). {link}".strip()
    return f"{lead} {body} {link}".strip()


def apa_in_text(item: dict, page: str | None = None) -> str:
    a = _authors(item)
    if not a:
        name = f"*{str(item.get('title', ''))[:40]}*"
    elif len(a) == 1:
        name = _family(a[0])
    elif len(a) == 2:
        name = f"{_family(a[0])} & {_family(a[1])}"
    else:
        name = f"{_family(a[0])} et al."
    loc = f", p. {page}" if page else ""
    return f"({name}, {year(item)}{loc})"


# --------------------------------------------------------------------- MLA 9


def mla(item: dict) -> str:
    t = normalize_type(item.get("type", "book"))
    a = _authors(item)
    if not a:
        names = ""
    elif a[0].get("literal"):
        names = a[0]["literal"]
    else:
        first = f"{a[0]['family']}, {a[0].get('given', '')}".strip(", ")
        if len(a) == 1:
            names = first
        elif len(a) == 2:
            second = f"{a[1].get('given', '')} {_family(a[1])}".strip()
            names = f"{first}, and {second}"
        else:
            names = f"{first}, et al"
    title = str(item.get("title", "")).strip()
    container = str(item.get("container-title", "")).strip()
    p = _date_parts(item)
    date = ""
    if p:
        date = str(p[0])
        if len(p) >= 2:
            date = f"{MONTHS[p[1] - 1]} {p[0]}"
            if len(p) >= 3:
                date = f"{p[2]} {date}"
    parts = [_end(names)] if names else []
    if t.startswith("article") or t in ("chapter", "webpage"):
        parts.append(f"“{_end(title)}”")
        elems = []
        if container:
            elems.append(f"*{container}*")
        if t == "chapter" and item.get("editor"):
            eds = item["editor"]
            elems.append(
                "edited by "
                + " and ".join(f"{e.get('given', '')} {_family(e)}".strip() for e in eds)
            )
        if item.get("volume"):
            elems.append(f"vol. {item['volume']}")
        if item.get("issue"):
            elems.append(f"no. {item['issue']}")
        if item.get("publisher") and t in ("chapter", "webpage"):
            elems.append(item["publisher"])
        if date:
            elems.append(date)
        if item.get("page"):
            pg = str(item["page"]).replace("-", "–")
            elems.append(f"{'pp' if '–' in pg else 'p'}. {pg}")
        link = _doi_url(item).replace("https://", "")
        if link:
            elems.append(link)
        if elems:
            parts.append(_end(", ".join(elems)))
    else:
        parts.append(f"*{title}*.")
        elems = []
        if item.get("edition"):
            elems.append(f"{item['edition']} ed.")
        if item.get("publisher"):
            elems.append(item["publisher"])
        if p:
            elems.append(str(p[0]))
        if elems:
            parts.append(_end(", ".join(elems)))
    return " ".join(parts)


def mla_in_text(item: dict, page: str | None = None) -> str:
    a = _authors(item)
    if not a:
        name = f"*{str(item.get('title', ''))[:40]}*"
    elif len(a) == 1:
        name = _family(a[0])
    elif len(a) == 2:
        name = f"{_family(a[0])} and {_family(a[1])}"
    else:
        name = f"{_family(a[0])} et al."
    return f"({name}{' ' + page if page else ''})"


# ------------------------------------------------------------------ BibTeX

_BIB_TYPES = {
    "article-journal": "article",
    "article-magazine": "article",
    "article-newspaper": "article",
    "chapter": "incollection",
    "report": "techreport",
    "thesis": "phdthesis",
    "webpage": "misc",
    "book": "book",
}


def _ascii(s: str) -> str:
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()


def bibtex_key(item: dict) -> str:
    a = _authors(item)
    fam = _ascii(_family(a[0])) if a else ""
    word = next(
        (w for w in re.findall(r"[A-Za-z]+", _ascii(str(item.get("title", "")))) if len(w) > 3),
        "untitled",
    )
    y = year(item)
    return re.sub(r"[^A-Za-z0-9]", "", f"{fam.lower()}{'' if y == 'n.d.' else y}{word.lower()}")


def _bib_escape(s: str) -> str:
    return re.sub(r"([&%$#_{}])", r"\\\1", str(s))


def bibtex(item: dict, key: str | None = None) -> str:
    kind = _BIB_TYPES.get(normalize_type(item.get("type", "book")), "misc")
    fields: list[tuple[str, str]] = []
    a = _authors(item)
    if a:
        fields.append(
            (
                "author",
                " and ".join(
                    x.get("literal") or f"{x['family']}, {x.get('given', '')}".strip(", ")
                    for x in a
                ),
            )
        )
    if item.get("title"):
        fields.append(("title", "{" + _bib_escape(item["title"]) + "}"))
    container = item.get("container-title")
    if container:
        fields.append(("journal" if kind == "article" else "booktitle", _bib_escape(container)))
    for csl_key, bib_key in (
        ("volume", "volume"),
        ("issue", "number"),
        ("page", "pages"),
        ("publisher", "publisher"),
        ("publisher-place", "address"),
        ("edition", "edition"),
        ("DOI", "doi"),
        ("URL", "url"),
    ):
        if item.get(csl_key):
            v = str(item[csl_key])
            if csl_key == "page":
                v = v.replace("–", "--").replace("-", "--").replace("----", "--")
            fields.append((bib_key, v if csl_key in ("DOI", "URL") else _bib_escape(v)))
    p = _date_parts(item)
    if p:
        fields.append(("year", str(p[0])))
    body = ",\n".join(f"  {k} = {{{v}}}" for k, v in fields)
    return f"@{kind}{{{key or bibtex_key(item)},\n{body}\n}}"


# ------------------------------------------------------------------ public


def formatted(item: dict, key: str | None = None) -> dict[str, str]:
    return {
        "apa": apa(item),
        "mla": mla(item),
        "bibtex": bibtex(item, key),
        "apa_in_text": apa_in_text(item),
        "mla_in_text": mla_in_text(item),
    }


def bibliography(items: list[dict], style: str) -> str:
    """Markdown reference list. APA and MLA sort by first author, then year."""
    if style == "bibtex":
        return "\n\n".join(bibtex(i, i.get("_key")) for i in items) + ("\n" if items else "")
    fmt = apa if style == "apa" else mla
    heading = "References" if style == "apa" else "Works Cited"

    def sort_key(i: dict) -> tuple[str, str]:
        a = _authors(i)
        return ((_family(a[0]) if a else str(i.get("title", ""))).lower(), year(i))

    entries = [fmt(i) for i in sorted(items, key=sort_key)]
    return f"## {heading}\n\n" + "\n\n".join(entries) + "\n"


def name_from_string(s: str) -> dict[str, str]:
    """'Ada Lovelace' or 'Lovelace, Ada' → CSL name."""
    s = s.strip()
    if "," in s:
        fam, given = s.split(",", 1)
        return {"family": fam.strip(), "given": given.strip()}
    parts = s.split()
    if len(parts) == 1:
        return {"family": parts[0]}
    return {"family": parts[-1], "given": " ".join(parts[:-1])}


def from_document(title: str, author: str | None, meta: dict[str, Any]) -> dict[str, Any]:
    item: dict[str, Any] = {"type": "book", "title": title}
    if author:
        item["author"] = [
            name_from_string(a) for a in re.split(r";|\band\b|&", author) if a.strip()
        ]
    y = meta.get("year") or meta.get("creation_year")
    if not y and isinstance(meta.get("creationDate"), str):
        m = re.search(r"(\d{4})", meta["creationDate"])
        y = m.group(1) if m else None
    if y:
        item["issued"] = {"date-parts": [[int(y)]]}
    if meta.get("source_url"):
        item["type"] = "webpage"
        item["URL"] = meta["source_url"]
    return item


class LookupFailed(RuntimeError):
    pass


def fetch_doi(doi: str) -> dict[str, Any]:
    """Resolve a DOI to CSL-JSON through doi.org content negotiation (network, blocking)."""
    doi = re.sub(r"^(https?://(dx\.)?doi\.org/|doi:)", "", doi.strip(), flags=re.I)
    if not re.match(r"^10\.\d{4,9}/\S+$", doi):
        raise ValueError("That doesn't look like a DOI (it starts with 10.)")
    data = None
    error = "DOI not found"
    # doi.org content negotiation first; Crossref's transform API as a fallback (doi.org
    # sometimes answers with an HTML page instead of JSON).
    for url, headers in (
        (f"https://doi.org/{doi}", {"Accept": "application/vnd.citationstyles.csl+json"}),
        (
            f"https://api.crossref.org/works/{doi}/transform/application/vnd.citationstyles.csl+json",
            {},
        ),
    ):
        try:
            res = httpx.get(url, headers=headers, follow_redirects=True, timeout=20)
            if res.status_code == 200:
                data = res.json()
                break
            if res.status_code != 404:
                error = f"Lookup service answered {res.status_code}"
        except (httpx.HTTPError, ValueError) as exc:
            error = f"Could not reach the DOI service: {exc}"
    if not isinstance(data, dict):
        raise LookupFailed(error)
    keep = {
        "type",
        "title",
        "author",
        "editor",
        "issued",
        "container-title",
        "publisher",
        "publisher-place",
        "volume",
        "issue",
        "page",
        "DOI",
        "URL",
        "edition",
        "ISBN",
        "ISSN",
    }
    item = {k: v for k, v in data.items() if k in keep}
    if isinstance(item.get("container-title"), list):
        item["container-title"] = (item["container-title"] or [""])[0]
    if isinstance(item.get("title"), list):
        item["title"] = (item["title"] or [""])[0]
    if "issued" not in item and data.get("published"):
        item["issued"] = data["published"]
    item["type"] = normalize_type(str(item.get("type", "book")))
    return item


_TYPE_ALIASES = {
    "journal-article": "article-journal",
    "article": "article-journal",
    "book-chapter": "chapter",
    "proceedings-article": "chapter",
    "paper-conference": "chapter",
    "monograph": "book",
    "edited-book": "book",
    "reference-book": "book",
    "posted-content": "report",
    "dissertation": "thesis",
    "web": "webpage",
    "post-weblog": "webpage",
}


def normalize_type(t: str) -> str:
    """Crossref/DataCite type names → the CSL types the formatters know."""
    return _TYPE_ALIASES.get(t, t)

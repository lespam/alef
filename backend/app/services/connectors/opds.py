"""OPDS catalogs (1.x Atom and 2.0 JSON): browse, search and download books.

Library catalogs such as Project Gutenberg publish OPDS feeds. A feed is a list of
navigation entries (more feeds) and publications (books with acquisition links).
Parsing uses the stdlib only. Downloaded books go through the normal import pipeline.
"""

from __future__ import annotations

import re
import secrets as pysecrets
import xml.etree.ElementTree as ET
from dataclasses import asdict, dataclass, field
from typing import Any
from urllib.parse import quote, urljoin, urlparse

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Setting
from app.services import secrets

transport: httpx.AsyncBaseTransport | None = None  # tests inject httpx.MockTransport

ATOM = "{http://www.w3.org/2005/Atom}"
DC = "{http://purl.org/dc/terms/}"
DC11 = "{http://purl.org/dc/elements/1.1/}"
OS = "{http://a9.com/-/spec/opensearch/1.1/}"
ACQ = "http://opds-spec.org/acquisition"
SETTINGS_KEY = "opds"
MAX_BOOK_BYTES = 200 * 1024 * 1024
USER_AGENT = "LuminaRead/0.1 (OPDS reader)"

# Formats LuminaRead can import, best first (EPUB keeps structure, PDF keeps layout).
FORMATS = {
    "application/epub+zip": ".epub",
    "application/pdf": ".pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "text/html": ".html",
    "application/xhtml+xml": ".html",
    "text/plain": ".txt",
    "text/markdown": ".md",
}
# Search templates for catalogs whose OpenSearch description is missing or broken.
KNOWN_SEARCH = {
    "www.gutenberg.org": "https://www.gutenberg.org/ebooks/search.opds/?query={searchTerms}",
}
SUGGESTED = [
    {
        "title": "Project Gutenberg",
        "url": "https://www.gutenberg.org/ebooks.opds/",
        "description": "Over 75,000 free public-domain books.",
    },
]


class OPDSError(RuntimeError):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


@dataclass
class Acquisition:
    href: str
    type: str
    title: str | None = None
    size: int | None = None
    importable: bool = False
    open_access: bool = True


@dataclass
class Entry:
    id: str
    title: str
    kind: str  # navigation | publication
    href: str | None = None  # navigation target, or the full entry for a publication
    authors: list[str] = field(default_factory=list)
    summary: str | None = None
    language: str | None = None
    image: str | None = None
    acquisitions: list[Acquisition] = field(default_factory=list)


@dataclass
class Feed:
    url: str
    title: str
    entries: list[Entry]
    next: str | None = None
    previous: str | None = None
    up: str | None = None
    start: str | None = None
    search: str | None = None  # template URL with {searchTerms}, or OpenSearch description
    search_is_description: bool = False

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


# ---------------------------------------------------------------------- feeds


async def get_feeds(session: AsyncSession) -> list[dict[str, Any]]:
    row = await session.get(Setting, SETTINGS_KEY)
    feeds = (row.value or {}).get("feeds", []) if row else []
    out = []
    for f in feeds:
        has_pw = bool(secrets.get_secret(_secret_name(f["id"]))[0])
        out.append({**f, "has_password": has_pw})
    return out


async def _save_feeds(session: AsyncSession, feeds: list[dict[str, Any]]) -> None:
    row = await session.get(Setting, SETTINGS_KEY)
    clean = [{k: v for k, v in f.items() if k != "has_password"} for f in feeds]
    if row is None:
        session.add(Setting(key=SETTINGS_KEY, value={"feeds": clean}))
    else:
        row.value = {**(row.value or {}), "feeds": clean}
    await session.commit()


def _secret_name(feed_id: str) -> str:
    return f"opds_password_{feed_id}"


def check_url(url: str) -> str:
    u = urlparse(url.strip())
    if u.scheme not in ("http", "https") or not u.netloc:
        raise OPDSError("Use a full catalog address that starts with https://", 422)
    return url.strip()


async def add_feed(
    session: AsyncSession, url: str, title: str | None, username: str | None, password: str | None
) -> dict[str, Any]:
    url = check_url(url)
    feeds = await get_feeds(session)
    feed_id = pysecrets.token_hex(6)
    entry = {"id": feed_id, "url": url, "title": title or "", "username": username or None}
    if password:
        secrets.set_secret(_secret_name(feed_id), password)
    if not entry["title"]:
        try:
            feed = await browse(url, auth=(username, password) if username and password else None)
            entry["title"] = feed.title
        except OPDSError:
            entry["title"] = urlparse(url).netloc
    feeds.append(entry)
    await _save_feeds(session, feeds)
    return {**entry, "has_password": bool(password)}


async def remove_feed(session: AsyncSession, feed_id: str) -> None:
    feeds = [f for f in await get_feeds(session) if f["id"] != feed_id]
    secrets.delete_secret(_secret_name(feed_id))
    await _save_feeds(session, feeds)


async def auth_for(session: AsyncSession, url: str) -> tuple[str, str] | None:
    """Basic auth for a URL on the same host as a saved feed that has a login."""
    host = urlparse(url).netloc
    for f in await get_feeds(session):
        if f.get("username") and urlparse(f["url"]).netloc == host:
            pw, _ = secrets.get_secret(_secret_name(f["id"]))
            if pw:
                return f["username"], pw
    return None


# -------------------------------------------------------------------- fetching


async def _get(url: str, auth: tuple[str, str] | None, limit: int | None = None) -> httpx.Response:
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/atom+xml, application/opds+json, application/json;q=0.9, */*;q=0.5",
    }
    try:
        async with httpx.AsyncClient(
            transport=transport, timeout=60, follow_redirects=True, auth=auth
        ) as c:
            if limit is None:
                r = await c.get(url, headers=headers)
            else:
                async with c.stream("GET", url, headers=headers) as r:
                    if int(r.headers.get("content-length") or 0) > limit:
                        raise OPDSError("The book is larger than 200 MB.", 413)
                    chunks, total = [], 0
                    async for chunk in r.aiter_bytes():
                        total += len(chunk)
                        if total > limit:
                            raise OPDSError("The book is larger than 200 MB.", 413)
                        chunks.append(chunk)
                    r._content = b"".join(chunks)
    except httpx.HTTPError as exc:
        raise OPDSError(f"Couldn't reach the catalog: {exc}") from exc
    if r.status_code == 401:
        raise OPDSError("This catalog needs a user name and password.", 401)
    if r.status_code >= 400:
        raise OPDSError(f"The catalog answered HTTP {r.status_code}.")
    return r


async def browse(url: str, auth: tuple[str, str] | None = None) -> Feed:
    url = check_url(url)
    r = await _get(url, auth)
    final = str(r.url)
    ctype = r.headers.get("content-type", "")
    body = r.content.lstrip()
    if "json" in ctype or body[:1] == b"{":
        return parse_opds2(r.json(), final)
    return parse_atom(body, final)


async def search_url(feed: Feed, terms: str, auth: tuple[str, str] | None = None) -> str:
    fallback = KNOWN_SEARCH.get(urlparse(feed.url).netloc)
    template = feed.search
    if template and feed.search_is_description:
        try:
            r = await _get(template, auth)
            template = parse_opensearch(r.content, str(r.url))
        except OPDSError:
            template = None
    template = template or fallback
    if not template:
        raise OPDSError("This catalog has no search.", 404)
    template = re.sub(r"\{searchTerms\??\}", quote(terms), template)
    return re.sub(r"\{[^}]+\?\}", "", template)  # optional OpenSearch params left empty


async def download(url: str, auth: tuple[str, str] | None) -> tuple[bytes, str]:
    """(bytes, file extension) of an acquisition link."""
    r = await _get(check_url(url), auth, limit=MAX_BOOK_BYTES)
    ctype = r.headers.get("content-type", "").split(";")[0].strip().lower()
    ext = FORMATS.get(ctype)
    if ext is None:
        path = urlparse(str(r.url)).path.lower()
        ext = next((e for e in set(FORMATS.values()) if path.endswith(e)), None)
    if ext is None:
        if r.content[:4] == b"%PDF":
            ext = ".pdf"
        elif r.content[:2] == b"PK" and b"epub" in r.content[:200]:
            ext = ".epub"
        else:
            raise OPDSError(f"LuminaRead can't open this format ({ctype or 'unknown'}).", 415)
    return r.content, ext


# --------------------------------------------------------------------- parsing


def _text(el: ET.Element | None) -> str | None:
    if el is None:
        return None
    text = " ".join(el.itertext()).strip()
    return re.sub(r"\s+", " ", text) or None


def _is_feed_type(t: str) -> bool:
    return "atom+xml" in t or "opds" in t


def _acq(href: str, mime: str, title: str | None, length: str | None, rel: str) -> Acquisition:
    mime = (mime or "").split(";")[0].strip().lower()
    size = int(length) if length and length.isdigit() else None
    return Acquisition(
        href=href,
        type=mime,
        title=title,
        size=size,
        importable=mime in FORMATS,
        open_access=not rel.endswith(("/buy", "/borrow", "/subscribe", "/sample")),
    )


def _sort_acq(items: list[Acquisition]) -> list[Acquisition]:
    order = list(FORMATS)

    def key(a: Acquisition) -> tuple[bool, int, bool, bool]:
        rank = order.index(a.type) if a.type in order else len(order)
        # Gutenberg lists "no images" variants first; prefer the full book.
        title = (a.title or "").lower()
        return (not a.importable, rank, "no images" in title, "older" in title)

    return sorted(items, key=key)


def parse_atom(data: bytes, base: str) -> Feed:
    try:
        root = ET.fromstring(data)
    except ET.ParseError as exc:
        raise OPDSError("That address isn't an OPDS catalog.", 422) from exc
    if root.tag != f"{ATOM}feed" and root.tag != f"{ATOM}entry":
        raise OPDSError("That address isn't an OPDS catalog.", 422)
    feed = Feed(url=base, title=_text(root.find(f"{ATOM}title")) or "Catalog", entries=[])
    for link in root.findall(f"{ATOM}link"):
        rel, href, t = link.get("rel", ""), link.get("href"), link.get("type", "")
        if not href:
            continue
        absolute = urljoin(base, href)
        if rel == "next":
            feed.next = absolute
        elif rel in ("previous", "prev"):
            feed.previous = absolute
        elif rel == "up":
            feed.up = absolute
        elif rel == "start":
            feed.start = absolute
        elif rel == "search" and not feed.search:
            feed.search = absolute
            feed.search_is_description = "opensearchdescription" in t
    nodes = [root] if root.tag == f"{ATOM}entry" else root.findall(f"{ATOM}entry")
    for e in nodes:
        entry = _atom_entry(e, base)
        if entry is None:
            continue
        prev = feed.entries[-1] if feed.entries else None
        if (  # one book listed as several entries (e.g. with and without images)
            prev
            and entry.kind == prev.kind == "publication"
            and entry.acquisitions
            and (entry.title, entry.authors) == (prev.title, prev.authors)
        ):
            seen = {a.href for a in prev.acquisitions}
            prev.acquisitions = _sort_acq(
                prev.acquisitions + [a for a in entry.acquisitions if a.href not in seen]
            )
            continue
        feed.entries.append(entry)
    return feed


def _atom_entry(e: ET.Element, base: str) -> Entry | None:
    title = _text(e.find(f"{ATOM}title")) or "Untitled"
    authors = [n for a in e.findall(f"{ATOM}author") if (n := _text(a.find(f"{ATOM}name")))]
    summary = _text(e.find(f"{ATOM}summary")) or _text(e.find(f"{ATOM}content"))
    language = _text(e.find(f"{DC}language")) or _text(e.find(f"{DC11}language"))
    acqs: list[Acquisition] = []
    nav, alt, image, thumb = None, None, None, None
    for link in e.findall(f"{ATOM}link"):
        rel, href, t = link.get("rel", ""), link.get("href"), link.get("type", "")
        if not href:
            continue
        absolute = href if href.startswith("data:") else urljoin(base, href)
        if rel.startswith(ACQ):
            acqs.append(_acq(absolute, t, link.get("title"), link.get("length"), rel))
        elif rel == "http://opds-spec.org/image/thumbnail":
            thumb = absolute
        elif rel == "http://opds-spec.org/image":
            image = absolute
        elif _is_feed_type(t) and rel in ("", "subsection", "alternate", "collection"):
            if "type=entry" in t.replace(" ", ""):
                alt = absolute
            elif nav is None:
                nav = absolute
    entry_id = _text(e.find(f"{ATOM}id")) or nav or title
    picture = thumb or image
    if acqs:
        return Entry(
            entry_id,
            title,
            "publication",
            alt,
            authors,
            summary,
            language,
            picture,
            _sort_acq(acqs),
        )
    if nav:
        return Entry(entry_id, title, "navigation", nav, authors, summary, language, picture)
    if alt:  # a book whose formats are only listed on its own entry page
        return Entry(entry_id, title, "publication", alt, authors, summary, language, picture)
    return None


def parse_opensearch(data: bytes, base: str) -> str | None:
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        return None
    urls = root.findall(f"{OS}Url") or root.findall("Url")
    best = None
    for u in urls:
        t, template = u.get("type", ""), u.get("template")
        if template and _is_feed_type(t):
            return urljoin(base, template)
        best = best or template
    return urljoin(base, best) if best else None


def _names(value: Any) -> list[str]:
    items = value if isinstance(value, list) else [value] if value else []
    out = []
    for a in items:
        name = a.get("name") if isinstance(a, dict) else a
        if isinstance(name, dict):  # localized names
            name = next(iter(name.values()), None)
        if name:
            out.append(str(name))
    return out


def parse_opds2(data: dict[str, Any], base: str) -> Feed:
    if not isinstance(data, dict) or not (
        "metadata" in data or "navigation" in data or "publications" in data
    ):
        raise OPDSError("That address isn't an OPDS catalog.", 422)
    meta = data.get("metadata") or {}
    feed = Feed(url=base, title=str(meta.get("title") or "Catalog"), entries=[])
    for link in data.get("links") or []:
        rel = link.get("rel")
        rels = rel if isinstance(rel, list) else [rel]
        href = link.get("href")
        if not href:
            continue
        absolute = urljoin(base, href)
        if "next" in rels:
            feed.next = absolute
        if "previous" in rels or "prev" in rels:
            feed.previous = absolute
        if "up" in rels:
            feed.up = absolute
        if "start" in rels:
            feed.start = absolute
        if "search" in rels:
            feed.search = absolute
            feed.search_is_description = "opensearchdescription" in (link.get("type") or "")
    groups = [data, *(data.get("groups") or [])]
    for g in groups:
        for n in g.get("navigation") or []:
            if n.get("href"):
                href = urljoin(base, n["href"])
                feed.entries.append(
                    Entry(href, str(n.get("title") or "Untitled"), "navigation", href)
                )
        for p in g.get("publications") or []:
            pm = p.get("metadata") or {}
            acqs = []
            for link in p.get("links") or []:
                rel = link.get("rel")
                rels = rel if isinstance(rel, list) else [rel]
                acq_rel = next((r for r in rels if r and str(r).startswith(ACQ)), None)
                if acq_rel and link.get("href"):
                    acqs.append(
                        _acq(
                            urljoin(base, link["href"]),
                            link.get("type", ""),
                            link.get("title"),
                            None,
                            acq_rel,
                        )
                    )
            images = p.get("images") or []
            lang = pm.get("language")
            feed.entries.append(
                Entry(
                    str(pm.get("identifier") or pm.get("title")),
                    str(pm.get("title") or "Untitled"),
                    "publication",
                    None,
                    _names(pm.get("author")),
                    pm.get("description"),
                    lang[0] if isinstance(lang, list) and lang else lang,
                    urljoin(base, images[0]["href"]) if images and images[0].get("href") else None,
                    _sort_acq(acqs),
                )
            )
    return feed

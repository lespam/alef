import itertools
import json
import zipfile
from datetime import UTC, datetime, timedelta
from io import BytesIO
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app.services import secrets, vault
from app.services.connectors import gdrive, opds
from tests.fixtures import two_column_pdf


@pytest.fixture
def library(client, request):
    """A document with highlights, a sticky note, a bubble quiz, Cornell notes,
    vocabulary and a mind map."""
    data = two_column_pdf(pages=1) + f"\n% {request.node.name}\n".encode()
    d = client.post(
        "/api/documents/import", files={"file": (f"{request.node.name}.pdf", data)}
    ).json()
    doc_id = d["id"]
    layout = client.get(f"/api/documents/{doc_id}/pages/0/layout").json()
    words = [w for z in sorted(layout["zones"], key=lambda z: z["order_index"]) for w in z["words"]]

    def ann(**kw):
        r = client.post("/api/annotations", json={"document_id": doc_id, "page_index": 0, **kw})
        assert r.status_code == 201, r.text
        return r.json()

    colors = client.get("/api/highlight-colors").json()
    hl = next(c["key"] for c in colors if c["tool"] == "highlight")
    ann(type="highlight", color_key=hl, anchor={"word_ids": [w["id"] for w in words[0:2]]})
    ann(type="sticky_note", anchor={"point": [50, 50]}, body={"text": "Check this later"})
    ann(
        type="bubble_note",
        anchor={"word_ids": [words[3]["id"]]},
        body={
            "question_type": "multiple_choice",
            "prompt": "What is it?",
            "choices": ["A plant", "A rock"],
            "answer": 0,
        },
    )
    client.post("/api/cornell", json={"document_id": doc_id, "title": f"Cornell {doc_id[:6]}"})
    client.post(
        "/api/vocabulary",
        json={"term": "chlorophyll", "document_id": doc_id, "cloud": False},
    )
    m = client.post("/api/mindmaps", json={"template": "essay", "title": f"Map {doc_id[:6]}"})
    yield {
        "doc": d,
        "title": client.get(f"/api/documents/{doc_id}").json()["title"],
        "map": m.json(),
    }
    client.delete(f"/api/mindmaps/{m.json()['id']}")
    client.delete(f"/api/documents/{doc_id}")


# ------------------------------------------------------------------- rendering


def test_safe_name_and_marker_merge():
    assert vault.safe_name('a/b:c*?"<>|#^[x]') == "a-b-c-x"
    assert vault.safe_name("   ") == "Untitled"
    new = vault.note({"title": "T"}, "# T\n\nbody")
    old = new.replace(b"body", b"old body") + b"\nMy own thoughts\n"
    merged = vault.merge(new, old)
    assert b"body" in merged and b"old body" not in merged
    assert merged.endswith(b"My own thoughts\n")
    assert vault.managed_sha(merged) == vault.managed_sha(new)


def test_obsidian_export_is_idempotent_and_keeps_own_notes(client, library, tmp_path):
    r = client.put("/api/connectors/obsidian", json={"vault_path": str(tmp_path)})
    assert r.status_code == 200 and r.json()["vault_ok"], r.text
    assert (
        client.put("/api/connectors/obsidian", json={"vault_path": "relative"}).status_code == 422
    )

    first = client.post("/api/connectors/obsidian/export", json={}).json()
    doc_note = tmp_path / "LuminaRead" / "Documents" / f"{vault.safe_name(library['title'])}.md"
    assert doc_note.exists(), first
    text = doc_note.read_text()
    assert text.startswith("---\n") and f'luminaread_id: "{library["doc"]["id"]}"' in text
    assert "==" in text and "#lumina/" in text  # highlight with tag
    assert "> [!note] Sticky note" in text and "> [!question] What is it?" in text
    assert "> > [!success]- Answer" in text and "A. A plant" in text
    assert "[[Cornell notes/" in text and "[[Vocabulary/" in text
    canvas = tmp_path / "LuminaRead" / "Mind maps" / f"Map {library['doc']['id'][:6]} (map).canvas"
    data = json.loads(canvas.read_text())
    assert data["nodes"] and data["edges"] and data["nodes"][0]["type"] == "text"

    second = client.post("/api/connectors/obsidian/export", json={}).json()
    assert second["written"] == [] and second["unchanged"] >= 5

    # Own notes below the marker survive a re-export after the source changes.
    doc_note.write_text(text + "\nMy own thoughts\n")
    client.post(
        "/api/annotations",
        json={
            "document_id": library["doc"]["id"],
            "page_index": 0,
            "type": "sticky_note",
            "anchor": {"point": [60, 200]},
            "body": {"text": "Second thought"},
        },
    )
    third = client.post("/api/connectors/obsidian/export", json={}).json()
    assert str(doc_note.relative_to(tmp_path)) in third["written"]
    updated = doc_note.read_text()
    assert "Second thought" in updated and updated.endswith("My own thoughts\n")

    # Editing the managed part in Obsidian is a conflict unless overwrite is asked.
    doc_note.write_text(updated.replace("Second thought", "Edited in Obsidian"))
    client.post(
        "/api/annotations",
        json={
            "document_id": library["doc"]["id"],
            "page_index": 0,
            "type": "sticky_note",
            "anchor": {"point": [60, 300]},
            "body": {"text": "Third thought"},
        },
    )
    fourth = client.post("/api/connectors/obsidian/export", json={}).json()
    assert str(doc_note.relative_to(tmp_path)) in fourth["conflicts"]
    assert "Edited in Obsidian" in doc_note.read_text()
    forced = client.post("/api/connectors/obsidian/export", json={"overwrite": True}).json()
    assert str(doc_note.relative_to(tmp_path)) in forced["written"]
    final = doc_note.read_text()
    assert "Third thought" in final and final.endswith("My own thoughts\n")


def test_obsidian_rename_moves_note(client, library, tmp_path):
    client.put("/api/connectors/obsidian", json={"vault_path": str(tmp_path)})
    client.post("/api/connectors/obsidian/export", json={})
    m = library["map"]
    old = tmp_path / "LuminaRead" / "Mind maps" / f"{m['title']}.md"
    assert old.exists()
    client.patch(f"/api/mindmaps/{m['id']}", json={"title": "Renamed essay plan"})
    res = client.post("/api/connectors/obsidian/export", json={}).json()
    assert not old.exists()
    assert (tmp_path / "LuminaRead" / "Mind maps" / "Renamed essay plan.md").exists()
    assert any("Renamed essay plan.md" in m for m in res["moved"])


def test_obsidian_zip(client, library):
    r = client.get("/api/connectors/obsidian/export.zip")
    assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
    names = zipfile.ZipFile(BytesIO(r.content)).namelist()
    assert f"LuminaRead/Documents/{vault.safe_name(library['title'])}.md" in names
    assert any(n.endswith(".canvas") for n in names)


# ------------------------------------------------------------------ Google Drive


class FakeDrive:
    """Just enough of OAuth + Drive v3 for the connector."""

    def __init__(self):
        self.files: dict[str, dict] = {}
        self.ids = itertools.count(1)
        self.sessions: dict[str, dict] = {}
        self.clock = datetime(2026, 1, 1, tzinfo=UTC)
        self.token_requests: list[dict] = []
        self.uploads = 0

    def tick(self) -> str:
        self.clock += timedelta(seconds=10)
        return self.clock.isoformat().replace("+00:00", "Z")

    def handler(self, request: httpx.Request) -> httpx.Response:
        url = urlparse(str(request.url))
        params = {k: v[0] for k, v in parse_qs(url.query).items()}
        path = url.path
        if url.netloc == "oauth2.googleapis.com":
            if path == "/revoke":
                return httpx.Response(200)
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            self.token_requests.append(form)
            if form["grant_type"] == "authorization_code":
                assert form["code_verifier"] and form["client_secret"] == "shh-secret"
                return httpx.Response(
                    200,
                    json={
                        "access_token": "at-1",
                        "refresh_token": "rt-1",
                        "expires_in": 3600,
                        "scope": f"{gdrive.SCOPE_FILE} {gdrive.SCOPE_READ}",
                    },
                )
            return httpx.Response(200, json={"access_token": "at-2", "expires_in": 3600})
        assert request.headers["authorization"].startswith("Bearer at-")
        if path == "/drive/v3/about":
            return httpx.Response(200, json={"user": {"emailAddress": "reader@example.com"}})
        if path.startswith("/session/") and request.method == "PUT":
            s = self.sessions.pop(path)
            f = self.files.setdefault(s["id"], {"id": s["id"]})
            f.update(s["meta"])
            f["content"] = request.content
            f["modifiedTime"] = self.tick()
            f.setdefault("trashed", False)
            self.uploads += 1
            return httpx.Response(200, json={"id": f["id"], "modifiedTime": f["modifiedTime"]})
        if path.startswith("/upload/drive/v3/files"):
            meta = json.loads(request.content or b"{}")
            if request.method == "PATCH":
                fid = path.rsplit("/", 1)[1]
                if fid not in self.files:
                    return httpx.Response(404, json={"error": {"message": "not found"}})
            else:
                fid = f"f{next(self.ids)}"
            loc = f"https://www.googleapis.com/session/{fid}-{len(self.sessions)}"
            self.sessions[urlparse(loc).path] = {"id": fid, "meta": meta}
            return httpx.Response(200, headers={"location": loc})
        if path == "/drive/v3/files" and request.method == "POST":
            meta = json.loads(request.content)
            fid = f"d{next(self.ids)}"
            self.files[fid] = {"id": fid, "trashed": False, **meta}
            return httpx.Response(200, json={"id": fid})
        if path == "/drive/v3/files" and request.method == "GET":
            q = params["q"]
            if "application/vnd.google-apps.folder" in q:
                name = q.split("name = '")[1].split("'")[0]
                parent = q.split("and '")[1].split("'")[0]
                hits = [
                    {"id": f["id"]}
                    for f in self.files.values()
                    if f.get("name") == name
                    and parent in f.get("parents", [])
                    and not f.get("trashed")
                ]
                return httpx.Response(200, json={"files": hits})
            return httpx.Response(
                200,
                json={
                    "files": [
                        {
                            "id": "user-pdf",
                            "name": "Biology notes.pdf",
                            "mimeType": "application/pdf",
                            "size": "1200",
                        }
                    ]
                },
            )
        if path.startswith("/drive/v3/files/"):
            fid = path.split("/")[4]
            if fid == "user-pdf":
                if params.get("alt") == "media":
                    return httpx.Response(200, content=two_column_pdf(pages=1) + b"\n% drive\n")
                return httpx.Response(
                    200,
                    json={"id": fid, "name": "Biology notes.pdf", "mimeType": "application/pdf"},
                )
            f = self.files.get(fid)
            if f is None:
                return httpx.Response(404, json={"error": {"message": "File not found"}})
            if request.method == "PATCH":
                f["parents"] = [params["addParents"]]
                return httpx.Response(200, json={"id": fid})
            if params.get("alt") == "media":
                return httpx.Response(200, content=f["content"])
            return httpx.Response(
                200,
                json={k: f.get(k) for k in ("id", "modifiedTime", "trashed", "parents")},
            )
        raise AssertionError(f"Unexpected {request.method} {request.url}")


@pytest.fixture
def drive(client):
    fake = FakeDrive()
    gdrive.transport = httpx.MockTransport(fake.handler)
    gdrive._token.clear()
    yield fake
    client.delete("/api/connectors/gdrive/client")
    gdrive.transport = None
    gdrive._token.clear()


CLIENT_JSON = json.dumps(
    {
        "installed": {
            "client_id": "123-abc.apps.googleusercontent.com",
            "client_secret": "shh-secret",
        }
    }
)


def _connect(client) -> None:
    r = client.put("/api/connectors/gdrive/client", json={"client_json": CLIENT_JSON})
    assert r.status_code == 200 and r.json()["client_configured"], r.text
    auth = client.post(
        "/api/connectors/gdrive/authorize",
        json={"origin": "http://localhost:3000", "allow_import": True},
    ).json()["url"]
    q = parse_qs(urlparse(auth).query)
    assert q["code_challenge_method"] == ["S256"] and gdrive.SCOPE_READ in q["scope"][0]
    assert q["redirect_uri"] == ["http://localhost:3000/api/connectors/gdrive/callback"]
    cb = client.get(
        "/api/connectors/gdrive/callback",
        params={"state": q["state"][0], "code": "the-code"},
        follow_redirects=False,
    )
    assert cb.status_code == 303
    assert cb.headers["location"] == "http://localhost:3000/settings?drive=connected#connections"


def test_drive_client_and_oauth(client, drive):
    bad = client.put("/api/connectors/gdrive/client", json={"client_json": '{"x": 1}'})
    assert bad.status_code == 422
    _connect(client)
    st = client.get("/api/connectors/gdrive").json()
    assert st["connected"] and st["can_import"] and st["account"] == "reader@example.com"
    # Secrets never reach the settings table or the API.
    assert secrets.get_secret(gdrive.REFRESH_TOKEN)[0] == "rt-1"
    assert "shh-secret" not in json.dumps(st) and "rt-1" not in json.dumps(st)
    assert gdrive.REFRESH_TOKEN not in [k["name"] for k in client.get("/api/settings/keys").json()]
    # A reused state is refused.
    stale = client.get(
        "/api/connectors/gdrive/callback",
        params={"state": "nope", "code": "x"},
        follow_redirects=False,
    )
    assert "drive=failed" in stale.headers["location"]
    assert not client.delete("/api/connectors/gdrive").json()["connected"]


def test_drive_sync_idempotent_merge_and_conflict(client, library, drive):
    _connect(client)
    first = client.post("/api/connectors/gdrive/sync", json={}).json()
    doc_path = f"LuminaRead/Documents/{vault.safe_name(library['title'])}.md"
    assert doc_path in first["uploaded"]
    folders = [f for f in drive.files.values() if f.get("mimeType") == gdrive.FOLDER_MIME]
    assert {f["name"] for f in folders} >= {"LuminaRead", "Documents", "Mind maps"}

    uploads = drive.uploads
    again = client.post("/api/connectors/gdrive/sync", json={}).json()
    assert again["uploaded"] == [] and drive.uploads == uploads

    # Someone adds own notes in Drive below the marker: kept on the next push.
    doc_file = next(
        f
        for f in drive.files.values()
        if f.get("name") == doc_path.rsplit("/")[-1]
        and b'luminaread_type: "document"' in f.get("content", b"")
    )
    doc_file["content"] += b"\nWritten in Drive\n"
    doc_file["modifiedTime"] = drive.tick()
    client.post(
        "/api/annotations",
        json={
            "document_id": library["doc"]["id"],
            "page_index": 0,
            "type": "sticky_note",
            "anchor": {"point": [10, 400]},
            "body": {"text": "New sticky"},
        },
    )
    merged = client.post("/api/connectors/gdrive/sync", json={}).json()
    assert doc_path in merged["uploaded"] and doc_path in merged["merged"]
    assert b"New sticky" in doc_file["content"] and doc_file["content"].endswith(
        b"Written in Drive\n"
    )

    # Editing the managed part in Drive is a conflict.
    doc_file["content"] = doc_file["content"].replace(b"New sticky", b"Changed in Drive")
    doc_file["modifiedTime"] = drive.tick()
    client.post(
        "/api/annotations",
        json={
            "document_id": library["doc"]["id"],
            "page_index": 0,
            "type": "sticky_note",
            "anchor": {"point": [10, 500]},
            "body": {"text": "Another sticky"},
        },
    )
    conflict = client.post("/api/connectors/gdrive/sync", json={}).json()
    assert doc_path in conflict["conflicts"]

    # The folder is trashed in Drive: the next sync recreates everything.
    root = next(f for f in folders if f["name"] == "LuminaRead")
    root["trashed"] = True
    redo = client.post("/api/connectors/gdrive/sync", json={"overwrite": True}).json()
    assert doc_path in redo["uploaded"]
    roots = [
        f for f in drive.files.values() if f.get("name") == "LuminaRead" and not f.get("trashed")
    ]
    assert len(roots) == 1


def test_drive_import(client, drive):
    _connect(client)
    files = client.get("/api/connectors/gdrive/files", params={"q": "bio"}).json()
    assert files["files"][0]["id"] == "user-pdf"
    r = client.post("/api/connectors/gdrive/import", json={"file_id": "user-pdf"})
    assert r.status_code == 202, r.text
    doc = client.get(f"/api/documents/{r.json()['id']}").json()
    assert doc["status"] == "ready" and doc["source_uri"].endswith("/user-pdf/view")
    client.delete(f"/api/documents/{doc['id']}")


def test_drive_needs_connection(client, drive):
    assert client.post("/api/connectors/gdrive/sync", json={}).status_code == 409


# -------------------------------------------------------------------------- OPDS

ROOT_FEED = b"""<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dcterms="http://purl.org/dc/terms/">
  <id>urn:root</id><title>Test Library</title>
  <link rel="search" type="application/opensearchdescription+xml" href="/osd.xml"/>
  <link rel="next" href="/root?page=2"/>
  <entry><id>urn:popular</id><title>Popular</title>
    <link rel="subsection" type="application/atom+xml;profile=opds-catalog" href="/popular"/>
  </entry>
  <entry><id>urn:book:1</id><title>Plant Life</title>
    <author><name>Ada Green</name></author>
    <dcterms:language>en</dcterms:language>
    <summary>All about leaves.</summary>
    <link rel="http://opds-spec.org/image/thumbnail" type="image/jpeg" href="/cover1.jpg"/>
    <link rel="http://opds-spec.org/acquisition" type="application/x-mobipocket-ebook"
          href="/book1.mobi"/>
    <link rel="http://opds-spec.org/acquisition" type="application/pdf" href="/book1.pdf"/>
  </entry>
</feed>"""

OSD = b"""<?xml version="1.0"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <Url type="application/atom+xml;profile=opds-catalog" template="/search?q={searchTerms}"/>
</OpenSearchDescription>"""


@pytest.fixture
def catalog():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        p = request.url.path
        if p == "/private":
            if (
                request.headers.get("authorization")
                != "Basic " + __import__("base64").b64encode(b"ana:pw").decode()
            ):
                return httpx.Response(401)
            return httpx.Response(200, content=ROOT_FEED.replace(b"Test Library", b"Private"))
        if p == "/root":
            return httpx.Response(200, content=ROOT_FEED)
        if p == "/osd.xml":
            return httpx.Response(200, content=OSD)
        if p == "/search":
            assert request.url.params["q"] == "leaf plants"
            return httpx.Response(200, content=ROOT_FEED.replace(b"Test Library", b"Results"))
        if p == "/book1.pdf":
            return httpx.Response(
                200,
                content=two_column_pdf(pages=1) + b"\n% opds\n",
                headers={"content-type": "application/pdf"},
            )
        if p == "/v2":
            return httpx.Response(
                200,
                json={
                    "metadata": {"title": "JSON Library"},
                    "navigation": [{"href": "/new", "title": "New"}],
                    "publications": [
                        {
                            "metadata": {"title": "Roots", "author": [{"name": "Bo"}]},
                            "links": [
                                {
                                    "rel": "http://opds-spec.org/acquisition/open-access",
                                    "type": "application/epub+zip",
                                    "href": "/roots.epub",
                                }
                            ],
                            "images": [{"href": "/roots.jpg"}],
                        }
                    ],
                },
                headers={"content-type": "application/opds+json"},
            )
        return httpx.Response(404)

    opds.transport = httpx.MockTransport(handler)
    yield seen
    opds.transport = None


def test_opds_browse_atom(client, catalog):
    r = client.get("/api/opds/browse", params={"url": "https://books.test/root"})
    assert r.status_code == 200, r.text
    feed = r.json()
    assert feed["title"] == "Test Library" and feed["next"] == "https://books.test/root?page=2"
    nav, book = feed["entries"]
    assert nav["kind"] == "navigation" and nav["href"] == "https://books.test/popular"
    assert book["kind"] == "publication" and book["authors"] == ["Ada Green"]
    assert book["image"] == "https://books.test/cover1.jpg"
    assert book["acquisitions"][0]["type"] == "application/pdf"  # importable first
    assert book["acquisitions"][0]["importable"] and not book["acquisitions"][1]["importable"]


def test_opds_search_and_json(client, catalog):
    r = client.get(
        "/api/opds/search", params={"url": "https://books.test/root", "q": "leaf plants"}
    )
    assert r.status_code == 200 and r.json()["title"] == "Results", r.text
    j = client.get("/api/opds/browse", params={"url": "https://books.test/v2"}).json()
    assert j["title"] == "JSON Library"
    assert [e["kind"] for e in j["entries"]] == ["navigation", "publication"]
    assert j["entries"][1]["acquisitions"][0]["href"] == "https://books.test/roots.epub"


def test_opds_feeds_with_login_and_import(client, catalog):
    assert client.post("/api/opds/feeds", json={"url": "ftp://x"}).status_code == 422
    f = client.post(
        "/api/opds/feeds",
        json={"url": "https://books.test/private", "username": "ana", "password": "pw"},
    ).json()
    assert f["title"] == "Private" and f["has_password"] and "password" not in f
    assert client.get("/api/opds/browse", params={"url": "https://books.test/private"}).is_success
    client.delete(f"/api/opds/feeds/{f['id']}")
    assert not secrets.get_secret(f"opds_password_{f['id']}")[0]
    assert (
        client.get("/api/opds/browse", params={"url": "https://books.test/private"}).status_code
        == 401
    )

    r = client.post(
        "/api/opds/import",
        json={
            "href": "https://books.test/book1.pdf",
            "title": "Plant Life",
            "authors": ["Ada Green"],
            "language": "en",
        },
    )
    assert r.status_code == 202, r.text
    doc = client.get(f"/api/documents/{r.json()['id']}").json()
    assert doc["status"] == "ready" and doc["author"] == "Ada Green"
    assert doc["source_uri"] == "https://books.test/book1.pdf"
    client.delete(f"/api/documents/{doc['id']}")

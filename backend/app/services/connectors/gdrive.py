"""Google Drive: OAuth 2.0 (PKCE), note/backup sync and file import over the REST API.

Plain httpx (no Google client libraries), so tests swap ``transport`` for a mock.

- Scopes: ``drive.file`` always (LuminaRead only sees files it created). Importing the
  person's own files is opt-in and adds ``drive.readonly`` (asked at connect time).
- Secrets (CLAUDE.md §3.9): the OAuth client secret and the refresh token go through
  ``services/secrets.py``. The client id is not secret and lives in ``settings``.
- Sync pushes the same files as the Obsidian export into ``My Drive/LuminaRead``.
  ``sync_records`` keeps Drive file ids, the managed-part hash and Drive's
  ``modifiedTime``, so an unchanged note costs no request and an edit made in Drive is
  detected (own notes below the marker are merged, managed-part edits are conflicts).
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets as pysecrets
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath
from typing import Any
from urllib.parse import urlencode, urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Connector, Setting, SyncRecord
from app.services import secrets, vault

transport: httpx.AsyncBaseTransport | None = None  # tests inject httpx.MockTransport

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
API = "https://www.googleapis.com/drive/v3"
UPLOAD = "https://www.googleapis.com/upload/drive/v3"
SCOPE_FILE = "https://www.googleapis.com/auth/drive.file"
SCOPE_READ = "https://www.googleapis.com/auth/drive.readonly"
FOLDER_MIME = "application/vnd.google-apps.folder"
SETTINGS_KEY = "gdrive"
CLIENT_SECRET = "google_oauth_client_secret"
REFRESH_TOKEN = "google_drive_refresh_token"

IMPORT_MIMES = {
    "application/pdf": ".pdf",
    "application/epub+zip": ".epub",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "text/plain": ".txt",
    "text/markdown": ".md",
    "text/html": ".html",
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "application/vnd.google-apps.document": ".docx",  # exported as Word
}
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
MAX_IMPORT_BYTES = 512 * 1024 * 1024
MIME_BY_EXT = {
    ".md": "text/markdown",
    ".canvas": "application/json",
    ".excalidraw": "application/json",
    ".pdf": "application/pdf",
    ".epub": "application/epub+zip",
    ".docx": DOCX,
    ".txt": "text/plain",
    ".html": "text/html",
    ".htm": "text/html",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webm": "audio/webm",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
}


class DriveError(RuntimeError):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


class NotConnected(DriveError):
    def __init__(self, message: str = "Google Drive isn't connected."):
        super().__init__(message, 409)


# ----------------------------------------------------------------------- config


async def get_config(session: AsyncSession) -> dict[str, Any]:
    row = await session.get(Setting, SETTINGS_KEY)
    return dict(row.value) if row and isinstance(row.value, dict) else {}


async def set_config(session: AsyncSession, **values: Any) -> dict[str, Any]:
    row = await session.get(Setting, SETTINGS_KEY)
    current = dict(row.value) if row and isinstance(row.value, dict) else {}
    for k, v in values.items():
        if v is None:
            current.pop(k, None)
        else:
            current[k] = v
    if row is None:
        session.add(Setting(key=SETTINGS_KEY, value=current))
    else:
        row.value = current
    await session.commit()
    return current


def parse_client(text: str) -> tuple[str, str]:
    """client_id, client_secret from the JSON Google Cloud lets you download."""
    try:
        data = json.loads(text)
    except ValueError as exc:
        raise DriveError("That isn't the JSON file from Google Cloud.", 422) from exc
    block = data.get("installed") or data.get("web") or data
    cid, csec = block.get("client_id"), block.get("client_secret")
    if not cid or not csec or not str(cid).endswith(".apps.googleusercontent.com"):
        raise DriveError("The file has no OAuth client_id and client_secret.", 422)
    return str(cid), str(csec)


async def status(session: AsyncSession) -> dict[str, Any]:
    cfg = await get_config(session)
    token, _ = secrets.get_secret(REFRESH_TOKEN)
    client_secret, _ = secrets.get_secret(CLIENT_SECRET)
    scopes = cfg.get("scopes") or []
    return {
        "client_configured": bool(cfg.get("client_id") and client_secret),
        "client_id_hint": (cfg.get("client_id") or "")[:12] or None,
        "connected": bool(token),
        "account": cfg.get("account"),
        "can_import": SCOPE_READ in scopes,
        "last_sync": cfg.get("last_sync"),
    }


# ------------------------------------------------------------------------ OAuth


@dataclass
class _Pending:
    verifier: str
    redirect_uri: str
    origin: str
    scopes: list[str]
    expires: float


_pending: dict[str, _Pending] = {}
_token: dict[str, Any] = {}  # in-memory access token cache


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=transport, timeout=60, follow_redirects=True)


def check_origin(origin: str) -> str:
    u = urlparse(origin)
    if u.scheme not in ("http", "https") or not u.netloc or u.path not in ("", "/"):
        raise DriveError("Invalid app address.", 422)
    return f"{u.scheme}://{u.netloc}"


async def authorize_url(session: AsyncSession, origin: str, want_import: bool) -> str:
    cfg = await get_config(session)
    if not cfg.get("client_id"):
        raise DriveError("Add your Google OAuth client first.", 409)
    origin = check_origin(origin)
    now = time.time()
    for k in [k for k, p in _pending.items() if p.expires < now]:
        _pending.pop(k, None)
    state = pysecrets.token_urlsafe(24)
    verifier = pysecrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
    scopes = [SCOPE_FILE] + ([SCOPE_READ] if want_import else [])
    redirect = f"{origin}/api/connectors/gdrive/callback"
    _pending[state] = _Pending(verifier, redirect, origin, scopes, now + 600)
    params = {
        "client_id": cfg["client_id"],
        "redirect_uri": redirect,
        "response_type": "code",
        "scope": " ".join(scopes),
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
        "code_challenge": challenge.decode().rstrip("="),
        "code_challenge_method": "S256",
    }
    return f"{AUTH_URL}?{urlencode(params)}"


async def finish(session: AsyncSession, state: str, code: str) -> str:
    """Exchange the code; returns the app origin to send the browser back to."""
    pending = _pending.pop(state, None)
    if pending is None or pending.expires < time.time():
        raise DriveError("This sign-in link expired. Try connecting again.", 400)
    cfg = await get_config(session)
    client_secret, _ = secrets.get_secret(CLIENT_SECRET)
    async with _client() as c:
        r = await c.post(
            TOKEN_URL,
            data={
                "code": code,
                "client_id": cfg.get("client_id"),
                "client_secret": client_secret,
                "redirect_uri": pending.redirect_uri,
                "grant_type": "authorization_code",
                "code_verifier": pending.verifier,
            },
        )
    if r.status_code != 200:
        raise DriveError(f"Google refused the sign-in ({_google_error(r)}).", 400)
    tok = r.json()
    if not tok.get("refresh_token"):
        raise DriveError("Google didn't return a refresh token. Try connecting again.", 400)
    secrets.set_secret(REFRESH_TOKEN, tok["refresh_token"])
    _cache_token(tok)
    granted = (tok.get("scope") or " ".join(pending.scopes)).split()
    account = None
    try:
        about = await _request("GET", f"{API}/about", params={"fields": "user"})
        user = about.json().get("user") or {}
        account = user.get("emailAddress") or user.get("displayName")
    except DriveError:
        pass
    await set_config(session, scopes=granted, account=account, folder_id=None)
    return pending.origin


def _cache_token(tok: dict[str, Any]) -> None:
    _token["access"] = tok["access_token"]
    _token["expires"] = time.time() + float(tok.get("expires_in", 3600)) - 60


def _google_error(r: httpx.Response) -> str:
    try:
        data = r.json()
    except ValueError:
        return f"HTTP {r.status_code}"
    err = data.get("error")
    if isinstance(err, dict):
        return err.get("message") or str(r.status_code)
    return data.get("error_description") or str(err or r.status_code)


async def _access_token() -> str:
    if _token.get("access") and _token.get("expires", 0) > time.time():
        return _token["access"]
    refresh, _ = secrets.get_secret(REFRESH_TOKEN)
    if not refresh:
        raise NotConnected()
    from app.db import SessionLocal  # local import: avoid a cycle at import time

    async with SessionLocal() as session:
        cfg = await get_config(session)
    client_secret, _ = secrets.get_secret(CLIENT_SECRET)
    async with _client() as c:
        r = await c.post(
            TOKEN_URL,
            data={
                "client_id": cfg.get("client_id"),
                "client_secret": client_secret,
                "refresh_token": refresh,
                "grant_type": "refresh_token",
            },
        )
    if r.status_code in (400, 401):
        secrets.delete_secret(REFRESH_TOKEN)
        _token.clear()
        raise NotConnected("Google Drive access was revoked or expired. Connect again.")
    if r.status_code != 200:
        raise DriveError(f"Couldn't reach Google ({_google_error(r)}).")
    _cache_token(r.json())
    return _token["access"]


async def disconnect(session: AsyncSession) -> None:
    refresh, _ = secrets.get_secret(REFRESH_TOKEN)
    if refresh:
        try:
            async with _client() as c:
                await c.post(REVOKE_URL, params={"token": refresh})
        except httpx.HTTPError:
            pass
    secrets.delete_secret(REFRESH_TOKEN)
    _token.clear()
    await set_config(session, scopes=None, account=None, folder_id=None)


async def _request(method: str, url: str, **kw: Any) -> httpx.Response:
    headers = {"Authorization": f"Bearer {await _access_token()}", **kw.pop("headers", {})}
    try:
        async with _client() as c:
            r = await c.request(method, url, headers=headers, **kw)
    except httpx.HTTPError as exc:
        raise DriveError(f"Couldn't reach Google Drive: {exc}") from exc
    if r.status_code == 401:
        _token.clear()
        raise NotConnected("Google Drive access expired. Connect again.")
    if r.status_code >= 400 and r.status_code != 404:
        raise DriveError(f"Google Drive error: {_google_error(r)}")
    return r


# ------------------------------------------------------------------------- sync


def _q(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "\\'")


def _parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _aware(dt: datetime | None) -> datetime | None:
    return dt.replace(tzinfo=UTC) if dt is not None and dt.tzinfo is None else dt


async def _upload(
    name: str, parent: str | None, content: bytes, mime: str, file_id: str | None = None
) -> dict[str, Any]:
    """Create or update a file with the resumable protocol (works for any size)."""
    fields = "id,modifiedTime"
    meta: dict[str, Any] = {"name": name}
    if file_id is None:
        meta["parents"] = [parent] if parent else []
        url, method = f"{UPLOAD}/files", "POST"
    else:
        url, method = f"{UPLOAD}/files/{file_id}", "PATCH"
    start = await _request(
        method,
        url,
        params={"uploadType": "resumable", "fields": fields},
        json=meta,
        headers={"X-Upload-Content-Type": mime, "X-Upload-Content-Length": str(len(content))},
    )
    if start.status_code == 404:
        raise DriveError("missing", 404)
    session_url = start.headers.get("location")
    if not session_url:
        raise DriveError("Google Drive didn't start the upload.")
    r = await _request("PUT", session_url, content=content, headers={"Content-Type": mime})
    if r.status_code not in (200, 201):
        raise DriveError(f"Upload of {name} failed (HTTP {r.status_code}).")
    return r.json()


async def _move(file_id: str, parent: str) -> None:
    r = await _request("GET", f"{API}/files/{file_id}", params={"fields": "parents"})
    old = ",".join(r.json().get("parents") or [])
    if old != parent:
        await _request(
            "PATCH",
            f"{API}/files/{file_id}",
            params={"addParents": parent, "removeParents": old, "fields": "id"},
            json={},
        )


class _Folders:
    """Drive folder ids for vault paths, remembered in sync_records (entity_type folder)."""

    def __init__(self, session: AsyncSession, records: dict[tuple[str, str], SyncRecord]):
        self.session, self.records = session, records

    async def get(self, path: str) -> str:
        rec = self.records.get(("folder", path))
        if rec and rec.remote_id:
            return rec.remote_id
        posix = PurePosixPath(path)
        parent = await self.get(str(posix.parent)) if str(posix.parent) != "." else "root"
        q = (
            f"name = '{_q(posix.name)}' and mimeType = '{FOLDER_MIME}' "
            f"and '{parent}' in parents and trashed = false"
        )
        r = await _request("GET", f"{API}/files", params={"q": q, "fields": "files(id)"})
        found = (r.json().get("files") or [None])[0]
        if found:
            folder_id = found["id"]
        else:
            created = await _request(
                "POST",
                f"{API}/files",
                params={"fields": "id"},
                json={"name": posix.name, "mimeType": FOLDER_MIME, "parents": [parent]},
            )
            folder_id = created.json()["id"]
        if rec is None:
            rec = SyncRecord(connector=Connector.GOOGLE_DRIVE, entity_type="folder", entity_id=path)
            self.session.add(rec)
            self.records[("folder", path)] = rec
        rec.remote_id, rec.remote_path = folder_id, path
        return folder_id


async def _root_alive(records: dict[tuple[str, str], SyncRecord]) -> bool:
    rec = records.get(("folder", vault.ROOT))
    if not rec or not rec.remote_id:
        return False
    r = await _request("GET", f"{API}/files/{rec.remote_id}", params={"fields": "id,trashed"})
    return r.status_code == 200 and not r.json().get("trashed")


@dataclass
class SyncResult:
    uploaded: list[str] = field(default_factory=list)
    unchanged: int = 0
    conflicts: list[str] = field(default_factory=list)
    merged: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "uploaded": self.uploaded,
            "unchanged": self.unchanged,
            "conflicts": self.conflicts,
            "merged": self.merged,
        }


async def sync(
    session: AsyncSession, opts: vault.ExportOptions | None = None, overwrite: bool = False
) -> SyncResult:
    files = await vault.render_all(session, opts)
    all_recs = list(
        await session.scalars(
            select(SyncRecord).where(SyncRecord.connector == Connector.GOOGLE_DRIVE)
        )
    )
    records = {(r.entity_type, r.entity_id): r for r in all_recs}
    if records and not await _root_alive(records):
        # The LuminaRead folder was deleted or trashed in Drive: start over cleanly.
        for r in all_recs:
            if r.entity_type != "import":
                await session.delete(r)
                records.pop((r.entity_type, r.entity_id), None)
        await session.flush()
    folders = _Folders(session, records)
    result = SyncResult()
    for f in files:
        rec = records.get((f.entity_type, f.entity_id))
        new_sha = vault.managed_sha(f.content) if f.markdown else f.sha256
        content = f.content
        if rec and rec.remote_id:
            meta = await _request(
                "GET", f"{API}/files/{rec.remote_id}", params={"fields": "id,modifiedTime,trashed"}
            )
            alive = meta.status_code == 200 and not meta.json().get("trashed")
            if not alive:
                rec.remote_id = None
            else:
                remote_time = _parse_time(meta.json().get("modifiedTime"))
                last = _aware(rec.remote_modified_at)
                edited = remote_time and last and remote_time > last + timedelta(seconds=2)
                if edited:
                    remote = await _request(
                        "GET", f"{API}/files/{rec.remote_id}", params={"alt": "media"}
                    )
                    cur = remote.content
                    cur_sha = vault.managed_sha(cur) if f.markdown else vault.sha(cur)
                    if cur_sha != rec.content_sha256 and cur_sha != new_sha and not overwrite:
                        result.conflicts.append(rec.remote_path or f.path)
                        continue
                    if f.markdown:
                        content = vault.merge(f.content, cur)
                        if vault.split(cur.decode(errors="replace"))[1]:
                            result.merged.append(f.path)
                elif rec.content_sha256 == new_sha and rec.remote_path == f.path:
                    result.unchanged += 1
                    continue
        posix = PurePosixPath(f.path)
        parent = await folders.get(str(posix.parent))
        mime = MIME_BY_EXT.get(posix.suffix.lower(), "application/octet-stream")
        try:
            if rec and rec.remote_id:
                if rec.remote_path and PurePosixPath(rec.remote_path).parent != posix.parent:
                    await _move(rec.remote_id, parent)
                info = await _upload(posix.name, parent, content, mime, rec.remote_id)
            else:
                info = await _upload(posix.name, parent, content, mime)
        except DriveError as exc:
            if exc.status != 404:
                raise
            info = await _upload(posix.name, parent, content, mime)
        if rec is None:
            rec = SyncRecord(
                connector=Connector.GOOGLE_DRIVE, entity_type=f.entity_type, entity_id=f.entity_id
            )
            session.add(rec)
            records[(f.entity_type, f.entity_id)] = rec
        rec.remote_id = info["id"]
        rec.remote_path = f.path
        rec.content_sha256 = new_sha
        rec.remote_modified_at = _parse_time(info.get("modifiedTime"))
        rec.synced_at = datetime.now(UTC)
        result.uploaded.append(f.path)
    await session.commit()
    await set_config(
        session,
        last_sync={
            "at": datetime.now(UTC).isoformat(),
            "uploaded": len(result.uploaded),
            "unchanged": result.unchanged,
            "conflicts": len(result.conflicts),
        },
    )
    return result


# ----------------------------------------------------------------------- import


async def list_files(session: AsyncSession, query: str = "", page_token: str | None = None):
    cfg = await get_config(session)
    if SCOPE_READ not in (cfg.get("scopes") or []):
        raise DriveError(
            "To import your own files, connect again and allow LuminaRead to see them.", 403
        )
    mimes = " or ".join(f"mimeType = '{m}'" for m in IMPORT_MIMES)
    q = f"trashed = false and ({mimes})"
    if query.strip():
        q += f" and name contains '{_q(query.strip())}'"
    params = {
        "q": q,
        "pageSize": "50",
        "orderBy": "modifiedTime desc",
        "fields": "nextPageToken,files(id,name,mimeType,size,modifiedTime)",
    }
    if page_token:
        params["pageToken"] = page_token
    r = await _request("GET", f"{API}/files", params=params)
    data = r.json()
    return {"files": data.get("files") or [], "next_page_token": data.get("nextPageToken")}


async def download(file_id: str) -> tuple[str, bytes]:
    """(file name with a supported extension, bytes). Google Docs come as .docx."""
    meta = await _request(
        "GET", f"{API}/files/{file_id}", params={"fields": "id,name,mimeType,size"}
    )
    if meta.status_code == 404:
        raise DriveError("That file is no longer in Google Drive.", 404)
    info = meta.json()
    mime = info.get("mimeType") or ""
    ext = IMPORT_MIMES.get(mime)
    if ext is None:
        raise DriveError("LuminaRead can't open this kind of file.", 415)
    if int(info.get("size") or 0) > MAX_IMPORT_BYTES:
        raise DriveError("The file is larger than 512 MB.", 413)
    if mime == "application/vnd.google-apps.document":
        r = await _request("GET", f"{API}/files/{file_id}/export", params={"mimeType": DOCX})
    else:
        r = await _request("GET", f"{API}/files/{file_id}", params={"alt": "media"})
    name = info.get("name") or "Drive file"
    if not name.lower().endswith(ext):
        name += ext
    return name, r.content

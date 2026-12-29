"""Connectors: Obsidian export, Google Drive sync/import, OPDS catalogs (Step 5b)."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query
from fastapi.responses import RedirectResponse, Response

from app.api.deps import Session
from app.api.library import _detail, _ingest_in_background
from app.api.locks import require
from app.api.schemas import (
    DocumentDetail,
    DriveAuthorizeIn,
    DriveClientIn,
    DriveFileList,
    DriveImportIn,
    DriveStatus,
    DriveSyncIn,
    DriveSyncOut,
    ExportOptionsIn,
    ObsidianAutoIn,
    ObsidianConfigIn,
    ObsidianExportIn,
    ObsidianExportOut,
    ObsidianStatus,
    OPDSFeedIn,
    OPDSFeedOut,
    OPDSFeedPage,
    OPDSImportIn,
)
from app.models import Connector, SyncRecord
from app.services import ingest, secrets, vault
from app.services.connectors import gdrive, obsidian, opds

router = APIRouter(tags=["connectors"], dependencies=[require("connectors")])


def _opts(o: ExportOptionsIn) -> vault.ExportOptions:
    return vault.ExportOptions(**o.model_dump())


# --------------------------------------------------------------------- Obsidian


@router.get("/connectors/obsidian", response_model=ObsidianStatus)
async def obsidian_status(session: Session) -> dict:
    cfg = await obsidian.get_config(session)
    try:
        obsidian.check_vault(cfg["vault_path"])
        ok, problem = True, None
    except obsidian.VaultError as exc:
        ok, problem = False, str(exc)
    return {**cfg, "vault_ok": ok, "problem": problem}


@router.put("/connectors/obsidian/auto", response_model=ObsidianStatus)
async def obsidian_auto(body: ObsidianAutoIn, session: Session) -> dict:
    """How often to export on its own (minutes); 0 turns it off."""
    await obsidian.set_config(session, auto_minutes=body.minutes, auto_error=None)
    return await obsidian_status(session)


@router.put("/connectors/obsidian", response_model=ObsidianStatus)
async def obsidian_configure(body: ObsidianConfigIn, session: Session) -> dict:
    try:
        root = obsidian.check_vault(body.vault_path)
    except obsidian.VaultError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    await obsidian.set_config(session, vault_path=str(root))
    return await obsidian_status(session)


@router.post("/connectors/obsidian/export", response_model=ObsidianExportOut)
async def obsidian_export(body: ObsidianExportIn, session: Session) -> dict:
    cfg = await obsidian.get_config(session)
    try:
        root = obsidian.check_vault(cfg["vault_path"])
        result = await obsidian.export(session, root, _opts(body.options), body.overwrite)
    except obsidian.VaultError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return result.as_dict()


@router.get("/connectors/obsidian/export.zip")
async def obsidian_zip(
    session: Session,
    documents: bool = True,
    cornell: bool = True,
    vocabulary: bool = True,
    mindmaps: bool = True,
    audio: bool = True,
) -> Response:
    opts = vault.ExportOptions(documents, cornell, vocabulary, mindmaps, audio)
    data = await obsidian.export_zip(session, opts)
    stamp = datetime.now(UTC).strftime("%Y-%m-%d")
    return Response(
        data,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="LuminaRead-vault-{stamp}.zip"'},
    )


# ------------------------------------------------------------------ Google Drive


def _drive_error(exc: gdrive.DriveError) -> HTTPException:
    return HTTPException(status_code=exc.status, detail=str(exc))


@router.get("/connectors/gdrive", response_model=DriveStatus)
async def drive_status(session: Session) -> dict:
    return await gdrive.status(session)


@router.put("/connectors/gdrive/client", response_model=DriveStatus)
async def drive_client(body: DriveClientIn, session: Session) -> dict:
    try:
        client_id, client_secret = gdrive.parse_client(body.client_json)
    except gdrive.DriveError as exc:
        raise _drive_error(exc) from exc
    cfg = await gdrive.get_config(session)
    if cfg.get("client_id") and cfg["client_id"] != client_id:
        await gdrive.disconnect(session)  # tokens belong to the old client
    secrets.set_secret(gdrive.CLIENT_SECRET, client_secret)
    await gdrive.set_config(session, client_id=client_id)
    return await gdrive.status(session)


@router.delete("/connectors/gdrive/client", response_model=DriveStatus)
async def drive_forget_client(session: Session) -> dict:
    await gdrive.disconnect(session)
    secrets.delete_secret(gdrive.CLIENT_SECRET)
    await gdrive.set_config(session, client_id=None)
    return await gdrive.status(session)


@router.post("/connectors/gdrive/authorize")
async def drive_authorize(body: DriveAuthorizeIn, session: Session) -> dict:
    try:
        return {"url": await gdrive.authorize_url(session, body.origin, body.allow_import)}
    except gdrive.DriveError as exc:
        raise _drive_error(exc) from exc


@router.get("/connectors/gdrive/callback", name="gdrive_callback")
async def drive_callback(
    session: Session, state: str = "", code: str | None = None, error: str | None = None
) -> Response:
    pending = gdrive._pending.get(state)
    origin = pending.origin if pending else ""
    if error or not code:
        gdrive._pending.pop(state, None)
        return RedirectResponse(f"{origin}/settings?drive=cancelled#connections", 303)
    try:
        origin = await gdrive.finish(session, state, code)
    except gdrive.DriveError:
        return RedirectResponse(f"{origin}/settings?drive=failed#connections", 303)
    return RedirectResponse(f"{origin}/settings?drive=connected#connections", 303)


@router.delete("/connectors/gdrive", response_model=DriveStatus)
async def drive_disconnect(session: Session) -> dict:
    await gdrive.disconnect(session)
    return await gdrive.status(session)


@router.post("/connectors/gdrive/sync", response_model=DriveSyncOut)
async def drive_sync(body: DriveSyncIn, session: Session) -> dict:
    try:
        result = await gdrive.sync(session, _opts(body.options), body.overwrite)
    except gdrive.DriveError as exc:
        raise _drive_error(exc) from exc
    return result.as_dict()


@router.get("/connectors/gdrive/files", response_model=DriveFileList)
async def drive_files(session: Session, q: str = "", page_token: str | None = None) -> dict:
    try:
        return await gdrive.list_files(session, q, page_token)
    except gdrive.DriveError as exc:
        raise _drive_error(exc) from exc


@router.post("/connectors/gdrive/import", response_model=DocumentDetail, status_code=202)
async def drive_import(
    body: DriveImportIn, session: Session, background: BackgroundTasks
) -> DocumentDetail:
    try:
        name, data = await gdrive.download(body.file_id)
    except gdrive.DriveError as exc:
        raise _drive_error(exc) from exc
    if not data:
        raise HTTPException(status_code=400, detail="The file is empty")
    try:
        doc, created = await ingest.create_document(session, name, data, body.language)
    except ingest.UnsupportedFormat as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    if created:
        doc.source_uri = f"https://drive.google.com/file/d/{body.file_id}/view"
        session.add(
            SyncRecord(
                connector=Connector.GOOGLE_DRIVE,
                entity_type="import",
                entity_id=doc.id,
                remote_id=body.file_id,
                remote_path=name,
                content_sha256=doc.sha256,
            )
        )
        await session.commit()
        background.add_task(_ingest_in_background, doc.id)
    return _detail(doc)


# -------------------------------------------------------------------------- OPDS


def _opds_error(exc: opds.OPDSError) -> HTTPException:
    return HTTPException(status_code=exc.status, detail=str(exc))


@router.get("/opds/feeds", response_model=list[OPDSFeedOut])
async def opds_feeds(session: Session) -> list[dict]:
    return await opds.get_feeds(session)


@router.get("/opds/suggested")
async def opds_suggested() -> list[dict]:
    return opds.SUGGESTED


@router.post("/opds/feeds", response_model=OPDSFeedOut, status_code=201)
async def opds_add(body: OPDSFeedIn, session: Session) -> dict:
    try:
        return await opds.add_feed(session, body.url, body.title, body.username, body.password)
    except opds.OPDSError as exc:
        raise _opds_error(exc) from exc


@router.delete("/opds/feeds/{feed_id}", status_code=204)
async def opds_remove(feed_id: str, session: Session) -> None:
    await opds.remove_feed(session, feed_id)


@router.get("/opds/browse", response_model=OPDSFeedPage)
async def opds_browse(session: Session, url: str = Query(min_length=8)) -> dict:
    try:
        return (await opds.browse(url, await opds.auth_for(session, url))).as_dict()
    except opds.OPDSError as exc:
        raise _opds_error(exc) from exc


@router.get("/opds/search", response_model=OPDSFeedPage)
async def opds_search(
    session: Session, url: str = Query(min_length=8), q: str = Query(min_length=1)
) -> dict:
    """Search the catalog whose feed is at ``url``."""
    try:
        auth = await opds.auth_for(session, url)
        feed = await opds.browse(url, auth)
        target = await opds.search_url(feed, q, auth)
        return (await opds.browse(target, await opds.auth_for(session, target))).as_dict()
    except opds.OPDSError as exc:
        raise _opds_error(exc) from exc


@router.post("/opds/import", response_model=DocumentDetail, status_code=202)
async def opds_import(
    body: OPDSImportIn, session: Session, background: BackgroundTasks
) -> DocumentDetail:
    try:
        data, ext = await opds.download(body.href, await opds.auth_for(session, body.href))
    except opds.OPDSError as exc:
        raise _opds_error(exc) from exc
    title = (body.title or "Book").strip()
    filename = vault.safe_name(title, "Book") + ext
    try:
        doc, created = await ingest.create_document(session, filename, data, body.language or "en")
    except ingest.UnsupportedFormat as exc:
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    if created:
        doc.title = title[:512]
        doc.author = ", ".join(body.authors)[:512] or None
        doc.source_uri = body.href
        doc.meta = {**(doc.meta or {}), "opds": {"entry_id": body.entry_id, "href": body.href}}
        await session.commit()
        background.add_task(_ingest_in_background, doc.id)
    return _detail(doc)

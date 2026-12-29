"""Articles clipped with the browser extension."""

from fastapi import APIRouter, BackgroundTasks, HTTPException

from app.api.deps import Session
from app.api.library import _detail, _ingest_in_background
from app.api.schemas import ClipIn, ClipOut
from app.models import SourceType
from app.services import clips, ingest, profiles, vault
from app.services.connectors import obsidian

router = APIRouter(tags=["clips"])


@router.post("/clips", response_model=ClipOut, status_code=202)
async def clip(body: ClipIn, session: Session, background: BackgroundTasks) -> dict:
    items = clips.blocks(body.html)
    if not items:
        raise HTTPException(status_code=422, detail="No readable text was found on this page.")
    title = " ".join(body.title.split()) or items[0][1][:120]
    doc, created = await ingest.create_document(
        session,
        vault.safe_name(title, "Web page") + ".html",
        clips.clean_html(title, items).encode(),
        body.language.split("-")[0].lower() or "en",
    )
    if created:
        doc.source_type = SourceType.WEB_CLIP
        doc.title = title[:512]
        doc.author = " ".join(body.author.split()) or None
        doc.source_uri = body.url
        await session.commit()
        background.add_task(_ingest_in_background, doc.id)

    path = notice = None
    if body.to_obsidian:
        if "connectors" in profiles.locked(await profiles.active(session)):
            notice = "Saved in LuminaRead. Obsidian is locked by the active profile."
        else:
            try:
                root = obsidian.check_vault((await obsidian.get_config(session))["vault_path"])
                path = obsidian.write_clip(
                    root, title, body.url, clips.markdown(title, body.url, items)
                )
            except (obsidian.VaultError, OSError) as exc:
                notice = f"Saved in LuminaRead, but not in Obsidian: {exc}"
    await session.refresh(doc)
    return {"document": _detail(doc), "created": created, "obsidian_path": path, "notice": notice}

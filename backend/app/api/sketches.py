"""Excalidraw sketch boards (Step 5c)."""

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from app.api.deps import Session
from app.api.schemas import SketchIn, SketchOut, SketchPatch, SketchSummary
from app.models import Document, SketchBoard

router = APIRouter(prefix="/sketches", tags=["sketches"])
MAX_SCENE_BYTES = 20 * 1024 * 1024  # embedded images make scenes large


def _clean(scene: dict) -> dict:
    """Keep what reopening needs; drop volatile UI state (selection, scroll, collaborators)."""
    app = scene.get("appState") or {}
    keep = {"viewBackgroundColor", "gridSize", "theme", "currentItemFontFamily"}
    return {
        "elements": [e for e in scene.get("elements") or [] if not e.get("isDeleted")],
        "appState": {k: v for k, v in app.items() if k in keep},
        "files": scene.get("files") or {},
    }


async def _get(session, sketch_id: str) -> SketchBoard:
    s = await session.get(SketchBoard, sketch_id)
    if s is None:
        raise HTTPException(status_code=404, detail="Sketch not found")
    return s


@router.get("", response_model=list[SketchSummary])
async def list_sketches(session: Session, document_id: str | None = None) -> list[SketchBoard]:
    q = select(SketchBoard).order_by(SketchBoard.updated_at.desc())
    if document_id:
        q = q.where(SketchBoard.document_id == document_id)
    return list(await session.scalars(q))


@router.post("", response_model=SketchOut, status_code=201)
async def create_sketch(body: SketchIn, session: Session) -> SketchBoard:
    if body.document_id and await session.get(Document, body.document_id) is None:
        raise HTTPException(status_code=404, detail="Document not found")
    s = SketchBoard(title=body.title, document_id=body.document_id, scene=_clean(body.scene))
    session.add(s)
    await session.commit()
    return s


@router.get("/{sketch_id}", response_model=SketchOut)
async def get_sketch(sketch_id: str, session: Session) -> SketchBoard:
    return await _get(session, sketch_id)


@router.patch("/{sketch_id}", response_model=SketchSummary)
async def update_sketch(sketch_id: str, body: SketchPatch, session: Session) -> SketchBoard:
    s = await _get(session, sketch_id)
    if body.title is not None:
        s.title = body.title
    if body.scene is not None:
        scene = _clean(body.scene)
        if len(str(scene)) > MAX_SCENE_BYTES:
            raise HTTPException(status_code=413, detail="The sketch is larger than 20 MB")
        s.scene = scene
    await session.commit()
    return s


@router.delete("/{sketch_id}", status_code=204)
async def delete_sketch(sketch_id: str, session: Session) -> None:
    await session.delete(await _get(session, sketch_id))
    await session.commit()

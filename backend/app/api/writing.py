import asyncio

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from sqlalchemy import select

from app.api.deps import Session
from app.api.locks import require
from app.api.schemas import (
    MindMapIn,
    MindMapOut,
    MindMapPatch,
    MindMapSummary,
    PredictIn,
    PredictOut,
    ScaffoldOut,
    SpellIn,
    SpellOut,
    SttOut,
    SttStatus,
    TemplateOut,
)
from app.models import MindMap
from app.services import prediction, stt, writing

router = APIRouter(tags=["writing"])

MAX_DICTATION_BYTES = 25 * 1024 * 1024


async def _get(session, map_id: str) -> MindMap:
    m = await session.get(MindMap, map_id)
    if m is None:
        raise HTTPException(status_code=404, detail="Mind map not found")
    return m


@router.get("/mindmaps/templates", response_model=list[TemplateOut])
async def templates(language: str = "en") -> list[dict]:
    return writing.template_list(language)


@router.get("/mindmaps", response_model=list[MindMapSummary])
async def list_maps(session: Session) -> list[MindMap]:
    return list(await session.scalars(select(MindMap).order_by(MindMap.updated_at.desc())))


@router.post("/mindmaps", response_model=MindMapOut, status_code=201)
async def create_map(body: MindMapIn, session: Session) -> MindMap:
    try:
        nodes, edges = writing.build_template(body.template, body.language)
    except KeyError as exc:
        raise HTTPException(status_code=422, detail="Unknown template") from exc
    label = next(
        t["label"] for t in writing.template_list(body.language) if t["key"] == body.template
    )
    title = body.title or (label if body.template != "blank" else "Untitled map")
    m = MindMap(
        title=title,
        template=body.template,
        nodes=nodes,
        edges=edges,
        outline=writing.outline_from_graph(nodes, edges),
        draft_markdown="",
        topic_words=writing.topic_words_from(nodes),
    )
    session.add(m)
    await session.commit()
    await session.refresh(m)
    return m


@router.get("/mindmaps/{map_id}", response_model=MindMapOut)
async def get_map(map_id: str, session: Session) -> MindMap:
    return await _get(session, map_id)


@router.patch("/mindmaps/{map_id}", response_model=MindMapOut)
async def update_map(map_id: str, body: MindMapPatch, session: Session) -> MindMap:
    m = await _get(session, map_id)
    if body.title is not None:
        m.title = body.title
    if body.nodes is not None:
        m.nodes = body.nodes
        if body.topic_words is None:
            m.topic_words = writing.topic_words_from(body.nodes)
    if body.edges is not None:
        m.edges = body.edges
    if body.outline is not None:
        m.outline = [o.model_dump() for o in body.outline]
    if body.draft_markdown is not None:
        m.draft_markdown = body.draft_markdown
    if body.topic_words is not None:
        m.topic_words = body.topic_words
    await session.commit()
    await session.refresh(m)
    return m


@router.delete("/mindmaps/{map_id}", status_code=204)
async def delete_map(map_id: str, session: Session) -> None:
    await session.delete(await _get(session, map_id))
    await session.commit()


@router.post("/mindmaps/{map_id}/outline", response_model=MindMapOut)
async def convert_to_outline(map_id: str, session: Session) -> MindMap:
    """1-click conversion: rebuild the outline from the current map (replaces it)."""
    m = await _get(session, map_id)
    m.outline = writing.outline_from_graph(m.nodes or [], m.edges or [])
    await session.commit()
    await session.refresh(m)
    return m


@router.get("/mindmaps/{map_id}/scaffold", response_model=ScaffoldOut)
async def scaffold(map_id: str, session: Session) -> dict:
    m = await _get(session, map_id)
    return {"markdown": writing.draft_scaffold(m.outline or [])}


@router.get("/mindmaps/{map_id}/export")
async def export_map(map_id: str, session: Session, part: str = "all") -> Response:
    m = await _get(session, map_id)
    chunks = [f"# {m.title}\n"]
    if part in ("all", "outline"):
        chunks.append("## Outline\n\n" + writing.outline_to_markdown(m.outline or []))
    if part in ("all", "draft") and m.draft_markdown.strip():
        chunks.append(("## Draft\n\n" if part == "all" else "") + m.draft_markdown.strip() + "\n")
    name = "".join(c if c.isalnum() or c in " -_" else "_" for c in m.title).strip() or "draft"
    return Response(
        "\n".join(chunks),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{name}.md"'},
    )


# ---------------------------------------------------------------- writing aids


@router.post(
    "/writing/predict", response_model=PredictOut, dependencies=[require("word_prediction")]
)
async def predict(body: PredictIn, session: Session) -> dict:
    topic: list[str] = []
    own = body.text
    if body.mind_map_id:
        m = await session.get(MindMap, body.mind_map_id)
        if m is not None:
            topic = list(m.topic_words or [])
            own = (m.draft_markdown or "") + "\n" + body.text
    preds = await asyncio.to_thread(
        prediction.predict, body.text, body.language, topic, own, body.limit
    )
    notice = None
    if body.cloud:
        try:
            words = await asyncio.to_thread(
                prediction.cloud_predict, body.text, body.language, body.limit
            )
        except Exception as exc:  # noqa: BLE001 - cloud is best effort
            notice = f"Cloud prediction skipped: {exc}"
        else:
            have = {p["word"].lower() for p in preds}
            ai = [{"word": w, "source": "ai"} for w in words if w.lower() not in have]
            preds = (ai[:3] + preds)[: body.limit]
    return {
        "predictions": preds,
        "offline_dictionary": prediction.frequency_available(body.language),
        "notice": notice,
    }


@router.post("/writing/spellcheck", response_model=SpellOut, dependencies=[require("spell_check")])
async def spellcheck(body: SpellIn) -> dict:
    return await asyncio.to_thread(prediction.spellcheck, body.text, body.language, body.ignore)


@router.get("/stt/status", response_model=SttStatus)
async def stt_status() -> dict:
    return await asyncio.to_thread(stt.status)


@router.post("/stt/transcribe", response_model=SttOut, dependencies=[require("dictation")])
async def transcribe(
    file: UploadFile = File(...),  # noqa: B008
    language: str = Form(""),
    cloud: bool = Form(True),
) -> dict:
    data = await file.read()
    if not data or len(data) > MAX_DICTATION_BYTES:
        raise HTTPException(status_code=413, detail="Recording is empty or larger than 25 MB")
    try:
        return await asyncio.to_thread(
            stt.transcribe, data, file.content_type or "audio/webm", language or None, cloud
        )
    except stt.SttUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

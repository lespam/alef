import asyncio

from fastapi import APIRouter, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.api.deps import Session
from app.api.locks import no_active_profile, require
from app.api.schemas import (
    AIAnswer,
    AIIndexIn,
    AIRouteIn,
    AISettingsIn,
    AskIn,
    ExplainIn,
    ExplainPictureIn,
    QuizIn,
    QuizOut,
    SummarizeIn,
    WritingHelpIn,
)
from app.models import AIProvider, AIRoute, Document, Page, Zone, ZoneBehavior
from app.services import ingest
from app.services.ai import providers, rag, routing, study_ai

router = APIRouter(prefix="/ai", tags=["ai"])


@router.get("/status")
async def status(session: Session, document_id: str | None = None) -> dict:
    avail = await asyncio.to_thread(providers.availability)
    cfg = await routing.get_ai_settings(session)
    rows = {r.task: r for r in await session.scalars(select(AIRoute))}
    routes = []
    for task, label in routing.TASKS.items():
        r = rows.get(task)
        item = {
            "task": task,
            "label": label,
            "provider": str(r.provider) if r else "ollama",
            "model": r.model if r else "",
            "effective": None,
            "error": None,
        }
        try:
            eff = routing.resolve_sync(
                task, item["provider"], item["model"], {}, cfg["cloud_fallback"], avail
            )
            item["effective"] = {"provider": eff.provider, "model": eff.model, "note": eff.note}
        except routing.NoProvider as exc:
            item["error"] = str(exc)
        routes.append(item)
    return {
        "providers": avail,
        "settings": cfg,
        "routes": routes,
        "defaults": {
            "chat": providers.DEFAULT_CHAT_MODELS,
            "embeddings": providers.DEFAULT_EMBED_MODELS,
        },
        "index": await rag.index_status(session, document_id),
    }


@router.put("/routes/{task}", dependencies=[no_active_profile])
async def set_route(task: str, body: AIRouteIn, session: Session) -> dict:
    if task not in routing.TASKS:
        raise HTTPException(status_code=404, detail="Unknown task")
    if task == "embeddings" and body.provider not in providers.DEFAULT_EMBED_MODELS:
        raise HTTPException(status_code=422, detail=f"{body.provider} has no embeddings model")
    row = await session.get(AIRoute, task)
    if row is None:
        row = AIRoute(task=task, provider=AIProvider(body.provider), model=body.model.strip())
        session.add(row)
    else:
        row.provider, row.model = AIProvider(body.provider), body.model.strip()
    await session.commit()
    return {"task": task, "provider": body.provider, "model": body.model.strip()}


@router.put("/settings", dependencies=[no_active_profile])
async def set_settings(body: AISettingsIn, session: Session) -> dict:
    return await routing.set_ai_settings(session, **body.model_dump())


@router.post("/index", dependencies=[require("ai_chat")])
async def build_index(body: AIIndexIn, session: Session) -> dict:
    try:
        return await rag.index(session, body.document_id)
    except routing.NoProvider as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except providers.ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


async def _route(session, task: str, avail=None) -> routing.Route:
    try:
        return await routing.resolve(session, task, avail)
    except routing.NoProvider as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


async def _chat(route: routing.Route, system: str, messages: list[dict]) -> str:
    try:
        return await asyncio.to_thread(
            providers.chat, route.provider, route.model, system, messages, route.params
        )
    except providers.ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/ask", response_model=AIAnswer, dependencies=[require("ai_chat")])
async def ask(body: AskIn, session: Session) -> dict:
    avail = await asyncio.to_thread(providers.availability)
    route = await _route(session, "rag_chat", avail)
    notice = None
    if body.document_id:
        st = await rag.index_status(session, body.document_id)
        if st["embedded"] < st["zones"] and await rag.embedding_route(session, avail):
            try:
                await rag.index(session, body.document_id, limit=2000)
            except (routing.NoProvider, providers.ProviderError) as exc:
                notice = f"Meaning search unavailable: {exc}"
    hits, n2 = await rag.retrieve(session, body.question, body.document_id, 8, avail)
    notice = notice or n2
    if not hits:
        return {
            "answer": (
                "I couldn't find anything about that in "
                + ("this document." if body.document_id else "your library.")
                + " Try other words, or check the spelling."
            ),
            "citations": [],
            "provider": route.provider,
            "model": route.model,
            "local": route.local,
            "note": route.note,
            "notice": notice,
        }
    messages = [t.model_dump() for t in body.history[-6:]]
    messages.append({"role": "user", "content": body.question})
    answer = await _chat(route, rag.ask_prompt(hits, body.language, body.level), messages)
    cited = rag.cited_numbers(answer, len(hits))
    return {
        "answer": answer,
        "citations": [
            {
                "n": i,
                "zone_id": h.zone_id,
                "document_id": h.document_id,
                "title": h.title,
                "page_index": h.page_index,
                "snippet": h.text[:240],
                "cited": i in cited,
            }
            for i, h in enumerate(hits, 1)
        ],
        "provider": route.provider,
        "model": route.model,
        "local": route.local,
        "note": route.note,
        "notice": notice,
    }


@router.post("/summarize", response_model=AIAnswer, dependencies=[require("ai_chat")])
async def summarize(body: SummarizeIn, session: Session) -> dict:
    title = ""
    text_ = (body.text or "").strip()
    if not text_:
        if not body.document_id:
            raise HTTPException(status_code=422, detail="Send text or a document_id")
        doc = await session.get(Document, body.document_id)
        if doc is None:
            raise HTTPException(status_code=404, detail="Document not found")
        title = doc.title
        q = (
            select(Zone.text)
            .join(Page, Page.id == Zone.page_id)
            .where(Zone.document_id == doc.id, Zone.behavior != ZoneBehavior.IGNORE)
            .order_by(Zone.order_index)
        )
        if body.page_index is not None:
            q = q.where(Page.page_index == body.page_index)
        text_ = "\n\n".join(t for t in await session.scalars(q) if t)
    if not text_.strip():
        raise HTTPException(status_code=422, detail="There is no text to summarize here")
    route = await _route(session, "summarize")
    answer = await _chat(
        route,
        rag.summarize_prompt(text_, body.language, body.level, title),
        [{"role": "user", "content": "Summarize it."}],
    )
    return {
        "answer": answer,
        "provider": route.provider,
        "model": route.model,
        "local": route.local,
        "note": route.note,
    }


@router.post("/explain", response_model=AIAnswer, dependencies=[require("ai_chat")])
async def explain(body: ExplainIn, session: Session) -> dict:
    route = await _route(session, "socratic_tutor")
    answer = await _chat(
        route,
        rag.explain_prompt(body.text, body.context, body.language, body.level),
        [{"role": "user", "content": "Explain it."}],
    )
    return {
        "answer": answer,
        "provider": route.provider,
        "model": route.model,
        "local": route.local,
        "note": route.note,
    }


def _answer(route: routing.Route, answer: str) -> dict:
    return {
        "answer": answer,
        "provider": route.provider,
        "model": route.model,
        "local": route.local,
        "note": route.note,
    }


@router.post("/quiz", response_model=QuizOut, dependencies=[require("ai_chat")])
async def quiz(body: QuizIn, session: Session) -> dict:
    """Suggest practice questions. Nothing is saved: the person picks which ones to keep."""
    if await session.get(Document, body.document_id) is None:
        raise HTTPException(status_code=404, detail="Document not found")
    q = (
        select(Zone, Page.page_index)
        .join(Page, Page.id == Zone.page_id)
        .where(Zone.document_id == body.document_id, Zone.behavior != ZoneBehavior.IGNORE)
        .options(selectinload(Zone.words))
        .order_by(Zone.order_index)
    )
    if body.page_index is not None:
        q = q.where(Page.page_index == body.page_index)
    rows = (await session.execute(q)).all()
    passages = study_ai.pick_passages([study_ai.Passage(z, p) for z, p in rows if z.words])
    if not passages:
        raise HTTPException(status_code=422, detail="There is no text to ask about here")
    route = await _route(session, "quiz_generation")
    route.params = {"max_tokens": 4000, "num_ctx": 16384, **route.params}
    prompt = study_ai.quiz_prompt(passages, body.count, body.language, body.level)
    reply = await _chat(route, prompt, [{"role": "user", "content": "Write the questions."}])
    questions = study_ai.parse_quiz(reply, passages, body.count)
    if not questions:
        raise HTTPException(
            status_code=502, detail="The AI's questions weren't usable. Please try again."
        )
    return {**_answer(route, ""), "questions": questions}


@router.post("/explain-picture", response_model=AIAnswer, dependencies=[require("ai_chat")])
async def explain_picture(body: ExplainPictureIn, session: Session) -> dict:
    doc = await session.get(Document, body.document_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found")
    render = (doc.meta or {}).get("render_pdf")
    if not render:
        raise HTTPException(status_code=422, detail="This document has no page pictures")
    if body.page_index >= doc.page_count:
        raise HTTPException(status_code=422, detail="That page doesn't exist")
    try:
        png = await asyncio.to_thread(
            study_ai.crop_png, ingest.absolute(render), body.page_index, body.bbox
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    nearby = await session.scalars(
        select(Zone.text)
        .join(Page, Page.id == Zone.page_id)
        .where(Zone.document_id == doc.id, Page.page_index == body.page_index)
        .order_by(Zone.order_index)
    )
    route = await _route(session, "figure_explain")
    prompt = study_ai.picture_prompt(
        doc.title, "\n".join(t for t in nearby if t), body.language, body.level
    )
    try:
        answer = await asyncio.to_thread(
            providers.chat,
            route.provider,
            route.model,
            prompt,
            [{"role": "user", "content": "Explain this picture."}],
            route.params,
            png,
        )
    except providers.ProviderError as exc:
        detail = str(exc)
        if route.local and "not found" in detail:
            detail = (
                f"The local picture model isn't installed. Run “ollama pull {route.model}”, or "
                "choose another engine for “Explain a picture” in Settings → AI."
            )
        raise HTTPException(status_code=502, detail=detail) from exc
    return _answer(route, answer)


@router.post("/writing-help", response_model=AIAnswer, dependencies=[require("ai_chat")])
async def writing_help(body: WritingHelpIn, session: Session) -> dict:
    if not body.text.strip():
        raise HTTPException(status_code=422, detail="Write something first")
    route = await _route(session, "draft_assist")
    route.params = {"max_tokens": 4000, "num_ctx": 8192, **route.params}
    answer = await _chat(
        route,
        study_ai.writing_prompt(body.action, body.language, body.level),
        [{"role": "user", "content": body.text}],
    )
    return _answer(route, answer)

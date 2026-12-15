"""Grounded answers over the library: hybrid retrieval (FTS5 BM25 + embeddings, fused with
reciprocal rank fusion) and prompts that must cite sources as [n] with page numbers.

Retrieval always works offline through FTS5. Vectors join in when zones have embeddings
from the current embeddings route (``POST /api/ai/index``); vectors are float32 bytes in
``zone_embeddings`` and searched by brute-force cosine (fine for a personal library).
"""

from __future__ import annotations

import asyncio
import hashlib
import re
from dataclasses import dataclass
from typing import Any

import numpy as np
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Document, Page, Zone, ZoneBehavior, ZoneEmbedding
from app.services.ai import providers, routing

_TERM = re.compile(r"[^\W_]{3,}", re.UNICODE)
_STOP = set(
    "the and for with that this from what which who whom whose why how are was were been "
    "does did can could should would will about into than then them they their there these "
    "those have has had not but you your our its his her she him que los las del una por "
    "con para como más pero sus este esta qué cuál cómo dónde sobre entre les des une pour "
    "dans est qui quoi avec sur pas".split()
)
RRF_K = 60


@dataclass
class Hit:
    zone_id: str
    document_id: str
    title: str
    page_index: int
    text: str
    score: float


def _sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def fts_query(question: str) -> str | None:
    terms = [t.lower() for t in _TERM.findall(question) if t.lower() not in _STOP]
    terms = list(dict.fromkeys(terms))[:16]
    if not terms:
        return None
    return " OR ".join(f'"{t.replace(chr(34), "")}"' for t in terms)


async def _fts(session, question: str, document_id: str | None, n: int) -> list[str]:
    q = fts_query(question)
    if not q:
        return []
    sql = "SELECT zone_id FROM zone_fts WHERE zone_fts MATCH :q"
    args: dict[str, Any] = {"q": q, "n": n}
    if document_id:
        sql += " AND document_id = :d"
        args["d"] = document_id
    sql += " ORDER BY bm25(zone_fts) LIMIT :n"
    rows = await session.execute(text(sql), args)
    return [r[0] for r in rows]


async def _vectors(
    session, qvec: np.ndarray, model: str, document_id: str | None, n: int
) -> list[str]:
    q = select(ZoneEmbedding.zone_id, ZoneEmbedding.vector).where(ZoneEmbedding.model == model)
    if document_id:
        q = q.join(Zone, Zone.id == ZoneEmbedding.zone_id).where(Zone.document_id == document_id)
    rows = (await session.execute(q)).all()
    if not rows:
        return []
    ids = [r[0] for r in rows]
    mat = np.frombuffer(b"".join(r[1] for r in rows), dtype=np.float32).reshape(len(rows), -1)
    if mat.shape[1] != qvec.shape[0]:
        return []
    norms = np.linalg.norm(mat, axis=1) * (np.linalg.norm(qvec) or 1.0)
    sims = (mat @ qvec) / np.where(norms == 0, 1.0, norms)
    order = np.argsort(-sims)[:n]
    return [ids[i] for i in order if sims[i] > 0.2]


def rrf(*rankings: list[str]) -> list[tuple[str, float]]:
    scores: dict[str, float] = {}
    for ranking in rankings:
        for rank, zid in enumerate(ranking):
            scores[zid] = scores.get(zid, 0.0) + 1.0 / (RRF_K + rank + 1)
    return sorted(scores.items(), key=lambda kv: -kv[1])


async def embedding_route(session, avail: dict | None = None) -> routing.Route | None:
    try:
        route = await routing.resolve(session, "embeddings", avail)
    except routing.NoProvider:
        return None
    return route if route.provider in providers.DEFAULT_EMBED_MODELS else None


async def retrieve(
    session: AsyncSession,
    question: str,
    document_id: str | None = None,
    k: int = 8,
    avail: dict | None = None,
) -> tuple[list[Hit], str | None]:
    """Returns (hits, notice). The notice explains when vectors were skipped."""
    lexical = await _fts(session, question, document_id, k * 3)
    semantic: list[str] = []
    notice = None
    route = await embedding_route(session, avail)
    if route is not None:
        try:
            [qv] = await asyncio.to_thread(
                providers.embed, route.provider, route.model, [question], True
            )
            semantic = await _vectors(
                session, np.asarray(qv, dtype=np.float32), route.model, document_id, k * 3
            )
        except providers.ProviderError as exc:
            notice = f"Meaning search skipped: {exc}"
    fused = rrf(lexical, semantic)[:k]
    if not fused:
        return [], notice
    ids = [z for z, _ in fused]
    rows = (
        await session.execute(
            select(Zone.id, Zone.document_id, Zone.text, Page.page_index, Document.title)
            .join(Page, Page.id == Zone.page_id)
            .join(Document, Document.id == Zone.document_id)
            .where(Zone.id.in_(ids), Zone.behavior != ZoneBehavior.IGNORE)
        )
    ).all()
    by_id = {r[0]: r for r in rows}
    hits = [
        Hit(zid, by_id[zid][1], by_id[zid][4], by_id[zid][3], by_id[zid][2][:1500], score)
        for zid, score in fused
        if zid in by_id
    ]
    return hits, notice


async def index(
    session: AsyncSession, document_id: str | None = None, limit: int = 5000
) -> dict[str, Any]:
    """Embed zones that have no vector for the current embeddings model (or a stale one)."""
    route = await embedding_route(session)
    if route is None:
        raise routing.NoProvider(
            "No embeddings provider: start Ollama (nomic-embed-text) or add a Gemini or OpenAI key."
        )
    q = (
        select(Zone.id, Zone.text, ZoneEmbedding.text_sha256, ZoneEmbedding.model)
        .outerjoin(ZoneEmbedding, ZoneEmbedding.zone_id == Zone.id)
        .where(Zone.behavior != ZoneBehavior.IGNORE)
    )
    if document_id:
        q = q.where(Zone.document_id == document_id)
    rows = (await session.execute(q)).all()
    todo = [
        (zid, t)
        for zid, t, sha, model in rows
        if t and t.strip() and (sha != _sha(t) or model != route.model)
    ][:limit]
    for i in range(0, len(todo), 100):
        batch = todo[i : i + 100]
        vecs = await asyncio.to_thread(
            providers.embed, route.provider, route.model, [t for _, t in batch]
        )
        for (zid, t), v in zip(batch, vecs, strict=True):
            arr = np.asarray(v, dtype=np.float32)
            row = await session.get(ZoneEmbedding, zid)
            if row is None:
                session.add(
                    ZoneEmbedding(
                        zone_id=zid,
                        model=route.model,
                        dim=arr.size,
                        vector=arr.tobytes(),
                        text_sha256=_sha(t),
                    )
                )
            else:
                row.model, row.dim, row.vector, row.text_sha256 = (
                    route.model,
                    arr.size,
                    arr.tobytes(),
                    _sha(t),
                )
        await session.commit()
    return {
        "provider": route.provider,
        "model": route.model,
        "embedded": len(todo),
        "total": len(rows),
        "note": route.note,
    }


async def index_status(session: AsyncSession, document_id: str | None = None) -> dict[str, int]:
    zq = select(Zone.id).where(Zone.behavior != ZoneBehavior.IGNORE)
    if document_id:
        zq = zq.where(Zone.document_id == document_id)
    zone_ids = set((await session.scalars(zq)).all())
    emb = set((await session.scalars(select(ZoneEmbedding.zone_id))).all())
    return {"zones": len(zone_ids), "embedded": len(zone_ids & emb)}


# ------------------------------------------------------------------ prompts

LANG = {"en": "English", "es": "Spanish", "fr": "French", "pt": "Portuguese"}


def _style(language: str, level: str) -> str:
    lang = LANG.get(language[:2], language)
    level_txt = {
        "simple": "Use very short sentences and everyday words, like for a 10-year-old.",
        "standard": "Use short sentences and plain language.",
        "detailed": "Be thorough but organized with short paragraphs or bullet points.",
    }.get(level, "Use short sentences and plain language.")
    return f"Answer in {lang}. {level_txt}"


def ask_prompt(hits: list[Hit], language: str, level: str) -> str:
    sources = "\n\n".join(
        f"[{i}] {h.title}, page {h.page_index + 1}:\n{h.text}" for i, h in enumerate(hits, 1)
    )
    return (
        "You are LuminaRead's study copilot for students with dyslexia and other reading "
        "differences. Answer the student's question using ONLY the numbered SOURCES. Put the "
        "source number in square brackets after each fact, like [2]. If the sources don't "
        "contain the answer, say so plainly and suggest what to look for. Never invent page "
        f"numbers or facts. {_style(language, level)}\n\nSOURCES:\n{sources}"
    )


def summarize_prompt(text_: str, language: str, level: str, title: str = "") -> str:
    where = f' from "{title}"' if title else ""
    return (
        f"Summarize this passage{where} for a student with reading difficulties. Start with "
        "one sentence that gives the main idea, then 3 to 5 bullet points with the key "
        "details, then list up to 5 important words with a short meaning. "
        f"{_style(language, level)}\n\nPASSAGE:\n{text_[:20000]}"
    )


def explain_prompt(text_: str, context: str, language: str, level: str) -> str:
    ctx = f"\n\nIt appears in this context:\n{context[:3000]}" if context else ""
    return (
        "Explain the selected text to a student with reading difficulties. Rewrite it in "
        "simpler words, explain any hard words, give one everyday example, and end with one "
        f"short question that checks understanding. {_style(language, level)}"
        f"\n\nSELECTED TEXT:\n{text_[:6000]}{ctx}"
    )


_CITE = re.compile(r"\[(\d{1,2})(?:\s*,\s*(\d{1,2}))*\]")


def cited_numbers(answer: str, n: int) -> list[int]:
    nums: list[int] = []
    for m in re.finditer(r"\[([\d,\s]+)\]", answer):
        for part in m.group(1).split(","):
            part = part.strip()
            if part.isdigit() and 1 <= int(part) <= n and int(part) not in nums:
                nums.append(int(part))
    return nums

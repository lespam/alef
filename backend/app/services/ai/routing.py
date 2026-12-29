"""Per-task model routing with a local-first fallback.

Each task has a row in ``ai_routes``. If its provider can't be used right now (Ollama not
running, no key), the router falls back: a local route may fall back to a cloud provider
only when ``settings["ai"].cloud_fallback`` is true (default true, because a key is an
explicit opt-in); a cloud route falls back to Ollama, then to another cloud provider.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AIRoute, Setting
from app.services.ai import providers

TASKS = {
    "rag_chat": "Ask your documents",
    "summarize": "Summaries",
    "socratic_tutor": "Explain simply",
    "draft_assist": "Writing help",
    "quiz_generation": "Practice questions",
    "figure_explain": "Explain a picture",
    "translate": "Translate documents",
    "embeddings": "Search index (embeddings)",
}
CLOUD_ORDER = ("gemini", "anthropic", "openai")


@dataclass
class Route:
    task: str
    provider: str
    model: str
    params: dict[str, Any] = field(default_factory=dict)
    note: str | None = None

    @property
    def local(self) -> bool:
        return self.provider in providers.LOCAL


class NoProvider(RuntimeError):
    pass


async def get_ai_settings(session: AsyncSession) -> dict[str, Any]:
    row = await session.get(Setting, "ai")
    value = row.value if row and isinstance(row.value, dict) else {}
    return {"cloud_fallback": bool(value.get("cloud_fallback", True))}


async def set_ai_settings(session: AsyncSession, **values: Any) -> dict[str, Any]:
    current = await get_ai_settings(session)
    current.update({k: v for k, v in values.items() if v is not None})
    row = await session.get(Setting, "ai")
    if row is None:
        session.add(Setting(key="ai", value=current))
    else:
        row.value = current
    await session.commit()
    return current


def _default_model(provider: str, task: str) -> str | None:
    if task == "figure_explain" and provider == "ollama":
        return providers.DEFAULT_LOCAL_VISION
    if task == "embeddings":
        return providers.DEFAULT_EMBED_MODELS.get(provider)
    return providers.DEFAULT_CHAT_MODELS.get(provider)


def resolve_sync(
    task: str, provider: str, model: str, params: dict, cloud_fallback: bool, avail: dict
) -> Route:
    if avail.get(provider, {}).get("available"):
        return Route(task, provider, model, params)
    why = avail.get(provider, {}).get("reason") or f"{provider} is unavailable"
    order: list[str] = []
    if provider in providers.LOCAL:
        if cloud_fallback:
            order = list(CLOUD_ORDER)
    else:
        order = ["ollama", *[p for p in CLOUD_ORDER if p != provider]]
    for p in order:
        if avail.get(p, {}).get("available") and (m := _default_model(p, task)):
            kind = "cloud" if p not in providers.LOCAL else "local"
            return Route(task, p, m, params, note=f"{why}; used {p.title()} ({kind}) instead.")
    hint = (
        "Start Ollama, or add a Gemini, Claude or OpenAI key in Settings → AI."
        if provider in providers.LOCAL
        else "Add the key in Settings → AI, or start Ollama."
    )
    if provider in providers.LOCAL and not cloud_fallback:
        hint = "Start Ollama, or allow cloud fallback in Settings → AI."
    raise NoProvider(f"{why}. {hint}")


async def configured(session: AsyncSession, task: str) -> Route:
    """The person's choice for a task, whether or not it can run right now."""
    row = await session.get(AIRoute, task)
    if row is None:
        return Route(task, "ollama", _default_model("ollama", task) or "")
    return Route(task, str(row.provider), row.model, dict(row.params or {}))


async def resolve(session: AsyncSession, task: str, avail: dict | None = None) -> Route:
    import asyncio

    choice = await configured(session, task)
    provider, model, params = choice.provider, choice.model, choice.params
    cfg = await get_ai_settings(session)
    avail = avail or await asyncio.to_thread(providers.availability)
    return resolve_sync(task, provider, model, params, cfg["cloud_fallback"], avail)

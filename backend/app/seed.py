"""Idempotent default data (semantic highlighter palette, default AI routes)."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AIProvider, AIRoute, HighlightColor

DEFAULT_PALETTE = [
    ("main_claim", "Main Claim", "#FDE047", "highlight"),
    ("evidence", "Evidence", "#86EFAC", "highlight"),
    ("vocabulary", "Vocabulary", "#93C5FD", "highlight"),
    ("question", "Question", "#F9A8D4", "highlight"),
    ("definition", "Definition", "#C4B5FD", "highlight"),
    ("example", "Example", "#FDBA74", "highlight"),
    ("circle_primary", "Circle: Key Term", "#2563EB", "circle"),
    ("circle_secondary", "Circle: Revisit", "#D97706", "circle"),
]

# Local-first defaults: everything private runs on Ollama until the user opts in.
DEFAULT_ROUTES = [
    ("summarize", AIProvider.OLLAMA, "llama3.1:8b"),
    ("draft_assist", AIProvider.OLLAMA, "llama3.1:8b"),
    ("rag_chat", AIProvider.OLLAMA, "llama3.1:8b"),
    ("quiz_generation", AIProvider.OLLAMA, "llama3.1:8b"),
    ("socratic_tutor", AIProvider.OLLAMA, "llama3.1:8b"),
    ("figure_explain", AIProvider.OLLAMA, "llava:7b"),
    ("translate", AIProvider.OLLAMA, "llama3.1:8b"),
    ("embeddings", AIProvider.OLLAMA, "nomic-embed-text"),
]


async def seed_defaults(session: AsyncSession) -> None:
    for i, (key, label, color, tool) in enumerate(DEFAULT_PALETTE):
        if await session.get(HighlightColor, key) is None:
            session.add(HighlightColor(key=key, label=label, color=color, tool=tool, order_index=i))
    for task, provider, model in DEFAULT_ROUTES:
        if await session.get(AIRoute, task) is None:
            session.add(AIRoute(task=task, provider=provider, model=model))
    await session.commit()

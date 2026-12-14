"""Annotations: validation per type, anchoring to words, bubble-note checking, and the
highlight → study-outline extraction."""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationError, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Annotation, AnnotationType, Document, HighlightColor, Word, Zone

NOTE_COLORS = ("yellow", "pink", "blue", "green", "orange", "purple")

TEXT_ANCHORED = {
    AnnotationType.HIGHLIGHT,
    AnnotationType.CIRCLE,
    AnnotationType.STRIKE,
    AnnotationType.BUBBLE_NOTE,
    AnnotationType.FOOTNOTE,
}
POINT_ANCHORED = {AnnotationType.STICKY_NOTE, AnnotationType.VOICE_NOTE}


class AnnotationError(ValueError):
    pass


# ------------------------------------------------------------------------ bodies


class MarkBody(BaseModel):
    note: str = Field(default="", max_length=5000)


class StickyBody(BaseModel):
    text: str = Field(default="", max_length=20000)
    color: Literal[NOTE_COLORS] = "yellow"  # type: ignore[valid-type]
    collapsed: bool = False


class TextBoxBody(BaseModel):
    text: str = Field(default="", max_length=20000)
    font_size: float = Field(default=14, ge=8, le=48)


class BubbleBody(BaseModel):
    question_type: Literal["multiple_choice", "true_false", "matching", "short_answer", "essay"]
    prompt: str = Field(min_length=1, max_length=2000)
    choices: list[str] = Field(default_factory=list, max_length=12)
    # multiple_choice: index; true_false: bool; short_answer: list of accepted answers
    answer: int | bool | list[str] | None = None
    pairs: list[tuple[str, str]] = Field(default_factory=list, max_length=12)
    explanation: str = Field(default="", max_length=2000)

    @field_validator("answer")
    @classmethod
    def _answer_shape(cls, v, info):
        qt = info.data.get("question_type")
        if qt == "multiple_choice" and v is not None:
            if not isinstance(v, int) or isinstance(v, bool):
                raise ValueError("multiple_choice answer must be the index of the right choice")
            if not 0 <= v < len(info.data.get("choices") or []):
                raise ValueError("answer index is out of range")
        if qt == "true_false" and v is not None and not isinstance(v, bool):
            raise ValueError("true_false answer must be true or false")
        if qt == "short_answer" and v is not None and not isinstance(v, list):
            raise ValueError("short_answer answer must be a list of accepted answers")
        return v


class FootnoteBody(BaseModel):
    text: str = Field(default="", max_length=20000)
    citation_id: str | None = None


class VoiceBody(BaseModel):
    duration_s: float = Field(default=0, ge=0)
    transcript: str = Field(default="", max_length=20000)


BODY_MODELS: dict[AnnotationType, type[BaseModel]] = {
    AnnotationType.HIGHLIGHT: MarkBody,
    AnnotationType.CIRCLE: MarkBody,
    AnnotationType.STRIKE: MarkBody,
    AnnotationType.STICKY_NOTE: StickyBody,
    AnnotationType.TEXT_BOX: TextBoxBody,
    AnnotationType.BUBBLE_NOTE: BubbleBody,
    AnnotationType.FOOTNOTE: FootnoteBody,
    AnnotationType.VOICE_NOTE: VoiceBody,
}


def validate_body(kind: AnnotationType, body: dict[str, Any]) -> dict[str, Any]:
    try:
        return BODY_MODELS[kind].model_validate(body or {}).model_dump(mode="json")
    except ValidationError as exc:
        first = exc.errors()[0]
        loc = ".".join(str(x) for x in first["loc"]) or "body"
        raise AnnotationError(f"{kind.value}: {loc}: {first['msg']}") from exc


# ------------------------------------------------------------------------ anchors


def _line_rects(words: list[Word]) -> list[list[float]]:
    """One rect per visual line of the selected words (PDF space)."""
    lines: dict[tuple[str, int], list[Word]] = defaultdict(list)
    order: list[tuple[str, int]] = []
    for w in words:
        if w.x0 is None:
            continue
        key = (w.zone_id, w.line_index)
        if key not in lines:
            order.append(key)
        lines[key].append(w)
    return [
        [
            min(w.x0 for w in lines[k]),  # type: ignore[type-var]
            min(w.y0 for w in lines[k]),  # type: ignore[type-var]
            max(w.x1 for w in lines[k]),  # type: ignore[type-var]
            max(w.y1 for w in lines[k]),  # type: ignore[type-var]
        ]
        for k in order
    ]


async def _ordered_words(
    session: AsyncSession, document_id: str, word_ids: list[str]
) -> list[Word]:
    rows = (
        await session.execute(
            select(Word, Zone.order_index)
            .join(Zone, Zone.id == Word.zone_id)
            .where(Word.id.in_(word_ids), Zone.document_id == document_id)
        )
    ).all()
    if len(rows) != len(set(word_ids)):
        raise AnnotationError("Some selected words do not belong to this document")
    return [w for w, _ in sorted(rows, key=lambda r: (r[1], r[0].order_index))]


async def resolve_anchor(
    session: AsyncSession, document_id: str, kind: AnnotationType, anchor: dict[str, Any]
) -> tuple[dict[str, Any], str | None]:
    """Normalize the anchor; for text-anchored kinds derive rects and quoted text from
    ``word_ids`` so the client can't store text that isn't on the page."""
    word_ids = list(dict.fromkeys(anchor.get("word_ids") or []))
    rects = anchor.get("rects") or []
    point = anchor.get("point")
    quoted = None
    if kind in TEXT_ANCHORED:
        if not word_ids:
            raise AnnotationError(f"{kind.value} needs selected words (anchor.word_ids)")
        words = await _ordered_words(session, document_id, word_ids)
        word_ids = [w.id for w in words]
        rects = _line_rects(words)
        quoted = " ".join(w.text for w in words)
    elif kind in POINT_ANCHORED:
        if not (isinstance(point, list) and len(point) == 2):
            raise AnnotationError(f"{kind.value} needs a position (anchor.point = [x, y])")
    elif kind == AnnotationType.TEXT_BOX:
        if not (rects and len(rects[0]) == 4):
            raise AnnotationError("text_box needs a box (anchor.rects = [[x0, y0, x1, y1]])")
        x0, y0, x1, y1 = rects[0]
        rects = [[min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)]]
    out: dict[str, Any] = {"rects": rects, "word_ids": word_ids}
    if point is not None:
        out["point"] = point
    return out, quoted


async def check_color(session: AsyncSession, kind: AnnotationType, color_key: str | None) -> None:
    if color_key is None:
        if kind in (AnnotationType.HIGHLIGHT, AnnotationType.CIRCLE):
            raise AnnotationError(f"{kind.value} needs a color_key")
        return
    color = await session.get(HighlightColor, color_key)
    if color is None:
        raise AnnotationError(f"Unknown color '{color_key}'")


# ---------------------------------------------------------------- bubble checks


def _norm(s: str) -> str:
    return " ".join(s.lower().strip().rstrip(".!?").split())


def check_answer(body: dict[str, Any], response: Any) -> dict[str, Any]:
    """Grade a bubble-note response. Essays (and questions without a key) aren't graded."""
    qt = body.get("question_type")
    answer = body.get("answer")
    explanation = body.get("explanation") or None
    if qt == "essay" or (answer is None and qt != "matching"):
        return {"graded": False, "correct": None, "explanation": explanation}
    if qt == "multiple_choice":
        correct = response == answer
    elif qt == "true_false":
        correct = bool(response) is answer if isinstance(response, bool) else False
    elif qt == "short_answer":
        correct = isinstance(response, str) and _norm(response) in {_norm(a) for a in answer}
    elif qt == "matching":
        pairs = {a: b for a, b in body.get("pairs") or []}
        given = response if isinstance(response, dict) else {}
        correct = bool(pairs) and all(given.get(k) == v for k, v in pairs.items())
    else:
        return {"graded": False, "correct": None, "explanation": explanation}
    return {"graded": True, "correct": correct, "explanation": explanation}


# ---------------------------------------------------------------- study outline


async def reading_order_key(session: AsyncSession, anns: list[Annotation]):
    """Sort key for annotations in reading order: page, zone order, word order (by the
    first anchored word; point-anchored notes sort by their y position)."""
    first_ids = [a.anchor.get("word_ids", [None])[0] for a in anns if a.anchor.get("word_ids")]
    pos: dict[str, tuple[float, float]] = {}
    if first_ids:
        rows = await session.execute(
            select(Word.id, Zone.order_index, Word.order_index)
            .join(Zone, Zone.id == Word.zone_id)
            .where(Word.id.in_(first_ids))
        )
        pos = {wid: (zo, wo) for wid, zo, wo in rows}

    def key(a: Annotation) -> tuple[float, float, float]:
        wid = (a.anchor.get("word_ids") or [None])[0]
        if wid in pos:
            return (a.page_index, *pos[wid])
        point = a.anchor.get("point") or (a.anchor.get("rects") or [[0, 0]])[0]
        return (a.page_index, float("inf"), float(point[1]))

    return key


async def study_outline(
    session: AsyncSession,
    document_id: str,
    colors: list[str] | None = None,
    types: list[AnnotationType] | None = None,
) -> dict[str, Any]:
    doc = await session.get(Document, document_id)
    if doc is None:
        raise LookupError(document_id)
    types = types or [AnnotationType.HIGHLIGHT, AnnotationType.CIRCLE]
    q = select(Annotation).where(Annotation.document_id == document_id, Annotation.type.in_(types))
    if colors:
        q = q.where(Annotation.color_key.in_(colors))
    anns = list(await session.scalars(q))

    key = await reading_order_key(session, anns)

    palette = {c.key: c for c in await session.scalars(select(HighlightColor))}
    groups: dict[str | None, list[Annotation]] = defaultdict(list)
    for a in sorted(anns, key=key):
        groups[a.color_key].append(a)
    ordered_keys = sorted(
        groups, key=lambda k: palette[k].order_index if k in palette else len(palette)
    )
    out_groups = []
    md = [f"# Study outline: {doc.title}", ""]
    for k in ordered_keys:
        label = palette[k].label if k in palette else "Other"
        items = [
            {
                "annotation_id": a.id,
                "page_index": a.page_index,
                "text": a.quoted_text or "",
                "note": (a.body or {}).get("note") or "",
                "type": a.type.value,
            }
            for a in groups[k]
        ]
        out_groups.append(
            {
                "color_key": k,
                "label": label,
                "color": palette[k].color if k in palette else None,
                "items": items,
            }
        )
        md += [f"## {label}", ""]
        for it in items:
            line = f"- “{it['text']}” (p. {it['page_index'] + 1})"
            if it["note"]:
                line += f" — {it['note']}"
            md.append(line)
        md.append("")
    if not out_groups:
        md.append("_No highlights match these filters yet._")
    return {
        "document_id": document_id,
        "title": doc.title,
        "groups": out_groups,
        "markdown": "\n".join(md).strip() + "\n",
    }

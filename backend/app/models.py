"""SQLAlchemy ORM schema for LuminaRead.

Coordinate convention: every bounding box is stored in **PDF page space**
(points, origin top-left, as returned by PyMuPDF) as four float columns
``x0, y0, x1, y1``. The frontend scales by ``rendered_width / page.width``.
Non-paginated formats (EPUB/DOCX/MD/TXT/HTML) use a single virtual page per
section with ``width``/``height`` = 0 and bbox columns left NULL.

IDs are UUID4 strings so records can be synced to Obsidian/Drive without clashes.
"""

from __future__ import annotations

import enum
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy import Enum as SAEnum
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(UTC)


def _enum(e: type[enum.Enum]) -> SAEnum:
    return SAEnum(e, native_enum=False, validate_strings=True, length=32)


class Base(DeclarativeBase):
    type_annotation_map = {dict[str, Any]: JSON, list[Any]: JSON}


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class BBoxMixin:
    x0: Mapped[float | None] = mapped_column(Float)
    y0: Mapped[float | None] = mapped_column(Float)
    x1: Mapped[float | None] = mapped_column(Float)
    y1: Mapped[float | None] = mapped_column(Float)


# --------------------------------------------------------------------------- enums


class SourceType(enum.StrEnum):
    PDF = "pdf"
    EPUB = "epub"
    DOCX = "docx"
    MARKDOWN = "markdown"
    TXT = "txt"
    HTML = "html"
    IMAGE = "image"
    OPDS = "opds"
    WEB_CLIP = "web_clip"


class DocumentStatus(enum.StrEnum):
    PENDING = "pending"
    PROCESSING = "processing"
    READY = "ready"
    FAILED = "failed"


class ZoneKind(enum.StrEnum):
    PARAGRAPH = "paragraph"
    HEADING = "heading"
    LIST_ITEM = "list_item"
    TABLE = "table"
    FIGURE = "figure"
    EQUATION = "equation"
    CAPTION = "caption"
    PAGE_HEADER = "page_header"
    PAGE_FOOTER = "page_footer"
    FOOTNOTE = "footnote"
    CODE = "code"


class ZoneBehavior(enum.StrEnum):
    READ_ALOUD = "READ_ALOUD"
    SILENT = "SILENT"
    IGNORE = "IGNORE"


class AnnotationType(enum.StrEnum):
    HIGHLIGHT = "highlight"
    CIRCLE = "circle"
    STRIKE = "strike"
    STICKY_NOTE = "sticky_note"
    TEXT_BOX = "text_box"
    BUBBLE_NOTE = "bubble_note"
    FOOTNOTE = "footnote"
    VOICE_NOTE = "voice_note"


class BubbleQuestionType(enum.StrEnum):
    MULTIPLE_CHOICE = "multiple_choice"
    TRUE_FALSE = "true_false"
    MATCHING = "matching"
    SHORT_ANSWER = "short_answer"
    ESSAY = "essay"


class Connector(enum.StrEnum):
    OBSIDIAN = "obsidian"
    GOOGLE_DRIVE = "google_drive"


class AIProvider(enum.StrEnum):
    OLLAMA = "ollama"
    GEMINI = "gemini"
    ANTHROPIC = "anthropic"
    OPENAI = "openai"


# ------------------------------------------------------------------- documents


class Document(TimestampMixin, Base):
    __tablename__ = "documents"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    title: Mapped[str] = mapped_column(String(512))
    author: Mapped[str | None] = mapped_column(String(512))
    language: Mapped[str] = mapped_column(String(16), default="en")
    source_type: Mapped[SourceType] = mapped_column(_enum(SourceType))
    source_uri: Mapped[str | None] = mapped_column(Text)  # URL, OPDS entry, Drive link
    file_path: Mapped[str | None] = mapped_column(Text)  # relative to data_dir
    sha256: Mapped[str | None] = mapped_column(String(64), index=True)
    page_count: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[DocumentStatus] = mapped_column(
        _enum(DocumentStatus), default=DocumentStatus.PENDING
    )
    error: Mapped[str | None] = mapped_column(Text)
    meta: Mapped[dict[str, Any]] = mapped_column(default=dict)

    @property
    def translated_from(self) -> str | None:
        """Title of the original when this document is a translation."""
        return ((self.meta or {}).get("translation") or {}).get("source_title")

    pages: Mapped[list[Page]] = relationship(
        back_populates="document", cascade="all, delete-orphan", order_by="Page.page_index"
    )
    annotations: Mapped[list[Annotation]] = relationship(
        back_populates="document", cascade="all, delete-orphan"
    )


class Page(Base):
    __tablename__ = "pages"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    document_id: Mapped[str] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    page_index: Mapped[int] = mapped_column(Integer)  # 0-based
    width: Mapped[float] = mapped_column(Float, default=0)  # PDF points
    height: Mapped[float] = mapped_column(Float, default=0)
    rotation: Mapped[int] = mapped_column(Integer, default=0)
    image_path: Mapped[str | None] = mapped_column(Text)  # rendered PNG for scans/thumbnails
    ocr_applied: Mapped[bool] = mapped_column(Boolean, default=False)

    document: Mapped[Document] = relationship(back_populates="pages")
    zones: Mapped[list[Zone]] = relationship(
        back_populates="page", cascade="all, delete-orphan", order_by="Zone.order_index"
    )


class Zone(BBoxMixin, TimestampMixin, Base):
    """A reading zone: the unit users reorder, merge, split and tag in the Zone Editor."""

    __tablename__ = "zones"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    document_id: Mapped[str] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    page_id: Mapped[str] = mapped_column(ForeignKey("pages.id", ondelete="CASCADE"), index=True)
    order_index: Mapped[int] = mapped_column(Integer)  # reading order within the document
    kind: Mapped[ZoneKind] = mapped_column(_enum(ZoneKind), default=ZoneKind.PARAGRAPH)
    behavior: Mapped[ZoneBehavior] = mapped_column(
        _enum(ZoneBehavior), default=ZoneBehavior.READ_ALOUD
    )
    heading_level: Mapped[int | None] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text, default="")
    user_edited: Mapped[bool] = mapped_column(Boolean, default=False)

    page: Mapped[Page] = relationship(back_populates="zones")
    words: Mapped[list[Word]] = relationship(
        back_populates="zone", cascade="all, delete-orphan", order_by="Word.order_index"
    )


class Word(BBoxMixin, Base):
    __tablename__ = "words"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    zone_id: Mapped[str] = mapped_column(ForeignKey("zones.id", ondelete="CASCADE"), index=True)
    order_index: Mapped[int] = mapped_column(Integer)  # position within zone
    line_index: Mapped[int] = mapped_column(Integer, default=0)
    sentence_index: Mapped[int] = mapped_column(Integer, default=0)
    char_start: Mapped[int] = mapped_column(Integer)  # offset into Zone.text
    char_end: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(String(256))

    zone: Mapped[Zone] = relationship(back_populates="words")


# ----------------------------------------------------------------- translation


class Bookmark(TimestampMixin, Base):
    """A saved place. ``zone_id`` is a hint: if that zone is gone, ``page_index`` + ``y`` remain."""

    __tablename__ = "bookmarks"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    document_id: Mapped[str] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    page_index: Mapped[int] = mapped_column(Integer)
    zone_id: Mapped[str | None] = mapped_column(String(36))
    y: Mapped[float | None] = mapped_column(Float)  # 0–1, share of the page height
    label: Mapped[str] = mapped_column(String(200), default="")
    snippet: Mapped[str] = mapped_column(String(300), default="")


class JobStatus(enum.StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
    CANCELLED = "cancelled"


class TranslationJob(TimestampMixin, Base):
    """One "translate this document" request; the result is a new library document."""

    __tablename__ = "translation_jobs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    document_id: Mapped[str] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    target_language: Mapped[str] = mapped_column(String(16))
    status: Mapped[JobStatus] = mapped_column(_enum(JobStatus), default=JobStatus.QUEUED)
    provider: Mapped[str] = mapped_column(String(32))
    model: Mapped[str] = mapped_column(String(128))
    done: Mapped[int] = mapped_column(Integer, default=0)  # segments finished
    total: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str | None] = mapped_column(Text)
    result_document_id: Mapped[str | None] = mapped_column(
        ForeignKey("documents.id", ondelete="SET NULL")
    )


class TranslationMemory(Base):
    """Finished segments, so an interrupted or repeated translation reuses them."""

    __tablename__ = "translation_memory"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)  # sha256(model, lang, text)
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


# ------------------------------------------------------------------------- TTS


class TTSRender(Base):
    """Cached synthesis of one zone with one voice/speed; reused until the zone text changes."""

    __tablename__ = "tts_renders"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    zone_id: Mapped[str] = mapped_column(ForeignKey("zones.id", ondelete="CASCADE"), index=True)
    text_sha256: Mapped[str] = mapped_column(String(64))
    engine: Mapped[str] = mapped_column(String(32), default="kokoro")
    voice: Mapped[str] = mapped_column(String(64))
    lang_code: Mapped[str] = mapped_column(String(8))
    speed: Mapped[float] = mapped_column(Float, default=1.0)
    audio_path: Mapped[str] = mapped_column(Text)
    duration_s: Mapped[float] = mapped_column(Float)
    # True when the engine gave no word timestamps and timings were estimated.
    timings_estimated: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    timings: Mapped[list[WordTiming]] = relationship(
        back_populates="render", cascade="all, delete-orphan", order_by="WordTiming.order_index"
    )


class WordTiming(Base):
    __tablename__ = "word_timings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    render_id: Mapped[str] = mapped_column(
        ForeignKey("tts_renders.id", ondelete="CASCADE"), index=True
    )
    word_id: Mapped[str | None] = mapped_column(ForeignKey("words.id", ondelete="SET NULL"))
    order_index: Mapped[int] = mapped_column(Integer)
    token: Mapped[str] = mapped_column(String(256))
    start_ts: Mapped[float] = mapped_column(Float)  # seconds from render start
    end_ts: Mapped[float] = mapped_column(Float)

    render: Mapped[TTSRender] = relationship(back_populates="timings")


# ----------------------------------------------------------------- annotations


class HighlightColor(Base):
    """User-customizable semantic palette: 6 highlighters + 2 circle colors."""

    __tablename__ = "highlight_colors"

    key: Mapped[str] = mapped_column(String(32), primary_key=True)  # e.g. "main_claim"
    label: Mapped[str] = mapped_column(String(64))
    color: Mapped[str] = mapped_column(String(16))  # hex
    tool: Mapped[str] = mapped_column(String(16), default="highlight")  # highlight | circle
    order_index: Mapped[int] = mapped_column(Integer, default=0)


class Annotation(TimestampMixin, Base):
    """All annotation kinds share one table.

    ``anchor`` JSON shape::

        {"rects": [[x0, y0, x1, y1], ...],   # PDF page space
         "word_ids": ["..."],                 # optional, for text-anchored kinds
         "point": [x, y]}                     # for sticky/voice notes

    ``body`` JSON depends on ``type`` (see CLAUDE.md "Annotation body shapes").
    """

    __tablename__ = "annotations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    document_id: Mapped[str] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    page_index: Mapped[int] = mapped_column(Integer)
    type: Mapped[AnnotationType] = mapped_column(_enum(AnnotationType), index=True)
    color_key: Mapped[str | None] = mapped_column(ForeignKey("highlight_colors.key"))
    quoted_text: Mapped[str | None] = mapped_column(Text)
    anchor: Mapped[dict[str, Any]] = mapped_column(default=dict)
    body: Mapped[dict[str, Any]] = mapped_column(default=dict)
    tags: Mapped[list[Any]] = mapped_column(default=list)
    audio_path: Mapped[str | None] = mapped_column(Text)  # voice notes

    document: Mapped[Document] = relationship(back_populates="annotations")


# --------------------------------------------------------------- study tools


class CornellNote(TimestampMixin, Base):
    __tablename__ = "cornell_notes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    document_id: Mapped[str | None] = mapped_column(
        ForeignKey("documents.id", ondelete="SET NULL"), index=True
    )
    title: Mapped[str] = mapped_column(String(512))
    # Each row: {"id", "cue", "note", "source": {"annotation_id", "page_index"}}
    rows: Mapped[list[Any]] = mapped_column(default=list)
    summary: Mapped[str] = mapped_column(Text, default="")


class VocabularyEntry(TimestampMixin, Base):
    __tablename__ = "vocabulary_entries"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    document_id: Mapped[str | None] = mapped_column(
        ForeignKey("documents.id", ondelete="SET NULL"), index=True
    )
    annotation_id: Mapped[str | None] = mapped_column(
        ForeignKey("annotations.id", ondelete="SET NULL")
    )
    term: Mapped[str] = mapped_column(String(256), index=True)
    language: Mapped[str] = mapped_column(String(16), default="en")
    definition: Mapped[str | None] = mapped_column(Text)
    translation: Mapped[str | None] = mapped_column(Text)
    translation_language: Mapped[str | None] = mapped_column(String(16))
    syllables: Mapped[list[Any]] = mapped_column(default=list)
    phonetic: Mapped[str | None] = mapped_column(String(256))
    synonyms: Mapped[list[Any]] = mapped_column(default=list)
    icon: Mapped[str | None] = mapped_column(String(64))  # icon name or emoji
    page_index: Mapped[int | None] = mapped_column(Integer)


# ------------------------------------------------------------- writing studio


class MindMap(TimestampMixin, Base):
    """React Flow graph + derived outline + split-screen draft."""

    __tablename__ = "mind_maps"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    title: Mapped[str] = mapped_column(String(512))
    template: Mapped[str | None] = mapped_column(String(64))  # essay, research, compare...
    nodes: Mapped[list[Any]] = mapped_column(default=list)  # React Flow nodes
    edges: Mapped[list[Any]] = mapped_column(default=list)  # React Flow edges
    outline: Mapped[list[Any]] = mapped_column(default=list)  # [{id, text, children: [...]}]
    draft_markdown: Mapped[str] = mapped_column(Text, default="")
    topic_words: Mapped[list[Any]] = mapped_column(default=list)


class SketchBoard(TimestampMixin, Base):
    """Excalidraw sketch board (Step 5c). ``scene`` = {elements, appState, files}."""

    __tablename__ = "sketch_boards"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    title: Mapped[str] = mapped_column(String(512))
    document_id: Mapped[str | None] = mapped_column(
        ForeignKey("documents.id", ondelete="SET NULL"), index=True
    )
    scene: Mapped[dict[str, Any]] = mapped_column(default=dict)


class Citation(TimestampMixin, Base):
    __tablename__ = "citations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    document_id: Mapped[str | None] = mapped_column(ForeignKey("documents.id", ondelete="SET NULL"))
    csl: Mapped[dict[str, Any]] = mapped_column(default=dict)  # CSL-JSON item
    bibtex_key: Mapped[str | None] = mapped_column(String(128))


# ---------------------------------------------------------- accommodations


class AccommodationProfile(TimestampMixin, Base):
    __tablename__ = "accommodation_profiles"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(128), unique=True)
    password_hash: Mapped[str | None] = mapped_column(String(256))  # scrypt via hashlib
    # Feature keys: ai_chat, web_lookup, dictionary, thesaurus, translation,
    # spell_check, word_prediction, calculator, tts, voice_notes, overlays, silent_zones
    locked_features: Mapped[list[Any]] = mapped_column(default=list)
    time_limit_minutes: Mapped[int | None] = mapped_column(Integer)
    is_active: Mapped[bool] = mapped_column(Boolean, default=False)
    activated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reader_prefs: Mapped[dict[str, Any]] = mapped_column(default=dict)  # theme, font, overlay


# ------------------------------------------------------------- AI & sync


class AIRoute(Base):
    """Per-task model routing, e.g. task='summarize' -> ollama/llama3.1."""

    __tablename__ = "ai_routes"

    task: Mapped[str] = mapped_column(String(64), primary_key=True)
    provider: Mapped[AIProvider] = mapped_column(_enum(AIProvider))
    model: Mapped[str] = mapped_column(String(128))
    params: Mapped[dict[str, Any]] = mapped_column(default=dict)


class ZoneEmbedding(Base):
    __tablename__ = "zone_embeddings"

    zone_id: Mapped[str] = mapped_column(
        ForeignKey("zones.id", ondelete="CASCADE"), primary_key=True
    )
    model: Mapped[str] = mapped_column(String(128))
    dim: Mapped[int] = mapped_column(Integer)
    vector: Mapped[bytes] = mapped_column()  # float32 little-endian
    text_sha256: Mapped[str] = mapped_column(String(64))


class SyncRecord(Base):
    """Tracks what was pushed/pulled to each connector to make sync idempotent."""

    __tablename__ = "sync_records"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    connector: Mapped[Connector] = mapped_column(_enum(Connector), index=True)
    entity_type: Mapped[str] = mapped_column(String(32))  # document, cornell, vocab, mindmap...
    entity_id: Mapped[str] = mapped_column(String(36), index=True)
    remote_id: Mapped[str | None] = mapped_column(String(256))  # Drive fileId
    remote_path: Mapped[str | None] = mapped_column(Text)  # vault-relative path
    content_sha256: Mapped[str | None] = mapped_column(String(64))
    remote_modified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Setting(Base):
    """Small key/value store for app preferences and connector config (never raw secrets)."""

    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    value: Mapped[dict[str, Any]] = mapped_column(default=dict)

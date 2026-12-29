"""Pydantic response models shared by API routers."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models import (
    AnnotationType,
    DocumentStatus,
    JobStatus,
    SourceType,
    ZoneBehavior,
    ZoneKind,
)


class DocumentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    author: str | None
    language: str
    source_type: SourceType
    page_count: int
    status: DocumentStatus
    created_at: datetime
    updated_at: datetime
    translated_from: str | None = None


class HighlightColorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    key: str
    label: str
    color: str
    tool: str
    order_index: int


class DocumentDetail(DocumentOut):
    source_uri: str | None
    error: str | None
    meta: dict
    has_pdf: bool = False


class PageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    page_index: int
    width: float
    height: float
    rotation: int
    ocr_applied: bool


class WordOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    order_index: int
    line_index: int
    sentence_index: int
    char_start: int
    char_end: int
    text: str
    x0: float | None
    y0: float | None
    x1: float | None
    y1: float | None


class ZoneOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    page_id: str
    order_index: int
    kind: ZoneKind
    behavior: ZoneBehavior
    heading_level: int | None
    text: str
    user_edited: bool
    x0: float | None
    y0: float | None
    x1: float | None
    y1: float | None
    words: list[WordOut]


class PageLayoutOut(BaseModel):
    page: PageOut
    zones: list[ZoneOut]


BBoxIn = Annotated[list[float], Field(min_length=4, max_length=4)]


class ZoneCreate(BaseModel):
    page_id: str
    bbox: BBoxIn
    kind: ZoneKind | None = None  # None: inherit from the zone it was drawn inside
    behavior: ZoneBehavior = ZoneBehavior.READ_ALOUD


class ZoneUpdate(BaseModel):
    behavior: ZoneBehavior | None = None
    kind: ZoneKind | None = None
    heading_level: int | None = Field(default=None, ge=1, le=6)
    bbox: BBoxIn | None = None


class ZoneMerge(BaseModel):
    zone_ids: list[str] = Field(min_length=2)


class ZoneSplit(BaseModel):
    at_word_id: str


class ZoneReorder(BaseModel):
    page_id: str
    zone_ids: list[str]


class SearchHit(BaseModel):
    zone_id: str
    document_id: str
    page_index: int
    snippet: str


# ------------------------------------------------------------------ TTS & settings


class VoiceOut(BaseModel):
    id: str
    name: str
    engine: str
    language: str
    gender: str | None = None
    description: str | None = None


class EngineOut(BaseModel):
    name: str
    label: str
    local: bool
    available: bool
    reason: str | None


class VoicesOut(BaseModel):
    engines: list[EngineOut]
    voices: list[VoiceOut]
    default_voice: str | None


class TimingOut(BaseModel):
    word_id: str | None
    token: str
    start_ts: float
    end_ts: float


class SynthesizeIn(BaseModel):
    zone_id: str
    voice: str | None = None


class SynthesizeOut(BaseModel):
    render_id: str
    zone_id: str
    voice: str
    audio_url: str
    duration_s: float
    estimated: bool
    timings: list[TimingOut]


class SpeakIn(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    voice: str | None = None
    language: str = "en"


class SpeakOut(BaseModel):
    voice: str
    audio_url: str
    duration_s: float
    estimated: bool
    timings: list[TimingOut]


class ExportIn(BaseModel):
    document_id: str
    format: Literal["mp3", "m4b", "wav"] = "mp3"
    voice: str | None = None
    rate: float = Field(default=1.0, ge=0.5, le=3.5)
    pitch: float = Field(default=0.0, ge=-6, le=6)
    zone_ids: list[str] | None = None
    pages: tuple[int, int] | None = None  # inclusive, 0-based


class TTSPrefs(BaseModel):
    voice: str | None = None
    gemini_model: str | None = None
    gemini_style: str | None = Field(default=None, max_length=300)


class SecretStatus(BaseModel):
    name: str
    configured: bool
    source: Literal["env", "keyring", "file"] | None
    hint: str | None
    read_only: bool


class SecretIn(BaseModel):
    value: str = Field(min_length=8, max_length=512)


class KeyTestOut(BaseModel):
    ok: bool
    message: str


# ------------------------------------------------------------------ annotations


class AnnotationIn(BaseModel):
    document_id: str
    page_index: int = Field(ge=0)
    type: AnnotationType
    color_key: str | None = None
    anchor: dict = Field(default_factory=dict)
    body: dict = Field(default_factory=dict)
    tags: list[str] = Field(default_factory=list, max_length=20)


class AnnotationPatch(BaseModel):
    color_key: str | None = None
    anchor: dict | None = None
    body: dict | None = None
    tags: list[str] | None = Field(default=None, max_length=20)


class AnnotationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    document_id: str
    page_index: int
    type: AnnotationType
    color_key: str | None
    quoted_text: str | None
    anchor: dict
    body: dict
    tags: list
    has_audio: bool = False
    created_at: datetime
    updated_at: datetime


class BubbleCheckIn(BaseModel):
    response: int | bool | str | dict[str, str] | None = None


class BubbleCheckOut(BaseModel):
    graded: bool
    correct: bool | None
    explanation: str | None


class HighlightColorPatch(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=64)
    color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")


class OutlineItem(BaseModel):
    annotation_id: str
    page_index: int
    text: str
    note: str
    type: str


class OutlineGroup(BaseModel):
    color_key: str | None
    label: str
    color: str | None
    items: list[OutlineItem]


class StudyOutline(BaseModel):
    document_id: str
    title: str
    groups: list[OutlineGroup]
    markdown: str


# ----------------------------------------------------------------- study tools


class Definition(BaseModel):
    pos: str = ""
    text: str
    examples: list[str] = Field(default_factory=list)


class LookupOut(BaseModel):
    term: str
    language: str
    syllables: list[str]
    phonetic: str | None
    phonetic_source: str | None = None
    simple_definition: str | None
    definitions: list[Definition]
    synonyms: list[str]
    translation: str | None
    translation_language: str | None
    icon: str | None
    sources: list[str]
    notice: str | None


class ReferenceStatus(BaseModel):
    syllables: bool
    phonetic: bool
    phonetic_languages: str = ""
    dictionaries: dict[str, bool] = Field(default_factory=dict)
    wordnet: bool
    wordnet_reason: str | None
    cloud: bool


class CalcIn(BaseModel):
    expression: str = Field(max_length=500)
    language: str = "en"


class CalcOut(BaseModel):
    value: float | None
    display: str
    spoken: str
    expression_spoken: str
    error: str | None


class CornellRow(BaseModel):
    id: str = ""
    cue: str = Field(default="", max_length=5000)
    note: str = Field(default="", max_length=20000)
    source: dict | None = None


class CornellIn(BaseModel):
    document_id: str | None = None
    title: str | None = Field(default=None, max_length=512)
    from_annotations: bool = True
    colors: list[str] | None = None


class CornellPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=512)
    rows: list[CornellRow] | None = Field(default=None, max_length=1000)
    summary: str | None = Field(default=None, max_length=20000)


class CornellOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    document_id: str | None
    title: str
    rows: list[CornellRow]
    summary: str
    created_at: datetime
    updated_at: datetime


class VocabIn(BaseModel):
    term: str = Field(min_length=1, max_length=256)
    document_id: str | None = None
    annotation_id: str | None = None
    page_index: int | None = None
    language: str = "en"
    context: str = Field(default="", max_length=2000)
    translate_to: str = ""
    lookup: bool = True
    cloud: bool = True


class VocabFromAnnotations(BaseModel):
    document_id: str
    color_key: str = "vocabulary"
    translate_to: str = ""
    cloud: bool = True


class VocabPatch(BaseModel):
    term: str | None = Field(default=None, min_length=1, max_length=256)
    definition: str | None = None
    translation: str | None = None
    translation_language: str | None = None
    syllables: list[str] | None = None
    phonetic: str | None = None
    synonyms: list[str] | None = None
    icon: str | None = Field(default=None, max_length=64)


class VocabOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    document_id: str | None
    annotation_id: str | None
    term: str
    language: str
    definition: str | None
    translation: str | None
    translation_language: str | None
    syllables: list[str]
    phonetic: str | None
    synonyms: list[str]
    icon: str | None
    page_index: int | None
    created_at: datetime
    updated_at: datetime


# ------------------------------------------------------------ writing studio (4c)


class OutlineItem(BaseModel):
    id: str = ""
    node_id: str | None = None
    text: str = Field(default="", max_length=2000)
    notes: str = Field(default="", max_length=5000)
    children: list["OutlineItem"] = Field(default_factory=list)


class TemplateOut(BaseModel):
    key: str
    label: str


class MindMapIn(BaseModel):
    title: str | None = Field(default=None, max_length=512)
    template: str = "blank"
    language: str = "en"


class MindMapPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=512)
    nodes: list[dict] | None = Field(default=None, max_length=2000)
    edges: list[dict] | None = Field(default=None, max_length=4000)
    outline: list[OutlineItem] | None = None
    draft_markdown: str | None = Field(default=None, max_length=2_000_000)
    topic_words: list[str] | None = Field(default=None, max_length=500)


class MindMapSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    template: str | None
    created_at: datetime
    updated_at: datetime


class MindMapOut(MindMapSummary):
    nodes: list[dict]
    edges: list[dict]
    outline: list[OutlineItem]
    draft_markdown: str
    topic_words: list[str]


class ScaffoldOut(BaseModel):
    markdown: str


class PredictIn(BaseModel):
    text: str = Field(default="", max_length=20000)
    language: str = "en"
    mind_map_id: str | None = None
    limit: int = Field(default=6, ge=1, le=12)
    cloud: bool = False


class Prediction(BaseModel):
    word: str
    source: str


class PredictOut(BaseModel):
    predictions: list[Prediction]
    offline_dictionary: bool
    notice: str | None = None


class SpellIn(BaseModel):
    text: str = Field(max_length=200_000)
    language: str = "en"
    ignore: list[str] = Field(default_factory=list, max_length=2000)


class SpellIssue(BaseModel):
    start: int
    end: int
    word: str
    kind: Literal["spelling", "repeated"]
    suggestions: list[str]


class SpellOut(BaseModel):
    available: bool
    issues: list[SpellIssue]


class SttStatus(BaseModel):
    local: bool
    model: str
    cloud: bool


class SttOut(BaseModel):
    text: str
    engine: str


class CitationIn(BaseModel):
    csl: dict
    document_id: str | None = None


class CitationPatch(BaseModel):
    csl: dict | None = None
    bibtex_key: str | None = Field(default=None, max_length=128)


class DoiIn(BaseModel):
    doi: str = Field(min_length=4, max_length=300)


class FromDocumentIn(BaseModel):
    document_id: str


class CitationFormats(BaseModel):
    apa: str
    mla: str
    bibtex: str
    apa_in_text: str
    mla_in_text: str


class CitationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    document_id: str | None
    csl: dict
    bibtex_key: str | None
    formatted: CitationFormats | None = None
    created_at: datetime
    updated_at: datetime


class BibliographyIn(BaseModel):
    ids: list[str] = Field(default_factory=list, max_length=1000)
    style: Literal["apa", "mla", "bibtex"] = "apa"


class BibliographyOut(BaseModel):
    style: str
    text: str


# ------------------------------------------------------------------ AI copilot (5a)


class AIRouteIn(BaseModel):
    provider: Literal["ollama", "gemini", "anthropic", "openai"]
    model: str = Field(min_length=1, max_length=128)


class AISettingsIn(BaseModel):
    cloud_fallback: bool | None = None


class AIIndexIn(BaseModel):
    document_id: str | None = None


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=8000)


Level = Literal["simple", "standard", "detailed"]


class AskIn(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    document_id: str | None = None
    history: list[ChatTurn] = Field(default_factory=list, max_length=12)
    language: str = "en"
    level: Level = "standard"


class SummarizeIn(BaseModel):
    document_id: str | None = None
    page_index: int | None = None
    text: str | None = Field(default=None, max_length=40000)
    language: str = "en"
    level: Level = "standard"


class ExplainIn(BaseModel):
    text: str = Field(min_length=1, max_length=6000)
    context: str = Field(default="", max_length=3000)
    language: str = "en"
    level: Level = "simple"


class Citation_(BaseModel):
    n: int
    zone_id: str
    document_id: str
    title: str
    page_index: int
    snippet: str
    cited: bool


class AIAnswer(BaseModel):
    answer: str
    citations: list[Citation_] = Field(default_factory=list)
    provider: str
    model: str
    local: bool
    note: str | None = None
    notice: str | None = None


# --------------------------------------------------------------- connectors (Step 5b)


class ExportOptionsIn(BaseModel):
    documents: bool = True
    cornell: bool = True
    vocabulary: bool = True
    mindmaps: bool = True
    audio: bool = True
    originals: bool = False
    sketches: bool = True


class ObsidianConfigIn(BaseModel):
    vault_path: str = Field(min_length=1, max_length=1024)


class ObsidianExportIn(BaseModel):
    options: ExportOptionsIn = Field(default_factory=ExportOptionsIn)
    overwrite: bool = False


class ObsidianStatus(BaseModel):
    vault_path: str | None
    vault_ok: bool
    problem: str | None = None
    last_export: dict[str, Any] | None = None
    auto_minutes: int = 0
    auto_error: str | None = None


class ObsidianAutoIn(BaseModel):
    minutes: Literal[0, 15, 60, 1440]


class ObsidianExportOut(BaseModel):
    written: list[str]
    unchanged: int
    conflicts: list[str]
    moved: list[str]


class DriveClientIn(BaseModel):
    client_json: str = Field(min_length=10, max_length=20000)


class DriveAuthorizeIn(BaseModel):
    origin: str = Field(min_length=8, max_length=300)
    allow_import: bool = False


class DriveStatus(BaseModel):
    client_configured: bool
    client_id_hint: str | None
    connected: bool
    account: str | None = None
    can_import: bool
    last_sync: dict[str, Any] | None = None


class DriveSyncIn(BaseModel):
    options: ExportOptionsIn = Field(default_factory=ExportOptionsIn)
    overwrite: bool = False


class DriveSyncOut(BaseModel):
    uploaded: list[str]
    unchanged: int
    conflicts: list[str]
    merged: list[str]


class DriveFile(BaseModel):
    id: str
    name: str
    mimeType: str  # noqa: N815 - Drive field name
    size: str | None = None
    modifiedTime: str | None = None  # noqa: N815


class DriveFileList(BaseModel):
    files: list[DriveFile]
    next_page_token: str | None = None


class DriveImportIn(BaseModel):
    file_id: str = Field(min_length=1, max_length=256)
    language: str = "en"


class OPDSFeedIn(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    title: str | None = Field(default=None, max_length=200)
    username: str | None = Field(default=None, max_length=200)
    password: str | None = Field(default=None, max_length=512)


class OPDSFeedOut(BaseModel):
    id: str
    url: str
    title: str
    username: str | None = None
    has_password: bool = False


class OPDSAcquisition(BaseModel):
    href: str
    type: str
    title: str | None = None
    size: int | None = None
    importable: bool
    open_access: bool


class OPDSEntry(BaseModel):
    id: str
    title: str
    kind: Literal["navigation", "publication"]
    href: str | None = None
    authors: list[str] = Field(default_factory=list)
    summary: str | None = None
    language: str | None = None
    image: str | None = None
    acquisitions: list[OPDSAcquisition] = Field(default_factory=list)


class OPDSFeedPage(BaseModel):
    url: str
    title: str
    entries: list[OPDSEntry]
    next: str | None = None
    previous: str | None = None
    up: str | None = None
    start: str | None = None
    search: str | None = None
    search_is_description: bool = False


class OPDSImportIn(BaseModel):
    href: str = Field(min_length=8, max_length=4096)
    title: str | None = Field(default=None, max_length=512)
    authors: list[str] = Field(default_factory=list)
    language: str | None = Field(default=None, max_length=16)
    entry_id: str | None = Field(default=None, max_length=1024)


# --------------------------------------------------- profiles and sketches (Step 5c)


class ProfileIn(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=4, max_length=256)
    locked_features: list[str] = Field(default_factory=list)
    time_limit_minutes: int | None = Field(default=None, ge=1, le=600)
    reader_prefs: dict[str, Any] = Field(default_factory=dict)


class ProfilePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    password: str | None = Field(default=None, min_length=4, max_length=256)
    locked_features: list[str] | None = None
    time_limit_minutes: int | None = Field(default=None, ge=0, le=600)  # 0 = no limit
    reader_prefs: dict[str, Any] | None = None


class ProfileOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    locked_features: list[str]
    time_limit_minutes: int | None
    reader_prefs: dict[str, Any]
    is_active: bool


class UnlockIn(BaseModel):
    password: str = Field(min_length=1, max_length=256)


class ActiveProfile(BaseModel):
    profile: ProfileOut | None
    locked: list[str]
    ends_at: str | None = None
    remaining_s: int | None = None
    time_up: bool = False
    features: dict[str, str]


class SketchIn(BaseModel):
    title: str = Field(default="Untitled sketch", min_length=1, max_length=512)
    document_id: str | None = None
    scene: dict[str, Any] = Field(default_factory=dict)


class SketchPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=512)
    scene: dict[str, Any] | None = None


class SketchSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    title: str
    document_id: str | None
    updated_at: datetime


class SketchOut(SketchSummary):
    scene: dict[str, Any]


# ------------------------------------------------------------------ document translation


class TranslateIn(BaseModel):
    language: str = Field(max_length=16)
    provider: Literal["ollama", "gemini", "anthropic", "openai"] | None = None


class TranslationJobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    document_id: str
    target_language: str
    status: JobStatus
    provider: str
    model: str
    done: int
    total: int
    error: str | None
    result_document_id: str | None
    created_at: datetime


# ------------------------------------------------------------------- bookmarks


class BookmarkIn(BaseModel):
    document_id: str
    page_index: int = Field(ge=0)
    zone_id: str | None = None
    y: float | None = Field(default=None, ge=0, le=1)
    label: str = Field(default="", max_length=200)


class BookmarkPatch(BaseModel):
    label: str = Field(max_length=200)


class BookmarkOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    document_id: str
    document_title: str = ""
    page_index: int
    zone_id: str | None
    y: float | None
    label: str
    snippet: str
    created_at: datetime


# ------------------------------------------------- AI: questions, pictures, writing


class QuizIn(BaseModel):
    document_id: str
    page_index: int | None = Field(default=None, ge=0)
    count: int = Field(default=5, ge=1, le=12)
    language: str = "en"
    level: Level = "standard"


class QuizQuestion(BaseModel):
    page_index: int
    word_ids: list[str]
    quoted_text: str
    body: dict[str, Any]  # a valid bubble_note body


class QuizOut(BaseModel):
    questions: list[QuizQuestion]
    provider: str
    model: str
    local: bool
    note: str | None = None


class ExplainPictureIn(BaseModel):
    document_id: str
    page_index: int = Field(ge=0)
    bbox: tuple[float, float, float, float]
    language: str = "en"
    level: Level = "simple"


class WritingHelpIn(BaseModel):
    action: Literal["feedback", "clearer", "next"]
    text: str = Field(min_length=1, max_length=40000)
    language: str = "en"
    level: Level = "standard"


# ------------------------------------------------------------------- web clips


class ClipIn(BaseModel):
    url: str = Field(min_length=8, max_length=4000, pattern=r"^https?://")
    title: str = Field(default="", max_length=512)
    author: str = Field(default="", max_length=512)
    html: str = Field(min_length=1, max_length=5_000_000)
    language: str = Field(default="en", max_length=16)
    to_obsidian: bool = False


class ClipOut(BaseModel):
    document: DocumentDetail
    created: bool
    obsidian_path: str | None = None
    notice: str | None = None

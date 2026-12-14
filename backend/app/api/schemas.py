"""Pydantic response models shared by API routers."""

from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

from app.models import DocumentStatus, SourceType, ZoneBehavior, ZoneKind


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

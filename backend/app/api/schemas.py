"""Pydantic response models shared by API routers."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict

from app.models import DocumentStatus, SourceType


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

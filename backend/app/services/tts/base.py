from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

import numpy as np


class EngineUnavailable(RuntimeError):
    """The engine can't run (missing extra, missing API key, network error)."""


@dataclass
class Voice:
    id: str  # "<engine>:<voice>", e.g. "kokoro:af_heart", "gemini:Kore"
    name: str
    engine: str
    language: str  # BCP-47 tag, or "multi" for auto-detecting voices
    gender: str | None = None
    description: str | None = None


@dataclass
class Token:
    text: str
    start: float
    end: float


@dataclass
class Synthesis:
    samples: np.ndarray  # float32 mono in [-1, 1]
    sample_rate: int
    tokens: list[Token] | None = None  # engine word timestamps, if the engine has them
    meta: dict = field(default_factory=dict)

    @property
    def duration(self) -> float:
        return len(self.samples) / self.sample_rate if self.sample_rate else 0.0


class TTSEngine(Protocol):
    name: str
    label: str
    local: bool

    def status(self) -> tuple[bool, str | None]: ...

    def voices(self) -> list[Voice]: ...

    def synthesize(self, text: str, voice: str) -> Synthesis: ...

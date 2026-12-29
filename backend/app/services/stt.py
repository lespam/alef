"""Speech-to-text for dictation and voice-note transcripts.

Local first: ``faster-whisper`` (``stt`` extra; model downloaded once into
``data/models/whisper``). Audio is decoded with ffmpeg to 16 kHz mono float32, so any
browser recording format (webm/opus, ogg, mp4, wav) works. If Whisper isn't installed,
Gemini transcribes the audio when a key is configured and ``cloud`` is allowed.
"""

from __future__ import annotations

import base64
import shutil
import subprocess
import threading
from typing import Any

import numpy as np

from app.config import get_settings


class SttUnavailable(RuntimeError):
    pass


_model = None
_model_lock = threading.Lock()


def whisper_installed() -> bool:
    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        return False
    return shutil.which("ffmpeg") is not None


def decode(data: bytes) -> np.ndarray:
    if not shutil.which("ffmpeg"):
        raise SttUnavailable("ffmpeg is required for local dictation")
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            "pipe:0",
            "-f",
            "f32le",
            "-ac",
            "1",
            "-ar",
            "16000",
            "pipe:1",
        ],
        input=data,
        capture_output=True,
        timeout=120,
    )
    if proc.returncode != 0:
        raise ValueError(f"Could not decode the audio: {proc.stderr.decode()[:200]}")
    return np.frombuffer(proc.stdout, dtype=np.float32)


def _whisper():
    global _model
    with _model_lock:
        if _model is None:
            from faster_whisper import WhisperModel

            s = get_settings()
            root = s.data_dir / "models" / "whisper"
            root.mkdir(parents=True, exist_ok=True)
            _model = WhisperModel(
                s.whisper_model, device="cpu", compute_type="int8", download_root=str(root)
            )
        return _model


def _local(data: bytes, language: str | None) -> str:
    audio = decode(data)
    if audio.size == 0:
        return ""
    segments, _ = _whisper().transcribe(
        audio, language=(language or None) and language[:2], vad_filter=True, beam_size=1
    )
    return " ".join(s.text.strip() for s in segments).strip()


def _gemini(data: bytes, mime: str, language: str | None) -> str:
    from app.services import gemini_text
    from app.services.tts import gemini_engine

    if not gemini_text.configured():
        raise SttUnavailable(
            "No speech engine: install `make install-backend EXTRAS=stt` or add a Gemini key"
        )
    lang = f" The speaker uses language '{language}'." if language else ""
    body = {
        "model": gemini_text.DEFAULT_TEXT_MODEL,
        "input": [
            {
                "type": "text",
                "text": "Transcribe this audio verbatim with normal punctuation. "
                f"Return only the transcript.{lang}",
            },
            {"type": "audio", "data": base64.b64encode(data).decode(), "mime_type": mime},
        ],
    }
    with gemini_engine._client(timeout=90) as client:
        res = client.post(
            f"{gemini_engine.API_BASE}/interactions",
            headers={"x-goog-api-key": gemini_engine._api_key()},
            json=body,
        )
    if res.status_code != 200:
        raise SttUnavailable(f"Gemini error {res.status_code}: {gemini_engine._error_text(res)}")
    return gemini_text._output_text(res.json()).strip()


def status() -> dict[str, Any]:
    from app.services import gemini_text

    return {
        "local": whisper_installed(),
        "model": get_settings().whisper_model,
        "cloud": gemini_text.configured(),
    }


def transcribe(
    data: bytes, mime: str = "audio/webm", language: str | None = None, cloud: bool = True
) -> dict[str, str]:
    """Blocking (run in a thread). Returns ``{text, engine}``."""
    mime = (mime or "audio/webm").split(";")[0]
    if whisper_installed():
        return {"text": _local(data, language), "engine": "whisper"}
    if cloud:
        return {"text": _gemini(data, mime, language), "engine": "gemini"}
    raise SttUnavailable("Local dictation needs `make install-backend EXTRAS=stt`")

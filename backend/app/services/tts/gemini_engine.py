"""Google Gemini cloud TTS via the Interactions API (opt-in, needs an API key).

Gemini returns 24 kHz mono 16-bit audio without word timestamps, so word timings are
estimated from the voiced span of the audio (see ``timing.estimate``). Pace is not a
numeric control on Gemini; LuminaRead applies speed on playback instead.
"""

from __future__ import annotations

import base64
import io
import wave

import httpx
import numpy as np

from app.services import secrets
from app.services.tts.base import EngineUnavailable, Synthesis, Voice

API_BASE = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_MODEL = "gemini-3.8-flash-tts"
SAMPLE_RATE = 24_000

PREBUILT_VOICES = {
    "Zephyr": "Bright",
    "Puck": "Upbeat",
    "Charon": "Informative",
    "Kore": "Firm",
    "Fenrir": "Excitable",
    "Leda": "Youthful",
    "Orus": "Firm",
    "Aoede": "Breezy",
    "Callirrhoe": "Easy-going",
    "Autonoe": "Bright",
    "Enceladus": "Breathy",
    "Iapetus": "Clear",
    "Umbriel": "Easy-going",
    "Algieba": "Smooth",
    "Despina": "Smooth",
    "Erinome": "Clear",
    "Algenib": "Gravelly",
    "Rasalgethi": "Informative",
    "Laomedeia": "Upbeat",
    "Achernar": "Soft",
    "Alnilam": "Firm",
    "Schedar": "Even",
    "Gacrux": "Mature",
    "Pulcherrima": "Forward",
    "Achird": "Friendly",
    "Zubenelgenubi": "Casual",
    "Vindemiatrix": "Gentle",
    "Sadachbia": "Lively",
    "Sadaltager": "Knowledgeable",
    "Sulafat": "Warm",
}

# Tests replace this with an httpx.MockTransport.
transport: httpx.BaseTransport | None = None


def _client(timeout: float = 120.0) -> httpx.Client:
    return httpx.Client(timeout=timeout, transport=transport)


def _api_key() -> str:
    key, _ = secrets.get_secret("gemini_api_key")
    if not key:
        raise EngineUnavailable("Add your Gemini API key in Settings to use Gemini voices")
    return key


def decode_audio(raw: bytes) -> tuple[np.ndarray, int]:
    """WAV (RIFF) or headerless 16-bit little-endian PCM → float32 samples."""
    if raw[:4] == b"RIFF":
        with wave.open(io.BytesIO(raw)) as w:
            sr, width, channels = w.getframerate(), w.getsampwidth(), w.getnchannels()
            frames = w.readframes(w.getnframes())
        if width != 2:
            raise EngineUnavailable(f"Unsupported Gemini audio sample width: {width}")
        pcm = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
        if channels > 1:
            pcm = pcm.reshape(-1, channels).mean(axis=1)
        return pcm, sr
    pcm = np.frombuffer(raw[: len(raw) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
    return pcm, SAMPLE_RATE


def _extract_audio(payload: dict) -> bytes:
    audio = [
        c
        for step in payload.get("steps", [])
        if step.get("type") == "model_output"
        for c in step.get("content", [])
        if c.get("type") == "audio" and c.get("data")
    ]
    if not audio:
        raise EngineUnavailable("Gemini returned no audio")
    return base64.b64decode(audio[-1]["data"])


class GeminiEngine:
    name = "gemini"
    label = "Gemini (cloud)"
    local = False

    def __init__(self, model: str | None = None):
        self.model = model or DEFAULT_MODEL

    def status(self) -> tuple[bool, str | None]:
        key, _ = secrets.get_secret("gemini_api_key")
        return (True, None) if key else (False, "Add your Gemini API key in Settings")

    def voices(self) -> list[Voice]:
        return [
            Voice(
                id=f"gemini:{name}",
                name=name,
                engine=self.name,
                language="multi",
                description=style,
            )
            for name, style in PREBUILT_VOICES.items()
        ]

    def synthesize(self, text: str, voice: str, style: str | None = None) -> Synthesis:
        content: dict = {"type": "text", "text": text}
        if style:
            content["annotations"] = [{"type": "speech_metadata", "style": style}]
        body = {
            "model": self.model,
            "input": [{"type": "user_input", "content": [content]}],
            "response_format": {"type": "audio"},
            "generation_config": {"speech_config": [{"voice": voice}]},
        }
        try:
            with _client() as client:
                res = client.post(
                    f"{API_BASE}/interactions",
                    headers={"x-goog-api-key": _api_key()},
                    json=body,
                )
        except httpx.HTTPError as exc:
            raise EngineUnavailable(f"Could not reach Gemini: {exc}") from exc
        if res.status_code != 200:
            raise EngineUnavailable(f"Gemini error {res.status_code}: {_error_text(res)}")
        samples, sr = decode_audio(_extract_audio(res.json()))
        return Synthesis(samples=samples, sample_rate=sr, tokens=None, meta={"model": self.model})


def _error_text(res: httpx.Response) -> str:
    try:
        return res.json().get("error", {}).get("message", res.text[:200])
    except ValueError:
        return res.text[:200]


def test_key(key: str) -> tuple[bool, str]:
    """Validate a key by listing models (cheap, no audio generated)."""
    try:
        with _client(timeout=20) as client:
            res = client.get(f"{API_BASE}/models", headers={"x-goog-api-key": key})
    except httpx.HTTPError as exc:
        return False, f"Could not reach Gemini: {exc}"
    if res.status_code == 200:
        return True, "Key works"
    return False, f"Gemini rejected the key ({res.status_code}): {_error_text(res)}"

"""Structured JSON generation with Gemini (Interactions API). Cloud, opt-in: callers must
treat :class:`CloudUnavailable` as "skip the cloud part", never as a hard failure."""

from __future__ import annotations

import json
from typing import Any

import httpx

from app.services.tts import gemini_engine
from app.services.tts.base import EngineUnavailable

DEFAULT_TEXT_MODEL = "gemini-3.8-flash"


class CloudUnavailable(RuntimeError):
    pass


def configured() -> bool:
    try:
        gemini_engine._api_key()
    except EngineUnavailable:
        return False
    return True


def _output_text(payload: dict[str, Any]) -> str:
    if isinstance(payload.get("output_text"), str):
        return payload["output_text"]
    texts = [
        c.get("text", "")
        for step in payload.get("steps", [])
        if step.get("type") == "model_output"
        for c in step.get("content", [])
        if c.get("type") == "text"
    ]
    if not texts:
        raise CloudUnavailable("Gemini returned no text")
    return "".join(texts)


def generate_json(prompt: str, schema: dict[str, Any], model: str | None = None) -> dict[str, Any]:
    """Blocking call (run it in a thread). Returns the parsed JSON object."""
    try:
        key = gemini_engine._api_key()
    except EngineUnavailable as exc:
        raise CloudUnavailable(str(exc)) from exc
    body = {
        "model": model or DEFAULT_TEXT_MODEL,
        "input": prompt,
        "response_format": {"type": "text", "mime_type": "application/json", "schema": schema},
    }
    try:
        with gemini_engine._client(timeout=30) as client:
            res = client.post(
                f"{gemini_engine.API_BASE}/interactions",
                headers={"x-goog-api-key": key},
                json=body,
            )
    except httpx.HTTPError as exc:
        raise CloudUnavailable(f"Could not reach Gemini: {exc}") from exc
    if res.status_code != 200:
        raise CloudUnavailable(f"Gemini error {res.status_code}: {gemini_engine._error_text(res)}")
    try:
        data = json.loads(_output_text(res.json()))
    except (ValueError, TypeError) as exc:
        raise CloudUnavailable("Gemini returned invalid JSON") from exc
    if not isinstance(data, dict):
        raise CloudUnavailable("Gemini returned an unexpected shape")
    return data

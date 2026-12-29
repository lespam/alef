"""Thin HTTP adapters for the four model providers (no SDKs, core deps only).

``chat`` and ``embed`` are blocking (run them in a thread). Every failure becomes
:class:`ProviderError` with a message a student can act on.
"""

from __future__ import annotations

import base64
from typing import Any

import httpx

from app.config import get_settings
from app.services import secrets
from app.services.tts import gemini_engine

PROVIDERS = ("ollama", "gemini", "anthropic", "openai")
LOCAL = {"ollama"}
DEFAULT_CHAT_MODELS = {
    "ollama": "llama3.1:8b",
    "gemini": "gemini-3.8-flash",
    "anthropic": "claude-sonnet-5-5",
    "openai": "gpt-5-mini",
}
DEFAULT_LOCAL_VISION = "llava:7b"  # llama3.1 can't see pictures
DEFAULT_EMBED_MODELS = {
    "ollama": "nomic-embed-text",
    "gemini": "gemini-embedding-2",
    "openai": "text-embedding-3-small",
}
EMBED_DIM = 768  # Gemini/OpenAI are asked for 768 dims; Ollama's nomic is 768 natively.
KEY_NAMES = {
    "gemini": "gemini_api_key",
    "anthropic": "anthropic_api_key",
    "openai": "openai_api_key",
}


class ProviderError(RuntimeError):
    pass


def _client(timeout: float = 120) -> httpx.Client:
    return gemini_engine._client(timeout=timeout)  # shares the proxy-aware transport


def _key(provider: str) -> str:
    value, _ = secrets.get_secret(KEY_NAMES[provider])
    if not value:
        raise ProviderError(f"No {provider.title()} API key. Add one in Settings → AI.")
    return value


def _err(provider: str, res: httpx.Response) -> ProviderError:
    try:
        body = res.json()
        msg = body.get("error", {})
        msg = msg.get("message", msg) if isinstance(msg, dict) else msg
    except ValueError:
        msg = res.text[:200]
    return ProviderError(f"{provider.title()} error {res.status_code}: {str(msg)[:300]}")


def ollama_up(timeout: float = 1.5) -> bool:
    try:
        with httpx.Client(timeout=timeout) as c:
            return c.get(f"{get_settings().ollama_base_url}/api/tags").status_code == 200
    except httpx.HTTPError:
        return False


def availability() -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for p in PROVIDERS:
        if p == "ollama":
            ok = ollama_up()
            out[p] = {
                "available": ok,
                "local": True,
                "reason": None
                if ok
                else f"Ollama isn't running at {get_settings().ollama_base_url}",
            }
        else:
            ok = bool(secrets.get_secret(KEY_NAMES[p])[0])
            out[p] = {"available": ok, "local": False, "reason": None if ok else "No API key"}
    return out


def available(provider: str) -> bool:
    if provider == "ollama":
        return ollama_up()
    return bool(secrets.get_secret(KEY_NAMES[provider])[0])


# ------------------------------------------------------------------- chat


def chat(
    provider: str,
    model: str,
    system: str,
    messages: list[dict[str, str]],
    params: dict[str, Any] | None = None,
    image: bytes | None = None,
) -> str:
    """``messages`` = [{"role": "user"|"assistant", "content": str}]. Returns the reply text.

    ``image`` is a PNG shown together with the last message (the model must accept pictures).
    """
    params = params or {}
    temperature = float(params.get("temperature", 0.2))
    max_tokens = int(params.get("max_tokens", 1500))
    b64 = base64.b64encode(image).decode() if image else None

    def with_image(parts: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """The messages, the last one turned into ``parts`` + its text."""
        last = {"type": "text", "text": messages[-1]["content"]}
        return [*messages[:-1], {"role": messages[-1]["role"], "content": [*parts, last]}]

    try:
        if provider == "ollama":
            if b64:
                messages = [*messages[:-1], {**messages[-1], "images": [b64]}]  # type: ignore[dict-item]
            with httpx.Client(timeout=300) as c:
                res = c.post(
                    f"{get_settings().ollama_base_url}/api/chat",
                    json={
                        "model": model,
                        "stream": False,
                        "messages": [{"role": "system", "content": system}, *messages],
                        "options": {
                            "temperature": temperature,
                            **({"num_ctx": params["num_ctx"]} if params.get("num_ctx") else {}),
                        },
                    },
                )
            if res.status_code != 200:
                raise _err(provider, res)
            return res.json()["message"]["content"].strip()

        if provider == "gemini":
            transcript = "\n\n".join(
                f"{'Student' if m['role'] == 'user' else 'Assistant'}: {m['content']}"
                for m in messages
            )
            prompt = f"{system}\n\n{transcript}\n\nAssistant:"
            body: dict[str, Any] = {"model": model, "input": prompt}
            if b64:
                body["input"] = [
                    {"type": "text", "text": prompt},
                    {"type": "image", "data": b64, "mime_type": "image/png"},
                ]
            if params.get("thinking"):  # "low": much faster for mechanical work
                body["generation_config"] = {"thinking_level": params["thinking"]}
            with _client() as c:
                res = c.post(
                    f"{gemini_engine.API_BASE}/interactions",
                    headers={"x-goog-api-key": _key(provider)},
                    json=body,
                )
            if res.status_code != 200:
                raise _err(provider, res)
            from app.services.gemini_text import CloudUnavailable, _output_text

            try:
                return _output_text(res.json()).strip()
            except CloudUnavailable as exc:
                raise ProviderError(str(exc)) from exc

        if provider == "anthropic":
            if b64:
                source = {"type": "base64", "media_type": "image/png", "data": b64}
                messages = with_image([{"type": "image", "source": source}])
            with _client() as c:
                res = c.post(
                    "https://api.anthropic.com/v1/messages",
                    headers={"x-api-key": _key(provider), "anthropic-version": "2023-06-01"},
                    json={
                        "model": model,
                        "max_tokens": max_tokens,
                        "system": system,
                        "messages": messages,
                        "temperature": temperature,
                    },
                )
            if res.status_code != 200:
                raise _err(provider, res)
            return "".join(b.get("text", "") for b in res.json().get("content", [])).strip()

        if provider == "openai":
            if b64:
                url = {"url": f"data:image/png;base64,{b64}"}
                messages = with_image([{"type": "image_url", "image_url": url}])
            with _client() as c:
                res = c.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={"Authorization": f"Bearer {_key(provider)}"},
                    json={
                        "model": model,
                        "messages": [{"role": "system", "content": system}, *messages],
                    },
                )
            if res.status_code != 200:
                raise _err(provider, res)
            return res.json()["choices"][0]["message"]["content"].strip()
    except httpx.HTTPError as exc:
        raise ProviderError(f"Could not reach {provider.title()}: {exc}") from exc
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise ProviderError(f"{provider.title()} returned an unexpected answer") from exc
    raise ProviderError(f"Unknown provider '{provider}'")


# -------------------------------------------------------------- embeddings


def embed(provider: str, model: str, texts: list[str], query: bool = False) -> list[list[float]]:
    if not texts:
        return []
    try:
        if provider == "ollama":
            with httpx.Client(timeout=300) as c:
                res = c.post(
                    f"{get_settings().ollama_base_url}/api/embed",
                    json={"model": model, "input": texts},
                )
            if res.status_code != 200:
                raise _err(provider, res)
            return res.json()["embeddings"]

        if provider == "gemini":
            out: list[list[float]] = []
            task = "RETRIEVAL_QUERY" if query else "RETRIEVAL_DOCUMENT"
            with _client() as c:
                for i in range(0, len(texts), 100):
                    batch = texts[i : i + 100]
                    res = c.post(
                        f"{gemini_engine.API_BASE}/models/{model}:batchEmbedContents",
                        headers={"x-goog-api-key": _key(provider)},
                        json={
                            "requests": [
                                {
                                    "model": f"models/{model}",
                                    "content": {"parts": [{"text": t}]},
                                    "taskType": task,
                                    "outputDimensionality": EMBED_DIM,
                                }
                                for t in batch
                            ]
                        },
                    )
                    if res.status_code != 200:
                        raise _err(provider, res)
                    out += [e["values"] for e in res.json()["embeddings"]]
            return out

        if provider == "openai":
            with _client() as c:
                res = c.post(
                    "https://api.openai.com/v1/embeddings",
                    headers={"Authorization": f"Bearer {_key(provider)}"},
                    json={"model": model, "input": texts, "dimensions": EMBED_DIM},
                )
            if res.status_code != 200:
                raise _err(provider, res)
            return [d["embedding"] for d in res.json()["data"]]
    except httpx.HTTPError as exc:
        raise ProviderError(f"Could not reach {provider.title()}: {exc}") from exc
    except (KeyError, TypeError, ValueError) as exc:
        raise ProviderError(f"{provider.title()} returned unexpected embeddings") from exc
    raise ProviderError(f"{provider.title()} has no embeddings model")

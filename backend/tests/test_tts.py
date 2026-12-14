import base64
import json
import os
import stat
import subprocess
import sys
import types

import httpx
import numpy as np
import pytest

from app.services.tts import audio, gemini_engine, service, timing
from app.services.tts.base import Synthesis, Token, Voice
from tests.fixtures import two_column_pdf

SR = 24_000


class FakeEngine:
    """Deterministic engine: 0.1 s per character, tokens split off punctuation."""

    name = "fake"
    label = "Fake"
    local = True

    def __init__(self):
        self.calls = 0

    def status(self):
        return True, None

    def voices(self):
        return [Voice(id="fake:one", name="One", engine="fake", language="en-US")]

    def synthesize(self, text, voice):
        self.calls += 1
        tokens, t = [], 0.2
        for word in text.split():
            core, punct = word.rstrip(".,;:!?"), word[len(word.rstrip(".,;:!?")) :]
            for piece in filter(None, [core, punct]):
                d = 0.1 * len(piece)
                tokens.append(Token(piece, t, t + d))
                t += d
            t += 0.05
        n = int((t + 0.2) * SR)
        samples = (0.3 * np.sin(np.arange(n) * 2 * np.pi * 220 / SR)).astype(np.float32)
        return Synthesis(samples=samples, sample_rate=SR, tokens=tokens)


@pytest.fixture
def fake_engine(monkeypatch):
    eng = FakeEngine()
    monkeypatch.setitem(service.ENGINES, "fake", eng)
    monkeypatch.setitem(service.ENGINES, "kokoro", _Off("kokoro"))
    monkeypatch.setitem(service.ENGINES, "gemini", _Off("gemini"))
    return eng


class _Off:
    local = False

    def __init__(self, name):
        self.name = self.label = name

    def status(self):
        return False, "off"

    def voices(self):
        return []


def _doc(client, name):
    data = two_column_pdf(pages=1) + f"\n% {name}\n".encode()
    doc = client.post("/api/documents/import", files={"file": (name, data)}).json()
    layout = client.get(f"/api/documents/{doc['id']}/pages/0/layout").json()
    return doc["id"], layout


# ------------------------------------------------------------------ pure timing


def test_align_handles_retokenized_and_normalized_text():
    words = [("w1", "In"), ("w2", "1990,"), ("w3", "we"), ("w4", "read.")]
    tokens = [
        Token("In", 0.0, 0.2),
        Token("nineteen", 0.3, 0.7),
        Token("ninety", 0.7, 1.0),
        Token(",", 1.0, 1.05),
        Token("we", 1.2, 1.4),
        Token("read", 1.4, 1.8),
        Token(".", 1.8, 1.85),
    ]
    out = timing.align(tokens, words)
    assert out is not None
    assert [t.word_id for t in out] == ["w1", "w2", "w3", "w4"]
    assert out[0].start == pytest.approx(0.0, abs=0.1)
    # "1990" never matches the spoken words, so it is interpolated between neighbors.
    assert out[0].end <= out[1].start + 1e-6 and out[1].end <= out[2].start + 1e-6
    assert out[3].start == pytest.approx(1.4, abs=0.1)


def test_estimate_respects_span_and_pauses():
    words = [("a", "Hello,"), ("b", "world."), ("c", "Bye")]
    out = timing.estimate(words, 0.5, 3.5)
    assert out[0].start == pytest.approx(0.5)
    assert out[-1].end == pytest.approx(3.5)
    assert all(x.end <= y.start + 1e-9 for x, y in zip(out, out[1:], strict=False))


def test_pitch_shift_changes_length_by_factor():
    x = np.zeros(24_000, dtype=np.float32)
    y = audio.pitch_shift(x, 12)
    assert len(y) == 12_000


# -------------------------------------------------------------------- API flow


def test_synthesize_maps_words_and_caches(client, fake_engine):
    _, layout = _doc(client, "tts.pdf")
    zone = next(z for z in layout["zones"] if z["text"].startswith("Alpha"))
    res = client.post("/api/tts/synthesize", json={"zone_id": zone["id"]})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["voice"] == "fake:one" and body["estimated"] is False
    assert [t["word_id"] for t in body["timings"]] == [w["id"] for w in zone["words"]]
    starts = [t["start_ts"] for t in body["timings"]]
    assert starts == sorted(starts) and starts[0] == pytest.approx(0.2, abs=0.05)

    again = client.post("/api/tts/synthesize", json={"zone_id": zone["id"]}).json()
    assert again["render_id"] == body["render_id"] and fake_engine.calls == 1

    wav = client.get(body["audio_url"])
    assert wav.status_code == 200 and wav.content[:4] == b"RIFF"
    higher = client.get(body["audio_url"], params={"pitch": 12})
    assert len(higher.content) < len(wav.content) * 0.6


def test_ignored_zone_text_still_synthesizes_on_request_but_export_skips(client, fake_engine):
    doc_id, layout = _doc(client, "export.pdf")
    out = client.post("/api/tts/export", json={"document_id": doc_id, "format": "wav"})
    assert out.status_code == 200 and out.content[:4] == b"RIFF"
    spoken = [z for z in layout["zones"] if z["behavior"] == "READ_ALOUD" and z["text"]]
    assert fake_engine.calls == len(spoken)


@pytest.mark.skipif(not audio.ffmpeg_available(), reason="ffmpeg not installed")
@pytest.mark.parametrize("fmt", ["mp3", "m4b"])
def test_export_encodes_with_chapters(client, fake_engine, fmt, tmp_path):
    doc_id, _ = _doc(client, f"chapters-{fmt}.pdf")
    res = client.post("/api/tts/export", json={"document_id": doc_id, "format": fmt, "rate": 1.5})
    assert res.status_code == 200, res.text
    assert "attachment" in res.headers["content-disposition"]
    f = tmp_path / f"out.{fmt}"
    f.write_bytes(res.content)
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_chapters", "-show_format", "-of", "json", str(f)],
        capture_output=True,
        text=True,
        check=True,
    )
    info = json.loads(probe.stdout)
    assert info["chapters"], "expected chapter markers"
    titles = [c["tags"]["title"] for c in info["chapters"]]
    assert any(t.startswith("Chapter 1") for t in titles)


def test_speak_endpoint(client, fake_engine):
    res = client.post("/api/tts/speak", json={"text": "Hello there."})
    assert res.status_code == 200, res.text
    body = res.json()
    assert [t["token"] for t in body["timings"]] == ["Hello", "there."]
    assert client.get(body["audio_url"]).content[:4] == b"RIFF"


def test_no_engine_gives_clear_503(client, monkeypatch):
    monkeypatch.setattr(service, "ENGINES", {"kokoro": _Off("kokoro"), "gemini": _Off("gemini")})
    res = client.post("/api/tts/speak", json={"text": "Hi"})
    assert res.status_code == 503
    assert "Gemini API key" in res.json()["detail"]


def test_voices_lists_engines(client):
    body = client.get("/api/tts/voices").json()
    names = {e["name"] for e in body["engines"]}
    assert {"kokoro", "gemini"} <= names
    assert any(v["id"] == "gemini:Kore" for v in body["voices"])
    assert any(v["id"] == "kokoro:af_heart" and v["language"] == "en-US" for v in body["voices"])


# ---------------------------------------------------------------- keys & Gemini


def _gemini_ok(request: httpx.Request) -> httpx.Response:
    if request.url.path.endswith("/models"):
        ok = request.headers.get("x-goog-api-key") == "good-key-1234"
        return httpx.Response(200 if ok else 400, json={"error": {"message": "API key not valid"}})
    body = json.loads(request.content)
    assert body["generation_config"]["speech_config"] == [{"voice": "Kore"}]
    assert body["response_format"] == {"type": "audio"}
    silence = np.zeros(SR // 2, dtype=np.float32)
    tone = 0.4 * np.sin(np.arange(SR * 2) * 2 * np.pi * 200 / SR).astype(np.float32)
    wav = audio.to_wav_bytes(np.concatenate([silence, tone, silence]), SR)
    return httpx.Response(
        200,
        json={
            "steps": [
                {
                    "type": "model_output",
                    "content": [{"type": "audio", "data": base64.b64encode(wav).decode()}],
                }
            ]
        },
    )


def test_gemini_key_flow_and_synthesis(client, monkeypatch):
    monkeypatch.setattr(gemini_engine, "transport", httpx.MockTransport(_gemini_ok))
    monkeypatch.setitem(service.ENGINES, "kokoro", _Off("kokoro"))
    monkeypatch.delenv("LUMINA_GEMINI_API_KEY", raising=False)

    status = client.put("/api/settings/keys/gemini_api_key", json={"value": "good-key-1234"})
    assert status.status_code == 200
    assert status.json()["configured"] and status.json()["hint"] == "…1234"
    assert "good-key" not in status.text
    secrets_file = os.path.join(os.environ["LUMINA_DATA_DIR"], "secrets.json")
    if status.json()["source"] == "file":
        assert stat.S_IMODE(os.stat(secrets_file).st_mode) == 0o600

    assert client.post("/api/settings/keys/gemini_api_key/test").json()["ok"] is True

    client.put("/api/settings/tts", json={"voice": "gemini:Kore"})
    _, layout = _doc(client, "gemini.pdf")
    zone = next(z for z in layout["zones"] if z["text"].startswith("Beta"))
    body = client.post("/api/tts/synthesize", json={"zone_id": zone["id"]}).json()
    assert body["voice"] == "gemini:Kore" and body["estimated"] is True
    # Estimated timings start where speech starts (after 0.5 s of silence).
    assert body["timings"][0]["start_ts"] == pytest.approx(0.5, abs=0.05)
    assert body["timings"][-1]["end_ts"] == pytest.approx(2.5, abs=0.05)

    client.put("/api/settings/tts", json={"voice": ""})
    assert client.delete("/api/settings/keys/gemini_api_key").json()["configured"] is False


def test_gemini_bad_key_is_not_saved(client, monkeypatch):
    monkeypatch.setattr(gemini_engine, "transport", httpx.MockTransport(_gemini_ok))
    res = client.put("/api/settings/keys/gemini_api_key", json={"value": "bad-key-0000"})
    assert res.status_code == 422 and "API key not valid" in res.json()["detail"]
    st = client.get("/api/settings/keys").json()
    assert not next(s for s in st if s["name"] == "gemini_api_key")["configured"]


def test_gemini_key_saved_when_offline(client, monkeypatch):
    def offline(request):
        raise httpx.ConnectError("no network")

    monkeypatch.setattr(gemini_engine, "transport", httpx.MockTransport(offline))
    res = client.put("/api/settings/keys/gemini_api_key", json={"value": "offline-key-5678"})
    assert res.status_code == 200 and res.json()["configured"]
    client.delete("/api/settings/keys/gemini_api_key")


def test_env_key_is_read_only(client, monkeypatch):
    monkeypatch.setenv("LUMINA_OPENAI_API_KEY", "sk-from-env-9999")
    st = client.get("/api/settings/keys").json()
    openai = next(s for s in st if s["name"] == "openai_api_key")
    assert openai["source"] == "env" and openai["read_only"]
    assert (
        client.put("/api/settings/keys/openai_api_key", json={"value": "x" * 10}).status_code == 409
    )


# ------------------------------------------------------------- Kokoro adapter


def test_kokoro_engine_offsets_tokens_across_chunks(monkeypatch):
    class Tok:
        def __init__(self, text, s, e, ws=" "):
            self.text, self.start_ts, self.end_ts, self.whitespace = text, s, e, ws

    class Result:
        def __init__(self, n, toks):
            self.audio = np.zeros(n, dtype=np.float32)
            self.tokens = toks

    class KPipeline:
        def __init__(self, lang_code):
            assert lang_code == "a"

        def __call__(self, text, voice, speed, split_pattern):
            yield Result(SR, [Tok("Hello", 0.1, 0.4), Tok(",", None, None, "")])
            yield Result(SR, [Tok("world", 0.2, 0.6)])

    monkeypatch.setitem(sys.modules, "kokoro", types.SimpleNamespace(KPipeline=KPipeline))
    from app.services.tts import kokoro_engine

    kokoro_engine._pipeline.cache_clear()
    synth = kokoro_engine.KokoroEngine().synthesize("Hello,\nworld", "af_heart")
    assert synth.duration == pytest.approx(2.0)
    assert [(t.text, t.start) for t in synth.tokens] == [("Hello", 0.1), ("world", 1.2)]
    kokoro_engine._pipeline.cache_clear()

"""Kokoro-82M local neural TTS (optional ``tts`` extra).

Kokoro returns token-level ``start_ts``/``end_ts`` for English (misaki G2P). For other
languages tokens may lack timestamps; the caller then estimates word timings.
"""

from __future__ import annotations

import threading
from functools import lru_cache

import numpy as np

from app.services.tts.base import EngineUnavailable, Synthesis, Token, Voice

SAMPLE_RATE = 24_000

# Kokoro v1.0 voice pack. The first letter is the pipeline lang_code.
_LANG = {
    "a": "en-US",
    "b": "en-GB",
    "e": "es",
    "f": "fr-FR",
    "h": "hi",
    "i": "it",
    "j": "ja",
    "p": "pt-BR",
    "z": "zh-CN",
}
_VOICES = (
    "af_heart af_alloy af_aoede af_bella af_jessica af_kore af_nicole af_nova af_river "
    "af_sarah af_sky am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck "
    "bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis "
    "ef_dora em_alex ff_siwis hf_alpha hf_beta hm_omega hm_psi if_sara im_nicola "
    "jf_alpha jf_gongitsune jf_nezumi jf_tebukuro jm_kumo pf_dora pm_alex "
    "zf_xiaobei zf_xiaoni zf_xiaoxiao zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang"
).split()

_lock = threading.Lock()


@lru_cache(maxsize=12)
def _pipeline(lang_code: str):
    from kokoro import KPipeline

    return KPipeline(lang_code=lang_code)


def _to_numpy(audio) -> np.ndarray:
    if hasattr(audio, "detach"):
        audio = audio.detach().cpu().numpy()
    return np.asarray(audio, dtype=np.float32).reshape(-1)


class KokoroEngine:
    name = "kokoro"
    label = "Kokoro (local, private)"
    local = True

    def status(self) -> tuple[bool, str | None]:
        try:
            import kokoro  # noqa: F401
        except ImportError:
            return False, "Install the voice extra: make install-backend EXTRAS=tts"
        return True, None

    def voices(self) -> list[Voice]:
        return [
            Voice(
                id=f"kokoro:{v}",
                name=v.split("_", 1)[1].replace("_", " ").title(),
                engine=self.name,
                language=_LANG[v[0]],
                gender={"f": "female", "m": "male"}.get(v[1]),
            )
            for v in _VOICES
        ]

    def synthesize(self, text: str, voice: str) -> Synthesis:
        ok, reason = self.status()
        if not ok:
            raise EngineUnavailable(reason)
        if voice not in _VOICES:
            raise EngineUnavailable(f"Unknown Kokoro voice '{voice}'")
        pipeline = _pipeline(voice[0])
        chunks: list[np.ndarray] = []
        tokens: list[Token] = []
        have_ts = True
        offset = 0.0
        with _lock:  # the model is not re-entrant
            for result in pipeline(text, voice=voice, speed=1, split_pattern=r"\n+"):
                if result.audio is None:
                    continue
                audio = _to_numpy(result.audio)
                for t in result.tokens or []:
                    if t.start_ts is None or t.end_ts is None:
                        # Punctuation has no timestamp; a missing one on a word means
                        # this language has no timing support, so estimate instead.
                        if any(ch.isalnum() for ch in t.text or ""):
                            have_ts = False
                        continue
                    tokens.append(Token(t.text, offset + t.start_ts, offset + t.end_ts))
                chunks.append(audio)
                offset += len(audio) / SAMPLE_RATE
        if not chunks:
            raise EngineUnavailable("Kokoro produced no audio for this text")
        return Synthesis(
            samples=np.concatenate(chunks),
            sample_rate=SAMPLE_RATE,
            tokens=tokens if tokens and have_ts else None,
        )

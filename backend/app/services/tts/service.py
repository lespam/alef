"""TTS orchestration: engine registry, voice defaults, cached zone renders, export."""

from __future__ import annotations

import asyncio
import hashlib
from dataclasses import asdict, dataclass

import numpy as np
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import get_settings
from app.models import Document, Setting, TTSRender, WordTiming, Zone, ZoneBehavior, ZoneKind
from app.services.tts import audio, timing
from app.services.tts.base import EngineUnavailable, Synthesis, TTSEngine, Voice
from app.services.tts.gemini_engine import DEFAULT_MODEL as GEMINI_DEFAULT_MODEL
from app.services.tts.gemini_engine import GeminiEngine
from app.services.tts.kokoro_engine import KokoroEngine

SETTINGS_KEY = "tts"
DEFAULTS = {"voice": None, "gemini_model": GEMINI_DEFAULT_MODEL, "gemini_style": ""}
KOKORO_DEFAULT_BY_LANG = {
    "en": "af_heart",
    "es": "ef_dora",
    "fr": "ff_siwis",
    "hi": "hf_alpha",
    "it": "if_sara",
    "ja": "jf_alpha",
    "pt": "pf_dora",
    "zh": "zf_xiaobei",
}

# Engines by name. Tests may register a fake engine here.
ENGINES: dict[str, TTSEngine] = {"kokoro": KokoroEngine(), "gemini": GeminiEngine()}


@dataclass
class Prefs:
    voice: str | None
    gemini_model: str
    gemini_style: str


async def get_prefs(session: AsyncSession) -> Prefs:
    row = await session.get(Setting, SETTINGS_KEY)
    return Prefs(**{**DEFAULTS, **(row.value if row else {})})


async def set_prefs(session: AsyncSession, **changes) -> Prefs:
    current = asdict(await get_prefs(session))
    current.update({k: v for k, v in changes.items() if v is not None})
    row = await session.get(Setting, SETTINGS_KEY)
    if row is None:
        session.add(Setting(key=SETTINGS_KEY, value=current))
    else:
        row.value = current
    await session.commit()
    _apply_engine_prefs(Prefs(**current))
    return Prefs(**current)


def _apply_engine_prefs(prefs: Prefs) -> None:
    g = ENGINES.get("gemini")
    if isinstance(g, GeminiEngine):
        g.model = prefs.gemini_model or GEMINI_DEFAULT_MODEL


def engine_statuses() -> list[dict]:
    out = []
    for e in ENGINES.values():
        ok, reason = e.status()
        out.append(
            {"name": e.name, "label": e.label, "local": e.local, "available": ok, "reason": reason}
        )
    return out


def all_voices() -> list[Voice]:
    return [v for e in ENGINES.values() for v in e.voices()]


def split_voice(voice_id: str) -> tuple[TTSEngine, str]:
    engine_name, _, voice = voice_id.partition(":")
    engine = ENGINES.get(engine_name)
    if engine is None or not voice:
        raise EngineUnavailable(f"Unknown voice '{voice_id}'")
    return engine, voice


async def resolve_voice(session: AsyncSession, requested: str | None, language: str) -> str:
    if requested:
        return requested
    prefs = await get_prefs(session)
    if prefs.voice:
        return prefs.voice
    for name in ENGINES:
        engine = ENGINES[name]
        ok, _ = engine.status()
        if not ok:
            continue
        if name == "kokoro":
            return f"kokoro:{KOKORO_DEFAULT_BY_LANG.get(language[:2], 'af_heart')}"
        voices = engine.voices()
        if voices:
            return voices[0].id
    raise EngineUnavailable(
        "No voice is available. Install Kokoro (make install-backend EXTRAS=tts) "
        "or add a Gemini API key in Settings."
    )


def fit_language(voice_id: str, language: str) -> str:
    """A voice that can speak ``language``, for text whose language is certain (translations).

    Kokoro voices speak one language each, so a saved English voice would misread a Spanish
    translation. Gemini voices speak all of them and are kept as chosen.
    """
    lang = language[:2]
    engine, _, _name = voice_id.partition(":")
    if engine != "kokoro":
        return voice_id
    own = next((v.language[:2] for v in ENGINES[engine].voices() if v.id == voice_id), None)
    if own == lang:
        return voice_id
    if lang in KOKORO_DEFAULT_BY_LANG:
        return f"kokoro:{KOKORO_DEFAULT_BY_LANG[lang]}"
    gemini = ENGINES.get("gemini")  # e.g. German, which Kokoro doesn't speak
    if gemini is not None and gemini.status()[0] and (voices := gemini.voices()):
        return voices[0].id
    return voice_id


async def _synthesize(voice_id: str, text: str, style: str | None) -> Synthesis:
    engine, voice = split_voice(voice_id)
    ok, reason = engine.status()
    if not ok:
        raise EngineUnavailable(reason or f"{engine.label} is not available")
    if isinstance(engine, GeminiEngine):
        return await asyncio.to_thread(engine.synthesize, text, voice, style or None)
    return await asyncio.to_thread(engine.synthesize, text, voice)


def _timings(
    synth: Synthesis, words: list[tuple[str, str]]
) -> tuple[list[timing.WordTiming], bool]:
    """Exact (aligned engine timestamps) when possible, else estimated."""
    if synth.tokens:
        aligned = timing.align(synth.tokens, words)
        if aligned is not None:
            return aligned, False
    start, end = timing.voiced_span(synth.samples, synth.sample_rate)
    return timing.estimate(words, start, end), True


def spoken_words(zone: Zone) -> list[tuple[str, str]]:
    return [(w.id, w.text) for w in sorted(zone.words, key=lambda w: w.order_index)]


def spoken_text(zone: Zone) -> str:
    words = spoken_words(zone)
    if words:
        return " ".join(t for _, t in words)
    return "" if zone.kind == ZoneKind.TABLE else zone.text


def is_spoken(zone: Zone) -> bool:
    return zone.behavior == ZoneBehavior.READ_ALOUD and bool(spoken_text(zone).strip())


@dataclass
class RenderResult:
    render: TTSRender
    estimated: bool


async def render_zone(session: AsyncSession, zone_id: str, voice: str | None) -> RenderResult:
    zone = await session.scalar(
        select(Zone).where(Zone.id == zone_id).options(selectinload(Zone.words))
    )
    if zone is None:
        raise LookupError(zone_id)
    text = spoken_text(zone)
    if not text.strip():
        raise EngineUnavailable("This zone has no text to read")
    doc = await session.get(Document, zone.document_id)
    voice_id = await resolve_voice(session, voice, doc.language if doc else "en")
    if doc is not None and doc.translated_from:
        voice_id = fit_language(voice_id, doc.language)
    prefs = await get_prefs(session)
    _apply_engine_prefs(prefs)
    engine_name, _, voice_name = voice_id.partition(":")
    digest = hashlib.sha256(f"{text}\x00{prefs.gemini_style}".encode()).hexdigest()

    cached = await session.scalar(
        select(TTSRender)
        .where(
            TTSRender.zone_id == zone.id,
            TTSRender.text_sha256 == digest,
            TTSRender.engine == engine_name,
            TTSRender.voice == voice_name,
        )
        .options(selectinload(TTSRender.timings))
    )
    if cached and (get_settings().data_dir / cached.audio_path).exists():
        return RenderResult(cached, cached.timings_estimated)

    synth = await _synthesize(
        voice_id, text, prefs.gemini_style if engine_name == "gemini" else None
    )
    timings, estimated = _timings(synth, spoken_words(zone))
    if cached:  # stale file; replace the row
        await session.execute(delete(TTSRender).where(TTSRender.id == cached.id))

    render = TTSRender(
        zone_id=zone.id,
        text_sha256=digest,
        engine=engine_name,
        voice=voice_name,
        lang_code=(doc.language if doc else "en")[:8],
        timings_estimated=estimated,
        speed=1.0,
        audio_path="",
        duration_s=synth.duration,
    )
    session.add(render)
    await session.flush()
    path = get_settings().audio_dir / f"{render.id}.wav"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(audio.to_wav_bytes(synth.samples, synth.sample_rate))
    render.audio_path = str(path.relative_to(get_settings().data_dir))
    for i, t in enumerate(timings):
        session.add(
            WordTiming(
                render_id=render.id,
                word_id=t.word_id,
                order_index=i,
                token=t.token,
                start_ts=round(t.start, 4),
                end_ts=round(t.end, 4),
            )
        )
    await session.commit()
    await session.refresh(render, ["timings"])
    return RenderResult(render, estimated)


async def speak_text(session: AsyncSession, text: str, voice: str | None, language: str) -> dict:
    """Ad-hoc speech (voice preview, dictionary, calculator). Cached on disk by hash."""
    voice_id = await resolve_voice(session, voice, language)
    prefs = await get_prefs(session)
    _apply_engine_prefs(prefs)
    digest = hashlib.sha256(f"{voice_id}\x00{text}".encode()).hexdigest()[:32]
    path = get_settings().audio_dir / "speak" / f"{digest}.wav"
    words = [(None, w) for w in text.split()]
    if path.exists():
        samples, sr = audio.read_wav(path)
        synth = Synthesis(samples=samples, sample_rate=sr)
    else:
        synth = await _synthesize(voice_id, text, None)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(audio.to_wav_bytes(synth.samples, synth.sample_rate))
    timings, estimated = _timings(synth, words)  # type: ignore[arg-type]
    return {
        "key": digest,
        "voice": voice_id,
        "duration_s": synth.duration,
        "estimated": estimated,
        "timings": [
            {"word_id": None, "token": t.token, "start_ts": t.start, "end_ts": t.end}
            for t in timings
        ],
    }


# ------------------------------------------------------------------------------ export


async def export_audio(
    session: AsyncSession,
    document_id: str,
    *,
    fmt: str,
    voice: str | None,
    rate: float,
    pitch: float,
    zone_ids: list[str] | None = None,
    page_range: tuple[int, int] | None = None,
) -> tuple[bytes, str]:
    from app.models import Page

    doc = await session.get(Document, document_id)
    if doc is None:
        raise LookupError(document_id)
    q = (
        select(Zone, Page.page_index)
        .join(Page, Page.id == Zone.page_id)
        .where(Zone.document_id == document_id)
        .order_by(Zone.order_index)
        .options(selectinload(Zone.words))
    )
    if zone_ids:
        q = q.where(Zone.id.in_(zone_ids))
    if page_range:
        q = q.where(Page.page_index >= page_range[0], Page.page_index <= page_range[1])
    rows = (await session.execute(q)).all()
    zones = [(z, p) for z, p in rows if is_spoken(z)]
    if not zones:
        raise EngineUnavailable("Nothing to read in this selection")

    pieces: list[np.ndarray] = []
    chapters: list[audio.Chapter] = []
    sr = 24_000
    t = 0.0
    gap_s = 0.35
    use_headings = any(z.kind == ZoneKind.HEADING and (z.heading_level or 9) <= 2 for z, _ in zones)
    last_page = None
    for z, page_index in zones:
        res = await render_zone(session, z.id, voice)
        samples, sr = audio.read_wav(get_settings().data_dir / res.render.audio_path)
        starts_chapter = (
            z.kind == ZoneKind.HEADING and (z.heading_level or 9) <= 2
            if use_headings
            else page_index != last_page
        )
        if starts_chapter or not chapters:
            if chapters:
                chapters[-1].end = t
            if not use_headings:
                title = f"Page {page_index + 1}"
            elif z.kind == ZoneKind.HEADING:
                title = spoken_text(z)[:120]
            else:  # text before the first heading
                title = doc.title
            chapters.append(audio.Chapter(title=title, start=t, end=t))
        last_page = page_index
        pieces += [samples, np.zeros(int(sr * gap_s), dtype=np.float32)]
        t += len(samples) / sr + gap_s
    chapters[-1].end = t
    merged = audio.pitch_shift(np.concatenate(pieces), pitch)
    factor = audio.pitch_factor(pitch)
    for ch in chapters:
        ch.start /= factor
        ch.end /= factor
    effective_rate = rate / factor

    import tempfile
    from pathlib import Path

    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / f"export.{fmt}"
        await asyncio.to_thread(
            audio.encode,
            merged,
            sr,
            fmt,
            out,
            title=doc.title,
            author=doc.author,
            chapters=chapters if len(chapters) > 1 or fmt != "wav" else None,
            rate=effective_rate,
        )
        data = out.read_bytes()
    safe = "".join(c if c.isalnum() or c in " -_" else "_" for c in doc.title).strip() or "export"
    return data, f"{safe}.{fmt}"

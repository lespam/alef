from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse, Response

from app.api.deps import Session
from app.api.locks import require
from app.api.schemas import ExportIn, SpeakIn, SpeakOut, SynthesizeIn, SynthesizeOut, VoicesOut
from app.config import get_settings
from app.models import TTSRender
from app.services.tts import audio, service
from app.services.tts.base import EngineUnavailable

router = APIRouter(prefix="/tts", tags=["tts"])

MEDIA = {"mp3": "audio/mpeg", "m4b": "audio/mp4", "wav": "audio/wav"}


def _unavailable(exc: EngineUnavailable) -> HTTPException:
    return HTTPException(status_code=503, detail=str(exc))


@router.get("/voices", response_model=VoicesOut)
async def voices(session: Session) -> dict:
    try:
        default = await service.resolve_voice(session, None, "en")
    except EngineUnavailable:
        default = None
    return {
        "engines": service.engine_statuses(),
        "voices": [v.__dict__ for v in service.all_voices()],
        "default_voice": default,
    }


@router.post("/synthesize", response_model=SynthesizeOut, dependencies=[require("tts")])
async def synthesize(body: SynthesizeIn, session: Session) -> dict:
    try:
        res = await service.render_zone(session, body.zone_id, body.voice)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="Zone not found") from exc
    except EngineUnavailable as exc:
        raise _unavailable(exc) from exc
    r = res.render
    return {
        "render_id": r.id,
        "zone_id": r.zone_id,
        "voice": f"{r.engine}:{r.voice}",
        "audio_url": f"/api/tts/audio/{r.id}",
        "duration_s": r.duration_s,
        "estimated": res.estimated,
        "timings": [
            {"word_id": t.word_id, "token": t.token, "start_ts": t.start_ts, "end_ts": t.end_ts}
            for t in r.timings
        ],
    }


def _wav_response(path, pitch: float):
    if abs(pitch) < 1e-3:
        return FileResponse(path, media_type="audio/wav")
    samples, sr = audio.read_wav(path)
    return Response(
        audio.to_wav_bytes(audio.pitch_shift(samples, pitch), sr), media_type="audio/wav"
    )


@router.get("/audio/{render_id}")
async def render_audio(render_id: str, session: Session, pitch: float = Query(0.0, ge=-6, le=6)):
    """Zone audio. ``pitch`` (semitones) resamples; see audio.pitch_shift for playback."""
    r = await session.get(TTSRender, render_id)
    path = get_settings().data_dir / r.audio_path if r else None
    if r is None or path is None or not path.exists():
        raise HTTPException(status_code=404, detail="Audio not found")
    return _wav_response(path, pitch)


@router.post("/speak", response_model=SpeakOut, dependencies=[require("tts")])
async def speak(body: SpeakIn, session: Session) -> dict:
    try:
        out = await service.speak_text(session, body.text, body.voice, body.language)
    except EngineUnavailable as exc:
        raise _unavailable(exc) from exc
    return {**out, "audio_url": f"/api/tts/speak/{out['key']}"}


@router.get("/speak/{key}")
async def speak_audio(key: str, pitch: float = Query(0.0, ge=-6, le=6)):
    if not key.isalnum():
        raise HTTPException(status_code=404, detail="Audio not found")
    path = get_settings().audio_dir / "speak" / f"{key}.wav"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Audio not found")
    return _wav_response(path, pitch)


@router.post("/export", dependencies=[require("tts")])
async def export(body: ExportIn, session: Session) -> Response:
    if body.format != "wav" and not audio.ffmpeg_available():
        raise HTTPException(status_code=503, detail="Install ffmpeg to export MP3 or M4B.")
    try:
        data, filename = await service.export_audio(
            session,
            body.document_id,
            fmt=body.format,
            voice=body.voice,
            rate=body.rate,
            pitch=body.pitch,
            zone_ids=body.zone_ids,
            page_range=body.pages,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="Document not found") from exc
    except EngineUnavailable as exc:
        raise _unavailable(exc) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return Response(
        data,
        media_type=MEDIA[body.format],
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

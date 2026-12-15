import asyncio

from fastapi import APIRouter, HTTPException

from app.api.deps import Session
from app.api.locks import no_active_profile
from app.api.schemas import KeyTestOut, SecretIn, SecretStatus, TTSPrefs
from app.services import secrets
from app.services.tts import gemini_engine, service

router = APIRouter(prefix="/settings", tags=["settings"])


# Only provider API keys are managed here; OAuth secrets belong to their connector.
API_KEYS = sorted(n for n in secrets.KNOWN if n.endswith("_api_key"))


def _known(name: str) -> None:
    if name not in API_KEYS:
        raise HTTPException(status_code=404, detail="Unknown key")


@router.get("/keys", response_model=list[SecretStatus])
async def list_keys() -> list[dict]:
    return [secrets.status(n) for n in API_KEYS]


@router.put("/keys/{name}", response_model=SecretStatus, dependencies=[no_active_profile])
async def put_key(name: str, body: SecretIn) -> dict:
    """Save a key. Gemini keys are verified first; a key Google rejects is not saved.
    If Google can't be reached (offline), the key is saved and verified on first use."""
    _known(name)
    if secrets.status(name)["read_only"]:
        raise HTTPException(status_code=409, detail="This key is set by an environment variable")
    if name == "gemini_api_key":
        ok, message = await asyncio.to_thread(gemini_engine.test_key, body.value.strip())
        if not ok and "rejected" in message:
            raise HTTPException(status_code=422, detail=message)
    secrets.set_secret(name, body.value)
    return secrets.status(name)


@router.delete("/keys/{name}", response_model=SecretStatus, dependencies=[no_active_profile])
async def delete_key(name: str) -> dict:
    _known(name)
    secrets.delete_secret(name)
    return secrets.status(name)


@router.post("/keys/{name}/test", response_model=KeyTestOut)
async def test_key(name: str) -> dict:
    _known(name)
    value, _ = secrets.get_secret(name)
    if not value:
        return {"ok": False, "message": "No key saved"}
    if name != "gemini_api_key":
        return {"ok": True, "message": "Saved (tested when first used)"}
    ok, message = gemini_engine.test_key(value)
    return {"ok": ok, "message": message}


@router.get("/tts", response_model=TTSPrefs)
async def get_tts(session: Session) -> TTSPrefs:
    return TTSPrefs(**(await service.get_prefs(session)).__dict__)


@router.put("/tts", response_model=TTSPrefs, dependencies=[no_active_profile])
async def put_tts(body: TTSPrefs, session: Session) -> TTSPrefs:
    prefs = await service.set_prefs(session, **body.model_dump())
    return TTSPrefs(**prefs.__dict__)

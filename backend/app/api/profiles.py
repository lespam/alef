"""Accommodation / exam profiles (Step 5c). Locks are enforced in app/api/locks.py."""

from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from app.api.deps import Session
from app.api.locks import no_active_profile
from app.api.schemas import ActiveProfile, ProfileIn, ProfileOut, ProfilePatch, UnlockIn
from app.models import AccommodationProfile
from app.services import profiles

router = APIRouter(prefix="/profiles", tags=["profiles"])


def _features(keys: list[str]) -> list[str]:
    unknown = set(keys) - set(profiles.FEATURES)
    if unknown:
        raise HTTPException(
            status_code=422, detail=f"Unknown features: {', '.join(sorted(unknown))}"
        )
    return sorted(set(keys))


async def _get(session, profile_id: str) -> AccommodationProfile:
    p = await session.get(AccommodationProfile, profile_id)
    if p is None:
        raise HTTPException(status_code=404, detail="Profile not found")
    return p


@router.get("", response_model=list[ProfileOut])
async def list_profiles(session: Session) -> list[AccommodationProfile]:
    return list(
        await session.scalars(select(AccommodationProfile).order_by(AccommodationProfile.name))
    )


@router.get("/active", response_model=ActiveProfile)
async def active_profile(session: Session) -> dict:
    p = await profiles.active(session)
    out = {"profile": p, "locked": sorted(profiles.locked(p)), "features": profiles.FEATURES}
    return {**out, **profiles.timing(p)} if p else out


@router.post("", response_model=ProfileOut, status_code=201, dependencies=[no_active_profile])
async def create_profile(body: ProfileIn, session: Session) -> AccommodationProfile:
    if await session.scalar(
        select(AccommodationProfile).where(AccommodationProfile.name == body.name)
    ):
        raise HTTPException(status_code=409, detail="A profile with that name exists")
    p = AccommodationProfile(
        name=body.name,
        password_hash=profiles.hash_password(body.password),
        locked_features=_features(body.locked_features),
        time_limit_minutes=body.time_limit_minutes,
        reader_prefs=body.reader_prefs,
    )
    session.add(p)
    await session.commit()
    return p


@router.patch("/{profile_id}", response_model=ProfileOut, dependencies=[no_active_profile])
async def update_profile(
    profile_id: str, body: ProfilePatch, session: Session
) -> AccommodationProfile:
    p = await _get(session, profile_id)
    if body.name is not None:
        p.name = body.name
    if body.password:
        p.password_hash = profiles.hash_password(body.password)
    if body.locked_features is not None:
        p.locked_features = _features(body.locked_features)
    if body.time_limit_minutes is not None:
        p.time_limit_minutes = body.time_limit_minutes or None
    if body.reader_prefs is not None:
        p.reader_prefs = body.reader_prefs
    await session.commit()
    return p


@router.delete("/{profile_id}", status_code=204, dependencies=[no_active_profile])
async def delete_profile(profile_id: str, session: Session) -> None:
    await session.delete(await _get(session, profile_id))
    await session.commit()


@router.post(
    "/{profile_id}/activate", response_model=ActiveProfile, dependencies=[no_active_profile]
)
async def activate(profile_id: str, session: Session) -> dict:
    p = await _get(session, profile_id)
    p.is_active = True
    p.activated_at = datetime.now(UTC)
    await session.commit()
    return await active_profile(session)


@router.post("/deactivate", response_model=ActiveProfile)
async def deactivate(body: UnlockIn, session: Session) -> dict:
    p = await profiles.active(session)
    if p is None:
        return await active_profile(session)
    try:
        ok = profiles.check_unlock(p, body.password)
    except profiles.TooManyTries as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    if not ok:
        raise HTTPException(status_code=403, detail="Wrong password")
    p.is_active = False
    p.activated_at = None
    await session.commit()
    return await active_profile(session)

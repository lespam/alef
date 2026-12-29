"""FastAPI dependencies that enforce the active accommodation profile server-side."""

from fastapi import Depends, HTTPException

from app.api.deps import Session
from app.services import profiles


def require(feature: str):
    async def check(session: Session) -> None:
        p = await profiles.active(session)
        if feature in profiles.locked(p):
            label = profiles.FEATURES[feature]
            raise HTTPException(status_code=403, detail=f"{label} is locked by “{p.name}”.")

    return Depends(check)


async def _no_profile(session: Session) -> None:
    p = await profiles.active(session)
    if p is not None:
        raise HTTPException(status_code=403, detail=f"Settings are locked by “{p.name}”.")


no_active_profile = Depends(_no_profile)

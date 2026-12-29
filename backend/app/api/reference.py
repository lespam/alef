import asyncio

from fastapi import APIRouter, Query

from app.api.schemas import CalcIn, CalcOut, LookupOut, ReferenceStatus
from app.services import calculator, reference

router = APIRouter(tags=["reference"])


@router.get("/reference/status", response_model=ReferenceStatus)
async def reference_status() -> dict:
    return await asyncio.to_thread(reference.status)


@router.get("/reference/lookup", response_model=LookupOut)
async def lookup(
    term: str = Query(min_length=1, max_length=256),
    language: str = "en",
    context: str = Query("", max_length=2000),
    translate_to: str = "",
    cloud: bool = True,
) -> dict:
    return await asyncio.to_thread(reference.lookup, term, language, context, translate_to, cloud)


@router.post("/calculator/evaluate", response_model=CalcOut)
async def evaluate(body: CalcIn) -> dict:
    return calculator.calculate(body.expression, body.language)

"""Application health and readiness endpoints.

The basic health endpoints report application availability only. The
readiness endpoint performs a real database connectivity check and never
exposes connection strings, passwords or other sensitive configuration.
"""

from fastapi import APIRouter, HTTPException
from starlette.concurrency import run_in_threadpool

from app.core.config import get_settings
from app.core.logging import get_logger
from app.db.session import check_database_connection
from app.schemas.health import HealthResponse, ReadinessResponse

logger = get_logger(__name__)

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse, summary="Application health check")
async def get_health() -> HealthResponse:
    settings = get_settings()
    return HealthResponse(
        status="ok",
        application=settings.APP_NAME,
        version=settings.APP_VERSION,
        environment=settings.ENVIRONMENT,
    )


@router.get(
    "/health/ready",
    response_model=ReadinessResponse,
    summary="Application and database readiness check",
)
async def get_readiness() -> ReadinessResponse:
    settings = get_settings()
    if not await run_in_threadpool(check_database_connection):
        logger.warning("Readiness check failed: database is not reachable")
        raise HTTPException(status_code=503, detail="Database unavailable")
    return ReadinessResponse(
        status="ok",
        application=settings.APP_NAME,
        version=settings.APP_VERSION,
        environment=settings.ENVIRONMENT,
        database="ok",
    )

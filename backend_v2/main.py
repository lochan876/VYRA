"""VYRA Backend V2 application entry point."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.api.health import router as health_router
from app.api.router import api_router
from app.core.config import get_settings
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging, get_logger
from app.db.session import dispose_engine

logger = get_logger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    logger.info(
        "Application startup complete: %s %s (environment=%s)",
        settings.APP_NAME,
        settings.APP_VERSION,
        settings.ENVIRONMENT,
    )
    yield
    dispose_engine()
    logger.info("Application shutdown complete")


def create_app() -> FastAPI:
    """Build and configure the FastAPI application."""
    settings = get_settings()
    configure_logging(settings.LOG_LEVEL, json_format=settings.ENVIRONMENT == "production")

    application = FastAPI(
        title=settings.APP_NAME,
        version=settings.APP_VERSION,
        description="VYRA Backend V2: medical document intelligence platform API.",
        lifespan=lifespan,
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
    )

    application.include_router(api_router, prefix=settings.API_V1_PREFIX)
    # Root-level availability endpoint, independent of the versioned API.
    application.include_router(health_router)

    # Phase 3 Agentic Web publication: serve the generated static artifacts
    # (agent-manifest.json, network JSON, links, discovery files) from
    # agentic_web/public so they are retrievable over local HTTP. The mount
    # is added after the API routes, so API paths keep precedence. Regenerate
    # the artifacts with agentic_web/tools/build_publication.py; do not edit
    # the generated files by hand.
    publication_dir = Path(__file__).resolve().parent / "agentic_web" / "public"
    if publication_dir.is_dir():
        application.mount("/", StaticFiles(directory=publication_dir, html=False))

    register_exception_handlers(application)

    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Accept"],
        max_age=600,
    )

    return application


app = create_app()

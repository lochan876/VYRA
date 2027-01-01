"""Centralized API router.

Feature routers (authentication, documents, processing, reports and related
modules) are registered here as those modules are implemented.
"""

from fastapi import APIRouter

from app.api import documents, health

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(documents.router)

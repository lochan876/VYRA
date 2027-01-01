"""Centralized application configuration.

All settings are read from environment variables, optionally backed by a local
``.env`` file. Development defaults are intentionally safe: no credentials are
embedded and secret configuration is never exposed through API responses.
"""

import json
from functools import lru_cache
from typing import Annotated, Any, Literal, Self

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

Environment = Literal["development", "testing", "production"]
LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]

_DEFAULT_CORS_ORIGINS = ["http://localhost:3000", "http://localhost:5173"]


class Settings(BaseSettings):
    """Application settings loaded from environment variables and ``.env``."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    APP_NAME: str = Field(default="VYRA API", min_length=1)
    APP_VERSION: str = Field(default="2.0.0", min_length=1)
    ENVIRONMENT: Environment = "development"
    DEBUG: bool = False
    API_V1_PREFIX: str = "/api/v1"
    DATABASE_URL: str = "postgresql+psycopg://vyra_app@localhost:5432/vyra_db"
    DB_POOL_SIZE: int = Field(default=5, ge=1)
    DB_MAX_OVERFLOW: int = Field(default=10, ge=0)
    DB_POOL_TIMEOUT: int = Field(default=30, ge=1)
    DB_POOL_RECYCLE: int = Field(default=1800, ge=1)
    LOG_LEVEL: LogLevel = "INFO"
    CORS_ORIGINS: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: list(_DEFAULT_CORS_ORIGINS)
    )

    # Phase 10 document processing: upload bound and local storage root.
    # File bytes are stored under DOCUMENT_STORAGE_DIR (never in the
    # database); only metadata, integrity digests and extracted text are
    # persisted. The accepted type is fixed to PDF in the service layer.
    MAX_DOCUMENT_BYTES: int = Field(default=10 * 1024 * 1024, ge=1)
    DOCUMENT_STORAGE_DIR: str = Field(default="var/document-storage", min_length=1)
    # Extraction resource bounds (audit F-04): compressed size alone does
    # not bound decompression work, so page count and extracted text
    # length are capped independently; violations reject before storage.
    MAX_DOCUMENT_PAGES: int = Field(default=500, ge=1)
    MAX_EXTRACTED_TEXT_CHARS: int = Field(default=1_000_000, ge=1)
    # Audit F-01: the document API has no authentication yet and is
    # restricted to loopback clients by default. This flag exists only so
    # a future authenticated deployment can lift the restriction
    # deliberately; it must never be enabled for an unauthenticated
    # network-exposed deployment.
    DOCUMENT_API_ALLOW_REMOTE: bool = False

    @field_validator("ENVIRONMENT", mode="before")
    @classmethod
    def normalize_environment(cls, value: Any) -> Any:
        return value.lower() if isinstance(value, str) else value

    @field_validator("LOG_LEVEL", mode="before")
    @classmethod
    def normalize_log_level(cls, value: Any) -> Any:
        return value.upper() if isinstance(value, str) else value

    @field_validator("API_V1_PREFIX")
    @classmethod
    def validate_api_prefix(cls, value: str) -> str:
        if not value.startswith("/") or value.endswith("/"):
            raise ValueError("API_V1_PREFIX must start with '/' and must not end with '/'")
        return value

    @field_validator("DATABASE_URL")
    @classmethod
    def validate_database_url(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("DATABASE_URL must not be empty")
        if not (value.startswith("postgresql://") or value.startswith("postgresql+")):
            raise ValueError("DATABASE_URL must be a PostgreSQL URL (postgresql:// or postgresql+driver://)")
        return value

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def parse_cors_origins(cls, value: Any) -> Any:
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return []
            if text.startswith("["):
                parsed = json.loads(text)
                if not isinstance(parsed, list):
                    raise ValueError("CORS_ORIGINS must be a list of origins")
                return parsed
            return [item.strip() for item in text.split(",") if item.strip()]
        return value

    @field_validator("CORS_ORIGINS")
    @classmethod
    def validate_cors_origins(cls, value: list[str]) -> list[str]:
        for origin in value:
            if origin == "*":
                raise ValueError(
                    "wildcard origins are not allowed in CORS_ORIGINS; list explicit frontend origins"
                )
            if not (origin.startswith("http://") or origin.startswith("https://")):
                raise ValueError(f"invalid CORS origin: {origin!r}")
        return value

    @model_validator(mode="after")
    def validate_production_safety(self) -> Self:
        if self.ENVIRONMENT == "production" and self.DEBUG:
            raise ValueError("DEBUG must be disabled when ENVIRONMENT is 'production'")
        return self


@lru_cache
def get_settings() -> Settings:
    """Return the cached application settings instance."""
    return Settings()

"""Tests for database configuration and engine creation."""

import pytest
from pydantic import ValidationError
from sqlalchemy.engine import make_url

from app.core.config import Settings, get_settings
from app.db.session import _build_engine


def test_database_defaults_applied() -> None:
    settings = Settings(_env_file=None)
    assert settings.DATABASE_URL.startswith("postgresql")
    assert settings.DB_POOL_SIZE == 5
    assert settings.DB_MAX_OVERFLOW == 10
    assert settings.DB_POOL_TIMEOUT == 30
    assert settings.DB_POOL_RECYCLE == 1800


def test_database_environment_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg://app@db-host:5432/vyra_db")
    monkeypatch.setenv("DB_POOL_SIZE", "3")
    monkeypatch.setenv("DB_MAX_OVERFLOW", "7")
    monkeypatch.setenv("DB_POOL_TIMEOUT", "15")
    monkeypatch.setenv("DB_POOL_RECYCLE", "600")

    settings = Settings(_env_file=None)
    assert settings.DATABASE_URL == "postgresql+psycopg://app@db-host:5432/vyra_db"
    assert settings.DB_POOL_SIZE == 3
    assert settings.DB_MAX_OVERFLOW == 7
    assert settings.DB_POOL_TIMEOUT == 15
    assert settings.DB_POOL_RECYCLE == 600


def test_invalid_pool_values_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DB_POOL_SIZE", "0")
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_negative_overflow_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DB_MAX_OVERFLOW", "-1")
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_invalid_pool_timeout_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DB_POOL_TIMEOUT", "not-a-number")
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_build_engine_honors_pool_settings() -> None:
    settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql+psycopg://user:secret@localhost:5432/vyra_db",
        DB_POOL_SIZE=3,
        DB_MAX_OVERFLOW=6,
        DB_POOL_TIMEOUT=11,
        DB_POOL_RECYCLE=900,
    )
    engine = _build_engine(settings)
    try:
        assert engine.url.database == "vyra_db"
        assert engine.url.username == "user"
        # str(URL) masks credentials; the password is only available internally.
        assert "secret" not in str(engine.url)
        assert engine.url.password == "secret"
        assert engine.pool.size() == 3
        assert engine.dialect.name == "postgresql"
    finally:
        engine.dispose()


def test_get_settings_remains_cached() -> None:
    get_settings.cache_clear()
    first = get_settings()
    second = get_settings()
    assert first is second


def test_default_database_url_uses_vyra_app_without_password() -> None:
    settings = Settings(_env_file=None)
    assert settings.DATABASE_URL == (
        "postgresql+psycopg://vyra_app@localhost:5432/vyra_db"
    )
    url = make_url(settings.DATABASE_URL)
    assert url.database == "vyra_db"
    assert url.username == "vyra_app"
    assert url.password is None

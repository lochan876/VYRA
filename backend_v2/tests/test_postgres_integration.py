"""PostgreSQL integration tests (opt-in) and their database safety guards.

Set VYRA_TEST_DATABASE_URL to run the integration tests. The URL must point
at a database explicitly named ``vyra_db_test`` — every other database name
is refused, and the Alembic upgrade/downgrade steps re-check this rule right
before they run, so the tests (and their migrations) can never touch a
development or production database by accident.

PowerShell:

    $env:VYRA_TEST_DATABASE_URL = "postgresql+psycopg://vyra_app:your_password_here@localhost:5432/vyra_db_test"
    python -m pytest tests/test_postgres_integration.py -v

The safety-guard tests in this module run in the normal unit suite (no
PostgreSQL required) and verify the refusal behaviour.
"""

import os
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, delete, inspect, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session
from fastapi.testclient import TestClient

from app.db import session as db_session_module
from app.core.config import get_settings
from app.db.session import check_database_connection
from app.models import (
    Conversation,
    Finding,
    MedicalDocument,
    MedicalReport,
    Message,
    User,
)
from main import app

PROJECT_ROOT = Path(__file__).resolve().parents[1]

#: The one database name integration tests are allowed to use.
TEST_DATABASE_NAME = "vyra_db_test"

TEST_DATABASE_URL = os.environ.get("VYRA_TEST_DATABASE_URL")

requires_pg = pytest.mark.skipif(
    TEST_DATABASE_URL is None,
    reason="VYRA_TEST_DATABASE_URL is not set; PostgreSQL integration tests are opt-in",
)


class UnsafeDatabaseError(ValueError):
    """A target was refused because it is not the dedicated test database."""


def require_test_database(url_string: str) -> str:
    """Return ``url_string`` only if it targets the vyra_db_test database.

    Refuses every other database name (and non-PostgreSQL URLs), so
    integration tests and their Alembic migrations can never run against a
    development or production database by accident.
    """
    if not url_string:
        raise UnsafeDatabaseError(
            "refusing to run without a test database URL; VYRA_TEST_DATABASE_URL "
            f"must name a database explicitly called {TEST_DATABASE_NAME!r}"
        )
    url = make_url(url_string)
    if not url.drivername.startswith("postgresql"):
        raise UnsafeDatabaseError(
            f"refusing non-PostgreSQL URL ({url.drivername}); integration tests "
            f"need a PostgreSQL database explicitly named {TEST_DATABASE_NAME!r}"
        )
    if url.database != TEST_DATABASE_NAME:
        raise UnsafeDatabaseError(
            f"refusing database {url.database!r}: integration tests and their "
            f"migrations run only against a database explicitly named "
            f"{TEST_DATABASE_NAME!r}"
        )
    return url_string


def _checked_url() -> str:
    """Validate the currently configured VYRA_TEST_DATABASE_URL."""
    return require_test_database(os.environ.get("VYRA_TEST_DATABASE_URL") or "")


def upgrade_test_database(config: Config) -> None:
    """Run ``alembic upgrade head``, refusing any non-test database first."""
    require_test_database(config.get_main_option("vyra_db_url", None) or "")
    command.upgrade(config, "head")


def downgrade_test_database(config: Config) -> None:
    """Run ``alembic downgrade base``, refusing any non-test database first.

    This is the only downgrade path the integration tests use, so an Alembic
    downgrade can never execute against a development or production database.
    """
    require_test_database(config.get_main_option("vyra_db_url", None) or "")
    command.downgrade(config, "base")


def _pinned_config(url: str) -> Config:
    """Alembic config pinned to one explicit database URL via ``vyra_db_url``.

    ``migrations/env.py`` prefers this option over application settings, so
    migrations cannot fall back to the configured ``DATABASE_URL``. The
    ``%``-escaping is the standard Alembic recipe for literal percent signs.
    """
    config = Config(str(PROJECT_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(PROJECT_ROOT / "migrations"))
    config.set_main_option("vyra_db_url", url.replace("%", "%%"))
    return config


@pytest.fixture
def pg_engine():
    url = _checked_url()
    engine = create_engine(url, pool_pre_ping=True)
    yield engine
    engine.dispose()


@pytest.fixture
def migrated_engine(pg_engine, monkeypatch):
    url = _checked_url()
    # Pin Alembic to the validated test database and point application
    # settings there too, so both paths lead to vyra_db_test only.
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    config = _pinned_config(url)
    upgrade_test_database(config)
    yield pg_engine
    downgrade_test_database(config)


@requires_pg
def test_postgres_connectivity(pg_engine) -> None:
    assert check_database_connection(pg_engine) is True


@requires_pg
def test_postgres_migrations_and_models(migrated_engine) -> None:
    with Session(migrated_engine) as session:
        user = User(email="integration@example.com", display_name="Integration")
        session.add(user)
        session.flush()
        document = MedicalDocument(
            user_id=user.id,
            original_filename="xray.pdf",
            storage_reference="documents/xray.pdf",
            mime_type="application/pdf",
            file_size=4096,
        )
        session.add(document)
        session.flush()
        report = MedicalReport(document_id=document.id, title="Chest X-Ray")
        session.add(report)
        session.flush()
        session.add(
            Finding(
                report_id=report.id,
                title="Opacity",
                description="Small opacity",
                category="radiology",
                severity="mild",
            )
        )
        conversation = Conversation(
            user_id=user.id, report_id=report.id, title="Chat"
        )
        session.add(conversation)
        session.flush()
        session.add(
            Message(conversation_id=conversation.id, role="user", content="Hi")
        )
        session.commit()

        assert user.documents[0].reports[0].findings[0].title == "Opacity"
        assert conversation.report_id == report.id

        # Database-level cascade: raw delete of the user removes owned rows.
        session.execute(delete(User).where(User.id == user.id))
        session.commit()
        assert session.scalars(select(MedicalDocument)).all() == []
        assert session.scalars(select(MedicalReport)).all() == []
        assert session.scalars(select(Finding)).all() == []
        assert session.scalars(select(Conversation)).all() == []
        assert session.scalars(select(Message)).all() == []


@requires_pg
def test_postgres_report_delete_sets_conversation_link_null(migrated_engine) -> None:
    with Session(migrated_engine) as session:
        user = User(email="integration2@example.com", display_name="Integration2")
        session.add(user)
        session.flush()
        document = MedicalDocument(
            user_id=user.id,
            original_filename="lab.pdf",
            storage_reference="documents/lab.pdf",
            mime_type="application/pdf",
            file_size=100,
        )
        session.add(document)
        session.flush()
        report = MedicalReport(document_id=document.id, title="Lab Panel")
        session.add(report)
        session.flush()
        conversation = Conversation(
            user_id=user.id, report_id=report.id, title="Questions"
        )
        session.add(conversation)
        session.commit()

        session.execute(delete(MedicalReport).where(MedicalReport.id == report.id))
        session.commit()
        refreshed = session.get(Conversation, conversation.id)
        assert refreshed is not None
        assert refreshed.report_id is None


@requires_pg
def test_postgres_readiness_endpoint(migrated_engine, monkeypatch) -> None:
    monkeypatch.setattr(db_session_module, "_engine", migrated_engine)
    monkeypatch.setattr(db_session_module, "_session_factory", None)
    response = TestClient(app).get("/api/v1/health/ready")
    assert response.status_code == 200
    assert response.json()["database"] == "ok"


@requires_pg
def test_postgres_schema_tables(migrated_engine) -> None:
    tables = set(inspect(migrated_engine).get_table_names())
    assert {
        "users",
        "medical_documents",
        "medical_reports",
        "findings",
        "conversations",
        "messages",
        "alembic_version",
    } <= tables


# ---------------------------------------------------------------------------
# Safety-guard tests: always run, no PostgreSQL required. They verify that
# only the dedicated vyra_db_test database is accepted and that the Alembic
# migration helpers refuse every other target without touching it.
# ---------------------------------------------------------------------------


def _make_url(database: str) -> str:
    return f"postgresql+psycopg://vyra_app:your_password_here@localhost:5432/{database}"


def _sqlite_config(tmp_path: Path, name: str = "production.db") -> Config:
    return _pinned_config(f"sqlite:///{tmp_path / name}")


@pytest.mark.parametrize(
    "url_string",
    [
        _make_url(TEST_DATABASE_NAME),
        _make_url(TEST_DATABASE_NAME) + "?sslmode=require",
        "postgresql://vyra_app:your_password_here@localhost:5432/vyra_db_test",
        "postgresql+psycopg://vyra_app:p%40ss@localhost:5432/vyra_db_test",
    ],
)
def test_require_test_database_accepts_explicit_vyra_db_test(url_string: str) -> None:
    assert require_test_database(url_string) == url_string


@pytest.mark.parametrize(
    "database",
    ["vyra_db", "postgres", "template0", "template1"],
)
def test_require_test_database_refuses_dev_and_admin_databases(database: str) -> None:
    with pytest.raises(UnsafeDatabaseError):
        require_test_database(_make_url(database))


@pytest.mark.parametrize(
    "database",
    [
        "vyra_db_test2",
        "my_vyra_db_test",
        "VYRA_DB_TEST",
        "vyra_db_test_backup",
        "vyra_db_test/../vyra_db",
    ],
)
def test_require_test_database_refuses_other_database_names(database: str) -> None:
    with pytest.raises(UnsafeDatabaseError):
        require_test_database(_make_url(database))


@pytest.mark.parametrize(
    "url_string",
    [
        "postgresql+psycopg://vyra_app:your_password_here@localhost:5432",
        "postgresql+psycopg://vyra_app:your_password_here@localhost:5432/",
    ],
)
def test_require_test_database_refuses_missing_database_name(url_string: str) -> None:
    with pytest.raises(UnsafeDatabaseError):
        require_test_database(url_string)


def test_require_test_database_refuses_empty_url() -> None:
    with pytest.raises(UnsafeDatabaseError):
        require_test_database("")


@pytest.mark.parametrize(
    "url_string",
    [
        "sqlite:///vyra_db_test",
        "sqlite://",
        "mysql+pymysql://vyra_app:your_password_here@localhost:3306/vyra_db_test",
    ],
)
def test_require_test_database_refuses_non_postgresql_urls(url_string: str) -> None:
    with pytest.raises(UnsafeDatabaseError):
        require_test_database(url_string)


def test_checked_url_accepts_vyra_db_test_from_environment(monkeypatch) -> None:
    monkeypatch.setenv("VYRA_TEST_DATABASE_URL", _make_url(TEST_DATABASE_NAME))
    assert _checked_url() == _make_url(TEST_DATABASE_NAME)


@pytest.mark.parametrize(
    "database", ["vyra_db", "postgres", "vyra_db_test2"]
)
def test_checked_url_refuses_wrong_database_from_environment(
    monkeypatch, database: str
) -> None:
    monkeypatch.setenv("VYRA_TEST_DATABASE_URL", _make_url(database))
    with pytest.raises(UnsafeDatabaseError):
        _checked_url()


def test_checked_url_refuses_missing_environment_variable(monkeypatch) -> None:
    monkeypatch.delenv("VYRA_TEST_DATABASE_URL", raising=False)
    with pytest.raises(UnsafeDatabaseError):
        _checked_url()


def test_upgrade_refuses_non_test_database_and_never_creates_schema(tmp_path) -> None:
    config = _sqlite_config(tmp_path)
    with pytest.raises(UnsafeDatabaseError):
        upgrade_test_database(config)
    engine = create_engine(config.get_main_option("vyra_db_url", None))
    try:
        assert inspect(engine).get_table_names() == []
    finally:
        engine.dispose()


def test_downgrade_refuses_non_test_database_and_leaves_schema_intact(tmp_path) -> None:
    config = _sqlite_config(tmp_path)
    # Legitimate setup on a disposable SQLite file: build a schema to protect.
    command.upgrade(config, "head")
    engine = create_engine(config.get_main_option("vyra_db_url", None))
    try:
        before = set(inspect(engine).get_table_names())
    finally:
        engine.dispose()
    assert "users" in before

    with pytest.raises(UnsafeDatabaseError):
        downgrade_test_database(config)

    engine = create_engine(config.get_main_option("vyra_db_url", None))
    try:
        assert set(inspect(engine).get_table_names()) == before
    finally:
        engine.dispose()


def test_migrate_helpers_refuse_development_postgres_url() -> None:
    config = _pinned_config(_make_url("vyra_db"))
    with pytest.raises(UnsafeDatabaseError):
        upgrade_test_database(config)
    with pytest.raises(UnsafeDatabaseError):
        downgrade_test_database(config)

"""Tests for engine lifecycle, session management and the database dependency."""

from collections.abc import Iterator

import pytest
from sqlalchemy import Engine, create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.db.session import (
    check_database_connection,
    dispose_engine,
    get_db,
    get_engine,
    get_session_factory,
)
from app.models import User


class RecordingSession(Session):
    closed = False

    def close(self) -> None:
        self.closed = True
        super().close()


def _email(suffix: str) -> str:
    return f"{suffix}@example.com"


def test_get_db_yields_and_closes_session(
    sqlite_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        "app.db.session._session_factory",
        sessionmaker(bind=sqlite_engine, class_=RecordingSession, expire_on_commit=False),
    )
    generator = get_db()
    session = next(generator)
    assert isinstance(session, RecordingSession)
    assert session.closed is False
    generator.close()
    assert session.closed is True


def test_get_db_rolls_back_on_error(
    sqlite_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        "app.db.session._session_factory",
        sessionmaker(bind=sqlite_engine, class_=RecordingSession, expire_on_commit=False),
    )
    generator = get_db()
    session = next(generator)
    session.add(User(email=_email("rollback"), display_name="Rollback"))
    with pytest.raises(RuntimeError):
        generator.throw(RuntimeError("request failed"))
    assert session.closed is True

    verification = Session(sqlite_engine)
    try:
        assert verification.scalars(select(User)).all() == []
    finally:
        verification.close()


def test_get_db_persists_explicitly_committed_work(
    sqlite_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        "app.db.session._session_factory",
        sessionmaker(bind=sqlite_engine, class_=RecordingSession, expire_on_commit=False),
    )
    generator = get_db()
    session = next(generator)
    session.add(User(email=_email("committed"), display_name="Committed"))
    session.commit()
    next(generator, None)

    verification = Session(sqlite_engine)
    try:
        users = verification.scalars(select(User)).all()
        assert [user.email for user in users] == [_email("committed")]
    finally:
        verification.close()


def test_uncommitted_work_is_discarded_on_close(
    sqlite_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        "app.db.session._session_factory",
        sessionmaker(bind=sqlite_engine, class_=RecordingSession, expire_on_commit=False),
    )
    generator = get_db()
    session = next(generator)
    session.add(User(email=_email("uncommitted"), display_name="Uncommitted"))
    next(generator, None)

    verification = Session(sqlite_engine)
    try:
        assert verification.scalars(select(User)).all() == []
    finally:
        verification.close()


def test_get_engine_is_lazy_and_reused() -> None:
    dispose_engine()
    try:
        first = get_engine()
        second = get_engine()
        assert first is second
        assert get_session_factory().kw["bind"] is first
    finally:
        dispose_engine()


def test_dispose_engine_clears_cached_state() -> None:
    dispose_engine()
    engine = get_engine()
    dispose_engine()
    assert get_engine() is not engine


def test_check_database_connection_succeeds(sqlite_engine: Engine) -> None:
    assert check_database_connection(sqlite_engine) is True


def test_check_database_connection_reports_failure() -> None:
    unreachable = create_engine(
        "postgresql+psycopg://nobody:wrong@127.0.0.1:1/none",
        connect_args={"connect_timeout": 2},
    )
    try:
        assert check_database_connection(unreachable) is False
    finally:
        unreachable.dispose()

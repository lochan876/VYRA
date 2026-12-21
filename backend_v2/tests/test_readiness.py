"""Tests for the database readiness endpoint."""

from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine

from app.api import health as health_module
from app.db import session as db_session_module
from main import app


def test_readiness_ok_when_database_reachable(monkeypatch) -> None:
    monkeypatch.setattr(health_module, "check_database_connection", lambda: True)
    response = TestClient(app).get("/api/v1/health/ready")
    assert response.status_code == 200
    body = response.json()
    assert body == {
        "status": "ok",
        "application": "VYRA API",
        "version": "2.0.0",
        "environment": "development",
        "database": "ok",
    }


def test_readiness_fails_when_database_unavailable(monkeypatch) -> None:
    monkeypatch.setattr(health_module, "check_database_connection", lambda: False)
    response = TestClient(app).get("/api/v1/health/ready")
    assert response.status_code == 503
    body = response.json()
    assert body["error"]["code"] == "SERVICE_UNAVAILABLE"
    assert body["error"]["message"] == "Database unavailable"


def test_readiness_end_to_end_with_real_engine(
    sqlite_engine: Engine, monkeypatch
) -> None:
    monkeypatch.setattr(db_session_module, "_engine", sqlite_engine)
    monkeypatch.setattr(db_session_module, "_session_factory", None)
    response = TestClient(app).get("/api/v1/health/ready")
    assert response.status_code == 200
    assert response.json()["database"] == "ok"


def test_readiness_end_to_end_with_unreachable_database(monkeypatch) -> None:
    unreachable = create_engine(
        "postgresql+psycopg://nobody:wrong@127.0.0.1:1/none",
        connect_args={"connect_timeout": 2},
    )
    try:
        monkeypatch.setattr(db_session_module, "_engine", unreachable)
        monkeypatch.setattr(db_session_module, "_session_factory", None)
        response = TestClient(app).get("/api/v1/health/ready")
        assert response.status_code == 503
    finally:
        unreachable.dispose()


def test_readiness_never_exposes_connection_details(monkeypatch) -> None:
    monkeypatch.setattr(health_module, "check_database_connection", lambda: False)
    response = TestClient(app).get("/api/v1/health/ready")
    text = response.text.lower()
    assert "postgresql" not in text
    assert "password" not in text
    assert "://" not in text


def test_basic_health_remains_independent_of_database(monkeypatch) -> None:
    monkeypatch.setattr(health_module, "check_database_connection", lambda: False)
    response = TestClient(app).get("/api/v1/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_root_readiness_route_available(monkeypatch) -> None:
    monkeypatch.setattr(health_module, "check_database_connection", lambda: True)
    response = TestClient(app).get("/health/ready")
    assert response.status_code == 200

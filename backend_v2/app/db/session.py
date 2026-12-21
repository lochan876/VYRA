"""SQLAlchemy engine, session factory and request-scoped database dependency.

The engine is created lazily on first use so the application starts without a
running PostgreSQL server. Callers must commit their work explicitly; the
request-scoped session rolls back on errors and is always closed afterwards.
"""

from collections.abc import Generator

from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings, get_settings
from app.core.logging import get_logger

logger = get_logger(__name__)

_engine: Engine | None = None
_session_factory: sessionmaker[Session] | None = None


def _build_engine(settings: Settings) -> Engine:
    return create_engine(
        settings.DATABASE_URL,
        pool_pre_ping=True,
        pool_size=settings.DB_POOL_SIZE,
        max_overflow=settings.DB_MAX_OVERFLOW,
        pool_timeout=settings.DB_POOL_TIMEOUT,
        pool_recycle=settings.DB_POOL_RECYCLE,
        future=True,
    )


def get_engine() -> Engine:
    """Return the application engine, creating it on first use."""
    global _engine
    if _engine is None:
        _engine = _build_engine(get_settings())
    return _engine


def get_session_factory() -> sessionmaker[Session]:
    """Return the session factory bound to the application engine."""
    global _session_factory
    if _session_factory is None:
        _session_factory = sessionmaker(
            bind=get_engine(), class_=Session, expire_on_commit=False
        )
    return _session_factory


def get_db() -> Generator[Session, None, None]:
    """Provide a request-scoped database session.

    Rolls the transaction back if the request fails and always closes the
    session. Committing is explicit and done by the caller on success.
    """
    session = get_session_factory()()
    try:
        yield session
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def check_database_connection(engine: Engine | None = None) -> bool:
    """Return True when the database answers a trivial query."""
    target = engine if engine is not None else get_engine()
    try:
        with target.connect() as connection:
            connection.execute(text("SELECT 1"))
        return True
    except Exception as exc:
        logger.warning(
            "Database connectivity check failed (%s)", type(exc).__name__
        )
        return False


def dispose_engine() -> None:
    """Dispose the engine and clear cached state (shutdown and tests)."""
    global _engine, _session_factory
    if _engine is not None:
        _engine.dispose()
    _engine = None
    _session_factory = None

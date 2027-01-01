# VYRA Backend V2

Medical document intelligence platform API built with FastAPI, SQLAlchemy 2.x
and PostgreSQL. This README covers local development on Windows, database
setup, migrations, testing and deployment preparation.

## Requirements

- Python 3.12 or newer
- PostgreSQL 18 (any recent PostgreSQL 12+ works; the schema uses only
  standard, version-stable SQL types)

## 1. PostgreSQL 18 installation on Windows

1. Download the installer from https://www.postgresql.org/download/windows/
   (EDB "Installers" option, version 18.x).
2. Run it and note the password you set for the `postgres` administrator
   account.
3. Keep the default port **5432** unless you have a reason to change it.
4. Finish the installation (the Stack Builder step is optional and can be
   skipped).

Verify the server is running: open "Services" in Windows and check that
`postgresql-x64-18` is Running, or run:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -c "SELECT version();"
```

## 2. Creating the vyra_db database

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres
```

```sql
CREATE DATABASE vyra_db;
\q
```

## 3. Creating the restricted application database user

Never run the application against the `postgres` administrator account in
production. Create a dedicated role that owns only this application's schema:

```sql
CREATE ROLE vyra_app LOGIN PASSWORD 'choose_a_strong_password';
GRANT CONNECT ON DATABASE vyra_db TO vyra_app;
\c vyra_db
GRANT USAGE, CREATE ON SCHEMA public TO vyra_app;
```

Notes:

- `CREATE` on the schema is needed so Alembic can create tables when you run
  migrations as this user. If you prefer stricter production rights, run
  migrations as a separate migration role and grant the application role only
  `SELECT, INSERT, UPDATE, DELETE` afterwards:

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO vyra_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO vyra_app;
```

## 4. Environment configuration

```powershell
cd backend_v2
copy .env.example .env
```

Edit `.env`:

```env
DATABASE_URL=postgresql+psycopg://vyra_app:choose_a_strong_password@localhost:5432/vyra_db
```

All settings are read from environment variables (an optional `.env` file is
supported for local development):

| Variable | Purpose | Default |
|---|---|---|
| `APP_NAME` | Application name | `VYRA API` |
| `APP_VERSION` | Application version | `2.0.0` |
| `ENVIRONMENT` | `development`, `testing` or `production` | `development` |
| `DEBUG` | Debug mode (must be off in production) | `false` |
| `API_V1_PREFIX` | Versioned API prefix | `/api/v1` |
| `DATABASE_URL` | PostgreSQL connection URL | `postgresql+psycopg://vyra_app@localhost:5432/vyra_db` |
| `DB_POOL_SIZE` | SQLAlchemy pool size | `5` |
| `DB_MAX_OVERFLOW` | Extra connections above pool size | `10` |
| `DB_POOL_TIMEOUT` | Seconds to wait for a connection | `30` |
| `DB_POOL_RECYCLE` | Seconds after which connections are recycled | `1800` |
| `LOG_LEVEL` | `DEBUG`/`INFO`/`WARNING`/`ERROR`/`CRITICAL` | `INFO` |
| `CORS_ORIGINS` | Allowed frontend origins (comma-separated or JSON) | localhost:3000, localhost:5173 |

Never commit a real `.env` file or real credentials.

## 5. Running the backend

```powershell
cd backend_v2
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
uvicorn main:app --reload
```

- Swagger UI: http://127.0.0.1:8000/docs
- ReDoc: http://127.0.0.1:8000/redoc
- Health: `GET /health` and `GET /api/v1/health` (application only)
- Readiness: `GET /api/v1/health/ready` (includes a real database check)

The application starts even when PostgreSQL is down; only the readiness
endpoint reports failure. Tables are never created automatically at startup.

## 6. Running Alembic migrations

The initial schema migration is **already included** in this repository
(`migrations/versions/2c4f8a1b9d3e_initial_schema.py`) — do not create it
again. On a fresh database you only apply it.

Two different operations — do not confuse them:

| Operation | Command | When to use |
|---|---|---|
| **Apply** existing migrations | `alembic upgrade head` | Fresh database and every deployment. Runs the migration files already present in `migrations/versions/`. |
| **Create** a new migration | `alembic revision --autogenerate -m "..."` | **Only for future schema changes**, after editing the models in `app/models/`. It generates a new version file; it does not modify the database by itself. |

Applying migrations (what you run on a fresh database):

```powershell
# apply all migrations that have not run yet
alembic upgrade head

# roll back the most recent migration (development only)
alembic downgrade -1
```

Creating a migration for a future schema change (never for the initial
schema, which already exists):

```powershell
# 1. edit the models in app/models/
# 2. generate a new migration and review the generated file
alembic revision --autogenerate -m "describe the schema change"
# 3. apply it
alembic upgrade head
```

Run these from `backend_v2/` with the same environment configuration as the
application (`DATABASE_URL` is read from settings). Migrations are executed
explicitly — never automatically at application startup.

## 7. Running tests

```powershell
cd backend_v2
python -m pytest
```

Unit tests use in-memory SQLite and do not require PostgreSQL. All Phase 1
tests are included and must keep passing.

## 8. Running PostgreSQL integration tests

Integration tests are opt-in and run only against a **dedicated** test
database explicitly named `vyra_db_test`:

```powershell
psql -U postgres -c "CREATE DATABASE vyra_db_test;"
$env:VYRA_TEST_DATABASE_URL = "postgresql+psycopg://vyra_app:choose_a_strong_password@localhost:5432/vyra_db_test"
python -m pytest tests/test_postgres_integration.py -v
```

Clear the variable again for the current PowerShell session when you are
done:

```powershell
Remove-Item Env:VYRA_TEST_DATABASE_URL
```

Safety restriction: the tests refuse to run unless `VYRA_TEST_DATABASE_URL`
points at a database explicitly named `vyra_db_test`. Every other database
name — including `vyra_db`, `postgres`, the template databases or any other
name — is rejected before anything connects, and the Alembic upgrade and
downgrade steps re-check this rule immediately before they run, so no
migration can ever execute against a development or production database.
Tests covering this restriction live in `tests/test_postgres_integration.py`
and run as part of the normal unit suite.

## 9. Configuring hosted PostgreSQL

Any managed PostgreSQL provider works (Neon, Supabase, Railway, Render,
Fly.io, Aiven — most have free tiers). Create a database and set:

```env
ENVIRONMENT=production
DEBUG=false
DATABASE_URL=postgresql+psycopg://USER:PASSWORD@HOST:PORT/DBNAME?sslmode=require
CORS_ORIGINS=https://your-frontend.example.com
```

- Keep `sslmode=require` (or the provider's recommended SSL mode) for hosted
  connections.
- Use the provider's dedicated application user, not the admin user.
- URL-encode special characters in the password.

## 10. Preparing the backend for deployment

- **Environment variables**: set all values from Section 4 on the hosting
  provider; do not upload a `.env` file with real secrets.
- **CORS**: list exactly the deployed frontend origin(s); wildcard origins are
  rejected by configuration validation.
- **Migrations**: run `alembic upgrade head` as an explicit release/deploy
  step before (or with) starting the new application version (the initial
  migration is included in the repository — do not regenerate it).
- **Process**: run `uvicorn main:app --host 0.0.0.0 --port $PORT` (or a
  comparable ASGI server) behind the provider's HTTPS proxy. HTTPS is
  terminated by the hosting provider or your reverse proxy.
- **Document API exposure (Phase 10)**: there is no authentication yet, so
  `/api/v1/documents*` rejects non-loopback clients with 403 by default
  (`DOCUMENT_API_ALLOW_REMOTE=false`), regardless of the bind address
  above. Do not enable that flag until authentication and per-user
  ownership enforcement are implemented; browser-side consent is not
  backend authentication.
- **Readiness**: point load balancers / health checks at `GET
  /api/v1/health/ready` (database-aware) and use `GET /health` for
  application-only liveness.
- **Graceful shutdown**: the application disposes its database connection
  pool on shutdown; the platform's normal SIGTERM handling is sufficient.
- **File storage (Phase 10)**: uploaded documents are stored locally under
  `DOCUMENT_STORAGE_DIR` (default `var/document-storage`). Keep this directory
  private and protected; remote document API access remains disabled until
  authentication and per-user ownership enforcement exist. Object storage
  integration is a later phase.
- **Docker is optional** for local development and not required by anything in
  this repository.

## Project layout

```
backend_v2/
├── app/
│   ├── api/          # HTTP routers (health, readiness; future modules register here)
│   ├── core/         # config, logging, error handling
│   ├── db/           # SQLAlchemy base, engine, session factory, get_db dependency
│   ├── models/       # User, MedicalDocument, MedicalReport, Finding, Conversation, Message
│   └── schemas/      # Pydantic response contracts
├── migrations/       # Alembic environment + versioned migrations
├── tests/            # unit tests (SQLite) + opt-in PostgreSQL integration tests
├── alembic.ini
├── main.py
├── requirements.txt
└── .env.example
```

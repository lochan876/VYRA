"""Medical-document endpoints (Phase 10).

Uploads are validated and processed synchronously by
``app.services.document_processing``.

Access control (audit F-01): Backend V2 has NO authentication or
authorization yet, so these endpoints — which expose medical documents
and extracted text — are restricted to loopback clients by an explicit
router dependency, regardless of the address the server process binds
to. ``DOCUMENT_API_ALLOW_REMOTE`` (default false) lifts the restriction
and must only be enabled behind a future authenticated deployment;
authentication plus per-user ownership enforcement are MANDATORY before
any wider deployment. Browser-side Phase 8 consent
(``document_processing`` consent context) is a UX/consent signal for the
calling site; it is NOT backend authentication and grants no access by
itself. Until authentication lands, the upload carries an explicit
``user_id`` form field that must reference an existing user.
"""

from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.session import get_db
from app.schemas.documents import (
    DocumentDetailResponse,
    DocumentSummaryResponse,
    IntegrityResponse,
)
from app.services.document_processing import (
    DocumentProcessingError,
    get_document_detail,
    ingest_and_process,
    list_user_documents,
    verify_document_integrity,
)

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost", "testclient"})

# Presence of any forwarding header means a proxy intermediary handled
# the request (or proxy-header processing rewrote the client address).
# The ASGI socket peer is then the proxy — possibly loopback — and says
# nothing about the real client, so the gate fails closed (final audit
# Check A). The app itself installs no proxy-headers middleware; this
# also covers operators who enable it at the server layer.
_FORWARDING_HEADERS = ("x-forwarded-for", "x-real-ip", "forwarded")


def _has_forwarding_headers(request: Request) -> bool:
    headers = getattr(request, "headers", None)
    if not headers:
        return False
    try:
        keys = {str(key).lower() for key in headers.keys()}
    except AttributeError:
        keys = {str(key).lower() for key in headers}
    return any(name in keys for name in _FORWARDING_HEADERS)


def require_document_api_access(
    request: Request, settings: Settings = Depends(get_settings)
) -> None:
    """Loopback-only gate (audit F-01).

    Rejects non-loopback clients with 403 while
    ``DOCUMENT_API_ALLOW_REMOTE`` is false (the default). This is a
    deployment-containment control, NOT authentication: it stops
    accidental network exposure of an unauthenticated medical-data API,
    and says nothing about which local user is calling. Real
    authentication and ownership checks remain mandatory before the
    flag is ever enabled.

    Fail-closed details: a missing client address is rejected, and any
    forwarding header (X-Forwarded-For/X-Real-IP/Forwarded) is rejected
    even from a loopback socket — a proxy-terminated remote request
    must never be turned into an accepted "loopback" one.
    """
    if settings.DOCUMENT_API_ALLOW_REMOTE:
        return
    client_host = request.client.host if request.client is not None else ""
    if client_host not in LOOPBACK_HOSTS or _has_forwarding_headers(request):
        raise HTTPException(
            status_code=403,
            detail=(
                "Document API is restricted to loopback clients in this "
                "milestone (no authentication is implemented yet)."
            ),
        )


router = APIRouter(
    prefix="/documents",
    tags=["documents"],
    dependencies=[Depends(require_document_api_access)],
)

_READ_CHUNK = 1024 * 1024


def _fail(exc: DocumentProcessingError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.message)


async def _read_capped(file: UploadFile, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(_READ_CHUNK)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise _fail(
                DocumentProcessingError(
                    "DOCUMENT_TOO_LARGE",
                    f"The uploaded file exceeds the maximum permitted size of {max_bytes} bytes.",
                    413,
                )
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _storage_dir(settings: Settings) -> Path:
    return Path(settings.DOCUMENT_STORAGE_DIR)


@router.post("", response_model=DocumentDetailResponse, status_code=201)
async def upload_document(
    user_id: UUID = Form(...),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> DocumentDetailResponse:
    data = await _read_capped(file, settings.MAX_DOCUMENT_BYTES)
    try:
        document = ingest_and_process(
            db,
            user_id=user_id,
            filename=file.filename or "document.pdf",
            content_type=file.content_type,
            data=data,
            storage_dir=_storage_dir(settings),
            max_bytes=settings.MAX_DOCUMENT_BYTES,
            max_pages=settings.MAX_DOCUMENT_PAGES,
            max_text_chars=settings.MAX_EXTRACTED_TEXT_CHARS,
        )
        return DocumentDetailResponse(**get_document_detail(db, document.id))
    except DocumentProcessingError as exc:
        raise _fail(exc) from exc


@router.get("", response_model=list[DocumentSummaryResponse])
async def list_documents(
    user_id: UUID,
    db: Session = Depends(get_db),
) -> list[DocumentSummaryResponse]:
    try:
        documents = list_user_documents(db, user_id)
    except DocumentProcessingError as exc:
        raise _fail(exc) from exc
    return [
        DocumentSummaryResponse(
            id=str(doc.id),
            user_id=str(doc.user_id),
            original_filename=doc.original_filename,
            mime_type=doc.mime_type,
            file_size=doc.file_size,
            processing_status=doc.processing_status,
            created_at=doc.created_at.isoformat() if doc.created_at else None,
        )
        for doc in documents
    ]


@router.get("/verify/{document_id}", response_model=IntegrityResponse)
async def verify_document(
    document_id: UUID,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> IntegrityResponse:
    try:
        return IntegrityResponse(
            **verify_document_integrity(db, document_id, _storage_dir(settings))
        )
    except DocumentProcessingError as exc:
        raise _fail(exc) from exc


@router.get("/{document_id}", response_model=DocumentDetailResponse)
async def document_detail(
    document_id: UUID,
    db: Session = Depends(get_db),
) -> DocumentDetailResponse:
    try:
        return DocumentDetailResponse(**get_document_detail(db, document_id))
    except DocumentProcessingError as exc:
        raise _fail(exc) from exc

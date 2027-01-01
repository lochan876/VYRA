"""Phase 10 medical-document pipeline tests (synthetic documents only).

Covers ingestion, size/MIME/PDF validation, SHA-256 integrity recording
and verification, PyMuPDF line-preserving extraction, deterministic
medical extraction ported from the prototype, prohibited-claim screens,
provenance persistence, document->report->finding relationships, and the
HTTP API surface. No real patient data is used anywhere.
"""

from __future__ import annotations

import hashlib
import uuid
from pathlib import Path

import pymupdf
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.session import get_db
from app.models import MedicalDocument, User
from app.services.document_processing import (
    DocumentProcessingError,
    get_document_detail,
    ingest_and_process,
    verify_document_integrity,
)
from app.services.medical_extraction import (
    contains_prohibited_educational_claim,
    contains_prohibited_patient_claim,
    extract_medical_measurements,
)
from main import app

LAB_LINES = [
    "Complete Blood Count",  # line 1 — report term, not a measurement
    "Patient ID: SYNTH-001",  # line 2 — metadata, must be ignored
    "Haemoglobin: 13.5 g/dL",  # line 3
    "WBC: 7.2 x10^3/uL",  # line 4
    "Glucose: 5.4 mmol/L",  # line 5
    "Platelet Count: Not reported",  # line 6 — unreported
    "Creatinine: 88 \u00b5mol/L",  # line 7 — unicode micro sign
]


def make_pdf_bytes(lines: list[str]) -> bytes:
    document = pymupdf.open()
    page = document.new_page()
    page.insert_textbox(pymupdf.Rect(72, 72, 540, 760), "\n".join(lines), fontsize=11)
    data = document.tobytes()
    document.close()
    return data


def make_user(session: Session) -> User:
    user = User(email=f"user-{uuid.uuid4().hex[:8]}@example.test", display_name="Synthetic User")
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def ingest(session: Session, user: User, data: bytes, storage: Path, **kwargs):
    return ingest_and_process(
        session,
        user_id=user.id,
        filename=kwargs.pop("filename", "synthetic-report.pdf"),
        content_type=kwargs.pop("content_type", "application/pdf"),
        data=data,
        storage_dir=storage,
        **kwargs,
    )


# ---------------------------------------------------------------------------
# Deterministic extraction (ported prototype behavior)
# ---------------------------------------------------------------------------


def test_extraction_units_metadata_and_unreported() -> None:
    text = "\n".join(
        [
            "Patient ID: SYNTH-001",
            "2026-12-01",
            "Haemoglobin: 13.5 g/dL",
            "Haemoglobin: 13.5 mg/dL",  # unsupported unit for this metric
            "Sodium: pending",  # missing marker
            "Creatinine: 88 \u00c2\u00b5mol/L",  # mojibake micro sign
        ]
    )
    result = extract_medical_measurements(text)
    assert result.has_measurements
    assert [m.canonical_name for m in result.measurements] == ["Haemoglobin", "Creatinine"]
    creatinine = result.measurements[1]
    assert creatinine.normalized_unit == "umol/l"
    assert creatinine.unit == "\u00c2\u00b5mol/L"  # display unit preserved verbatim
    assert [u.label for u in result.unreported_items] == ["Haemoglobin", "Sodium"]
    assert result.ignored_metadata_line_count == 2
    # Terminology is deduplicated by term.
    terms = [t.term for t in result.terminology]
    assert len(terms) == len(set(t.lower() for t in terms))


def test_claim_screens() -> None:
    assert contains_prohibited_patient_claim(
        "Your haemoglobin indicates anemia; you should take iron treatment."
    )
    assert contains_prohibited_patient_claim("This result is high and outside the reference range.")
    assert contains_prohibited_educational_claim("Your result shows that you have diabetes.")
    assert not contains_prohibited_educational_claim(
        "Haemoglobin is a protein in red blood cells that carries oxygen from the lungs to tissues."
    )
    assert not contains_prohibited_patient_claim(
        "Extracted verbatim from line 3 as 13.5 g/dL."
    )


# ---------------------------------------------------------------------------
# Service-level ingestion pipeline
# ---------------------------------------------------------------------------


def test_ingestion_end_to_end(db_session: Session, tmp_path: Path) -> None:
    user = make_user(db_session)
    storage = tmp_path / "storage"
    data = make_pdf_bytes(LAB_LINES)

    document = ingest(db_session, user, data, storage)

    assert document.processing_status == "completed"
    assert document.mime_type == "application/pdf"
    assert document.file_size == len(data)
    stored_path = storage / document.storage_reference
    assert stored_path.is_file()
    assert stored_path.read_bytes() == data

    detail = get_document_detail(db_session, document.id)
    report = detail["report"]
    assert report is not None
    assert report["integrity"]["sha256"] == hashlib.sha256(data).hexdigest()
    assert report["integrity"]["page_count"] == 1
    assert "Haemoglobin: 13.5 g/dL" in report["extracted_text"]
    assert report["safety_note"].startswith("Educational and informational extraction")
    assert "Extracted 4 verified" in report["summary"]

    findings = detail["findings"]
    assert [f["title"] for f in findings] == [
        "Haemoglobin",
        "White blood cell count",
        "Glucose",
        "Creatinine",
    ]
    assert [f["line_number"] for f in findings] == [3, 4, 5, 7]
    assert findings[0]["value"] == "13.5"
    assert findings[0]["unit"] == "g/dL"
    assert findings[3]["unit"] == "\u00b5mol/L"
    assert findings[0]["source_excerpt"] == "Haemoglobin: 13.5 g/dL"
    for finding in findings:
        assert finding["severity"] is None
        assert finding["reference_range"] is None

    provenance = report["provenance"]
    assert provenance["ignored_metadata_line_count"] == 1
    assert [u["label"] for u in provenance["unreported_items"]] == ["Platelet count"]
    # Identifier metadata never reaches findings, summaries, uncertainties
    # or provenance metadata. (The full extracted text is retained on the
    # report by design; it is the document content being processed.)
    assert "SYNTH-001" not in str(findings)
    assert "SYNTH-001" not in str(provenance)
    assert "SYNTH-001" not in report["summary"]
    assert all("SYNTH-001" not in u for u in report["uncertainties"])

    # Relationships: user -> documents -> reports -> findings.
    assert [d.id for d in user.documents] == [document.id]
    assert len(document.reports) == 1
    assert len(document.reports[0].findings) == 4


def test_integrity_verification_detects_tamper_and_loss(db_session: Session, tmp_path: Path) -> None:
    user = make_user(db_session)
    storage = tmp_path / "storage"
    document = ingest(db_session, user, make_pdf_bytes(LAB_LINES), storage)

    ok = verify_document_integrity(db_session, document.id, storage)
    assert ok["matches"] is True
    assert ok["reason"] == "ok"
    assert ok["stored_sha256"] == ok["computed_sha256"]

    stored_path = storage / document.storage_reference
    stored_path.write_bytes(stored_path.read_bytes() + b"tamper")

    bad = verify_document_integrity(db_session, document.id, storage)
    assert bad["matches"] is False
    assert bad["reason"] == "digest_mismatch"

    stored_path.unlink()
    missing = verify_document_integrity(db_session, document.id, storage)
    assert missing["matches"] is False
    assert missing["reason"] == "stored_file_missing"
    assert missing["computed_sha256"] is None


def test_blank_pdf_completes_with_no_findings(db_session: Session, tmp_path: Path) -> None:
    user = make_user(db_session)
    document = pymupdf.open()
    document.new_page()
    data = document.tobytes()
    document.close()

    stored = ingest(db_session, user, data, tmp_path / "storage")
    detail = get_document_detail(db_session, stored.id)
    assert detail["findings"] == []
    assert detail["report"]["provenance"]["text_empty"] is True
    assert any("No recognized" in u for u in detail["report"]["uncertainties"])


def test_duplicate_lines_keep_distinct_provenance(db_session: Session, tmp_path: Path) -> None:
    user = make_user(db_session)
    data = make_pdf_bytes(["Sodium: 140 mmol/L", "Sodium: 140 mmol/L"])
    document = ingest(db_session, user, data, tmp_path / "storage")
    detail = get_document_detail(db_session, document.id)
    assert [f["line_number"] for f in detail["findings"]] == [1, 2]


def _assert_nothing_stored(db_session: Session, storage: Path) -> None:
    count = db_session.scalar(select(func.count()).select_from(MedicalDocument))
    assert count == 0
    if storage.exists():
        assert list(storage.iterdir()) == []


def test_oversized_upload_rejected(db_session: Session, tmp_path: Path) -> None:
    user = make_user(db_session)
    storage = tmp_path / "storage"
    with pytest.raises(DocumentProcessingError) as excinfo:
        ingest(db_session, user, make_pdf_bytes(LAB_LINES), storage, max_bytes=16)
    assert excinfo.value.code == "DOCUMENT_TOO_LARGE"
    assert excinfo.value.status_code == 413
    _assert_nothing_stored(db_session, storage)


def test_wrong_mime_and_bad_magic_rejected(db_session: Session, tmp_path: Path) -> None:
    user = make_user(db_session)
    storage = tmp_path / "storage"
    with pytest.raises(DocumentProcessingError) as mime_exc:
        ingest(db_session, user, b"hello", storage, content_type="text/plain")
    assert mime_exc.value.code == "DOCUMENT_UNSUPPORTED_TYPE"
    assert mime_exc.value.status_code == 415

    with pytest.raises(DocumentProcessingError) as magic_exc:
        ingest(db_session, user, b"this is not a pdf at all", storage)
    assert magic_exc.value.code == "DOCUMENT_INVALID_PDF"
    _assert_nothing_stored(db_session, storage)


def test_corrupt_pdf_rejected(db_session: Session, tmp_path: Path) -> None:
    user = make_user(db_session)
    storage = tmp_path / "storage"
    with pytest.raises(DocumentProcessingError) as excinfo:
        ingest(db_session, user, b"%PDF-1.4\nthis is not really a pdf body", storage)
    assert excinfo.value.code == "DOCUMENT_INVALID_PDF"
    _assert_nothing_stored(db_session, storage)


def test_encrypted_pdf_rejected(db_session: Session, tmp_path: Path) -> None:
    user = make_user(db_session)
    storage = tmp_path / "storage"
    encrypted_path = tmp_path / "encrypted.pdf"
    document = pymupdf.open()
    page = document.new_page()
    page.insert_textbox(pymupdf.Rect(72, 72, 540, 760), "Haemoglobin: 13.5 g/dL", fontsize=11)
    document.save(
        encrypted_path,
        encryption=pymupdf.PDF_ENCRYPT_AES_256,
        user_pw="synthetic-secret",
        owner_pw="synthetic-secret",
    )
    document.close()

    with pytest.raises(DocumentProcessingError) as excinfo:
        ingest(db_session, user, encrypted_path.read_bytes(), storage)
    assert excinfo.value.code == "DOCUMENT_ENCRYPTED"
    _assert_nothing_stored(db_session, storage)


def test_unknown_user_rejected(db_session: Session, tmp_path: Path) -> None:
    with pytest.raises(DocumentProcessingError) as excinfo:
        ingest_and_process(
            db_session,
            user_id=uuid.uuid4(),
            filename="synthetic-report.pdf",
            content_type="application/pdf",
            data=make_pdf_bytes(LAB_LINES),
            storage_dir=tmp_path / "storage",
        )
    assert excinfo.value.code == "DOCUMENT_USER_NOT_FOUND"
    assert excinfo.value.status_code == 404


# ---------------------------------------------------------------------------
# HTTP API
# ---------------------------------------------------------------------------


@pytest.fixture
def api_client(db_session: Session, monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    storage = tmp_path / "api-storage"
    monkeypatch.setenv("DOCUMENT_STORAGE_DIR", str(storage))
    monkeypatch.delenv("MAX_DOCUMENT_BYTES", raising=False)
    get_settings.cache_clear()

    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app, raise_server_exceptions=False)
    yield client, storage
    app.dependency_overrides.pop(get_db, None)
    get_settings.cache_clear()


def test_api_upload_detail_verify_and_list(db_session: Session, api_client) -> None:
    client, _storage = api_client
    user = make_user(db_session)
    data = make_pdf_bytes(LAB_LINES)

    response = client.post(
        "/api/v1/documents",
        data={"user_id": str(user.id)},
        files={"file": ("synthetic-report.pdf", data, "application/pdf")},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    document_id = body["document"]["id"]
    assert body["document"]["processing_status"] == "completed"
    assert len(body["findings"]) == 4
    assert body["findings"][0]["title"] == "Haemoglobin"
    assert body["report"]["integrity"]["sha256"] == hashlib.sha256(data).hexdigest()

    detail = client.get(f"/api/v1/documents/{document_id}")
    assert detail.status_code == 200
    assert detail.json()["document"]["id"] == document_id

    verify = client.get(f"/api/v1/documents/verify/{document_id}")
    assert verify.status_code == 200
    assert verify.json()["matches"] is True
    assert verify.json()["reason"] == "ok"

    listing = client.get("/api/v1/documents", params={"user_id": str(user.id)})
    assert listing.status_code == 200
    assert [d["id"] for d in listing.json()] == [document_id]


def test_api_wrong_type_returns_structured_error(db_session: Session, api_client) -> None:
    client, _storage = api_client
    user = make_user(db_session)
    response = client.post(
        "/api/v1/documents",
        data={"user_id": str(user.id)},
        files={"file": ("notes.txt", b"plain text", "text/plain")},
    )
    assert response.status_code == 415
    assert response.json()["error"]["code"] == "UNSUPPORTED_MEDIA_TYPE"


def test_api_unknown_document_returns_404(api_client) -> None:
    client, _storage = api_client
    response = client.get(f"/api/v1/documents/{uuid.uuid4()}")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "NOT_FOUND"


def test_api_unknown_user_on_upload_returns_404(db_session: Session, api_client) -> None:
    client, _storage = api_client
    response = client.post(
        "/api/v1/documents",
        data={"user_id": str(uuid.uuid4())},
        files={"file": ("synthetic-report.pdf", make_pdf_bytes(LAB_LINES), "application/pdf")},
    )
    assert response.status_code == 404


def test_api_oversized_upload_returns_413(
    db_session: Session, api_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _storage = api_client
    user = make_user(db_session)
    monkeypatch.setenv("MAX_DOCUMENT_BYTES", "16")
    get_settings.cache_clear()
    try:
        response = client.post(
            "/api/v1/documents",
            data={"user_id": str(user.id)},
            files={"file": ("synthetic-report.pdf", make_pdf_bytes(LAB_LINES), "application/pdf")},
        )
        assert response.status_code == 413
        # 413 has no bespoke entry in the shared status->code map.
        assert response.json()["error"]["code"] == "HTTP_413"
    finally:
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# Audit corrections: resource limits (F-04) and loopback gate (F-01)
# ---------------------------------------------------------------------------


def test_excessive_page_count_rejected(db_session: Session, tmp_path: Path) -> None:
    user = make_user(db_session)
    storage = tmp_path / "storage"
    document = pymupdf.open()
    for _ in range(501):
        document.new_page()
    data = document.tobytes()
    document.close()

    with pytest.raises(DocumentProcessingError) as excinfo:
        ingest(db_session, user, data, storage)
    assert excinfo.value.code == "DOCUMENT_TOO_MANY_PAGES"
    _assert_nothing_stored(db_session, storage)


def test_excessive_extracted_text_rejected_then_normal_pdf_passes(
    db_session: Session, tmp_path: Path
) -> None:
    user = make_user(db_session)
    storage = tmp_path / "storage"
    # Place lines by point (insert_textbox silently drops overflowing text).
    document = pymupdf.open()
    page = document.new_page()
    for i in range(50):
        page.insert_text((72, 72 + i * 14), "Haemoglobin: 13.5 g/dL", fontsize=11)
    data = document.tobytes()
    document.close()

    with pytest.raises(DocumentProcessingError) as excinfo:
        ingest(db_session, user, data, storage, max_text_chars=100)
    assert excinfo.value.code == "DOCUMENT_TEXT_TOO_LARGE"
    _assert_nothing_stored(db_session, storage)

    # The same document under default caps processes normally.
    stored = ingest(db_session, user, data, storage)
    assert stored.processing_status == "completed"
    detail = get_document_detail(db_session, stored.id)
    assert len(detail["findings"]) == 50


def test_document_api_access_loopback_gate() -> None:
    from types import SimpleNamespace

    from fastapi import HTTPException

    from app.api.documents import require_document_api_access

    def fake_request(host: str | None, headers: dict | None = None):
        client = SimpleNamespace(host=host) if host is not None else None
        return SimpleNamespace(client=client, headers=headers or {})

    local_only = SimpleNamespace(DOCUMENT_API_ALLOW_REMOTE=False)
    remote_allowed = SimpleNamespace(DOCUMENT_API_ALLOW_REMOTE=True)

    for host in ("127.0.0.1", "::1", "localhost", "testclient"):
        require_document_api_access(fake_request(host), local_only)  # must not raise

    with pytest.raises(HTTPException) as excinfo:
        require_document_api_access(fake_request("203.0.113.9"), local_only)
    assert excinfo.value.status_code == 403

    # No client address at all fails closed too.
    with pytest.raises(HTTPException):
        require_document_api_access(fake_request(None), local_only)

    # Final-audit Check A: forwarding headers fail closed even from a
    # loopback socket — a localhost reverse proxy must not turn a remote
    # request into an accepted "loopback" one, and spoofed headers on a
    # direct remote connection gain nothing.
    for headers in (
        {"x-forwarded-for": "203.0.113.9"},
        {"X-Real-IP": "203.0.113.9"},
        {"forwarded": "for=203.0.113.9"},
    ):
        with pytest.raises(HTTPException) as proxied_exc:
            require_document_api_access(fake_request("127.0.0.1", headers), local_only)
        assert proxied_exc.value.status_code == 403

    # Only the explicit deployment flag lifts the restriction.
    require_document_api_access(fake_request("203.0.113.9"), remote_allowed)
    require_document_api_access(
        fake_request("127.0.0.1", {"x-forwarded-for": "203.0.113.9"}), remote_allowed
    )

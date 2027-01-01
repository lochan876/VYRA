"""Medical-document ingestion and PDF processing pipeline (Phase 10).

The backend is the authoritative owner of document processing: ingestion,
validation, SHA-256 integrity, PDF text extraction (PyMuPDF), deterministic
medical extraction (``medical_extraction``), and persistence/provenance.
Browser-local inference stays behind the JavaScript provider contract
(Phase 9) and never touches this pipeline.

Integrity model (Q1 decision): the SHA-256 digest recorded at ingestion
proves the stored bytes have not changed *relative to ingestion*. It does
not establish who issued the original document; no issuer authentication
is claimed anywhere in VYRA outputs.

Privacy notes:
- File bytes live only under the configured storage directory, under a
  generated name (never the uploader's filename). PostgreSQL stores
  metadata, the digest, extracted text, findings and provenance only.
- Identifier/metadata lines from the document are counted separately and
  never copied into findings or provenance metadata (they may carry
  patient identifiers). The full extracted text is retained on the report
  by design — it is the document content being processed — but findings,
  summaries and uncertainties never contain metadata-line content.
- Findings carry no severity and no reference range: those semantics are
  clinical classification, which VYRA never performs.

Failure hygiene: validation and text extraction complete before anything
is stored or persisted, so rejected uploads leave neither files nor rows.
"""

from __future__ import annotations

import hashlib
import uuid
from pathlib import Path

import pymupdf
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.finding import Finding
from app.models.medical_document import MedicalDocument
from app.models.medical_report import MedicalReport
from app.models.user import User
from app.services.medical_extraction import (
    SAFETY_NOTE,
    build_expected_summary,
    build_expected_uncertainties,
    extract_medical_measurements,
    find_prohibited_claims,
)

PDF_MIME_TYPE = "application/pdf"
PDF_MAGIC = b"%PDF-"
FINDING_CATEGORY = "laboratory_measurement"
DEFAULT_MAX_DOCUMENT_BYTES = 10 * 1024 * 1024
DEFAULT_MAX_DOCUMENT_PAGES = 500
DEFAULT_MAX_EXTRACTED_TEXT_CHARS = 1_000_000


class DocumentProcessingError(Exception):
    """Structured processing failure with a stable machine-readable code."""

    def __init__(self, code: str, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


def _user_or_404(session: Session, user_id: uuid.UUID) -> User:
    user = session.get(User, user_id)
    if user is None:
        raise DocumentProcessingError(
            "DOCUMENT_USER_NOT_FOUND", "The referenced user does not exist.", 404
        )
    return user


def _sanitize_filename(filename: str) -> str:
    # Basename only, no path separators, length-capped to the column size.
    name = Path(filename or "document.pdf").name.replace("\x00", "").strip()
    return (name or "document.pdf")[:255]


def _extract_pdf_text(
    data: bytes,
    *,
    max_pages: int = DEFAULT_MAX_DOCUMENT_PAGES,
    max_text_chars: int = DEFAULT_MAX_EXTRACTED_TEXT_CHARS,
) -> tuple[str, int]:
    """Extract line-preserving text; returns (text, page_count).

    Resource bounds (audit F-04) are enforced during extraction: too many
    pages or too much extracted text rejects before anything is stored.
    """
    try:
        document = pymupdf.open(stream=data, filetype="pdf")
    except Exception as exc:  # corrupt containers surface as assorted errors
        raise DocumentProcessingError(
            "DOCUMENT_INVALID_PDF", "The uploaded file is not a readable PDF."
        ) from exc
    try:
        if document.needs_pass:
            raise DocumentProcessingError(
                "DOCUMENT_ENCRYPTED",
                "Encrypted PDFs are not supported; supply an unencrypted PDF.",
            )
        if len(document) > max_pages:
            raise DocumentProcessingError(
                "DOCUMENT_TOO_MANY_PAGES",
                f"The PDF exceeds the maximum permitted page count of {max_pages}.",
            )
        pages: list[str] = []
        total_chars = 0
        for page in document:
            text = page.get_text().rstrip("\n")
            total_chars += len(text)
            if total_chars > max_text_chars:
                raise DocumentProcessingError(
                    "DOCUMENT_TEXT_TOO_LARGE",
                    "The extracted text exceeds the maximum permitted length.",
                )
            pages.append(text)
        return "\n".join(pages), len(pages)
    except DocumentProcessingError:
        raise
    except Exception as exc:
        raise DocumentProcessingError(
            "DOCUMENT_INVALID_PDF", "The uploaded file is not a readable PDF."
        ) from exc
    finally:
        document.close()


def ingest_and_process(
    session: Session,
    *,
    user_id: uuid.UUID,
    filename: str,
    content_type: str | None,
    data: bytes,
    storage_dir: Path,
    max_bytes: int = DEFAULT_MAX_DOCUMENT_BYTES,
    max_pages: int = DEFAULT_MAX_DOCUMENT_PAGES,
    max_text_chars: int = DEFAULT_MAX_EXTRACTED_TEXT_CHARS,
) -> MedicalDocument:
    """Validate, integrity-record, extract and persist one PDF document.

    Raises DocumentProcessingError (fail-closed, nothing stored) for:
    unknown user, oversized/empty content, non-PDF MIME, bad PDF magic,
    corrupt PDF, encrypted PDF, or prohibited-claim screen violations.
    """
    _user_or_404(session, user_id)

    if not data:
        raise DocumentProcessingError(
            "DOCUMENT_EMPTY", "The uploaded file is empty."
        )
    if len(data) > max_bytes:
        raise DocumentProcessingError(
            "DOCUMENT_TOO_LARGE",
            f"The uploaded file exceeds the maximum permitted size of {max_bytes} bytes.",
            413,
        )
    declared_type = (content_type or "").split(";", 1)[0].strip().lower()
    if declared_type != PDF_MIME_TYPE:
        raise DocumentProcessingError(
            "DOCUMENT_UNSUPPORTED_TYPE",
            "Only application/pdf uploads are supported.",
            415,
        )
    if not data.startswith(PDF_MAGIC):
        raise DocumentProcessingError(
            "DOCUMENT_INVALID_PDF", "The uploaded file does not have a PDF signature."
        )

    extracted_text, page_count = _extract_pdf_text(
        data, max_pages=max_pages, max_text_chars=max_text_chars
    )
    extraction = extract_medical_measurements(extracted_text)
    violations = find_prohibited_claims(extraction)
    if violations:
        raise DocumentProcessingError(
            "DOCUMENT_UNSAFE_CONTENT",
            "Generated analysis failed the prohibited-claim safety screen; "
            "the document was not persisted.",
        )

    digest = hashlib.sha256(data).hexdigest()
    storage_dir.mkdir(parents=True, exist_ok=True)
    stored_name = f"{uuid.uuid4()}.pdf"
    stored_path = storage_dir / stored_name
    stored_path.write_bytes(data)

    safe_filename = _sanitize_filename(filename)
    summary = build_expected_summary(extraction)
    uncertainties = build_expected_uncertainties(extraction)
    try:
        document = MedicalDocument(
            user_id=user_id,
            original_filename=safe_filename,
            storage_reference=stored_name,
            mime_type=PDF_MIME_TYPE,
            file_size=len(data),
            processing_status="processing",
        )
        session.add(document)
        session.flush()

        report = MedicalReport(
            document_id=document.id,
            title=Path(safe_filename).stem or "Medical report",
            processing_status="completed",
            extracted_text=extracted_text,
            metadata_json={
                "integrity": {
                    "sha256": digest,
                    "size_bytes": len(data),
                    "mime_type": PDF_MIME_TYPE,
                    "page_count": page_count,
                },
                "analysis": {
                    "summary": summary,
                    "uncertainties": uncertainties,
                    "safety_note": SAFETY_NOTE,
                    # Internal provenance (kept out of the canonical
                    # specialist schema by design, Phase 10 Q2 decision).
                    "provenance": {
                        "findings": [
                            {
                                "label": m.canonical_name,
                                "value": m.raw_value,
                                "unit": m.unit,
                                "source_excerpt": m.source_excerpt,
                                "line_number": m.line_number,
                            }
                            for m in extraction.measurements
                        ],
                        "unreported_items": [
                            item.to_dict() for item in extraction.unreported_items
                        ],
                        "ignored_metadata_line_count": extraction.ignored_metadata_line_count,
                        "terminology": [t.to_dict() for t in extraction.terminology],
                        "text_empty": extracted_text.strip() == "",
                    },
                },
            },
        )
        session.add(report)
        session.flush()

        for measurement in extraction.measurements:
            session.add(
                Finding(
                    report_id=report.id,
                    title=measurement.canonical_name,
                    description=measurement.test_description,
                    category=FINDING_CATEGORY,
                    severity=None,
                    value=measurement.raw_value,
                    reference_range=None,
                    unit=measurement.unit,
                )
            )
        document.processing_status = "completed"
        session.commit()
    except Exception:
        session.rollback()
        stored_path.unlink(missing_ok=True)
        raise
    session.refresh(document)
    return document


def verify_document_integrity(
    session: Session, document_id: uuid.UUID, storage_dir: Path
) -> dict:
    """Recompute the stored file's SHA-256 and compare with ingestion."""
    document = session.get(MedicalDocument, document_id)
    if document is None:
        raise DocumentProcessingError(
            "DOCUMENT_NOT_FOUND", "The referenced document does not exist.", 404
        )
    report = session.scalars(
        select(MedicalReport)
        .where(MedicalReport.document_id == document.id)
        .order_by(MedicalReport.created_at.desc())
    ).first()
    stored_digest = None
    if report and isinstance(report.metadata_json, dict):
        stored_digest = (report.metadata_json.get("integrity") or {}).get("sha256")
    result: dict = {
        "document_id": str(document.id),
        "stored_sha256": stored_digest,
        "computed_sha256": None,
        "matches": False,
        "reason": "no_integrity_record",
    }
    if not stored_digest:
        return result
    stored_path = storage_dir / Path(document.storage_reference).name
    if not stored_path.is_file():
        result["reason"] = "stored_file_missing"
        return result
    computed = hashlib.sha256(stored_path.read_bytes()).hexdigest()
    result["computed_sha256"] = computed
    result["matches"] = computed == stored_digest
    result["reason"] = "ok" if result["matches"] else "digest_mismatch"
    return result


def get_document_detail(session: Session, document_id: uuid.UUID) -> dict:
    """Assemble document + latest report + findings (with provenance)."""
    document = session.get(MedicalDocument, document_id)
    if document is None:
        raise DocumentProcessingError(
            "DOCUMENT_NOT_FOUND", "The referenced document does not exist.", 404
        )
    report = session.scalars(
        select(MedicalReport)
        .where(MedicalReport.document_id == document.id)
        .order_by(MedicalReport.created_at.desc())
    ).first()
    findings: list[dict] = []
    analysis: dict = {}
    if report is not None:
        metadata = report.metadata_json if isinstance(report.metadata_json, dict) else {}
        analysis = metadata.get("analysis") or {}
        # Findings were persisted in extraction order and provenance was
        # recorded in the same order. Match by (label, value, unit)
        # occurrence index so duplicate lines keep distinct provenance.
        provenance_queues: dict[tuple, list[dict]] = {}
        for item in (analysis.get("provenance") or {}).get("findings", []):
            key = (item.get("label"), item.get("value"), item.get("unit"))
            provenance_queues.setdefault(key, []).append(item)
        rows = session.scalars(
            select(Finding).where(Finding.report_id == report.id).order_by(Finding.created_at)
        ).all()
        for row in rows:
            entry = {
                "id": str(row.id),
                "title": row.title,
                "description": row.description,
                "category": row.category,
                "value": row.value,
                "unit": row.unit,
                "severity": row.severity,
                "reference_range": row.reference_range,
                "source_excerpt": None,
                "line_number": None,
            }
            queue = provenance_queues.get((row.title, row.value, row.unit))
            if queue:
                prov = queue.pop(0)
                entry["source_excerpt"] = prov.get("source_excerpt")
                entry["line_number"] = prov.get("line_number")
            findings.append(entry)
    return {
        "document": {
            "id": str(document.id),
            "user_id": str(document.user_id),
            "original_filename": document.original_filename,
            "mime_type": document.mime_type,
            "file_size": document.file_size,
            "processing_status": document.processing_status,
            "created_at": document.created_at.isoformat() if document.created_at else None,
        },
        "report": (
            {
                "id": str(report.id),
                "title": report.title,
                "processing_status": report.processing_status,
                "extracted_text": report.extracted_text,
                "summary": analysis.get("summary"),
                "uncertainties": analysis.get("uncertainties", []),
                "safety_note": analysis.get("safety_note"),
                "integrity": (report.metadata_json or {}).get("integrity")
                if isinstance(report.metadata_json, dict)
                else None,
                "provenance": analysis.get("provenance"),
            }
            if report is not None
            else None
        ),
        "findings": findings,
    }


def list_user_documents(session: Session, user_id: uuid.UUID) -> list[MedicalDocument]:
    _user_or_404(session, user_id)
    return list(
        session.scalars(
            select(MedicalDocument)
            .where(MedicalDocument.user_id == user_id)
            .order_by(MedicalDocument.created_at.desc())
        ).all()
    )

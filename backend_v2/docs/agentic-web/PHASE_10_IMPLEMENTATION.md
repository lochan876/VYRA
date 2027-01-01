# VYRA — Phase 10 Implementation: Medical Document Ingestion & PDF Processing

**Scope:** medical document authentication (integrity) and PDF processing
per `CONFORMANCE_MATRIX.md` §6. The Python backend is the authoritative
owner (ingestion, validation, extraction, integrity, persistence);
browser-local inference remains behind the Phase 9 provider contract.
The prototype (`C:\Hackathon\vyra-webllm-prototype`) is the reference for
the deterministic extraction logic; `experiments/webllm-prototype` is a
frozen copy and is not maintained in parallel.

## Implemented

- **Ingestion API** (`app/api/documents.py`, mounted at `/api/v1`):
  `POST /documents` (multipart, explicit `user_id` — no auth system
  exists yet in Backend V2; documented limitation), `GET /documents`,
  `GET /documents/{id}`, `GET /documents/verify/{id}`.
- **Validation (fail-closed, nothing stored on rejection):** size bound
  (`MAX_DOCUMENT_BYTES`, default 10 MiB, enforced while streaming),
  PDF-only MIME type, `%PDF-` signature, corruption and
  encryption rejection via PyMuPDF, and extraction resource bounds
  (audit F-04: `MAX_DOCUMENT_PAGES`, default 500, and
  `MAX_EXTRACTED_TEXT_CHARS`, default 1,000,000 — compressed size alone
  does not bound decompression work).
- **Integrity:** SHA-256 + size + MIME recorded at ingestion;
  `verify_document_integrity` recomputes and compares (ok /
  digest_mismatch / stored_file_missing / no_integrity_record). This
  proves integrity **relative to ingestion**; it does not authenticate
  the issuing hospital/laboratory, and no output claims otherwise.
- **Safe storage:** bytes only under `DOCUMENT_STORAGE_DIR` with a
  generated UUID filename (never the uploader's name, traversal-safe);
  PostgreSQL holds metadata/digest/text/findings only (existing model
  docstring rule preserved).
- **PDF extraction:** PyMuPDF, line-preserving (pages joined in order);
  blank/scanned PDFs complete with zero findings and an explicit
  uncertainty (OCR out of scope — no paid OCR introduced).
- **Deterministic extraction** (`app/services/medical_extraction.py`):
  faithful backend port of the prototype — 12-metric whitelist with
  per-metric units, unicode/mojibake unit normalization (display unit
  preserved), verbatim untrimmed excerpts with line numbers, metadata/
  identifier lines counted but never persisted into findings/provenance,
  missing/unsupported values as unreported items with uncertainties,
  deduplicated educational terminology. Prohibited-claim screens
  (prototype patterns) fail closed before persistence.
- **Persistence/provenance:** existing models only (no migration):
  `MedicalDocument` (metadata + status lifecycle), `MedicalReport`
  (`extracted_text`, integrity + analysis/provenance JSON incl.
  `line_number`, uncertainties, exact safety note), `Finding`
  (title/description/category/value/unit; **severity and
  reference_range always null** — no clinical classification).

## Decisions recorded

- **Q1 integrity:** SHA-256 at ingestion (above); issuer authentication
  explicitly not claimed.
- **Q2 schema:** canonical specialist schema and Phase 3 publication
  artifacts unchanged; `line_number` remains internal backend
  provenance in report metadata. No regeneration performed.
- **Q3 ownership:** backend authoritative for document processing;
  browser inference stays behind the Phase 9 contract.
- **Q4 mapping:** findings map only where semantics match; excerpts and
  line numbers preserved in provenance; nothing fabricated.
- **Q5 OCR:** out of scope (no specification requires it; no paid OCR).

## Verification

- `backend_v2/tests/test_documents.py` — **19 tests, passing** (incl. audit-correction tests: page-count and extracted-text rejections with cleanup, normal-PDF success under caps, loopback-gate unit tests)
  (synthetic PDFs generated with PyMuPDF; no real patient data):
  end-to-end ingestion (findings, values/units, line numbers, integrity
  digest, identifier exclusion, relationships), tamper/missing-file
  integrity detection, blank-PDF completion, duplicate-line provenance,
  oversize/wrong-MIME/bad-magic/corrupt/encrypted rejection with
  nothing stored, unknown-user rejection, extraction unit behaviors
  (unicode/mojibake units, unsupported units, missing markers), claim
  screens, and API upload/detail/verify/list + structured errors.
- Regression: full backend suite **163 passed + 5 skipped** (144
  pre-existing intact); publication `--check` unchanged.

## Limitations

- No authentication/authorization on the API yet (explicit `user_id`).
  Audit correction F-01: the documents router enforces **loopback-only**
  client access by default (`DOCUMENT_API_ALLOW_REMOTE=false`; non-loopback
  clients receive 403 regardless of server bind address — see
  `app/api/documents.py`). This contains accidental network exposure; it
  is *not* authentication. Authentication plus per-user ownership
  enforcement are **mandatory before any wider deployment**, and
  browser-side Phase 8 `document_processing` consent must never be
  represented as backend access control.
- Synchronous processing (no worker queue); status lifecycle is
  `processing → completed` within the request, failures persist nothing.
- Text-layer PDFs only; scanned documents need a future OCR phase.

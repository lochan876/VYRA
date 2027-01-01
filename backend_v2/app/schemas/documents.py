"""Response schemas for medical-document endpoints (Phase 10).

Findings deliberately expose no severity or reference-range values: VYRA
performs educational extraction only and never clinically classifies
results. ``source_excerpt``/``line_number`` are internal provenance kept
in backend metadata (Phase 10 Q2 decision), not part of the canonical
specialist output schema.
"""

from pydantic import BaseModel, Field


class DocumentSummaryResponse(BaseModel):
    id: str
    user_id: str
    original_filename: str
    mime_type: str
    file_size: int
    processing_status: str
    created_at: str | None = None


class FindingResponse(BaseModel):
    id: str
    title: str
    description: str
    category: str
    value: str | None = None
    unit: str | None = None
    severity: None = None
    reference_range: None = None
    source_excerpt: str | None = None
    line_number: int | None = None


class ReportResponse(BaseModel):
    id: str
    title: str
    processing_status: str
    extracted_text: str | None = None
    summary: str | None = None
    uncertainties: list[str] = Field(default_factory=list)
    safety_note: str | None = None
    integrity: dict | None = None
    provenance: dict | None = None


class DocumentDetailResponse(BaseModel):
    document: DocumentSummaryResponse
    report: ReportResponse | None = None
    findings: list[FindingResponse] = Field(default_factory=list)


class IntegrityResponse(BaseModel):
    document_id: str
    stored_sha256: str | None = None
    computed_sha256: str | None = None
    matches: bool
    reason: str

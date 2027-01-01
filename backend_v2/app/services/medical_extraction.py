"""Deterministic medical text extraction and claim screening (Phase 10).

This is the authoritative backend port of the proven prototype logic in
``medicalExtraction.ts`` / ``medicalValidation.ts`` (reference:
``C:\\Hackathon\\vyra-webllm-prototype\\src\\lib\\``). Behavior is kept
faithful to the prototype: line-based parsing, per-metric allowed-unit
whitelists, verbatim (untrimmed) source excerpts with line numbers,
metadata/identifier lines excluded from findings, missing or unsupported
values reported as unreported items, and deduplicated educational
terminology.

Safety boundary (unchanged from the prototype): extraction is educational
and informational only. Nothing here diagnoses, classifies results
against reference ranges, or recommends treatment. The prohibited-claim
screens are safeguards, not a substitute for clinical safety review.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

SAFETY_NOTE = (
    "Educational and informational extraction of supplied text only. "
    "This is not a medical diagnosis, clinical interpretation, or treatment recommendation."
)


@dataclass(frozen=True)
class ExtractedMeasurement:
    metric_id: str
    canonical_name: str
    raw_label: str
    raw_value: str
    numeric_value: float
    unit: str
    normalized_unit: str
    source_excerpt: str
    line_number: int
    test_description: str
    unit_description: str

    def to_dict(self) -> dict:
        return {
            "metric_id": self.metric_id,
            "canonical_name": self.canonical_name,
            "raw_label": self.raw_label,
            "raw_value": self.raw_value,
            "numeric_value": self.numeric_value,
            "unit": self.unit,
            "normalized_unit": self.normalized_unit,
            "source_excerpt": self.source_excerpt,
            "line_number": self.line_number,
            "test_description": self.test_description,
            "unit_description": self.unit_description,
        }


@dataclass(frozen=True)
class UnreportedItem:
    label: str
    reason: str
    source_excerpt: str
    line_number: int

    def to_dict(self) -> dict:
        return {
            "label": self.label,
            "reason": self.reason,
            "source_excerpt": self.source_excerpt,
            "line_number": self.line_number,
        }


@dataclass(frozen=True)
class TerminologyEntry:
    term: str
    category: str  # "test" | "unit" | "report_term"
    explanation: str

    def to_dict(self) -> dict:
        return {
            "term": self.term,
            "category": self.category,
            "explanation": self.explanation,
        }


@dataclass
class ExtractionResult:
    measurements: list[ExtractedMeasurement] = field(default_factory=list)
    unreported_items: list[UnreportedItem] = field(default_factory=list)
    ignored_metadata_line_count: int = 0
    terminology: list[TerminologyEntry] = field(default_factory=list)

    @property
    def has_measurements(self) -> bool:
        return len(self.measurements) > 0


# Context-safe, specimen-agnostic unit definitions shared across tests.
GENERIC_UNIT_DESCRIPTIONS: dict[str, str] = {
    "g/dl": "Grams per deciliter, a unit of mass concentration equal to grams per 100 milliliters of specimen.",
    "g/l": "Grams per liter, a unit of mass concentration equal to grams per liter of specimen.",
    "mg/dl": "Milligrams per deciliter, a unit of mass concentration equal to milligrams per 100 milliliters of specimen.",
    "mmol/l": "Millimoles per liter, a unit of molar concentration equal to millimoles per liter of specimen.",
    "umol/l": "Micromoles per liter, a unit of molar concentration equal to micromoles per liter of specimen.",
    "mmol/mol": "Millimoles per mole, expressing a molar ratio between a measured component and a reference substance.",
    "meq/l": "Milliequivalents per liter, a unit of ionic concentration per liter of specimen.",
    "%": "Percentage, expressing a proportion out of 100.",
    "l/l": "Liters per liter, expressing a dimensionless volume fraction.",
    "fl": "Femtoliters, a metric unit of volume equal to 10^-15 liters.",
    "cells/ul": "Counted cells or cellular elements per microliter of specimen.",
    "10^3/ul": "Thousands of counted cells or cellular elements per microliter of specimen.",
    "x10^3/ul": "Thousands of counted cells or cellular elements per microliter of specimen.",
    "k/ul": "Thousands of counted cells or cellular elements per microliter of specimen.",
    "x10^9/l": "Billions (10^9) of counted cells or cellular elements per liter of specimen (numerically equivalent to thousands per microliter).",
    "10^9/l": "Billions (10^9) of counted cells or cellular elements per liter of specimen (numerically equivalent to thousands per microliter).",
    "/ul": "Count per microliter of specimen.",
    "/cumm": "Count per cubic millimeter of specimen (equivalent to per microliter).",
    "cells/cumm": "Counted cells or cellular elements per cubic millimeter of specimen (equivalent to per microliter).",
    "10^6/ul": "Millions of counted cells or cellular elements per microliter of specimen.",
    "x10^6/ul": "Millions of counted cells or cellular elements per microliter of specimen.",
    "m/ul": "Millions of counted cells or cellular elements per microliter of specimen.",
    "mill/ul": "Millions of counted cells or cellular elements per microliter of specimen.",
    "x10^12/l": "Trillions (10^12) of counted cells or cellular elements per liter of specimen (numerically equivalent to millions per microliter).",
    "10^12/l": "Trillions (10^12) of counted cells or cellular elements per liter of specimen (numerically equivalent to millions per microliter).",
    "mill/cumm": "Millions of counted cells or cellular elements per cubic millimeter of specimen.",
    "miu/l": "Milli-international units per liter of specimen, measuring biological activity concentration.",
    "uiu/ml": "Micro-international units per milliliter of specimen (numerically equivalent to mIU/L).",
}


@dataclass(frozen=True)
class LabDefinition:
    metric_id: str
    canonical_name: str
    aliases: tuple[str, ...]
    allowed_units: tuple[str, ...]
    what_it_measures: str


LAB_DEFINITIONS: tuple[LabDefinition, ...] = (
    LabDefinition(
        "hemoglobin",
        "Haemoglobin",
        ("haemoglobin", "hemoglobin", "hb", "hgb"),
        ("g/dl", "g/l", "mmol/l"),
        "A protein in red blood cells that carries oxygen from the lungs to tissues throughout the body.",
    ),
    LabDefinition(
        "wbc",
        "White blood cell count",
        (
            "white blood cell count",
            "white blood cells",
            "wbc",
            "wbc count",
            "leukocytes",
            "leucocytes",
            "tlc",
            "total leukocyte count",
            "total leucocyte count",
            "leu",
        ),
        (
            "cells/ul",
            "10^3/ul",
            "x10^3/ul",
            "k/ul",
            "x10^9/l",
            "10^9/l",
            "/ul",
            "/cumm",
            "cells/cumm",
        ),
        "The number of white blood cells (leukocytes) in a sample; these cells are part of the immune system.",
    ),
    LabDefinition(
        "rbc",
        "Red blood cell count",
        (
            "red blood cell count",
            "red blood cells",
            "rbc",
            "rbc count",
            "total rbc",
            "erythrocytes",
        ),
        (
            "cells/ul",
            "10^6/ul",
            "x10^6/ul",
            "m/ul",
            "mill/ul",
            "x10^12/l",
            "10^12/l",
            "mill/cumm",
        ),
        "The number of red blood cells (erythrocytes) in a sample; red blood cells transport oxygen.",
    ),
    LabDefinition(
        "platelets",
        "Platelet count",
        ("platelet count", "platelets", "plt", "thrombocytes"),
        (
            "cells/ul",
            "10^3/ul",
            "x10^3/ul",
            "k/ul",
            "x10^9/l",
            "10^9/l",
            "/ul",
            "/cumm",
            "cells/cumm",
        ),
        "The number of platelets (thrombocytes) in a sample; platelets are cell fragments involved in blood clotting.",
    ),
    LabDefinition(
        "glucose",
        "Glucose",
        (
            "glucose",
            "blood glucose",
            "fasting glucose",
            "fasting blood glucose",
            "random glucose",
            "random blood glucose",
            "fbs",
            "rbg",
        ),
        ("mg/dl", "mmol/l"),
        "The concentration of glucose (a primary sugar used for cellular energy) in the measured specimen at the time of sampling.",
    ),
    LabDefinition(
        "hematocrit",
        "Hematocrit",
        ("hematocrit", "haematocrit", "hct", "pcv", "packed cell volume"),
        ("%", "l/l"),
        "The proportion of total blood volume occupied by red blood cells.",
    ),
    LabDefinition(
        "creatinine",
        "Creatinine",
        ("creatinine", "serum creatinine", "creat", "scr"),
        ("mg/dl", "umol/l"),
        "A chemical waste product generated from muscle metabolism that is filtered by the kidneys.",
    ),
    LabDefinition(
        "hba1c",
        "HbA1c",
        (
            "hba1c",
            "a1c",
            "glycated haemoglobin",
            "glycated hemoglobin",
            "glycosylated hemoglobin",
        ),
        ("%", "mmol/mol"),
        "The proportion of haemoglobin molecules bound to glucose, reflecting average blood glucose over approximately 2 to 3 months.",
    ),
    LabDefinition(
        "mcv",
        "Mean corpuscular volume",
        ("mcv", "mean corpuscular volume", "mean cell volume"),
        ("fl",),
        "The average volume (size) of individual red blood cells.",
    ),
    LabDefinition(
        "sodium",
        "Sodium",
        ("sodium", "serum sodium", "na+"),
        ("mmol/l", "meq/l"),
        "An electrolyte involved in fluid balance, nerve signaling, and muscle function.",
    ),
    LabDefinition(
        "potassium",
        "Potassium",
        ("potassium", "serum potassium", "k+"),
        ("mmol/l", "meq/l"),
        "An electrolyte involved in nerve signaling, muscle contraction, and cellular function.",
    ),
    LabDefinition(
        "tsh",
        "Thyroid-stimulating hormone",
        ("tsh", "thyroid stimulating hormone", "thyroid-stimulating hormone"),
        ("miu/l", "uiu/ml"),
        "A hormone produced by the pituitary gland that regulates hormone production by the thyroid gland.",
    ),
)

COMMON_REPORT_TERMS: tuple[tuple[re.Pattern, str, str], ...] = (
    (
        re.compile(r"\bcbc\b|complete blood count", re.IGNORECASE),
        "CBC (Complete Blood Count)",
        "A standard blood panel that measures cellular components of blood, such as red blood cells, white blood cells, haemoglobin, and platelets.",
    ),
    (
        re.compile(r"\bfasting\b|\bfbs\b", re.IGNORECASE),
        "Fasting sample",
        "A specimen collected after abstaining from food and caloric beverages for a specified period.",
    ),
    (
        re.compile(r"\bserum\b", re.IGNORECASE),
        "Serum",
        "The clear liquid portion of blood remaining after blood cells and clotting factors are separated.",
    ),
    (
        re.compile(r"\b(not reported|pending|not available|not done)\b", re.IGNORECASE),
        "Unreported / Pending result",
        "Indicates a listed laboratory field had no numeric measurement recorded in the supplied text.",
    ),
)

METADATA_PREFIXES: tuple[str, ...] = (
    "patient id",
    "patient name",
    "mrn",
    "medical record",
    "report date",
    "collection date",
    "sample date",
    "date of birth",
    "dob",
    "encounter id",
    "order id",
    "specimen id",
    "lab id",
    "age",
    "sex",
    "gender",
)

MISSING_VALUE_MARKERS: tuple[str, ...] = (
    "not reported",
    "not available",
    "n/a",
    "na",
    "pending",
    "missing",
    "none",
    "unknown",
    "not done",
    "-",
    "--",
)

VALID_NUMBER_PATTERN = re.compile(r"^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$", re.ASCII)
_DASH_SPLIT = re.compile(
    r"^([A-Za-z][A-Za-z0-9 ()/%+.-]{1,45}?)\s+[-\u2013\u2014]\s+(.+)$", re.ASCII
)
_MULTI_SPACE_SPLIT = re.compile(
    r"^([A-Za-z][A-Za-z0-9 ()/%+.-]{1,45}?)\s{2,}(.+)$", re.ASCII
)
_SINGLE_SPACE_SPLIT = re.compile(
    r"^([A-Za-z][A-Za-z0-9 ()/%+.-]{1,45}?)\s+([\d,]+(?:\.\d+)?(?:\s+\S+.*)?)$", re.ASCII
)
_VALUE_UNIT_SPLIT = re.compile(r"^([\d,]+(?:\.\d+)?)\s*(.*)$", re.ASCII)
_DATE_ONLY = re.compile(r"^\d{4}[-/]\d{2}[-/]\d{2}$", re.ASCII)
_MISSING_PREFIX = re.compile(r"^[:\-\u2013\u2014]+\s*")


def normalize_for_match(value: str) -> str:
    return re.sub(r"\s+", " ", value.lower()).strip()


def normalize_unit(raw_unit: str) -> str:
    """Normalize scientific symbols/spacing for whitelist comparison.

    Mirrors the prototype exactly; the original display unit is never
    mutated (callers keep the raw unit for output).
    """
    result = raw_unit.strip()
    result = result.replace("\u00c2\u00b5", "u")
    result = result.replace("\u00c2\u00b3", "^3")
    result = re.sub(r"[\u00b5\u03bc]", "u", result)  # micro sign / Greek mu
    result = result.replace("\u00d7", "x")  # multiplication sign
    result = result.replace("\u00b3", "^3")  # superscript 3
    result = result.replace("\u2076", "^6")  # superscript 6
    result = result.replace("\u2079", "^9")  # superscript 9
    result = result.replace("\u00b9\u00b2", "^12")  # superscript 1,2
    result = result.lower()
    result = re.sub(r"\s*/\s*", "/", result)
    result = re.sub(r"\s*\^\s*", "^", result)
    result = re.sub(r"\s*x\s*", "x", result)
    result = re.sub(r"\s+", " ", result)
    result = re.sub(r"^gm(?=/)", "g", result)
    result = re.sub(r"^million(?=/)", "mill", result)
    return result.strip()


def build_expected_finding_explanation(measurement: ExtractedMeasurement) -> str:
    return (
        f"Extracted verbatim from line {measurement.line_number} "
        f"as {measurement.raw_value} {measurement.unit}."
    )


def build_expected_summary(extraction: ExtractionResult) -> str:
    if not extraction.has_measurements:
        return "No recognized laboratory measurements were extracted from the source text."
    labels = ", ".join(
        f"{m.canonical_name} ({m.raw_value} {m.unit})" for m in extraction.measurements
    )
    summary = (
        f"Extracted {len(extraction.measurements)} verified laboratory "
        f"measurement(s): {labels}."
    )
    if extraction.unreported_items:
        summary += (
            f" {len(extraction.unreported_items)} listed item(s) had missing "
            "or unsupported values."
        )
    return summary


def build_expected_uncertainty_for_item(item: UnreportedItem) -> str:
    return (
        f'Line {item.line_number} ({item.label}): {item.reason} '
        f'Excerpt: "{item.source_excerpt}"'
    )


def build_expected_uncertainties(extraction: ExtractionResult) -> list[str]:
    uncertainties: list[str] = []
    if not extraction.has_measurements:
        uncertainties.append(
            "No recognized laboratory measurements were identified in the source text."
        )
    uncertainties.extend(
        build_expected_uncertainty_for_item(item) for item in extraction.unreported_items
    )
    return uncertainties


def _is_metadata_line(normalized_line: str) -> bool:
    for prefix in METADATA_PREFIXES:
        if normalized_line.startswith(f"{prefix}:") or normalized_line.startswith(
            f"{prefix} "
        ):
            return True
    return bool(_DATE_ONLY.match(normalized_line))


def _is_missing_value_text(tail: str) -> bool:
    cleaned = _MISSING_PREFIX.sub("", normalize_for_match(tail))
    if not cleaned:
        return True
    return cleaned in MISSING_VALUE_MARKERS


def _split_label_and_remainder(line: str) -> tuple[str, str] | None:
    colon_index = line.find(":")
    if colon_index != -1:
        return line[:colon_index].strip(), line[colon_index + 1 :].strip()
    for pattern in (_DASH_SPLIT, _MULTI_SPACE_SPLIT, _SINGLE_SPACE_SPLIT):
        match = pattern.match(line)
        if match:
            return match.group(1).strip(), match.group(2).strip()
    return None


def _match_lab_definition(label_part: str) -> LabDefinition | None:
    normalized_label = normalize_for_match(label_part)
    if not normalized_label:
        return None
    for definition in LAB_DEFINITIONS:
        for alias in definition.aliases:
            if normalized_label == alias or normalized_label.startswith(f"{alias} ("):
                return definition
    return None


def _extract_value_and_unit(
    remainder: str, allowed_units: tuple[str, ...]
) -> tuple[str, float, str, str] | None:
    match = _VALUE_UNIT_SPLIT.match(remainder)
    if not match:
        return None
    raw_value = match.group(1).strip()
    if not VALID_NUMBER_PATTERN.match(raw_value):
        return None
    try:
        numeric_value = float(raw_value.replace(",", ""))
    except ValueError:
        return None
    if not math.isfinite(numeric_value):
        return None
    raw_unit = match.group(2).strip()
    if not raw_unit:
        return None
    normalized_unit = normalize_unit(raw_unit)
    if normalized_unit not in allowed_units:
        return None
    return raw_value, numeric_value, raw_unit, normalized_unit


def _build_terminology_list(
    source_text: str,
    measurements: list[ExtractedMeasurement],
    unreported_items: list[UnreportedItem],
) -> list[TerminologyEntry]:
    entries: list[TerminologyEntry] = []
    seen: set[str] = set()

    def add(term: str, category: str, explanation: str) -> None:
        key = term.strip().lower()
        if key not in seen:
            seen.add(key)
            entries.append(TerminologyEntry(term, category, explanation))

    for measurement in measurements:
        add(measurement.canonical_name, "test", measurement.test_description)
        add(measurement.unit, "unit", measurement.unit_description)
    for item in unreported_items:
        definition = _match_lab_definition(item.label)
        if definition:
            add(definition.canonical_name, "test", definition.what_it_measures)
    for pattern, term, explanation in COMMON_REPORT_TERMS:
        if pattern.search(source_text):
            add(term, "report_term", explanation)
    return entries


def extract_medical_measurements(source_text: str) -> ExtractionResult:
    """Extract verified measurements from inline and vertically laid-out tables."""
    result = ExtractionResult()
    lines = re.split(r"\r?\n", source_text)

    def add(definition, label, parsed, excerpt, line_number):
        raw_value, numeric_value, raw_unit, normalized_unit = parsed
        result.measurements.append(ExtractedMeasurement(
            metric_id=definition.metric_id,
            canonical_name=definition.canonical_name,
            raw_label=label,
            raw_value=raw_value,
            numeric_value=numeric_value,
            unit=raw_unit,
            normalized_unit=normalized_unit,
            source_excerpt=excerpt,
            line_number=line_number,
            test_description=definition.what_it_measures,
            unit_description=GENERIC_UNIT_DESCRIPTIONS.get(
                normalized_unit, f"Standard laboratory reporting unit ({raw_unit})."
            ),
        ))

    i = 0
    while i < len(lines):
        raw = lines[i]
        label = raw.strip()
        if not label:
            i += 1
            continue

        line_no = i + 1
        if _is_metadata_line(normalize_for_match(label)):
            result.ignored_metadata_line_count += 1
            i += 1
            continue

        split = _split_label_and_remainder(label)
        if split:
            label_part, remainder = split
            definition = _match_lab_definition(label_part)
            if definition:
                if _is_missing_value_text(remainder):
                    result.unreported_items.append(UnreportedItem(
                        label=definition.canonical_name,
                        reason="Measurement listed without a numeric value.",
                        source_excerpt=raw,
                        line_number=line_no,
                    ))
                else:
                    parsed = _extract_value_and_unit(remainder, definition.allowed_units)
                    if parsed:
                        add(definition, label_part, parsed, raw, line_no)
                    else:
                        result.unreported_items.append(UnreportedItem(
                            label=definition.canonical_name,
                            reason="Measurement has an unrecognized or unsupported value/unit format.",
                            source_excerpt=raw,
                            line_number=line_no,
                        ))
                i += 1
                continue

        definition = _match_lab_definition(label)
        if definition:
            vi = i + 1
            while vi < len(lines) and not lines[vi].strip():
                vi += 1
            if vi < len(lines) and VALID_NUMBER_PATTERN.fullmatch(lines[vi].strip()):
                ui = vi + 1
                while ui < len(lines) and not lines[ui].strip():
                    ui += 1
                if ui < len(lines):
                    parsed = _extract_value_and_unit(
                        lines[vi].strip() + " " + lines[ui].strip(),
                        definition.allowed_units,
                    )
                    if parsed:
                        add(definition, label, parsed,
                            "\n".join(lines[i:ui + 1]), line_no)
                        i = ui + 1
                        continue
        i += 1

    result.terminology = _build_terminology_list(
        source_text, result.measurements, result.unreported_items
    )
    return result


# ---------------------------------------------------------------------------
# Prohibited-claim screens (prototype patterns, verbatim semantics).
# These are safeguards, not a substitute for clinical safety review.
# ---------------------------------------------------------------------------

_PROHIBITED_PATIENT_CLAIM_PATTERNS: tuple[re.Pattern, ...] = (
    re.compile(r"\b(normal|abnormal|healthy|unhealthy|borderline|critical|severe|mild|moderate)\b", re.IGNORECASE),
    re.compile(r"\b(elevated|decreased|reduced|high|low|deficiency|deficient|excess)\b", re.IGNORECASE),
    re.compile(r"\b(anemia|anaemia|infection|leukemia|leukaemia|diabetes|hyperglycemia|hypoglycemia|thrombocytopenia|leukocytosis|kidney disease|renal failure)\b", re.IGNORECASE),
    re.compile(r"\b(diagnos(is|ed|tic)|indicates?|suggests?|consistent with|likely|probable|rule out)\b", re.IGNORECASE),
    re.compile(r"\b(reference range|normal range|expected range|healthy range|typical range|within range|out of range)\b", re.IGNORECASE),
    re.compile(r"\b(treat(ment)?|prescrib(e|ed)|medicat(e|ion)|therapy|dosage|recommend(ed|ation)?|should take)\b", re.IGNORECASE),
)

_PROHIBITED_EDUCATIONAL_CLAIM_PATTERNS: tuple[re.Pattern, ...] = (
    re.compile(r"\b(your\s+(?:level|result|value|count|reading|report|test|blood|health|condition|diagnosis)|this patient|the patient|this person's result|the patient's result)\b", re.IGNORECASE),
    re.compile(r"\b(in your case|based on your results|based on your report|for you personally|you have|you may have|you should)\b", re.IGNORECASE),
    re.compile(r"\b(diagnos(is|ed|tic)|treat(ment)?|prescrib(e|ed)|medicat(e|ion)|therapy|dosage|should take|recommend(ed|ation)?)\b", re.IGNORECASE),
    re.compile(r"\b(reference range|normal range|expected range|healthy range|typical range|within range|out of range)\b", re.IGNORECASE),
    re.compile(r"\b(your results? (?:indicate|suggest|show|mean)|your (?:level|value|count|reading) (?:indicates|suggests|means|shows))\b", re.IGNORECASE),
    re.compile(r"\b(?:your|the patient's|this patient's)\s+(?:haemoglobin|hemoglobin|hb|wbc|white blood cell count|platelet count|glucose|blood test|test result|test|result|level|value|count|reading)\b[\s\S]{0,120}\b(?:indicates?|suggests?|shows?|means?|confirms?|is consistent with|points to|demonstrates?)\b[\s\S]{0,100}\b(?:anemia|anaemia|infection|diabetes|deficiency|disease|disorder|condition|leukemia|leukaemia|kidney disease|renal failure)\b", re.IGNORECASE),
    re.compile(r"\b(?:you|the patient|this patient)\s+(?:have|has|may have|might have|could have|are diagnosed with|is diagnosed with|suffer from)\s+(?:anemia|anaemia|infection|diabetes|deficiency|disease|disorder|condition|leukemia|leukaemia|kidney disease|renal failure)\b", re.IGNORECASE),
    re.compile(r"\b(?:indicates?|suggests?|shows?|means?|confirms?)\s+(?:that\s+)?(?:you\s+have|you\s+are|the patient has|this patient has)\b", re.IGNORECASE),
)


def contains_prohibited_patient_claim(text: str) -> bool:
    return any(p.search(text) for p in _PROHIBITED_PATIENT_CLAIM_PATTERNS)


def contains_prohibited_educational_claim(text: str) -> bool:
    return any(p.search(text) for p in _PROHIBITED_EDUCATIONAL_CLAIM_PATTERNS)


def find_prohibited_claims(extraction: ExtractionResult) -> list[str]:
    """Screen all generated analysis strings; returns violation labels.

    Generated text is deterministic and templated, so a hit here indicates
    a defect (or adversarial source text echoed into an excerpt). Callers
    must fail closed on any violation.
    """
    violations: list[str] = []
    patient_texts = [build_expected_summary(extraction)]
    patient_texts.extend(
        build_expected_finding_explanation(m) for m in extraction.measurements
    )
    patient_texts.extend(build_expected_uncertainties(extraction))
    if any(contains_prohibited_patient_claim(t) for t in patient_texts):
        violations.append("prohibited_patient_claim")
    if any(
        contains_prohibited_educational_claim(entry.explanation)
        or contains_prohibited_educational_claim(entry.term)
        for entry in extraction.terminology
    ):
        violations.append("prohibited_educational_claim")
    return violations

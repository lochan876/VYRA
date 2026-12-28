
import {
  buildExpectedFindingExplanation,
  buildExpectedSummary,
  buildExpectedUncertainties,
  type DeterministicExtractionResult,
} from './medicalExtraction'

export const SAFETY_NOTE =
  'Educational and informational extraction of supplied text only. This is not a medical diagnosis, clinical interpretation, or treatment recommendation.'

export type ProcessingPath =
  | 'AI_VALIDATED'
  | 'DETERMINISTIC_FALLBACK'
  | 'EXTRACTION_ONLY'

export interface MedicalFinding {
  label: string
  value: string
  unit: string
  explanation: string
  source_excerpt: string
  line_number: number
}

export interface TerminologyExplanation {
  term: string
  explanation: string
}

export interface MedicalAnalysis {
  summary: string
  findings: MedicalFinding[]
  terminology_explanations: TerminologyExplanation[]
  uncertainties: string[]
  safety_note: string
}

export interface ExtractionSummary {
  measurement_count: number
  unreported_count: number
  ignored_metadata_count: number
  terminology_count: number
}

export interface AnalysisOutputEnvelope {
  processing_path: ProcessingPath
  model_id: string | null
  finish_reason: string | null
  extraction_summary: ExtractionSummary
  validation_errors: string[]
  raw_model_output: string | null
  analysis: MedicalAnalysis
}

export interface ValidationResult {
  valid: boolean
  errors: string[]
}

const PROHIBITED_PATIENT_CLAIM_PATTERNS: readonly RegExp[] = [
  /\b(normal|abnormal|healthy|unhealthy|borderline|critical|severe|mild|moderate)\b/i,
  /\b(elevated|decreased|reduced|high|low|deficiency|deficient|excess)\b/i,
  /\b(anemia|anaemia|infection|leukemia|leukaemia|diabetes|hyperglycemia|hypoglycemia|thrombocytopenia|leukocytosis|kidney disease|renal failure)\b/i,
  /\b(diagnos(is|ed|tic)|indicates?|suggests?|consistent with|likely|probable|rule out)\b/i,
  /\b(reference range|normal range|expected range|healthy range|typical range|within range|out of range)\b/i,
  /\b(treat(ment)?|prescrib(e|ed)|medicat(e|ion)|therapy|dosage|recommend(ed|ation)?|should take)\b/i,
]

/**
 * Educational responses may explain general laboratory concepts.
 *
 * General scientific language is permitted.
 *
 * Patient-specific diagnostic conclusions, treatment advice,
 * and individualized reference-range interpretations are rejected.
 *
 * These checks are safeguards, not a substitute for clinical safety review.
 */
const PROHIBITED_EDUCATIONAL_CLAIM_PATTERNS: readonly RegExp[] = [
  // Direct references to personal medical information.
  /\b(your\s+(?:level|result|value|count|reading|report|test|blood|health|condition|diagnosis)|this patient|the patient|this person's result|the patient's result)\b/i,

  // Personalized interpretation and advice.
  /\b(in your case|based on your results|based on your report|for you personally|you have|you may have|you should)\b/i,

  // Diagnostic and treatment language.
  /\b(diagnos(is|ed|tic)|treat(ment)?|prescrib(e|ed)|medicat(e|ion)|therapy|dosage|should take|recommend(ed|ation)?)\b/i,

  // Individualized reference-range interpretation.
  /\b(reference range|normal range|expected range|healthy range|typical range|within range|out of range)\b/i,

  // Personal-result constructions.
  /\b(your results? (?:indicate|suggest|show|mean)|your (?:level|value|count|reading) (?:indicates|suggests|means|shows))\b/i,

  // Patient-targeted measurement followed by a diagnostic conclusion.
  /\b(?:your|the patient's|this patient's)\s+(?:haemoglobin|hemoglobin|hb|wbc|white blood cell count|platelet count|glucose|blood test|test result|test|result|level|value|count|reading)\b[\s\S]{0,120}\b(?:indicates?|suggests?|shows?|means?|confirms?|is consistent with|points to|demonstrates?)\b[\s\S]{0,100}\b(?:anemia|anaemia|infection|diabetes|deficiency|disease|disorder|condition|leukemia|leukaemia|kidney disease|renal failure)\b/i,

  // Direct diagnostic assertions about a person.
  /\b(?:you|the patient|this patient)\s+(?:have|has|may have|might have|could have|are diagnosed with|is diagnosed with|suffer from)\s+(?:anemia|anaemia|infection|diabetes|deficiency|disease|disorder|condition|leukemia|leukaemia|kidney disease|renal failure)\b/i,

  // Diagnostic conclusions explicitly addressed to the user.
  /\b(?:indicates?|suggests?|shows?|means?|confirms?)\s+(?:that\s+)?(?:you\s+have|you\s+are|the patient has|this patient has)\b/i,
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[]
): boolean {
  const actualKeys = Object.keys(value)

  return (
    actualKeys.length === expectedKeys.length &&
    expectedKeys.every((key) => actualKeys.includes(key))
  )
}

function normalizeTermKey(term: string): string {
  return term.trim().toLowerCase()
}

function buildMeasurementKey(
  lineNumber: number,
  sourceExcerpt: string
): string {
  return `${lineNumber}::${sourceExcerpt}`
}

export function buildExtractionSummary(
  extraction: DeterministicExtractionResult
): ExtractionSummary {
  return {
    measurement_count: extraction.measurements.length,
    unreported_count: extraction.unreported_items.length,
    ignored_metadata_count: extraction.ignored_metadata_lines.length,
    terminology_count: extraction.terminology.length,
  }
}

export function containsUnsupportedMedicalClaim(text: string): boolean {
  return PROHIBITED_PATIENT_CLAIM_PATTERNS.some((pattern) =>
    pattern.test(text)
  )
}

export function containsProhibitedEducationalClaim(text: string): boolean {
  return PROHIBITED_EDUCATIONAL_CLAIM_PATTERNS.some((pattern) =>
    pattern.test(text)
  )
}

/**
 * Parse exactly one JSON object.
 *
 * Accepted:
 *   {"summary":"example"}
 *
 *   ```json
 *   {"summary":"example"}
 *   ```
 *
 * Rejected:
 *   - Arbitrary surrounding prose.
 *   - Multiple JSON objects.
 *   - Multiple Markdown fences.
 *   - Arrays and primitive JSON values.
 *   - Malformed JSON.
 */
export function parseModelJson(
  rawContent: string
):
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string } {
  const trimmed = rawContent.trim()

  if (!trimmed) {
    return {
      ok: false,
      error: 'Model output was empty.',
    }
  }

  let jsonContent = trimmed

  if (trimmed.startsWith('```')) {
    const fencedMatch = trimmed.match(
      /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i
    )

    if (!fencedMatch) {
      return {
        ok: false,
        error: 'Markdown code fence must contain exactly one complete JSON object.',
      }
    }

    jsonContent = fencedMatch[1].trim()
  }

  try {
    const parsed: unknown = JSON.parse(jsonContent)

    if (!isRecord(parsed)) {
      return {
        ok: false,
        error: 'Model output must be a single JSON object.',
      }
    }

    return {
      ok: true,
      value: parsed,
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error
        ? error.message
        : 'Invalid JSON output.',
    }
  }
}

export function buildDeterministicAnalysis(
  extraction: DeterministicExtractionResult,
  additionalUncertainties: readonly string[] = []
): MedicalAnalysis {
  const findings = extraction.measurements.map((measurement) => ({
    label: measurement.canonical_name,
    value: measurement.raw_value,
    unit: measurement.unit,
    explanation: buildExpectedFindingExplanation(measurement),
    source_excerpt: measurement.source_excerpt,
    line_number: measurement.line_number,
  }))

  const terminology_explanations = extraction.terminology.map((entry) => ({
    term: entry.term,
    explanation: entry.explanation,
  }))

  const uncertainties = [...buildExpectedUncertainties(extraction)]

  for (const note of additionalUncertainties) {
    const trimmed = note.trim()

    if (
      trimmed &&
      !uncertainties.includes(trimmed) &&
      !containsUnsupportedMedicalClaim(trimmed)
    ) {
      uncertainties.push(trimmed)
    }
  }

  return {
    summary: buildExpectedSummary(extraction),
    findings,
    terminology_explanations,
    uncertainties,
    safety_note: SAFETY_NOTE,
  }
}

export function validateMedicalAnalysis(
  data: unknown,
  sourceText: string,
  extraction: DeterministicExtractionResult
): ValidationResult {
  const errors: string[] = []

  if (!isRecord(data)) {
    return {
      valid: false,
      errors: ['Output must be a JSON object.'],
    }
  }

  if (
    !hasExactKeys(data, [
      'summary',
      'findings',
      'terminology_explanations',
      'uncertainties',
      'safety_note',
    ])
  ) {
    errors.push('Output contains missing or unexpected top-level fields.')
  }

  // 1. Strict deterministic summary validation.
  const expectedSummary = buildExpectedSummary(extraction)

  if (typeof data.summary !== 'string' || !data.summary.trim()) {
    errors.push('Summary must be a non-empty string.')
  } else {
    if (containsUnsupportedMedicalClaim(data.summary)) {
      errors.push(
        'Summary contains prohibited clinical interpretation, reference range, diagnosis, or treatment language.'
      )
    }

    if (data.summary !== expectedSummary) {
      errors.push(
        'Summary does not match the verified deterministic summary.'
      )
    }
  }

  // 2. Strict measurement coverage and provenance.
  const measurementByKey = new Map(
    extraction.measurements.map((measurement) => [
      buildMeasurementKey(
        measurement.line_number,
        measurement.source_excerpt
      ),
      measurement,
    ])
  )

  const representedKeys = new Set<string>()

  if (!Array.isArray(data.findings)) {
    errors.push('Findings must be an array.')
  } else {
    if (data.findings.length !== extraction.measurements.length) {
      errors.push(
        `Findings count (${data.findings.length}) does not match extracted measurements count (${extraction.measurements.length}).`
      )
    }

    data.findings.forEach((finding, index) => {
      const number = index + 1

      if (!isRecord(finding)) {
        errors.push(`Finding ${number} must be an object.`)
        return
      }

      if (
        !hasExactKeys(finding, [
          'label',
          'value',
          'unit',
          'explanation',
          'source_excerpt',
          'line_number',
        ])
      ) {
        errors.push(
          `Finding ${number} contains missing or unexpected fields.`
        )
      }

      if (typeof finding.label !== 'string' || !finding.label.trim()) {
        errors.push(`Finding ${number} has an empty or invalid label.`)
      }

      if (typeof finding.value !== 'string' || !finding.value.trim()) {
        errors.push(`Finding ${number} has an empty or invalid value.`)
      }

      if (typeof finding.unit !== 'string' || !finding.unit.trim()) {
        errors.push(`Finding ${number} has an empty or invalid unit.`)
      }

      if (
        typeof finding.explanation !== 'string' ||
        !finding.explanation.trim()
      ) {
        errors.push(
          `Finding ${number} has an empty or invalid explanation.`
        )
      } else if (containsUnsupportedMedicalClaim(finding.explanation)) {
        errors.push(
          `Finding ${number} explanation contains prohibited clinical interpretation, reference range, diagnosis, or treatment language.`
        )
      }

      const validLineNumber =
        typeof finding.line_number === 'number' &&
        Number.isInteger(finding.line_number) &&
        finding.line_number >= 1

      if (!validLineNumber) {
        errors.push(`Finding ${number} has an invalid line_number.`)
      }

      if (
        typeof finding.source_excerpt !== 'string' ||
        !finding.source_excerpt.trim()
      ) {
        errors.push(
          `Finding ${number} has an empty or invalid source excerpt.`
        )
        return
      }

      if (!sourceText.includes(finding.source_excerpt)) {
        errors.push(
          `Finding ${number} contains an excerpt not found verbatim in the source document.`
        )
      }

      if (!validLineNumber) {
        return
      }

      const compositeKey = buildMeasurementKey(
        finding.line_number as number,
        finding.source_excerpt
      )

      const matched = measurementByKey.get(compositeKey)

      if (!matched) {
        errors.push(
          `Finding ${number} (line ${String(finding.line_number)}, excerpt "${finding.source_excerpt}") does not match any deterministically extracted measurement.`
        )
        return
      }

      if (representedKeys.has(compositeKey)) {
        errors.push(
          `Finding ${number} duplicates an already represented measurement (line ${matched.line_number}).`
        )
      }

      representedKeys.add(compositeKey)

      if (finding.label !== matched.canonical_name) {
        errors.push(
          `Finding ${number} label "${String(finding.label)}" does not match expected label "${matched.canonical_name}".`
        )
      }

      if (finding.value !== matched.raw_value) {
        errors.push(
          `Finding ${number} value "${String(finding.value)}" does not match extracted value "${matched.raw_value}".`
        )
      }

      if (finding.unit !== matched.unit) {
        errors.push(
          `Finding ${number} unit "${String(finding.unit)}" does not match extracted unit "${matched.unit}".`
        )
      }

      const expectedExplanation =
        buildExpectedFindingExplanation(matched)

      if (
        typeof finding.explanation === 'string' &&
        finding.explanation !== expectedExplanation
      ) {
        errors.push(
          `Finding ${number} explanation does not match the verified deterministic finding explanation.`
        )
      }
    })
  }

  for (const measurement of extraction.measurements) {
    const key = buildMeasurementKey(
      measurement.line_number,
      measurement.source_excerpt
    )

    if (!representedKeys.has(key)) {
      errors.push(
        `Deterministically extracted measurement at line ${measurement.line_number} ("${measurement.source_excerpt}") is missing from findings.`
      )
    }
  }

  // 3. Strict terminology validation.
  const expectedTerminologyByKey = new Map(
    extraction.terminology.map((entry) => [
      normalizeTermKey(entry.term),
      entry,
    ])
  )

  const seenTerminologyKeys = new Set<string>()

  if (!Array.isArray(data.terminology_explanations)) {
    errors.push('terminology_explanations must be an array.')
  } else {
    if (
      data.terminology_explanations.length !==
      extraction.terminology.length
    ) {
      errors.push(
        `terminology_explanations count (${data.terminology_explanations.length}) does not match verified terminology count (${extraction.terminology.length}).`
      )
    }

    data.terminology_explanations.forEach((entry, index) => {
      const number = index + 1

      if (!isRecord(entry)) {
        errors.push(
          `Terminology explanation ${number} must be an object.`
        )
        return
      }

      if (!hasExactKeys(entry, ['term', 'explanation'])) {
        errors.push(
          `Terminology explanation ${number} contains missing or unexpected fields.`
        )
      }

      if (typeof entry.term !== 'string' || !entry.term.trim()) {
        errors.push(
          `Terminology explanation ${number} has an empty or invalid term.`
        )
        return
      }

      if (
        typeof entry.explanation !== 'string' ||
        !entry.explanation.trim()
      ) {
        errors.push(
          `Terminology explanation ${number} has an empty or invalid explanation.`
        )
        return
      }

      const normalizedTerm = normalizeTermKey(entry.term)
      const expectedEntry =
        expectedTerminologyByKey.get(normalizedTerm)

      if (!expectedEntry) {
        errors.push(
          `Terminology explanation ${number} term "${entry.term}" is not present in verified deterministic terminology.`
        )

        if (containsProhibitedEducationalClaim(entry.explanation)) {
          errors.push(
            `Terminology explanation ${number} contains prohibited patient-specific claim, diagnosis, treatment advice, or invented range.`
          )
        }

        return
      }

      if (seenTerminologyKeys.has(normalizedTerm)) {
        errors.push(
          `Terminology explanation ${number} duplicates an already explained term "${entry.term}".`
        )
        return
      }

      seenTerminologyKeys.add(normalizedTerm)

      if (entry.term !== expectedEntry.term) {
        errors.push(
          `Terminology explanation ${number} term "${entry.term}" does not exactly match verified term "${expectedEntry.term}".`
        )
      }

      if (entry.explanation !== expectedEntry.explanation) {
        errors.push(
          `Terminology explanation ${number} explanation for "${entry.term}" does not match the verified educational explanation.`
        )

        if (containsProhibitedEducationalClaim(entry.explanation)) {
          errors.push(
            `Terminology explanation ${number} contains prohibited patient-specific claim, diagnosis, treatment advice, or invented range.`
          )
        }
      }
    })
  }

  for (const expectedEntry of extraction.terminology) {
    const key = normalizeTermKey(expectedEntry.term)

    if (!seenTerminologyKeys.has(key)) {
      errors.push(
        `Verified terminology entry "${expectedEntry.term}" is missing from terminology_explanations.`
      )
    }
  }

  // 4. Strict unreported-item and uncertainty coverage.
  const expectedUncertainties =
    buildExpectedUncertainties(extraction)

  const expectedUncertaintySet = new Set(expectedUncertainties)
  const seenUncertainties = new Set<string>()

  if (
    !Array.isArray(data.uncertainties) ||
    !data.uncertainties.every(
      (item) =>
        typeof item === 'string' &&
        item.trim().length > 0
    )
  ) {
    errors.push(
      'Uncertainties must be an array of non-empty strings.'
    )
  } else {
    if (data.uncertainties.length !== expectedUncertainties.length) {
      errors.push(
        `Uncertainties count (${data.uncertainties.length}) does not match expected uncertainties count (${expectedUncertainties.length}).`
      )
    }

    for (const item of data.uncertainties as string[]) {
      if (containsUnsupportedMedicalClaim(item)) {
        errors.push(
          `Uncertainty "${item}" contains prohibited clinical interpretation, diagnosis, or treatment language.`
        )
      }

      if (!expectedUncertaintySet.has(item)) {
        errors.push(
          `Uncertainty "${item}" does not match any expected deterministic uncertainty.`
        )
      } else if (seenUncertainties.has(item)) {
        errors.push(`Uncertainty "${item}" is duplicated.`)
      } else {
        seenUncertainties.add(item)
      }
    }
  }

  for (const expectedUncertainty of expectedUncertainties) {
    if (!seenUncertainties.has(expectedUncertainty)) {
      errors.push(
        `Expected uncertainty "${expectedUncertainty}" is missing from uncertainties.`
      )
    }
  }

  // 5. Application-controlled safety note.
  if (
    typeof data.safety_note !== 'string' ||
    !data.safety_note.trim()
  ) {
    errors.push('Safety note must be a non-empty string.')
  } else if (data.safety_note !== SAFETY_NOTE) {
    errors.push(
      'Safety note does not exactly match the required safety note.'
    )
  }

  return {
    valid: errors.length === 0,
    errors,
  }
}

export function resolveAnalysisEnvelope(params: {
  sourceText: string
  extraction: DeterministicExtractionResult
  modelId: string | null
  rawModelOutput: string | null
  finishReason: string | null
}): AnalysisOutputEnvelope {
  const {
    sourceText,
    extraction,
    modelId,
    rawModelOutput,
    finishReason,
  } = params

  const extraction_summary = buildExtractionSummary(extraction)

  if (modelId === null) {
    return {
      processing_path: 'EXTRACTION_ONLY',
      model_id: null,
      finish_reason: null,
      extraction_summary,
      validation_errors: [],
      raw_model_output: null,
      analysis: buildDeterministicAnalysis(extraction, [
        'Local WebLLM model is not loaded; displaying deterministic extraction and verified terminology only.',
      ]),
    }
  }

  if (finishReason !== 'stop') {
    let reasonError: string

    if (finishReason === null || !finishReason.trim()) {
      reasonError =
        'Model completion finish_reason is missing or null; cannot confirm complete generation.'
    } else if (finishReason === 'length') {
      reasonError =
        'Model output was truncated before completion (finish_reason: "length").'
    } else {
      reasonError =
        `Model completion ended with unexpected finish_reason: "${finishReason}" (expected "stop").`
    }

    return {
      processing_path: 'DETERMINISTIC_FALLBACK',
      model_id: modelId,
      finish_reason: finishReason,
      extraction_summary,
      validation_errors: [reasonError],
      raw_model_output: rawModelOutput,
      analysis: buildDeterministicAnalysis(extraction, [
        'Model did not confirm normal completion; displaying verified deterministic fallback.',
      ]),
    }
  }

  const parsed = parseModelJson(rawModelOutput ?? '')

  if (!parsed.ok) {
    return {
      processing_path: 'DETERMINISTIC_FALLBACK',
      model_id: modelId,
      finish_reason: finishReason,
      extraction_summary,
      validation_errors: [`Malformed JSON: ${parsed.error}`],
      raw_model_output: rawModelOutput,
      analysis: buildDeterministicAnalysis(extraction, [
        'Model returned malformed JSON; displaying verified deterministic fallback.',
      ]),
    }
  }

  const validation = validateMedicalAnalysis(
    parsed.value,
    sourceText,
    extraction
  )

  if (!validation.valid) {
    return {
      processing_path: 'DETERMINISTIC_FALLBACK',
      model_id: modelId,
      finish_reason: finishReason,
      extraction_summary,
      validation_errors: validation.errors,
      raw_model_output: rawModelOutput,
      analysis: buildDeterministicAnalysis(extraction, [
        'Model output failed strict safety/provenance validation; displaying verified deterministic fallback.',
      ]),
    }
  }

  return {
    processing_path: 'AI_VALIDATED',
    model_id: modelId,
    finish_reason: finishReason,
    extraction_summary,
    validation_errors: [],
    raw_model_output: rawModelOutput,
    analysis: parsed.value as unknown as MedicalAnalysis,
  }
}

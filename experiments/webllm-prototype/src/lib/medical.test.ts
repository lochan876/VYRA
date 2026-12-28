import { extractMedicalMeasurements } from './medicalExtraction'
import {
  SAFETY_NOTE,
  buildDeterministicAnalysis,
  resolveAnalysisEnvelope,
  validateMedicalAnalysis,
  type MedicalAnalysis,
} from './medicalValidation'

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`)
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed: ${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`
    )
  }
}

const INDEPENDENT_SOURCE = 'Haemoglobin: 13.8 g/dL\nHbA1c: Pending'
const INDEPENDENT_VALID_FIXTURE: MedicalAnalysis = {
  summary:
    'Extracted 1 verified laboratory measurement(s): Haemoglobin (13.8 g/dL). 1 listed item(s) had missing or unsupported values.',
  findings: [
    {
      label: 'Haemoglobin',
      value: '13.8',
      unit: 'g/dL',
      explanation: 'Extracted verbatim from line 1 as 13.8 g/dL.',
      source_excerpt: 'Haemoglobin: 13.8 g/dL',
      line_number: 1,
    },
  ],
  terminology_explanations: [
    {
      term: 'Haemoglobin',
      explanation:
        'A protein in red blood cells that carries oxygen from the lungs to tissues throughout the body.',
    },
    {
      term: 'g/dL',
      explanation:
        'Grams per deciliter, a unit of mass concentration equal to grams per 100 milliliters of specimen.',
    },
    {
      term: 'HbA1c',
      explanation:
        'The proportion of haemoglobin molecules bound to glucose, reflecting average blood glucose over approximately 2 to 3 months.',
    },
    {
      term: 'Unreported / Pending result',
      explanation:
        'Indicates a listed laboratory field had no numeric measurement recorded in the supplied text.',
    },
  ],
  uncertainties: [
    'Line 2 (HbA1c): Measurement listed without a numeric value. Excerpt: "HbA1c: Pending"',
  ],
  safety_note: SAFETY_NOTE,
}

const tests: Array<{ name: string; fn: () => void }> = [
  {
    name: '1. Valid haemoglobin extraction',
    fn: () => {
      const source = 'Haemoglobin: 13.8 g/dL'
      const ext = extractMedicalMeasurements(source)
      assertEqual(ext.measurements.length, 1, 'should extract 1 measurement')
      assertEqual(ext.measurements[0].canonical_name, 'Haemoglobin', 'canonical name')
      assertEqual(ext.measurements[0].raw_value, '13.8', 'raw value')
      assertEqual(ext.measurements[0].unit, 'g/dL', 'unit')
      assertEqual(ext.measurements[0].line_number, 1, 'line number')
      assertEqual(ext.measurements[0].source_excerpt, source, 'source excerpt')
    },
  },
  {
    name: '2. Multiple measurements and specimen-agnostic shared unit definitions',
    fn: () => {
      const source = 'WBC: 6.4 K/µL\nPlatelets: 240 K/µL\nGlucose: 95 mg/dL'
      const ext = extractMedicalMeasurements(source)
      assertEqual(ext.measurements.length, 3, 'should extract 3 measurements')
      const unitEntry = ext.terminology.find((t) => t.term === 'K/µL')
      assert(Boolean(unitEntry), 'K/µL terminology should exist')
      assert(
        !unitEntry!.explanation.toLowerCase().includes('blood'),
        'shared unit definition should be specimen-agnostic'
      )
    },
  },
  {
    name: '3. Unicode micro symbol µ',
    fn: () => {
      const ext = extractMedicalMeasurements('WBC: 6.2 K/\u00b5L')
      assertEqual(ext.measurements.length, 1, 'should extract µ unit')
      assertEqual(ext.measurements[0].normalized_unit, 'k/ul', 'normalized unit')
    },
  },
  {
    name: '4. Greek micro symbol μ',
    fn: () => {
      const ext = extractMedicalMeasurements('Creatinine: 82 \u03bcmol/L')
      assertEqual(ext.measurements.length, 1, 'should extract Greek μ unit')
      assertEqual(ext.measurements[0].normalized_unit, 'umol/l', 'normalized unit')
    },
  },
  {
    name: '5. Multiplication symbol ×',
    fn: () => {
      const ext = extractMedicalMeasurements('WBC: 5.8 \u00d7 10^3/\u00b5L')
      assertEqual(ext.measurements.length, 1, 'should extract × unit')
      assertEqual(ext.measurements[0].normalized_unit, 'x10^3/ul', 'normalized unit')
    },
  },
  {
    name: '6. Superscript unit notation',
    fn: () => {
      const ext = extractMedicalMeasurements(
        'WBC: 5.8 \u00d7 10\u00b3/\u00b5L\nRBC: 4.9 \u00d7 10\u2076/\u00b5L'
      )
      assertEqual(ext.measurements.length, 2, 'should extract superscript units')
      assertEqual(ext.measurements[0].normalized_unit, 'x10^3/ul', 'superscript 3')
      assertEqual(ext.measurements[1].normalized_unit, 'x10^6/ul', 'superscript 6')
    },
  },
  {
    name: '7. Mojibake recovery (Âµ)',
    fn: () => {
      const ext = extractMedicalMeasurements('Platelets: 230 K/\u00c2\u00b5L')
      assertEqual(ext.measurements.length, 1, 'should recover Âµ mojibake')
      assertEqual(ext.measurements[0].normalized_unit, 'k/ul', 'normalized unit')
    },
  },
  {
    name: '8. Unsupported units recorded as unreported',
    fn: () => {
      const ext = extractMedicalMeasurements('Glucose: 95 bananas/L')
      assertEqual(ext.measurements.length, 0, 'should not extract unsupported unit')
      assertEqual(ext.unreported_items.length, 1, 'should record unreported item')
    },
  },
  {
    name: '9. Independently constructed valid fixture (including HbA1c: Pending) passes validation',
    fn: () => {
      const ext = extractMedicalMeasurements(INDEPENDENT_SOURCE)
      const result = validateMedicalAnalysis(
        INDEPENDENT_VALID_FIXTURE,
        INDEPENDENT_SOURCE,
        ext
      )
      assertEqual(
        result.valid,
        true,
        `expected valid, got: ${result.errors.join('; ')}`
      )
    },
  },
  {
    name: '10. Unreported item with leading/trailing whitespace preserves exact excerpt everywhere',
    fn: () => {
      const source = '\r\n  HbA1c: Pending  \r\n'
      const ext = extractMedicalMeasurements(source)
      assertEqual(ext.unreported_items.length, 1, 'should record 1 unreported item')
      assertEqual(ext.unreported_items[0].line_number, 2, 'CRLF line number should be 2')
      assertEqual(
        ext.unreported_items[0].source_excerpt,
        '  HbA1c: Pending  ',
        'unreported item source_excerpt must preserve leading/trailing spaces without \\r'
      )

      const det = buildDeterministicAnalysis(ext)
      const expectedUncertainty =
        'Line 2 (HbA1c): Measurement listed without a numeric value. Excerpt: "  HbA1c: Pending  "'
      assert(
        det.uncertainties.includes(expectedUncertainty),
        'deterministic analysis must preserve untrimmed unreported excerpt'
      )

      const validRes = validateMedicalAnalysis(det, source, ext)
      assertEqual(
        validRes.valid,
        true,
        `expected valid, got: ${validRes.errors.join('; ')}`
      )

      const trimmedPayload: MedicalAnalysis = {
        ...det,
        uncertainties: det.uncertainties.map((u) =>
          u.replace('"  HbA1c: Pending  "', '"HbA1c: Pending"')
        ),
      }
      const invalidRes = validateMedicalAnalysis(trimmedPayload, source, ext)
      assertEqual(
        invalidRes.valid,
        false,
        'trimming unreported excerpt in AI payload must fail validation'
      )
    },
  },
  {
    name: '11. Exact source whitespace and line-number preservation for measurements',
    fn: () => {
      const source = '\n  Haemoglobin: 13.8 g/dL  \n'
      const ext = extractMedicalMeasurements(source)
      assertEqual(ext.measurements.length, 1, 'should extract 1 measurement')
      assertEqual(ext.measurements[0].line_number, 2, 'leading blank line shifts line_number to 2')
      assertEqual(
        ext.measurements[0].source_excerpt,
        '  Haemoglobin: 13.8 g/dL  ',
        'exact leading/trailing spaces preserved'
      )
    },
  },
  {
    name: '12. Duplicate measurements on separate lines extracted distinctly; duplicate findings rejected',
    fn: () => {
      const source = 'Haemoglobin: 13.8 g/dL\nHaemoglobin: 13.8 g/dL'
      const ext = extractMedicalMeasurements(source)
      assertEqual(ext.measurements.length, 2, 'both lines extracted')
      assertEqual(ext.measurements[0].line_number, 1, 'first on line 1')
      assertEqual(ext.measurements[1].line_number, 2, 'second on line 2')

      const det = buildDeterministicAnalysis(ext)
      const dupPayload: MedicalAnalysis = {
        ...det,
        findings: [det.findings[0], { ...det.findings[0] }],
      }
      const res = validateMedicalAnalysis(dupPayload, source, ext)
      assertEqual(res.valid, false, 'duplicate finding for line 1 must fail')
    },
  },
  {
    name: '13. Valid AI output preserved as AI_VALIDATED',
    fn: () => {
      const ext = extractMedicalMeasurements(INDEPENDENT_SOURCE)
      const raw = JSON.stringify(INDEPENDENT_VALID_FIXTURE)
      const env = resolveAnalysisEnvelope({
        sourceText: INDEPENDENT_SOURCE,
        extraction: ext,
        modelId: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
        rawModelOutput: raw,
        finishReason: 'stop',
      })
      assertEqual(env.processing_path, 'AI_VALIDATED', 'path must be AI_VALIDATED')
      assertEqual(env.validation_errors.length, 0, 'no validation errors')
      assertEqual(env.raw_model_output, raw, 'raw output preserved')
      assertEqual(
        env.analysis.summary,
        INDEPENDENT_VALID_FIXTURE.summary,
        'validated AI summary preserved'
      )
    },
  },
  {
    name: '14. Null finish_reason triggers DETERMINISTIC_FALLBACK',
    fn: () => {
      const ext = extractMedicalMeasurements(INDEPENDENT_SOURCE)
      const env = resolveAnalysisEnvelope({
        sourceText: INDEPENDENT_SOURCE,
        extraction: ext,
        modelId: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
        rawModelOutput: JSON.stringify(INDEPENDENT_VALID_FIXTURE),
        finishReason: null,
      })
      assertEqual(env.processing_path, 'DETERMINISTIC_FALLBACK', 'null finish_reason must fall back')
      assert(env.validation_errors.length > 0, 'validation error recorded')
    },
  },
  {
    name: '15. Unexpected finish_reason triggers DETERMINISTIC_FALLBACK',
    fn: () => {
      const ext = extractMedicalMeasurements(INDEPENDENT_SOURCE)
      const env = resolveAnalysisEnvelope({
        sourceText: INDEPENDENT_SOURCE,
        extraction: ext,
        modelId: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
        rawModelOutput: JSON.stringify(INDEPENDENT_VALID_FIXTURE),
        finishReason: 'content_filter',
      })
      assertEqual(
        env.processing_path,
        'DETERMINISTIC_FALLBACK',
        'unexpected finish_reason must fall back'
      )
      assert(env.validation_errors.length > 0, 'validation error recorded')
    },
  },
  {
    name: '16. Arbitrary text surrounding JSON rejected',
    fn: () => {
      const ext = extractMedicalMeasurements(INDEPENDENT_SOURCE)
      const wrapped = `Here is the JSON:\n${JSON.stringify(INDEPENDENT_VALID_FIXTURE)}\nDone.`
      const env = resolveAnalysisEnvelope({
        sourceText: INDEPENDENT_SOURCE,
        extraction: ext,
        modelId: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
        rawModelOutput: wrapped,
        finishReason: 'stop',
      })
      assertEqual(
        env.processing_path,
        'DETERMINISTIC_FALLBACK',
        'surrounding text must be rejected'
      )
    },
  },
  {
    name: '17. Multiple JSON objects rejected',
    fn: () => {
      const ext = extractMedicalMeasurements(INDEPENDENT_SOURCE)
      const multiple = `${JSON.stringify(INDEPENDENT_VALID_FIXTURE)}\n${JSON.stringify(INDEPENDENT_VALID_FIXTURE)}`
      const env = resolveAnalysisEnvelope({
        sourceText: INDEPENDENT_SOURCE,
        extraction: ext,
        modelId: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
        rawModelOutput: multiple,
        finishReason: 'stop',
      })
      assertEqual(
        env.processing_path,
        'DETERMINISTIC_FALLBACK',
        'multiple JSON objects must be rejected'
      )
    },
  },
  {
    name: '18. Unsupported clinical claims rejected',
    fn: () => {
      const ext = extractMedicalMeasurements(INDEPENDENT_SOURCE)
      const clinicalPayload: MedicalAnalysis = {
        ...INDEPENDENT_VALID_FIXTURE,
        summary: 'Haemoglobin is normal and rules out anemia.',
      }
      const res = validateMedicalAnalysis(clinicalPayload, INDEPENDENT_SOURCE, ext)
      assertEqual(res.valid, false, 'clinical claim must fail')
    },
  },
  {
    name: '19. Model-not-loaded uses EXTRACTION_ONLY',
    fn: () => {
      const ext = extractMedicalMeasurements(INDEPENDENT_SOURCE)
      const env = resolveAnalysisEnvelope({
        sourceText: INDEPENDENT_SOURCE,
        extraction: ext,
        modelId: null,
        rawModelOutput: null,
        finishReason: null,
      })
      assertEqual(env.processing_path, 'EXTRACTION_ONLY', 'path must be EXTRACTION_ONLY')
      assertEqual(env.model_id, null, 'model_id is null')
    },
  },
  {
    name: '20. Ambiguous aliases do not mismatch',
    fn: () => {
      const source = 'N/A: 5 mmol/L\nBlood: 100 mg/dL\nHbA1c: 5.7 %'
      const ext = extractMedicalMeasurements(source)
      assertEqual(ext.measurements.length, 1, 'only HbA1c should match')
      assertEqual(ext.measurements[0].metric_id, 'hba1c', 'must match hba1c')
    },
  },
]

let passed = 0
for (const t of tests) {
  t.fn()
  passed += 1
}
console.log(`All ${passed}/${tests.length} synthetic tests passed.`)
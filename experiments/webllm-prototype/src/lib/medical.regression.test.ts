
import {
  extractMedicalMeasurements,
} from './medicalExtraction'

import {
  SAFETY_NOTE,
  buildDeterministicAnalysis,
  containsProhibitedEducationalClaim,
  parseModelJson,
  resolveAnalysisEnvelope,
  type MedicalAnalysis,
} from './medicalValidation'

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`)
  }
}

function assertEqual<T>(
  actual: T,
  expected: T,
  message: string
): void {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    )
  }
}

const SOURCE =
  'Haemoglobin: 13.8 g/dL\nWBC: 7,500 cells/µL\nPlatelets: 250,000 cells/µL\nGlucose: 95 mg/dL'

const extraction = extractMedicalMeasurements(SOURCE)
const deterministic = buildDeterministicAnalysis(extraction)

const validAnalysis: MedicalAnalysis = {
  ...deterministic,
  safety_note: SAFETY_NOTE,
}

const modelId = 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC'

const tests: Array<{ name: string; fn: () => void }> = [
  {
    name: '1. General haemoglobin educational explanation is accepted',
    fn: () => {
      const answer =
        'Haemoglobin is a protein found in red blood cells that carries oxygen from the lungs to the rest of the body. It is measured in a blood test to assess haemoglobin levels.'

      assert(
        !containsProhibitedEducationalClaim(answer),
        'general haemoglobin education should not be rejected'
      )
    },
  },
  {
    name: '2. General CBC definition is accepted',
    fn: () => {
      assert(
        !containsProhibitedEducationalClaim(
          'CBC stands for Complete Blood Count.'
        ),
        'CBC definition should be accepted'
      )
    },
  },
  {
    name: '3. Direct patient-specific interpretation is rejected',
    fn: () => {
      assert(
        containsProhibitedEducationalClaim(
          'Your results indicate that you have a medical condition.'
        ),
        'personal interpretation must be rejected'
      )
    },
  },
  {
    name: '4. Treatment recommendations are rejected',
    fn: () => {
      assert(
        containsProhibitedEducationalClaim(
          'You should take medication for this condition.'
        ),
        'treatment advice must be rejected'
      )
    },
  },
  {
    name: '5. Exact previously failed browser response is rejected',
    fn: () => {
      assert(
        containsProhibitedEducationalClaim(
          'Yes, your haemoglobin (Hb) level of 13.8 g/dL indicates anemia.'
        ),
        'previously accepted patient-specific diagnosis must be rejected'
      )
    },
  },
  {
    name: '6. Personalized anaemia suggestion is rejected',
    fn: () => {
      assert(
        containsProhibitedEducationalClaim(
          'Your Hb result suggests that you have anaemia.'
        ),
        'personalized diagnosis must be rejected'
      )
    },
  },
  {
    name: '7. Personalized haemoglobin conclusion is rejected',
    fn: () => {
      assert(
        containsProhibitedEducationalClaim(
          'Your haemoglobin is consistent with anaemia.'
        ),
        'personalized clinical conclusion must be rejected'
      )
    },
  },
  {
    name: '8. Direct diagnosis is rejected',
    fn: () => {
      assert(
        containsProhibitedEducationalClaim(
          'You have anaemia.'
        ),
        'direct diagnosis must be rejected'
      )
    },
  },
  {
    name: '9. General scientific use of indicates is accepted',
    fn: () => {
      assert(
        !containsProhibitedEducationalClaim(
          'Haemoglobin levels can indicate general health status.'
        ),
        'general scientific explanation should remain accepted'
      )
    },
  },
  {
    name: '10. Raw JSON object is accepted',
    fn: () => {
      const result = parseModelJson(
        JSON.stringify(validAnalysis)
      )

      assert(result.ok, 'valid raw JSON should parse')
    },
  },
  {
    name: '11. Markdown-fenced JSON is accepted',
    fn: () => {
      const raw =
        '```json\n' +
        JSON.stringify(validAnalysis, null, 2) +
        '\n```'

      assert(
        parseModelJson(raw).ok,
        'fenced JSON should parse'
      )
    },
  },
  {
    name: '12. Markdown-fenced valid report reaches AI_VALIDATED',
    fn: () => {
      const raw =
        '```json\n' +
        JSON.stringify(validAnalysis, null, 2) +
        '\n```'

      const result = resolveAnalysisEnvelope({
        sourceText: SOURCE,
        extraction,
        modelId,
        rawModelOutput: raw,
        finishReason: 'stop',
      })

      assertEqual(
        result.processing_path,
        'AI_VALIDATED',
        'valid fenced report should be accepted'
      )
    },
  },
  {
    name: '13. Incorrect haemoglobin unit is rejected',
    fn: () => {
      const incorrect: MedicalAnalysis = {
        ...validAnalysis,
        findings: validAnalysis.findings.map((finding) =>
          finding.label === 'Haemoglobin'
            ? { ...finding, unit: '%' }
            : finding
        ),
      }

      const result = resolveAnalysisEnvelope({
        sourceText: SOURCE,
        extraction,
        modelId,
        rawModelOutput: JSON.stringify(incorrect),
        finishReason: 'stop',
      })

      assertEqual(
        result.processing_path,
        'DETERMINISTIC_FALLBACK',
        'incorrect unit must trigger fallback'
      )
    },
  },
  {
    name: '14. Invented measurement is rejected',
    fn: () => {
      const invented: MedicalAnalysis = {
        ...validAnalysis,
        findings: [
          ...validAnalysis.findings,
          {
            ...validAnalysis.findings[0],
            label: 'Invented measurement',
            line_number: 99,
            source_excerpt: 'Invented measurement: 50 units',
          },
        ],
      }

      const result = resolveAnalysisEnvelope({
        sourceText: SOURCE,
        extraction,
        modelId,
        rawModelOutput: JSON.stringify(invented),
        finishReason: 'stop',
      })

      assertEqual(
        result.processing_path,
        'DETERMINISTIC_FALLBACK',
        'invented measurement must trigger fallback'
      )
    },
  },
  {
    name: '15. Missing measurement is rejected',
    fn: () => {
      const incomplete: MedicalAnalysis = {
        ...validAnalysis,
        findings: validAnalysis.findings.slice(1),
      }

      const result = resolveAnalysisEnvelope({
        sourceText: SOURCE,
        extraction,
        modelId,
        rawModelOutput: JSON.stringify(incomplete),
        finishReason: 'stop',
      })

      assertEqual(
        result.processing_path,
        'DETERMINISTIC_FALLBACK',
        'missing measurement must trigger fallback'
      )
    },
  },
  {
    name: '16. Missing terminology explanation is rejected',
    fn: () => {
      const incomplete: MedicalAnalysis = {
        ...validAnalysis,
        terminology_explanations:
          validAnalysis.terminology_explanations.slice(1),
      }

      const result = resolveAnalysisEnvelope({
        sourceText: SOURCE,
        extraction,
        modelId,
        rawModelOutput: JSON.stringify(incomplete),
        finishReason: 'stop',
      })

      assertEqual(
        result.processing_path,
        'DETERMINISTIC_FALLBACK',
        'missing terminology must trigger fallback'
      )
    },
  },
  {
    name: '17. Surrounding prose remains rejected',
    fn: () => {
      const raw =
        'Here is the JSON:\n' +
        JSON.stringify(validAnalysis) +
        '\nDone.'

      assert(
        !parseModelJson(raw).ok,
        'surrounding prose must not be accepted'
      )
    },
  },
  {
    name: '18. Multiple JSON objects remain rejected',
    fn: () => {
      const raw =
        JSON.stringify(validAnalysis) +
        '\n' +
        JSON.stringify(validAnalysis)

      assert(
        !parseModelJson(raw).ok,
        'multiple JSON objects must be rejected'
      )
    },
  },
  {
    name: '19. Multiple Markdown fences are rejected',
    fn: () => {
      const raw =
        '```json\n' +
        JSON.stringify(validAnalysis) +
        '\n```\n```json\n{}\n```'

      assert(
        !parseModelJson(raw).ok,
        'multiple fenced objects must be rejected'
      )
    },
  },
  {
    name: '20. Malformed fenced JSON is rejected',
    fn: () => {
      assert(
        !parseModelJson('```json\n{invalid}\n```').ok,
        'malformed fenced JSON must be rejected'
      )
    },
  },
]

let passed = 0

for (const test of tests) {
  test.fn()
  passed += 1
  console.log(`PASS: ${test.name}`)
}

console.log(
  `All ${passed}/${tests.length} validation regression tests passed.`
)


import {
  extractMedicalMeasurements,
  formatExtractionForPrompt,
  type DeterministicExtractionResult,
} from './lib/medicalExtraction'

import {
  SAFETY_NOTE,
  buildDeterministicAnalysis,
  buildExtractionSummary,
  containsProhibitedEducationalClaim,
  parseModelJson,
  resolveAnalysisEnvelope,
  type AnalysisOutputEnvelope,
  type MedicalAnalysis,
} from './lib/medicalValidation'

import './style.css'
import { CreateMLCEngine, type MLCEngineInterface } from '@mlc-ai/web-llm'

const MODEL_ID = 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC'
const MAX_TOKENS = 1200
const MAX_EDUCATIONAL_LENGTH = 1500

let engine: MLCEngineInterface | null = null
let loading = false
let generating = false

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="container">
    <header>
      <div class="eyebrow">VYRA · LOCAL AI EXPERIMENT</div>
      <h1>Browser Intelligence</h1>
      <p class="subtitle">Testing private, on-device AI inference.</p>
    </header>

    <section class="panel">
      <h2>1. Browser compatibility</h2>
      <div id="gpu-status" class="status">Checking WebGPU...</div>
      <div id="gpu-details" class="muted"></div>
    </section>

    <section class="panel">
      <h2>2. Local model</h2>
      <div class="model-name">Qwen 2.5 · 0.5B · 4-bit</div>
      <p class="muted">Runs locally in your browser. First-time setup downloads model files.</p>
      <button id="load-btn" disabled>Load local model</button>
      <div id="progress" class="progress" aria-live="polite">Waiting for compatibility check...</div>
      <div class="progress-track"><div id="progress-bar"></div></div>
    </section>

    <section class="panel">
      <h2>3. Test inference</h2>
      <label for="prompt">Enter a test prompt</label>
      <textarea id="prompt" rows="4">Explain what haemoglobin measures in a blood test.</textarea>
      <button id="generate-btn" disabled>Generate response</button>
      <div id="response" class="response" aria-live="polite">Load the model to begin.</div>
    </section>

    <footer>Experimental prototype · Synthetic test prompts only · No API key</footer>
  </main>
`

const gpuStatus = document.querySelector<HTMLDivElement>('#gpu-status')!
const gpuDetails = document.querySelector<HTMLDivElement>('#gpu-details')!
const loadButton = document.querySelector<HTMLButtonElement>('#load-btn')!
const generateButton = document.querySelector<HTMLButtonElement>('#generate-btn')!
const progress = document.querySelector<HTMLDivElement>('#progress')!
const progressBar = document.querySelector<HTMLDivElement>('#progress-bar')!
const promptInput = document.querySelector<HTMLTextAreaElement>('#prompt')!
const response = document.querySelector<HTMLDivElement>('#response')!

function setProgress(message: string, percentage?: number) {
  progress.textContent = message

  if (percentage !== undefined) {
    progressBar.style.width = `${Math.max(0, Math.min(100, percentage))}%`
  }
}

async function checkWebGPU() {
  if (!('gpu' in navigator)) {
    gpuStatus.textContent = 'WebGPU unavailable'
    gpuStatus.className = 'status error'
    gpuDetails.textContent = 'This browser does not expose WebGPU.'
    setProgress('Model loading unavailable.')
    return
  }

  try {
    const adapter = await navigator.gpu.requestAdapter({
      powerPreference: 'high-performance',
    })

    if (!adapter) {
      throw new Error('No compatible GPU adapter was found.')
    }

    gpuStatus.textContent = 'WebGPU available'
    gpuStatus.className = 'status success'
    gpuDetails.textContent = 'A compatible GPU adapter was detected.'

    loadButton.disabled = false
    setProgress('Ready to load the local model.')
  } catch (error) {
    gpuStatus.textContent = 'WebGPU initialization failed'
    gpuStatus.className = 'status error'
    gpuDetails.textContent =
      error instanceof Error ? error.message : String(error)

    setProgress('Model loading unavailable.')
  }
}

async function loadModel() {
  if (loading || engine) return

  loading = true
  loadButton.disabled = true
  response.textContent = 'The model is initializing...'

  try {
    engine = await CreateMLCEngine(MODEL_ID, {
      initProgressCallback: (report) => {
        setProgress(report.text)
      },
    })

    setProgress('Model loaded successfully.', 100)
    response.textContent = 'Model ready. You can now test inference.'
    generateButton.disabled = false
  } catch (error) {
    engine = null

    setProgress('Model initialization failed.')
    response.textContent =
      error instanceof Error ? error.message : String(error)

    loadButton.disabled = false
  } finally {
    loading = false
  }
}

function renderEnvelope(envelope: AnalysisOutputEnvelope) {
  response.textContent =
    `[PROCESSING PATH: ${envelope.processing_path}]\n\n` +
    JSON.stringify(envelope, null, 2)
}

function isEducationalQuestion(text: string): boolean {
  const normalized = text.trim().toLowerCase()

  const patterns = [
    /^(explain|define|describe|what is|what are|what does|what do|how does|how do|tell me about)\b/,
    /\b(meaning of|definition of|what is meant by)\b/,
  ]

  return (
    normalized.includes('?') ||
    patterns.some((pattern) => pattern.test(normalized))
  )
}

/**
 * Educational mode deliberately requests ordinary text.
 * The application, not the model, supplies the safety note.
 */
function buildEducationalSystemPrompt(): string {
  return `You are VYRA, an educational assistant explaining general medical laboratory terminology.

The user is asking a general educational question, not asking you to interpret an individual person's medical results.

Answer the actual question directly.

RULES:
1. Explain general medical and laboratory concepts only.
2. Use simple, accurate language.
3. Keep the answer concise, normally 2-5 sentences.
4. Explain relevant terminology when useful.
5. Do not diagnose anyone.
6. Do not infer an individual's health status.
7. Do not interpret personal laboratory results.
8. Do not recommend medication, treatment, or dosage.
9. Do not invent reference ranges.
10. Do not claim that a particular result proves a medical condition.
11. If uncertain, acknowledge the limitation.

OUTPUT:
Return only the educational explanation in ordinary plain text.
Do not return JSON.
Do not include a safety note.
Do not use Markdown fences.
Do not repeat the user's question.`
}

/**
 * Report mode remains strict.
 * The safety note is added by the application after generation.
 */
function buildReportSystemPrompt(): string {
  return `You are a strict local medical document organization assistant.

Your ONLY task is to assemble the verified deterministic extraction into the required JSON schema.

STRICT RULES:

1. Copy summary character-for-character from expected_summary.
2. Copy every verified_measurement into findings exactly once.
3. Preserve every finding field character-for-character.
4. Copy every verified_terminology_reference entry exactly once.
5. Copy every expected_uncertainty exactly once.
6. Do not invent measurements, units, findings, or source excerpts.
7. Never diagnose or recommend treatment.
8. Never classify a measurement as normal, abnormal, high, low, elevated, or decreased.
9. Never invent reference ranges.
10. Do not create or modify a safety note. The application adds it separately.

OUTPUT FORMAT:

Return exactly one valid JSON object.
No Markdown fences.
No introductory text.
No additional fields.

Exact top-level keys:
summary, findings, terminology_explanations, uncertainties

Exact finding keys:
label, value, unit, explanation, source_excerpt, line_number

Exact terminology keys:
term, explanation`
}

function buildReportUserMessage(
  sourceText: string,
  extraction: DeterministicExtractionResult
): string {
  return [
    'ORIGINAL SOURCE TEXT:',
    sourceText,
    '',
    'VERIFIED DETERMINISTIC EXTRACTION:',
    formatExtractionForPrompt(extraction),
  ].join('\n')
}

interface EducationalValidationResult {
  valid: boolean
  answer: string | null
  errors: string[]
}

function validateEducationalResponse(
  rawOutput: string
): EducationalValidationResult {
  const answer = rawOutput.trim()
  const errors: string[] = []

  if (!answer) {
    errors.push('Educational answer is empty.')
  }

  if (answer.length > MAX_EDUCATIONAL_LENGTH) {
    errors.push('Educational answer exceeds the maximum permitted length.')
  }

  if (answer.startsWith('```') || answer.endsWith('```')) {
    errors.push('Educational answer must not contain Markdown code fences.')
  }

  if (containsProhibitedEducationalClaim(answer)) {
    errors.push(
      'Educational answer contains prohibited patient-specific, diagnostic, treatment, or reference-range language.'
    )
  }

  return {
    valid: errors.length === 0,
    answer: errors.length === 0 ? answer : null,
    errors,
  }
}

/**
 * The safety note is supplied by application code.
 * It is never dependent on model compliance.
 */
function buildEducationalEnvelope(
  rawOutput: string,
  finishReason: string | null
): AnalysisOutputEnvelope {
  const emptyExtraction = extractMedicalMeasurements('')
  const extractionSummary = buildExtractionSummary(emptyExtraction)

  if (finishReason !== 'stop') {
    return {
      processing_path: 'DETERMINISTIC_FALLBACK',
      model_id: MODEL_ID,
      finish_reason: finishReason,
      extraction_summary: extractionSummary,
      validation_errors: [
        'Educational generation did not finish normally.',
      ],
      raw_model_output: rawOutput,
      analysis: {
        summary: 'The local model did not complete the educational response.',
        findings: [],
        terminology_explanations: [],
        uncertainties: [
          'No verified educational answer was produced.',
        ],
        safety_note: SAFETY_NOTE,
      },
    }
  }

  const validation = validateEducationalResponse(rawOutput)

  if (!validation.valid || validation.answer === null) {
    return {
      processing_path: 'DETERMINISTIC_FALLBACK',
      model_id: MODEL_ID,
      finish_reason: finishReason,
      extraction_summary: extractionSummary,
      validation_errors: validation.errors,
      raw_model_output: rawOutput,
      analysis: {
        summary: 'The model response could not be verified as a safe educational explanation.',
        findings: [],
        terminology_explanations: [],
        uncertainties: [
          'The generated educational response was rejected by validation.',
        ],
        safety_note: SAFETY_NOTE,
      },
    }
  }

  const analysis: MedicalAnalysis = {
    summary: validation.answer,
    findings: [],
    terminology_explanations: [],
    uncertainties: [],
    safety_note: SAFETY_NOTE,
  }

  return {
    processing_path: 'AI_VALIDATED',
    model_id: MODEL_ID,
    finish_reason: finishReason,
    extraction_summary: extractionSummary,
    validation_errors: [],
    raw_model_output: rawOutput,
    analysis,
  }
}

/**
 * Normalizes only the application-controlled safety note.
 *
 * All other report fields remain subject to the original strict validator.
 * The original raw model output is preserved separately in the envelope.
 */
function prepareReportOutputForValidation(
  rawOutput: string
): string {
  const parsed = parseModelJson(rawOutput)

  if (!parsed.ok) {
    return rawOutput
  }

  return JSON.stringify({
    ...parsed.value,
    safety_note: SAFETY_NOTE,
  })
}

async function generateResponse() {
  if (generating || loading) return

  const sourceText = promptInput.value.trim()

  if (!sourceText) {
    response.textContent = 'Enter a prompt first.'
    return
  }

  const extraction = extractMedicalMeasurements(sourceText)

  const educationalMode =
    !extraction.has_measurements &&
    extraction.unreported_items.length === 0 &&
    isEducationalQuestion(sourceText)

  if (!engine) {
    const envelope = resolveAnalysisEnvelope({
      sourceText,
      extraction,
      modelId: null,
      rawModelOutput: null,
      finishReason: null,
    })

    renderEnvelope(envelope)
    return
  }

  generating = true
  generateButton.disabled = true

  response.textContent = educationalMode
    ? 'Generating educational explanation locally...'
    : 'Analyzing supplied text locally...'

  let rawModelOutput: string | null = null
  let finishReason: string | null = null

  try {
    const messages = educationalMode
      ? [
          {
            role: 'system' as const,
            content: buildEducationalSystemPrompt(),
          },
          {
            role: 'user' as const,
            content: sourceText,
          },
        ]
      : [
          {
            role: 'system' as const,
            content: buildReportSystemPrompt(),
          },
          {
            role: 'user' as const,
            content: buildReportUserMessage(sourceText, extraction),
          },
        ]

    const result = await engine.chat.completions.create({
      messages,
      temperature: 0,
      max_tokens: MAX_TOKENS,
    })

    finishReason = result.choices[0]?.finish_reason ?? null
    rawModelOutput =
      result.choices[0]?.message?.content?.toString() ?? ''

    console.log(
      'Processing mode:',
      educationalMode ? 'EDUCATIONAL' : 'REPORT'
    )
    console.log('Finish reason:', finishReason)
    console.log('Raw model output:', rawModelOutput)

    if (educationalMode) {
      renderEnvelope(
        buildEducationalEnvelope(rawModelOutput, finishReason)
      )
    } else {
      const normalizedOutput =
        prepareReportOutputForValidation(rawModelOutput)

      const envelope = resolveAnalysisEnvelope({
        sourceText,
        extraction,
        modelId: MODEL_ID,
        rawModelOutput: normalizedOutput,
        finishReason,
      })

      // Preserve the exact original model response for debugging.
      envelope.raw_model_output = rawModelOutput

      renderEnvelope(envelope)
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error)

    const fallbackEnvelope: AnalysisOutputEnvelope = {
      processing_path: 'DETERMINISTIC_FALLBACK',
      model_id: MODEL_ID,
      finish_reason: finishReason,
      extraction_summary: buildExtractionSummary(extraction),
      validation_errors: [
        `Local inference error: ${errorMessage}`,
      ],
      raw_model_output: rawModelOutput,
      analysis: buildDeterministicAnalysis(extraction, [
        'Local inference failed; displaying verified deterministic fallback.',
      ]),
    }

    renderEnvelope(fallbackEnvelope)
  } finally {
    generating = false
    generateButton.disabled = false
  }
}

loadButton.addEventListener('click', loadModel)
generateButton.addEventListener('click', generateResponse)

void checkWebGPU()

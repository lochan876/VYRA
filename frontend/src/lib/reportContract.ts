/**
 * Report analysis contract.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * STATUS: PENDING BACKEND INTEGRATION
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * This file describes what the *interface* needs in order to render a report.
 * It is deliberately a description of the UI's requirements, not a claim about
 * any endpoint that exists.
 *
 * No backend source, OpenAPI document, or API client is present in this
 * repository. Rather than invent endpoint URLs, HTTP methods, request bodies or
 * response properties — which would produce a UI that looks integrated while
 * being wired to nothing — the boundary below is inert by default and fails
 * loudly with `ReportApiNotConfigured`.
 *
 * When the API contract is available, `src/lib/reportApi.ts` is the single file
 * that must be completed. Nothing in the components needs to change: they are
 * written against these types, and the adapter is responsible for mapping the
 * real response into them.
 *
 * `VITE_VYRA_REPORT_API` may be set to a base URL to point at a service. Setting
 * it does not by itself implement the contract — `submitReport` must be filled
 * in with the verified request shape.
 */

/** The stages a report moves through, as the workspace presents them. */
export type ReportStage =
  | 'idle'
  | 'uploaded'
  | 'processing'
  | 'classifying'
  | 'extracting'
  | 'completed'
  | 'failed'

/** A field the backend extracted, exactly as it should be displayed. */
export type ExtractedField = {
  /** stable key for React reconciliation */
  key: string
  /** human label, e.g. "Haemoglobin" */
  label: string
  /** the value as returned, already stringified by the adapter */
  value: string
  /** optional unit, e.g. "g/dL" */
  unit?: string
  /** optional reference range as the backend states it */
  referenceRange?: string
  /** optional status the backend assigns, e.g. "above range" */
  status?: string
}

/** A labelled group of extracted fields. */
export type ExtractedSection = {
  key: string
  title: string
  fields: ExtractedField[]
}

/** Classification information as returned by the backend. */
export type ReportClassification = {
  /** the report category, e.g. "Lipid panel" */
  category: string
  /** the classification status, e.g. "classified" | "low confidence" */
  status: string
  /** anything else the backend attaches, displayed as label/value pairs */
  metadata?: { label: string; value: string }[]
}

/** The complete, displayable result of one report. */
export type ReportAnalysis = {
  /** backend-side identifier, if one is returned */
  reportId?: string
  /** display filename */
  fileName: string
  stage: ReportStage
  classification?: ReportClassification
  sections?: ExtractedSection[]
  /** any message the backend attaches to a failed run */
  error?: string
}

/**
 * File requirements.
 *
 * These are the UI's defaults for PDF intake. They are intentionally *not*
 * presented as backend rules — the workspace labels them as interface limits,
 * and a real backend rejection always wins.
 */
export const UPLOAD_RULES = {
  /** RFC 3778: the only format the intake is designed around */
  accept: 'application/pdf',
  extensions: ['.pdf'],
  /** UI guard so the browser is not asked to hold an unreasonable file */
  maxBytes: 25 * 1024 * 1024,
  maxLabel: '25 MB',
} as const

export type UploadRejection =
  | { kind: 'type'; message: string }
  | { kind: 'size'; message: string }
  | { kind: 'empty'; message: string }

/** Validate a candidate file against the intake rules. Returns null if fine. */
export function validateReportFile(file: File): UploadRejection | null {
  if (file.size === 0) {
    return { kind: 'empty', message: 'That file is empty. Choose a PDF with content in it.' }
  }

  const name = file.name.toLowerCase()
  const hasPdfExtension = UPLOAD_RULES.extensions.some((ext) => name.endsWith(ext))
  const hasPdfType = file.type === UPLOAD_RULES.accept

  // Some browsers report an empty type for files chosen from certain sources,
  // so the extension is an acceptable fallback — but a wrong MIME type that is
  // also not a .pdf name is rejected outright.
  if (!hasPdfExtension && !hasPdfType) {
    return {
      kind: 'type',
      message: 'VYRA processes PDF reports. Choose a .pdf file.',
    }
  }

  if (file.size > UPLOAD_RULES.maxBytes) {
    return {
      kind: 'size',
      message: `That file is ${formatBytes(file.size)}. The intake accepts up to ${UPLOAD_RULES.maxLabel}.`,
    }
  }

  return null
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

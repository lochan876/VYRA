import type { ReportAnalysis, ReportStage } from './reportContract'

/**
 * The integration boundary.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THIS IS THE ONLY FILE THAT NEEDS TO CHANGE WHEN THE BACKEND EXISTS.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * The workspace talks to reports exclusively through this module. It exposes a
 * small state machine (`ReportJob`) that the UI observes, and a single
 * `submitReport` function that must be implemented against the real contract.
 *
 * There is no fabricated progress here. Without a backend the job goes straight
 * to `failed` with `ReportApiNotConfigured`, and the workspace renders that as a
 * real error state with an honest explanation — never as a fake success.
 */

/** Raised when the UI is used before the backend contract has been wired up. */
export class ReportApiNotConfigured extends Error {
  constructor() {
    super(
      'No report-processing service is connected to this build, so the file was not analysed.',
    )
    this.name = 'ReportApiNotConfigured'
  }
}

export type ReportJob = {
  stage: ReportStage
  fileName: string
  /** 0…1, or null when the stage is indeterminate */
  progress: number | null
  /** the displayable result, once one exists */
  analysis: ReportAnalysis | null
  /** a user-facing message when the job fails */
  error: string | null
  /** true when the failure is "not connected" rather than a processing fault */
  notConfigured: boolean
}

export const initialJob: ReportJob = {
  stage: 'idle',
  fileName: '',
  progress: null,
  analysis: null,
  error: null,
  notConfigured: false,
}

/** True when a base URL has been configured for the report service. */
export function isReportApiConfigured(): boolean {
  const base = import.meta.env.VITE_VYRA_REPORT_API
  return typeof base === 'string' && base.trim().length > 0
}

/**
 * Submit a report for analysis.
 *
 * ── Current behaviour ────────────────────────────────────────────────────────
 * Rejects with `ReportApiNotConfigured`. That is the honest result: no service
 * is present in this repository, and guessing an endpoint would mean inventing
 * a URL, a method and a response shape.
 *
 * ── To implement ─────────────────────────────────────────────────────────────
 * 1. Confirm the real endpoint, method, multipart field name and response body
 *    from the backend's own documentation.
 * 2. POST the file, then map the response into `ReportAnalysis` below.
 * 3. Where the backend reports progress (polling, SSE, websocket), drive
 *    `onStage` as those stages actually arrive. Do not synthesise timing.
 * 4. Throw a descriptive Error for HTTP failures; the workspace renders it.
 */
export async function submitReport(
  file: File,
  onStage?: (stage: ReportStage, progress?: number) => void,
): Promise<ReportAnalysis> {
  // Referenced so the intended signature stays obvious (and lint stays honest)
  // without pretending the call succeeds.
  void file
  void onStage
  throw new ReportApiNotConfigured()
}

/**
 * Drive a job through `submitReport`, translating rejections into job state.
 *
 * Kept here rather than in the component so the workspace never learns how
 * errors are constructed, and so swapping in a real client stays a one-file
 * change.
 */
export async function runReportJob(
  file: File,
  onUpdate: (job: ReportJob) => void,
): Promise<void> {
  const started: ReportJob = {
    stage: 'uploaded',
    fileName: file.name,
    progress: null,
    analysis: null,
    error: null,
    notConfigured: false,
  }
  onUpdate(started)

  try {
    const analysis = await submitReport(file, (stage, progress) => {
      onUpdate({
        stage,
        fileName: file.name,
        progress: progress ?? null,
        analysis: null,
        error: null,
        notConfigured: false,
      })
    })

    onUpdate({
      stage: 'completed',
      fileName: file.name,
      progress: 1,
      analysis,
      error: null,
      notConfigured: false,
    })
  } catch (error) {
    const notConfigured = error instanceof ReportApiNotConfigured
    onUpdate({
      stage: 'failed',
      fileName: file.name,
      progress: null,
      analysis: null,
      error:
        error instanceof Error
          ? error.message
          : `The report could not be processed. Try again, or contact support if it keeps happening.`,
      notConfigured,
    })
  }
}



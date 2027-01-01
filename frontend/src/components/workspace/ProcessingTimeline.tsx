import type { ReportStage } from '../../lib/reportContract'

/** The stages as the interface presents them, with the backend vocabulary behind them. */
const STEPS: { key: ReportStage; label: string }[] = [
  { key: 'uploaded', label: 'Uploaded' },
  { key: 'processing', label: 'Processing' },
  { key: 'classifying', label: 'Classification' },
  { key: 'extracting', label: 'Extraction' },
  { key: 'completed', label: 'Completed' },
]

const ORDER: ReportStage[] = [
  'idle',
  'uploaded',
  'processing',
  'classifying',
  'extracting',
  'completed',
]

function rank(stage: ReportStage): number {
  const index = ORDER.indexOf(stage)
  return index < 0 ? 0 : index
}

type ProcessingTimelineProps = {
  stage: ReportStage
  progress: number | null
  fileName: string
  error: string | null
  notConfigured: boolean
  onReset: () => void
}

/**
 * The processing state of a report.
 *
 * Nothing here advances on a timer. Every state change comes from the job in
 * `reportApi.ts`, so what the reader sees is always the truth about what the
 * service has actually done.
 */
export function ProcessingTimeline({
  stage,
  progress,
  fileName,
  error,
  notConfigured,
  onReset,
}: ProcessingTimelineProps) {
  const failed = stage === 'failed'
  const current = rank(stage)

  return (
    <div className="vyra-processing">
      <div className="vyra-processing__head">
        <div>
          <p className="vyra-processing__eyebrow">{failed ? 'Failed' : 'In progress'}</p>
          <h3 className="vyra-processing__file">{fileName || 'Your report'}</h3>
        </div>
        <button type="button" className="vyra-btn vyra-btn-secondary" onClick={onReset}>
          {failed ? 'Try another file' : 'Start over'}
        </button>
      </div>

      {failed ? (
        <div className="vyra-empty-state vyra-empty-state--error" role="alert">
          <p className="vyra-empty-state__title">This report could not be analysed</p>
          <p className="vyra-empty-state__body">{error}</p>
          {notConfigured && (
            <p className="vyra-empty-state__note">
              This build has no report-processing service connected, so nothing was
              uploaded or analysed. Your file never left this browser tab.
            </p>
          )}
        </div>
      ) : (
        <>
          <ol className="vyra-processing__steps">
            {STEPS.map((step, index) => {
              const state =
                index < current ? 'is-done' : index === current ? 'is-active' : 'is-pending'
              return (
                <li key={step.key} className={`vyra-processing__step ${state}`}>
                  <span className="vyra-processing__marker" aria-hidden="true">
                    {index < current ? (
                      <svg viewBox="0 0 12 12" fill="none">
                        <path
                          d="M2.5 6.2 4.8 8.5 9.5 3.8"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    ) : (
                      <span className="vyra-processing__dot" />
                    )}
                  </span>
                  <span className="vyra-processing__label">{step.label}</span>
                </li>
              )
            })}
          </ol>

          <div
            className={`vyra-processing__bar${progress === null ? ' is-indeterminate' : ''}`}
            role="progressbar"
            aria-valuetext={
              progress === null ? 'Working' : `${Math.round(progress * 100)} percent complete`
            }
            aria-valuenow={progress === null ? undefined : Math.round(progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={progress === null ? undefined : { width: `${progress * 100}%` }} />
          </div>

          <p className="vyra-processing__note">
            Stages are reported by the processing service as they happen — nothing is
            simulated here.
          </p>
        </>
      )}
    </div>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { PageLink } from '../LegacyPageLink'
import { UploadDropzone } from '../workspace/UploadDropzone'
import { ProcessingTimeline } from '../workspace/ProcessingTimeline'
import { ReportResults } from '../workspace/ReportResults'
import {
  initialJob,
  isReportApiConfigured,
  runReportJob,
  type ReportJob,
} from '../../lib/reportApi'

/**
 * `/product` — the workspace.
 *
 * This page is the product rather than a picture of one: the previous version
 * showed a mock dashboard with invented numbers, which read as real results.
 * The composition is retained, but every value now comes from a report job, and
 * with no service connected the page says so plainly instead of pretending.
 */
export function Showcase() {
  const [job, setJob] = useState<ReportJob>(initialJob)
  const cancelled = useRef(false)

  // A job that is still running when the route unmounts must not write state.
  useEffect(() => {
    cancelled.current = false
    return () => {
      cancelled.current = true
    }
  }, [])

  const configured = isReportApiConfigured()

  const start = useCallback((chosen: File) => {
    setJob(initialJob)
    void runReportJob(chosen, (next) => {
      if (!cancelled.current) setJob(next)
    })
  }, [])

  const reset = useCallback(() => {
    setJob(initialJob)
  }, [])

  const busy = job.stage !== 'idle' && job.stage !== 'failed' && job.stage !== 'completed'
  const showResults = job.stage === 'completed' && job.analysis

  return (
    <section
      id="product"
      className="product vyra-page vyra-page--workspace"
      data-nav="light"
      aria-labelledby="product-title"
    >
      <div className="vyra-workspace">
        <header className="vyra-workspace__header" data-reveal>
          <div className="vyra-workspace__heading">
            <p className="kicker">
              <span>06</span> The workspace
            </p>
            <h2 id="product-title" className="section-title">
              Report <em>intelligence</em>.
            </h2>
            <p className="vyra-workspace__lede">
              Add a medical PDF and VYRA will classify the document and return the
              information it contains, in one structured reading.
            </p>
          </div>

          <div className="vyra-workspace__aside">
            <span
              className={`vyra-workspace__status${
                configured ? ' is-live' : ' is-pending'
              }`}
            >
              <i aria-hidden="true" />
              {configured ? 'Service connected' : 'Service not connected'}
            </span>
            <p className="vyra-workspace__note">
              {configured
                ? 'Reports are sent to the connected processing service.'
                : 'Intake, validation, progress and results are wired. A processing service is needed to analyse a document — see the note below.'}
            </p>
          </div>
        </header>

        <div className="vyra-workspace__body">
          <div className="vyra-workspace__intake">
            {job.stage === 'idle' ? (
              <>
                <UploadDropzone onFile={start} disabled={busy} error={null} />
                <div className="vyra-upload__meta">
                  <div>
                    <span className="vyra-upload__meta-label">Accepted</span>
                    <span className="vyra-upload__meta-value">PDF documents</span>
                  </div>
                  <div>
                    <span className="vyra-upload__meta-label">Limit</span>
                    <span className="vyra-upload__meta-value">25 MB per report</span>
                  </div>
                  <div>
                    <span className="vyra-upload__meta-label">Handling</span>
                    <span className="vyra-upload__meta-value">Not stored in the browser</span>
                  </div>
                </div>
              </>
            ) : (
              <ProcessingTimeline
                stage={job.stage}
                progress={job.progress}
                fileName={job.fileName}
                error={job.error}
                notConfigured={job.notConfigured}
                onReset={reset}
              />
            )}
          </div>

          <div className="vyra-workspace__results" aria-live="polite">
            {showResults ? (
              <ReportResults analysis={job.analysis!} />
            ) : (
              <div className="vyra-empty-state vyra-empty-state--results">
                <svg viewBox="0 0 40 40" fill="none" aria-hidden="true" className="vyra-empty-state__icon">
                  <rect
                    x="9"
                    y="5"
                    width="22"
                    height="30"
                    rx="2.5"
                    stroke="currentColor"
                    strokeWidth="1.2"
                  />
                  <path d="M14 13h12M14 19h12M14 25h7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                </svg>
                <p className="vyra-empty-state__title">
                  {job.stage === 'failed' ? 'Nothing to show for this report' : 'No report analysed yet'}
                </p>
                <p className="vyra-empty-state__body">
                  {busy
                    ? 'Your report is being read. Classification and extracted values will appear here.'
                    : job.stage === 'failed'
                      ? 'The document produced no analysis, so this panel stays empty rather than showing partially-invented results.'
                      : 'Add a medical PDF to see its classification and the information VYRA extracts from it.'}
                </p>
                <ul className="vyra-empty-state__list">
                  <li>Document classification</li>
                  <li>Extracted values with their reference ranges</li>
                  <li>The full structured reading, section by section</li>
                </ul>
              </div>
            )}
          </div>
        </div>

        <div className="vyra-workspace__footnote">
          <p>
            <strong>On this build.</strong>{' '}
            {configured ? (
              <>
                The workspace is connected to a processing service at{' '}
                <code>{import.meta.env.VITE_VYRA_REPORT_API}</code>.
              </>
            ) : (
              <>
                The interface, file validation, processing states and result rendering
                are complete and functional. No report-processing service is present in
                this repository, and no endpoint has been assumed, so intake reports
                that plainly rather than returning invented results.
              </>
            )}{' '}
            VYRA reads and structures documents. It does not diagnose, prescribe, or
            interpret results as medical advice.
          </p>
          <PageLink className="vyra-workspace__link" to="method">
            How processing works
          </PageLink>
        </div>
      </div>
    </section>
  )
}

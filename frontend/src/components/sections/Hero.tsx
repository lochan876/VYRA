import { PageLink } from '../PageLink'

/** The workflow, stated plainly — the homepage has to say what VYRA actually does. */
const FLOW = [
  { label: 'Upload', note: 'A medical PDF' },
  { label: 'Classify', note: 'The report category' },
  { label: 'Extract', note: 'The values inside' },
  { label: 'Read', note: 'One structured result' },
]

export function Hero() {
  return (
    <section id="hero" className="hero" data-nav="light" aria-labelledby="hero-title">
      <div className="hero__edge hero__edge--left" aria-hidden="true">
        <span className="hero__edge-rule" />
        <span className="hero__edge-text">VYRA&nbsp;&nbsp;/&nbsp;&nbsp;Clinical Intelligence</span>
      </div>

      <div className="hero__edge hero__edge--right" aria-hidden="true">
        <span className="hero__edge-text">Est. Bengaluru</span>
        <span className="hero__edge-rule" />
      </div>

      <div className="hero__copy">
        <p className="hero__eyebrow">
          <span className="dot" />
          Medical report intelligence · v1.0
        </p>

        <h1 id="hero-title" className="hero__title">
          <span className="hero__line">Your reports,</span>
          <span className="hero__line hero__line--italic">finally</span>
          <span className="hero__line">legible.</span>
        </h1>

        <p className="hero__lede">
          Medical-report intelligence. VYRA reads a lab PDF, classifies the
          document, and returns the information inside it as one structured,
          legible reading.
        </p>

        <div className="hero__actions">
          <PageLink className="btn btn--bronze" to="product">
            <span>Open the workspace</span>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 8h11M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </PageLink>
          <PageLink className="btn btn--ghost" to="method">
            How it works
          </PageLink>
        </div>
      </div>

      <div className="hero__foot">
        <div className="hero__stat">
          <span className="hero__stat-value">PDF</span>
          <span className="hero__stat-label">the only format the intake accepts</span>
        </div>
        <div className="hero__stat">
          <span className="hero__stat-value">5</span>
          <span className="hero__stat-label">stages from upload to structured reading</span>
        </div>
        <div className="hero__stat">
          <span className="hero__stat-value">1</span>
          <span className="hero__stat-label">document in, one organized result out</span>
        </div>

        <PageLink className="hero__scroll" to="intro" aria-label="Continue to the premise">
          <span>Continue</span>
          <span className="hero__scroll-line" aria-hidden="true" />
        </PageLink>
      </div>

      <div className="hero__flow" aria-label="How VYRA works">
        {FLOW.map((item, index) => (
          <div className="hero__flow-step" key={item.label}>
            <span className="hero__flow-index">{String(index + 1).padStart(2, '0')}</span>
            <span className="hero__flow-label">{item.label}</span>
            <span className="hero__flow-note">{item.note}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

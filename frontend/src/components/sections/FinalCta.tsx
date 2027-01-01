import { PageLink } from '../PageLink'

/**
 * `/access` — onboarding.
 *
 * The previous version collected an email and silently discarded it, which read
 * as a completed signup. There is no authentication service in this project, so
 * the page now says what is actually available: the workspace is open, and no
 * account is needed to use it. No success message is shown for anything that did
 * not happen.
 */
export function FinalCta() {
  return (
    <section
      id="invitation"
      className="invitation vyra-page vyra-page--editorial"
      data-nav="light"
      aria-labelledby="invitation-title"
    >
      <div className="invitation__inner" data-reveal>
        <p className="kicker kicker--center">
          <span>07</span> Access
        </p>
        <h2 id="invitation-title" className="invitation__title">
          Start with a report.
          <br />
          <em>No account required.</em>
        </h2>
        <p className="invitation__lede">
          The workspace is open. Add a medical PDF and VYRA will classify the
          document and return the information it contains.
        </p>

        <div className="invitation__actions">
          <PageLink className="btn btn--espresso" to="product">
            <span>Open the workspace</span>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 8h11M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </PageLink>
          <PageLink className="btn btn--ghost" to="method">
            See how processing works
          </PageLink>
        </div>

        <dl className="invitation__facts">
          <div>
            <dt>Price</dt>
            <dd>Free while in preview</dd>
          </div>
          <div>
            <dt>Sign-up</dt>
            <dd>None — the workspace opens directly</dd>
          </div>
          <div>
            <dt>Data</dt>
            <dd>Held in the browser; nothing is stored server-side</dd>
          </div>
        </dl>

        <p className="invitation__fine">
          Accounts, saved history and cohort access are not built yet. This page
          will not pretend otherwise — when there is a service to sign in to, it
          will say so here.
        </p>
      </div>
    </section>
  )
}

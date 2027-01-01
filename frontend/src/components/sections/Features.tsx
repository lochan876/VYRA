/**
 * `/features` — verified capabilities only.
 *
 * The previous version advertised trend tracking across reports, drafted
 * follow-up questions and "cited sources". None of those are implemented, so
 * they are gone. Every claim below maps to something the workspace actually
 * does, or to a service capability the interface is built to display.
 */

export function Features() {
  return (
    <section
      id="features"
      className="features vyra-page vyra-page--editorial"
      data-nav="light"
      aria-labelledby="features-title"
    >
      <div className="features__inner">
        <header className="section-head section-head--split" data-reveal>
          <p className="kicker">
            <span>05</span> What is inside
          </p>
          <h2 id="features-title" className="section-title">
            Considered in the <em>details</em>.
          </h2>
          <p className="features__intro">
            Five things the workspace does, and nothing it does not.
          </p>
        </header>

        <div className="features__grid">
          <article className="feature feature--wide" data-reveal>
            <span className="feature__index">A</span>
            <h3>Medical PDF intake</h3>
            <p>
              Reports are added as PDFs, by drag or by choosing a file. The format
              and size are checked in the browser first, so a wrong file is caught
              before anything is sent anywhere.
            </p>
            <div className="feature__seal" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path
                  d="M7 3.5h7l4 4V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"
                  stroke="currentColor"
                  strokeWidth="1.2"
                />
                <path d="M14 3.5V8h4" stroke="currentColor" strokeWidth="1.2" />
              </svg>
              <span>PDF · validated before upload</span>
            </div>
          </article>

          <article className="feature feature--tall" data-reveal>
            <span className="feature__index">B</span>
            <h3>Report classification</h3>
            <p>
              Every document is identified and placed in a category, with the
              classification status the service reports. The workspace shows that
              category rather than assuming what the PDF contains.
            </p>
            <div className="feature__stack" aria-hidden="true">
              <span>Report category</span>
              <span>Classification status</span>
              <span>Supporting metadata</span>
            </div>
          </article>

          <article className="feature" data-reveal>
            <span className="feature__index">C</span>
            <h3>Extracted information</h3>
            <p>
              Values are returned with their units, reference ranges and statuses
              where the service provides them, grouped into labelled sections.
            </p>
          </article>

          <article className="feature" data-reveal>
            <span className="feature__index">D</span>
            <h3>Honest states</h3>
            <p>
              Uploading, processing, classifying, extracting and completed are real
              states from the service. Nothing advances on a timer to look busy.
            </p>
          </article>

          <article className="feature feature--wide feature--quiet" data-reveal>
            <span className="feature__index">E</span>
            <h3>Structured presentation</h3>
            <p>
              Results arrive as an editorial reading rather than a raw dump: the
              classification first, then each extracted section as a readable table.
              Empty and failed states are written to be understood, not to reassure.
            </p>
            <ul className="feature__list">
              <li>Classification first</li>
              <li>Grouped, labelled values</li>
              <li>Errors stated plainly</li>
            </ul>
          </article>
        </div>

        <p className="features__note" data-reveal>
          Not in this build: automatic diagnosis, medical recommendations, historical
          trend tracking, or cross-report comparison. VYRA structures what a document
          says; it does not interpret it as medical advice.
        </p>
      </div>
    </section>
  )
}

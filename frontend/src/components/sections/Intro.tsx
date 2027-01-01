const DETAILS = [
  { label: 'Reading', value: 'PDF, scan, photo' },
  { label: 'Language', value: 'Plain, unhurried' },
  { label: 'Privacy', value: 'Encrypted end to end' },
]

export function Intro() {
  return (
    <section id="intro" className="intro" data-nav="light" aria-labelledby="intro-title">
      <div className="intro__inner">
        <header className="intro__head" data-reveal>
          <p className="kicker">
            <span>01</span> The premise
          </p>
        </header>

        <div className="intro__body">
          <h2 id="intro-title" className="intro__statement" data-reveal>
            A blood panel is a page of <em>numbers</em>. It is not an
            explanation.
          </h2>

          <div className="intro__column" data-reveal>
            <p>
              Most people leave a consultation holding a printout they cannot
              read — a column of figures, a handful of arrows pointing up or
              down, and no clear sense of what any of it means for them.
            </p>
            <p>
              VYRA exists to close that gap. Not a search engine, not a
              symptom checker: a considered, source-traceable reading of your
              own results, written for a person rather than a physician.
            </p>

            <dl className="intro__details">
              {DETAILS.map((detail) => (
                <div key={detail.label}>
                  <dt>{detail.label}</dt>
                  <dd>{detail.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </div>
    </section>
  )
}

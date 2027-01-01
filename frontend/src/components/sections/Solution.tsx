const CAPABILITIES = [
  {
    number: 'i',
    title: 'Takes the document',
    body: 'A medical PDF goes straight into the workspace. The format is checked in the browser before anything leaves the page.',
  },
  {
    number: 'ii',
    title: 'Finds out what it is',
    body: 'The report is classified before it is read, so a lipid panel and a full blood count are not treated as the same document.',
  },
  {
    number: 'iii',
    title: 'Returns what is in it',
    body: 'Values come back in labelled sections with their units and reference ranges, presented as one reading rather than a raw dump.',
  },
]

export function Solution() {
  return (
    <section id="solution" className="solution" data-nav="light" aria-labelledby="solution-title">
      <div className="solution__inner">
        <div className="solution__copy">
          <p className="kicker" data-reveal>
            <span>03</span> The solution
          </p>

          <h2 id="solution-title" className="section-title solution__title" data-reveal>
            One report in.
            <br />
            A <em>clear</em> reading out.
          </h2>

          <p className="solution__lede" data-reveal>
            VYRA turns the document you were handed into a structured account of
            what it contains — classified, extracted, and shown in one place.
          </p>

          <ul className="solution__list">
            {CAPABILITIES.map((item) => (
              <li key={item.number} data-reveal>
                <span className="solution__numeral">{item.number}</span>
                <div>
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <figure className="report" data-reveal>
          <div className="report__chrome">
            <span className="report__dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="report__file">lipid-panel · mar 2025.pdf</span>
            <span className="report__badge">Layout example</span>
          </div>

          <div className="report__body">
            <div className="report__row report__row--head">
              <span>Marker</span>
              <span>Result</span>
              <span>Range</span>
              <span>Flag</span>
            </div>

            {[
              { name: 'LDL cholesterol', value: '142', range: '50–100', state: 'Above range', tone: 'warm' },
              { name: 'HDL cholesterol', value: '58', range: '40–90', state: 'Optimal', tone: 'good' },
              { name: 'Triglycerides', value: '118', range: '40–150', state: 'Comfortable', tone: 'good' },
              { name: 'HbA1c', value: '5.4', range: '4.0–5.6', state: 'In range', tone: 'good' },
            ].map((row) => (
              <div className="report__row" key={row.name}>
                <span className="report__name">{row.name}</span>
                <span className={`report__value report__value--${row.tone}`}>{row.value}</span>
                <span className="report__range">{row.range}</span>
                <span className={`report__state report__state--${row.tone}`}>{row.state}</span>
              </div>
            ))}

            <div className="report__note">
              <span className="report__note-label">Classification</span>
              <p>
                Lipid panel. Each value arrives with its unit, its reference
                range and the section of the document it was read from.
              </p>
              <div className="report__meta">
                <span>Extracted · 4 fields</span>
                <span>·</span>
                <span>1 section</span>
              </div>
            </div>
          </div>

          <figcaption className="report__caption">
            An example of the result layout, not an analysed document. Values are
            placeholders.
          </figcaption>
        </figure>
      </div>
    </section>
  )
}

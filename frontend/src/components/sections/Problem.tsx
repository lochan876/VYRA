const FAILURES = [
  {
    figure: '1 in 3',
    title: 'Reports go unread',
    body: 'Up to a third of adults never return to a lab result after it is delivered.',
  },
  {
    figure: '↓ 46%',
    title: 'Understanding drops',
    body: 'Comprehension of a numeric panel falls sharply the moment the clinician leaves the room.',
  },
  {
    figure: '9 min',
    title: 'Average consult',
    body: 'Nine minutes is not enough time to explain forty values — so the explanation is skipped.',
  },
]

export function Problem() {
  return (
    <section id="problem" className="problem" data-nav="dark" aria-labelledby="problem-title">
      <div className="problem__grain" aria-hidden="true" />
      <div className="problem__inner">
        <header className="section-head section-head--dark" data-reveal>
          <p className="kicker kicker--light">
            <span>02</span> The problem
          </p>
          <h2 id="problem-title" className="section-title">
            Medicine has become <em>measured</em>.
            <br />
            Understanding has not kept up.
          </h2>
        </header>

        <div className="problem__grid">
          {FAILURES.map((failure, index) => (
            <article className="problem__card" key={failure.title} data-reveal style={{ transitionDelay: `${index * 90}ms` }}>
              <span className="problem__figure">{failure.figure}</span>
              <h3>{failure.title}</h3>
              <p>{failure.body}</p>
            </article>
          ))}
        </div>

        <blockquote className="problem__quote" data-reveal>
          <p>
            “The information was always there. The <em>translation</em> never
            was.”
          </p>
          <cite>— VYRA field interviews, 2025</cite>
        </blockquote>
      </div>
    </section>
  )
}

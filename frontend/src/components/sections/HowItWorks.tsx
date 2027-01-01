/**
 * `/method` — the workflow.
 *
 * The five stages below are the same states the workspace reports, so the page
 * describes the product as it is actually built rather than an imagined
 * pipeline. Anything the service does not claim is not shown here.
 */

const STAGES = [
  {
    step: '01',
    title: 'Upload',
    body: 'A medical PDF is added to the workspace, by drag or by choosing a file. The intake checks the format and size before anything is sent.',
    tag: 'PDF',
  },
  {
    step: '02',
    title: 'Processing',
    body: 'The document is read and prepared for analysis. This is the longest stage, and it is the service that decides when it has finished.',
    tag: 'In service',
  },
  {
    step: '03',
    title: 'Classification',
    body: 'The report is identified and placed in a category — a lipid panel, a full blood count, and so on — so the right fields are looked for next.',
    tag: 'Report category',
  },
  {
    step: '04',
    title: 'Extraction',
    body: 'The values inside the document are pulled out and returned with their units, reference ranges and statuses where the service provides them.',
    tag: 'Structured values',
  },
  {
    step: '05',
    title: 'Result',
    body: 'The classification and the extracted information are presented together as one reading, section by section, exactly as the service returned them.',
    tag: 'One reading',
  },
]

export function HowItWorks() {
  return (
    <section
      id="method"
      className="method vyra-page vyra-page--editorial"
      data-nav="light"
      aria-labelledby="method-title"
    >
      <div className="method__inner">
        <header className="section-head" data-reveal>
          <p className="kicker">
            <span>04</span> How it works
          </p>
          <h2 id="method-title" className="section-title">
            Five stages, <em>one</em> reading.
          </h2>
          <p className="method__intro">
            This is the workflow the workspace runs. The stages below are the states
            you will see while a report is being processed.
          </p>
        </header>

        <ol className="method__steps method__steps--five">
          {STAGES.map((stage, index) => (
            <li
              className="method__step"
              key={stage.step}
              data-reveal
              style={{ transitionDelay: `${index * 110}ms` }}
            >
              <div className="method__marker" aria-hidden="true">
                <span className="method__dot" />
                <span className="method__line" />
              </div>
              <span className="method__step-index">Stage {stage.step}</span>
              <h3>{stage.title}</h3>
              <p>{stage.body}</p>
              <span className="method__tag">{stage.tag}</span>
            </li>
          ))}
        </ol>

        <p className="method__note" data-reveal>
          VYRA reads and structures documents. It does not diagnose, prescribe, or
          replace a clinician’s reading of your results.
        </p>
      </div>
    </section>
  )
}

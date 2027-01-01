import type { ReportAnalysis } from '../../lib/reportContract'

/**
 * Render a completed analysis.
 *
 * Every value shown here came out of the analysis object. The component has no
 * fallback data: if the backend returns nothing for a section, the section is
 * not rendered at all, so the workspace can never show invented results.
 */
export function ReportResults({ analysis }: { analysis: ReportAnalysis }) {
  const { classification, sections } = analysis
  const hasSections = Boolean(sections && sections.length > 0)

  return (
    <div className="vyra-results">
      {classification && (
        <section className="vyra-results__section" aria-labelledby="vyra-classification">
          <header className="vyra-results__head">
            <h3 id="vyra-classification">Classification</h3>
            <p>The category the service assigned to this document.</p>
          </header>

          <div className="vyra-results__classification">
            <div className="vyra-results__category">
              <span className="vyra-results__category-label">Report category</span>
              <strong>{classification.category}</strong>
            </div>
            <div className="vyra-results__category">
              <span className="vyra-results__category-label">Status</span>
              <strong>{classification.status}</strong>
            </div>
          </div>

          {classification.metadata && classification.metadata.length > 0 && (
            <dl className="vyra-results__meta">
              {classification.metadata.map((entry) => (
                <div key={`${entry.label}-${entry.value}`}>
                  <dt>{entry.label}</dt>
                  <dd>{entry.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      )}

      {hasSections &&
        sections!.map((section) => (
          <section
            className="vyra-results__section"
            key={section.key}
            aria-labelledby={`vyra-section-${section.key}`}
          >
            <header className="vyra-results__head">
              <h3 id={`vyra-section-${section.key}`}>{section.title}</h3>
              <p>
                {section.fields.length} {section.fields.length === 1 ? 'value' : 'values'} extracted
              </p>
            </header>

            <div className="vyra-results__table" role="table" aria-label={section.title}>
              <div className="vyra-results__row vyra-results__row--head" role="row">
                <span role="columnheader">Field</span>
                <span role="columnheader">Value</span>
                <span role="columnheader">Reference</span>
                <span role="columnheader">Status</span>
              </div>
              {section.fields.map((field) => (
                <div className="vyra-results__row" role="row" key={field.key}>
                  <span className="vyra-results__field" role="cell">
                    {field.label}
                  </span>
                  <span className="vyra-results__value" role="cell">
                    {field.value}
                    {field.unit && <em className="vyra-results__unit">{field.unit}</em>}
                  </span>
                  <span className="vyra-results__range" role="cell">
                    {field.referenceRange ?? '—'}
                  </span>
                  <span className="vyra-results__status" role="cell">
                    {field.status ?? '—'}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}

      {!classification && !hasSections && (
        <div className="vyra-empty-state">
          <p className="vyra-empty-state__title">The analysis finished without a result</p>
          <p className="vyra-empty-state__body">
            The service reported completion but returned no classification or extracted
            values for this document.
          </p>
        </div>
      )}
    </div>
  )
}

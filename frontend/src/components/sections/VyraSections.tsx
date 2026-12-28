import { useState } from 'react'
import type { FormEvent } from 'react'
import type { VyraRoute } from '../../hooks/useRouter'

interface PageSectionProps {
  onNavigate: (route: VyraRoute) => void
}

export function OriginPage({ onNavigate }: PageSectionProps) {
  return (
    <section className="vyra-page">
      <div className="vyra-scrim">
        <div className="vyra-eyebrow">Nature Intelligence</div>
        <h1 className="vyra-title">Biological signals, interpreted with calm precision.</h1>
        <p className="vyra-lede">
          VYRA pairs structured clinical context with organic clarity so complex health data
          reads as coherent guidance rather than fragmented noise.
        </p>
        <div className="vyra-actions">
          <button
            type="button"
            className="vyra-btn-primary"
            onClick={() => onNavigate('/premise')}
          >
            Explore the Premise
          </button>
          <button
            type="button"
            className="vyra-btn-secondary"
            onClick={() => onNavigate('/product')}
          >
            Inspect Product View
          </button>
        </div>

        <div className="vyra-stats">
          <div className="vyra-stat">
            <div className="vyra-stat__value">8 Routes</div>
            <div className="vyra-stat__label">Dedicated editorial views</div>
          </div>
          <div className="vyra-stat">
            <div className="vyra-stat__value">24 Orbits</div>
            <div className="vyra-stat__label">Spatial depth spheres</div>
          </div>
          <div className="vyra-stat">
            <div className="vyra-stat__value">0px Clip</div>
            <div className="vyra-stat__label">Horizontal overflow guarded</div>
          </div>
        </div>
      </div>
    </section>
  )
}

export function PremisePage({ onNavigate }: PageSectionProps) {
  return (
    <section className="vyra-page">
      <div className="vyra-scrim">
        <div className="vyra-eyebrow">Premise</div>
        <h2 className="vyra-title">Health intelligence belongs beside quiet science.</h2>
        <p className="vyra-lede">
          Rather than overwhelming patients and clinicians with dense alert walls, VYRA
          organizes longitudinal markers around clear biological baselines.
        </p>
        <div className="vyra-actions">
          <button
            type="button"
            className="vyra-btn-primary"
            onClick={() => onNavigate('/problem')}
          >
            See the Problem
          </button>
        </div>
      </div>
    </section>
  )
}

export function ProblemPage({ onNavigate }: PageSectionProps) {
  return (
    <section className="vyra-page">
      <div className="vyra-scrim vyra-scrim--dark">
        <div className="vyra-eyebrow">The Problem</div>
        <h2 className="vyra-title">Fragmented reports hide early shifts.</h2>
        <p className="vyra-lede">
          Lab panels, notes, and follow-ups often live in disconnected silos—making subtle
          trends difficult to spot before they compound.
        </p>
        <div className="vyra-actions">
          <button
            type="button"
            className="vyra-btn-secondary"
            onClick={() => onNavigate('/solution')}
          >
            View the Solution
          </button>
        </div>
      </div>
    </section>
  )
}

export function SolutionPage({ onNavigate }: PageSectionProps) {
  return (
    <section className="vyra-page">
      <div className="vyra-scrim">
        <div className="vyra-eyebrow">VYRA Solution</div>
        <h2 className="vyra-title">One unified narrative across every biomarker.</h2>
        <p className="vyra-lede">
          VYRA normalizes records, highlights reference shifts, and frames clear questions for
          care conversations without inventing diagnoses.
        </p>
        <div className="vyra-actions">
          <button
            type="button"
            className="vyra-btn-primary"
            onClick={() => onNavigate('/method')}
          >
            How It Works
          </button>
        </div>
      </div>
    </section>
  )
}

export function MethodPage({ onNavigate }: PageSectionProps) {
  const stages = [
    {
      title: '01 · Ingest & Normalize',
      body: 'Structured lab values and narrative summaries are aligned to consistent units and timelines.',
    },
    {
      title: '02 · Contextualize Trends',
      body: 'Changes are evaluated against historical baselines and transparent reference intervals.',
    },
    {
      title: '03 · Surface Clear Next Steps',
      body: 'Key takeaways and clinician-ready questions are grouped cleanly without jargon.',
    },
  ]

  return (
    <section className="vyra-page">
      <div className="vyra-scrim">
        <div className="vyra-eyebrow">Method</div>
        <h2 className="vyra-title">Three deliberate stages.</h2>
        <div className="vyra-grid-3">
          {stages.map((s) => (
            <article key={s.title} className="vyra-card">
              <h3 className="vyra-card__title">{s.title}</h3>
              <p className="vyra-card__body">{s.body}</p>
            </article>
          ))}
        </div>
        <div className="vyra-actions" style={{ marginTop: '1.5rem' }}>
          <button
            type="button"
            className="vyra-btn-primary"
            onClick={() => onNavigate('/features')}
          >
            Explore Features
          </button>
        </div>
      </div>
    </section>
  )
}

export function FeaturesPage({ onNavigate }: PageSectionProps) {
  const items = [
    {
      title: 'Reference Range Clarity',
      body: 'Immediate visual distinction between normal, borderline, and out-of-range metrics.',
    },
    {
      title: 'Longitudinal History',
      body: 'Track repeat panels over months and years to see direction rather than isolated snapshots.',
    },
    {
      title: 'Calm Reading Surfaces',
      body: 'High-contrast typography paired with warm ivory and botanical greens to reduce eye strain.',
    },
  ]

  return (
    <section className="vyra-page">
      <div className="vyra-scrim">
        <div className="vyra-eyebrow">Capabilities</div>
        <h2 className="vyra-title">Designed for sustained comprehension.</h2>
        <div className="vyra-grid-3">
          {items.map((item) => (
            <article key={item.title} className="vyra-card">
              <h3 className="vyra-card__title">{item.title}</h3>
              <p className="vyra-card__body">{item.body}</p>
            </article>
          ))}
        </div>
        <div className="vyra-actions" style={{ marginTop: '1.5rem' }}>
          <button
            type="button"
            className="vyra-btn-primary"
            onClick={() => onNavigate('/product')}
          >
            See Product View
          </button>
        </div>
      </div>
    </section>
  )
}

export function ProductPage({ onNavigate }: PageSectionProps) {
  return (
    <section className="vyra-page">
      <div className="vyra-scrim">
        <div className="vyra-eyebrow">Product Preview</div>
        <h2 className="vyra-title">Structured insight at a glance.</h2>
        <p className="vyra-lede">
          Summary cards, biomarker tables, and report history share a single botanical design
          system across desktop and mobile.
        </p>
        <div className="vyra-grid-3">
          <div className="vyra-card">
            <h3 className="vyra-card__title">Metabolic Panel</h3>
            <p className="vyra-card__body">14 markers synced · Last reviewed in Q4</p>
          </div>
          <div className="vyra-card">
            <h3 className="vyra-card__title">Lipid &amp; ApoB Trend</h3>
            <p className="vyra-card__body">Steady 12-month trajectory within target band</p>
          </div>
          <div className="vyra-card">
            <h3 className="vyra-card__title">Visit Brief</h3>
            <p className="vyra-card__body">3 concise discussion points prepared for review</p>
          </div>
        </div>
        <div className="vyra-actions" style={{ marginTop: '1.5rem' }}>
          <button
            type="button"
            className="vyra-btn-primary"
            onClick={() => onNavigate('/access')}
          >
            Request Early Access
          </button>
        </div>
      </div>
    </section>
  )
}

export function AccessPage(_props: PageSectionProps) {
  const [email, setEmail] = useState('')
  const [submitted, setSubmitted] = useState(false)

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!email.trim()) return
    setSubmitted(true)
  }

  return (
    <section className="vyra-page">
      <div className="vyra-scrim">
        <div className="vyra-eyebrow">Early Access</div>
        <h2 className="vyra-title">Bring calm structure to health data.</h2>
        <p className="vyra-lede">
          Join the VYRA release list for updates as new biological workflows come online.
        </p>
        {submitted ? (
          <p className="vyra-lede">
            Registered <strong>{email}</strong> for early access updates.
          </p>
        ) : (
          <form className="vyra-form" onSubmit={handleSubmit}>
            <input
              type="email"
              required
              placeholder="you@example.com"
              aria-label="Email address"
              className="vyra-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <button type="submit" className="vyra-btn-primary">
              Request Access
            </button>
          </form>
        )}
      </div>
    </section>
  )
}

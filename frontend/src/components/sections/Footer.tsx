import { PageLink } from '../PageLink'
import { Mark } from '../Mark'
import type { RouteId } from '../../router'

/**
 * Footer links resolve to the page that actually holds the material rather than
 * to `#hero`: now that each movement is a URL, a link can honestly say where it
 * goes instead of dumping the reader back at the top.
 */
const COLUMNS: { title: string; links: { label: string; to: RouteId }[] }[] = [
  {
    title: 'Product',
    links: [
      { label: 'Overview', to: 'product' },
      { label: 'Premise', to: 'intro' },
      { label: 'Method', to: 'method' },
      { label: 'Features', to: 'features' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'About', to: 'intro' },
      { label: 'Problem', to: 'problem' },
      { label: 'Solution', to: 'solution' },
      { label: 'Contact', to: 'invitation' },
    ],
  },
  {
    title: 'Resources',
    links: [
      { label: 'How it works', to: 'method' },
      { label: 'Features', to: 'features' },
      { label: 'Access', to: 'invitation' },
      { label: 'Home', to: 'hero' },
    ],
  },
]

export function Footer() {
  return (
    <footer id="footer" className="footer" data-nav="dark">
      <div className="footer__grain" aria-hidden="true" />
      <div className="footer__inner">
        <div className="footer__top">
          <div className="footer__brand">
            <Mark className="footer__mark" size={40} />
            <span className="footer__word">VYRA</span>
            <p>
              Clinical intelligence, written for the person holding the report.
            </p>
          </div>

          <div className="footer__columns">
            {COLUMNS.map((column) => (
              <div className="footer__column" key={column.title}>
                <h3>{column.title}</h3>
                <ul>
                  {column.links.map((link) => (
                    <li key={link.label}>
                      <PageLink to={link.to}>{link.label}</PageLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>

        <div className="footer__rule" />

        <div className="footer__bottom">
          <p>© 2026 VYRA Health Technologies. Bengaluru, India.</p>
          <p className="footer__disclaimer">
            VYRA supports understanding. It does not diagnose, prescribe, or
            replace a clinician. In an emergency, seek immediate care.
          </p>
          <div className="footer__legal">
            <PageLink to="intro">Privacy</PageLink>
            <PageLink to="intro">Terms</PageLink>
            <PageLink to="intro">Security</PageLink>
          </div>
        </div>
      </div>
    </footer>
  )
}

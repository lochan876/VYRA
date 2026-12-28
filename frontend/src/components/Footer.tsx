import type { VyraRoute } from '../hooks/useRouter'
import { VYRA_PAGES } from '../hooks/useRouter'
import { PageLink } from './PageLink'

interface FooterProps {
  onNavigate: (route: VyraRoute) => void
}

export function Footer({ onNavigate }: FooterProps) {
  return (
    <footer className="vyra-footer">
      <div>
        <strong>VYRA</strong> · Nature Intelligence Frontend
      </div>
      <div className="vyra-footer__links">
        {VYRA_PAGES.map((p) => (
          <PageLink key={p.route} to={p.route} onNavigate={onNavigate}>
            {p.label}
          </PageLink>
        ))}
      </div>
    </footer>
  )
}

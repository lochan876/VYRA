import type { VyraRoute } from '../hooks/useRouter'
import { VYRA_PAGES } from '../hooks/useRouter'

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
        {VYRA_PAGES.map((page) => (
          <a
            key={page.route}
            href={page.route}
            onClick={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey ||
                event.button !== 0
              ) return
              event.preventDefault()
              onNavigate(page.route)
            }}
          >
            {page.label}
          </a>
        ))}
      </div>
    </footer>
  )
}

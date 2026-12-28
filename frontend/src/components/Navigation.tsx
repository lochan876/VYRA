import { useEffect, useState } from 'react'
import type { VyraRoute } from '../hooks/useRouter'
import { VYRA_PAGES } from '../hooks/useRouter'
import { PageLink } from './PageLink'

interface NavigationProps {
  currentRoute: VyraRoute
  onNavigate: (route: VyraRoute) => void
}

export function Navigation({ currentRoute, onNavigate }: NavigationProps) {
  const [scrolled, setScrolled] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const currentIndex = Math.max(
    0,
    VYRA_PAGES.findIndex((p) => p.route === currentRoute)
  )

  return (
    <>
      <header className={`vyra-nav${scrolled ? ' is-scrolled' : ''}`}>
        <PageLink to="/" onNavigate={onNavigate} className="vyra-nav__brand">
          <img src="/vyra-mark.svg" alt="VYRA mark" width={26} height={26} />
          <span>VYRA</span>
        </PageLink>

        <nav className="vyra-nav__links" aria-label="Primary pages">
          {VYRA_PAGES.map((p) => (
            <PageLink
              key={p.route}
              to={p.route}
              onNavigate={onNavigate}
              className={`vyra-nav__link${currentRoute === p.route ? ' is-active' : ''}`}
            >
              {p.label}
            </PageLink>
          ))}
        </nav>

        <button
          type="button"
          className="vyra-nav__toggle"
          onClick={() => setMenuOpen(true)}
        >
          Pages
        </button>
      </header>

      <aside className="vyra-rail" aria-label="Page progression">
        {VYRA_PAGES.map((p, idx) => (
          <button
            key={p.route}
            type="button"
            title={p.label}
            aria-label={`Go to ${p.label}`}
            className={`vyra-rail__dot${idx === currentIndex ? ' is-active' : ''}`}
            onClick={() => onNavigate(p.route)}
          />
        ))}
      </aside>

      {menuOpen ? (
        <div className="vyra-mobile-sheet" role="dialog" aria-label="Page index">
          <button
            type="button"
            className="vyra-mobile-sheet__close"
            onClick={() => setMenuOpen(false)}
          >
            Close
          </button>
          {VYRA_PAGES.map((p) => (
            <button
              key={p.route}
              type="button"
              className="vyra-mobile-sheet__item"
              onClick={() => {
                setMenuOpen(false)
                onNavigate(p.route)
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  )
}

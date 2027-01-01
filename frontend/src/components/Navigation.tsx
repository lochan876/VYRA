import { useEffect, useState } from 'react'
import { Mark } from './Mark'
import { ROUTES, type RouteId } from '../router'

type NavigationProps = {
  theme: 'light' | 'dark'
  activeSection: RouteId
  onNavigate: (id: RouteId) => void
}

/** The four movements the bar shows; the sheet carries the full index. */
const PRIMARY: RouteId[] = ['intro', 'problem', 'method', 'product']

const byId = (id: RouteId) => ROUTES.find((route) => route.id === id)!

export function Navigation({ theme, activeSection, onNavigate }: NavigationProps) {
  const [open, setOpen] = useState(false)
  // Closing the sheet belongs to navigation, not to a state-syncing effect: the
  // sheet remembers which route it was opened for and is considered shut the
  // moment the route moves on.
  const [openedFor, setOpenedFor] = useState(activeSection)
  // Pages taller than the viewport still scroll, so the bar keeps its blurred
  // state for content passing underneath it.
  const [scrolled, setScrolled] = useState(false)

  useEffect(() => {
    // A single boolean, so there is nothing to batch: React bails out when the
    // value is unchanged, and no per-frame work happens either way.
    const onScroll = () => setScrolled(window.scrollY > 24)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  if (openedFor !== activeSection) {
    setOpenedFor(activeSection)
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const darkText = theme === 'dark'

  const go = (id: RouteId) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    // Let modified clicks fall through to the browser (new tab, new window).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    onNavigate(id)
    setOpen(false)
  }

  return (
    <header
      className={`vyra-nav${scrolled ? ' is-scrolled' : ''}${
        darkText ? ' is-on-dark' : ''
      }${open ? ' is-open' : ''}`}
    >
      <a className="vyra-nav__brand" href="/" aria-label="VYRA — home" onClick={go('hero')}>
        <Mark className="vyra-nav__mark" />
        <span className="vyra-nav__word">{'VYRA'}</span>
      </a>

      <nav className="vyra-nav__links" aria-label="Primary">
        {PRIMARY.map((id) => (
          <a
            key={id}
            href={byId(id).path}
            aria-current={activeSection === id ? 'page' : undefined}
            className={`vyra-nav__link${activeSection === id ? ' is-active' : ''}`}
            onClick={go(id)}
          >
            {byId(id).label}
          </a>
        ))}
      </nav>

      <div className="vyra-nav__actions">
        <a className="vyra-nav__cta" href={byId('invitation').path} onClick={go('invitation')}>
          Request access
        </a>
        <button
          type="button"
          className="vyra-nav__burger"
          aria-expanded={open}
          aria-controls="vyra-nav-sheet"
          onClick={() => setOpen((value) => !value)}
        >
          <span className="vyra-nav__burger-label">{open ? 'Close' : 'Menu'}</span>
          <span className="vyra-nav__burger-bars" aria-hidden="true">
            <i />
            <i />
          </span>
        </button>
      </div>

      <button
        type="button"
        className="vyra-nav__scrim"
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => setOpen(false)}
        hidden={!open}
      />

      <div id="vyra-nav-sheet" className="vyra-nav__sheet" hidden={!open}>
        {ROUTES.map((route) => (
          <a
            key={route.id}
            href={route.path}
            aria-current={activeSection === route.id ? 'page' : undefined}
            onClick={go(route.id)}
          >
            {route.label}
          </a>
        ))}
      </div>
    </header>
  )
}

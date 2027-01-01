import { ROUTES, type RouteId } from '../router'

type JourneyRailProps = {
  activeSection: string
  theme: 'light' | 'dark'
  onNavigate: (id: RouteId) => void
}

/** Every stop except the origin and the closing invitation is a page in the menu. */
const STOPS: { id: RouteId; label: string }[] = [
  { id: 'hero', label: 'Origin' },
  { id: 'intro', label: 'Premise' },
  { id: 'problem', label: 'Problem' },
  { id: 'solution', label: 'Solution' },
  { id: 'method', label: 'Method' },
  { id: 'features', label: 'Features' },
  { id: 'product', label: 'Product' },
  { id: 'invitation', label: 'Access' },
]

const pathOf = (id: RouteId) => ROUTES.find((route) => route.id === id)?.path ?? '/'

/**
 * A quiet vertical index of the pages, tied to the helix phases. Each stop is a
 * real link, so the rail doubles as a second menu and keeps working with the
 * keyboard and with open-in-new-tab.
 */
export function JourneyRail({ activeSection, theme, onNavigate }: JourneyRailProps) {
  return (
    <nav
      className={`journey-rail${theme === 'dark' ? ' journey-rail--dark' : ''}`}
      aria-label="Page index"
    >
      {STOPS.map((stop) => {
        const active = activeSection === stop.id
        return (
          <a
            key={stop.id}
            href={pathOf(stop.id)}
            className={`journey-rail__item${active ? ' is-active' : ''}`}
            aria-current={active ? 'page' : undefined}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
              event.preventDefault()
              onNavigate(stop.id)
            }}
          >
            <span>{stop.label}</span>
            <i aria-hidden="true" />
          </a>
        )
      })}
    </nav>
  )
}

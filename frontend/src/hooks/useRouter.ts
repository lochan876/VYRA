import { useCallback, useEffect, useState } from 'react'

export type VyraRoute =
  | '/'
  | '/premise'
  | '/problem'
  | '/solution'
  | '/method'
  | '/features'
  | '/product'
  | '/access'

export const VYRA_PAGES: { route: VyraRoute; label: string; title: string }[] = [
  { route: '/', label: 'Origin', title: 'VYRA — Nature Intelligence' },
  { route: '/premise', label: 'Premise', title: 'Premise — VYRA' },
  { route: '/problem', label: 'Problem', title: 'Problem — VYRA' },
  { route: '/solution', label: 'Solution', title: 'Solution — VYRA' },
  { route: '/method', label: 'Method', title: 'Method — VYRA' },
  { route: '/features', label: 'Features', title: 'Features — VYRA' },
  { route: '/product', label: 'Product', title: 'Product — VYRA' },
  { route: '/access', label: 'Access', title: 'Access — VYRA' },
]

function normalizeRoute(pathname: string): VyraRoute {
  const matched = VYRA_PAGES.find((p) => p.route === pathname)
  return matched ? matched.route : '/'
}

export function useRouter() {
  const [route, setRoute] = useState<VyraRoute>(() =>
    typeof window === 'undefined' ? '/' : normalizeRoute(window.location.pathname)
  )

  useEffect(() => {
    const onPopState = () => {
      setRoute(normalizeRoute(window.location.pathname))
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    const page = VYRA_PAGES.find((p) => p.route === route)
    if (page) {
      document.title = page.title
    }
  }, [route])

  const navigate = useCallback((nextRoute: VyraRoute) => {
    if (nextRoute === route) return
    window.history.pushState({}, '', nextRoute)
    setRoute(nextRoute)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [route])

  const index = Math.max(
    0,
    VYRA_PAGES.findIndex((p) => p.route === route)
  )

  return { route, index, pages: VYRA_PAGES, navigate }
}

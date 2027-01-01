import { createContext, useContext, type AnchorHTMLAttributes, type ReactNode } from 'react'
import type { VyraRoute } from '../hooks/useRouter'

type LegacyRoute =
  | 'hero'
  | 'intro'
  | 'problem'
  | 'solution'
  | 'method'
  | 'features'
  | 'product'
  | 'invitation'
  | 'workspace'

const ROUTE_PATHS: Record<LegacyRoute, VyraRoute> = {
  hero: '/',
  intro: '/premise',
  problem: '/problem',
  solution: '/solution',
  method: '/method',
  features: '/features',
  product: '/workspace',
  invitation: '/access',
  workspace: '/workspace',
}

const NavigationContext = createContext<(route: VyraRoute) => void>(() => {})

export function LegacyNavigationProvider({
  navigate,
  children,
}: {
  navigate: (route: VyraRoute) => void
  children: ReactNode
}) {
  return (
    <NavigationContext.Provider value={navigate}>
      {children}
    </NavigationContext.Provider>
  )
}

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  to: LegacyRoute
}

export function PageLink({ to, children, onClick, ...rest }: Props) {
  const navigate = useContext(NavigationContext)
  const path = ROUTE_PATHS[to]

  return (
    <a
      {...rest}
      href={path}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented) return

        if (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          event.button !== 0
        ) return

        event.preventDefault()
        navigate(path)
      }}
    >
      {children}
    </a>
  )
}
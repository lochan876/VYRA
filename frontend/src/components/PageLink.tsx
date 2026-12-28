import type { ReactNode } from 'react'
import type { VyraRoute } from '../hooks/useRouter'

interface PageLinkProps {
  to: VyraRoute
  onNavigate: (route: VyraRoute) => void
  className?: string
  children: ReactNode
}

export function PageLink({ to, onNavigate, className, children }: PageLinkProps) {
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
          return
        }
        e.preventDefault()
        onNavigate(to)
      }}
    >
      {children}
    </a>
  )
}

export type RouteId =
  | 'hero'
  | 'intro'
  | 'problem'
  | 'solution'
  | 'method'
  | 'features'
  | 'product'
  | 'invitation'

export const ROUTES: { id: RouteId; label: string; path: string }[] = [
  { id: 'hero', label: 'Origin', path: '/' },
  { id: 'intro', label: 'Premise', path: '/premise' },
  { id: 'problem', label: 'Problem', path: '/problem' },
  { id: 'solution', label: 'Solution', path: '/solution' },
  { id: 'method', label: 'Method', path: '/method' },
  { id: 'features', label: 'Features', path: '/features' },
  { id: 'product', label: 'Product', path: '/workspace' },
  { id: 'invitation', label: 'Access', path: '/access' },
]

export function pathForRoute(id: RouteId): string {
  return ROUTES.find((route) => route.id === id)?.path ?? '/'
}

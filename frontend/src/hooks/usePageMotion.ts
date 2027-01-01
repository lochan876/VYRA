import type { VyraRoute } from './useRouter'

const ROUTE_BEAM_MAP: Record<VyraRoute, number> = {
  '/': 0.0,
  '/premise': 0.14,
  '/problem': 0.28,
  '/solution': 0.42,
  '/method': 0.56,
  '/features': 0.7,
  '/product': 0.85,
  '/access': 1.0,
    '/workspace': 1.0,
}

export function usePageMotion(route: VyraRoute) {
  const beam = ROUTE_BEAM_MAP[route] ?? 0
  const isQuiet = route !== '/'
  return { beam, isQuiet }
}


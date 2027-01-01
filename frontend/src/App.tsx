import { WorkspacePage } from './pages/WorkspacePage'
import { DnaBackdrop } from './components/DnaBackdrop'
import { Navigation } from './components/Navigation'
import { LegacyNavigationProvider } from './components/LegacyPageLink'
import { Hero } from './components/sections/Hero'
import { Intro } from './components/sections/Intro'
import { Problem } from './components/sections/Problem'
import { Solution } from './components/sections/Solution'
import { HowItWorks } from './components/sections/HowItWorks'
import { Features } from './components/sections/Features'
import { FinalCta } from './components/sections/FinalCta'
import { Footer } from './components/sections/Footer'
import { usePageMotion } from './hooks/usePageMotion'
import { useRouter, type VyraRoute } from './hooks/useRouter'
import type { RouteId } from './router'

const ACTIVE_SECTION: Record<VyraRoute, RouteId> = {
  '/': 'hero',
  '/premise': 'intro',
  '/problem': 'problem',
  '/solution': 'solution',
  '/method': 'method',
  '/features': 'features',
  '/product': 'product',
  '/workspace': 'product',
  '/access': 'invitation',
}

export function App() {
  const { route, navigate } = useRouter()
  const { beam } = usePageMotion(route)
  const activeSection = ACTIVE_SECTION[route]

  const renderPage = () => {
    switch (route) {
      case '/premise':
        return <Intro />
      case '/problem':
        return <Problem />
      case '/solution':
        return <Solution />
      case '/method':
        return <HowItWorks />
      case '/features':
        return <Features />
      case '/product':
      case '/workspace':
        return <WorkspacePage />
      case '/access':
        return <FinalCta />
      case '/':
      default:
        return <Hero />
    }
  }

  const handleLegacyNavigation = (id: RouteId) => {
    const target = id === 'hero' ? '/' :
      id === 'intro' ? '/premise' :
      id === 'problem' ? '/problem' :
      id === 'solution' ? '/solution' :
      id === 'method' ? '/method' :
      id === 'features' ? '/features' :
      id === 'product' ? '/workspace' : '/access'

    navigate(target)
  }

  return (
    <LegacyNavigationProvider navigate={navigate}>
      <div className="vyra-shell">
        <a className="vyra-skip" href="#main">
          Skip to content
        </a>
        <DnaBackdrop beam={beam} />
        <Navigation
          theme="light"
          activeSection={activeSection}
          onNavigate={handleLegacyNavigation}
        />
        <main className="vyra-main" id="main">
          {renderPage()}
        </main>
        <Footer />
      </div>
    </LegacyNavigationProvider>
  )
}

export default App



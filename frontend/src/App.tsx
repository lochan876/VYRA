import { DnaBackdrop } from './components/DnaBackdrop'
import { Footer } from './components/Footer'
import { Navigation } from './components/Navigation'
import {
  AccessPage,
  FeaturesPage,
  MethodPage,
  OriginPage,
  PremisePage,
  ProblemPage,
  ProductPage,
  SolutionPage,
} from './components/sections/VyraSections'
import { usePageMotion } from './hooks/usePageMotion'
import { useRouter } from './hooks/useRouter'

export function App() {
  const { route, navigate } = useRouter()
  const { beam, isQuiet } = usePageMotion(route)

  const renderPage = () => {
    switch (route) {
      case '/premise':
        return <PremisePage onNavigate={navigate} />
      case '/problem':
        return <ProblemPage onNavigate={navigate} />
      case '/solution':
        return <SolutionPage onNavigate={navigate} />
      case '/method':
        return <MethodPage onNavigate={navigate} />
      case '/features':
        return <FeaturesPage onNavigate={navigate} />
      case '/product':
        return <ProductPage onNavigate={navigate} />
      case '/access':
        return <AccessPage onNavigate={navigate} />
      case '/':
      default:
        return <OriginPage onNavigate={navigate} />
    }
  }

  return (
    <div className="vyra-shell">
      <DnaBackdrop beam={beam} isQuiet={isQuiet} />
      <Navigation currentRoute={route} onNavigate={navigate} />
      <main className="vyra-main">{renderPage()}</main>
      <Footer onNavigate={navigate} />
    </div>
  )
}

export default App

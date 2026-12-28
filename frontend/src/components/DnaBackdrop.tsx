import { useEffect, useRef, useState } from 'react'
import { mountVyraHelix } from '../three/vyraHelix'

interface DnaBackdropProps {
  beam: number
  isQuiet?: boolean
}

export function DnaBackdrop({ beam, isQuiet = false }: DnaBackdropProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const controllerRef = useRef<ReturnType<typeof mountVyraHelix> | null>(null)
  const [fallbackMessage, setFallbackMessage] = useState<string | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const isMobile = window.innerWidth <= 768
    const controller = mountVyraHelix(el, {
      beam,
      isMobile,
      onError: (msg) => setFallbackMessage(msg),
    })
    controllerRef.current = controller

    return () => {
      controller.destroy()
      controllerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    controllerRef.current?.update({ beam })
  }, [beam])

  return (
    <div
      className={`dna-backdrop${isQuiet ? ' is-quiet' : ''}`}
      aria-hidden="true"
    >
      <div ref={containerRef} className="dna-backdrop__canvas" />
      {fallbackMessage ? (
        <div className="dna-backdrop__fallback">{fallbackMessage}</div>
      ) : null}
    </div>
  )
}

import { useEffect, useRef } from 'react'
import { createVyraHelix, type HelixController } from '../three/vyraHelix'

export type CrestPresence = 'full' | 'supporting' | 'balanced' | 'secondary' | 'subtle'

type DnaBackdropProps = {
  /** Composition progress across the pages, 0 … 1. */
  beam: number
  /**
   * How present the crest should be on this page.
   *
   *  - `full`      the opening composition, crest at authored strength
   *  - `supporting` editorial pages that carry copy over the artwork
   *  - `balanced`  informational pages with a lot of structure
   *  - `secondary` the workspace, where controls must win
   *  - `subtle`    atmospheric pages (access, footer)
   *
   * Dimming only — the scene, its geometry and its materials are never
   * swapped out, and nothing unmounts between routes.
   */
  presence?: CrestPresence
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Fixed, full-viewport WebGL layer that carries the VYRA DNA helix through the
 * entire page. It sits behind all content and is transparent so section
 * backgrounds can warm or deepen the scene without unmounting it.
 *
 * The canvas is created inside the effect rather than rendered by React: a
 * canvas can only ever hand out one WebGL context, so remounting (StrictMode,
 * HMR) needs a genuinely fresh element.
 */
export function DnaBackdrop({ beam, presence = 'full' }: DnaBackdropProps) {
  const mountRef = useRef<HTMLDivElement | null>(null)
  const controllerRef = useRef<HelixController | null>(null)
  const pointerTarget = useRef({ x: 0, y: 0 })

  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return

    const canvas = document.createElement('canvas')
    canvas.className = 'dna-backdrop__canvas'
    canvas.setAttribute('aria-hidden', 'true')
    mount.appendChild(canvas)

    let controller: HelixController | null = null
    try {
      controller = createVyraHelix({
        canvas,
        reducedMotion: prefersReducedMotion(),
      })
    } catch {
      // No WebGL (or a lost context): the wash still gives the page its warmth.
      canvas.classList.add('is-unavailable')
      return () => {
        canvas.remove()
      }
    }
    controllerRef.current = controller
    canvas.classList.add('is-ready')

    const onPointerMove = (event: PointerEvent) => {
      pointerTarget.current = {
        x: (event.clientX / window.innerWidth) * 2 - 1,
        y: (event.clientY / window.innerHeight) * 2 - 1,
      }
    }

    const onResize = () => controller?.resize()
    const onVisibility = () => {
      if (!document.hidden) controller?.resize()
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('resize', onResize)
    document.addEventListener('fullscreenchange', onResize)
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('fullscreenchange', onResize)
      document.removeEventListener('visibilitychange', onVisibility)
      controllerRef.current = null
      controller.dispose()
      canvas.remove()
    }
  }, [])

  useEffect(() => {
    controllerRef.current?.setProgress(beam)
  }, [beam])

  useEffect(() => {
    let raf = 0
    let x = 0
    let y = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      x += (pointerTarget.current.x - x) * 0.05
      y += (pointerTarget.current.y - y) * 0.05
      controllerRef.current?.setPointer(x, y)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div className={`dna-backdrop is-${presence}`} aria-hidden="true">
      <div className="dna-backdrop__wash" />
      <div ref={mountRef} className="dna-backdrop__mount" />
      <div className="dna-backdrop__grain" />
    </div>
  )
}

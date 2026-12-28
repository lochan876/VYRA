import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

export interface HelixPose {
  x: number
  y: number
  z: number
  roll: number
  yaw: number
  lean: number
  scale: number
}

export interface VyraHelixOptions {
  beam: number
  isMobile?: boolean
  onReady?: () => void
  onError?: (message: string) => void
}

const HELIX_RADIUS = 1.5
const HELIX_HEIGHT = 15
const HELIX_TURNS = 2.4
const TUBE_THICKNESS = 0.24
const THREAD_COUNT = 28
const RING_COUNT = 3
const SPHERE_COUNT = 24

const ROUTE_KEYFRAMES: HelixPose[] = [
  // 0: Origin (/) — slightly right, subtle presence
  { x: 4.4, y: 0.4, z: 0, roll: -0.66, yaw: 0.18, lean: 0.05, scale: 1.35 },
  // 1: Premise (/premise) — vertical at right end, scale 1.6
  { x: 6.8, y: 0, z: 0, roll: 0, yaw: 0.12, lean: 0, scale: 1.6 },
  // 2: Problem (/problem) — horizontal at top, scale 2
  { x: 0, y: 4.8, z: 0, roll: Math.PI / 2, yaw: 0.08, lean: 0, scale: 2.0 },
  // 3: Solution (/solution) — vertical at left end, scale 1.6
  { x: -6.8, y: 0, z: 0, roll: 0, yaw: -0.12, lean: 0, scale: 1.6 },
  // 4: Method (/method) — horizontal at bottom, scale 2
  { x: 0, y: -4.8, z: 0, roll: Math.PI / 2, yaw: -0.08, lean: 0, scale: 2.0 },
  // 5: Features (/features) — vertical at right end, scale 1.6
  { x: 6.8, y: 0.2, z: 0, roll: 0, yaw: 0.14, lean: 0, scale: 1.6 },
  // 6: Product (/product) — horizontal at top, scale 2
  { x: 0, y: 4.8, z: 0, roll: Math.PI / 2, yaw: 0.06, lean: 0, scale: 2.0 },
  // 7: Access (/access) — horizontal at top per explicit final state, scale 2
  { x: 0, y: 4.9, z: 0, roll: Math.PI / 2, yaw: 0.05, lean: 0, scale: 2.0 },
]

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

function samplePose(beam: number): HelixPose {
  const clamped = Math.max(0, Math.min(1, beam))
  const scaled = clamped * (ROUTE_KEYFRAMES.length - 1)
  const idx = Math.min(ROUTE_KEYFRAMES.length - 2, Math.floor(scaled))
  const localT = smoothstep(scaled - idx)
  const a = ROUTE_KEYFRAMES[idx]
  const b = ROUTE_KEYFRAMES[idx + 1]
  const lerp = (u: number, v: number) => u + (v - u) * localT
  return {
    x: lerp(a.x, b.x),
    y: lerp(a.y, b.y),
    z: lerp(a.z, b.z),
    roll: lerp(a.roll, b.roll),
    yaw: lerp(a.yaw, b.yaw),
    lean: lerp(a.lean, b.lean),
    scale: lerp(a.scale, b.scale),
  }
}

export function mountVyraHelix(container: HTMLElement, initial: VyraHelixOptions) {
  let targetBeam = initial.beam
  let isMobile = Boolean(initial.isMobile)
  let disposed = false

  const width = Math.max(1, container.clientWidth || window.innerWidth)
  const height = Math.max(1, container.clientHeight || window.innerHeight)

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  })

  if (!renderer.getContext()) {
    initial.onError?.('WebGL context unavailable')
    renderer.dispose()
    return {
      update(_opts: Partial<VyraHelixOptions>) {},
      destroy() {},
    }
  }

  const maxDpr = isMobile ? 1.5 : 1.75
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr))
  renderer.setSize(width, height)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  renderer.domElement.className = 'dna-backdrop__canvas'
  container.innerHTML = ''
  container.appendChild(renderer.domElement)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100)
  camera.position.set(0, 0, 15.5)

  const pmremGenerator = new THREE.PMREMGenerator(renderer)
  const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture
  scene.environment = envTex
  scene.environmentIntensity = 0.65

  const ambient = new THREE.AmbientLight(0xf2efe6, 0.55)
  scene.add(ambient)

  const keyLight = new THREE.DirectionalLight(0xf2efe6, 1.2)
  keyLight.position.set(6, 9, 12)
  scene.add(keyLight)

  const rimLight = new THREE.DirectionalLight(0x5c7868, 0.75)
  rimLight.position.set(-7, -5, -8)
  scene.add(rimLight)

  const worldGroup = new THREE.Group()
  scene.add(worldGroup)

  const helixGroup = new THREE.Group()
  worldGroup.add(helixGroup)

  const strandMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1f3629'),
    metalness: 0.21,
    roughness: 1 - 0.33,
    transparent: true,
    opacity: 1 - 0.06,
  })

  const threadMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#5c7868'),
    metalness: 0.21,
    roughness: 0.52,
    transparent: true,
    opacity: 0.72,
  })

  const sphereMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#113725'),
    metalness: 0.21,
    roughness: 0.42,
    transparent: true,
    opacity: 0.92,
  })

  const geometries: THREE.BufferGeometry[] = []

  const buildStrandCurve = (phaseOffset: number) => {
    const pts: THREE.Vector3[] = []
    const steps = 120
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const angle = t * Math.PI * 2 * HELIX_TURNS + phaseOffset
      const y = (t - 0.5) * HELIX_HEIGHT
      pts.push(new THREE.Vector3(Math.cos(angle) * HELIX_RADIUS, y, Math.sin(angle) * HELIX_RADIUS))
    }
    return new THREE.CatmullRomCurve3(pts)
  }

  const curveA = buildStrandCurve(0)
  const curveB = buildStrandCurve(Math.PI)

  const tubeRadius = TUBE_THICKNESS * 0.35
  const geoA = new THREE.TubeGeometry(curveA, 220, tubeRadius, 18, false)
  const geoB = new THREE.TubeGeometry(curveB, 220, tubeRadius, 18, false)
  geometries.push(geoA, geoB)

  helixGroup.add(new THREE.Mesh(geoA, strandMat))
  helixGroup.add(new THREE.Mesh(geoB, strandMat))

  const rungGeo = new THREE.CylinderGeometry(0.03, 0.03, HELIX_RADIUS * 2, 10)
  geometries.push(rungGeo)

  for (let i = 0; i < THREAD_COUNT; i++) {
    const t = (i + 0.5) / THREAD_COUNT
    const angle = t * Math.PI * 2 * HELIX_TURNS
    const y = (t - 0.5) * HELIX_HEIGHT
    const rung = new THREE.Mesh(rungGeo, threadMat)
    rung.position.set(0, y, 0)
    rung.rotation.z = Math.PI / 2
    rung.rotation.y = angle
    helixGroup.add(rung)
  }

  const rings: THREE.Mesh[] = []
  for (let i = 0; i < RING_COUNT; i++) {
    const ringGeo = new THREE.TorusGeometry(3.0 + i * 0.8, 0.016, 12, 96)
    geometries.push(ringGeo)
    const ring = new THREE.Mesh(ringGeo, threadMat)
    ring.rotation.x = Math.PI / 2.6 + i * 0.25
    ring.scale.set(1, 0.62, 1)
    worldGroup.add(ring)
    rings.push(ring)
  }

  const spheres: { mesh: THREE.Mesh; radius: number; angle: number; yBase: number; speed: number }[] = []
  const sphereGeo = new THREE.SphereGeometry(0.11, 16, 16)
  geometries.push(sphereGeo)

  for (let i = 0; i < SPHERE_COUNT; i++) {
    const mesh = new THREE.Mesh(sphereGeo, sphereMat)
    const orbitR = 2.6 + ((i * 37) % 100) * 0.024
    const angle = (i / SPHERE_COUNT) * Math.PI * 2 + i * 0.4
    const yBase = (((i * 53) % 100) / 100 - 0.5) * 9.5
    const sScale = 0.65 + ((i * 29) % 10) * 0.09
    mesh.scale.setScalar(sScale)
    mesh.position.set(Math.cos(angle) * orbitR, yBase, Math.sin(angle) * orbitR)
    worldGroup.add(mesh)
    spheres.push({
      mesh,
      radius: orbitR,
      angle,
      yBase,
      speed: 0.2 + (i % 5) * 0.04,
    })
  }

  const livePose: HelixPose = { ...samplePose(targetBeam) }
  let spinAngle = 0
  let lastTime = performance.now()
  let rafId = 0

  const onContextLost = (e: Event) => {
    e.preventDefault()
    initial.onError?.('WebGL context lost')
  }

  renderer.domElement.addEventListener('webglcontextlost', onContextLost)

  const onResize = () => {
    if (disposed) return
    const w = Math.max(1, container.clientWidth || window.innerWidth)
    const h = Math.max(1, container.clientHeight || window.innerHeight)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    renderer.setSize(w, h)
  }

  window.addEventListener('resize', onResize)

  const tick = (now: number) => {
    if (disposed) return
    const dt = Math.min(0.05, (now - lastTime) / 1000)
    lastTime = now

    const goal = samplePose(targetBeam)
    const damping = 1 - Math.exp(-4.2 * dt)
    livePose.x += (goal.x - livePose.x) * damping
    livePose.y += (goal.y - livePose.y) * damping
    livePose.z += (goal.z - livePose.z) * damping
    livePose.roll += (goal.roll - livePose.roll) * damping
    livePose.yaw += (goal.yaw - livePose.yaw) * damping
    livePose.lean += (goal.lean - livePose.lean) * damping
    livePose.scale += (goal.scale - livePose.scale) * damping

    worldGroup.position.set(livePose.x, livePose.y, livePose.z)
    worldGroup.rotation.set(livePose.lean, livePose.yaw, livePose.roll)
    worldGroup.scale.setScalar(livePose.scale)

    spinAngle += dt * 0.3
    helixGroup.rotation.y = spinAngle

    for (const s of spheres) {
      s.angle += dt * s.speed * 0.2
      s.mesh.position.x = Math.cos(s.angle) * s.radius
      s.mesh.position.z = Math.sin(s.angle) * s.radius
    }

    for (let i = 0; i < rings.length; i++) {
      rings[i].rotation.z += dt * 0.08 * (i % 2 === 0 ? 1 : -1)
    }

    renderer.render(scene, camera)
    rafId = requestAnimationFrame(tick)
  }

  initial.onReady?.()
  rafId = requestAnimationFrame(tick)

  return {
    update(opts: Partial<VyraHelixOptions>) {
      if (typeof opts.beam === 'number') {
        targetBeam = opts.beam
      }
      if (typeof opts.isMobile === 'boolean') {
        isMobile = opts.isMobile
      }
    },
    destroy() {
      disposed = true
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', onResize)
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost)
      for (const g of geometries) g.dispose()
      strandMat.dispose()
      threadMat.dispose()
      sphereMat.dispose()
      envTex.dispose()
      pmremGenerator.dispose()
      renderer.dispose()
    },
  }
}

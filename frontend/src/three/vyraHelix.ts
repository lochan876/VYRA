import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

/**
 * VYRA — DNA helix scene.
 *
 * This is the DNA Helix Studio reference (`2.html`) rendered at its own scale and
 * proportions, with the composition travelling through the page.
 *
 * ── reference fidelity ─────────────────────────────────────────────────────
 *
 * Everything about the molecule itself is the reference's, not an adaptation:
 *
 *   height 15 · radius 1.5 · turns 2.4 · thickness 0.24 · tube 320×28
 *   rungs 28 @ r 0.032 · nodes 0 · rings 3 @ 3.0 + i·0.8, scale (1, .62, 1)
 *   camera fov 42 @ z 14 · world group (1.2, 0, 0) · tilt −45°
 *   ambient 1.2 · key 2.5 × 1.2 @ (6, 10, 8) · rim 1.6 @ (−8, −6, 5)
 *   ACESFilmic · exposure 1.15 · RoomEnvironment + PMREM(0.04)
 *
 * The material maths (`applyMaterialSettings`) is the reference's, verbatim.
 * Because the molecule is 15 units tall and the camera's frustum is ~10.8 units
 * tall, it deliberately overflows the frame at both ends — that is exactly what
 * the reference does, and it is why the composition reads as immersive rather
 * than as an object sitting in the page.
 *
 * ── what is added ──────────────────────────────────────────────────────────
 *
 * The composition — never the molecule — changes as the reader scrolls. A
 * keyframe per section sets the world group's position, roll, yaw, pitch and
 * scale plus the camera, and the render loop interpolates between them with
 * smoothstep and damping. So it is always the same single helix, but it is never
 * in the same place or at the same angle twice: it rolls from −50° to −30°,
 * swings from the right margin to the left, rises and settles, and turns on its
 * own yaw so the rungs catch the light differently.
 *
 * One renderer, one scene, one helix, one animation loop throughout.
 */

/* -------------------------------------------------------------- reference config */

const CONFIG = {
  bg: '#f2efe6',
  helix: '#1f3629',
  threadsColor: '#5c7868',
  spheresColor: '#113725',
  metallic: 0.21,
  finish: 0.33,
  transparency: 0.06,
  speed: 0.3,
  tilt: -45,
  thickness: 0.24,
  nodes: 0,
  threads: 28,
  rings: 3,
  /**
   * 16 in the studio. 24 keeps the same halo character and the same per-sphere
   * size and orbit radii, just a slightly denser field around the molecule.
   */
  spheres: 24,
  orbitSpeed: 0.2,
  light: 1.2,
} as const

/* geometry — reference values, unchanged */
const HELIX_HEIGHT = 15
const HELIX_RADIUS = 1.5
const HELIX_TURNS = 2.4

const STRAND_SAMPLES = 240
const TUBE_SEGMENTS = 320
const TUBE_RADIAL_SEGMENTS = 28

const RING_RADIUS_BASE = 3.0
const RING_RADIUS_STEP = 0.8

const RUNG_RADIUS = 0.032

const CAMERA_Z = 16.5
const CAMERA_FOV = 42
const REFERENCE_EXPOSURE = 1.15

/**
 * Responsive scale reference. Every viewport uses the same continuous rule:
 * normalize its full width and height to this reference, take the geometric
 * mean, then apply one multiplier to the entire composition. The limits keep
 * exceptionally small or large displays from making the helix disappear or
 * overwhelm the page.
 */
const REFERENCE_VIEWPORT_WIDTH = 1400
const REFERENCE_VIEWPORT_HEIGHT = 900
const MIN_VIEWPORT_SCALE = 1.75
const MAX_VIEWPORT_SCALE = 3.75

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
const smoothstep = (t: number) => t * t * (3 - 2 * t)

function viewportScaleMultiplier(width: number, height: number) {
  const areaRatio = (Math.max(1, width) * Math.max(1, height)) /
    (REFERENCE_VIEWPORT_WIDTH * REFERENCE_VIEWPORT_HEIGHT)
  return clamp(Math.sqrt(areaRatio), MIN_VIEWPORT_SCALE, MAX_VIEWPORT_SCALE)
}

/* --------------------------------------------------------------- choreography */

type Vec3 = readonly [number, number, number]

/**
 * One page in the journey: where the molecule sits and how it is turned.
 *
 * `plane` is the orientation the molecule is laid out in, stated in plain terms
 * rather than as an Euler triple:
 *
 *  - `vertical`    — the helix's axis stands upright (90°), parked on a side edge
 *  - `horizontal`  — the helix's axis lies flat across the frame (180°), parked
 *                    against the top or the bottom
 *
 * `edge` is which side of the frame it hugs. On-screen position is solved from
 * `edge` and `scale` at runtime (see `composePose`), so a bigger molecule always
 * keeps the same visible margin instead of drifting off the edge.
 *
 * `roll` is the reference's `tilt` and stays part of the silhouette for the
 * opening page; the other pages use `plane` instead.
 */
type Plane = 'vertical' | 'horizontal'
type Edge = 'right' | 'left' | 'top' | 'bottom' | 'free'

type Keyframe = {
  /** where the crest sits. Only the components named by `edge` are used. */
  position: Vec3
  /** resting orientation. */
  plane: Plane
  /** which frame edge the molecule hugs. */
  edge: Edge
  /** roll in degrees — the reference's tilt */
  roll: number
  /** yaw in radians */
  yaw: number
  /** lean in radians */
  lean: number
  scale: number
  camera: Vec3
  /** tone-mapping exposure */
  exposure: number
  /** multiplier on the reference light rig */
  light: number
  /** reference `speed` multiplier — the molecule's own rotation */
  spin: number
  /** reference `orbitSpeed` multiplier */
  orbit: number
  /** pointer parallax strength */
  parallax: number
}

const KEYFRAMES: Keyframe[] = [
  // 0 · origin — exact 45° up-right diagonal, mostly out of frame on the right
  {
    position: [4.8, 1.5, 0],
    plane: 'vertical',
    edge: 'free',
    roll: -45,
    yaw: 0,
    lean: 0,
    scale: 1.0,
    camera: [0, 0, 14],
    exposure: 1.15,
    light: 1,
    spin: 1,
    orbit: 1,
    parallax: 1,
  },
  // 1 · premise — upright on the right edge
  {
    position: [3.4, 0.1, 0],
    plane: 'vertical',
    edge: 'right',
    roll: 0,
    yaw: 0,
    lean: 0,
    scale: 1.0,
    camera: [0, 0, 16.5],
    exposure: 1.14,
    light: 1,
    spin: 0.9,
    orbit: 0.9,
    parallax: 0.9,
  },
  // 2 · problem — lying flat against the top edge
  {
    position: [0, -2.1, 0],
    plane: 'horizontal',
    edge: 'top',
    roll: 0,
    yaw: 0,
    lean: 0,
    scale: 1.0,
    camera: [0, 0, 16.5],
    exposure: 0.96,
    light: 0.8,
    spin: 0.7,
    orbit: 0.66,
    parallax: 0.7,
  },
  // 3 · solution — upright on the left edge
  {
    position: [-3.4, 0.1, 0],
    plane: 'vertical',
    edge: 'left',
    roll: 0,
    yaw: 0,
    lean: 0,
    scale: 1.0,
    camera: [0, 0, 16.5],
    exposure: 1.13,
    light: 0.99,
    spin: 0.88,
    orbit: 0.9,
    parallax: 0.9,
  },
  // 4 · method — lying flat against the bottom edge
  {
    position: [0, 3.5, 0],
    plane: 'horizontal',
    edge: 'bottom',
    roll: 0,
    yaw: 0,
    lean: 0,
    scale: 1.0,
    camera: [0, 0, 16.5],
    exposure: 1.12,
    light: 0.98,
    spin: 0.86,
    orbit: 0.88,
    parallax: 0.86,
  },
  // 5 · features — upright on the right edge; the pattern repeats
  {
    position: [3.4, 0.1, 0],
    plane: 'vertical',
    edge: 'right',
    roll: 0,
    yaw: 0,
    lean: 0,
    scale: 1.0,
    camera: [0, 0, 16.5],
    exposure: 1.12,
    light: 0.97,
    spin: 0.84,
    orbit: 0.9,
    parallax: 0.88,
  },
  // 6 · product — lying flat against the bottom edge
  {
    position: [0, 3.5, 0],
    plane: 'horizontal',
    edge: 'bottom',
    roll: 0,
    yaw: 0,
    lean: 0,
    scale: 1.0,
    camera: [0, 0, 16.5],
    exposure: 1.09,
    light: 0.93,
    spin: 0.76,
    orbit: 0.8,
    parallax: 0.76,
  },
  // 7 · access — flat against the top edge, as the journey's final frame
  {
    position: [0, -2.1, 0],
    plane: 'horizontal',
    edge: 'top',
    roll: 0,
    yaw: 0,
    lean: 0,
    scale: 1.0,
    camera: [0, 0, 16.5],
    exposure: 1.17,
    light: 1.04,
    spin: 0.92,
    orbit: 0.96,
    parallax: 0.95,
  },
]

/**
 * Composition.
 *
 * Every page parks the molecule against one edge and states its orientation
 * plainly, so the framing is solved rather than hand-nudged. The hero is the one
 * exception: it is still the reference composition, only pushed right so that
 * the crest is partly out of frame — visible, but not the subject.
 *
 * Every route keyframe uses a base scale of 1.0. One continuous multiplier,
 * derived from the current full viewport width and height, is applied uniformly
 * to every route and updates when the viewport is resized or enters fullscreen.
 */

/** Fraction of the molecule left visible when it is parked off an edge. */
const EDGE_REVEAL = 0.42

type Composition = {
  x: number
  y: number
  z: number
  scale: number
  /** orientation, computed rather than interpolated */
  quaternion: THREE.Quaternion
  camX: number
  camY: number
  camZ: number
  exposure: number
  light: number
  spin: number
  orbit: number
  parallax: number
}

const _euler = new THREE.Euler()
const _euler2 = new THREE.Euler()
const _quat = new THREE.Quaternion()
const _helixAxis = new THREE.Vector3(0, 1, 0)

/**
 * The molecule's long axis runs up the world Y axis, so "vertical" needs no
 * rotation at all and "horizontal" is a quarter turn about Z.
 *
 * Order matters: the orientation is applied *outside* the lean and yaw, in world
 * space. Rolling in the world frame after leaning is what keeps a "vertical"
 * page genuinely vertical instead of picking up the lean as a diagonal.
 */
function planeQuaternion(
  plane: Plane,
  roll: number,
  yaw: number,
  lean: number,
  out: THREE.Quaternion,
) {
  // The molecule's axis already runs up world Y, so "vertical" is the identity
  // and "horizontal" is the quarter turn about Z that lays it flat across the
  // frame. A half-turn would only flip it end-for-end and leave it upright.
  const orientation = plane === 'horizontal' ? Math.PI / 2 : 0
  // roll is the reference's tilt; it belongs to the local pose, so the opening
  // page keeps its exact −45° diagonal while the upright pages sit at exactly 0.
  _euler.set(lean, yaw, THREE.MathUtils.degToRad(roll), 'XYZ')
  _quat.setFromEuler(_euler)
  _euler2.set(0, 0, orientation, 'XYZ')
  return out.copy(new THREE.Quaternion().setFromEuler(_euler2)).multiply(_quat)
}

/**
 * Turns a keyframe into an actual placement.
 *
 * The route scale and shared viewport multiplier are combined before solving
 * the pose. Edge placement uses the same effective scale, so responsive changes
 * keep the helix anchored to its intended frame edge.
 */
type PoseInput = Omit<Keyframe, 'position' | 'camera'> & {
  x: number
  y: number
  z: number
  camX: number
  camY: number
  camZ: number
}

function composePose(kf: PoseInput, scale: number, aspect: number, out: Composition) {
  const quaternion = planeQuaternion(kf.plane, kf.roll, kf.yaw, kf.lean, new THREE.Quaternion())

  // World-space half-extents of the oriented helix. Project its long axis
  // through the pose quaternion so vertical height is not mistaken for depth;
  // that had pushed upright keyframes away from the camera as they grew.
  const halfLength = (HELIX_HEIGHT / 2) * scale
  const radius = HELIX_RADIUS * scale
  const axis = _helixAxis.set(0, 1, 0).applyQuaternion(quaternion)
  const axisX = Math.abs(axis.x)
  const axisY = Math.abs(axis.y)
  const axisZ = Math.abs(axis.z)
  const halfX = halfLength * axisX + radius * Math.sqrt(Math.max(0, 1 - axisX * axisX))
  const halfY = halfLength * axisY + radius * Math.sqrt(Math.max(0, 1 - axisY * axisY))
  const halfZ = halfLength * axisZ + radius * Math.sqrt(Math.max(0, 1 - axisZ * axisZ))

  // perspective divisor at the molecule's depth
  const camZ = kf.camZ
  const depth = Math.max(1, camZ - kf.z)
  const halfW = Math.tan((CAMERA_FOV * Math.PI) / 360) * depth * aspect
  const halfH = Math.tan((CAMERA_FOV * Math.PI) / 360) * depth

  let x = kf.x
  let y = kf.y

  // Park the molecule so exactly EDGE_REVEAL of its span stays on screen. The
  // centre therefore sits *beyond* the edge by (1 − EDGE_REVEAL) of a half-span,
  // which is what keeps a bigger scale hugging the same margin instead of
  // drifting across the page.
  const overX = halfX / halfW
  const overY = halfY / halfH
  const beyond = 1 - 2 * EDGE_REVEAL

  // `halfW`/`halfH` are the world units that fill the frame at this depth, so the
  // NDC offset is scaled back into world units before it becomes a position.
  // NDC: +1 is the top of the screen. A crest parked on the right has its centre
  // at +1 + overlap, and on the bottom at −1 − overlap.
  if (kf.edge === 'right') x = (1 + overX * beyond) * halfW
  if (kf.edge === 'left') x = -(1 + overX * beyond) * halfW
  if (kf.edge === 'top') y = (1 + overY * beyond) * halfH
  if (kf.edge === 'bottom') y = -(1 + overY * beyond) * halfH

  // keep the molecule out of the camera's near plane
  const z = Math.min(kf.z, camZ - halfZ - 2)

  out.x = x
  out.y = y
  out.z = z
  out.scale = scale
  out.quaternion = quaternion
  out.camX = kf.camX
  out.camY = kf.camY
  out.camZ = camZ
  out.exposure = kf.exposure
  out.light = kf.light
  out.spin = kf.spin
  out.orbit = kf.orbit
  out.parallax = kf.parallax
  return out
}

export type HelixController = {
  /** reader progress through the document, 0 … 1 */
  setProgress: (value: number) => void
  setPointer: (x: number, y: number) => void
  setFocus: (value: number) => void
  resize: () => void
  dispose: () => void
}

export type HelixOptions = {
  canvas: HTMLCanvasElement
  reducedMotion?: boolean
}

export function createVyraHelix({ canvas, reducedMotion = false }: HelixOptions): HelixController {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(CONFIG.bg)

  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 100)
  camera.position.set(0, 0, CAMERA_Z)

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  })
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = REFERENCE_EXPOSURE
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))

  /* ---------------------------------------------------------------- lights */
  /* the reference rig, unchanged */
  const ambientLight = new THREE.AmbientLight(0xfff8f0, CONFIG.light)
  scene.add(ambientLight)

  const keyLight = new THREE.DirectionalLight(0xffffff, 2.5 * CONFIG.light)
  keyLight.position.set(6, 10, 8)
  scene.add(keyLight)

  const rimLight = new THREE.DirectionalLight(0xffe6c7, 1.6)
  rimLight.position.set(-8, -6, 5)
  scene.add(rimLight)

  /* ----------------------------------------------------------- environment */
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const envTarget = pmrem.fromScene(room, 0.04)
  scene.environment = envTarget.texture
  room.dispose()
  pmrem.dispose()

  /* ------------------------------------------------------------- materials */
  const helixStrandMat = new THREE.MeshPhysicalMaterial({ clearcoat: 0.9 })
  const outerSphereMat = new THREE.MeshPhysicalMaterial({ clearcoat: 0.9 })
  const threadMat = new THREE.MeshPhysicalMaterial({ clearcoat: 0.8 })
  const ringMat = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.55 })

  helixStrandMat.color.set(CONFIG.helix)
  threadMat.color.set(CONFIG.threadsColor)
  ringMat.color.set(CONFIG.threadsColor)
  outerSphereMat.color.set(CONFIG.spheresColor)

  /** the reference's material maths, verbatim */
  const applyMaterialSettings = () => {
    const metal = CONFIG.metallic
    const matte = CONFIG.finish
    const alpha = Math.max(0.25, 1.0 - CONFIG.transparency * (1 - metal * 0.75))
    const roughness = Math.min(0.96, 0.05 + matte * 0.88)
    const clearcoat = Math.max(0, 1.0 - matte * 1.1)
    const envBoost = (1.5 + metal * 0.8) * (1 - matte * 0.7)

    ;[helixStrandMat, outerSphereMat, threadMat].forEach((mat, idx) => {
      mat.metalness = Math.min(1, metal + (idx === 2 ? 0.05 : 0))
      mat.roughness = Math.min(0.96, roughness + (idx === 2 ? 0.04 : 0))
      mat.transparent = alpha < 0.99
      mat.opacity = alpha
      mat.clearcoat = clearcoat
      mat.clearcoatRoughness = 0.05 + matte * 0.55
      mat.envMapIntensity = envBoost
      mat.needsUpdate = true
    })

    ringMat.metalness = Math.max(0.25, metal)
    ringMat.roughness = 0.15 + matte * 0.75
  }

  applyMaterialSettings()

  /* ------------------------------------------------------------ world group */
  const worldGroup = new THREE.Group()
  worldGroup.position.set(1.2, 0, 0)
  scene.add(worldGroup)

  const helixGroup = new THREE.Group()
  const surroundingsGroup = new THREE.Group()
  worldGroup.add(helixGroup, surroundingsGroup)

  const strandPoint = (t: number, phaseOffset: number) => {
    const y = (t - 0.5) * HELIX_HEIGHT
    const angle = t * Math.PI * 2 * HELIX_TURNS + phaseOffset
    return new THREE.Vector3(Math.cos(angle) * HELIX_RADIUS, y, Math.sin(angle) * HELIX_RADIUS)
  }

  /* ----------------------------------------------------------- build helix */
  const ownedGeometry: THREE.BufferGeometry[] = []

  const buildHelix = () => {
    ;[0, Math.PI].forEach((phase) => {
      const points: THREE.Vector3[] = []
      for (let i = 0; i <= STRAND_SAMPLES; i += 1) {
        points.push(strandPoint(i / STRAND_SAMPLES, phase))
      }
      const curve = new THREE.CatmullRomCurve3(points)
      const geometry = new THREE.TubeGeometry(
        curve,
        TUBE_SEGMENTS,
        CONFIG.thickness,
        TUBE_RADIAL_SEGMENTS,
        false,
      )
      ownedGeometry.push(geometry)
      helixGroup.add(new THREE.Mesh(geometry, helixStrandMat))
    })

    if (CONFIG.threads > 0) {
      const rungGeometry = new THREE.CylinderGeometry(RUNG_RADIUS, RUNG_RADIUS, HELIX_RADIUS * 2, 12)
      rungGeometry.rotateZ(Math.PI / 2)
      ownedGeometry.push(rungGeometry)
      for (let i = 0; i < CONFIG.threads; i += 1) {
        const t = (i + 0.5) / CONFIG.threads
        const p1 = strandPoint(t, 0)
        const p2 = strandPoint(t, Math.PI)
        const rung = new THREE.Mesh(rungGeometry, threadMat)
        rung.position.addVectors(p1, p2).multiplyScalar(0.5)
        rung.lookAt(p2)
        rung.rotateY(Math.PI / 2)
        helixGroup.add(rung)
      }
    }

    // nodes are 0 in the reference configuration
    if (CONFIG.nodes > 0) {
      const nodeGeometry = new THREE.SphereGeometry(CONFIG.thickness * 1.15, 24, 24)
      ownedGeometry.push(nodeGeometry)
      for (let i = 0; i < CONFIG.nodes; i += 1) {
        const t = (i + 0.5) / CONFIG.nodes
        ;[0, Math.PI].forEach((phase) => {
          const node = new THREE.Mesh(nodeGeometry, threadMat)
          node.position.copy(strandPoint(t, phase))
          helixGroup.add(node)
        })
      }
    }
  }

  type OrbitingSphere = {
    mesh: THREE.Mesh
    orbitRadius: number
    angle: number
    yOffset: number
    speedFactor: number
    bobOffset: number
  }
  type OrbitalRing = { mesh: THREE.Mesh; speed: number }

  const orbitingSpheres: OrbitingSphere[] = []
  const orbitalRings: OrbitalRing[] = []

  /* ------------------------------------------------------ build surroundings */
  const buildSurroundings = () => {
    for (let i = 0; i < CONFIG.rings; i += 1) {
      const radius = RING_RADIUS_BASE + i * RING_RADIUS_STEP
      const torusGeometry = new THREE.TorusGeometry(radius, 0.015, 12, 160)
      ownedGeometry.push(torusGeometry)
      const ring = new THREE.Mesh(torusGeometry, ringMat)
      ring.rotation.set(Math.PI * 0.35 + i * 0.28, i * 0.45, i * 0.2)
      ring.scale.set(1, 0.62, 1)
      surroundingsGroup.add(ring)
      orbitalRings.push({ mesh: ring, speed: (i % 2 === 0 ? 1 : -1) * (0.2 + i * 0.08) })
    }

    const sphereGeometry = new THREE.SphereGeometry(1, 32, 32)
    ownedGeometry.push(sphereGeometry)

    /**
     * Same generation rules as the reference — the modular offsets that give the
     * halo its organic scatter — evaluated over a slightly longer index range so
     * 24 spheres fill the same volume without bunching, and spread a little
     * further vertically (±5.4 vs ±4.25) so they frame the taller crest.
     */
    for (let i = 0; i < CONFIG.spheres; i += 1) {
      const sphere = new THREE.Mesh(sphereGeometry, outerSphereMat)
      const size = 0.09 + (((i * 37) % 100) / 100) * 0.24
      sphere.scale.setScalar(size)

      const orbitRadius = 2.3 + (((i * 53) % 100) / 100) * 3.4
      const angle = (i / Math.max(1, CONFIG.spheres)) * Math.PI * 2
      const yOffset = ((((i * 29) % 100) / 100) - 0.5) * 10.8

      surroundingsGroup.add(sphere)
      orbitingSpheres.push({
        mesh: sphere,
        orbitRadius,
        angle,
        yOffset,
        speedFactor: 0.6 + (((i * 19) % 100) / 100) * 0.8,
        bobOffset: i * 1.1,
      })
    }
  }

  buildHelix()
  buildSurroundings()

  /* ------------------------------------------------------------ interaction */
  let progress = 0
  let pointerX = 0
  let pointerY = 0
  let focus = 1
  let contextLost = false
  let disposed = false
  let frame = 0

  const damp = (current: number, target: number, lambda: number, dt: number) =>
    THREE.MathUtils.damp(current, target, lambda, dt)

  const clock = new THREE.Clock()
  const lookAt = new THREE.Vector3()
  const initialViewportScale = viewportScaleMultiplier(window.innerWidth, window.innerHeight)

  /** damped live framing, seeded from the viewport-adjusted hero keyframe */
  const live = {
    x: KEYFRAMES[0].position[0] * initialViewportScale,
    y: KEYFRAMES[0].position[1] * initialViewportScale,
    z: KEYFRAMES[0].position[2],
    roll: KEYFRAMES[0].roll,
    yaw: KEYFRAMES[0].yaw,
    lean: KEYFRAMES[0].lean,
    scale: KEYFRAMES[0].scale * initialViewportScale,
    camX: KEYFRAMES[0].camera[0],
    camY: KEYFRAMES[0].camera[1],
    camZ: KEYFRAMES[0].camera[2],
    exposure: KEYFRAMES[0].exposure,
    light: KEYFRAMES[0].light,
    spin: KEYFRAMES[0].spin,
    orbit: KEYFRAMES[0].orbit,
    parallax: KEYFRAMES[0].parallax,
  }

  /** Scratch state for the per-frame solve — no allocation in the loop. */
  const targetPose: Composition = {
    x: 0,
    y: 0,
    z: 0,
    scale: 1,
    quaternion: new THREE.Quaternion(),
    camX: 0,
    camY: 0,
    camZ: CAMERA_Z,
    exposure: 1,
    light: 1,
    spin: 1,
    orbit: 1,
    parallax: 1,
  }
  const liveQuat = new THREE.Quaternion()

  /** Route keyframes use a 1.0 base scale before the shared viewport multiplier. */
  const pageScale = (kf: { scale: number }) => kf.scale

  /**
   * Blend the two milestones bracketing the current progress. This runs in the
   * render loop, never in React, so scroll position can shift at any rate without
   * touching component state.
   */
  const sampleChoreography = (value: number) => {
    const max = KEYFRAMES.length - 1
    const clamped = clamp(value, 0, 1) * max
    const lower = Math.floor(clamped)
    const upper = Math.min(max, lower + 1)
    const t = smoothstep(clamped - lower)

    const a = KEYFRAMES[lower]
    const b = KEYFRAMES[upper]
    const mix = (x: number, y: number) => x + (y - x) * t

    // between an upright page and a flat one there is no meaningful half-way
    // Euler triple, so the nearer neighbour decides the resting orientation and
    // the blend is left to the quaternion slerp below.
    const nearest = t < 0.5 ? a : b

    return {
      x: mix(a.position[0], b.position[0]),
      y: mix(a.position[1], b.position[1]),
      z: mix(a.position[2], b.position[2]),
      plane: nearest.plane,
      edge: nearest.edge,
      roll: mix(a.roll, b.roll),
      yaw: mix(a.yaw, b.yaw),
      lean: mix(a.lean, b.lean),
      scale: mix(a.scale, b.scale),
      camX: mix(a.camera[0], b.camera[0]),
      camY: mix(a.camera[1], b.camera[1]),
      camZ: mix(a.camera[2], b.camera[2]),
      exposure: mix(a.exposure, b.exposure),
      light: mix(a.light, b.light),
      spin: mix(a.spin, b.spin),
      orbit: mix(a.orbit, b.orbit),
      parallax: mix(a.parallax, b.parallax),
    }
  }

  canvas.addEventListener('webglcontextlost', onContextLost)
  canvas.addEventListener('webglcontextrestored', onContextRestored)

  const render = () => {
    if (disposed) return
    frame = requestAnimationFrame(render)
    if (document.hidden || contextLost) return

    const rawDelta = clock.getDelta()
    const dt = Math.min(rawDelta, 0.25)
    const elapsed = clock.elapsedTime
    const motion = reducedMotion ? 0 : 1
    const viewportScale = viewportScaleMultiplier(window.innerWidth, window.innerHeight)

    const target = sampleChoreography(progress)
    const viewportTarget = {
      ...target,
      // Keep free-placed offsets proportional to the same viewport multiplier.
      x: target.x * viewportScale,
      y: target.y * viewportScale,
    }

    // Solve the page's placement using its viewport-adjusted scale, then damp
    // toward it. One multiplier drives both the model and the edge placement.
    const pose = composePose(
      viewportTarget,
      pageScale(target) * viewportScale,
      camera.aspect,
      targetPose,
    )

    live.x = damp(live.x, pose.x, 2.7, dt)
    live.y = damp(live.y, pose.y, 4.2, dt)
    live.z = damp(live.z, pose.z, 2.7, dt)
    live.roll = damp(live.roll, target.roll, 2.5, dt)
    live.yaw = damp(live.yaw, target.yaw, 2.5, dt)
    live.lean = damp(live.lean, target.lean, 2.5, dt)
    live.scale = damp(live.scale, pose.scale, 2.5, dt)
    live.camX = damp(live.camX, target.camX, 2.7, dt)
    live.camY = damp(live.camY, target.camY, 2.7, dt)
    live.camZ = damp(live.camZ, target.camZ, 2.5, dt)
    live.exposure = damp(live.exposure, target.exposure, 2, dt)
    live.light = damp(live.light, target.light, 2, dt)
    live.spin = damp(live.spin, target.spin, 2, dt)
    live.orbit = damp(live.orbit, target.orbit, 2, dt)
    live.parallax = damp(live.parallax, target.parallax, 2, dt)

    /* the composition — the molecule's own shape never changes */
    worldGroup.position.set(live.x, live.y, live.z)
    // orientation is slerped, not mixed as angles: an upright page and a flat one
    // are a quarter turn apart, and mixing their Euler triples would pass through
    // a tilted pose instead of rotating through it
    liveQuat.slerp(pose.quaternion, 1 - Math.exp(-4.5 * dt))
    worldGroup.quaternion.copy(liveQuat)
    worldGroup.scale.setScalar(live.scale)

    /* the reference camera, offset by the milestone */
    const sway = live.parallax * motion
    camera.position.set(
      live.camX + pointerX * 0.42 * sway,
      live.camY - pointerY * 0.3 * sway,
      live.camZ,
    )
    // The camera aims at a fixed focus, never at the molecule. Tracking the
    // molecule would cancel out any placement and pull every page back to the
    // centre of the frame — parking it on an edge only reads as an edge because
    // the frame itself stays still.
    lookAt.set(pointerX * 0.16 * sway, -pointerY * 0.11 * sway, 0)
    camera.lookAt(lookAt)

    /* lighting — the reference rig, scaled by the milestone */
    renderer.toneMappingExposure = live.exposure
    ambientLight.intensity = CONFIG.light * live.light
    keyLight.intensity = 2.5 * CONFIG.light * live.light
    rimLight.intensity = 1.6 * Math.min(1.25, live.light)

    /* the reference motion, unchanged in form */
    helixGroup.rotation.y += dt * CONFIG.speed * live.spin * motion

    orbitalRings.forEach((ring) => {
      ring.mesh.rotation.z += dt * CONFIG.orbitSpeed * live.orbit * ring.speed * motion
    })

    orbitingSpheres.forEach((sphere) => {
      sphere.angle += dt * CONFIG.orbitSpeed * live.orbit * sphere.speedFactor * motion
      sphere.mesh.position.set(
        Math.cos(sphere.angle) * sphere.orbitRadius,
        sphere.yOffset + Math.sin(elapsed * 1.2 + sphere.bobOffset) * 0.25 * motion,
        Math.sin(sphere.angle) * sphere.orbitRadius,
      )
    })

    renderer.render(scene, camera)

    if (Math.abs(focus - 1) > 0.002) {
      canvas.style.opacity = String(0.55 + 0.45 * focus)
    }
  }

  function onContextLost(event: Event) {
    event.preventDefault()
    contextLost = true
    cancelAnimationFrame(frame)
  }

  function onContextRestored() {
    contextLost = false
    clock.getDelta()
    render()
  }

  const resize = () => {
    const width = window.innerWidth
    const height = window.innerHeight
    const ratio = Math.min(window.devicePixelRatio || 1, 1.75)
    renderer.setPixelRatio(ratio)
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.fov = CAMERA_FOV
    camera.updateProjectionMatrix()
  }

  resize()
  renderer.compile(scene, camera)
  render()

  const dispose = () => {
    disposed = true
    cancelAnimationFrame(frame)
    canvas.removeEventListener('webglcontextlost', onContextLost)
    canvas.removeEventListener('webglcontextrestored', onContextRestored)
    if (scene.environment === envTarget.texture) scene.environment = null
    envTarget.dispose()
    ownedGeometry.forEach((geometry) => geometry.dispose())
    helixStrandMat.dispose()
    threadMat.dispose()
    outerSphereMat.dispose()
    ringMat.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }

  if (import.meta.env.DEV) {
    ;(window as unknown as { __vyraDebug?: unknown }).__vyraDebug = {
      get progress() {
        return progress
      },
      get live() {
        return { ...live }
      },
      get viewportScale() {
        return viewportScaleMultiplier(window.innerWidth, window.innerHeight)
      },
    }

    /**
     * Dev-only projection probe: screen-space extents of the strands for a given
     * milestone, so framing can be checked against measured DOM boxes.
     */
    ;(
      window as unknown as {
        __vyraProbe?: (at: number) => Record<string, number>
      }
    ).__vyraProbe = (at) => {
      const p = clamp(at, 0, 1)
      const kf = sampleChoreography(p)
      const viewportScale = viewportScaleMultiplier(window.innerWidth, window.innerHeight)
      const viewportKf = {
        ...kf,
        x: kf.x * viewportScale,
        y: kf.y * viewportScale,
      }

      const probeCamera = camera.clone()
      probeCamera.position.set(kf.camX, kf.camY, kf.camZ)
      probeCamera.fov = CAMERA_FOV
      probeCamera.updateProjectionMatrix()

      // Exactly the same responsive solve the render loop uses, so a measured
      // framing is the framing the reader gets.
      const pose = composePose(
        viewportKf,
        pageScale(kf) * viewportScale,
        camera.aspect,
        { ...targetPose },
      )
      const scale = pose.scale
      const origin = new THREE.Vector3(pose.x, pose.y, pose.z)

      probeCamera.lookAt(0, 0, 0)
      probeCamera.updateMatrixWorld(true)

      const matrix = new THREE.Matrix4().makeRotationFromQuaternion(pose.quaternion)
      matrix.scale(new THREE.Vector3(scale, scale, scale))
      matrix.setPosition(origin)

      const v = new THREE.Vector3()
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      let onScreen = 0
      let total = 0
      for (const phaseOffset of [0, Math.PI]) {
        for (let i = 0; i <= 200; i += 1) {
          v.copy(strandPoint(i / 200, phaseOffset)).applyMatrix4(matrix).project(probeCamera)
          const x = (v.x * 0.5 + 0.5) * window.innerWidth
          const y = (-v.y * 0.5 + 0.5) * window.innerHeight
          total += 1
          minX = Math.min(minX, x)
          maxX = Math.max(maxX, x)
          minY = Math.min(minY, y)
          maxY = Math.max(maxY, y)
          if (x > 0 && x < window.innerWidth && y > 0 && y < window.innerHeight) onScreen += 1
        }
      }
      return { minX, maxX, minY, maxY, onScreen: onScreen / total }
    }
  }

  return {
    setProgress: (value) => {
      progress = Number.isFinite(value) ? clamp(value, 0, 1) : 0
    },
    setPointer: (x, y) => {
      pointerX = clamp(x, -1, 1)
      pointerY = clamp(y, -1, 1)
    },
    setFocus: (next) => {
      focus = clamp(next, 0.2, 1)
    },
    resize,
    dispose,
  }
}

/** Exposed for the composition notes / tooling. */
export const HELIX_CONFIG = CONFIG
export const HELIX_KEYFRAMES = KEYFRAMES

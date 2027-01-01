# VYRA helix — composition notes

`vyraHelix.ts` is the DNA Helix Studio reference (`2.html`) rendered at its own
scale, with the composition travelling through the page.

```
src/three/vyraHelix.ts         scene + controller (createVyraHelix)
src/components/DnaBackdrop.tsx mounts a fresh canvas per effect, WebGL fallback
src/hooks/usePageMotion.ts     continuous progress + section anchors + reveals
```

Controller API: `setProgress`, `setPointer`, `setFocus`, `resize`, `dispose`.

## Fidelity — the molecule is the reference's

Rendered at the studio's own scale, with no adaptation of its proportions:

```
height 15 · radius 1.5 · turns 2.4 · thickness 0.24 · tube 320×28
rungs 28 @ r 0.032 · nodes 0 · rings 3 @ 3.0 + i·0.8, scale (1, .62, 1)
camera fov 42 @ origin z 14 · world group (1.2, 0, 0) · origin roll −45°
ambient 1.2 · key 2.5×1.2 @ (6,10,8) · rim 1.6 @ (−8,−6,5)
ACESFilmic · exposure 1.15 · RoomEnvironment + PMREM(0.04)
```

The frustum is ~10.8 units tall and the molecule is 15, so it deliberately
overflows the frame top and bottom — exactly as the reference does.

`applyMaterialSettings()` is the reference's material maths verbatim, driven by
metallic .21 / finish .33 / transparency .06.

**Spheres:** 16 → 24. Same generation rules (the modular offsets that give the
halo its organic scatter), same per-sphere sizes and orbit radii, evaluated over
a longer index range so 24 fill the same volume without bunching, spread ±5.4
vertically instead of ±4.25 to frame the taller crest.

## Choreography — the position and orientation change

The molecule never changes shape. Its **composition** does: one milestone per
page sets the resting orientation, the frame edge it hugs, its scale, and the
camera and light for that page. The loop solves each milestone into a placement,
then damps position and slerps orientation toward it, so changing page reads as
one continuous move rather than a cut.

Position is damped at λ 2.7 (4.2 vertically) and orientation is slerped at 4.5,
which is what carries the molecule through the quarter turn between an upright
page and a flat one instead of snapping across it.

`usePageMotion` derives the milestone index from the active route, so the scene
no longer reads `window.scrollY` at all.

**Text plates.** Because the molecule is large on screen it passes behind copy.
Every element that carries words has a local wash (`.section-head::before`,
`.solution__lede::before`, `.method__step::before`, `.hero__foot::before`, the
invitation form plate…). The section veil sets the mood; the plates guarantee
contrast. If you retune a keyframe, re-check the sections it moves over.

## Placement — one orientation per page

The molecule is parked against an edge on every page, and each page states its
orientation in plain words rather than as an Euler triple:

| Page | Orientation | Edge | Base scale |
| --- | --- | --- | --- |
| `/` origin | vertical, exact −45° roll (diagonal up-right) | free | 1.0 |
| `/premise` | vertical | right | 1.0 |
| `/problem` | horizontal | top | 1.0 |
| `/solution` | vertical | left | 1.0 |
| `/method` | horizontal | bottom | 1.0 |
| `/features` | vertical | right | 1.0 |
| `/product` | horizontal | bottom | 1.0 |
| `/access` | horizontal | top | 1.0 |

Every route's effective scale is its base scale multiplied by one
viewport-derived factor shared across all routes and screen sizes:

```text
clamp(sqrt((viewport width × viewport height) / (1440 × 900)), 0.5, 1.4)
```

The factor is recomputed from the current fullscreen viewport, with no narrow
screen breakpoint. Edge placement uses that same adjusted scale, so the helix
continues to hug its authored edge as the viewport changes.

Three rules make this work, and all three were bugs once:

1. **The molecule's axis already runs up world Y**, so *vertical* is the identity
   and *horizontal* is a quarter turn about Z. A half turn would only flip it
   end-for-end and leave it standing.
2. **The camera aims at a fixed focus, never at the molecule.** A camera that
   tracks the subject cancels out its placement and pulls every page back to the
   centre of the frame.
3. **Edge positions are solved in world units.** The placement is derived from the
   projected half-extent at the molecule's depth, so raising a page's scale keeps
   it hugging the same margin instead of drifting across the page. The share left
   visible is `EDGE_REVEAL` (0.42).

There are exactly eight milestones for eight routes. `progress` is `index / 7`,
so a mismatch between the two counts silently blends two placements and every
page lands half-way between its neighbours.

## Tuning workflow

Dev-only hooks (compiled out of production):

```js
window.__vyraDebug          // { progress, live, viewportScale } — current framing and scale factor
window.__vyraProbe(0…1)     // { minX, maxX, minY, maxY, onScreen } at that progress
```

`__vyraProbe` projects the strands around a given progress to screen space, so a
framing can be checked against measured DOM boxes rather than by eye — it runs the
same `composePose` the render loop does. The edge placements above were verified
this way: each page's silhouette centre lands at the frame edge it names, at the
scale it names.

Verify at 1440×900, 1280×720, 768×1024 and 390×844.

## Performance

- one renderer, one scene, one helix instance, one rAF loop
- `transmission` off on all three materials — the single most expensive property
  under software rasterisers
- pixel ratio capped at 1.75 at every viewport size
- `dt` clamped to 0.25 s; paused on `document.hidden` and on `webglcontextlost`,
  resumed on `webglcontextrestored`
- geometry / materials / env target disposed on unmount
- reduced-motion users get each page's placement with no drift
- `three` is split into its own chunk by `vite.config.ts`

## Reading pages

Reading pages dim the canvas through `.dna-backdrop.is-quiet` (opacity 0.42)
rather than showing a second, weaker scene — the crest is the same object
everywhere, it simply steps back where copy and cards need the stage.

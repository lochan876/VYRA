VYRA UI Package
==============

Quick start:
  npm install
  npm run dev

Included structure:
  - src/three/vyraHelix.ts       : Persistent Three.js DNA helix & route keyframe choreography
  - src/components/DnaBackdrop.tsx : Canvas mount, DPR cap, WebGL context-loss fallback
  - src/components/Navigation.tsx  : Header nav, page progression rail, mobile sheet
  - src/components/sections/VyraSections.tsx : 8 routed pages (/, /premise, /problem, /solution, /method, /features, /product, /access)
  - src/hooks/useRouter.ts       : History API route state & page titles
  - src/hooks/usePageMotion.ts   : Route-to-beam interpolation mapping
  - src/index.css & src/App.css  : Nature Intelligence tokens (#f2efe6, #1f3629, #5c7868, #113725)

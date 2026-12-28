// Browser entry point for the VYRA runtime (Phase 4.1).
//
// Import this module from an ordinary web page (directly, or via an import
// map aliased as "vyra-runtime"). It re-exports the same public API as
// src/index.js; every module it reaches is browser-compatible plain
// JavaScript with no Node-only dependencies in execution paths.
//
//   <script type="importmap">
//     { "imports": { "vyra-runtime": "./runtime/src/browser.js" } }
//   </script>
//   <script type="module">
//     import { loadPublication, createRuntime } from "vyra-runtime";
//   </script>

export * from "./index.js";

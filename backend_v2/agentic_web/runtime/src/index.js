// VYRA browser runtime — public entry point (Phase 4 foundation).
//
// Usage:
//
//   import {
//     loadPublication,
//     createRuntime,
//     createWebLlmProvider,
//   } from "./src/index.js";
//
//   const publication = await loadPublication({
//     baseUrl: "https://example.org/agentic-web/",
//   });
//   const runtime = createRuntime({
//     publication,
//     provider: createWebLlmProvider(),
//     policy: { maxSteps: 8, timeoutMs: 30_000 },
//   });
//   const session = runtime.createSession();
//   const result = await session.execute({ request: "Explain this term." });
//
// Phase 4 loads and validates publications and executes the declared front
// agent through a caller-supplied provider. It does not delegate to other
// agents (Phase 5), run site actions or MCP (Phase 6), contact peers
// (Phase 7), or perform browser-local inference (Phase 9). The declared
// `browser://webllm` provider therefore fails loudly until Phase 9.

export {
  CancelledError,
  ExecutionError,
  InputValidationError,
  NetworkValidationError,
  ProviderError,
  PublicationError,
  VyraRuntimeError,
} from "./errors.js";
export { loadPublication } from "./publication.js";
export { validateNetwork, resolveFrontManName } from "./validate.js";
export {
  validateInputValue,
  validateParametersSchema,
} from "./schema.js";
export {
  createDeterministicTestProvider,
  createWebLlmProvider,
  normalizeProviderResult,
} from "./provider.js";
export { createRuntime } from "./executor.js";

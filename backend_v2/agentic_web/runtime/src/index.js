// VYRA browser runtime — public entry point (Phase 4 foundation, Phase 5
// controlled multi-agent orchestration).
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
//     policy: { maxSteps: 8, timeoutMs: 30_000, maxDelegationDepth: 1 },
//   });
//   const session = runtime.createSession();
//   const result = await session.execute({ request: "Explain this term." });
//
// The runtime loads and validates publications, invokes the declared front
// agent through a caller-supplied provider, and — when the front agent
// returns a canonical delegation request — invokes the declared specialist
// once through the same provider boundary, validates its structured output,
// and asks the front agent for its final response from that validated
// result. It does not run site actions or MCP (Phase 6), contact peers
// (Phase 7), or perform browser-local inference (Phase 9). The declared
// `browser://webllm` provider therefore fails loudly until Phase 9.

export {
  CancelledError,
  DelegationError,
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
  REPORT_ANALYSIS_AGENT,
  SPECIALIST_OUTPUT_SCHEMA,
  SPECIALIST_SAFETY_NOTE,
  extractDelegationRequest,
  normalizeSpecialistOutput,
  parseReportSection,
  validateDelegationExactness,
  validateSpecialistOutput,
} from "./delegation.js";
export {
  createDeterministicTestProvider,
  createWebLlmProvider,
  normalizeProviderResult,
} from "./provider.js";
export {
  createOpenAiCompatibleProvider,
  createProviderForRouter,
  inheritCallerProvider,
  normalizeChatMessage,
  normalizeRouterBaseUrl,
} from "./openai-compatible.js";
export {
  createSessionCredentialStore,
  createStorageCredentialStore,
} from "./credentials.js";
export { createRuntime } from "./executor.js";

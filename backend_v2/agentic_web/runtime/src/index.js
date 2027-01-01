// VYRA browser runtime — public entry point (Phase 4 foundation, Phase 5
// controlled multi-agent orchestration).
//
// Usage:
//
//   import {
//     loadPublication,
//     createRuntime,
//     createConsentManager,
//     createWebLlmProvider,
//   } from "./src/index.js";
//
//   const publication = await loadPublication({
//     baseUrl: "https://example.org/agentic-web/",
//   });
//   // Phase 8 consent is REQUIRED before the Phase 9 provider may load
//   // the browser-local model (WEBLLM_CONSENT_REQUIRED otherwise). First
//   // load also needs generous policy timeouts (see PHASE_9 notes).
//   const consentManager = createConsentManager({ approver });
//   const runtime = createRuntime({
//     publication,
//     provider: createWebLlmProvider({ consentManager }),
//     policy: { maxSteps: 8, timeoutMs: 600_000, maxDelegationDepth: 1 },
//   });
//   const session = runtime.createSession();
//   const result = await session.execute({ request: "Explain this term." });
//
// The runtime loads and validates publications, invokes the declared front
// agent through a caller-supplied provider, and — when the front agent
// returns a canonical delegation request — invokes the declared specialist
// once through the same provider boundary, validates its structured output,
// and asks the front agent for its final response from that validated
// result. Phase 6 adds caller-managed capabilities: website-owned site
// actions and MCP tools (Streamable HTTP) that the model may only PROPOSE
// by id and arguments. Resolution, schema validation, authorization,
// capability approval, and trusted dispatch live in the caller-side
// capability service and share the existing step/timeout/deadline/
// cancellation budgets. Phase 7 adds opt-in peer-network interoperability:
// a peer publication is loaded and executed locally only after explicit
// per-origin user approval, under the caller's provider and policy.
// Phase 8 adds a general consent engine (`createConsentManager`) for
// protected operations such as first-load model download and private
// document processing. Phase 9 implements the declared `browser://webllm`
// provider (`createWebLlmProvider`) with real browser-local inference;
// when WebGPU, consent, or the model package is unavailable it fails
// loudly with a classified `WEBLLM_*` error — never a mock fallback.

export {
  CancelledError,
  CapabilityError,
  ConsentError,
  DelegationError,
  ExecutionError,
  InputValidationError,
  McpError,
  NetworkValidationError,
  PeerError,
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
  extractCapabilityCall,
  extractDelegationRequest,
  normalizeSpecialistOutput,
  parseReportSection,
  validateDelegationExactness,
  validateSpecialistOutput,
} from "./delegation.js";
export {
  DEFAULT_WEBLLM_MODEL_ID,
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
// Phase 6: site actions, MCP integration, and capability approvals.
export { createApprovalManager } from "./approval.js";
export {
  CAPABILITY_EFFECTS,
  classifyMcpToolEffect,
  createCapabilityRegistry,
} from "./capabilities.js";
export {
  MODERN_PROTOCOL_VERSION,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  createMcpClient,
  validateMcpServerConfig,
} from "./mcp.js";
export { createCapabilityService } from "./capability-service.js";
// Phase 7: peer-network interoperability (approval-gated, caller provider).
export { createPeerService, resolvePeerReference } from "./peer.js";
// Phase 8: general consent engine for protected operations.
export { CONSENT_DECISION_CODES, createConsentManager } from "./consent.js";

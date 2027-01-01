// Inference provider boundary.
//
// A provider is the only component allowed to turn an agent invocation into
// model output. The runtime depends on this small interface, never on a
// concrete model or endpoint:
//
//   provider.complete(request, context) -> Promise<ProviderResult>
//
// where `request` is:
//   {
//     agent:  { name, description, instructions, parameters },  // frozen copy
//     input:  { ... } validated against the agent's parameters,
//     step:   1-based step number within this execution,
//     stage:  "front_agent" | "specialist" | "front_agent_final",
//     toolResult: validated specialist output (only on "front_agent_final"),
//   }
// and `context` is:
//   {
//     networkName, frontMan, router, signal, maxSteps, stage,
//   }
//
// A front-agent result is final text (`string` or `{ text }`) or a canonical
// delegation request (`{ delegation: { agent, input } }`, plus the aliases
// documented in delegation.js). A specialist result is a structured JSON
// object (or a JSON string / `{ text }` encoding one); the runtime validates
// it before the front agent sees it as `toolResult`.
//
// Providers must honour `context.signal`: when it aborts, the returned
// promise should reject promptly. Returning anything other than a non-empty
// string (or an object with a non-empty string `text`) for a front-agent
// final response is treated by the runtime as a malformed provider response.
//
// Providers:
// - `createWebLlmProvider` (implemented in `webllm.js`, Phase 9) serves the
//   `browser://webllm` adapter contract required by the Phase 3 publication
//   with real browser-local inference; failures are classified and loud.
// - `createDeterministicTestProvider` is a test-only provider for automated
//   runtime tests. It is never installed as a default or fallback.

import { ProviderError } from "./errors.js";

/**
 * @typedef {(request: object, context: object) => Promise<string | {text: string}>} ProviderComplete
 * @typedef {object} InferenceProvider
 * @property {string} id Provider identifier.
 * @property {string} [baseUrl] Router base URL this provider serves, when fixed.
 * @property {ProviderComplete} complete
 */

/**
 * Normalize a raw provider result to its text form.
 *
 * @param {unknown} result
 * @returns {string}
 * @throws {ProviderError} when the result is not a non-empty string form.
 */
export function normalizeProviderResult(result) {
  if (typeof result === "string") {
    if (result.trim() === "") {
      throw new ProviderError(
        "Provider returned an empty response.",
        "PROVIDER_MALFORMED_RESPONSE",
      );
    }
    return result;
  }
  if (
    result !== null &&
    typeof result === "object" &&
    typeof result.text === "string" &&
    result.text.trim() !== ""
  ) {
    return result.text;
  }
  throw new ProviderError(
    "Provider returned a malformed response; expected a string or { text }.",
    "PROVIDER_MALFORMED_RESPONSE",
  );
}

/**
 * Create the provider for the Phase 3 declaration
 * `llm_router.base_url: "browser://webllm"`.
 *
 * Implemented in Phase 9 (`webllm.js`): real browser-local inference behind
 * this contract — declared-model loading with WebGPU/secure-context checks
 * and optional Phase 8 consent gating, bounded generation with
 * AbortSignal/timeout handling, and classified errors. There is no mock
 * or paid fallback: when the browser-local path cannot run, the call
 * fails loudly with a `WEBLLM_*` ProviderError code.
 *
 * @param {object} [options] See `webllm.js` for the full option list
 *   (modelName, engineFactory test seam, consentManager, timeouts).
 * @returns {InferenceProvider & { dispose(): Promise<void> }}
 */
export { createWebLlmProvider, DEFAULT_WEBLLM_MODEL_ID } from "./webllm.js";

/**
 * Create a deterministic provider for automated tests only.
 *
 * `respond(request, context)` may be a string, an object with `text`, or a
 * function returning either (it may also throw/reject to simulate provider
 * failure). The provider records every invocation on `calls` so tests can
 * assert exactly which agent was invoked with which validated input.
 *
 * @param {(string | {text: string} | Function)} respond
 * @param {object} [options]
 * @param {string} [options.id]
 * @returns {InferenceProvider & {calls: object[]}}
 */
export function createDeterministicTestProvider(respond, options = {}) {
  const calls = [];
  return {
    id: options.id ?? "deterministic-test-provider",
    testOnly: true,
    calls,
    async complete(request, context) {
      calls.push(Object.freeze({ request, context }));
      if (typeof respond === "function") {
        return respond(request, context);
      }
      return respond;
    },
  };
}

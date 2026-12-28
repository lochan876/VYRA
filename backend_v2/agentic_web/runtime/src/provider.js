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
// Phase 4 ships two providers:
// - `createWebLlmProvider` declares the `browser://webllm` adapter contract
//   required by the Phase 3 publication. It performs no inference yet: the
//   browser-local WebLLM integration belongs to Phase 9, and calling it fails
//   loudly instead of pretending to work.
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
 * This is a contract stub for Phase 9: it identifies the adapter boundary
 * (browser-local model declared by the network's `llm_config`) but does not
 * load a model and does not fall back to any other inference route.
 *
 * @param {object} [options]
 * @param {string} [options.modelName] Declared model identifier, for logging.
 * @returns {InferenceProvider}
 */
export function createWebLlmProvider(options = {}) {
  const modelName = options.modelName;
  return Object.freeze({
    id: "browser-webllm",
    baseUrl: "browser://webllm",
    modelName: typeof modelName === "string" ? modelName : undefined,
    async complete() {
      throw new ProviderError(
        "Browser-local WebLLM inference is not implemented in this phase; " +
          "no inference was attempted and no fallback provider was used.",
        "WEBLLM_NOT_IMPLEMENTED",
      );
    },
  });
}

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

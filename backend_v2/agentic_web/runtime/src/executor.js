// Runtime execution foundation (Phase 4).
//
// `createRuntime` binds one validated publication to one caller-supplied
// inference provider and a caller execution policy. Network-declared limits
// never widen caller policy: the effective step budget is the minimum of the
// network `max_steps` and the policy ceiling.
//
// Phase 4 executes exactly one provider invocation: the declared front
// agent. Agent references in the network are validated at load time but are
// not delegated to in this phase; multi-agent orchestration belongs to
// Phase 5. A result therefore reports `executedAgents: [frontMan]` honestly
// and never claims specialist output it did not produce.
//
// Sessions are independent: each session owns its step counter and counters,
// and no execution state is shared through module-level variables.

import {
  CancelledError,
  ExecutionError,
  InputValidationError,
  ProviderError,
  VyraRuntimeError,
  isAbortError,
} from "./errors.js";
import { normalizeProviderResult } from "./provider.js";
import { isPlainObject, validateInputValue, validateParametersSchema } from "./schema.js";
import { validateNetwork } from "./validate.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 600_000;
const DEFAULT_MAX_RESPONSE_CHARS = 100_000;

/**
 * @typedef {object} ExecutionPolicy
 * @property {number} [maxSteps] Caller step ceiling (positive integer).
 * @property {number} [timeoutMs] Per-invocation timeout in milliseconds.
 * @property {number} [maxResponseChars] Maximum accepted provider response size.
 * @property {(event: object) => void} [onEvent] Optional lifecycle observer.
 *   Events carry identifiers and counters only, never input or output text.
 *   A throwing observer is ignored so telemetry cannot break execution.
 */

/**
 * @typedef {object} ExecutionResult
 * @property {string} networkName
 * @property {string} frontMan
 * @property {string[]} executedAgents Agents actually invoked (front agent only in Phase 4).
 * @property {{text: string}} output Provider output text for the front agent.
 * @property {number} stepsUsed Steps consumed by this session, including this call.
 * @property {string} sessionId
 */

function readPolicy(policy) {
  if (policy === undefined) policy = {};
  if (!isPlainObject(policy)) {
    throw new ExecutionError("Execution policy must be an object.", "POLICY_INVALID");
  }
  const {
    maxSteps,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxResponseChars = DEFAULT_MAX_RESPONSE_CHARS,
    onEvent,
  } = policy;
  if (maxSteps !== undefined && (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 1000)) {
    throw new ExecutionError(
      "Policy maxSteps must be an integer between 1 and 1000.",
      "POLICY_INVALID",
    );
  }
  if (
    typeof timeoutMs !== "number" ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new ExecutionError(
      `Policy timeoutMs must be a positive number up to ${MAX_TIMEOUT_MS}.`,
      "POLICY_INVALID",
    );
  }
  if (!Number.isInteger(maxResponseChars) || maxResponseChars < 1) {
    throw new ExecutionError(
      "Policy maxResponseChars must be a positive integer.",
      "POLICY_INVALID",
    );
  }
  if (onEvent !== undefined && typeof onEvent !== "function") {
    throw new ExecutionError("Policy onEvent must be a function.", "POLICY_INVALID");
  }
  return { maxSteps, timeoutMs, maxResponseChars, onEvent };
}

let sessionCounter = 0;
function newSessionId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  sessionCounter += 1;
  return `session-${Date.now()}-${sessionCounter}`;
}

/**
 * Create a runtime bound to a validated publication and provider.
 *
 * The publication's network is re-validated here, so a hand-assembled
 * publication object cannot bypass load-time checks. The provider is
 * mandatory: this function never installs a default, mock, or fallback
 * provider.
 *
 * @param {object} options
 * @param {object} options.publication Result of `loadPublication` (or a
 *   structurally equivalent object with `network`, `networkName`, `frontMan`).
 * @param {object} options.provider Inference provider (see provider.js).
 * @param {ExecutionPolicy} [options.policy]
 * @returns {{publication: object, provider: object, policy: object,
 *   effectiveMaxSteps: number, createSession: Function}}
 */
export function createRuntime(options = {}) {
  const { publication, provider } = options;
  const policy = readPolicy(options.policy);

  if (!isPlainObject(publication) || !isPlainObject(publication.network)) {
    throw new ExecutionError(
      "createRuntime requires a publication with a network definition.",
      "PUBLICATION_INVALID",
    );
  }
  const validated = validateNetwork(publication.network, {
    expectedName:
      typeof publication.networkName === "string" ? publication.networkName : undefined,
    expectedFrontMan:
      typeof publication.frontMan === "string" ? publication.frontMan : undefined,
  });
  const frontAgent = validated.agentByName.get(validated.frontMan);
  const frontParameters = validateParametersSchema(
    frontAgent.function.parameters,
    "front agent parameters",
  );

  if (
    provider === null ||
    typeof provider !== "object" ||
    typeof provider.complete !== "function"
  ) {
    throw new ProviderError(
      "createRuntime requires a provider with a complete(request, context) function; " +
        "no default or mock provider is installed.",
      "PROVIDER_REQUIRED",
    );
  }
  const routerBaseUrl = publication.router?.base_url;
  const providerBaseUrl = provider.baseUrl ?? provider.base_url;
  if (
    typeof providerBaseUrl === "string" &&
    providerBaseUrl !== "" &&
    typeof routerBaseUrl === "string" &&
    routerBaseUrl !== "" &&
    providerBaseUrl !== routerBaseUrl &&
    providerBaseUrl !== publication.router?.byok_router
  ) {
    throw new ProviderError(
      "Provider does not serve the router declared by the publication.",
      "PROVIDER_ROUTER_MISMATCH",
    );
  }

  const effectiveMaxSteps = Math.min(
    validated.maxSteps,
    policy.maxSteps ?? validated.maxSteps,
  );

  const frozenFrontAgent = Object.freeze({
    name: frontAgent.name,
    description: frontAgent.function.description,
    instructions: frontAgent.instructions,
    parameters: frontAgent.function.parameters,
  });

  function emit(event) {
    if (policy.onEvent === undefined) return;
    try {
      policy.onEvent(Object.freeze(event));
    } catch {
      // Telemetry observers must never break or alter execution.
    }
  }

  /**
   * Create an isolated execution session.
   * @returns {{id: string, execute: Function, getState: Function, close: Function}}
   */
  function createSession() {
    const sessionId = newSessionId();
    let closed = false;
    let stepsUsed = 0;
    let executionsCompleted = 0;
    let executionsFailed = 0;

    /**
     * Execute one front-agent invocation.
     * @param {object} input Structured input validated against the front
     *   agent's declared parameters.
     * @param {object} [options]
     * @param {AbortSignal} [options.signal] Caller cancellation signal.
     * @returns {Promise<ExecutionResult>}
     */
    async function execute(input, executeOptions = {}) {
      const callerSignal = executeOptions?.signal;
      if (closed) {
        throw new ExecutionError(
          "Session is closed.",
          "EXECUTION_SESSION_CLOSED",
        );
      }
      if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) {
        // AbortSignal identity is realm-specific in browsers; accept any
        // signal-like object exposing `aborted` and addEventListener.
        if (
          callerSignal === null ||
          typeof callerSignal !== "object" ||
          typeof callerSignal.aborted !== "boolean" ||
          typeof callerSignal.addEventListener !== "function"
        ) {
          throw new InputValidationError(
            "Execution signal must be an AbortSignal.",
            {},
          );
        }
      }
      if (callerSignal?.aborted) {
        throw new CancelledError();
      }

      try {
        validateInputValue(input, frontParameters);
      } catch (error) {
        executionsFailed += 1;
        throw error;
      }
      // A required string field that is present but empty cannot carry a
      // request; reject it as invalid caller input for every such field.
      for (const name of frontParameters.required) {
        const value = input[name];
        if (typeof value === "string" && value.trim() === "") {
          executionsFailed += 1;
          throw new InputValidationError(
            `Required input field "${name}" must not be empty.`,
            { field: name },
          );
        }
      }

      if (stepsUsed >= effectiveMaxSteps) {
        executionsFailed += 1;
        throw new ExecutionError(
          `Execution step limit (${effectiveMaxSteps}) exceeded for this session.`,
          "EXECUTION_LIMIT_EXCEEDED",
        );
      }
      stepsUsed += 1;
      const step = stepsUsed;

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, policy.timeoutMs);
      const onCallerAbort = () => controller.abort();
      callerSignal?.addEventListener?.("abort", onCallerAbort, { once: true });

      emit({ type: "execution.started", sessionId, agent: validated.frontMan, step });

      let rawResult;
      try {
        rawResult = await provider.complete(
          Object.freeze({
            agent: frozenFrontAgent,
            input: Object.freeze({ ...input }),
            step,
          }),
          Object.freeze({
            networkName: publication.networkName ?? validated.frontMan,
            frontMan: validated.frontMan,
            router: publication.router,
            maxSteps: effectiveMaxSteps,
            signal: controller.signal,
          }),
        );
      } catch (cause) {
        clearTimeout(timer);
        callerSignal?.removeEventListener?.("abort", onCallerAbort);
        executionsFailed += 1;
        if (callerSignal?.aborted || controller.signal.aborted && !timedOut) {
          emit({ type: "execution.cancelled", sessionId, agent: validated.frontMan, step });
          throw new CancelledError(undefined, { cause });
        }
        if (timedOut) {
          emit({ type: "execution.timeout", sessionId, agent: validated.frontMan, step });
          throw new ExecutionError(
            "Provider invocation exceeded the execution timeout.",
            "EXECUTION_TIMEOUT",
            { cause },
          );
        }
        if (cause instanceof VyraRuntimeError) {
          emit({ type: "execution.failed", sessionId, agent: validated.frontMan, step });
          throw cause;
        }
        if (isAbortError(cause)) {
          emit({ type: "execution.cancelled", sessionId, agent: validated.frontMan, step });
          throw new CancelledError(undefined, { cause });
        }
        emit({ type: "execution.failed", sessionId, agent: validated.frontMan, step });
        throw new ProviderError(
          "Inference provider failed.",
          "PROVIDER_ERROR",
          { cause },
        );
      }
      clearTimeout(timer);
      callerSignal?.removeEventListener?.("abort", onCallerAbort);

      if (callerSignal?.aborted) {
        executionsFailed += 1;
        emit({ type: "execution.cancelled", sessionId, agent: validated.frontMan, step });
        throw new CancelledError();
      }
      if (timedOut) {
        executionsFailed += 1;
        emit({ type: "execution.timeout", sessionId, agent: validated.frontMan, step });
        throw new ExecutionError(
          "Provider invocation exceeded the execution timeout.",
          "EXECUTION_TIMEOUT",
        );
      }

      let text;
      try {
        text = normalizeProviderResult(rawResult);
      } catch (error) {
        executionsFailed += 1;
        emit({ type: "execution.failed", sessionId, agent: validated.frontMan, step });
        throw error;
      }
      if (text.length > policy.maxResponseChars) {
        executionsFailed += 1;
        emit({ type: "execution.failed", sessionId, agent: validated.frontMan, step });
        throw new ProviderError(
          "Provider response exceeded the maximum accepted size.",
          "PROVIDER_MALFORMED_RESPONSE",
        );
      }

      executionsCompleted += 1;
      emit({ type: "execution.completed", sessionId, agent: validated.frontMan, step });
      return Object.freeze({
        networkName: publication.networkName,
        frontMan: validated.frontMan,
        executedAgents: Object.freeze([validated.frontMan]),
        output: Object.freeze({ text }),
        stepsUsed,
        sessionId,
      });
    }

    return Object.freeze({
      id: sessionId,
      execute,
      getState() {
        return Object.freeze({
          sessionId,
          closed,
          stepsUsed,
          executionsCompleted,
          executionsFailed,
        });
      },
      close() {
        closed = true;
      },
    });
  }

  return Object.freeze({
    publication,
    provider,
    policy: Object.freeze({ ...policy }),
    effectiveMaxSteps,
    createSession,
  });
}

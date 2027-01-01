// Runtime execution with controlled multi-agent orchestration (Phases 4-5)
// and capability execution (Phase 6).
//
// `createRuntime` binds one validated publication to one caller-supplied
// inference provider and a caller execution policy. Network-declared limits
// never widen caller policy: the effective step budget is the minimum of the
// network `max_steps` and the policy ceiling, and every provider invocation
// (front agent, specialist, final front agent) consumes that same budget.
//
// Orchestration (Phase 5) is deliberately narrow:
// - The provider may answer a front-agent invocation with final text, or
//   with one canonical delegation request (see delegation.js).
// - A delegation is authorized only when its target exists in the validated
//   network AND is declared in the front agent's `tools` list. The declared
//   `report_analysis_agent` is the canonical VYRA specialist.
// - The delegation input is validated against the specialist's parameters
//   and checked for exact preservation of the user's question and supplied
//   report text (see validateDelegationExactness) before any invocation.
// - The specialist runs through the same provider boundary; its structured
//   output is validated (canonical schema for report_analysis_agent) and
//   passed to a final front-agent invocation as frozen `toolResult` data.
// - Only the front agent may delegate, once per execution. Specialist
//   delegation attempts and second front delegations are rejected, so
//   recursive or cyclic execution cannot occur. All stages share the
//   session budget, per-invocation timeout, caller cancellation signal, and
//   response-size policy.
//
// Sessions are independent: each session owns its step counter and counters,
// and no execution state is shared through module-level variables.

import {
  CancelledError,
  CapabilityError,
  DelegationError,
  ExecutionError,
  InputValidationError,
  ProviderError,
  VyraRuntimeError,
  isAbortError,
} from "./errors.js";
import { createApprovalManager } from "./approval.js";
import { createCapabilityService } from "./capability-service.js";
import {
  extractCapabilityCall,
  extractDelegationRequest,
  normalizeSpecialistOutput,
  validateDelegationExactness,
} from "./delegation.js";
import { normalizeProviderResult } from "./provider.js";
import { isPlainObject, validateInputValue, validateParametersSchema } from "./schema.js";
import { validateNetwork } from "./validate.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 600_000;
const DEFAULT_MAX_RESPONSE_CHARS = 100_000;
const DEFAULT_MAX_DELEGATION_DEPTH = 1;

/**
 * @typedef {object} ExecutionPolicy
 * @property {number} [maxSteps] Caller step ceiling (positive integer).
 * @property {number} [timeoutMs] Per-invocation timeout in milliseconds.
 * @property {number} [maxResponseChars] Maximum accepted provider response size.
 * @property {number} [maxDelegationDepth] Maximum delegation depth per
 *   execution (default 1; 0 disables delegation). Phase 5 topology is
 *   front agent -> declared specialist -> front agent, so values above 1
 *   do not enable deeper chains.
 * @property {number} [maxCapabilityCalls] Maximum capability executions
 *   per execution (default 16; each also consumes the shared step budget).
 * @property {string[]} [allowedCapabilities] Caller allowlist of capability
 *   ids; when supplied, only listed capabilities are visible/executable.
 * @property {(event: object) => void} [onEvent] Optional lifecycle observer.
 *   Events carry identifiers and counters only, never input or output text.
 *   A throwing observer is ignored so telemetry cannot break execution.
 */

/**
 * @typedef {object} ExecutionResult
 * @property {string} networkName
 * @property {string} frontMan
 * @property {string[]} executedAgents Agents actually invoked, in order
 *   (front agent repeated at the end after delegation is listed once).
 * @property {{text: string}} output Final front-agent response text.
 * @property {object|null} specialistOutput Validated structured specialist
 *   output when delegation occurred, otherwise null.
 * @property {boolean} delegated Whether a specialist was invoked.
 * @property {number} stepsUsed Steps consumed by this session, including this execution.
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
    maxDelegationDepth = DEFAULT_MAX_DELEGATION_DEPTH,
    maxHistoryEntries = 20,
    maxHistoryChars = 20_000,
    maxConcurrentExecutions = 1,
    maxExecutionMs,
    maxCapabilityCalls = 16,
    allowedCapabilities,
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
  if (!Number.isInteger(maxDelegationDepth) || maxDelegationDepth < 0 || maxDelegationDepth > 1000) {
    throw new ExecutionError(
      "Policy maxDelegationDepth must be an integer between 0 and 1000.",
      "POLICY_INVALID",
    );
  }
  if (!Number.isInteger(maxHistoryEntries) || maxHistoryEntries < 0 || maxHistoryEntries > 1000) {
    throw new ExecutionError(
      "Policy maxHistoryEntries must be an integer between 0 and 1000.",
      "POLICY_INVALID",
    );
  }
  if (!Number.isInteger(maxHistoryChars) || maxHistoryChars < 0 || maxHistoryChars > 1_000_000) {
    throw new ExecutionError(
      "Policy maxHistoryChars must be an integer between 0 and 1000000.",
      "POLICY_INVALID",
    );
  }
  if (
    !Number.isInteger(maxConcurrentExecutions) ||
    maxConcurrentExecutions < 1 ||
    maxConcurrentExecutions > 100
  ) {
    throw new ExecutionError(
      "Policy maxConcurrentExecutions must be an integer between 1 and 100.",
      "POLICY_INVALID",
    );
  }
  if (
    maxExecutionMs !== undefined &&
    (typeof maxExecutionMs !== "number" ||
      !Number.isFinite(maxExecutionMs) ||
      maxExecutionMs <= 0 ||
      maxExecutionMs > MAX_TIMEOUT_MS)
  ) {
    throw new ExecutionError(
      `Policy maxExecutionMs must be a positive number up to ${MAX_TIMEOUT_MS}.`,
      "POLICY_INVALID",
    );
  }
  if (!Number.isInteger(maxCapabilityCalls) || maxCapabilityCalls < 0 || maxCapabilityCalls > 1000) {
    throw new ExecutionError(
      "Policy maxCapabilityCalls must be an integer between 0 and 1000.",
      "POLICY_INVALID",
    );
  }
  if (
    allowedCapabilities !== undefined &&
    (!Array.isArray(allowedCapabilities) ||
      allowedCapabilities.some((id) => typeof id !== "string" || id.trim() === ""))
  ) {
    throw new ExecutionError(
      "Policy allowedCapabilities must be an array of capability id strings.",
      "POLICY_INVALID",
    );
  }
  if (onEvent !== undefined && typeof onEvent !== "function") {
    throw new ExecutionError("Policy onEvent must be a function.", "POLICY_INVALID");
  }
  return {
    maxSteps,
    timeoutMs,
    maxResponseChars,
    maxDelegationDepth,
    maxHistoryEntries,
    maxHistoryChars,
    maxConcurrentExecutions,
    maxExecutionMs,
    maxCapabilityCalls,
    allowedCapabilities: allowedCapabilities ? Object.freeze([...allowedCapabilities]) : undefined,
    onEvent,
  };
}

let sessionCounter = 0;
function newSessionId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  sessionCounter += 1;
  return `session-${Date.now()}-${sessionCounter}`;
}

function freezeAgent(agent) {
  return Object.freeze({
    name: agent.name,
    description: isPlainObject(agent.function) ? agent.function.description : agent.description,
    instructions: agent.instructions,
    parameters: isPlainObject(agent.function) ? agent.function.parameters : undefined,
  });
}

function serializedSize(raw) {
  if (typeof raw === "string") return raw.length;
  try {
    return JSON.stringify(raw)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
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
  const { publication, provider, capabilities, approvals, capabilityFetch } = options;
  const policy = readPolicy(options.policy);

  // Phase 6: caller-managed capability service (site actions + MCP). The
  // runtime shares the session step budget, invocation timeout, deadline,
  // and caller cancellation signal with capability executions. The service
  // is constructed per runtime (approvals are per-runtime secrets/decisions,
  // never shared with capability providers).
  const capabilityService =
    capabilities !== undefined || approvals !== undefined || capabilityFetch !== undefined
      ? createCapabilityService({ registry: capabilities, approvals, fetchFn: capabilityFetch })
      : null;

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
  const frozenAgents = new Map();
  const parametersByAgent = new Map();
  for (const [name, agent] of validated.agentByName) {
    frozenAgents.set(name, freezeAgent(agent));
    parametersByAgent.set(
      name,
      isPlainObject(agent.function) && agent.function.parameters !== undefined
        ? validateParametersSchema(agent.function.parameters, `${name} parameters`)
        : { type: "object", properties: {}, required: [] },
    );
  }
  const frontTools = Object.freeze([...(frontAgent.tools ?? [])]);
  const modelHintByAgent = new Map();
  for (const [name, agent] of validated.agentByName) {
    modelHintByAgent.set(
      name,
      agent.llm_config?.model_name ?? validated.modelName ?? undefined,
    );
  }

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
  // Router-only disclosure: a provider the caller explicitly marked as
  // their selected active router takes precedence over a loaded network's
  // router/model hints (peer publications inherit the caller's router).
  // Unmarked providers must still serve the publication's declared paths.
  if (
    provider.callerSelectedRouter !== true &&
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

  function emit(event) {
    if (policy.onEvent === undefined) return;
    try {
      policy.onEvent(Object.freeze(event));
    } catch {
      // Telemetry observers must never break or alter execution.
    }
  }

  function assertNonEmptyRequiredStrings(input, parameters, makeError) {
    for (const name of parameters.required) {
      const value = input[name];
      if (typeof value === "string" && value.trim() === "") {
        throw makeError(name);
      }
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
    let activeExecutions = 0;
    const history = [];

    /**
     * Execute one front-agent invocation, with at most one controlled
     * delegation to a declared specialist and a final front-agent response.
     * @param {object} input Structured input validated against the front
     *   agent's declared parameters.
     * @param {object} [options]
     * @param {AbortSignal} [options.signal] Caller cancellation signal,
     *   propagated to every provider invocation in this execution.
     * @returns {Promise<ExecutionResult>}
     */
    async function execute(input, executeOptions = {}) {
      const callerSignal = executeOptions?.signal;
      if (closed) {
        executionsFailed += 1;
        throw new ExecutionError("Session is closed.", "EXECUTION_SESSION_CLOSED");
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
          executionsFailed += 1;
          throw new InputValidationError("Execution signal must be an AbortSignal.", {});
        }
      }
      if (callerSignal?.aborted) {
        executionsFailed += 1;
        throw new CancelledError();
      }

      if (activeExecutions >= policy.maxConcurrentExecutions) {
        executionsFailed += 1;
        const concurrencyError = new ExecutionError(
          "Session already has the maximum number of in-flight executions.",
          "EXECUTION_CONCURRENCY_LIMIT",
        );
        concurrencyError.outcome = "failed";
        throw concurrencyError;
      }
      activeExecutions += 1;
      try {
        return await runExecution(input, callerSignal);
      } catch (error) {
        executionsFailed += 1;
        if (error instanceof VyraRuntimeError && error.outcome === undefined) {
          error.outcome =
            error.code === "EXECUTION_CANCELLED"
              ? "cancelled"
              : error.code === "EXECUTION_TIMEOUT"
                ? "timeout"
                : error.code === "PROVIDER_REQUEST_UNKNOWN"
                  ? "unknown"
                  : "failed";
        }
        throw error;
      } finally {
        activeExecutions -= 1;
      }
    }

    async function runExecution(input, callerSignal) {
      validateInputValue(input, frontParameters);
      assertNonEmptyRequiredStrings(
        input,
        frontParameters,
        (name) =>
          new InputValidationError(`Required input field "${name}" must not be empty.`, {
            field: name,
          }),
      );

      const executedAgents = [];
      const deadlineAt =
        policy.maxExecutionMs === undefined ? null : Date.now() + policy.maxExecutionMs;

      async function callProvider({
        agentName,
        stage,
        input: invocationInput,
        toolResult,
        includeHistory = false,
      }) {
        if (stepsUsed >= effectiveMaxSteps) {
          throw new ExecutionError(
            `Execution step limit (${effectiveMaxSteps}) exceeded for this session.`,
            "EXECUTION_LIMIT_EXCEEDED",
          );
        }
        let effectiveTimeoutMs = policy.timeoutMs;
        if (deadlineAt !== null) {
          const remainingMs = deadlineAt - Date.now();
          if (remainingMs <= 0) {
            const timeoutError = new ExecutionError(
              "Execution exceeded its total elapsed time bound.",
              "EXECUTION_TIMEOUT",
            );
            timeoutError.outcome = "timeout";
            throw timeoutError;
          }
          effectiveTimeoutMs = Math.min(effectiveTimeoutMs, remainingMs);
        }
        if (callerSignal?.aborted) {
          throw new CancelledError();
        }
        stepsUsed += 1;
        const step = stepsUsed;
        if (!executedAgents.includes(agentName)) executedAgents.push(agentName);

        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, effectiveTimeoutMs);
        const onCallerAbort = () => controller.abort();
        callerSignal?.addEventListener?.("abort", onCallerAbort, { once: true });

        const request = {
          agent: frozenAgents.get(agentName),
          input: Object.freeze({ ...invocationInput }),
          step,
          stage,
        };
        if (toolResult !== undefined) request.toolResult = toolResult;
        // Bounded history is carried to the front agent only; a specialist
        // sees only its delegation input, never the wider conversation.
        if (includeHistory) {
          request.history = Object.freeze(history.map((entry) => entry));
        }
        const invokingAgent = validated.agentByName.get(agentName);
        const context = {
          networkName: publication.networkName ?? validated.frontMan,
          frontMan: validated.frontMan,
          router: publication.router,
          maxSteps: effectiveMaxSteps,
          stage,
          signal: controller.signal,
          modelHint: modelHintByAgent.get(agentName),
          tools: Object.freeze(
            (invokingAgent.tools ?? []).map((toolName) => {
              const target = frozenAgents.get(toolName);
              return Object.freeze({
                name: toolName,
                description: target?.description,
                parameters: target?.parameters,
              });
            }),
          ),
          // Phase 6: capability descriptors visible to the front agent
          // (id/name/description/inputSchema only — never handlers or
          // bindings). Only the front agent sees capabilities; a specialist
          // never does. Absent entirely when no capability service exists.
          ...(stage === "front_agent" && capabilityService !== null
            ? {
                capabilities: Object.freeze(
                  capabilityService
                    .listCapabilities()
                    .filter(
                      (descriptor) =>
                        policy.allowedCapabilities === undefined ||
                        policy.allowedCapabilities.includes(descriptor.id),
                    )
                    .map((descriptor) =>
                      Object.freeze({
                        id: descriptor.id,
                        name: descriptor.name,
                        description: descriptor.description,
                        inputSchema: descriptor.inputSchema,
                        effect: descriptor.effect,
                      }),
                    ),
                ),
              }
            : {}),
        };

        emit({ type: "execution.started", sessionId, agent: agentName, stage, step });
        let rawResult;
        try {
          rawResult = await provider.complete(Object.freeze(request), Object.freeze(context));
        } catch (cause) {
          if (callerSignal?.aborted || (controller.signal.aborted && !timedOut)) {
            emit({ type: "execution.cancelled", sessionId, agent: agentName, stage, step });
            throw new CancelledError(undefined, { cause });
          }
          if (timedOut) {
            emit({ type: "execution.timeout", sessionId, agent: agentName, stage, step });
            throw new ExecutionError(
              "Provider invocation exceeded the execution timeout.",
              "EXECUTION_TIMEOUT",
              { cause },
            );
          }
          if (cause instanceof VyraRuntimeError) {
            emit({ type: "execution.failed", sessionId, agent: agentName, stage, step });
            throw cause;
          }
          if (isAbortError(cause)) {
            emit({ type: "execution.cancelled", sessionId, agent: agentName, stage, step });
            throw new CancelledError(undefined, { cause });
          }
          emit({ type: "execution.failed", sessionId, agent: agentName, stage, step });
          const stageLabel =
            stage === "specialist"
              ? "during specialist execution"
              : stage === "front_agent_final"
                ? "during final front-agent execution"
                : "during front-agent execution";
          const error = new ProviderError(
            `Inference provider failed ${stageLabel}.`,
            "PROVIDER_ERROR",
            { cause },
          );
          error.stage = stage;
          throw error;
        } finally {
          clearTimeout(timer);
          callerSignal?.removeEventListener?.("abort", onCallerAbort);
        }

        if (callerSignal?.aborted) {
          emit({ type: "execution.cancelled", sessionId, agent: agentName, stage, step });
          throw new CancelledError();
        }
        if (timedOut) {
          emit({ type: "execution.timeout", sessionId, agent: agentName, stage, step });
          throw new ExecutionError(
            "Provider invocation exceeded the execution timeout.",
            "EXECUTION_TIMEOUT",
          );
        }
        return rawResult;
      }

      function finalText(rawResult, agentName, stage) {
        const text = normalizeProviderResult(rawResult);
        if (text.length > policy.maxResponseChars) {
          throw new ProviderError(
            "Provider response exceeded the maximum accepted size.",
            "PROVIDER_MALFORMED_RESPONSE",
          );
        }
        emit({
          type: "execution.completed",
          sessionId,
          agent: agentName,
          stage,
          step: stepsUsed,
          outcome: "succeeded",
        });
        return text;
      }

      function appendHistory(text) {
        if (policy.maxHistoryEntries === 0 || policy.maxHistoryChars === 0) return;
        const entry = Object.freeze({
          input: Object.freeze({ ...input }),
          output: Object.freeze({ text }),
          executedAgents: Object.freeze([...executedAgents]),
        });
        history.push(entry);
        const entryChars = (candidate) => JSON.stringify(candidate).length;
        let totalChars = history.reduce((sum, candidate) => sum + entryChars(candidate), 0);
        while (
          history.length > policy.maxHistoryEntries ||
          (history.length > 0 && totalChars > policy.maxHistoryChars)
        ) {
          totalChars -= entryChars(history.shift());
        }
      }

      function completeResult(text, specialistOutput, capabilityResults = []) {
        executionsCompleted += 1;
        appendHistory(text);
        return Object.freeze({
          networkName: publication.networkName,
          frontMan: validated.frontMan,
          executedAgents: Object.freeze([...executedAgents]),
          output: Object.freeze({ text }),
          specialistOutput: specialistOutput ?? null,
          delegated: specialistOutput !== null && specialistOutput !== undefined,
          capabilityResults: Object.freeze([...capabilityResults]),
          stepsUsed,
          sessionId,
          outcome: "succeeded",
          historyEntries: history.length,
        });
      }

      // Stage 1: front agent (final text, one delegation request, or one or
      // more capability proposals). Capability proposals are handled by a
      // bounded loop BEFORE delegation is considered: each proposal consumes
      // one shared step plus one follow-up front invocation, so the loop is
      // fenced by both maxCapabilityCalls and the shared step budget. The
      // model supplies only the capability id and arguments; resolution,
      // validation, authorization, approval, and dispatch happen in the
      // caller-side capability service.
      let frontRaw = await callProvider({
        agentName: validated.frontMan,
        stage: "front_agent",
        input,
        includeHistory: true,
      });
      const capabilityResults = [];
      let capabilityCalls = 0;
      while (capabilityService !== null) {
        const call = extractCapabilityCall(frontRaw);
        if (call === null) break;
        if (typeof call.id !== "string" || call.id.trim() === "") {
          throw new CapabilityError(
            "Capability proposal must name a capability id.",
            "CAPABILITY_INVALID_PROPOSAL",
            { from: validated.frontMan },
          );
        }
        if (capabilityCalls >= policy.maxCapabilityCalls) {
          throw new CapabilityError(
            "Capability call limit reached for this execution; no further capabilities were executed.",
            "CAPABILITY_LIMIT_EXCEEDED",
            { from: validated.frontMan, agent: call.id },
          );
        }
        if (stepsUsed >= effectiveMaxSteps) {
          throw new ExecutionError(
            `Execution step limit (${effectiveMaxSteps}) exceeded for this session.`,
            "EXECUTION_LIMIT_EXCEEDED",
          );
        }
        stepsUsed += 1;
        capabilityCalls += 1;
        emit({
          type: "capability.started",
          sessionId,
          from: validated.frontMan,
          capability: call.id,
          step: stepsUsed,
        });
        let capabilityTimeoutMs = policy.timeoutMs;
        if (deadlineAt !== null) {
          const remainingMs = deadlineAt - Date.now();
          if (remainingMs <= 0) {
            const timeoutError = new ExecutionError(
              "Execution exceeded its total elapsed time bound.",
              "EXECUTION_TIMEOUT",
            );
            timeoutError.outcome = "timeout";
            throw timeoutError;
          }
          capabilityTimeoutMs = Math.min(capabilityTimeoutMs, remainingMs);
        }
        const capabilityResult = await capabilityService.executeCapability(call, {
          signal: callerSignal,
          timeoutMs: capabilityTimeoutMs,
          allowedCapabilities: policy.allowedCapabilities,
          maxResultChars: policy.maxResponseChars,
        });
        capabilityResults.push(capabilityResult);
        emit({
          type: "capability.completed",
          sessionId,
          from: validated.frontMan,
          capability: call.id,
          effect: capabilityResult.effect,
          outcome: capabilityResult.outcome,
          step: stepsUsed,
        });
        frontRaw = await callProvider({
          agentName: validated.frontMan,
          stage: "front_agent_capability",
          input,
          toolResult: capabilityResult,
        });
      }

      const delegation = extractDelegationRequest(frontRaw);
      if (delegation === null) {
        return completeResult(
          finalText(frontRaw, validated.frontMan, "front_agent"),
          null,
          capabilityResults,
        );
      }

      // Validate the delegation before any specialist invocation.
      if (policy.maxDelegationDepth < 1) {
        throw new DelegationError(
          "Delegation is disabled by the caller execution policy.",
          "DELEGATION_DEPTH_EXCEEDED",
          { from: validated.frontMan },
        );
      }
      const targetName = delegation.agent;
      if (typeof targetName !== "string" || targetName.trim() === "") {
        throw new DelegationError(
          "Delegation request must name a target agent.",
          "DELEGATION_INVALID_INPUT",
          { from: validated.frontMan },
        );
      }
      if (!validated.agentByName.has(targetName)) {
        throw new DelegationError(
          `Delegation target "${targetName}" does not exist in this network; no specialist was invoked.`,
          "DELEGATION_UNKNOWN_AGENT",
          { from: validated.frontMan, agent: targetName },
        );
      }
      if (!frontTools.includes(targetName)) {
        throw new DelegationError(
          `Front agent is not authorized to delegate to "${targetName}".`,
          "DELEGATION_UNAUTHORIZED",
          { from: validated.frontMan, agent: targetName },
        );
      }
      if (!isPlainObject(delegation.input)) {
        throw new DelegationError(
          "Delegation input must be an object matching the specialist parameters.",
          "DELEGATION_INVALID_INPUT",
          { from: validated.frontMan, agent: targetName },
        );
      }
      const specialistParameters = parametersByAgent.get(targetName);
      try {
        validateInputValue(delegation.input, specialistParameters);
        assertNonEmptyRequiredStrings(
          delegation.input,
          specialistParameters,
          (name) => new Error(name),
        );
      } catch (cause) {
        throw new DelegationError(
          "Delegation input does not match the specialist input schema.",
          "DELEGATION_INVALID_INPUT",
          { cause, from: validated.frontMan, agent: targetName },
        );
      }
      if (typeof input.request === "string" && typeof delegation.input.request === "string") {
        validateDelegationExactness(input.request, delegation.input.request, {
          agent: targetName,
        });
      }

      emit({
        type: "delegation.started",
        sessionId,
        from: validated.frontMan,
        agent: targetName,
        step: stepsUsed,
      });

      // Stage 2: specialist through the same provider boundary and budget.
      const specialistRaw = await callProvider({
        agentName: targetName,
        stage: "specialist",
        input: delegation.input,
      });
      if (extractDelegationRequest(specialistRaw) !== null) {
        throw new DelegationError(
          "Only the front agent may delegate; specialist delegation is recursive and was rejected.",
          "DELEGATION_RECURSIVE",
          { from: targetName, agent: targetName },
        );
      }
      if (extractCapabilityCall(specialistRaw) !== null) {
        throw new CapabilityError(
          "Only the front agent may propose capabilities; specialist capability proposals were rejected.",
          "CAPABILITY_INVALID_PROPOSAL",
          { from: targetName, agent: targetName },
        );
      }
      if (serializedSize(specialistRaw) > policy.maxResponseChars) {
        throw new DelegationError(
          "Specialist output exceeded the maximum accepted size.",
          "SPECIALIST_OUTPUT_INVALID",
          { from: validated.frontMan, agent: targetName },
        );
      }
      const specialistOutput = normalizeSpecialistOutput(specialistRaw, targetName);
      emit({
        type: "delegation.completed",
        sessionId,
        from: validated.frontMan,
        agent: targetName,
        step: stepsUsed,
      });

      // Stage 3: final front-agent response from validated toolResult data.
      const finalRaw = await callProvider({
        agentName: validated.frontMan,
        stage: "front_agent_final",
        input,
        toolResult: specialistOutput,
      });
      if (extractDelegationRequest(finalRaw) !== null) {
        throw new DelegationError(
          "A second delegation in the same execution exceeds the delegation depth limit.",
          "DELEGATION_DEPTH_EXCEEDED",
          { from: validated.frontMan, agent: targetName },
        );
      }
      if (extractCapabilityCall(finalRaw) !== null) {
        throw new CapabilityError(
          "Capabilities may only be proposed by the front agent before delegation; the post-delegation proposal was rejected.",
          "CAPABILITY_INVALID_PROPOSAL",
          { from: validated.frontMan, agent: targetName },
        );
      }
      return completeResult(
        finalText(finalRaw, validated.frontMan, "front_agent_final"),
        specialistOutput,
        capabilityResults,
      );
    }

    return Object.freeze({
      id: sessionId,
      execute,
      getState() {
        return Object.freeze({
          sessionId,
          closed,
          stepsUsed,
          activeExecutions,
          historyEntries: history.length,
          executionsCompleted,
          executionsFailed,
        });
      },
      close() {
        closed = true;
      },
    });
  }

  function requireCapabilityService() {
    if (capabilityService === null) {
      throw new CapabilityError(
        "No capability service is configured for this runtime. Pass `capabilities` (a registry), `approvals`, or `capabilityFetch` to createRuntime to enable site actions and MCP tools.",
        "CAPABILITY_NOT_CONFIGURED",
      );
    }
    return capabilityService;
  }

  return Object.freeze({
    publication,
    provider,
    policy: Object.freeze({ ...policy }),
    effectiveMaxSteps,
    createSession,
    capabilityService,
    /**
     * Register a website-owned site action. The descriptor fixes the
     * capability id, effect classification, and argument schema before any
     * model proposal exists; the handler is trusted caller code and is
     * never exposed to the model or to capability descriptors.
     */
    registerCapability(descriptor, handler) {
      return requireCapabilityService().registry.registerSiteAction(descriptor, handler);
    },
    /** Public capability discovery listing (no handlers or bindings). */
    listCapabilities() {
      return capabilityService === null ? Object.freeze([]) : capabilityService.listCapabilities();
    },
    /**
     * Register an MCP server. Requires prior explicit user approval
     * identifying the server and its origin/purpose BEFORE any contact;
     * discovered tools are registered but remain unauthorized until the
     * caller approves them (per policy `allowedCapabilities` and/or the
     * approval manager). Returns the approved server summary plus the
     * discovered tool descriptors.
     */
    registerMcpServer(config, options) {
      // Registration timeout defaults to the execution policy timeout (one
      // deadline across approval/initialize/discovery) unless the caller
      // configures timeoutMs directly or via clientOptions.timeoutMs.
      const opts = options ?? {};
      const timeoutMs = opts.timeoutMs ?? opts.clientOptions?.timeoutMs ?? policy.timeoutMs;
      return requireCapabilityService().registerMcpServer(config, { ...opts, timeoutMs });
    },
    /** Close an MCP server session and unregister its tools. */
    closeMcpServer(serverId, options) {
      return requireCapabilityService().closeMcpServer(serverId, options);
    },
  });
}

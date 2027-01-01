// Capability execution service (Phase 6): the single path through which
// model-proposed site actions and MCP tool calls execute.
//
// The service resolves an exact registered capability, enforces the
// caller's allowlist, validates arguments against the registered schema,
// obtains required approvals, and only then dispatches to the trusted
// site handler or the bound MCP client. Rejections before dispatch throw
// CapabilityError with outcome "rejected". Confirmed execution failures
// (read handler throw, MCP tool error) return a failed result the agent
// can react to. A dispatched write/irreversible operation whose outcome
// cannot be confirmed (connection loss, timeout, cancellation, handler
// throw after possible partial effects) throws with outcome "unknown"
// and is never retried here. Only the explicitly proposed (JSON-normalized)
// arguments are ever forwarded — no conversation history, delegation
// payloads, credentials, or private context are attached by this service.
//
// Dispatch settlement: approvals and dispatches are raced against caller
// cancellation and the timeout via settleWithTimeout, so the caller-facing
// operation settles promptly even if a handler ignores its AbortSignal.
// Settlement does NOT claim a signal-ignoring handler stopped running; its
// late result is observed (no unhandled rejection) and discarded.
//
// MCP registration is transactional: the whole discovered tool set is
// pre-validated, and any failure rolls back exactly this attempt's
// registrations (by id) and closes the client, preserving the original
// error.

import { CapabilityError } from "./errors.js";
import { createApprovalManager } from "./approval.js";
import { classifyMcpToolEffect, createCapabilityRegistry } from "./capabilities.js";
import { createMcpClient, validateMcpServerConfig } from "./mcp.js";
import { isPlainObject, validateInputValue, validateParametersSchema } from "./schema.js";

function rejectedResult(entry, code) {
  return Object.freeze({
    capabilityId: entry.id,
    kind: entry.kind,
    effect: entry.effect,
    status: "rejected",
    code,
    result: null,
  });
}

function failedResult(entry, code, result = null) {
  return Object.freeze({
    capabilityId: entry.id,
    kind: entry.kind,
    effect: entry.effect,
    status: "failed",
    code,
    result,
  });
}

function succeededResult(entry, result, code = "OK") {
  return Object.freeze({
    capabilityId: entry.id,
    kind: entry.kind,
    effect: entry.effect,
    status: "succeeded",
    code,
    result,
  });
}

function jsonClone(value) {
  if (value === undefined) return null;
  const text = JSON.stringify(value);
  if (text === undefined) throw new Error("value is not JSON-serializable");
  return JSON.parse(text);
}

/**
 * Settle an operation against caller cancellation and a timeout.
 *
 * The returned promise ALWAYS settles promptly: on timeout or cancellation
 * it resolves with a discriminated outcome even if the underlying operation
 * ignores its AbortSignal and never settles. Handlers are attached to the
 * operation promise immediately, so a late completion/rejection is observed
 * (never an unhandled rejection) and can never overwrite the settled
 * outcome. The operation receives a combined signal (caller cancellation
 * linked in, aborted on timeout); an already-aborted caller signal settles
 * as cancelled WITHOUT invoking the operation.
 *
 * Settling the caller-facing operation does NOT claim the underlying
 * handler stopped: a signal-ignoring handler may keep running in the
 * background; its late result is discarded here. Timers/listeners are
 * always cleaned up on settlement.
 *
 * Outcomes: {kind:"fulfilled",value} | {kind:"rejected",error} |
 * {kind:"timeout"} | {kind:"cancelled",error}
 */
function settleWithTimeout(operationFactory, { signal, timeoutMs } = {}) {
  return new Promise((resolveSettled) => {
    let settled = false;
    let timer = null;
    const controller = new AbortController();

    function cleanup() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener?.("abort", onCallerAbort);
    }
    function finish(outcome) {
      if (settled) return;
      settled = true;
      cleanup();
      resolveSettled(outcome);
    }
    function onCallerAbort() {
      controller.abort();
      finish({ kind: "cancelled", error: signal?.reason ?? new Error("Aborted") });
    }

    if (signal?.aborted) {
      finish({ kind: "cancelled", error: signal.reason ?? new Error("Aborted") });
      return;
    }
    signal?.addEventListener?.("abort", onCallerAbort, { once: true });
    if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs)) {
      // A non-positive budget still invokes the operation (so e.g. a
      // best-effort close marks local state closed) but settles as timeout
      // on the next tick, before any asynchronous completion can win.
      timer = setTimeout(() => {
        timer = null;
        controller.abort();
        finish({ kind: "timeout" });
      }, Math.max(timeoutMs, 0));
    }

    let operation;
    try {
      operation = Promise.resolve(operationFactory(controller.signal));
    } catch (error) {
      finish({ kind: "rejected", error });
      return;
    }
    operation.then(
      (value) => finish({ kind: "fulfilled", value }),
      (error) => finish({ kind: "rejected", error }),
    );
  });
}

/** Bound for best-effort close cleanup when no registration deadline applies. */
const CLEANUP_CLOSE_TIMEOUT_MS = 10_000;

/**
 * Create the capability service binding a registry to approvals and MCP.
 *
 * @param {object} [options]
 * @param {object} [options.registry] createCapabilityRegistry() result.
 * @param {object} [options.approvals] createApprovalManager() result.
 * @param {Function} [options.fetchFn] Default fetch for MCP clients.
 */
export function createCapabilityService(options = {}) {
  const registry = options.registry ?? createCapabilityRegistry();
  const approvals = options.approvals ?? createApprovalManager({});
  const clients = new Map();
  const pendingRegistrations = new Set();

  /**
   * Register an MCP server transactionally:
   * config validation → in-flight/duplicate guard → server approval (raced
   * against caller cancellation; before ANY network contact) → initialize →
   * validated/paginated discovery → pre-validate the ENTIRE tool set
   * (intra-set duplicates + conflicts with existing registrations) →
   * register all tools. If anything fails after client creation, every
   * registration created by THIS attempt is removed by exact id (pre-existing
   * capabilities and other servers are untouched), the client is closed
   * best-effort, and the ORIGINAL error is rethrown — cleanup failures never
   * mask it.
   */
  async function registerMcpServer(config, { signal, timeoutMs, clientOptions = {} } = {}) {
    const server = validateMcpServerConfig(config);
    if (clients.has(server.id) || pendingRegistrations.has(server.id)) {
      throw new CapabilityError(
        `MCP server "${server.id}" is already registered or being registered; close it before registering again.`,
        "CAPABILITY_DUPLICATE",
        { serverId: server.id, outcome: "failed" },
      );
    }
    // One registration deadline covers approval, initialize/probe, and
    // discovery (incl. pagination). Each stage is raced via
    // settleWithTimeout with the remaining budget, so a hanging approver,
    // fetch, or response body settles promptly as a distinguishable
    // timeout; caller cancellation settles as cancellation instead.
    const requestedTimeout =
      typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : typeof clientOptions.timeoutMs === "number" &&
            Number.isFinite(clientOptions.timeoutMs) &&
            clientOptions.timeoutMs > 0
          ? clientOptions.timeoutMs
          : undefined;
    const deadlineAt = requestedTimeout === undefined ? null : Date.now() + requestedTimeout;
    const remainingMs = () => (deadlineAt === null ? undefined : Math.max(deadlineAt - Date.now(), 0));
    const registrationTimeout = (stage) =>
      new CapabilityError(
        `MCP registration timed out during ${stage}; no tools from this attempt remain registered.`,
        "CAPABILITY_TIMEOUT",
        { outcome: "timeout", stage, serverId: server.id },
      );
    const settleStage = async (stage, factory) => {
      const outcome = await settleWithTimeout(factory, { signal, timeoutMs: remainingMs() });
      if (outcome.kind === "cancelled") throw outcome.error;
      if (outcome.kind === "timeout") throw registrationTimeout(stage);
      if (outcome.kind === "rejected") throw outcome.error;
      return outcome.value;
    };

    pendingRegistrations.add(server.id);
    let client = null;
    const registeredIds = [];
    try {
      const approval = await settleStage("approval", () =>
        approvals.requestMcpServerApproval(server),
      );
      if (!approval.approved) {
        throw new CapabilityError(
          "User approval for MCP server contact was not granted; no connection was attempted.",
          "CAPABILITY_APPROVAL_DENIED",
          { outcome: "rejected" },
        );
      }
      client = createMcpClient({
        server: config,
        fetchFn: clientOptions.fetchFn ?? options.fetchFn,
        credentialProvider: clientOptions.credentialProvider,
        protocolVersion: clientOptions.protocolVersion,
        maxResponseBytes: clientOptions.maxResponseBytes,
      });
      await settleStage("initialize", (stageSignal) => client.initialize({ signal: stageSignal }));
      const tools = await settleStage("discovery", (stageSignal) =>
        client.listTools({ signal: stageSignal }),
      );

      // Pre-validate the whole discovered set before registering anything.
      const planned = tools.map((tool) => ({
        id: `mcp:${server.id}:${tool.name}`,
        name: tool.name,
        description: tool.description !== "" ? tool.description : tool.name,
        effect: classifyMcpToolEffect(tool.annotations),
        inputSchema: tool.inputSchema,
      }));
      const seen = new Set();
      for (const descriptor of planned) {
        if (seen.has(descriptor.id)) {
          throw new CapabilityError(
            `MCP server returned a duplicate tool id "${descriptor.id}".`,
            "CAPABILITY_INVALID_DESCRIPTOR",
            { serverId: server.id, outcome: "failed" },
          );
        }
        seen.add(descriptor.id);
        if (registry.has(descriptor.id)) {
          throw new CapabilityError(
            `Capability id "${descriptor.id}" already exists; MCP registration aborted before registering any tool.`,
            "CAPABILITY_DUPLICATE",
            { capabilityId: descriptor.id, serverId: server.id, outcome: "failed" },
          );
        }
      }

      const registered = [];
      for (const descriptor of planned) {
        registered.push(
          registry.registerMcpTool(descriptor, {
            client,
            toolName: descriptor.name,
            serverId: server.id,
            origin: server.origin,
          }),
        );
        registeredIds.push(descriptor.id);
      }
      clients.set(server.id, client);
      return Object.freeze(registered);
    } catch (error) {
      // Transactional rollback: remove ONLY this attempt's registrations.
      for (const id of registeredIds) {
        try {
          registry.remove(id);
        } catch {
          // Cleanup is best-effort and must never mask the original error.
        }
      }
      if (client !== null) {
        // Raced cleanup: a hanging close (e.g. DELETE to an unresponsive
        // server) must not delay or mask the original failure. The
        // client's local closed state is set synchronously by close(), so
        // racing settlement away never leaves a half-open client usable.
        await settleWithTimeout((closeSignal) => client.close({ signal: closeSignal }), {
          signal,
          timeoutMs: deadlineAt === null ? CLEANUP_CLOSE_TIMEOUT_MS : remainingMs(),
        }).catch(() => {});
      }
      throw error;
    } finally {
      pendingRegistrations.delete(server.id);
    }
  }

  async function closeMcpServer(serverId, { signal, timeoutMs } = {}) {
    const client = clients.get(serverId);
    if (client === undefined) return;
    clients.delete(serverId);
    registry.unregisterMcpServer(serverId);
    // Raced close: unresponsive servers cannot hang shutdown. Timeout here
    // is benign (local state is already closed/unregistered); caller
    // cancellation still propagates as cancellation.
    const cleanupTimeoutMs =
      typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : CLEANUP_CLOSE_TIMEOUT_MS;
    const outcome = await settleWithTimeout((closeSignal) => client.close({ signal: closeSignal }), {
      signal,
      timeoutMs: cleanupTimeoutMs,
    });
    if (outcome.kind === "cancelled") throw outcome.error;
  }

  async function executeCapability(proposal, context = {}) {
    const { signal, allowedCapabilities, onExecutionStarted, timeoutMs, maxResultChars } = context;
    const resultLimit =
      Number.isInteger(maxResultChars) && maxResultChars > 0 ? maxResultChars : 100_000;
    const id = proposal?.id;
    const args = proposal?.input;
    if (typeof id !== "string" || id.trim() === "") {
      throw new CapabilityError(
        "Capability proposal must name a registered capability id.",
        "CAPABILITY_INVALID_PROPOSAL",
        { outcome: "rejected" },
      );
    }
    const resolved = registry.resolveForExecution(id);
    if (resolved === undefined) {
      throw new CapabilityError(
        `Unknown capability "${id}".`,
        "CAPABILITY_UNKNOWN",
        { capabilityId: id, outcome: "rejected" },
      );
    }
    const { entry, handler, binding } = resolved;
    if (
      allowedCapabilities !== undefined &&
      (!Array.isArray(allowedCapabilities) || !allowedCapabilities.includes(id))
    ) {
      throw new CapabilityError(
        `Capability "${id}" is not authorized by the caller policy.`,
        "CAPABILITY_UNAUTHORIZED",
        { capabilityId: id, effect: entry.effect, outcome: "rejected" },
      );
    }
    if (!isPlainObject(args)) {
      throw new CapabilityError(
        "Capability arguments must be an object matching the registered schema.",
        "CAPABILITY_INVALID_ARGUMENTS",
        { capabilityId: id, effect: entry.effect, outcome: "rejected" },
      );
    }
    const parameters = validateParametersSchema(entry.inputSchema, `${id} inputSchema`);
    try {
      validateInputValue(args, parameters);
      for (const name of parameters.required) {
        if (typeof args[name] === "string" && args[name].trim() === "") {
          throw new Error(name);
        }
      }
    } catch (cause) {
      throw new CapabilityError(
        "Capability arguments do not match the registered schema.",
        "CAPABILITY_INVALID_ARGUMENTS",
        { capabilityId: id, effect: entry.effect, outcome: "rejected", cause },
      );
    }

    // JSON-normalize arguments after validation: approval, handlers, and
    // MCP calls all receive this isolated copy (never the caller's object),
    // and non-serializable values (e.g. circular data smuggled through an
    // untyped object property) are rejected deterministically.
    let normalizedArgs;
    try {
      normalizedArgs = jsonClone(args);
    } catch (cause) {
      throw new CapabilityError(
        "Capability arguments must be JSON-serializable data.",
        "CAPABILITY_INVALID_ARGUMENTS",
        { capabilityId: id, effect: entry.effect, outcome: "rejected", cause },
      );
    }

    // Approval is raced against caller cancellation and the dispatch
    // timeout: a hung approver must not hang execution. Nothing has been
    // dispatched yet, so an approval timeout/cancellation is a confirmed
    // non-execution (never "unknown").
    const approvalOutcome = await settleWithTimeout(
      () =>
        entry.kind === "mcp"
          ? approvals.requestMcpToolApproval(entry, normalizedArgs)
          : approvals.requestSiteActionApproval(entry, normalizedArgs),
      { signal, timeoutMs },
    );
    if (approvalOutcome.kind === "cancelled") throw approvalOutcome.error;
    if (approvalOutcome.kind === "timeout") {
      throw new CapabilityError(
        "Capability approval did not complete within the timeout; nothing was executed.",
        "CAPABILITY_TIMEOUT",
        { capabilityId: id, effect: entry.effect, outcome: "timeout" },
      );
    }
    if (approvalOutcome.kind === "rejected") throw approvalOutcome.error;
    const approval = approvalOutcome.value;
    if (!approval.approved) {
      return rejectedResult(entry, approval.code);
    }

    onExecutionStarted?.(entry);

    const unknownOutcome = (cause) =>
      new CapabilityError(
        "Capability operation may have been dispatched but its outcome could not be confirmed; it was not retried.",
        "CAPABILITY_OUTCOME_UNKNOWN",
        { capabilityId: entry.id, effect: entry.effect, outcome: "unknown", cause },
      );

    // A successful dispatch whose payload cannot be cloned or exceeds the
    // result bound reports success with a null result and an explicit code:
    // the operation outcome is known, only its payload is unusable.
    function boundedSuccess(value) {
      let cloned;
      try {
        cloned = jsonClone(value);
      } catch {
        return succeededResult(entry, null, "CAPABILITY_RESULT_INVALID");
      }
      if (JSON.stringify(cloned).length > resultLimit) {
        return succeededResult(entry, null, "CAPABILITY_RESULT_TOO_LARGE");
      }
      return succeededResult(entry, cloned);
    }

    function boundedPayload(value) {
      try {
        const cloned = jsonClone(value);
        return JSON.stringify(cloned).length > resultLimit ? null : cloned;
      } catch {
        return null;
      }
    }

    // Dispatch settlement: the caller-facing operation settles at timeout/
    // cancellation even if the handler (or MCP client) ignores its signal
    // and never settles. The trusted handler receives the combined dispatch
    // signal; settling here does not claim a signal-ignoring handler
    // stopped — its late result is discarded (observed, never unhandled).
    const dispatched = await settleWithTimeout(
      (dispatchSignal) =>
        entry.kind === "site_action"
          ? handler(Object.freeze({ ...normalizedArgs }), {
              signal: dispatchSignal,
              capabilityId: entry.id,
              effect: entry.effect,
              kind: entry.kind,
            })
          : // MCP tool dispatch through the bound client (never a fresh
            // connection to a model/peer-supplied endpoint).
            binding.client.callTool(binding.toolName, normalizedArgs, {
              signal: dispatchSignal,
            }),
      { signal, timeoutMs },
    );

    if (dispatched.kind === "cancelled") {
      // A cancelled READ reports cancellation; a dispatched write/
      // irreversible may already have taken effect, so it is "unknown".
      if (entry.effect === "read") throw dispatched.error;
      throw unknownOutcome(dispatched.error);
    }
    if (dispatched.kind === "timeout") {
      if (entry.effect === "read") return failedResult(entry, "CAPABILITY_TIMEOUT");
      throw unknownOutcome(new Error("Capability dispatch timed out; outcome unconfirmed."));
    }
    if (dispatched.kind === "rejected") {
      const cause = dispatched.error;
      if (signal?.aborted) {
        if (entry.effect === "read") throw cause;
        throw unknownOutcome(cause);
      }
      if (entry.kind === "mcp" && cause?.code === "MCP_CONNECTION_FAILED") {
        if (entry.effect === "read") {
          return failedResult(entry, "CAPABILITY_CONNECTION_FAILED");
        }
        throw unknownOutcome(cause);
      }
      if (entry.kind === "mcp" && cause?.code === "MCP_INPUT_REQUIRED") {
        // 2026-07-28 MRTR: server needs round-trip input this runtime does
        // not provide; the call was not completed nor resubmitted.
        if (entry.effect === "read") {
          return failedResult(entry, "MCP_INPUT_REQUIRED");
        }
        throw unknownOutcome(cause);
      }
      if (entry.kind === "site_action") {
        if (entry.effect === "read") {
          return failedResult(entry, "CAPABILITY_HANDLER_FAILED");
        }
        // A write/irreversible handler that throws may already have
        // produced partial effects; its outcome is unconfirmed, so it is
        // reported unknown and never retried. Handlers should return a
        // structured failure instead of throwing for expected errors.
        throw unknownOutcome(cause);
      }
      return failedResult(entry, cause?.code ?? "CAPABILITY_EXECUTION_FAILED");
    }

    const value = dispatched.value;
    if (entry.kind === "site_action") {
      return boundedSuccess(value);
    }
    const normalized = {
      content: value.content ?? [],
      structuredContent: value.structuredContent ?? null,
    };
    if (value.isError === true) {
      return failedResult(entry, "MCP_TOOL_ERROR", boundedPayload(normalized));
    }
    return boundedSuccess(normalized);
  }

  return Object.freeze({
    registry,
    approvals,
    registerMcpServer,
    closeMcpServer,
    listCapabilities: () => registry.list(),
    getCapability: (id) => registry.get(id),
    executeCapability,
  });
}

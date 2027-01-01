// Error types for the VYRA browser runtime.
//
// Every error carries a stable machine-readable `code`. Error messages name
// fields and artifacts only; they never echo caller input values, network
// instructions, or provider response content.

export class VyraRuntimeError extends Error {
  /**
   * @param {string} code Stable machine-readable error code.
   * @param {string} message Human-readable description (no sensitive values).
   * @param {object} [options]
   * @param {unknown} [options.cause] Underlying error, when available.
   */
  constructor(code, message, options = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    // Accurate operation outcome: "succeeded" | "failed" | "cancelled" |
    // "timeout" | "unknown". "unknown" means an operation may have taken
    // effect remotely but its result could not be confirmed; such
    // operations are never automatically repeated by this runtime.
    if (options.outcome !== undefined) {
      this.outcome = options.outcome;
    }
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

/** A publication artifact (manifest, network, links) is missing or invalid. */
export class PublicationError extends VyraRuntimeError {
  constructor(message, code = "PUBLICATION_INVALID", options = {}) {
    super(code, message, options);
    if (options.status !== undefined) this.status = options.status;
    if (options.url !== undefined) this.url = options.url;
  }
}

/** A loaded network definition failed structural validation. */
export class NetworkValidationError extends VyraRuntimeError {
  constructor(message, options = {}) {
    super("NETWORK_INVALID", message, options);
    if (options.field !== undefined) this.field = options.field;
  }
}

/** Caller or session input failed validation against an agent schema. */
export class InputValidationError extends VyraRuntimeError {
  constructor(message, options = {}) {
    super("INPUT_INVALID", message, options);
    if (options.field !== undefined) this.field = options.field;
  }
}

/** The supplied inference provider failed or returned malformed output. */
export class ProviderError extends VyraRuntimeError {
  constructor(message, code = "PROVIDER_ERROR", options = {}) {
    super(code, message, options);
    if (options.status !== undefined) this.status = options.status;
    if (options.stage !== undefined) this.stage = options.stage;
  }
}

/** Execution could not proceed, exceeded a limit, or was cancelled. */
export class ExecutionError extends VyraRuntimeError {
  constructor(message, code = "EXECUTION_FAILED", options = {}) {
    super(code, message, options);
  }
}

/** Delegation was unauthorized, malformed, recursive, or its output invalid. */
export class DelegationError extends VyraRuntimeError {
  constructor(message, code = "DELEGATION_INVALID_INPUT", options = {}) {
    super(code, message, options);
    if (options.agent !== undefined) this.agent = options.agent;
    if (options.from !== undefined) this.from = options.from;
    if (options.field !== undefined) this.field = options.field;
  }
}

/** A capability (site action or MCP tool) was invalid, unauthorized, or failed. */
export class CapabilityError extends VyraRuntimeError {
  constructor(message, code = "CAPABILITY_FAILED", options = {}) {
    super(code, message, options);
    if (options.capabilityId !== undefined) this.capabilityId = options.capabilityId;
    if (options.effect !== undefined) this.effect = options.effect;
    if (options.serverId !== undefined) this.serverId = options.serverId;
    // Lifecycle stage identifier (e.g. MCP registration phase); content-free.
    if (options.stage !== undefined) this.stage = options.stage;
  }
}

/** An MCP client operation failed (configuration, protocol, or transport). */
export class McpError extends CapabilityError {
  constructor(message, code = "MCP_ERROR", options = {}) {
    super(message, code, options);
    this.name = "McpError";
    if (options.status !== undefined) this.status = options.status;
    if (options.serverId !== undefined) this.serverId = options.serverId;
  }
}

/**
 * A peer-network operation failed (reference resolution, consent, retrieval,
 * origin policy, or peer protocol). Messages name origins/networks only;
 * they never echo peer artifact contents, caller input, or credentials.
 * `options.origin` is the peer origin involved, when established.
 */
export class PeerError extends VyraRuntimeError {
  constructor(message, code = "PEER_ERROR", options = {}) {
    super(code, message, options);
    if (options.origin !== undefined) this.origin = options.origin;
    if (options.stage !== undefined) this.stage = options.stage;
  }
}

/**
 * A Phase 8 consent decision denied a protected operation (no approver,
 * denial, approver failure, timeout, or cancellation). Messages name the
 * consent type only; they never echo private content. `options.reason`
 * carries the precise decision code (e.g. "CONSENT_TIMEOUT").
 */
export class ConsentError extends VyraRuntimeError {
  constructor(message, code = "CONSENT_DENIED", options = {}) {
    super(code, message, options);
    if (options.consentType !== undefined) this.consentType = options.consentType;
    if (options.reason !== undefined) this.reason = options.reason;
  }
}

/** The caller aborted execution through an AbortSignal. */
export class CancelledError extends ExecutionError {
  constructor(message = "Execution was cancelled by the caller.", options = {}) {
    super(message, "EXECUTION_CANCELLED", options);
    this.name = "CancelledError";
  }
}

/** @param {unknown} cause @returns {boolean} */
export function isAbortError(cause) {
  return (
    cause !== null &&
    typeof cause === "object" &&
    ("name" in cause && cause.name === "AbortError" ||
      "code" in cause && cause.code === 20)
  );
}

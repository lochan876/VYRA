// General user-consent engine for protected operations (Phase 8).
//
// Phase 6 (`approval.js`) gates capability execution and Phase 7 (`peer.js`)
// gates peer contact. This module generalizes the same fail-closed,
// approver-callback model to the remaining protected interactions:
//
//   - "model_download":       first-load browser-local model download
//                             (network contact; inference itself is local)
//   - "private_inference":    inference over private caller-supplied input
//   - "document_processing":  processing of a private medical document
//                             (browser-side gate before upload/processing)
//
// An approver callback supplied by the calling site (e.g. a UI prompt)
// decides each protected interaction:
//
//   approver(context) -> boolean | { approved: true } | { granted: true }
//                        | Promise<...>
//
// Everything else (false, other objects, undefined) is a denial. Rules:
//
// - No approver configured: denied (CONSENT_NOT_AVAILABLE).
// - Approver throws or rejects: denied (CONSENT_FAILED).
// - Approver does not settle within the timeout: denied (CONSENT_TIMEOUT);
//   a late approver result is discarded and never grants retroactively.
// - Caller AbortSignal fires: the wait ends immediately (CONSENT_CANCELLED)
//   and the protected operation must not start.
// - Decisions are per-operation and are NOT cached by default. The single
//   exception is model-download consent, which a caller may explicitly opt
//   to remember per model id for this manager instance only
//   (`rememberModelDownload: true`); it is never persisted.
// - Consent contexts are privacy-safe by construction: only whitelisted
//   metadata fields survive sanitization (type, purpose, destination,
//   modelId, documentId, mimeType, sizeBytes, agentName, stage, inputKind).
//   Raw report text, patient context, credentials, and history can never
//   reach the approver through this manager, whatever the caller passes in.
//
// This module never weakens Phase 6/7 approval semantics: those paths keep
// their own managers and rules. Consent decisions here are returned as
// plain `{ granted, code }` objects; `runWithConsent` converts a denial
// into a ConsentError for callers that prefer exception flow.

import { ConsentError } from "./errors.js";

/** Stable decision codes returned by every consent request. */
export const CONSENT_DECISION_CODES = Object.freeze({
  GRANTED: "CONSENT_GRANTED",
  REMEMBERED: "CONSENT_REMEMBERED",
  DENIED: "CONSENT_DENIED",
  NOT_AVAILABLE: "CONSENT_NOT_AVAILABLE",
  FAILED: "CONSENT_FAILED",
  TIMEOUT: "CONSENT_TIMEOUT",
  CANCELLED: "CONSENT_CANCELLED",
});

const MAX_CONTEXT_STRING_LENGTH = 256;
const CONTEXT_STRING_FIELDS = Object.freeze([
  "type",
  "purpose",
  "destination",
  "modelId",
  "documentId",
  "mimeType",
  "agentName",
  "stage",
  "inputKind",
]);

/**
 * Reduce a caller-supplied consent context to whitelisted metadata only.
 * Any other field (raw text, credentials, history, …) is dropped, never
 * forwarded to the approver. Strings are length-capped; `sizeBytes` must
 * be a finite non-negative number to survive.
 *
 * @param {object} raw
 * @returns {Readonly<object>} frozen sanitized context with a valid `type`
 */
function sanitizeContext(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("Consent context must be an object.");
  }
  const sanitized = {};
  for (const field of CONTEXT_STRING_FIELDS) {
    const value = raw[field];
    if (typeof value === "string" && value.trim() !== "") {
      sanitized[field] = value.trim().slice(0, MAX_CONTEXT_STRING_LENGTH);
    }
  }
  if (
    typeof raw.sizeBytes === "number" &&
    Number.isFinite(raw.sizeBytes) &&
    raw.sizeBytes >= 0
  ) {
    sanitized.sizeBytes = raw.sizeBytes;
  }
  if (typeof sanitized.type !== "string" || sanitized.type === "") {
    throw new TypeError("Consent context requires a non-empty string `type`.");
  }
  return Object.freeze(sanitized);
}

function validateTimeoutMs(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${label} must be a positive finite number of milliseconds.`);
  }
  return value;
}

function decisionGranted(decision) {
  if (decision === true) return true;
  if (decision !== null && typeof decision === "object") {
    return decision.approved === true || decision.granted === true;
  }
  return false;
}

/**
 * Race the approver against cancellation/timeout. The first settlement
 * wins; late approver results are discarded (late rejections are observed
 * so they can never surface as unhandled rejections).
 */
function raceApprover(approverPromise, signal, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let onAbort = null;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    approverPromise.then(
      (value) => finish({ kind: "decision", value }),
      () => finish({ kind: "error" }),
    );
    if (signal) {
      onAbort = () => finish({ kind: "cancelled" });
      if (signal.aborted) {
        finish({ kind: "cancelled" });
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    if (timeoutMs !== null) {
      timer = setTimeout(() => finish({ kind: "timeout" }), timeoutMs);
    }
  });
}

/**
 * Create a general consent manager (Phase 8).
 *
 * @param {object} [options]
 * @param {Function} [options.approver] Caller decision callback:
 *   `(context) => boolean | {approved} | {granted} | Promise<...>`.
 *   Without an approver every protected operation is denied.
 * @param {number} [options.timeoutMs] Default approver wait bound.
 *   `null`/omitted means no internal timeout (caller signal still applies).
 * @param {boolean} [options.rememberModelDownload] When true, a granted
 *   `model_download` consent is remembered for that model id within this
 *   manager instance only. Default false (ask every time).
 * @returns {object} frozen consent manager
 */
export function createConsentManager(options = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Consent manager options must be an object.");
  }
  const approver = options.approver;
  if (approver !== undefined && typeof approver !== "function") {
    throw new TypeError("Consent manager approver must be a function.");
  }
  const defaultTimeoutMs = validateTimeoutMs(options.timeoutMs, "Consent timeoutMs");
  const rememberModelDownload = options.rememberModelDownload === true;
  const rememberedModelIds = new Set();

  async function ask(context, requestOptions) {
    const { signal, timeoutMs } = requestOptions ?? {};
    validateTimeoutMs(timeoutMs, "Consent request timeoutMs");

    if (
      context.type === "model_download" &&
      rememberModelDownload &&
      typeof context.modelId === "string" &&
      rememberedModelIds.has(context.modelId)
    ) {
      return { granted: true, code: CONSENT_DECISION_CODES.REMEMBERED };
    }
    if (typeof approver !== "function") {
      return { granted: false, code: CONSENT_DECISION_CODES.NOT_AVAILABLE };
    }
    if (signal && signal.aborted) {
      return { granted: false, code: CONSENT_DECISION_CODES.CANCELLED };
    }

    let approverPromise;
    try {
      approverPromise = Promise.resolve(approver(Object.freeze({ ...context })));
    } catch {
      return { granted: false, code: CONSENT_DECISION_CODES.FAILED };
    }

    const effectiveTimeoutMs = timeoutMs === undefined ? defaultTimeoutMs : timeoutMs;
    const outcome = await raceApprover(approverPromise, signal, effectiveTimeoutMs);

    if (outcome.kind === "cancelled") {
      return { granted: false, code: CONSENT_DECISION_CODES.CANCELLED };
    }
    if (outcome.kind === "timeout") {
      return { granted: false, code: CONSENT_DECISION_CODES.TIMEOUT };
    }
    if (outcome.kind === "error") {
      return { granted: false, code: CONSENT_DECISION_CODES.FAILED };
    }
    if (!decisionGranted(outcome.value)) {
      return { granted: false, code: CONSENT_DECISION_CODES.DENIED };
    }
    if (
      rememberModelDownload &&
      context.type === "model_download" &&
      typeof context.modelId === "string"
    ) {
      rememberedModelIds.add(context.modelId);
    }
    return { granted: true, code: CONSENT_DECISION_CODES.GRANTED };
  }

  /**
   * Request consent for a protected operation.
   *
   * @param {object} rawContext Caller context; sanitized to whitelisted
   *   metadata before the approver sees it. Requires a non-empty `type`.
   * @param {object} [requestOptions]
   * @param {AbortSignal} [requestOptions.signal] Caller cancellation.
   * @param {number|null} [requestOptions.timeoutMs] Approver wait bound
   *   (overrides the manager default; `null` disables the internal timeout).
   * @returns {Promise<{granted: boolean, code: string}>}
   */
  async function requestConsent(rawContext, requestOptions = {}) {
    return ask(sanitizeContext(rawContext), requestOptions);
  }

  /**
   * Request consent for a first-load browser-local model download.
   * The context identifies the model only; no private content is involved.
   */
  async function requestModelDownloadConsent(meta = {}, requestOptions = {}) {
    if (typeof meta?.modelId !== "string" || meta.modelId.trim() === "") {
      throw new TypeError("Model-download consent requires a non-empty modelId.");
    }
    return requestConsent(
      { type: "model_download", modelId: meta.modelId, purpose: meta.purpose },
      requestOptions,
    );
  }

  /**
   * Request consent before inference over private caller-supplied input.
   * The context carries agent/stage/input-kind metadata only — never the
   * input content itself.
   */
  async function requestPrivateInferenceConsent(meta = {}, requestOptions = {}) {
    return requestConsent(
      {
        type: "private_inference",
        agentName: meta.agentName,
        stage: meta.stage,
        inputKind: meta.inputKind,
        purpose: meta.purpose,
      },
      requestOptions,
    );
  }

  /**
   * Request consent before private medical-document processing (e.g.
   * browser-side, before any upload). Metadata only; never file content.
   */
  async function requestDocumentProcessingConsent(meta = {}, requestOptions = {}) {
    return requestConsent(
      {
        type: "document_processing",
        documentId: meta.documentId,
        mimeType: meta.mimeType,
        sizeBytes: meta.sizeBytes,
        purpose: meta.purpose,
      },
      requestOptions,
    );
  }

  /**
   * Run `operation` only if consent is granted; otherwise throw a
   * ConsentError carrying the precise decision code. The operation
   * receives the granted decision (`{ granted: true, code }`).
   */
  async function runWithConsent(rawContext, requestOptions, operation) {
    if (typeof operation !== "function") {
      throw new TypeError("runWithConsent requires an operation function.");
    }
    const context = sanitizeContext(rawContext);
    const decision = await ask(context, requestOptions);
    if (!decision.granted) {
      throw new ConsentError(
        `Consent was not granted for protected operation "${context.type}".`,
        decision.code,
        { consentType: context.type, reason: decision.code },
      );
    }
    return operation(decision);
  }

  return Object.freeze({
    requestConsent,
    requestModelDownloadConsent,
    requestPrivateInferenceConsent,
    requestDocumentProcessingConsent,
    runWithConsent,
    /** Model ids with remembered download consent in this instance. */
    rememberedModels() {
      return Object.freeze([...rememberedModelIds]);
    },
  });
}

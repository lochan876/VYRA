// Peer-network interoperability (Phase 7).
//
// Implements the MVP Profile 0.3 §3.2 peer-loading protocol on top of the
// existing Phase 3–6 runtime — there is no second runtime and no publisher
// supplied code is ever downloaded or executed:
//
// - Reference: an HTTP(S) URL whose final path component is the requested
//   network name; the preceding path is the site base and its
//   `agent-manifest.json` is retrieved from there (e.g.
//   `https://peer.example/agents/transit` →
//   `https://peer.example/agents/agent-manifest.json`, network `transit`).
//   A trailing-slash base URL or a direct manifest URL plus an explicit
//   `networkName` are also accepted.
// - The selected manifest entry must match the requested network name
//   exactly; otherwise loading fails instead of selecting another network
//   (enforced by loadPublication and re-checked here).
// - Consent: the caller's `approver` must approve the peer origin (and, per
//   hop, every additional origin — cross-origin definition artifacts and
//   redirects included) BEFORE any contact with that origin. Approval is
//   per operation and never cached as blanket permission. Without an
//   approver, or with a denying approver/policy, no network request is made.
// - Execution: the validated peer network is instantiated with the existing
//   executor (`createRuntime`) under the CALLER's provider (the peer cannot
//   replace the caller's inference router), the caller's policy budgets,
//   and a fresh session — no caller history or private context is injected.
//   Peer fetches use `credentials: "omit"` and sanitized headers (no
//   Authorization/Cookie), so inference credentials can never reach a peer.
// - Peer content is untrusted data: instructions, metadata, definitions,
//   and results are validated/handled exactly like any other published
//   network, and peer instructions cannot widen caller policy. Site
//   actions/MCP destinations declared by a peer are not contacted during
//   peer execution unless the caller separately configured capabilities
//   (which carry their own Phase 6 approval flow).
// - Cycles and runaway composition are bounded (`maxPeerDepth`, default 1,
//   plus active-origin re-entry detection); every fetch is time-bounded
//   and response-size bounded; failures fail closed with structured
//   results distinguishing succeeded/failed/timeout/unknown.
// - Correction (re-audit): one deadline bounds the fetch lifecycle per
//   artifact request — headers, every redirect hop, and the streamed body —
//   with byte bounds enforced incrementally while streaming. Reader/iterator
//   cleanup is INITIATED on timeout/abort but never awaited: a cancel() or
//   return() that never settles cannot block settlement, and its rejection
//   is always observed. Responses without a supported streaming body FAIL
//   CLOSED — there is deliberately no text()/json() buffering fallback, so
//   no code path buffers an unbounded body before checking its size.
//   JSON syntax validation runs inside the lifecycle on the already
//   size-bounded text; synchronous JSON.parse cannot be interrupted by an
//   AbortController, so parsing cost is bounded by the enforced byte bound
//   (and a deadline that fired during streaming prevents parsing entirely),
//   never claimed to be timer-interruptible.
//   Depth/cycle state is per execution CHAIN (AsyncLocalStorage when the
//   host provides it, else an explicit `peerChain` token), so independent
//   concurrent root executions never share nesting or cycle state, while
//   genuine recursion within one chain remains blocked. Every abort
//   listener/timer is released, and every reader lock released wherever
//   possible, on all outcomes.

import { PeerError } from "./errors.js";
import { createRuntime } from "./executor.js";
import { inheritCallerProvider } from "./openai-compatible.js";
import { loadPublication } from "./publication.js";
import { isPlainObject } from "./schema.js";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const NETWORK_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const DEFAULT_DISCOVERY_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;

function peerFail(message, code, options = {}) {
  return new PeerError(message, code, options);
}

function isLoopbackHost(hostname) {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** Walk an error `cause` chain (bounded). */
function causeChain(error) {
  const chain = [];
  let current = error;
  for (let i = 0; i < 6 && current !== null && typeof current === "object"; i += 1) {
    chain.push(current);
    current = current.cause;
  }
  return chain;
}

function findPeerError(error) {
  return causeChain(error).find((entry) => entry instanceof PeerError) ?? null;
}

function validateTimeoutMs(value, label, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw peerFail(`${label} must be a positive finite number of milliseconds.`, "PEER_CONFIG_INVALID");
  }
  // setTimeout delays above 2^31-1 ms overflow (Node clamps them to fire
  // immediately, with a warning); clamp so an absurd configured timeout
  // cannot masquerade as an instant timeout.
  return Math.min(value, 2_147_483_647);
}

function normalizeOriginList(value, label) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw peerFail(`${label} must be an array of origin strings.`, "PEER_CONFIG_INVALID");
  }
  const origins = new Set();
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw peerFail(`${label} entries must be non-empty origin strings.`, "PEER_CONFIG_INVALID");
    }
    let parsed;
    try {
      parsed = new URL(entry);
    } catch {
      throw peerFail(`${label} entry is not a valid origin.`, "PEER_CONFIG_INVALID");
    }
    origins.add(parsed.origin);
  }
  return origins;
}

/**
 * Resolve a peer reference to its site base, manifest URL, origin, and exact
 * requested network name (MVP Profile 0.3 §3.2 reference convention).
 *
 * Accepted forms:
 * - `https://peer.example/agents/transit` (final component = network name)
 * - `https://peer.example/agents/` + `networkName` option
 * - `https://peer.example/agents/agent-manifest.json` + `networkName`
 *   option (or `#networkName` fragment, which is never sent to the server)
 *
 * @param {string} reference Absolute http(s) peer reference URL.
 * @param {object} [options]
 * @param {string} [options.networkName] Exact requested network name.
 * @returns {{origin: string, baseUrl: string, manifestUrl: string, networkName: (string|undefined)}}
 * @throws {PeerError} PEER_REFERENCE_INVALID on any malformed reference.
 */
export function resolvePeerReference(reference, options = {}) {
  const invalid = (message) =>
    peerFail(message, "PEER_REFERENCE_INVALID", { outcome: "failed" });
  if (typeof reference !== "string" || reference.trim() === "") {
    throw invalid("Peer reference must be a non-empty absolute http(s) URL string.");
  }
  let url;
  try {
    url = new URL(reference.trim());
  } catch {
    throw invalid("Peer reference is not a valid absolute URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw invalid("Peer reference must use http or https.");
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid("Peer reference must not contain embedded credentials.");
  }
  if (url.search !== "") {
    throw invalid("Peer reference must not contain a query string.");
  }
  const origin = url.origin;
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    throw invalid("Peer references require https (http is allowed only for loopback development).");
  }

  let fragmentName;
  if (url.hash.length > 1) {
    try {
      fragmentName = decodeURIComponent(url.hash.slice(1));
    } catch {
      throw invalid("Peer reference fragment is not valid percent-encoding.");
    }
    if (fragmentName !== "" && !NETWORK_NAME_PATTERN.test(fragmentName)) {
      throw invalid("Peer reference fragment is not a valid network name.");
    }
  }
  const requested = options.networkName;
  if (requested !== undefined && (typeof requested !== "string" || !NETWORK_NAME_PATTERN.test(requested))) {
    throw invalid("Requested networkName is not a valid network name.");
  }
  if (fragmentName !== undefined && fragmentName !== "" && requested !== undefined && fragmentName !== requested) {
    throw invalid("Peer reference fragment and networkName disagree; refusing to guess.");
  }
  const pathNetwork = fragmentName && fragmentName !== "" ? fragmentName : requested;

  const pathname = url.pathname;
  let basePath;
  let networkName = pathNetwork;
  if (pathname.endsWith("/agent-manifest.json")) {
    basePath = pathname.slice(0, pathname.length - "agent-manifest.json".length);
  } else if (pathname.endsWith("/")) {
    basePath = pathname;
  } else {
    const slash = pathname.lastIndexOf("/");
    const finalComponent = pathname.slice(slash + 1);
    if (!NETWORK_NAME_PATTERN.test(finalComponent) || finalComponent.includes(".json")) {
      throw invalid(
        "Peer reference final path component must be a network name, a site-base directory (trailing slash), or agent-manifest.json.",
      );
    }
    if (networkName !== undefined && networkName !== finalComponent) {
      throw invalid("Peer reference path and networkName disagree; refusing to guess.");
    }
    networkName = finalComponent;
    basePath = pathname.slice(0, slash + 1);
  }
  if (basePath === "") basePath = "/";
  const baseUrl = `${origin}${basePath}`;
  return Object.freeze({
    origin,
    baseUrl,
    manifestUrl: `${baseUrl}agent-manifest.json`,
    networkName,
  });
}

/**
 * Create a peer-network service bound to the caller's inference provider.
 *
 * @param {object} options
 * @param {object} options.provider Caller inference provider (required;
 *   reused for every peer execution — a peer can never replace it).
 * @param {Function} [options.approver] async/sync consent callback invoked
 *   with a frozen `{kind, origin, url, networkName, purpose}` request
 *   before any contact with each new origin. It must return exactly `true`
 *   to approve. Without an approver every operation fails closed.
 * @param {string[]} [options.allowedOrigins] Exact-origin allowlist
 *   (normalized via URL origin). When set, other origins are denied before
 *   any approval prompt.
 * @param {string[]} [options.deniedOrigins] Exact-origin denylist (wins).
 * @param {Function} [options.fetchFn] Fetch implementation (default global fetch).
 * @param {object} [options.policy] Caller execution policy template passed
 *   to createRuntime for peer sessions (budgets/timeouts/history).
 * @param {object} [options.capabilities] Optional Phase 6 capability
 *   registry forwarded to peer runtimes (its own approvals still apply).
 * @param {object} [options.approvals] Optional Phase 6 approval manager.
 * @param {Function} [options.capabilityFetch] Optional MCP fetch override.
 * @param {number} [options.discoveryTimeoutMs] Per-fetch/approval timeout.
 * @param {number} [options.maxResponseBytes] Per-artifact response bound.
 * @param {number} [options.maxPeerDepth] Max nested peer executions (default 1).
 * @param {Function} [options.onEvent] Content-free lifecycle observer.
 */
export function createPeerService(options = {}) {
  if (!isPlainObject(options)) {
    throw peerFail("Peer service options must be an object.", "PEER_CONFIG_INVALID");
  }
  // Reuse the Phase 4.1 peer-router rule: a caller provider is mandatory and
  // a peer publication's router declaration is never honored instead.
  const callerProvider = inheritCallerProvider(options.provider);

  const approver = options.approver;
  if (approver !== undefined && typeof approver !== "function") {
    throw peerFail("Peer approver must be a function.", "PEER_CONFIG_INVALID");
  }
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw peerFail("Peer service requires a fetch implementation.", "PEER_CONFIG_INVALID");
  }
  const allowedOrigins = normalizeOriginList(options.allowedOrigins, "allowedOrigins");
  const deniedOrigins = normalizeOriginList(options.deniedOrigins, "deniedOrigins");
  const discoveryTimeoutMs = validateTimeoutMs(
    options.discoveryTimeoutMs,
    "discoveryTimeoutMs",
    DEFAULT_DISCOVERY_TIMEOUT_MS,
  );
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1) {
    throw peerFail("maxResponseBytes must be a positive integer.", "PEER_CONFIG_INVALID");
  }
  const maxPeerDepth = options.maxPeerDepth ?? 1;
  if (!Number.isInteger(maxPeerDepth) || maxPeerDepth < 1 || maxPeerDepth > 8) {
    throw peerFail("maxPeerDepth must be an integer between 1 and 8.", "PEER_CONFIG_INVALID");
  }
  if (options.policy !== undefined && !isPlainObject(options.policy)) {
    throw peerFail("Peer policy must be an object.", "PEER_CONFIG_INVALID");
  }
  const policyTemplate = options.policy ?? {};
  const onEvent = typeof options.onEvent === "function" ? options.onEvent : undefined;

  // Observability only (never used for depth/cycle decisions): how many
  // peer executions are currently running on this service instance.
  let activeCount = 0;

  // Per-chain depth/cycle state. An execution *chain* is one root
  // executePeer call plus anything it invokes re-entrantly through the
  // caller's approver/provider callbacks. Independent concurrent root
  // calls each get a fresh chain, so they never share depth or cycle
  // state. Chain propagation uses AsyncLocalStorage when the host provides
  // it (loaded lazily and optionally, so browsers without it still work);
  // integrations that nest manually in such hosts may thread a chain token
  // via `request.peerChain` ({depth, origins:Set}) instead.
  let alsInstance = null;
  let alsPromise = null;
  function loadAsyncLocalStorage() {
    if (alsInstance !== null) return Promise.resolve(alsInstance);
    if (alsPromise === null) {
      alsPromise = (async () => {
        try {
          const specifier = ["node", "async_hooks"].join(":");
          const mod = await import(specifier);
          alsInstance = typeof mod.AsyncLocalStorage === "function" ? new mod.AsyncLocalStorage() : false;
        } catch {
          alsInstance = false;
        }
        return alsInstance;
      })();
    }
    return alsPromise;
  }
  function normalizeChain(value) {
    if (value === null || typeof value !== "object") return null;
    if (!Number.isInteger(value.depth) || value.depth < 0) return null;
    if (!(value.origins instanceof Set)) return null;
    return value;
  }

  function emit(event) {
    if (onEvent === undefined) return;
    try {
      onEvent(Object.freeze(event));
    } catch {
      // Telemetry observers must never break or alter execution.
    }
  }

  function originPolicyAllows(origin) {
    if (deniedOrigins?.has(origin)) return false;
    if (allowedOrigins !== undefined && allowedOrigins.size > 0 && !allowedOrigins.has(origin)) return false;
    return true;
  }

  /**
   * Race the approver against caller cancellation and the approval timeout.
   * Late approver settlements are observed (never unhandled) and discarded.
   */
  function raceApproval(request, { signal, origin, stage }) {
    let approvalPromise;
    try {
      approvalPromise = Promise.resolve(approver(request));
    } catch (error) {
      approvalPromise = Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (settle, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", onAbort);
        settle(value);
      };
      const onAbort = () => finish(reject, signal.reason ?? new Error("Aborted"));
      const timer = setTimeout(() => {
        finish(
          reject,
          peerFail(
            `Peer approval timed out during ${stage}; no contact was made with ${origin}.`,
            "PEER_TIMEOUT",
            { origin, stage, outcome: "timeout" },
          ),
        );
      }, discoveryTimeoutMs);
      approvalPromise.then(
        (value) => finish(resolve, value),
        (error) => finish(reject, error),
      );
      if (signal?.aborted) {
        finish(reject, signal.reason ?? new Error("Aborted"));
      } else {
        signal?.addEventListener?.("abort", onAbort, { once: true });
      }
    });
  }

  /**
   * Obtain consent for one origin. Throws PeerError (or the caller's abort
   * reason) without any network contact on denial/timeout/absence.
   */
  async function approveOrigin({ kind, origin, url, networkName, purpose, signal }) {
    if (!originPolicyAllows(origin)) {
      emit({ type: "peer.origin_denied", kind, origin });
      throw peerFail(
        `Peer origin ${origin} is denied by caller policy; it was not contacted.`,
        "PEER_ORIGIN_DENIED",
        { origin, stage: kind, outcome: "failed" },
      );
    }
    if (approver === undefined) {
      emit({ type: "peer.approval_required", kind, origin });
      throw peerFail(
        `No peer approver is configured; contact with ${origin} requires explicit user approval first.`,
        "PEER_APPROVAL_REQUIRED",
        { origin, stage: kind, outcome: "failed" },
      );
    }
    emit({ type: "peer.approval_requested", kind, origin, networkName: networkName ?? null });
    const request = Object.freeze({
      kind,
      origin,
      url,
      networkName: networkName ?? null,
      purpose: purpose ?? "peer-network-execution",
    });
    const approved = await raceApproval(request, { signal, origin, stage: kind });
    if (approved !== true) {
      emit({ type: "peer.approval_denied", kind, origin });
      throw peerFail(
        `User approval for peer origin ${origin} was not granted; it was not contacted.`,
        "PEER_APPROVAL_DENIED",
        { origin, stage: kind, outcome: "failed" },
      );
    }
    emit({ type: "peer.approval_granted", kind, origin, networkName: networkName ?? null });
  }

  function sanitizeHeaders(headers) {
    const clean = {};
    const visit = (key, value) => {
      const lowered = String(key).toLowerCase();
      if (lowered === "authorization" || lowered === "cookie" || lowered === "host") return;
      clean[key] = value;
    };
    if (headers !== null && typeof headers === "object") {
      if (typeof headers.forEach === "function") {
        headers.forEach((value, key) => visit(key, value));
      } else {
        for (const [key, value] of Object.entries(headers)) visit(key, value);
      }
    }
    if (!Object.keys(clean).some((key) => key.toLowerCase() === "accept")) {
      clean.Accept = "application/json";
    }
    return clean;
  }

  /**
   * Race a promise against an AbortController, removing the abort listener
   * on every settlement. Late settlements of the underlying promise are
   * observed by the attached handlers (never unhandled) and discarded.
   */
  function raceWithAbort(promise, controller) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => controller.signal.removeEventListener("abort", onAbort);
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(controller.signal.reason ?? new Error("Aborted"));
      };
      Promise.resolve(promise).then(
        (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
      );
      if (controller.signal.aborted) onAbort();
      else controller.signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * Initiate reader cancellation WITHOUT awaiting it. A cancel() that never
   * settles, or that rejects, must never block request settlement or surface
   * as an unhandled rejection; the original timeout/cancellation error
   * always wins. Lock release is retried once cancellation settles, because
   * the immediate release in `finally` can race a still-pending read.
   */
  function initiateReaderCancel(reader) {
    const release = () => {
      try {
        reader.releaseLock?.();
      } catch {
        // Best-effort cleanup only.
      }
    };
    let cancelPromise;
    try {
      cancelPromise = reader.cancel();
    } catch {
      return;
    }
    Promise.resolve(cancelPromise).then(release, release);
  }

  /**
   * Initiate async-iterator termination WITHOUT awaiting it (same rationale
   * as initiateReaderCancel): a return() that never settles or rejects can
   * never block settlement or become an unhandled rejection.
   */
  function initiateIteratorReturn(iterator) {
    try {
      Promise.resolve(iterator.return?.()).catch(() => {});
    } catch {
      // Best-effort cleanup; the original error wins.
    }
  }

  /**
   * Read a response body under the request lifecycle (one deadline +
   * caller signal). STREAMING ONLY, fail-closed: the body must be a
   * getReader() stream or an async iterable, consumed incrementally with
   * the byte bound enforced BEFORE each chunk is buffered. There is no
   * text()/json() fallback — a response whose body cannot be streamed
   * incrementally is rejected (PEER_PROTOCOL_ERROR) rather than buffered
   * unbounded and size-checked afterwards. Cleanup on error is INITIATED
   * (reader cancel / iterator return) but never awaited, so a cleanup
   * operation that never settles cannot block the original
   * timeout/cancellation from settling.
   */
  async function readBodyBounded(response, origin, lifecycle) {
    const { controller, callerSignal, isTimedOut } = lifecycle;
    const tooLarge = () =>
      peerFail(
        `Peer artifact from ${origin} exceeded the maximum accepted response size.`,
        "PEER_RESPONSE_TOO_LARGE",
        { origin, stage: "body", outcome: "failed" },
      );
    const timeoutError = () =>
      peerFail(
        `Peer origin ${origin} did not finish responding within the configured timeout.`,
        "PEER_TIMEOUT",
        { origin, stage: "body", outcome: "timeout" },
      );
    const protocolError = (message, cause) =>
      peerFail(message, "PEER_PROTOCOL_ERROR", {
        origin,
        stage: "body",
        cause,
        outcome: "failed",
      });
    const mapLifecycleError = (error) => {
      if (isTimedOut()) return timeoutError();
      if (callerSignal?.aborted) return callerSignal.reason ?? error;
      return error;
    };
    const chunkByteLength = (chunk) => {
      if (typeof chunk === "string") return new TextEncoder().encode(chunk).length;
      return chunk?.byteLength ?? 0;
    };
    const decodeChunk = (decoder, chunk) => {
      if (typeof chunk === "string") return chunk;
      try {
        return decoder.decode(chunk, { stream: true });
      } catch (cause) {
        throw protocolError(`Peer artifact from ${origin} contained an unreadable chunk.`, cause);
      }
    };

    const body = response.body;
    if (body !== null && typeof body === "object" && typeof body.getReader === "function") {
      let reader;
      try {
        reader = body.getReader();
      } catch (cause) {
        throw protocolError(`Peer artifact from ${origin} had an unusable streaming body.`, cause);
      }
      const decoder = new TextDecoder();
      let total = 0;
      let text = "";
      let completed = false;
      try {
        for (;;) {
          let step;
          try {
            step = await raceWithAbort(reader.read(), controller);
          } catch (error) {
            throw mapLifecycleError(error);
          }
          if (step.done) {
            completed = true;
            break;
          }
          total += chunkByteLength(step.value);
          if (total > maxResponseBytes) throw tooLarge();
          text += decodeChunk(decoder, step.value);
        }
        text += decoder.decode();
        return text;
      } catch (error) {
        if (!completed) initiateReaderCancel(reader);
        throw error;
      } finally {
        try {
          reader.releaseLock?.();
        } catch {
          // Best-effort cleanup only.
        }
      }
    }

    if (
      body !== null &&
      (typeof body === "object" || typeof body === "function") &&
      typeof body[Symbol.asyncIterator] === "function"
    ) {
      let iterator;
      try {
        iterator = body[Symbol.asyncIterator]();
      } catch (cause) {
        throw protocolError(`Peer artifact from ${origin} had an unusable streaming body.`, cause);
      }
      if (iterator === null || typeof iterator !== "object" || typeof iterator.next !== "function") {
        throw protocolError(`Peer artifact from ${origin} had an unusable streaming body.`);
      }
      const decoder = new TextDecoder();
      let total = 0;
      let text = "";
      let completed = false;
      try {
        for (;;) {
          let step;
          try {
            step = await raceWithAbort(iterator.next(), controller);
          } catch (error) {
            throw mapLifecycleError(error);
          }
          if (step.done) {
            completed = true;
            break;
          }
          total += chunkByteLength(step.value);
          if (total > maxResponseBytes) throw tooLarge();
          text += decodeChunk(decoder, step.value);
        }
        text += decoder.decode();
        return text;
      } catch (error) {
        if (!completed) initiateIteratorReturn(iterator);
        throw error;
      }
    }

    // Fail closed: without an incrementally readable streaming body there is
    // no bounded-memory way to consume this response. Deliberately NO
    // text()/json() fallback (checking a fully buffered string's length
    // afterwards would not bound memory).
    throw protocolError(
      `Peer artifact from ${origin} had no supported streaming body; refusing to buffer it without incremental size bounds.`,
    );
  }

  /**
   * Discover and validate a peer publication. Consent for the site origin
   * is obtained before the manifest fetch; every additional origin
   * (cross-origin definition artifact or redirect hop) requires its own
   * approval before contact. Returns the validated publication augmented
   * with the approved `origin`.
   */
  async function loadPeerPublication({
    reference,
    networkName,
    purpose,
    signal,
    timeoutMs,
  } = {}) {
    const resolved = resolvePeerReference(reference, { networkName });
    const stageTimeoutMs = validateTimeoutMs(timeoutMs, "timeoutMs", discoveryTimeoutMs);
    const approvedOrigins = new Set();

    await approveOrigin({
      kind: "peer-discovery",
      origin: resolved.origin,
      url: resolved.manifestUrl,
      networkName: resolved.networkName,
      purpose,
      signal,
    });
    approvedOrigins.add(resolved.origin);

    async function ensureOriginApproved(urlString, kind, via) {
      let parsed;
      try {
        parsed = new URL(urlString);
      } catch {
        throw peerFail("Peer artifact URL is not valid.", "PEER_PROTOCOL_ERROR", {
          stage: kind,
          outcome: "failed",
        });
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw peerFail("Peer artifact URL must use http or https.", "PEER_PROTOCOL_ERROR", {
          stage: kind,
          outcome: "failed",
        });
      }
      if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
        throw peerFail(
          "Peer artifact URLs require https (http is allowed only for loopback development).",
          "PEER_PROTOCOL_ERROR",
          { origin: parsed.origin, stage: kind, outcome: "failed" },
        );
      }
      if (approvedOrigins.has(parsed.origin)) return parsed;
      try {
        await approveOrigin({
          kind,
          origin: parsed.origin,
          url: parsed.href,
          networkName: resolved.networkName,
          purpose: purpose ?? via,
          signal,
        });
      } catch (error) {
        if (error instanceof PeerError && error.code !== "PEER_TIMEOUT") {
          throw peerFail(
            `Additional peer origin ${parsed.origin} was not approved; it was not contacted.`,
            "PEER_ORIGIN_NOT_APPROVED",
            { origin: parsed.origin, stage: kind, cause: error, outcome: "failed" },
          );
        }
        throw error;
      }
      approvedOrigins.add(parsed.origin);
      return parsed;
    }

    async function fetchOnce(urlString, headers, lifecycle) {
      const origin = new URL(urlString).origin;
      let fetchPromise;
      try {
        fetchPromise = Promise.resolve(
          fetchFn(urlString, {
            method: "GET",
            headers,
            credentials: "omit",
            redirect: "manual",
            signal: lifecycle.controller.signal,
          }),
        );
      } catch (error) {
        fetchPromise = Promise.reject(error);
      }
      try {
        return await raceWithAbort(fetchPromise, lifecycle.controller);
      } catch (error) {
        if (lifecycle.isTimedOut()) {
          throw peerFail(
            `Peer origin ${origin} did not respond within the configured timeout.`,
            "PEER_TIMEOUT",
            { origin, stage: "fetch", outcome: "timeout" },
          );
        }
        if (signal?.aborted) throw signal.reason ?? error;
        if (error instanceof PeerError) throw error;
        throw peerFail(
          "Peer origin could not be reached; the browser may have blocked the request (for example CORS). The peer was not retried.",
          "PEER_UNAVAILABLE",
          { origin, stage: "fetch", cause: error, outcome: "failed" },
        );
      }
    }

    const peerFetch = async (urlString, init = {}) => {
      const headers = sanitizeHeaders(init.headers);
      let current = await ensureOriginApproved(String(urlString), "peer-artifact", "peer-definition-artifact");
      // One lifecycle per logical request: a single deadline covers every
      // redirect hop, the header wait, and the streamed body read. The JSON
      // syntax validation in stubFrom below runs inside this lifecycle with
      // the timer still armed, but synchronous parsing blocks the event
      // loop, so the timer callback cannot execute during it (see stubFrom).
      // The caller signal is linked
      // into the same controller, and every listener/timer is released in
      // `finally` below on all outcomes. (Synchronous JSON.parse itself
      // cannot be interrupted by AbortController; it runs only on input
      // already size-bounded by streaming enforcement, so its cost is
      // bounded by maxResponseBytes — see stubFrom.)
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, stageTimeoutMs);
      const onCallerAbort = () => controller.abort(signal?.reason);
      if (signal?.aborted) {
        clearTimeout(timer);
        throw signal.reason ?? new Error("Aborted");
      }
      signal?.addEventListener?.("abort", onCallerAbort, { once: true });
      const lifecycle = { controller, callerSignal: signal, isTimedOut: () => timedOut };
      try {
        for (let hop = 0; ; hop += 1) {
          const response = await fetchOnce(current.href, headers, lifecycle);
          if (response === null || typeof response !== "object") {
            throw peerFail(
              `Peer origin ${current.origin} returned no response.`,
              "PEER_UNAVAILABLE",
              { origin: current.origin, stage: "fetch", outcome: "failed" },
            );
          }
          const status = typeof response.status === "number" ? response.status : 0;
          const stubFrom = async (ok) => {
            const text = await readBodyBounded(response, current.origin, lifecycle);
            // JSON syntax validation INSIDE this lifecycle (timer still
            // armed, although the timer callback cannot execute while
            // synchronous parsing blocks the event loop, so a post-parse
            // timeout check cannot reliably detect a deadline that elapsed
            // during parsing), on input whose size was already enforced
            // during streaming. Synchronous JSON.parse cannot be interrupted
            // by AbortController or timers; its runtime is bounded by the
            // maxResponseBytes input bound, and a deadline that fired
            // during streaming has already thrown above, so parsing only
            // ever runs on timely, size-bounded text. Error-status bodies
            // are not parsed: the loader rejects on status first.
            let parsed;
            if (ok) {
              try {
                parsed = JSON.parse(text);
              } catch (cause) {
                throw peerFail(
                  `Peer artifact from ${current.origin} is not valid JSON.`,
                  "PEER_PROTOCOL_ERROR",
                  { origin: current.origin, stage: "parse", cause, outcome: "failed" },
                );
              }
              if (timedOut) {
                throw peerFail(
                  `Peer origin ${current.origin} did not finish responding within the configured timeout.`,
                  "PEER_TIMEOUT",
                  { origin: current.origin, stage: "parse", outcome: "timeout" },
                );
              }
            }
            return {
              status,
              ok,
              headers: response.headers,
              text: async () => text,
              json: async () => parsed,
            };
          };
          if (!REDIRECT_STATUSES.has(status)) {
            return await stubFrom(
              typeof response.ok === "boolean" ? response.ok : status >= 200 && status < 300,
            );
          }
          const location =
            typeof response.headers?.get === "function" ? response.headers.get("location") : null;
          if (typeof location !== "string" || location === "") {
            return await stubFrom(false);
          }
          if (hop >= MAX_REDIRECTS) {
            throw peerFail(
              `Peer origin ${current.origin} redirected too many times.`,
              "PEER_PROTOCOL_ERROR",
              { origin: current.origin, stage: "fetch", outcome: "failed" },
            );
          }
          // Redirect bodies are discarded. Initiate cancellation but NEVER
          // await it: a cancel() that never settles must not stall the
          // redirect, and its rejection is observed here.
          try {
            Promise.resolve(response.body?.cancel?.()).catch(() => {});
          } catch {
            // Best-effort cleanup only.
          }
          const next = new URL(location, current.href);
          current = await ensureOriginApproved(next.href, "peer-redirect", "peer-redirect");
        }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", onCallerAbort);
      }
    };

    let publication;
    try {
      publication = await loadPublication({
        manifestUrl: resolved.manifestUrl,
        networkName: resolved.networkName,
        fetchFn: peerFetch,
        signal,
        linksMode: "required",
      });
    } catch (error) {
      const peerError = findPeerError(error);
      if (peerError !== null) throw peerError;
      if (signal?.aborted) throw signal.reason ?? error;
      throw error;
    }

    if (resolved.networkName !== undefined && publication.networkName !== resolved.networkName) {
      throw peerFail(
        "Peer publication did not provide the exact requested network; no substitute was selected.",
        "PEER_NETWORK_MISMATCH",
        { origin: resolved.origin, stage: "selection", outcome: "failed" },
      );
    }
    emit({
      type: "peer.loaded",
      origin: resolved.origin,
      networkName: publication.networkName,
      frontMan: publication.frontMan,
    });
    return Object.freeze({
      ...publication,
      origin: resolved.origin,
      peerOrigin: resolved.origin,
      requestedNetworkName: resolved.networkName ?? null,
    });
  }

  /**
   * Execute a peer network through the existing runtime under the caller's
   * provider and policy. Operational failures return a structured result
   * (`{status: "failed"|"timeout"|"unknown", code, origin, networkName,
   * error}`); caller cancellation still throws the abort reason, and
   * invalid references/configuration throw PeerError. Depth/cycle state is
   * per execution chain: independent concurrent roots are isolated, while
   * re-entrant calls from this chain's approver/provider callbacks inherit
   * the chain (AsyncLocalStorage where available; otherwise thread
   * `request.peerChain` = {depth, origins:Set} manually).
   */
  async function executePeer(request = {}) {
    if (!isPlainObject(request)) {
      throw peerFail("Peer execution request must be an object.", "PEER_CONFIG_INVALID");
    }
    const { reference, networkName, input, purpose, signal, timeoutMs } = request;
    if (input !== undefined && !isPlainObject(input)) {
      throw peerFail("Peer execution input must be an object.", "PEER_CONFIG_INVALID");
    }
    const resolved = resolvePeerReference(reference, { networkName });
    const fail = (status, code, message, extra = {}) =>
      Object.freeze({
        status,
        code,
        origin: resolved.origin,
        networkName: resolved.networkName ?? null,
        error: Object.freeze({ code, message }),
        ...extra,
      });

    // Per-chain isolation: nested calls inherit the enclosing chain (via
    // AsyncLocalStorage when the host provides it, else an explicit
    // `peerChain` token threaded by the integrating caller). Independent
    // concurrent root calls each start a fresh chain, so they never share
    // depth or cycle state — concurrent roots to the same origin are not
    // cycles. Genuine recursion within one chain is still stopped here,
    // before any contact.
    const als = await loadAsyncLocalStorage();
    const parentChain = als ? normalizeChain(als.getStore()) : null;
    const explicitChain = parentChain === null ? normalizeChain(request.peerChain) : null;
    const chain = parentChain ?? explicitChain ?? { depth: 0, origins: new Set() };
    const isNested = parentChain !== null || explicitChain !== null;
    if (isNested && chain.depth >= maxPeerDepth) {
      return fail(
        "failed",
        "PEER_DEPTH_EXCEEDED",
        "Maximum nested peer execution depth reached; the peer was not contacted.",
      );
    }
    if (chain.origins.has(resolved.origin)) {
      return fail(
        "failed",
        "PEER_CYCLE_DETECTED",
        "Peer origin is already active in this call chain; cyclic peer composition was stopped before contact.",
      );
    }

    const operation = async () => {
      chain.depth += 1;
      chain.origins.add(resolved.origin);
      activeCount += 1;
      let publication;
      try {
        publication = await loadPeerPublication({
          reference,
          networkName,
          purpose,
          signal,
          timeoutMs,
        });

        // Caller-router rule (Phase 4.1): the peer runs under the caller's
        // already-selected provider. The wrapper only adds the
        // caller-selected marker the executor checks; `complete` still
        // delegates to the caller's provider, so credentials stay scoped to
        // the caller's router and never reach the peer.
        const wrappedProvider = Object.create(Object.getPrototypeOf(callerProvider) ?? Object.prototype);
        Object.assign(wrappedProvider, callerProvider);
        wrappedProvider.complete = (providerRequest, context) =>
          callerProvider.complete(providerRequest, context);
        wrappedProvider.callerSelectedRouter = true;

        const policy = { ...policyTemplate };
        if (timeoutMs !== undefined) policy.timeoutMs = timeoutMs;
        const runtime = createRuntime({
          publication,
          provider: wrappedProvider,
          policy,
          capabilities: options.capabilities,
          approvals: options.approvals,
          capabilityFetch: options.capabilityFetch,
        });
        const session = runtime.createSession();
        const result = await session.execute(input ?? {}, { signal });
        emit({
          type: "peer.executed",
          origin: resolved.origin,
          networkName: publication.networkName,
          outcome: "succeeded",
        });
        return Object.freeze({
          status: "succeeded",
          origin: resolved.origin,
          networkName: publication.networkName,
          frontMan: publication.frontMan,
          result,
        });
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        const peerError = findPeerError(error);
        const code = peerError?.code ?? error?.code ?? "PEER_EXECUTION_FAILED";
        if (code === "EXECUTION_CANCELLED") throw error;
        const timedOut =
          code === "PEER_TIMEOUT" || code === "EXECUTION_TIMEOUT" || error?.outcome === "timeout";
        const status = timedOut ? "timeout" : error?.outcome === "unknown" ? "unknown" : "failed";
        const message =
          typeof (peerError ?? error)?.message === "string"
            ? (peerError ?? error).message
            : "Peer execution failed.";
        emit({ type: "peer.executed", origin: resolved.origin, networkName: resolved.networkName ?? null, outcome: status, code });
        return fail(status, code, message, {
          networkName: publication?.networkName ?? resolved.networkName ?? null,
        });
      } finally {
        chain.depth -= 1;
        chain.origins.delete(resolved.origin);
        activeCount -= 1;
      }
    };
    return als ? als.run(chain, operation) : operation();
  }

  return Object.freeze({
    loadPeerPublication,
    executePeer,
    /** Number of peer executions currently active on this service (observability only). */
    get activeExecutions() {
      return activeCount;
    },
  });
}

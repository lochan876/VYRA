// MCP client over Streamable HTTP (Phase 6). Dual-era client:
//
// - Modern (2026-07-28): stateless per-request metadata. Every request
//   carries `_meta.io.modelcontextprotocol/{protocolVersion,clientInfo,
//   clientCapabilities}` in the body, mirrored into `MCP-Protocol-Version`,
//   `Mcp-Method`, `Mcp-Name`, and `Mcp-Param-*` (x-mcp-header) headers. No
//   initialize handshake, no session id, no GET stream, no DELETE close.
//   Era detection follows the specification: probe with `server/discover`.
//   A recognized modern JSON-RPC error (HeaderMismatch -32020,
//   MissingRequiredClientCapability -32021, or
//   UnsupportedProtocolVersionError -32022) identifies a modern server:
//   -32022 is retried with a mutually supported version, while -32020 /
//   -32021 fail closed — neither falls back to legacy initialize. An empty
//   or unrecognized probe response falls back to the legacy lifecycle.
//   Multi-round-trip input requests (MRTR InputRequiredResult, discriminated
//   by `resultType: "input_required"`) are NOT answered: such results fail
//   closed with MCP_INPUT_REQUIRED and are never auto-resubmitted.
// - Legacy (2025-11-25, 2025-06-18, 2025-03-26): initialize handshake with
//   version negotiation, optional Mcp-Session-Id session handling,
//   MCP-Protocol-Version header after negotiation,
//   notifications/initialized, best-effort DELETE session close.
//   2024-11-05 is NOT supported: it predates Streamable HTTP and requires
//   the deprecated HTTP+SSE transport, which this client does not implement.
//
// Transports are plain fetch POSTs (JSON-RPC 2.0); responses may be a single
// JSON message or an SSE stream carrying the JSON-RPC response. Browser
// restrictions are respected as-is: no proxying, no CORS bypass,
// `credentials: "omit"`, and a fetch failure is reported as a connection
// failure (a browser commonly surfaces CORS blocks exactly this way).
//
// Credentials: this client never sees LLM/OpenAI credentials. A caller may
// supply a dedicated MCP `credentialProvider(origin)` for endpoints that
// require their own token; it is sent only to this server's endpoint.

import { CapabilityError, McpError } from "./errors.js";
import {
  collectXMcpHeaderAnnotations,
  hasInvalidXMcpHeader,
  isPlainObject,
  validateParametersSchema,
} from "./schema.js";

export const MODERN_PROTOCOL_VERSION = "2026-07-28";
const LEGACY_PROTOCOL_VERSIONS = Object.freeze(["2025-11-25", "2025-06-18", "2025-03-26"]);
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = Object.freeze([
  MODERN_PROTOCOL_VERSION,
  ...LEGACY_PROTOCOL_VERSIONS,
]);
// Protocol-defined modern-era JSON-RPC error codes (2026-07-28). Any of
// these in a probe response establishes that the server speaks the modern
// protocol era, so spec-defined backward compatibility forbids falling
// back to legacy initialize for them.
const HEADER_MISMATCH_RPC_CODE = -32020;
const MISSING_REQUIRED_CLIENT_CAPABILITY_RPC_CODE = -32021;
const UNSUPPORTED_VERSION_RPC_CODE = -32022;
const CLIENT_INFO = Object.freeze({ name: "vyra-browser-runtime", version: "0.6.0" });

/** Encode a header value: plain when safely representable, else Base64 sentinel. */
function encodeHeaderValue(value) {
  const text = String(value);
  const plainSafe = /^[\x21-\x7E]+$/.test(text) && !/^=\?base64\?[\s\S]*\?=$/.test(text);
  if (plainSafe) return text;
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `=?base64?${btoa(binary)}?=`;
}
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function configFail(message, options = {}) {
  return new McpError(message, "MCP_CONFIG_INVALID", options);
}

/**
 * Validate an MCP server configuration.
 * @param {object} config {id, endpoint, purpose?}
 * @returns {{id: string, endpoint: string, origin: string, purpose?: string}}
 */
export function validateMcpServerConfig(config) {
  if (!isPlainObject(config)) throw configFail("MCP server configuration must be an object.");
  const { id, endpoint, purpose } = config;
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_:\-.]*$/.test(id)) {
    throw configFail("MCP server configuration requires a valid id.");
  }
  if (typeof endpoint !== "string" || endpoint.trim() === "") {
    throw configFail("MCP server configuration requires an endpoint URL.", { serverId: id });
  }
  let parsed;
  try {
    parsed = new URL(endpoint.trim());
  } catch (cause) {
    throw configFail("MCP server endpoint is not a valid absolute URL.", { cause, serverId: id });
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw configFail("MCP server endpoint must not contain credentials.", { serverId: id });
  }
  if (parsed.hash !== "" || parsed.search !== "") {
    throw configFail("MCP server endpoint must not contain a query string or fragment.", {
      serverId: id,
    });
  }
  const loopback = LOOPBACK_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    throw configFail(
      "MCP server endpoint must use HTTPS (plain HTTP is allowed only for loopback development).",
      { serverId: id },
    );
  }
  if (purpose !== undefined && typeof purpose !== "string") {
    throw configFail("MCP server purpose must be a string.", { serverId: id });
  }
  return Object.freeze({
    id,
    endpoint: parsed.href.replace(/\/+$/, ""),
    origin: parsed.origin,
    ...(purpose !== undefined ? { purpose } : {}),
  });
}

async function readBodyBounded(response, { signal, maxResponseBytes, serverId }) {
  const tooLarge = () =>
    new McpError(
      "MCP server response exceeded the maximum accepted byte size.",
      "MCP_RESPONSE_TOO_LARGE",
      { serverId, outcome: "failed" },
    );
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const onAbort = () => {
      reader.cancel().catch(() => {});
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
    let total = 0;
    let text = "";
    try {
      for (;;) {
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          throw signal.reason ?? new Error("Aborted");
        }
        const { done, value } = await reader.read();
        if (signal?.aborted) {
          await reader.cancel().catch(() => {});
          throw signal.reason ?? new Error("Aborted");
        }
        if (done) break;
        total += value?.byteLength ?? 0;
        if (total > maxResponseBytes) {
          await reader.cancel().catch(() => {});
          throw tooLarge();
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      return text;
    } finally {
      signal?.removeEventListener?.("abort", onAbort);
      try {
        reader.releaseLock?.();
      } catch {
        // Already released; cleanup is best-effort.
      }
    }
  }
  if (typeof response.text === "function") {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > maxResponseBytes) throw tooLarge();
    return text;
  }
  throw new McpError("MCP server response had no readable body.", "MCP_PROTOCOL_ERROR", {
    serverId,
    outcome: "failed",
  });
}

function parseMessages(text, serverId) {
  const trimmed = text.trim();
  if (trimmed.startsWith("data:")) {
    const messages = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const lineTrimmed = line.trim();
      if (!lineTrimmed.startsWith("data:")) continue;
      const payload = lineTrimmed.slice(5).trim();
      if (payload === "" || payload === "[DONE]") continue;
      try {
        messages.push(JSON.parse(payload));
      } catch (cause) {
        throw new McpError("MCP server returned malformed streamed JSON.", "MCP_PROTOCOL_ERROR", {
          cause,
          serverId,
          outcome: "failed",
        });
      }
    }
    return messages;
  }
  try {
    return [JSON.parse(trimmed)];
  } catch (cause) {
    throw new McpError("MCP server returned malformed JSON.", "MCP_PROTOCOL_ERROR", {
      cause,
      serverId,
      outcome: "failed",
    });
  }
}

/**
 * Create an MCP Streamable-HTTP client for one configured server.
 * @param {object} options
 * @param {object} options.server {id, endpoint, purpose?} (see validateMcpServerConfig)
 * @param {Function} [options.fetchFn] Fetch override.
 * @param {string} [options.protocolVersion] Preferred version. Unset or
 *   "2026-07-28" Selects dual-era behavior (modern probe, legacy fallback);
 *   a legacy version pins the initialize-handshake lifecycle at that version.
 * @param {Function} [options.credentialProvider] (origin) => token|null (sync or async),
 *   scoped to this MCP server only; never an LLM credential.
 * @param {number} [options.maxResponseBytes]
 * @param {number} [options.maxPages] tools/list pagination bound (default 100).
 */
export function createMcpClient(options = {}) {
  const server = validateMcpServerConfig(options.server);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw configFail("MCP client requires a fetch implementation.", { serverId: server.id });
  }
  const preferredVersion = options.protocolVersion ?? MODERN_PROTOCOL_VERSION;
  if (!SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(preferredVersion)) {
    throw configFail("Requested MCP protocol version is not supported by this runtime.", {
      serverId: server.id,
    });
  }
  // An explicitly pinned legacy version selects only the handshake lifecycle.
  const pinnedLegacyVersion =
    preferredVersion !== MODERN_PROTOCOL_VERSION ? preferredVersion : null;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1) {
    throw configFail("MCP maxResponseBytes must be a positive integer.", { serverId: server.id });
  }
  const maxPages = options.maxPages ?? 100;
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw configFail("MCP maxPages must be a positive integer.", { serverId: server.id });
  }

  let nextId = 1;
  let sessionId = null;
  let negotiatedVersion = null;
  let initialized = false;
  let closed = false;
  // Era is determined once during initialize() and cached for this client:
  // "modern" (2026-07-28 stateless) or "legacy" (initialize handshake).
  let era = null;
  // Tool inputSchemas from discovery, for x-mcp-header mirroring (modern).
  const toolSchemas = new Map();

  function assertOpen() {
    if (closed) {
      throw new McpError("MCP client is closed.", "MCP_CLIENT_CLOSED", {
        serverId: server.id,
        outcome: "failed",
      });
    }
  }

  async function send(payload, { signal, expectResponse, headers: extraHeaders }) {
    assertOpen();
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (era !== "modern" && sessionId !== null) headers["Mcp-Session-Id"] = sessionId;
    if (era !== "modern" && negotiatedVersion !== null) {
      headers["MCP-Protocol-Version"] = negotiatedVersion;
    }
    if (typeof options.credentialProvider === "function") {
      const token = await options.credentialProvider(server.origin);
      if (typeof token === "string" && token !== "") headers.Authorization = `Bearer ${token}`;
    }
    if (extraHeaders !== undefined) Object.assign(headers, extraHeaders);
    let response;
    try {
      response = await fetchFn(server.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal,
        credentials: "omit",
      });
    } catch (cause) {
      if (signal?.aborted) throw cause;
      throw new McpError(
        "MCP server could not be reached; the browser may have blocked the request (for example CORS). The request was not retried.",
        "MCP_CONNECTION_FAILED",
        { cause, serverId: server.id, outcome: "unknown" },
      );
    }
    if (response === null || typeof response !== "object") {
      throw new McpError("MCP server returned no response.", "MCP_CONNECTION_FAILED", {
        serverId: server.id,
        outcome: "unknown",
      });
    }
    const headerSession =
      typeof response.headers?.get === "function"
        ? response.headers.get("mcp-session-id")
        : null;
    // Sessions exist only in the legacy lifecycle; modern servers are
    // stateless and any session header is ignored.
    if (era !== "modern" && typeof headerSession === "string" && headerSession !== "") {
      sessionId = headerSession;
    }
    const status = typeof response.status === "number" ? response.status : 0;
    const ok = typeof response.ok === "boolean" ? response.ok : status >= 200 && status < 300;
    if (!expectResponse) {
      if (!ok && status !== 202 && status !== 204) {
        throw new McpError("MCP server rejected a notification.", "MCP_PROTOCOL_ERROR", {
          serverId: server.id,
          status,
          outcome: "failed",
        });
      }
      return null;
    }
    if (!ok) {
      throw new McpError("MCP server returned an HTTP error.", "MCP_CONNECTION_FAILED", {
        serverId: server.id,
        status,
        outcome: status >= 500 ? "unknown" : "failed",
      });
    }
    // Streamable HTTP responses are JSON or SSE. When the server declares a
    // content type, reject anything else (e.g. an HTML error/login page)
    // instead of trying to parse it as JSON-RPC. Absent headers are tolerated
    // for minimal stubs; the body is still sniffed/validated below.
    const contentType =
      typeof response.headers?.get === "function"
        ? response.headers.get("content-type")
        : null;
    if (typeof contentType === "string" && contentType.trim() !== "") {
      const mediaType = contentType.split(";")[0].trim().toLowerCase();
      if (mediaType !== "application/json" && mediaType !== "text/event-stream") {
        throw new McpError(
          "MCP server returned an unexpected content type for a JSON-RPC response.",
          "MCP_PROTOCOL_ERROR",
          { serverId: server.id, outcome: "failed" },
        );
      }
    }
    const text = await readBodyBounded(response, {
      signal,
      maxResponseBytes,
      serverId: server.id,
    });
    const messages = parseMessages(text, server.id);
    const message = messages.find((entry) => isPlainObject(entry) && entry.id === payload.id);
    if (message === undefined) {
      throw new McpError(
        "MCP server response did not contain a matching JSON-RPC result.",
        "MCP_PROTOCOL_ERROR",
        { serverId: server.id, outcome: "failed" },
      );
    }
    if (message.error !== undefined) {
      const rpcError = new McpError("MCP server returned a JSON-RPC error.", "MCP_PROTOCOL_ERROR", {
        serverId: server.id,
        outcome: "failed",
      });
      rpcError.rpcCode = isPlainObject(message.error) ? message.error.code : undefined;
      throw rpcError;
    }
    if (!isPlainObject(message.result)) {
      throw new McpError("MCP server result must be an object.", "MCP_PROTOCOL_ERROR", {
        serverId: server.id,
        outcome: "failed",
      });
    }
    return message.result;
  }

  function modernMeta() {
    return {
      "io.modelcontextprotocol/protocolVersion": negotiatedVersion,
      "io.modelcontextprotocol/clientInfo": { ...CLIENT_INFO },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
  }

  /** Mcp-Param-* headers from x-mcp-header annotations for one tools/call. */
  function paramHeadersFor(toolName, args) {
    const headers = {};
    const schema = toolSchemas.get(toolName);
    if (schema === undefined || !isPlainObject(args)) return headers;
    for (const annotation of collectXMcpHeaderAnnotations(schema)) {
      let value = args;
      for (const key of annotation.path) {
        value = isPlainObject(value) ? value[key] : undefined;
      }
      if (value === undefined || value === null) continue;
      let text;
      if (annotation.type === "boolean") {
        text = value === true ? "true" : "false";
      } else if (annotation.type === "integer") {
        if (typeof value !== "number" || !Number.isSafeInteger(value)) {
          throw new McpError(
            "Annotated integer parameter is outside the safe range for header mirroring.",
            "MCP_PROTOCOL_ERROR",
            { serverId: server.id, outcome: "failed" },
          );
        }
        text = String(value);
      } else {
        text = String(value);
      }
      headers[`Mcp-Param-${annotation.header}`] = encodeHeaderValue(text);
    }
    return headers;
  }

  async function request(method, params, { signal } = {}) {
    const id = nextId;
    nextId += 1;
    let effectiveParams = params ?? {};
    let extraHeaders;
    if (era === "modern") {
      effectiveParams = { ...effectiveParams, _meta: modernMeta() };
      extraHeaders = {
        "MCP-Protocol-Version": negotiatedVersion,
        "Mcp-Method": method,
      };
      if (method === "tools/call" && typeof effectiveParams.name === "string") {
        extraHeaders["Mcp-Name"] = encodeHeaderValue(effectiveParams.name);
        Object.assign(
          extraHeaders,
          paramHeadersFor(effectiveParams.name, effectiveParams.arguments),
        );
      }
    }
    return send(
      { jsonrpc: "2.0", id, method, params: effectiveParams },
      { signal, expectResponse: true, headers: extraHeaders },
    );
  }

  /**
   * Modern era probe (specification-defined HTTP detection): attempt a
   * modern `server/discover` request and classify the response.
   * - 200 + DiscoverResult with supportedVersions → modern.
   * - HeaderMismatch (-32020) or MissingRequiredClientCapability (-32021)
   *   → modern server, fail closed (throws; never legacy initialize).
   * - UnsupportedProtocolVersionError (-32022) → modern (retry with a
   *   mutually supported version from `error.data.supported`).
   * - Anything else a legacy server might answer (empty body, 4xx without
   *   a recognized modern error, other RPC errors, malformed bodies) →
   *   legacy fallback.
   * Transport failures (fetch throws, 5xx, oversized bodies, caller abort)
   * propagate as errors: there is no response to classify.
   */
  async function probeModernDiscover({ signal } = {}) {
    const id = nextId;
    nextId += 1;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": MODERN_PROTOCOL_VERSION,
      "Mcp-Method": "server/discover",
    };
    if (typeof options.credentialProvider === "function") {
      const token = await options.credentialProvider(server.origin);
      if (typeof token === "string" && token !== "") headers.Authorization = `Bearer ${token}`;
    }
    const payload = {
      jsonrpc: "2.0",
      id,
      method: "server/discover",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { ...CLIENT_INFO },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    };
    let response;
    try {
      response = await fetchFn(server.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal,
        credentials: "omit",
      });
    } catch (cause) {
      if (signal?.aborted) throw cause;
      throw new McpError(
        "MCP server could not be reached; the browser may have blocked the request (for example CORS). The request was not retried.",
        "MCP_CONNECTION_FAILED",
        { cause, serverId: server.id, outcome: "unknown" },
      );
    }
    if (response === null || typeof response !== "object") {
      throw new McpError("MCP server returned no response.", "MCP_CONNECTION_FAILED", {
        serverId: server.id,
        outcome: "unknown",
      });
    }
    const status = typeof response.status === "number" ? response.status : 0;
    const ok = typeof response.ok === "boolean" ? response.ok : status >= 200 && status < 300;
    if (!ok && status >= 500) {
      throw new McpError("MCP server returned an HTTP error.", "MCP_CONNECTION_FAILED", {
        serverId: server.id,
        status,
        outcome: "unknown",
      });
    }
    let text = "";
    try {
      text = await readBodyBounded(response, { signal, maxResponseBytes, serverId: server.id });
    } catch (error) {
      if (error?.code === "MCP_RESPONSE_TOO_LARGE" || signal?.aborted) throw error;
      return { classification: "legacy" };
    }
    let message;
    try {
      const messages = parseMessages(text, server.id);
      message = messages.find((entry) => isPlainObject(entry) && entry.id === id);
    } catch {
      return { classification: "legacy" };
    }
    if (ok && isPlainObject(message?.result)) {
      const { supportedVersions, capabilities } = message.result;
      if (
        Array.isArray(supportedVersions) &&
        supportedVersions.every((v) => typeof v === "string")
      ) {
        if (capabilities !== undefined && !isPlainObject(capabilities)) {
          throw new McpError("MCP server/discover returned malformed capabilities.", "MCP_PROTOCOL_ERROR", {
            serverId: server.id,
            outcome: "failed",
          });
        }
        return { classification: "modern", supported: supportedVersions, result: message.result };
      }
      return { classification: "legacy" };
    }
    if (
      isPlainObject(message?.error) &&
      (message.error.code === HEADER_MISMATCH_RPC_CODE ||
        message.error.code === MISSING_REQUIRED_CLIENT_CAPABILITY_RPC_CODE)
    ) {
      // Recognized modern errors prove the modern era: fail closed with a
      // protocol error instead of incorrect legacy initialize fallback.
      // Neither condition can be repaired by this client by retrying the
      // same probe (header/body agreement is already correct on our side,
      // and this runtime declares no optional client capabilities), and
      // no additional network retry is attempted.
      era = "modern";
      if (message.error.code === HEADER_MISMATCH_RPC_CODE) {
        const headerMismatch = new McpError(
          "MCP server rejected the modern probe with HeaderMismatch (-32020): mirrored request headers do not match the request body. Registration fails closed; no legacy fallback was attempted.",
          "MCP_PROTOCOL_HEADER_MISMATCH",
          { serverId: server.id, outcome: "failed" },
        );
        headerMismatch.rpcCode = HEADER_MISMATCH_RPC_CODE;
        throw headerMismatch;
      }
      const missingCapability = new McpError(
        "MCP server rejected the modern probe with MissingRequiredClientCapability (-32021): the server requires a client capability this runtime does not declare. Registration fails closed; no legacy fallback was attempted.",
        "MCP_PROTOCOL_MISSING_REQUIRED_CAPABILITY",
        { serverId: server.id, outcome: "failed" },
      );
      missingCapability.rpcCode = MISSING_REQUIRED_CLIENT_CAPABILITY_RPC_CODE;
      throw missingCapability;
    }
    if (
      isPlainObject(message?.error) &&
      message.error.code === UNSUPPORTED_VERSION_RPC_CODE
    ) {
      const supported = isPlainObject(message.error.data) && Array.isArray(message.error.data.supported)
        ? message.error.data.supported.filter((v) => typeof v === "string")
        : [];
      return { classification: "modern", supported, result: null };
    }
    return { classification: "legacy" };
  }

  function unsupportedVersionError(supported) {
    return new McpError(
      `MCP server does not offer a mutually supported protocol version (server supports: ${
        supported.length > 0 ? supported.join(", ") : "none reported"
      }).`,
      "MCP_PROTOCOL_VERSION_UNSUPPORTED",
      { serverId: server.id, outcome: "failed" },
    );
  }

  /** Legacy initialize handshake at one specific legacy version. */
  async function legacyInitialize(version, { signal } = {}) {
    era = "legacy";
    const result = await request(
      "initialize",
      {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { ...CLIENT_INFO },
      },
      { signal },
    );
    if (
      typeof result.protocolVersion !== "string" ||
      !LEGACY_PROTOCOL_VERSIONS.includes(result.protocolVersion) ||
      !isPlainObject(result.capabilities) ||
      (result.serverInfo !== undefined && !isPlainObject(result.serverInfo))
    ) {
      throw new McpError(
        "MCP server negotiated an unsupported protocol version or malformed capabilities.",
        "MCP_PROTOCOL_VERSION_UNSUPPORTED",
        { serverId: server.id, outcome: "failed" },
      );
    }
    negotiatedVersion = result.protocolVersion;
    await send(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { signal, expectResponse: false },
    );
    initialized = true;
    return Object.freeze({
      protocolVersion: negotiatedVersion,
      serverInfo:
        result.serverInfo !== undefined ? Object.freeze({ ...result.serverInfo }) : undefined,
      capabilities: result.capabilities,
    });
  }

  return Object.freeze({
    server,
    get initialized() {
      return initialized;
    },
    get protocolVersion() {
      return negotiatedVersion;
    },
    /** "modern" (2026-07-28 stateless) or "legacy" (handshake), once initialized. */
    get era() {
      return era;
    },
    /**
     * Determine the server era and negotiate a version.
     * Dual-era default: probe modern (server/discover), stay modern when a
     * mutually supported modern version exists, otherwise fall back to the
     * legacy initialize handshake at the newest mutually supported legacy
     * version. A pinned legacy protocolVersion skips the probe.
     */
    async initialize({ signal } = {}) {
      assertOpen();
      if (initialized) return Object.freeze({ protocolVersion: negotiatedVersion });
      if (pinnedLegacyVersion !== null) {
        return legacyInitialize(pinnedLegacyVersion, { signal });
      }
      const probe = await probeModernDiscover({ signal });
      if (probe.classification === "modern") {
        // A modern classification (discover success or a recognized modern
        // error such as -32022) establishes the modern era for this server.
        // legacyInitialize() below overwrites this only when a mutually
        // supported legacy version is actually negotiated from the
        // advertised supported versions.
        era = "modern";
        if (probe.supported.includes(MODERN_PROTOCOL_VERSION)) {
          era = "modern";
          negotiatedVersion = MODERN_PROTOCOL_VERSION;
          initialized = true;
          const result = probe.result;
          const meta = isPlainObject(result?._meta) ? result._meta : null;
          const serverInfo = meta?.["io.modelcontextprotocol/serverInfo"];
          return Object.freeze({
            protocolVersion: negotiatedVersion,
            serverInfo: isPlainObject(serverInfo) ? Object.freeze({ ...serverInfo }) : undefined,
            capabilities: isPlainObject(result?.capabilities) ? result.capabilities : {},
          });
        }
        const legacyChoice = LEGACY_PROTOCOL_VERSIONS.find((v) => probe.supported.includes(v));
        if (legacyChoice !== undefined) {
          return legacyInitialize(legacyChoice, { signal });
        }
        throw unsupportedVersionError(probe.supported);
      }
      return legacyInitialize(LEGACY_PROTOCOL_VERSIONS[0], { signal });
    },
    /** Discover tools (validated, paginated). Returns frozen descriptors. */
    async listTools({ signal } = {}) {
      assertOpen();
      if (!initialized) {
        throw new McpError("MCP client must initialize before listing tools.", "MCP_PROTOCOL_ERROR", {
          serverId: server.id,
          outcome: "failed",
        });
      }
      const tools = [];
      const seen = new Set();
      let cursor;
      for (let page = 0; page < maxPages; page += 1) {
        const result = await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          { signal },
        );
        if (!Array.isArray(result.tools)) {
          throw new McpError("MCP tools/list result must contain a tools array.", "MCP_PROTOCOL_ERROR", {
            serverId: server.id,
            outcome: "failed",
          });
        }
        for (const tool of result.tools) {
          if (
            !isPlainObject(tool) ||
            typeof tool.name !== "string" ||
            tool.name.trim() === "" ||
            tool.name.length > 128
          ) {
            throw new CapabilityError(
              "MCP server returned an invalid tool descriptor.",
              "CAPABILITY_INVALID_DESCRIPTOR",
              { serverId: server.id, outcome: "failed" },
            );
          }
          if (seen.has(tool.name)) {
            throw new CapabilityError(
              "MCP server returned a duplicate tool name.",
              "CAPABILITY_INVALID_DESCRIPTOR",
              { serverId: server.id, outcome: "failed" },
            );
          }
          seen.add(tool.name);
          // 2026-07-28: a tool whose x-mcp-header annotations are invalid
          // MUST be excluded from tools/list results (other tools unaffected).
          if (
            era === "modern" &&
            tool.inputSchema !== undefined &&
            hasInvalidXMcpHeader(tool.inputSchema)
          ) {
            continue;
          }
          if (tool.description !== undefined && typeof tool.description !== "string") {
            throw new CapabilityError(
              "MCP tool description must be a string.",
              "CAPABILITY_INVALID_DESCRIPTOR",
              { serverId: server.id, outcome: "failed" },
            );
          }
          if (tool.inputSchema !== undefined) {
            try {
              validateParametersSchema(tool.inputSchema, `${tool.name} inputSchema`);
            } catch (cause) {
              throw new CapabilityError(
                "MCP tool inputSchema is outside the supported schema subset.",
                "CAPABILITY_INVALID_DESCRIPTOR",
                { cause, serverId: server.id, outcome: "failed" },
              );
            }
          }
          if (tool.annotations !== undefined && !isPlainObject(tool.annotations)) {
            throw new CapabilityError(
              "MCP tool annotations must be an object.",
              "CAPABILITY_INVALID_DESCRIPTOR",
              { serverId: server.id, outcome: "failed" },
            );
          }
          if (tool.inputSchema !== undefined) {
            try {
              toolSchemas.set(tool.name, JSON.parse(JSON.stringify(tool.inputSchema)));
            } catch {
              toolSchemas.delete(tool.name);
            }
          }
          tools.push(
            Object.freeze({
              name: tool.name,
              description: tool.description ?? "",
              inputSchema: tool.inputSchema,
              annotations: tool.annotations,
            }),
          );
        }
        cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
        if (cursor === undefined) break;
        if (page === maxPages - 1) {
          throw new McpError("MCP tools/list pagination exceeded the maximum pages.", "MCP_PROTOCOL_ERROR", {
            serverId: server.id,
            outcome: "failed",
          });
        }
      }
      return Object.freeze(tools);
    },
    /** Invoke a tool. Returns the validated MCP result object. */
    async callTool(name, args, { signal } = {}) {
      assertOpen();
      if (!initialized) {
        throw new McpError("MCP client must initialize before calling tools.", "MCP_PROTOCOL_ERROR", {
          serverId: server.id,
          outcome: "failed",
        });
      }
      if (typeof name !== "string" || name.trim() === "" || !isPlainObject(args)) {
        throw new McpError("MCP tool invocation requires a tool name and argument object.", "MCP_PROTOCOL_ERROR", {
          serverId: server.id,
          outcome: "failed",
        });
      }
      const result = await request("tools/call", { name, arguments: args }, { signal });
      // 2026-07-28 MRTR: an InputRequiredResult is not a tool result. It is
      // discriminated solely by `resultType: "input_required"` and may carry
      // inputRequests, requestState, or both — detection must not depend on
      // inputRequests being present. This client never answers embedded
      // input requests and never resubmits the call.
      if (result.resultType === "input_required") {
        throw new McpError(
          "MCP server returned an input_required result (multi-round-trip); this runtime does not answer input requests and did not resubmit the call.",
          "MCP_INPUT_REQUIRED",
          { serverId: server.id, outcome: "unknown" },
        );
      }
      if (result.content !== undefined && !Array.isArray(result.content)) {
        throw new McpError("MCP tool result content must be an array.", "MCP_PROTOCOL_ERROR", {
          serverId: server.id,
          outcome: "failed",
        });
      }
      if (Array.isArray(result.content)) {
        for (const item of result.content) {
          if (!isPlainObject(item) || typeof item.type !== "string") {
            throw new McpError("MCP tool result content items must be typed objects.", "MCP_PROTOCOL_ERROR", {
              serverId: server.id,
              outcome: "failed",
            });
          }
        }
      }
      if (result.structuredContent !== undefined && !isPlainObject(result.structuredContent)) {
        throw new McpError("MCP structuredContent must be an object.", "MCP_PROTOCOL_ERROR", {
          serverId: server.id,
          outcome: "failed",
        });
      }
      if (result.isError !== undefined && typeof result.isError !== "boolean") {
        throw new McpError("MCP tool result isError must be a boolean.", "MCP_PROTOCOL_ERROR", {
          serverId: server.id,
          outcome: "failed",
        });
      }
      return result;
    },
    /**
     * Best-effort close. Legacy era: HTTP DELETE session termination when a
     * session id exists. Modern era is stateless (no sessions), so closing
     * is local state only. Never throws for transport issues.
     */
    async close({ signal } = {}) {
      if (closed) return;
      closed = true;
      if (sessionId !== null && typeof fetchFn === "function") {
        try {
          await fetchFn(server.endpoint, {
            method: "DELETE",
            headers: { "Mcp-Session-Id": sessionId },
            signal,
            credentials: "omit",
          });
        } catch {
          // Session termination is best-effort; local state is already closed.
        }
      }
    },
  });
}

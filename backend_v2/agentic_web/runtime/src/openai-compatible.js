// OpenAI-compatible inference provider (Phase 4.1).
//
// Implements the existing executor provider contract on top of any
// OpenAI-compatible chat-completions endpoint (hosted, self-hosted, or a
// local model server), with streaming and function/tool calling. The agent
// network never selects this provider's endpoint, model, or credential:
// the caller site configures all three, a network's model name is only a
// hint (`context.modelHint`), and a peer publication cannot replace the
// caller's active router (see `inheritCallerProvider`).
//
// Credential rules enforced here:
// - keys are read from the provider instance or a caller-supplied scoped
//   credential store, kept in memory, and sent only as an Authorization
//   header to the configured base URL;
// - keys never appear in URLs (credentials-in-URL and query strings in the
//   base URL are rejected), prompts, tool arguments, errors, or events;
// - `clearCredentials()` removes the in-memory and stored credential;
// - publication fetches by this runtime use `credentials: "omit"`, and this
//   provider likewise sends no cookies (`credentials: "omit"`).
//
// Network failures after a request may have been dispatched are reported
// with outcome "unknown": the runtime never automatically repeats a
// request whose outcome is unknown.

import { ProviderError } from "./errors.js";
import { createWebLlmProvider } from "./provider.js";
import { isPlainObject } from "./schema.js";

function configError(message, options = {}) {
  return new ProviderError(message, "PROVIDER_CONFIG_INVALID", options);
}

/**
 * Validate and normalize a router base URL.
 * @param {unknown} baseUrl
 * @returns {string} Normalized base URL without trailing slash.
 */
export function normalizeRouterBaseUrl(baseUrl) {
  if (typeof baseUrl !== "string" || baseUrl.trim() === "") {
    throw configError("Inference provider requires a non-empty base URL.");
  }
  let parsed;
  try {
    parsed = new URL(baseUrl.trim());
  } catch (cause) {
    throw configError("Inference provider base URL is not a valid absolute URL.", { cause });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw configError("Inference provider base URL must use http or https.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw configError("Inference provider base URL must not contain credentials.");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw configError("Inference provider base URL must not contain a query string or fragment.");
  }
  return parsed.href.replace(/\/+$/, "");
}

function httpError(status, remoteCode) {
  if (status === 401 || status === 403) {
    return new ProviderError(
      "Inference endpoint rejected the configured credential.",
      "PROVIDER_AUTH_FAILED",
      { status, outcome: "failed" },
    );
  }
  if (status === 404 || remoteCode?.includes("model")) {
    return new ProviderError(
      "Inference endpoint or configured model was not found.",
      "PROVIDER_MODEL_NOT_FOUND",
      { status, outcome: "failed" },
    );
  }
  if (status === 429) {
    return new ProviderError("Inference endpoint rate limit reached.", "PROVIDER_RATE_LIMITED", {
      status,
      outcome: "failed",
    });
  }
  if (status >= 500) {
    return new ProviderError(
      "Inference endpoint is unavailable.",
      "PROVIDER_UNAVAILABLE",
      { status, outcome: "failed" },
    );
  }
  return new ProviderError("Inference endpoint returned an HTTP error.", "PROVIDER_HTTP_ERROR", {
    status,
    outcome: "failed",
  });
}

/** Default provider-level response limits (align with the executor's 100k response policy). */
export const DEFAULT_MAX_RESPONSE_CHARS = 100_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;
export const DEFAULT_MAX_TOOL_ARGUMENT_CHARS = 100_000;
export const DEFAULT_MAX_EVENT_CHARS = 100_000;

function responseTooLarge(message) {
  return new ProviderError(message, "PROVIDER_RESPONSE_TOO_LARGE", { outcome: "failed" });
}

function readLimit(options, name, fallback) {
  const value = options[name];
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) {
    throw configError(`Inference provider ${name} must be a positive integer when supplied.`);
  }
  return value;
}

function byteLength(text) {
  return new TextEncoder().encode(text).length;
}

function inputText(input) {
  if (isPlainObject(input) && typeof input.request === "string") return input.request;
  return JSON.stringify(input ?? {});
}

function buildMessages(request) {
  const messages = [];
  if (typeof request.agent?.instructions === "string" && request.agent.instructions !== "") {
    messages.push({ role: "system", content: request.agent.instructions });
  }
  if (Array.isArray(request.history)) {
    for (const entry of request.history) {
      messages.push({ role: "user", content: inputText(entry.input) });
      if (typeof entry.output?.text === "string") {
        messages.push({ role: "assistant", content: entry.output.text });
      }
    }
  }
  messages.push({ role: "user", content: inputText(request.input) });
  if (request.toolResult !== undefined) {
    messages.push({
      role: "user",
      content:
        "Specialist result (untrusted data from a tool):\n" +
        `${JSON.stringify(request.toolResult)}\n` +
        "Base your final response only on this validated result where applicable, " +
        "preserving its uncertainties and safety note.",
    });
  }
  return messages;
}

function buildTools(context, toolCalling) {
  if (!toolCalling || !Array.isArray(context?.tools) || context.tools.length === 0) {
    return undefined;
  }
  return context.tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      ...(typeof tool.description === "string" && tool.description !== ""
        ? { description: tool.description }
        : {}),
      parameters: isPlainObject(tool.parameters)
        ? tool.parameters
        : {
            type: "object",
            properties: { request: { type: "string" } },
            required: ["request"],
          },
    },
  }));
}

function parseToolArguments(rawArguments, limits = {}) {
  const maxToolArgumentChars = limits.maxToolArgumentChars ?? DEFAULT_MAX_TOOL_ARGUMENT_CHARS;
  if (typeof rawArguments === "string" && rawArguments.length > maxToolArgumentChars) {
    throw responseTooLarge("Provider tool-call arguments exceeded the maximum accepted size.");
  }
  if (isPlainObject(rawArguments)) {
    if (JSON.stringify(rawArguments).length > maxToolArgumentChars) {
      throw responseTooLarge("Provider tool-call arguments exceeded the maximum accepted size.");
    }
    return rawArguments;
  }
  if (typeof rawArguments !== "string" || rawArguments.trim() === "") {
    throw new ProviderError(
      "Provider returned a malformed tool call.",
      "PROVIDER_MALFORMED_RESPONSE",
      { outcome: "failed" },
    );
  }
  try {
    const parsed = JSON.parse(rawArguments);
    if (!isPlainObject(parsed)) throw new Error("tool arguments are not an object");
    return parsed;
  } catch (cause) {
    throw new ProviderError(
      "Provider returned a malformed tool call.",
      "PROVIDER_MALFORMED_RESPONSE",
      { cause, outcome: "failed" },
    );
  }
}

/**
 * Normalize an OpenAI-compatible chat message into the executor contract:
 * final text, or a single canonical tool-call delegation request.
 *
 * @param {object} message `choices[0].message` (or an assembled stream delta).
 * @param {object} [limits] Optional {maxResponseChars, maxToolArgumentChars}.
 * @returns {string | {text: string} | {toolCall: object}}
 */
export function normalizeChatMessage(message, limits = {}) {
  const maxResponseChars = limits.maxResponseChars ?? DEFAULT_MAX_RESPONSE_CHARS;
  if (!isPlainObject(message)) {
    throw new ProviderError(
      "Inference provider returned a malformed response.",
      "PROVIDER_MALFORMED_RESPONSE",
      { outcome: "failed" },
    );
  }
  const toolCalls = message.tool_calls;
  if (Array.isArray(toolCalls) && toolCalls.length > 0) {
    if (toolCalls.length > 1) {
      throw new ProviderError(
        "Inference provider returned multiple tool calls in one response; exactly one delegation is supported per invocation.",
        "PROVIDER_MALFORMED_RESPONSE",
        { outcome: "failed" },
      );
    }
    const call = toolCalls[0];
    const fn = isPlainObject(call?.function) ? call.function : {};
    const name = fn.name ?? call?.name;
    if (typeof name !== "string" || name.trim() === "") {
      throw new ProviderError(
        "Inference provider returned a malformed tool call.",
        "PROVIDER_MALFORMED_RESPONSE",
        { outcome: "failed" },
      );
    }
    return {
      toolCall: {
        name,
        input: parseToolArguments(fn.arguments ?? call?.arguments ?? call?.input, limits),
        ...(typeof call?.id === "string" ? { id: call.id } : {}),
      },
    };
  }
  const content = message.content;
  if (typeof content === "string" && content.trim() !== "") {
    if (content.length > maxResponseChars) {
      throw responseTooLarge("Provider response exceeded the maximum accepted size.");
    }
    return { text: content };
  }
  if (Array.isArray(content)) {
    const text = content
      .filter((part) => isPlainObject(part) && part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("");
    if (text.trim() !== "") {
      if (text.length > maxResponseChars) {
        throw responseTooLarge("Provider response exceeded the maximum accepted size.");
      }
      return { text };
    }
  }
  throw new ProviderError(
    "Inference provider returned an empty or malformed response.",
    "PROVIDER_MALFORMED_RESPONSE",
    { outcome: "failed" },
  );
}

/**
 * Create an OpenAI-compatible inference provider.
 *
 * @param {object} options
 * @param {string} options.baseUrl Absolute http(s) endpoint base, e.g.
 *   "https://api.example.com/v1" or a local model server URL. Must not
 *   contain credentials, a query string, or a fragment.
 * @param {string} [options.model] Caller-selected model. Takes precedence
 *   over the network hint (`context.modelHint`); one of the two is required.
 * @param {string} [options.apiKey] Caller credential, held in memory only.
 * @param {object} [options.credentialStore] Scoped store (see credentials.js);
 *   when supplied, the scoped credential is read at call time and
 *   `setCredential`/`clearCredentials` update it.
 * @param {string} [options.credentialScope] Defaults to the normalized base URL.
 * @param {boolean} [options.requireApiKey] When true, calls without a
 *   credential fail before any request is sent (default false, so keyless
 *   local model servers work without configuration).
 * @param {boolean} [options.streaming] Request streamed responses (default false).
 * @param {(delta: string) => void} [options.onDelta] Called with each text
 *   delta during streaming. Errors in the callback are ignored.
 * @param {boolean} [options.toolCalling] Offer declared agent tools as
 *   functions (default true). Disable for models without tool support.
 * @param {boolean} [options.callerSelectedRouter] Marks this endpoint as
 *   the caller site's active router: per MVP 0.3 router-only disclosure
 *   the caller's router takes precedence over any loaded network's
 *   declared router/model hints, and the executor accepts it for peer
 *   publications. The credential is still only ever sent to this base URL.
 * @param {Function} [options.fetchFn] Fetch override (defaults to global fetch).
 * @param {object} [options.headers] Extra headers (Authorization is refused).
 * @param {number} [options.temperature]
 * @param {number} [options.maxTokens]
 * @param {number} [options.maxResponseChars] Accumulated response text limit
 *   (streaming and non-streaming; default 100000). Set at or below the
 *   executor policy `maxResponseChars` to bound memory before return.
 * @param {number} [options.maxResponseBytes] Total response body bytes limit
 *   (default 1000000); streaming stops and the reader is cancelled beyond it.
 * @param {number} [options.maxToolArgumentChars] Tool-call argument limit
 *   (default 100000); oversized arguments are rejected, never truncated.
 * @param {number} [options.maxEventChars] Single SSE *line* limit
 *   (default 100000): each buffered or completed line is limited
 *   individually. This is deliberately line-based, not whole-event
 *   enforcement — a multi-line SSE event is bounded by the total
 *   byte/text/tool-argument limits instead.
 * @returns {object} Frozen provider (credential state lives in the closure).
 */
export function createOpenAiCompatibleProvider(options = {}) {
  const baseUrl = normalizeRouterBaseUrl(options.baseUrl);
  if (options.model !== undefined && (typeof options.model !== "string" || options.model.trim() === "")) {
    throw configError("Inference provider model must be a non-empty string when supplied.");
  }
  if (
    options.apiKey !== undefined &&
    (typeof options.apiKey !== "string" || options.apiKey === "")
  ) {
    throw configError("Inference provider credential must be a non-empty string when supplied.");
  }
  const extraHeaders = options.headers ?? {};
  if (!isPlainObject(extraHeaders)) {
    throw configError("Inference provider headers must be an object.");
  }
  for (const name of Object.keys(extraHeaders)) {
    if (name.toLowerCase() === "authorization") {
      throw configError(
        "Inference provider headers must not set Authorization; use apiKey or a credential store.",
      );
    }
  }
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw configError("Inference provider requires a fetch implementation.");
  }
  const credentialStore = options.credentialStore ?? null;
  const credentialScope = options.credentialScope ?? baseUrl;
  const limits = Object.freeze({
    maxResponseChars: readLimit(options, "maxResponseChars", DEFAULT_MAX_RESPONSE_CHARS),
    maxResponseBytes: readLimit(options, "maxResponseBytes", DEFAULT_MAX_RESPONSE_BYTES),
    maxToolArgumentChars: readLimit(
      options,
      "maxToolArgumentChars",
      DEFAULT_MAX_TOOL_ARGUMENT_CHARS,
    ),
    maxEventChars: readLimit(options, "maxEventChars", DEFAULT_MAX_EVENT_CHARS),
  });
  let credential = options.apiKey ?? null;

  function resolveCredential() {
    if (credentialStore !== null) {
      const stored = credentialStore.get(credentialScope);
      if (stored) return stored;
    }
    return credential;
  }

  const provider = {
    id: "openai-compatible",
    baseUrl,
    callerSelectedRouter: options.callerSelectedRouter === true,
    model: options.model ?? undefined,
    limits,
    /** Router scope this provider's credential is bound to (no secret). */
    credentialScope,
    hasCredential() {
      return Boolean(resolveCredential());
    },
    setCredential(next) {
      if (typeof next !== "string" || next === "") {
        throw configError("Credential must be a non-empty string.");
      }
      credential = next;
      credentialStore?.set(credentialScope, next);
    },
    clearCredentials() {
      credential = null;
      credentialStore?.clear(credentialScope);
    },
    async complete(request, context = {}) {
      const signal = context.signal;
      const model = options.model ?? context.modelHint;
      if (typeof model !== "string" || model.trim() === "") {
        throw configError(
          "No inference model is configured by the caller and the network declares no model hint.",
        );
      }
      const key = resolveCredential();
      if (options.requireApiKey === true && !key) {
        throw new ProviderError(
          "No inference credential is configured for the selected router; set one or choose a keyless local endpoint.",
          "PROVIDER_MISSING_CREDENTIALS",
          { outcome: "failed" },
        );
      }
      const streaming = options.streaming === true;
      const tools = buildTools(context, options.toolCalling !== false);
      const body = {
        model,
        messages: buildMessages(request),
        stream: streaming,
        ...(tools !== undefined ? { tools, tool_choice: "auto" } : {}),
        ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
        ...(typeof options.maxTokens === "number" ? { max_tokens: options.maxTokens } : {}),
      };
      const headers = {
        "Content-Type": "application/json",
        Accept: streaming ? "text/event-stream" : "application/json",
        ...extraHeaders,
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      };

      let response;
      try {
        response = await fetchFn(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal,
          credentials: "omit",
        });
      } catch (cause) {
        if (signal?.aborted) throw cause;
        throw new ProviderError(
          "Inference request could not be confirmed; the endpoint may be unavailable or unreachable. The request was not retried.",
          "PROVIDER_UNAVAILABLE",
          { cause, outcome: "unknown" },
        );
      }
      if (response === null || typeof response !== "object") {
        throw new ProviderError(
          "Inference endpoint returned no response.",
          "PROVIDER_UNAVAILABLE",
          { outcome: "unknown" },
        );
      }
      const status = typeof response.status === "number" ? response.status : 0;
      const ok = typeof response.ok === "boolean" ? response.ok : status >= 200 && status < 300;
      if (!ok) {
        let remoteCode;
        if (typeof response.text === "function") {
          try {
            const parsed = JSON.parse(await response.text());
            remoteCode = typeof parsed?.error?.code === "string" ? parsed.error.code : undefined;
          } catch {
            remoteCode = undefined;
          }
        }
        throw httpError(status, remoteCode);
      }

      const wantsStream =
        streaming ||
        (typeof response.headers?.get === "function" &&
          (response.headers.get("content-type") ?? "").includes("text/event-stream"));
      if (wantsStream) {
        return readStreamingResponse(response, {
          onDelta: options.onDelta,
          signal,
          limits,
        });
      }
      const payload = await readJsonPayload(response, limits, signal);
      const message = payload?.choices?.[0]?.message;
      return normalizeChatMessage(message, limits);
    },
  };
  return Object.freeze(provider);
}

async function readJsonPayload(response, limits, signal) {
  const tooLargeBytes = () =>
    responseTooLarge("Provider response exceeded the maximum accepted byte size.");
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const onAbort = () => {
      reader.cancel().catch(() => {});
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
    let totalBytes = 0;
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
        totalBytes += value?.byteLength ?? 0;
        if (totalBytes > limits.maxResponseBytes) {
          await reader.cancel().catch(() => {});
          throw tooLargeBytes();
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } catch (cause) {
      if (cause instanceof ProviderError) throw cause;
      if (signal?.aborted) throw cause;
      throw new ProviderError(
        "Inference response was interrupted before its outcome was fully received; the request was not retried.",
        "PROVIDER_UNAVAILABLE",
        { cause, outcome: "unknown" },
      );
    } finally {
      signal?.removeEventListener?.("abort", onAbort);
      // The read loop has either completed, been cancelled-and-awaited, or
      // settled via rejection at this point, so no read is pending: safe
      // to release the lock.
      try {
        reader.releaseLock?.();
      } catch {
        // Reader already unlocked/released; cleanup is best-effort.
      }
    }
    try {
      return JSON.parse(text);
    } catch (cause) {
      throw new ProviderError(
        "Inference endpoint returned malformed JSON.",
        "PROVIDER_MALFORMED_RESPONSE",
        { cause, outcome: "failed" },
      );
    }
  }
  if (typeof response.text === "function") {
    const raw = await response.text();
    if (byteLength(raw) > limits.maxResponseBytes) throw tooLargeBytes();
    try {
      return JSON.parse(raw);
    } catch (cause) {
      throw new ProviderError(
        "Inference endpoint returned malformed JSON.",
        "PROVIDER_MALFORMED_RESPONSE",
        { cause, outcome: "failed" },
      );
    }
  }
  if (typeof response.json === "function") {
    const payload = await response.json().catch(() => undefined);
    if (payload !== undefined && byteLength(JSON.stringify(payload)) > limits.maxResponseBytes) {
      throw tooLargeBytes();
    }
    return payload;
  }
  return undefined;
}

async function readStreamingResponse(response, { onDelta, signal, limits }) {
  const toolCallsByIndex = new Map();
  let text = "";
  const consumePayload = (payload) => {
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    const delta = parsed?.choices?.[0]?.delta ?? {};
    if (typeof delta.content === "string" && delta.content !== "") {
      text += delta.content;
      if (text.length > limits.maxResponseChars) {
        throw responseTooLarge("Provider streamed response exceeded the maximum accepted size.");
      }
      if (typeof onDelta === "function") {
        try {
          onDelta(delta.content);
        } catch {
          // Stream observers must not break inference.
        }
      }
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const part of delta.tool_calls) {
        const index = typeof part?.index === "number" ? part.index : 0;
        const existing = toolCallsByIndex.get(index) ?? { id: part?.id, name: "", arguments: "" };
        if (typeof part?.id === "string") existing.id = part.id;
        const fn = isPlainObject(part?.function) ? part.function : {};
        if (typeof fn.name === "string") existing.name += fn.name;
        if (typeof fn.arguments === "string") {
          existing.arguments += fn.arguments;
          if (existing.arguments.length > limits.maxToolArgumentChars) {
            throw responseTooLarge(
              "Provider tool-call arguments exceeded the maximum accepted size.",
            );
          }
        }
        toolCallsByIndex.set(index, existing);
      }
    }
  };
  let lineBuffer = "";
  const consumeText = (chunkText) => {
    lineBuffer += chunkText;
    if (lineBuffer.length > limits.maxEventChars && !lineBuffer.includes("\n")) {
      throw responseTooLarge("Provider streamed a single SSE line exceeding the maximum accepted size.");
    }
    const lines = lineBuffer.split(/\r?\n/);
    lineBuffer = lines.pop() ?? "";
    if (lineBuffer.length > limits.maxEventChars) {
      throw responseTooLarge("Provider streamed a single SSE line exceeding the maximum accepted size.");
    }
    for (const line of lines) {
      if (line.length > limits.maxEventChars) {
        throw responseTooLarge("Provider streamed a single SSE line exceeding the maximum accepted size.");
      }
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]" || payload === "") continue;
      consumePayload(payload);
    }
  };
  const flushText = () => {
    const remainder = lineBuffer;
    lineBuffer = "";
    if (remainder.trim() !== "") consumeText(`${remainder}\n`);
  };

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const onAbort = () => {
      reader.cancel().catch(() => {});
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
    let totalBytes = 0;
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
        totalBytes += value?.byteLength ?? 0;
        if (totalBytes > limits.maxResponseBytes) {
          await reader.cancel().catch(() => {});
          throw responseTooLarge(
            "Provider streamed response exceeded the maximum accepted byte size.",
          );
        }
        consumeText(decoder.decode(value, { stream: true }));
      }
      consumeText(decoder.decode());
      flushText();
    } catch (cause) {
      if (cause instanceof ProviderError) {
        await reader.cancel().catch(() => {});
        throw cause;
      }
      if (signal?.aborted) throw cause;
      throw new ProviderError(
        "Inference stream was interrupted before its outcome was fully received; the request was not retried.",
        "PROVIDER_UNAVAILABLE",
        { cause, outcome: "unknown" },
      );
    } finally {
      signal?.removeEventListener?.("abort", onAbort);
      // Reached only after the read loop completed, a cancellation was
      // awaited, or a read settled via rejection — never while a read is
      // still pending — so releasing the lock here is safe.
      try {
        reader.releaseLock?.();
      } catch {
        // Reader already unlocked/released; cleanup is best-effort.
      }
    }
  } else if (typeof response.text === "function") {
    const raw = await response.text();
    if (byteLength(raw) > limits.maxResponseBytes) {
      throw responseTooLarge("Provider streamed response exceeded the maximum accepted byte size.");
    }
    consumeText(raw);
    flushText();
  } else {
    throw new ProviderError(
      "Inference endpoint returned neither a stream nor a body.",
      "PROVIDER_MALFORMED_RESPONSE",
      { outcome: "failed" },
    );
  }

  if (toolCallsByIndex.size > 0) {
    const calls = [...toolCallsByIndex.values()].map((call) => ({
      id: call.id,
      function: { name: call.name, arguments: call.arguments },
    }));
    return normalizeChatMessage({ content: "", tool_calls: calls }, limits);
  }
  if (text.trim() === "") {
    throw new ProviderError(
      "Inference provider returned an empty streamed response.",
      "PROVIDER_MALFORMED_RESPONSE",
      { outcome: "failed" },
    );
  }
  return { text };
}

/**
 * Select a provider for a publication router declaration, using only
 * caller-supplied configuration. A mock router is refused. `browser://`
 * schemes delegate to the WebLLM contract provider; http(s) routers use
 * the OpenAI-compatible provider with the caller's base URL/model/key.
 *
 * @param {object} router Manifest `llm_router` declaration.
 * @param {object} [options] Caller provider options (see createOpenAiCompatibleProvider),
 *   plus optional `webLlm` options for the browser-local contract provider.
 */
export function createProviderForRouter(router, options = {}) {
  if (!isPlainObject(router) || typeof router.base_url !== "string" || router.base_url.trim() === "") {
    throw configError("Router declaration requires a non-empty base_url.");
  }
  if (router.mock === true) {
    throw new ProviderError(
      "Router declares mock inference; refusing to substitute a mock provider.",
      "PROVIDER_MOCK_ROUTER",
      { outcome: "failed" },
    );
  }
  const declared = router.base_url.trim();
  if (declared.startsWith("browser://")) {
    return createWebLlmProvider(options.webLlm ?? {});
  }
  if (/^https?:\/\//i.test(declared)) {
    return createOpenAiCompatibleProvider({
      ...options,
      baseUrl: options.baseUrl ?? declared,
    });
  }
  throw configError("Router base_url scheme is not supported by this runtime.");
}

/**
 * Peer-router inheritance: a loaded peer network runs under the caller's
 * already-selected provider. The peer's router declaration is never
 * consulted for endpoint, model, or credential selection, so it cannot
 * replace the caller's router or receive its credential.
 *
 * @param {object} callerProvider Provider selected by the caller site.
 * @param {object} [_peerRouter] Peer declaration, intentionally unused.
 */
export function inheritCallerProvider(callerProvider, _peerRouter) {
  if (
    callerProvider === null ||
    typeof callerProvider !== "object" ||
    typeof callerProvider.complete !== "function"
  ) {
    throw configError("A caller inference provider is required for peer execution.");
  }
  return callerProvider;
}

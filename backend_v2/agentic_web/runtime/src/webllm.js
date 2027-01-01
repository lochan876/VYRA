// Browser-local WebLLM inference provider (Phase 9).
//
// Implements the existing provider contract (`complete(request, context)`)
// from `provider.js` with a real on-device model instead of the former
// fail-loud stub. The declared publication model is
// `Qwen2.5-0.5B-Instruct-q4f16_1-MLC` via the `browser://webllm` router;
// a caller-supplied `modelName` option or the executor's per-agent model
// hint takes precedence, then the declared default.
//
// Boundaries preserved:
// - This adapter is the ONLY inference path it provides: no mock provider,
//   no paid endpoint, and no fallback of any kind. Load/generation failures
//   are classified ProviderErrors; the runtime never pretends success.
// - The `@mlc-ai/web-llm` package is loaded lazily (dynamic import) only
//   when no `engineFactory` is injected, so this module stays
//   dependency-free and importable in Node-based tests. A caller site
//   serving the runtime in a browser supplies the package (bundle or
//   import map). Its absence is a classified error, never a silent stub.
// - First load performs network contact (model weights download, then the
//   browser caches them). On the default (non-injected) path a Phase 8
//   consent manager is REQUIRED: browser-environment checks run first,
//   then explicit scoped consent gates any network contact — a missing
//   manager fails with WEBLLM_CONSENT_REQUIRED and a denial with
//   WEBLLM_CONSENT_DENIED, in both cases before the factory is invoked.
//   An injected `engineFactory` is embedder-owned machinery (test seam);
//   a supplied consent manager is enforced there too. Inference itself
//   runs entirely on-device afterwards.
// - Message assembly mirrors the OpenAI-compatible provider exactly
//   (system instructions, bounded front-agent history, verbatim request
//   text, tool results framed as untrusted data). Stage suffixes ask the
//   model for the canonical delegation JSON object (front agent) or one
//   strict JSON object matching the specialist contract (specialist).
//   Structured validation remains the runtime's job (`delegation.js`):
//   invalid model output is rejected there, never presented as verified.
// - Generation is bounded (max_tokens, temperature 0 by default, internal
//   timeout) and honours the caller's AbortSignal; timed-out, cancelled,
//   truncated, and failed generations are classified distinctly and late
//   engine results are discarded.

import { ProviderError, isAbortError } from "./errors.js";
import { extractDelegationRequest } from "./delegation.js";

/** Declared publication model (`llm_config.model_name`). */
export const DEFAULT_WEBLLM_MODEL_ID = "Qwen2.5-0.5B-Instruct-q4f16_1-MLC";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function providerError(message, code, options = {}) {
  return new ProviderError(message, code, options);
}

function validatePositiveMs(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive finite number.`);
  }
  return value;
}

/** Mirror of the OpenAI-compatible provider's message assembly. */
function inputText(input) {
  if (isPlainObject(input) && typeof input.request === "string") return input.request;
  return JSON.stringify(input ?? {});
}

function buildMessages(request, stageSuffix) {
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
  if (stageSuffix) {
    messages.push({ role: "system", content: stageSuffix });
  }
  return messages;
}

function specialistSuffix() {
  return (
    "Respond with exactly one JSON object matching the structured output " +
    "contract in your instructions: the exact fields and types specified " +
    "there, including the exact safety_note string given there. No " +
    "markdown fences, no commentary, and no additional fields."
  );
}

function frontAgentSuffix(context) {
  const tools = Array.isArray(context?.tools)
    ? context.tools.map((tool) => tool?.name).filter((name) => typeof name === "string")
    : [];
  if (tools.length === 0) return null;
  return (
    `If this request requires one of your declared specialists (${tools.join(", ")}), ` +
    'respond with exactly one JSON object of the form {"delegation":{"agent":"<specialist name>","input":{...}}}. ' +
    "Copy any supplied report text into the delegation input exactly, character for character. " +
    "Otherwise respond with plain final text and no JSON."
  );
}

/**
 * Race a promise against an AbortSignal and a timeout. First settlement
 * wins; late results/rejections are observed and discarded.
 */
function raceWithSignal(promise, signal, timeoutMs, makeTimeoutError, makeCancelledError) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let onAbort = null;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      settle(value);
    };
    Promise.resolve(promise).then(
      (value) => finish(resolve, value),
      (cause) => finish(reject, cause),
    );
    if (signal) {
      onAbort = () => finish(reject, makeCancelledError());
      if (signal.aborted) {
        finish(reject, makeCancelledError());
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    if (timeoutMs !== undefined && timeoutMs !== null) {
      timer = setTimeout(() => finish(reject, makeTimeoutError()), timeoutMs);
    }
  });
}

async function assertBrowserEnvironment() {
  if (typeof window !== "undefined" && window.isSecureContext === false) {
    throw providerError(
      "Browser-local inference requires a secure context (HTTPS or localhost).",
      "WEBLLM_INSECURE_CONTEXT",
      { outcome: "failed" },
    );
  }
  if (typeof navigator === "undefined" || !("gpu" in navigator)) {
    throw providerError(
      "This browser does not expose WebGPU, which browser-local inference requires.",
      "WEBLLM_WEBGPU_UNAVAILABLE",
      { outcome: "failed" },
    );
  }
  try {
    const adapter = await navigator.gpu.requestAdapter({
      powerPreference: "high-performance",
    });
    if (!adapter) throw new Error("no adapter");
  } catch {
    throw providerError(
      "No compatible WebGPU adapter is available in this browser.",
      "WEBLLM_WEBGPU_UNAVAILABLE",
      { outcome: "failed" },
    );
  }
}

async function defaultEngineFactory(modelId, hooks) {
  let webllm;
  try {
    webllm = await import("@mlc-ai/web-llm");
  } catch (cause) {
    throw providerError(
      "The @mlc-ai/web-llm package is unavailable; the caller site must supply it (bundle or import map).",
      "WEBLLM_DEPENDENCY_UNAVAILABLE",
      { outcome: "failed", cause },
    );
  }
  if (typeof webllm?.CreateMLCEngine !== "function") {
    throw providerError(
      "The supplied @mlc-ai/web-llm package does not expose CreateMLCEngine.",
      "WEBLLM_DEPENDENCY_UNAVAILABLE",
      { outcome: "failed" },
    );
  }
  return webllm.CreateMLCEngine(modelId, {
    initProgressCallback: hooks.initProgressCallback,
  });
}

/**
 * Create the browser-local WebLLM provider for `browser://webllm`.
 *
 * @param {object} [options]
 * @param {string} [options.modelName] Model id override (defaults to the
 *   executor model hint, then the declared publication model).
 * @param {Function} [options.engineFactory] Test seam:
 *   `(modelId, { initProgressCallback }) => Promise<engine>` where engine
 *   exposes `chat.completions.create({messages, temperature, max_tokens})`
 *   and optionally `unload()`. When injected, browser-environment checks
 *   are skipped (the factory fully replaces engine creation).
 * @param {object} [options.consentManager] Phase 8 consent manager.
 *   Required on the default (non-injected) path: scoped consent gates
 *   first-load model download, and loading without one fails with
 *   `WEBLLM_CONSENT_REQUIRED`.
 * @param {number} [options.loadTimeoutMs] Model-load bound (default 300000).
 * @param {number} [options.generationTimeoutMs] Per-call generation bound
 *   (default 120000).
 * @param {number} [options.maxTokens] Generation token bound (default 1200).
 * @param {number} [options.temperature] Sampling temperature (default 0).
 * @param {Function} [options.onProgress] Model-load progress callback.
 * @returns {InferenceProvider & { dispose(): Promise<void> }}
 */
export function createWebLlmProvider(options = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("WebLLM provider options must be an object.");
  }
  const {
    modelName,
    engineFactory,
    consentManager,
    onProgress,
    maxTokens = 1200,
    temperature = 0,
  } = options;
  if (modelName !== undefined && (typeof modelName !== "string" || modelName === "")) {
    throw new TypeError("WebLLM modelName must be a non-empty string.");
  }
  if (engineFactory !== undefined && typeof engineFactory !== "function") {
    throw new TypeError("WebLLM engineFactory must be a function.");
  }
  if (
    consentManager !== undefined &&
    (consentManager === null ||
      typeof consentManager.requestModelDownloadConsent !== "function")
  ) {
    throw new TypeError(
      "WebLLM consentManager must expose requestModelDownloadConsent().",
    );
  }
  if (onProgress !== undefined && typeof onProgress !== "function") {
    throw new TypeError("WebLLM onProgress must be a function.");
  }
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 100000) {
    throw new TypeError("WebLLM maxTokens must be an integer between 1 and 100000.");
  }
  if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw new TypeError("WebLLM temperature must be a number between 0 and 2.");
  }
  const loadTimeoutMs = validatePositiveMs(options.loadTimeoutMs, "WebLLM loadTimeoutMs") ?? 300000;
  const generationTimeoutMs =
    validatePositiveMs(options.generationTimeoutMs, "WebLLM generationTimeoutMs") ?? 120000;

  let engine = null;
  let loadedModelId = null;
  let loadingPromise = null;

  const cancelledError = () =>
    providerError("Browser-local inference was cancelled by the caller.", "WEBLLM_CANCELLED", {
      outcome: "cancelled",
    });

  async function unloadQuietly(candidate) {
    try {
      if (candidate && typeof candidate.unload === "function") {
        await candidate.unload();
      }
    } catch {
      /* best-effort disposal only */
    }
  }

  async function loadEngine(modelId, signal) {
    if (engine !== null && loadedModelId === modelId) return engine;
    if (loadingPromise !== null) {
      // Share the in-flight load; this caller may still bail out via its
      // own signal without cancelling the shared load for others. If the
      // shared load was for a different model, retry for this model id
      // once it settles (never silently use another model's engine).
      const shared = await raceWithSignal(loadingPromise, signal, loadTimeoutMs, () =>
        providerError("Browser-local model loading timed out.", "WEBLLM_LOAD_TIMEOUT", {
          outcome: "timeout",
        }), cancelledError);
      if (loadedModelId === modelId) return shared;
      return loadEngine(modelId, signal);
    }
    loadingPromise = (async () => {
      try {
        if (engine !== null && loadedModelId !== modelId) {
          const stale = engine;
          engine = null;
          loadedModelId = null;
          await unloadQuietly(stale);
        }
        // Environment first (F-06): never ask for download consent when
        // this browser cannot run the model at all.
        if (!engineFactory) {
          await assertBrowserEnvironment();
        }
        if (consentManager) {
          const decision = await consentManager.requestModelDownloadConsent(
            {
              modelId,
              purpose: "Download the browser-local VYRA inference model (runs on-device afterwards).",
            },
            { signal },
          );
          if (!decision.granted) {
            throw providerError(
              "Browser-local model download was not consented to; no network contact was made.",
              "WEBLLM_CONSENT_DENIED",
              { outcome: "failed" },
            );
          }
        } else if (!engineFactory) {
          // F-02: the real download path cannot be reached consent-free.
          // (An injected engineFactory is the embedder's own engine — a
          // test seam or embedder-managed lifecycle — and remains the
          // caller's responsibility; when a manager is supplied it is
          // enforced on that path too, above.)
          throw providerError(
            "Browser-local model loading requires an explicitly supplied Phase 8 consent manager (consentManager option); no network contact was made.",
            "WEBLLM_CONSENT_REQUIRED",
            { outcome: "failed" },
          );
        }
        const factory = engineFactory ?? defaultEngineFactory;
        const created = await raceWithSignal(
          factory(modelId, {
            initProgressCallback: (report) => {
              try {
                onProgress?.(report);
              } catch {
                /* caller progress UI must never break loading */
              }
            },
          }),
          signal,
          loadTimeoutMs,
          () =>
            providerError("Browser-local model loading timed out.", "WEBLLM_LOAD_TIMEOUT", {
              outcome: "timeout",
            }),
          cancelledError,
        );
        if (!created || typeof created?.chat?.completions?.create !== "function") {
          throw providerError(
            "The model engine did not expose the expected chat completions interface.",
            "WEBLLM_LOAD_FAILED",
            { outcome: "failed" },
          );
        }
        engine = created;
        loadedModelId = modelId;
        return created;
      } catch (error) {
        engine = null;
        loadedModelId = null;
        if (error instanceof ProviderError) throw error;
        throw providerError(
          "Browser-local model loading failed.",
          "WEBLLM_LOAD_FAILED",
          { outcome: "failed", cause: error },
        );
      } finally {
        loadingPromise = null;
      }
    })();
    // Observe the shared load so a caller that stops waiting (timeout or
    // cancellation raced above) can never leave an unhandled rejection.
    loadingPromise.catch(() => {});
    return loadingPromise;
  }

  function mapOutput(text, stage) {
    const trimmed = text.trim();
    if (stage === "specialist") {
      // Return the parsed object when possible; otherwise return the raw
      // text so the runtime rejects it with its accurate specialist error.
      try {
        const parsed = JSON.parse(trimmed);
        if (isPlainObject(parsed)) return parsed;
      } catch {
        /* fall through to raw text */
      }
      return text;
    }
    if (trimmed === "") {
      throw providerError(
        "The browser-local model returned an empty response.",
        "PROVIDER_MALFORMED_RESPONSE",
        { outcome: "failed", stage },
      );
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (isPlainObject(parsed)) {
        const hasCapabilityProposal =
          "capabilityCall" in parsed || "capability" in parsed || "siteAction" in parsed;
        if (extractDelegationRequest(parsed) !== null || hasCapabilityProposal) {
          return parsed;
        }
      }
    } catch {
      /* plain final text */
    }
    return text;
  }

  async function complete(request, context) {
    if (!isPlainObject(request) || !isPlainObject(request.agent)) {
      throw providerError(
        "WebLLM provider received a malformed invocation request.",
        "WEBLLM_INVALID_REQUEST",
        { outcome: "failed" },
      );
    }
    const stage =
      typeof request.stage === "string"
        ? request.stage
        : typeof context?.stage === "string"
          ? context.stage
          : "front_agent";
    const modelId =
      modelName ??
      (typeof context?.modelHint === "string" && context.modelHint !== ""
        ? context.modelHint
        : DEFAULT_WEBLLM_MODEL_ID);
    const signal = context?.signal ?? undefined;

    const loaded = await loadEngine(modelId, signal);
    const suffix =
      stage === "specialist" ? specialistSuffix() : frontAgentSuffix(context);
    const messages = buildMessages(request, suffix);

    let result;
    try {
      result = await raceWithSignal(
        loaded.chat.completions.create({
          messages,
          temperature,
          max_tokens: maxTokens,
        }),
        signal,
        generationTimeoutMs,
        () =>
          providerError("Browser-local generation timed out.", "WEBLLM_TIMEOUT", {
            outcome: "timeout",
            stage,
          }),
        cancelledError,
      );
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (isAbortError(error) || signal?.aborted) throw cancelledError();
      throw providerError("Browser-local generation failed.", "WEBLLM_GENERATION_FAILED", {
        outcome: "failed",
        stage,
        cause: error,
      });
    }

    const choice = Array.isArray(result?.choices) ? result.choices[0] : undefined;
    const finishReason = choice?.finish_reason;
    if (typeof finishReason === "string" && finishReason !== "stop") {
      throw providerError(
        "The browser-local model did not finish its response normally; the incomplete output was discarded.",
        "WEBLLM_INCOMPLETE_OUTPUT",
        { outcome: "failed", stage },
      );
    }
    const content = choice?.message?.content;
    let text = "";
    if (typeof content === "string") text = content;
    else if (isPlainObject(content) && typeof content.text === "string") text = content.text;
    return mapOutput(text, stage);
  }

  async function dispose() {
    if (loadingPromise !== null) {
      try {
        await loadingPromise;
      } catch {
        /* disposal proceeds regardless */
      }
    }
    const current = engine;
    engine = null;
    loadedModelId = null;
    loadingPromise = null;
    await unloadQuietly(current);
  }

  return Object.freeze({
    id: "browser-webllm",
    baseUrl: "browser://webllm",
    modelName: modelName ?? DEFAULT_WEBLLM_MODEL_ID,
    complete,
    dispose,
  });
}

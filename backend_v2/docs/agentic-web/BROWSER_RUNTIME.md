# VYRA — Browser Runtime (Phases 4–5, Phase 4.1 MVP 0.3 conformance upgrade)

The runtime loads and validates the Phase 3 Agentic Web publication and executes the declared network in the browser through a caller-supplied inference-provider interface: first the front agent (Phase 4), and — when the front agent returns a delegation request — the declared specialist once, followed by a final front-agent response from the validated specialist result (Phase 5). Phase 4.1 adds a browser-native entry point (MVP Profile 0.3, §§1–6), a real OpenAI-compatible streaming/tool-calling provider, scoped caller credential handling, bounded history/concurrency/elapsed-time controls, and accurate operation outcomes — without changing the Phase 5 executor model or the Phase 3 publication artifacts.

Implementation lives in `backend_v2/agentic_web/runtime/` as plain ES modules with no build step and no third-party packages, suitable for serving directly from any static HTTPS host alongside the Phase 3 `public/` artifacts. It does not run site actions or MCP (Phase 6), contact peers (Phase 7), perform browser-local inference (Phase 9), or integrate with the existing frontend (Phase 12).

## 1. Runtime modules

| Module | Role |
|---|---|
| `src/index.js` | Public entry point; re-exports the documented API below. |
| `src/errors.js` | Error types with stable codes (`PublicationError`, `NetworkValidationError`, `InputValidationError`, `ProviderError`, `DelegationError`, `ExecutionError`, `CancelledError`). Messages name fields/agents only — never input values, report contents, instructions, or provider content. |
| `src/publication.js` | Publication loading: manifest fetch, network-entry selection, network JSON resolution, `links.json`, HTTP/JSON checks, identity checks. |
| `src/validate.js` | Network validation against the locked MVP Profile 0.2 model (front-agent resolution, references, cycles, models, limits). |
| `src/schema.js` | Supported input-schema subset and structured input validation. |
| `src/delegation.js` | Phase 5 delegation: canonical request shapes, authorization inputs, exact `REPORT TEXT` preservation checks, and the canonical specialist-output schema/validation. |
| `src/provider.js` | Provider contract, result normalization, the `browser://webllm` contract provider (Phase 9 boundary), and a deterministic test-only provider. |
| `src/browser.js` | Browser entry point: re-exports the public API for import from an ordinary web page (directly or via an import map). |
| `src/openai-compatible.js` | Phase 4.1 OpenAI-compatible provider: streaming and non-streaming chat completions, function/tool-call normalization into delegation requests, router selection, peer router inheritance, and classified provider errors. |
| `src/credentials.js` | Scoped, session-only credential store (plus a caller-controlled storage adapter); credentials are keyed by router base URL and are never enumerable. |
| `src/executor.js` | `createRuntime`, sessions, execution/orchestration lifecycle, shared budget, timeout, cancellation. |

## 2. Public API

```js
import {
  loadPublication,
  createRuntime,
  createWebLlmProvider,
} from "./src/index.js"; // path relative to how the runtime is served

// 1. Load + validate a publication (exactly one of baseUrl / manifestUrl).
const publication = await loadPublication({
  baseUrl: "https://example.org/agentic-web/",
  // fetchFn, signal, networkName, linksMode are optional; see publication.js.
});

// 2. Bind it to a provider and a caller execution policy.
const runtime = createRuntime({
  publication,
  provider: createWebLlmProvider(),
  policy: { maxSteps: 8, timeoutMs: 30_000, maxDelegationDepth: 1 },
});

// 3. Run the network in an isolated session.
const session = runtime.createSession();
const result = await session.execute(
  { request: "Question?\n\nREPORT TEXT\n<exact supplied report text>" },
  { signal }, // optional AbortSignal
);
// result: {
//   networkName, frontMan,
//   executedAgents: ["vyra_front_agent", "report_analysis_agent"],
//   output: { text },              // final front-agent response
//   specialistOutput,              // validated structured result, or null
//   delegated: true, stepsUsed, sessionId,
// }
```

Exports: `loadPublication`, `createRuntime`, `createWebLlmProvider`, `createDeterministicTestProvider`, `createOpenAiCompatibleProvider`, `createProviderForRouter`, `inheritCallerProvider`, `normalizeChatMessage`, `normalizeRouterBaseUrl`, `createSessionCredentialStore`, `createStorageCredentialStore`, `validateNetwork`, `resolveFrontManName`, `validateInputValue`, `validateParametersSchema`, `normalizeProviderResult`, `extractDelegationRequest`, `normalizeSpecialistOutput`, `validateSpecialistOutput`, `validateDelegationExactness`, `parseReportSection`, `SPECIALIST_OUTPUT_SCHEMA`, `SPECIALIST_SAFETY_NOTE`, `REPORT_ANALYSIS_AGENT`, and the error classes (including `DelegationError`).

Browser packaging: serve `backend_v2/agentic_web/runtime/src/` from any static HTTPS host next to (or remotely from) the publication, then import it from a normal page — directly (`./runtime/src/browser.js`) or with an import map alias `"vyra-runtime"` (see `examples/browser.html` for a complete standalone page; it is an example, not the project frontend). Package exports also expose `./browser`. The runtime source has no Node-only dependencies in execution paths: publication loading uses `fetch`/`URL`, execution uses `AbortSignal`/`setTimeout`, and session IDs use Web Crypto when available. No server-side agent execution service is required; CORS on the publication and inference origins remains the browser's own enforcement and is never bypassed.

## 3. Publication-loading lifecycle

1. Resolve the manifest URL from `baseUrl` (publication directory + `agent-manifest.json`) or a full `manifestUrl`; exactly one must be given.
2. Fetch the manifest with `Accept: application/json`; non-2xx and malformed JSON are hard failures.
3. Validate the manifest envelope: unique network names, non-empty `front_man`/`hocon`, and no mock `llm_router` (a mock router is rejected outright — there is no mock fallback anywhere in the runtime).
4. Select the network entry (explicit `networkName`, or the single declared entry; ambiguity is an error).
5. Resolve the entry's `hocon` reference against the manifest URL (http/https only) and fetch the network JSON.
6. Load `links.json` next to the manifest. Default `linksMode: "required"`; `"optional"` tolerates a missing file only when the manifest declares no `linking` metadata. A present-but-invalid links document always fails.
7. Validate the network (§4) and check identity: the resolved front agent must equal the manifest `front_man`, and a network `name`, when present, must equal the entry name.
8. Return a frozen publication object. Any failure raises `PublicationError`/`NetworkValidationError`; nothing is substituted.

## 4. Network validation

`validateNetwork` enforces, before any execution:

- top-level keys limited to `metadata`, `llm_config`, `max_steps`, `tools`;
- `max_steps` an integer in 1..1000;
- every agent: unique valid name, non-empty `instructions` without unresolved `${...}` substitutions, supported keys only (`class`/`toolbox` agents are rejected as out of scope);
- an effective model for every agent (agent-level or network-level `model_name`, non-empty, never the `mock-1` placeholder);
- `function.description` plus parameter schemas inside the supported subset (§5);
- `tools` references that resolve to declared agents, with no self-references, duplicates, or cycles;
- the front agent (official rule: first agent with instructions and no class/toolbox, else the first tool) must declare function parameters.

## 5. Input schemas

Only the subset used by the locked publication model is supported: `type: "object"` with named `properties`; each property declares `type` (`string`, `number`, `integer`, `boolean`, `array`, `object`) and may carry `description`, `items` (arrays), nested `properties`/`required` (objects), or a non-empty `enum`. Constructs outside this subset (`$ref`, `anyOf`, formats, patterns) are rejected rather than ignored. Caller input is validated strictly: missing required fields, wrong types, undeclared fields, `null` values, and empty required strings are `InputValidationError`s and never reach the provider. Delegation input is validated the same way against the specialist's parameters (§6).

## 6. Provider interface and orchestration lifecycle

A provider is `{ id, baseUrl?, complete(request, context) }`:

- `request`: frozen `{ agent, input, step, stage }`, where `agent` is a frozen copy `{ name, description, instructions, parameters }`, `input` is validated against that agent's parameters, `step` is the 1-based session step number, and `stage` is `"front_agent"`, `"specialist"`, or `"front_agent_final"`. Only the final front invocation also carries `toolResult` (the validated specialist output, as data).
- `context`: frozen `{ networkName, frontMan, router, maxSteps, stage, signal }`.
- Front-agent results: final text (`string` or `{ text }`), or one canonical delegation request — `{ delegation: { agent, input } }` (aliases: `delegate`, `toolCall`/`tool_call` with `name` + `input`/`arguments`/`args`, or `{ type: "delegation", agent, input }`; a JSON string encoding such a shape is also recognized). Anything else is `PROVIDER_MALFORMED_RESPONSE`.
- Specialist results: a structured JSON object, or a JSON string / `{ text }` encoding one, validated per §7 before use.

Execution per `session.execute(input, { signal })`:

1. **Front agent.** Input is validated against the front agent's parameters, then the provider is invoked (`stage: "front_agent"`). Final text completes the execution with `delegated: false` and `specialistOutput: null`.
2. **Delegation gate.** A delegation request is executed only if all checks pass, in order:
   - depth: `policy.maxDelegationDepth` (default 1) permits a delegation;
   - shape: target is a non-empty agent name and input is an object;
   - existence: the target exists in the validated network (`DELEGATION_UNKNOWN_AGENT` otherwise — no specialist is invoked);
   - authorization: the target is declared in the front agent's `tools` list (`DELEGATION_UNAUTHORIZED` otherwise, including the front agent itself);
   - schema: input validates against the specialist's parameters, with non-empty required strings (`DELEGATION_INVALID_INPUT`);
   - exactness: when both texts use the single `request` field, §8's preservation checks must pass (`DELEGATION_INVALID_INPUT`).
3. **Specialist.** The provider is invoked for the specialist (`stage: "specialist"`) with the validated delegation input. A delegation-shaped specialist result is recursive delegation and is rejected (`DELEGATION_RECURSIVE`) — only the front agent may delegate. Output is size-checked against the policy and validated per §7 (`SPECIALIST_OUTPUT_INVALID`); invalid output is never passed onward as verified analysis.
4. **Final front agent.** The provider is invoked again (`stage: "front_agent_final"`) with the original input plus the frozen validated `toolResult`. A second delegation request exceeds the depth limit (`DELEGATION_DEPTH_EXCEEDED`). Otherwise its text is the execution `output`, and the result carries `executedAgents` (front, specialist), `specialistOutput`, and `delegated: true`.

`createRuntime({ publication, provider, policy })`:

- re-validates the publication network (hand-assembled objects cannot bypass load-time checks, including reference resolution);
- requires a provider with `complete()` — no default, mock, or fallback provider is ever installed;
- rejects a provider whose fixed `baseUrl` serves neither the publication router nor its declared BYOK route;
- sets the effective step budget to `min(network.max_steps, policy.maxSteps)`. Every provider invocation in an execution consumes this one shared session budget — delegation never creates a new allowance, and a network/policy combination can never widen the caller's ceiling. Exhaustion at any stage is `EXECUTION_LIMIT_EXCEEDED` and no partial result is presented as final.

Policy: `maxSteps`, `timeoutMs` (per provider invocation), `maxResponseChars` (front text and serialized specialist output), `maxDelegationDepth` (default 1; 0 disables delegation; values above 1 do not enable deeper chains in this phase), and optional `onEvent`.

Errors (all without input/output contents): unauthorized/unknown delegation, invalid delegation input, invalid specialist output (`DelegationError`); provider failures at any stage (`PROVIDER_ERROR` with a `stage` property and the original `cause`); budget exhaustion (`EXECUTION_LIMIT_EXCEEDED`); caller cancellation (`EXECUTION_CANCELLED`); per-invocation timeout (`EXECUTION_TIMEOUT`). The caller's abort signal and timeout are propagated to every stage; a provider that settles after abort/timeout cannot complete the execution.

Sessions are fully independent (own step/counter state, `getState()`, `close()`); delegation state is per-execution. Optional `policy.onEvent` observers receive `execution.started/completed/failed/cancelled/timeout` and `delegation.started/completed` events carrying session/agent/stage/step identifiers only — never input, report text, or output — and a throwing observer cannot break execution.

Phase 4.1 additions to the same lifecycle:

- **Declared tools and model hint (`context.tools`, `context.modelHint`).** Each invocation's context lists the invoking agent's declared tools as `{name, description, parameters}` (names/parameters only — never other agents' instructions) and the effective model hint (agent-level, else network-level). Providers translate `context.tools` into model-visible function definitions; the executor remains the authorization authority for any resulting delegation.
- **Bounded conversation history.** A session retains completed exchanges (`{input, output, executedAgents}`) up to `policy.maxHistoryEntries` (default 20) and `policy.maxHistoryChars` (default 20,000), dropping oldest first, in memory only. History snapshots are carried only to front-agent invocations (`request.history`); a specialist never receives it — it sees only its delegation input, per the canonical contract. Results and `getState()` report `historyEntries`.
- **Bounded concurrency and elapsed time.** `policy.maxConcurrentExecutions` (default 1 per session; other sessions are unaffected) rejects excess in-flight executions with `EXECUTION_CONCURRENCY_LIMIT`. `policy.maxExecutionMs`, when set, bounds total elapsed time across all stages in addition to the per-invocation `timeoutMs`; the caller's `AbortSignal` propagates to every stage.
- **Accurate outcomes.** Successful results carry `outcome: "succeeded"`. Errors carry `outcome` (`failed`, `cancelled`, `timeout`, or `unknown`): a request dispatched to an inference endpoint whose response cannot be confirmed is `unknown` and is **never automatically repeated**; timeouts are reported as `timeout`, never as success. An HTTP/tool response alone is never claimed as a verified business outcome (write operations arrive only with Phase 6 site actions).

### 6.1 OpenAI-compatible provider, router selection, and credentials

`createOpenAiCompatibleProvider({ baseUrl, model?, apiKey? / credentialStore?, requireApiKey?, streaming?, onDelta?, toolCalling?, callerSelectedRouter?, fetchFn?, headers?, temperature?, maxTokens? })`:

- Sends OpenAI-compatible chat-completion requests (`POST {baseUrl}/chat/completions`) built from the agent instructions, validated input, front-only history, and — for the final front stage — the validated `toolResult` presented explicitly as untrusted tool data. Declared tools (`context.tools`) are offered as functions when `toolCalling` is enabled.
- Normalizes responses into the executor contract: text content becomes `{text}`; a single function/tool call becomes `{toolCall:{name,input}}`, which the executor then subject to the full Phase 5 authorization, exactness, budget, and specialist-validation gates. Multiple tool calls in one response are rejected. Streamed responses (SSE, via `ReadableStream` reader or a text body) are assembled incrementally, calling `onDelta` per text chunk; streamed tool-call arguments split across chunks are reassembled before parsing.
- Model selection: the caller-configured `model` wins; the network hint (`context.modelHint`) is only a fallback. Neither present → `PROVIDER_CONFIG_INVALID` before any request.
- Errors are classified without leaking credentials or response bodies: `PROVIDER_MISSING_CREDENTIALS` (required key absent; no request sent), `PROVIDER_AUTH_FAILED` (401/403), `PROVIDER_MODEL_NOT_FOUND` (404/model errors), `PROVIDER_RATE_LIMITED` (429), `PROVIDER_UNAVAILABLE` (5xx, or network failure with `outcome: "unknown"`), `PROVIDER_MALFORMED_RESPONSE`. Caller aborts propagate as aborts for the executor to classify.
- **Provider-level response limits** (in addition to, and compatible with, the executor's `maxResponseChars` policy — configure the provider at or below it to bound memory before any result returns): `maxResponseChars` (accumulated text, default 100,000, streaming and non-streaming), `maxResponseBytes` (total body bytes, default 1,000,000), `maxToolArgumentChars` (tool-call arguments, default 100,000), and `maxEventChars` (single SSE line, default 100,000; line-based — a multi-line SSE event is bounded by the total byte/text/tool limits, not by whole-event enforcement). Oversized responses are rejected deterministically with `PROVIDER_RESPONSE_TOO_LARGE` (`outcome: "failed"`): streaming stops, the reader is cancelled and its lock released in a finally block once no read is pending, tool arguments are never silently truncated, exact-boundary sizes pass, and nothing is retried. Caller cancellation aborts even a pending stream read.
- Other providers can be added against the same `complete(request, context)` contract without touching the executor.

`createProviderForRouter(router, callerOptions)` selects by the caller's configuration: `browser://` declarations return the WebLLM contract provider, http(s) declarations return the OpenAI-compatible provider, and a `mock: true` router is refused. `inheritCallerProvider(callerProvider, peerRouter)` returns the caller's provider unchanged and never consults the peer declaration — a peer network inherits the caller's active router (endpoint, model, credential) and cannot replace it or receive its key. The executor supports this directly: a provider marked `callerSelectedRouter: true` (the caller site's active router) takes precedence over a loaded publication's router/model hints, while unmarked providers must still match the publication's declared router or BYOK route. This is the minimal peer-compatibility fix in this phase; full cross-origin peer composition remains later work.

Credential boundaries (BYOK is optional; local keyless/OpenAI-compatible endpoints and the test suite need no key and no paid service):

- Credentials are held in memory on the provider instance and/or in a scoped store (`createSessionCredentialStore`, session-only by default; `createStorageCredentialStore` adapts caller-controlled storage only when the caller explicitly supplies it). Scopes are normalized router base URLs: a credential stored for one router is never returned for another.
- Keys are sent only as an `Authorization` header to the configured base URL, with `credentials: "omit"`; they never appear in URLs (credentials-in-URL, query, and fragment in base URLs are rejected at configuration time), prompts, instructions, network definitions, tool arguments, logs, events, or error messages. Custom `Authorization` headers in provider options are refused.
- `provider.setCredential(key)` rotates the scoped credential; `provider.clearCredentials()` removes it from the instance and store. `hasCredential()` reports presence without revealing the value. Session-store `clearAll()` clears every held credential. For storage-backed stores, `clearAll()`/`scopes()` are truthful: they work only when the adapter can enumerate prefixed keys (Web Storage `length`/`key(i)` or `keys()`/`entries()`, removing only this store's prefix) and otherwise throw instead of falsely reporting that all credentials were cleared; individual `clear(scope)` always works via `removeItem`.
- Publication fetches never carry inference credentials, so a peer site never receives the caller's key.

## 7. Structured specialist output

For the canonical `report_analysis_agent`, the runtime enforces the Phase 3 `specialist_output` schema exactly (`SPECIALIST_OUTPUT_SCHEMA`, mirroring `vyra_schemas.json`): precisely `summary` (string), `findings` (array of objects with exactly the string fields `label`, `value`, `unit`, `explanation`, `source_excerpt`), `terminology_explanations` (array of exactly `term`/`explanation` strings), `uncertainties` (array of strings), and `safety_note` equal to the exact canonical safety note. Extra/missing fields and wrong types are `SPECIALIST_OUTPUT_INVALID`. For any other delegated agent, the result must still be a structured JSON object. Validated output is deep-frozen (uncertainties and missing-information entries preserved verbatim) and is the only form in which specialist data reaches the final front invocation.

## 8. Exact delegation payload

The canonical contract (network instructions, unchanged) requires the single `request` text to contain the user's question quoted exactly, then a delimited `REPORT TEXT` section copying the supplied report text character-for-character. The runtime enforces this mechanically whenever the original front input and the delegation input both carry a string `request`:

- If the original contains a `REPORT TEXT` heading line, the delegation must contain one whose section content matches the supplied report exactly (blank lines around the section aside; internal content untouched), and must quote the original preamble (the question) exactly.
- If the original has no `REPORT TEXT` section, the delegation must contain the original request text exactly (summarizing, rewriting, omitting, or inventing text fails).

Violations are `DELEGATION_INVALID_INPUT` before the specialist is invoked; error messages never echo the texts.

## 9. Inference boundary: `browser://webllm`

The Phase 3 publication declares `llm_router.base_url: "browser://webllm"` with `mock: false`. `createWebLlmProvider()` declares that adapter boundary (fixed `baseUrl`, optional declared model name) but performs **no inference**: calling it fails with `WEBLLM_NOT_IMPLEMENTED` at whichever stage it is reached. Building the browser-local WebLLM adapter (model loading, WebGPU/secure-context requirements, emitting canonical delegation requests) is Phase 9 work.

The browser-executable inference path in this phase is the OpenAI-compatible provider (§6.1), usable with a publisher-funded endpoint operated by the caller site, a visitor's optional BYOK credential, or a local model server — no paid service is required by the runtime or its default test suite, and no third-party API is claimed free. `createDeterministicTestProvider` exists only for automated tests (`testOnly: true`, records calls); production code must supply a real provider explicitly. Deterministic- and fake-fetch provider tests prove runtime control flow, not any model's behavior.

## 10. Security boundaries

- Network instructions, provider results, and specialist output are untrusted data: validated as data, passed to the provider as agent definitions/tool results, and never executed as code. The runtime loads no downloaded JavaScript.
- Fetches use `credentials: "omit"`; no provider credential or private application data is read, stored, or emitted by the runtime, and error/event surfaces exclude input, report text, and output content.
- Caller policy always wins over network declarations (step budget shared across stages, delegation depth, timeout, response size); network-supplied values outside validated ranges are rejected.
- Delegation targets are resolved only against the validated publication and the front agent's declared `tools` list; undeclared agents cannot be invoked, and recursion/second delegations are rejected.
- Publication references must resolve to http(s) URLs; non-http(s) schemes (e.g. `javascript:`) are rejected.
- Credentials are scoped to the caller-selected router base URL, sent only there as a header, never placed in URLs/prompts/tool arguments, never sent to peer/publication origins (their fetches use `credentials: "omit"` and carry no Authorization), and clearable via `clearCredentials()`/the scoped store. Schema validation is not trust: published instructions remain untrusted input to the model.
- No peer-network requests and no MCP operations are initiated in this phase; the publication's closed peer policy is preserved and merely carried through. A peer network loaded by the caller inherits the caller's provider/router (§6.1) without gaining its credential.

## 11. Tests

Runtime tests use the Node.js built-in test runner with injected fake fetches and deterministic providers (no network, no server, no model):

```bash
cd backend_v2/agentic_web/runtime
npm test   # node --test tests/*.test.js
```

Coverage (77 tests): Phase 4 publication-loading, validation, and execution suites (unchanged), Phase 5 `tests/delegation.test.js`, plus Phase 4.1 `tests/openai-provider.test.js` and `tests/browser.test.js` — provider configuration validation; non-streaming normalization with caller-model precedence and credential containment; tool-call normalization and streamed delta/tool-argument assembly; router-selection and peer-inheritance behavior; scoped credential isolation and clearing; classified auth/model/rate/unavailable errors; provider-level streamed/non-streamed/tool-argument/event/byte limits, boundary sizes, reader cancellation with `releaseLock()` in finally blocks (only after reads settle — never during a pending read), pending-stream abort, and post-operation stream-unlocked assertions for success/overflow/interruption; truthful credential clearing (enumerable storage adapters clear all prefixed entries, non-enumerable adapters refuse bulk clearing while individual clear works); unknown-outcome non-retry; browser entry-point exports and a no-Node-references source scan; end-to-end execution against the real Phase 3 publication through the OpenAI-compatible provider with the credential present only on inference requests; bounded history (front-only), concurrency, and elapsed-time enforcement. Phase 5 coverage in `tests/delegation.test.js` includes successful front→specialist→front execution and exact payload delivery; canonical specialist resolution in the real Phase 3 publication; `toolCall`-shape delegation; exactness failures (altered/summarized/omitted/invented report text, altered question); unauthorized and unknown/missing targets; invalid specialist inputs and malformed delegation shapes; malformed/incomplete/wrongly-typed specialist output (missing fields, wrong types, wrong safety note, extra fields); provider failures at all three stages; shared budget enforcement (including depth 0 and network-ceiling precedence); timeout and cancellation propagation through the specialist stage; recursive and second-delegation rejection; session isolation; and event payloads free of input/output content.

No real browser binary or live inference endpoint was available in the verification environment: browser tests run the browser entry point against browser-standard globals (fetch injection, `AbortSignal`, streams, Web Crypto) under Node, and this limitation is recorded rather than overstated as in-browser evidence.

Existing Phase 1–3 compatibility is covered by the backend suites (see the Phase 4.1 report for exact commands): the Phase 3 publication tests load the same artifacts the runtime consumes, and `build_publication.py --check` confirms the generated files are unchanged.

## 12. Known limitations (later phases)

- **Single-step topology only:** delegation is front agent → one declared specialist → front agent, once per execution. Specialist-to-specialist chains and deeper orchestration are not implemented; attempts are rejected rather than partially executed.
- **No full peer composition:** cross-origin loading of a second site's network with consent flow is not implemented in this phase. The only peer compatibility provided is router inheritance (§6.1): a caller-selected provider runs any publication it is bound to, and the peer's router declaration cannot replace it or receive its credential.
- **No persistent credential storage by the runtime:** credentials are session-memory by default; persistence happens only if the caller explicitly passes its own storage adapter, whose lifecycle the caller controls.
- **No in-browser or live-endpoint evidence:** verification used injected fake fetches and Node browser-compatible globals; a real browser page against a live (local or hosted) OpenAI-compatible endpoint remains to be demonstrated by the caller site.
- **Prompt-level fidelity is the provider's job:** the runtime verifies the delegation text the provider returns, but cannot verify what a real model was prompted with internally. Emitting a canonical delegation request reliably (including exact report copying) remains a Phase 9 provider/adapter concern, unproven with any model.
- **No site actions or MCP (Phase 6), no peer execution (Phase 7):** `agent_mcp.available: false` and the closed peer policy are carried through untouched.
- **No consent/privacy engine (Phase 8):** beyond §10, user-consent flows and private-context isolation enforcement are later work.
- **No browser-local inference (Phase 9):** `browser://webllm` is a declared contract only; `createWebLlmProvider` fails loudly until the WebLLM adapter is built and proven in a real browser.
- **No medical document processing or medical execution (Phases 10–11)** and **no frontend integration (Phase 12):** the runtime is a standalone module for later static deployment (Phase 13); `backend_v2/agentic_web/public/` continues to be served as-is for local retrieval.
- Agent forms outside the supported subset (`class`/`toolbox` agents, richer schema constructs, connections) are rejected at validation rather than partially executed.

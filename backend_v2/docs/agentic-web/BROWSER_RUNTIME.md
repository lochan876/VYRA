# VYRA — Browser Runtime (Phase 4)

Phase 4 adds a small, dependency-free browser runtime that loads and validates the Phase 3 Agentic Web publication and executes its declared front agent through a caller-supplied inference-provider interface. It does not delegate to other agents, run site actions or MCP, contact peers, perform browser-local inference, or integrate with the existing frontend; those belong to later phases (see §7).

Implementation lives in `backend_v2/agentic_web/runtime/` as plain ES modules with no build step and no third-party packages, suitable for serving directly from any static HTTPS host alongside the Phase 3 `public/` artifacts.

## 1. Runtime modules

| Module | Role |
|---|---|
| `src/index.js` | Public entry point; re-exports the documented API below. |
| `src/errors.js` | Error types with stable codes (`PublicationError`, `NetworkValidationError`, `InputValidationError`, `ProviderError`, `ExecutionError`, `CancelledError`). Messages name fields/artifacts only — never input values, instructions, or provider content. |
| `src/publication.js` | Publication loading: manifest fetch, network-entry selection, network JSON resolution, `links.json`, HTTP/JSON checks, identity checks. |
| `src/validate.js` | Network validation against the locked MVP Profile 0.2 model (front-agent resolution, references, cycles, models, limits). |
| `src/schema.js` | Supported input-schema subset and structured input validation. |
| `src/provider.js` | Provider contract, result normalization, the `browser://webllm` contract provider (Phase 9 boundary), and a deterministic test-only provider. |
| `src/executor.js` | `createRuntime`, sessions, execution lifecycle, limits, timeout, cancellation. |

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
  policy: { maxSteps: 8, timeoutMs: 30_000 },
});

// 3. Run the declared front agent in an isolated session.
const session = runtime.createSession();
const result = await session.execute(
  { request: "Explain the terminology in this report." },
  { signal }, // optional AbortSignal
);
// result: { networkName, frontMan, executedAgents, output: { text }, stepsUsed, sessionId }
```

Exports: `loadPublication`, `createRuntime`, `createWebLlmProvider`, `createDeterministicTestProvider`, `validateNetwork`, `resolveFrontManName`, `validateInputValue`, `validateParametersSchema`, `normalizeProviderResult`, and the error classes.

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
- every agent: unique valid name, non-empty `instructions` without unresolved `${...}` substitutions, supported keys only (`class`/`toolbox` agents are rejected as out of Phase 4 scope);
- an effective model for every agent (agent-level or network-level `model_name`, non-empty, never the `mock-1` placeholder);
- `function.description` plus parameter schemas inside the supported subset (§5);
- `tools` references that resolve to declared agents, with no self-references, duplicates, or cycles;
- the front agent (official rule: first agent with instructions and no class/toolbox, else the first tool) must declare function parameters.

## 5. Input schemas

Only the subset used by the locked publication model is supported: `type: "object"` with named `properties`; each property declares `type` (`string`, `number`, `integer`, `boolean`, `array`, `object`) and may carry `description`, `items` (arrays), nested `properties`/`required` (objects), or a non-empty `enum`. Constructs outside this subset (`$ref`, `anyOf`, formats, patterns) are rejected rather than ignored. Caller input is validated strictly: missing required fields, wrong types, undeclared fields, `null` values, and empty required strings are `InputValidationError`s and never reach the provider.

## 6. Provider interface and execution lifecycle

A provider is `{ id, baseUrl?, complete(request, context) }`:

- `request`: frozen `{ agent: { name, description, instructions, parameters }, input, step }` — a copy of the front agent definition plus the validated input.
- `context`: frozen `{ networkName, frontMan, router, maxSteps, signal }`.
- Result: a non-empty string or `{ text }`; anything else is `PROVIDER_MALFORMED_RESPONSE`. Results over the policy `maxResponseChars` are likewise rejected.

`createRuntime({ publication, provider, policy })`:

- re-validates the publication network (hand-assembled objects cannot bypass load-time checks);
- requires a provider with `complete()` — no default, mock, or fallback provider is ever installed;
- rejects a provider whose fixed `baseUrl` serves neither the publication router nor its declared BYOK route;
- sets the effective step budget to `min(network.max_steps, policy.maxSteps)` — a network can never widen caller policy.

Per `session.execute(input, { signal })`: cancelled/closed sessions fail fast; input is validated against the front agent's parameters; the step budget is checked and consumed; the provider is called once with an internal abort signal combining the caller's signal and the policy timeout; provider errors propagate as `PROVIDER_ERROR` (cause preserved, input never echoed), caller aborts as `EXECUTION_CANCELLED`, and timeouts as `EXECUTION_TIMEOUT`. Phase 4 invokes only the front agent and reports `executedAgents: [frontMan]`; references to other agents are validated but not delegated to (Phase 5).

Sessions are fully independent (own step counter and completion/failure counters, `getState()`, `close()`). Optional `policy.onEvent` observers receive lifecycle events with identifiers and counters only — never input or output text — and a throwing observer cannot break execution.

## 7. Inference boundary: `browser://webllm`

The Phase 3 publication declares `llm_router.base_url: "browser://webllm"` with `mock: false`. `createWebLlmProvider()` declares that adapter boundary (fixed `baseUrl`, optional declared model name) but performs **no inference** in Phase 4: calling it fails with `WEBLLM_NOT_IMPLEMENTED`. Building the browser-local WebLLM adapter (model loading, WebGPU/secure-context requirements) is Phase 9 work. `createDeterministicTestProvider` exists only for automated tests (`testOnly: true`, records calls); production code must supply a real provider explicitly.

## 8. Security boundaries

- Network instructions and remote content are untrusted data: they are validated as data, passed to the provider as the agent definition, and never executed as code. The runtime loads no downloaded JavaScript.
- Fetches use `credentials: "omit"`; no provider credential or private application data is read, stored, or emitted by the runtime, and error/event surfaces exclude input and output content.
- Caller policy always wins over network declarations (step budget, timeout, response size); network-supplied values outside validated ranges are rejected.
- Publication references must resolve to http(s) URLs; non-http(s) schemes (e.g. `javascript:`) are rejected.
- No peer-network requests and no MCP operations are initiated in this phase; the publication's closed peer policy is preserved and merely carried through.

## 9. Tests

Runtime tests use the Node.js built-in test runner with injected fake fetches (no network, no server):

```bash
cd backend_v2/agentic_web/runtime
npm test   # node --test tests/*.test.js
```

Coverage: successful manifest/network loading and relative-URL resolution; HTTP errors and malformed JSON; missing manifest/network/links; incorrect network identity and front agent; mock-router rejection; invalid agent references, duplicates, cycles; invalid schemas and execution limits and models; front-agent execution through the provider boundary against both fixtures and the real Phase 3 artifacts; structured input validation; provider failures and malformed/oversized outputs; cancellation (pre-abort and mid-flight) and timeouts; session isolation and closed sessions; no-default/no-mock provider guarantees; router mismatch.

Existing Phase 1–3 compatibility is covered by the backend suites (see the Phase 4 report for exact commands): the Phase 3 publication tests load the same artifacts the runtime consumes, and `build_publication.py --check` confirms the generated files are unchanged.

## 10. Known limitations (later phases)

- **No delegation/orchestration (Phase 5):** only the front agent is invoked; its `tools` references are validated but not executed, so specialist output is never produced or claimed in Phase 4.
- **No site actions or MCP (Phase 6), no peer execution (Phase 7):** `agent_mcp.available: false` and the closed peer policy are carried through untouched.
- **No consent/privacy engine (Phase 8):** beyond the boundaries in §8, user-consent flows and private-context isolation enforcement are later work.
- **No browser-local inference (Phase 9):** `browser://webllm` is a declared contract only; `createWebLlmProvider` fails loudly until the WebLLM adapter is built and proven in a real browser.
- **No medical document processing or medical execution (Phases 10–11)** and **no frontend integration (Phase 12):** the runtime is a standalone module for later static deployment (Phase 13); `backend_v2/agentic_web/public/` continues to be served as-is for local retrieval.
- Agent forms outside the Phase 4 subset (`class`/`toolbox` agents, richer schema constructs, connections) are rejected at validation rather than partially executed.

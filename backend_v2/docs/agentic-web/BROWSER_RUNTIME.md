# VYRA — Browser Runtime (Phases 4–5)

The runtime loads and validates the Phase 3 Agentic Web publication and executes the declared network through a caller-supplied inference-provider interface: first the front agent (Phase 4), and — when the front agent returns a delegation request — the declared specialist once, followed by a final front-agent response from the validated specialist result (Phase 5).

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

Exports: `loadPublication`, `createRuntime`, `createWebLlmProvider`, `createDeterministicTestProvider`, `validateNetwork`, `resolveFrontManName`, `validateInputValue`, `validateParametersSchema`, `normalizeProviderResult`, `extractDelegationRequest`, `normalizeSpecialistOutput`, `validateSpecialistOutput`, `validateDelegationExactness`, `parseReportSection`, `SPECIALIST_OUTPUT_SCHEMA`, `SPECIALIST_SAFETY_NOTE`, `REPORT_ANALYSIS_AGENT`, and the error classes (including `DelegationError`).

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

## 7. Structured specialist output

For the canonical `report_analysis_agent`, the runtime enforces the Phase 3 `specialist_output` schema exactly (`SPECIALIST_OUTPUT_SCHEMA`, mirroring `vyra_schemas.json`): precisely `summary` (string), `findings` (array of objects with exactly the string fields `label`, `value`, `unit`, `explanation`, `source_excerpt`), `terminology_explanations` (array of exactly `term`/`explanation` strings), `uncertainties` (array of strings), and `safety_note` equal to the exact canonical safety note. Extra/missing fields and wrong types are `SPECIALIST_OUTPUT_INVALID`. For any other delegated agent, the result must still be a structured JSON object. Validated output is deep-frozen (uncertainties and missing-information entries preserved verbatim) and is the only form in which specialist data reaches the final front invocation.

## 8. Exact delegation payload

The canonical contract (network instructions, unchanged) requires the single `request` text to contain the user's question quoted exactly, then a delimited `REPORT TEXT` section copying the supplied report text character-for-character. The runtime enforces this mechanically whenever the original front input and the delegation input both carry a string `request`:

- If the original contains a `REPORT TEXT` heading line, the delegation must contain one whose section content matches the supplied report exactly (blank lines around the section aside; internal content untouched), and must quote the original preamble (the question) exactly.
- If the original has no `REPORT TEXT` section, the delegation must contain the original request text exactly (summarizing, rewriting, omitting, or inventing text fails).

Violations are `DELEGATION_INVALID_INPUT` before the specialist is invoked; error messages never echo the texts.

## 9. Inference boundary: `browser://webllm`

The Phase 3 publication declares `llm_router.base_url: "browser://webllm"` with `mock: false`. `createWebLlmProvider()` declares that adapter boundary (fixed `baseUrl`, optional declared model name) but performs **no inference**: calling it fails with `WEBLLM_NOT_IMPLEMENTED` at whichever stage it is reached. Building the browser-local WebLLM adapter (model loading, WebGPU/secure-context requirements, emitting canonical delegation requests) is Phase 9 work. `createDeterministicTestProvider` exists only for automated tests (`testOnly: true`, records calls); production code must supply a real provider explicitly. Deterministic-provider tests prove runtime control flow, not model behavior.

## 10. Security boundaries

- Network instructions, provider results, and specialist output are untrusted data: validated as data, passed to the provider as agent definitions/tool results, and never executed as code. The runtime loads no downloaded JavaScript.
- Fetches use `credentials: "omit"`; no provider credential or private application data is read, stored, or emitted by the runtime, and error/event surfaces exclude input, report text, and output content.
- Caller policy always wins over network declarations (step budget shared across stages, delegation depth, timeout, response size); network-supplied values outside validated ranges are rejected.
- Delegation targets are resolved only against the validated publication and the front agent's declared `tools` list; undeclared agents cannot be invoked, and recursion/second delegations are rejected.
- Publication references must resolve to http(s) URLs; non-http(s) schemes (e.g. `javascript:`) are rejected.
- No peer-network requests and no MCP operations are initiated in this phase; the publication's closed peer policy is preserved and merely carried through.

## 11. Tests

Runtime tests use the Node.js built-in test runner with injected fake fetches and deterministic providers (no network, no server, no model):

```bash
cd backend_v2/agentic_web/runtime
npm test   # node --test tests/*.test.js
```

Coverage (47 tests): Phase 4 publication-loading, validation, and execution suites (unchanged), plus Phase 5 `tests/delegation.test.js` — successful front→specialist→front execution and exact payload delivery; canonical specialist resolution in the real Phase 3 publication; `toolCall`-shape delegation; exactness failures (altered/summarized/omitted/invented report text, altered question); unauthorized and unknown/missing targets; invalid specialist inputs and malformed delegation shapes; malformed/incomplete/wrongly-typed specialist output (missing fields, wrong types, wrong safety note, extra fields); provider failures at all three stages; shared budget enforcement (including depth 0 and network-ceiling precedence); timeout and cancellation propagation through the specialist stage; recursive and second-delegation rejection; session isolation; and event payloads free of input/output content.

Existing Phase 1–3 compatibility is covered by the backend suites (see the Phase 5 report for exact commands): the Phase 3 publication tests load the same artifacts the runtime consumes, and `build_publication.py --check` confirms the generated files are unchanged.

## 12. Known limitations (later phases)

- **Single-step topology only:** delegation is front agent → one declared specialist → front agent, once per execution. Specialist-to-specialist chains and deeper orchestration are not implemented; attempts are rejected rather than partially executed.
- **Prompt-level fidelity is the provider's job:** the runtime verifies the delegation text the provider returns, but cannot verify what a real model was prompted with internally. Emitting a canonical delegation request reliably (including exact report copying) remains a Phase 9 provider/adapter concern, unproven with any model.
- **No site actions or MCP (Phase 6), no peer execution (Phase 7):** `agent_mcp.available: false` and the closed peer policy are carried through untouched.
- **No consent/privacy engine (Phase 8):** beyond §10, user-consent flows and private-context isolation enforcement are later work.
- **No browser-local inference (Phase 9):** `browser://webllm` is a declared contract only; `createWebLlmProvider` fails loudly until the WebLLM adapter is built and proven in a real browser.
- **No medical document processing or medical execution (Phases 10–11)** and **no frontend integration (Phase 12):** the runtime is a standalone module for later static deployment (Phase 13); `backend_v2/agentic_web/public/` continues to be served as-is for local retrieval.
- Agent forms outside the supported subset (`class`/`toolbox` agents, richer schema constructs, connections) are rejected at validation rather than partially executed.

# VYRA — Phase 9 Implementation: Browser-Local WebLLM Inference

**Scope:** browser-local WebLLM inference behind the existing provider
contract (`SPECIFICATION_LOCK.md` §5; `BROWSER_RUNTIME.md` §9). The
declared model/router come from the Phase 3 publication
(`llm_config.model_name: Qwen2.5-0.5B-Instruct-q4f16_1-MLC`,
`browser://webllm`, `mock: false`) — no different model was invented.

## Implemented

- **`src/webllm.js`** — real `createWebLlmProvider` (re-exported from
  `src/provider.js`, replacing the Phase 4 stub):
  - **Contract preserved:** `complete(request, context)` incl. stage
    mapping (`front_agent` / `specialist` / `front_agent_final`),
    frozen provider object, `id: "browser-webllm"`,
    `baseUrl: "browser://webllm"`.
  - **Model resolution:** `modelName` option → executor model hint →
    declared default model.
  - **Lifecycle:** per-provider singleton load (concurrent callers share
    one load; model-id changes reload; failed loads may be retried;
    `dispose()` unloads best-effort). On the default path the order is:
    secure-context/WebGPU checks first (audit F-06 — never ask consent
    for a download that cannot run), then **required** Phase 8
    `model_download` consent (`WEBLLM_CONSENT_REQUIRED` when no manager
    is supplied; `WEBLLM_CONSENT_DENIED` on denial — always before any
    package import or network contact), bounded by `loadTimeoutMs`. An
    injected `engineFactory` is embedder-owned machinery (test seam);
    a supplied manager is enforced there too.
  - **Caller policy for first load (audit F-05):** loading happens
    inside the first `complete()`, so it is bounded by the executor's
    per-invocation `timeoutMs` and total `maxExecutionMs` like any
    generation. The defaults (30 s per invocation) are far too small for
    a first-time download+compile and will fail honestly with
    `EXECUTION_TIMEOUT`. Callers must raise them for the loading
    session (the verification page uses 600,000 ms, the policy maximum);
    after the browser caches the weights, normal bounds apply. Existing
    budgets are not weakened by the provider.
  - **Dependency boundary:** `@mlc-ai/web-llm` is dynamically imported
    only on the default path, so the runtime stays dependency-free and
    Node-testable; an injected `engineFactory` (test seam) replaces
    engine creation entirely. Absence of the package is a classified
    error, never a stub.
  - **Generation:** message assembly mirrors the OpenAI-compatible
    provider exactly (instructions, bounded history, verbatim request
    text, tool-result framing), plus stage suffixes requesting the
    canonical delegation JSON object or one strict specialist JSON
    object. Bounded (`max_tokens` default 1200, temperature 0,
    generation timeout), honours `context.signal`; timeouts,
    cancellation, truncation, and engine failures are classified
    `WEBLLM_*` errors with accurate outcomes; late results discarded.
  - **No bypass:** delegation exactness, specialist schema validation,
    and the exact safety-note requirement remain runtime-enforced; the
    adapter cannot present invalid model output as verified analysis.
    No mock, stub, or paid fallback exists anywhere in the path.
- **`examples/webllm-verify.html`** — real-browser verification page
  (synthetic text only, Phase 8 consent dialog wired in) for the
  separate browser acceptance run.

## Verification

- `runtime/tests/webllm-provider.test.js` — **26 tests, passing** (incl. audit-correction tests: env-before-consent ordering, consent-required on the real path, injected-factory boundary)
  (Node, fake injected engines, no WebGPU/network): identity/default
  model, loud no-WebGPU failure, message parity, delegation/specialist
  mapping, empty/truncated classification, singleton + concurrent load,
  load-failure classification + retry, consent gating (denied ⇒ factory
  never invoked), generation timeout/cancel classification, dispose/
  reload, model-id resolution, and end-to-end executor runs proving
  delegation + specialist validation over the adapter (including
  wrong-safety-note rejection). One pre-existing stub assertion in
  `execution.test.js` was updated to the Phase 9 contract
  (`WEBLLM_WEBGPU_UNAVAILABLE`) with its no-fallback intent preserved.
- Regression: full runtime suite **284/284** (238 pre-existing intact).

## Outstanding evidence (honest status)

- **Real-browser/WebGPU run not yet performed** (no browser/WebGPU in
  the development sandbox). Acceptance: serve `agentic_web/` statically,
  open `examples/webllm-verify.html` in a WebGPU browser (secure
  context), approve the model-download consent, and record
  load → delegation → specialist → final against the real publication.
  Declared-model emission reliability (exact report copying,
  schema-perfect specialist output) is observed there; until recorded,
  AW-34 remains "implemented, contract-verified" rather than
  browser-proven, and `CONFORMANCE_MATRIX.md` §5c keeps that box open.

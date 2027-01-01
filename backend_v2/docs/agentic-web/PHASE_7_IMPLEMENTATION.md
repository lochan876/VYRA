# VYRA Phase 7 — Peer-Network Interoperability

Phase 7 implements genuine peer-network interoperability on top of the existing
Phase 3 publication format and Phase 4–6 browser runtime. VYRA (the caller)
can discover, validate, and execute a separately published peer network
locally in the caller's browser — under the caller's inference provider,
execution policy, and explicit per-origin consent. No publisher code is
downloaded or executed, no second runtime is introduced, and the Phase 3
published artifacts are unchanged.

Baseline verification for this phase lives in `PHASE7_BASELINE_VERIFICATION.md`
(workspace root of the integration package): the Phase 3–6 tree was verified
byte-identical to the authorized Phase 6 artifact and re-tested
(189 runtime / 38 focused Python / 144 backend) before any Phase 7 code.

## 1. Protocol basis

MVP Profile 0.3 (commit `a0ceda34e4f2e653223e13e63282abc9b60eaf7c`), §3.2
"Protocol for Loading a Peer Agent Site", §3.3 minimum public files, and §6
interoperability checks:

- A peer network is identified by an HTTP(S) URL whose final path component
  is the published network name; the preceding path is the site base and
  `agent-manifest.json` is retrieved from that base.
- The runtime retrieves the manifest and selects the entry whose name
  **exactly** matches; no exact match means failure, never substitution.
- The definition is fetched from the manifest's `hocon` location (relative
  or absolute), validated, and instantiated locally with the caller's
  router, model policy, and execution limits. A user key is sent only to
  the caller's router, never to the peer site.
- Consent: identity of the external origin and purpose must be presented
  and approval obtained **before each contact**; every additional peer/MCP
  hop repeats origin-policy and consent checks; cycles and over-budget
  requests are stopped with visible errors.
- Executable coded-tool bundles are optional and are **not** implemented;
  interoperability is declarative only.

Profile note: at competition start (2026-11-11) the applicable published
profile was 0.2 (official repository
`https://github.com/cognizant-ai-labs/agentic-web`, commit
`fd872b9221aeb8ff762b75a5badbf84b23c133cc`, specification blob
`7a09be795cc3eee47f601f1a6bc7dc26d408f7a9`, 2026-11-10); 0.3 superseded its
header on 2026-11-19 (official repository commit
`a0ceda34e4f2e653223e13e63282abc9b60eaf7c`, specification blob
`b72fcdf433e323e30a6052e9e0c0718b835672c1`). These commits belong to the
official specification repository, not to this VYRA repository. VYRA's
locked baseline keeps the Profile 0.2
publication artifacts intact and targets Profile 0.3 §§1–6 behavior; the
§3.2 peer rules above are applied as verified. Whether the competition
accepts 0.2 or 0.3 for judging must be confirmed with the organizers.

## 2. Implementation (`src/peer.js`)

`createPeerService({provider, approver, fetchFn?, policy?, capabilities?,
approvals?, capabilityFetch?, allowedOrigins?, deniedOrigins?,
discoveryTimeoutMs?, maxResponseBytes?, maxPeerDepth?, onEvent?})`

- `resolvePeerReference(reference, {networkName?})` — pure, no network.
  Accepts the §3.2 final-component form, a trailing-slash site base, or a
  direct manifest URL (with `networkName` or `#networkName` fragment).
  HTTPS required except loopback; embedded credentials/query strings and
  ambiguous references are rejected (`PEER_REFERENCE_INVALID`).
- `loadPeerPublication({reference, networkName?, purpose?, signal?,
  timeoutMs?})` — approval-gated discovery/validation via the existing
  `loadPublication` (manifest → exact entry → network validation → links).
  Returns the validated publication plus `origin`/`peerOrigin`.
- `executePeer({reference, networkName?, input, purpose?, signal?,
  timeoutMs?})` — loads as above, then executes through the existing
  `createRuntime` in a fresh session under the caller's provider and
  policy. Returns structured results (see §4).

Supporting changes are additive only: `PeerError` in `src/errors.js`,
exports in `src/index.js` (re-exported by `src/browser.js`), package version
`0.6.0 → 0.7.0`. `executor.js`, `delegation.js`, `provider.js`,
`publication.js`, `validate.js`, and `schema.js` are **unchanged**.

## 3. Consent, trust, and privacy boundaries

- **Before contact:** the site origin is approved (`kind: "peer-discovery"`)
  before the manifest fetch. No approver configured = fail closed
  (`PEER_APPROVAL_REQUIRED`); denial = zero requests
  (`PEER_APPROVAL_DENIED`); approval hangs settle as `PEER_TIMEOUT` via a
  settlement race; caller cancellation propagates. Approvals are never
  cached across operations.
- **Per hop:** cross-origin definition artifacts (`peer-artifact`) and
  redirect targets (`peer-redirect`) each require fresh approval for their
  origin before contact (`PEER_ORIGIN_NOT_APPROVED` when denied), on top of
  caller `allowedOrigins`/`deniedOrigins` policy (denials happen before any
  prompt). Redirects are followed manually (max 5), so no unapproved
  cross-origin hop can occur silently.
- **Credentials:** peer fetches are `GET` with `credentials: "omit"` and
  sanitized headers (Authorization/Cookie stripped). The peer executes
  under the caller's provider via the existing router-inheritance rule —
  the peer's declared router is ignored and inference credentials remain
  scoped to the caller's router only.
- **Private context:** a fresh session is created per peer execution; only
  the caller's explicitly supplied structured `input` (validated against
  the peer front agent's parameters by the executor) crosses the boundary.
  No history, documents, or caller context is injected.
- **Untrusted peer content:** instructions, metadata, definitions, links,
  and results are treated exactly like any other published network:
  schema-subset validation, cycle/limit checks, bounded steps/timeouts,
  and caller policy always win. Peer-declared capabilities/MCP destinations
  are not contacted during peer execution unless the caller separately
  configured Phase 6 capabilities, which then apply their own approvals.
- **Budgets/cycles:** caller policy limits apply unchanged;
  `maxPeerDepth` (default 1) and per-chain active-origin re-entry detection
  stop cyclic composition before contact. Depth/cycle state is tracked per
  execution *chain* (AsyncLocalStorage where the host provides it, else an
  explicit `peerChain` token), so independent concurrent root executions —
  to different or the same origin — never share nesting or cycle state,
  while genuine recursion within one chain remains blocked. One deadline
  per artifact request bounds the fetch lifecycle (headers, every redirect
  hop, and the streamed body) with incremental byte bounds (`PEER_TIMEOUT`
  at stage `body`, `PEER_RESPONSE_TOO_LARGE`). Consumption is streaming-only
  and fail-closed: a response without an incrementally readable streaming
  body is rejected (`PEER_PROTOCOL_ERROR`) — there is no `text()`/`json()`
  buffering fallback, so no path buffers unbounded before checking size.
  Reader/iterator cleanup is initiated on timeout/abort but never awaited
  (a `cancel()`/`return()` that never settles cannot block settlement, and
  its rejection is always observed); locks are released wherever possible
  and abort listeners/timers are removed on every outcome. JSON syntax
  validation runs inside the lifecycle on the already size-bounded text:
  synchronous `JSON.parse` cannot be interrupted by AbortController, so its
  cost is bounded by the byte bound (a deadline firing during streaming
  prevents parsing entirely) — parsing is never claimed to be
  timer-interruptible.

## 4. Structured results

`executePeer` resolves to a frozen structured result for operational
outcomes:

- Success: `{status:"succeeded", origin, networkName, frontMan, result}`
  where `result` is the existing executor result object.
- Failure/timeout/unknown: `{status:"failed"|"timeout"|"unknown", code,
  origin, networkName, error:{code, message}}` with content-free messages.
  Examples: `PUBLICATION_NETWORK_NOT_FOUND`, `NETWORK_INVALID`,
  `PEER_UNAVAILABLE`, `PEER_APPROVAL_DENIED`, `PEER_ORIGIN_NOT_APPROVED`,
  `EXECUTION_TIMEOUT`, `PEER_CYCLE_DETECTED`/`PEER_DEPTH_EXCEEDED`.
- Caller cancellation throws the abort/`CancelledError` (existing runtime
  convention); invalid references/configuration throw `PeerError`.

## 5. Tests and demonstration evidence

`tests/peer.test.js` (49 tests) covers: reference forms and rejections;
manifest/network retrieval and exact selection; ambiguous/missing/invalid
manifests and networks; unavailable peers (single attempt); approval before
contact (denied/absent/policy/hanging/cancelled, all with zero requests);
per-hop artifact and redirect consent; execution through the caller runtime
and provider with the peer router ignored; credential/header isolation;
private-context isolation; peer-instruction isolation under caller budgets;
structured success/failure/timeout/cancellation; depth/cycle stop; MCP
approval separation (denied write never reaches the MCP client); oversize
rejection; and a **real two-origin loopback HTTP test** (distinct ports,
genuine HTTP to both origins, caller origin untouched during execution).
Post-audit correction passes added deterministic regressions with
controlled mock streams: a body stalling after headers times out at stage
`body` (and maps to a structured `timeout` outcome at `executePeer`);
caller cancellation mid-body promptly initiates reader cancellation;
cleanup is never awaited — hanging `reader.cancel()`/`iterator.return()`
and rejecting `cancel()` still settle promptly with the original
timeout/cancellation classification and no unhandled rejection; readers
are released on timeout, cancellation, and oversize, and
released-without-cancel on success; oversized streams are rejected
incrementally before the body is drained and before any parsing;
responses without a streaming body (including `text()`/`json()`-only and
unsupported body implementations) fail closed with the fallback never
invoked; invalid JSON on a 200 artifact fails at stage `parse` inside the
lifecycle; abort listeners are removed after success and failure; two
concurrent roots to different origins and to the same origin both succeed
with credential-free contact; genuine in-chain recursion is blocked as
`PEER_CYCLE_DETECTED` before contact; and an explicit `peerChain` token
enforces depth and cycle bounds.

`examples/peer-loopback.mjs` reproduces the two-origin demonstration
manually (`node examples/peer-loopback.mjs`).

Honest limits: fake-fetch tests prove protocol handling, and the loopback
test proves genuine HTTP interoperability between two local origins. Neither
proves public-Internet interoperability, browser CORS outcomes, or live
deployment — that remains Phase 13. No live paid service is used anywhere;
the budget stays ₹0 (tests and demo need no keys, accounts, or network
beyond loopback).

## 6. Non-goals (later phases)

Coded-tool bundles (optional spec extension), peer registries/discovery
services, A2A cards, hosted execution, persistent trust stores, signed
publications, and frontend integration are **not** implemented. Phase 8
will deepen consent/privacy/security; Phase 7 implements only the minimum
safeguards needed for safe peer interoperability now.

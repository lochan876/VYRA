# VYRA — Phase 6 Implementation: Site Actions and MCP Integration

Phase 6 adds two caller-managed capability mechanisms to the browser runtime
(`backend_v2/agentic_web/runtime/`, package version 0.6.0), integrated into the
existing Phase 4/5 executor without a second orchestration system:

1. **Website-owned site actions** — trusted handler functions the calling site
   registers itself, with fixed identity, effect classification, and argument
   schema.
2. **External MCP tools** — tools discovered from an MCP server over
   Streamable HTTP, bound caller-side, and invoked through the same path.

These are distinct from **agent delegation** (Phase 5): delegation targets are
network agents declared in the front agent's `tools` list and remain unchanged.
Capabilities are never declared by the network, never loaded from a publication,
and never supplied by model output. The Phase 3 published artifacts are
unchanged (`agent_mcp.available: false`, closed peer policy).

## 1. End-to-end flow

```
front agent ──{capabilityCall:{id,input}}──▶ executor
  └─ shared step budget + maxCapabilityCalls check
     └─ capability service (capability-service.js)
        1. resolve exact id in registry (handlers/bindings never model-visible)
        2. caller allowlist (policy.allowedCapabilities)
        3. argument validation vs registered JSON Schema (supported subset)
        4. approval (approval.js) — see §3
        5. dispatch raced against caller cancellation + timeout (settlement
           guaranteed even if the handler ignores its combined signal —
           see §5)
           ├─ site action: trusted local handler(args, {signal, capabilityId, effect, kind})
           └─ MCP tool: bound client.callTool(toolName, args) — never a fresh endpoint
        6. structured result → follow-up front invocation (toolResult)
           └─ front may then answer, propose another capability (bounded),
              or delegate (Phase 5, unchanged)
```

Only the front agent may propose, and only before delegation. Specialist
proposals and post-delegation proposals are rejected
(`CAPABILITY_INVALID_PROPOSAL`). Descriptors visible to the front agent
(`context.capabilities`) carry id/name/description/inputSchema/effect only —
no handlers, bindings, URLs, or credentials — and are filtered by the caller
allowlist. A specialist never sees capability descriptors.

## 2. Registry (`src/capabilities.js`)

- `createCapabilityRegistry()` — `registerSiteAction(descriptor, handler)`,
  `registerMcpTool(descriptor, binding)` (service-only), `list()`, `get(id)`,
  `has(id)`, `unregisterMcpServer(serverId)`, internal `resolveForExecution(id)`.
- Descriptors are validated strictly, deep-cloned, and deep-frozen (mutating
  the caller's descriptor object after registration cannot change registered
  validation semantics): valid unique id (duplicates rejected with
  `CAPABILITY_DUPLICATE`), non-empty name (≤256 chars) / description (≤4096
  chars), effect in `read` | `write` | `irreversible`, argument schema within
  the supported JSON-Schema subset (below). **An omitted effect is never
  permission to execute** — registration without one fails. MCP ids live in
  the reserved `mcp:` namespace: site actions may not use it, and MCP tools
  must use it.
- Supported JSON-Schema subset (shared `src/schema.js`): object parameters
  with `properties`/`required`/`description`; property types
  `string`/`number`/`integer`/`boolean`/`array`/`object`; nested
  `properties`/`required` for objects; `items` for arrays; non-empty `enum`
  whose entries must match the declared type. Object values are **closed** —
  undeclared properties are rejected at every level. Anything else
  (`$ref`, `anyOf`, `pattern`, `format`, `minimum`/`maximum`,
  `minLength`/`maxLength`, `minItems`, …) is **rejected at registration**,
  never silently ignored. Schema nesting is depth-bounded (32 levels) so a
  hostile MCP-supplied schema cannot exhaust the stack.
- `remove(id)` deletes exactly one entry (used for transactional rollback);
  `unregisterMcpServer(serverId)` removes only that server's MCP tools.
- Public entries expose `id, kind, name, description, effect, inputSchema`
  (+ `serverId, toolName, origin` for MCP). Handlers and bindings live in
  private maps.
- `classifyMcpToolEffect(annotations)` maps untrusted MCP annotations
  fail-safe: `destructiveHint` ⇒ `irreversible`; explicit `readOnlyHint`
  (and not destructive) ⇒ `read`; everything else ⇒ `write` (confirmation
  required). Server annotations can never lower protection below `write`
  without an explicit read-only claim, and destructive always wins.

## 3. Approvals (`src/approval.js`)

Availability, authorization, approval, and execution are distinct stages.
`createApprovalManager({approver, allowReadSiteActions})` where
`approver(context)` returns boolean / `{approved}` (sync or async):

| Operation | Rule |
|---|---|
| Site action `read` | No confirmation when `allowReadSiteActions` (default true); otherwise approver |
| Site action `write`/`irreversible` | Fresh per-call approval; context identifies capability, effect, destination (`same-origin site action`), and arguments |
| MCP server contact | Prior approval with `{serverId, origin, purpose}` **before any fetch**; remembered in-memory only, scoped to server id + origin |
| MCP tool `read` | Reuses the server-approval basis (registration already required approval) |
| MCP tool `write`/`irreversible` | Fresh per-call approval with server/tool/origin/effect/arguments |

Fail-closed throughout: no approver ⇒ `APPROVAL_NOT_AVAILABLE`; approver throw
⇒ `APPROVAL_FAILED`; denial ⇒ `APPROVAL_DENIED`. There are no permanent global
approvals; remembered server approvals live only in the manager instance.
Approval contexts go to the caller's own UI callback — executor events/logs
never include arguments or decisions' content.

## 4. MCP client (`src/mcp.js`)

Browser-compatible Streamable HTTP over plain `fetch` POSTs (JSON-RPC 2.0),
`credentials: "omit"` on every request, no proxy and no CORS bypass (a browser
CORS block surfaces as a connection failure):

- `validateMcpServerConfig({id, endpoint, purpose?})` — absolute URL, HTTPS
  required (HTTP allowed only for loopback development hosts), embedded
  credentials / query / fragment rejected.
- **Dual-era support.** Supported versions: `2026-07-28` (modern),
  `2025-11-25`, `2025-06-18`, `2025-03-26` (legacy). `2024-11-05` is
  **explicitly unsupported**: it predates Streamable HTTP and requires the
  deprecated HTTP+SSE transport, which this client does not implement.
  - *Modern (2026-07-28, stateless):* no initialize handshake and no
    sessions. Every request carries `_meta.io.modelcontextprotocol/
    {protocolVersion, clientInfo, clientCapabilities}` in the body, mirrored
    into `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name` (tools/call), and
    `Mcp-Param-*` headers for `x-mcp-header`-annotated parameters (plain
    ASCII values as-is; otherwise `=?base64?…?=` encoding per spec).
    Era detection follows the specification: probe with `server/discover`.
    Any recognized modern JSON-RPC error establishes the modern era:
    `UnsupportedProtocolVersionError` (-32022) retries with a mutually
    supported version parsed from `error.data.supported`, while
    `HeaderMismatch` (-32020) and `MissingRequiredClientCapability`
    (-32021) fail closed with protocol errors — none of these falls back
    to legacy initialize. Only an empty or unrecognized probe response
    falls back to the legacy lifecycle. Tools with invalid `x-mcp-header`
    annotations are excluded from discovery (per spec) without affecting
    other tools. `InputRequiredResult` (MRTR, discriminated by
    `resultType: "input_required"` and detectable with `inputRequests`,
    `requestState`, or both) is **not** answered — it fails closed with
    `MCP_INPUT_REQUIRED` (outcome `unknown` at the client) and is never
    auto-resubmitted.
  - *Legacy (2025-11-25 and earlier):* `initialize` handshake with version
    negotiation; unsupported negotiated versions fail closed. Session id
    from the `mcp-session-id` response header is echoed on subsequent
    requests; `MCP-Protocol-Version` is sent after negotiation;
    `notifications/initialized` precedes other calls. A caller may pin a
    legacy version via `protocolVersion` to select only this lifecycle.
  - The determined era is cached per client (`client.era`); there is no
    GET stream, no server-initiated request handling, and no resumability
    in either era (POST responses only).
- `tools/list` — validated (names, descriptions, schema subset, annotations
  shape, duplicate rejection) and paginated with a page bound.
- `tools/call` — validated result shape (`content` items typed,
  `structuredContent` object, `isError` boolean).
- Responses may be single JSON or SSE-framed; bodies are read with a byte
  bound (`MCP_RESPONSE_TOO_LARGE`), reader cancelled and lock released in
  `finally` after reads settle. Declared non-JSON/non-SSE content types on
  JSON-RPC responses are rejected.
- `close()` — legacy era: best-effort `DELETE` session termination; modern
  era is stateless so close is local only. Service unregisters the server's
  tools either way.
- Credentials: the client never sees LLM/OpenAI credentials. An optional
  caller `credentialProvider(origin)` supplies a dedicated MCP token sent
  only to that server's endpoint.

## 5. Capability service (`src/capability-service.js`)

`createCapabilityService({registry, approvals, fetchFn})`:

- `registerMcpServer(config, {signal, timeoutMs, clientOptions})` — config validation →
  duplicate/in-flight guard → **server approval before any contact** →
  client creation → initialize/probe → validated/paginated discovery →
  registration as `mcp:<serverId>:<toolName>` with fail-safe effect
  classification. One registration **deadline** (`timeoutMs`, or
  `clientOptions.timeoutMs`; via the runtime it defaults to the execution
  policy timeout) covers approval, initialize/probe, and discovery
  including pagination: every stage is raced with `settleWithTimeout`
  against the remaining budget, so hangs in the approver, fetch, or
  response body settle promptly as `CAPABILITY_TIMEOUT` (with a `stage`
  property: `approval` | `initialize` | `discovery`), distinct from caller
  cancellation. Late responses after settlement register nothing; rollback
  close is itself raced (cleanup bound) so it cannot hang or mask the
  original failure.
  Registration is **transactional**: the entire discovered set is
  pre-validated (intra-set duplicates and conflicts with existing
  registrations abort before anything is registered); if any registration
  fails mid-loop, every registration created by this attempt is removed by
  exact id, the client is closed best-effort, and the **original error** is
  rethrown (cleanup failures never mask it). Pre-existing capabilities and
  other servers' tools are never touched; no stale bindings to closed
  clients remain. Duplicate registration is rejected before contact.
- `executeCapability({id, input}, {signal, timeoutMs, allowedCapabilities,
  maxResultChars})` — the single dispatch path described in §1. Returns frozen
  structured results `{capabilityId, kind, effect, status, code, result}` with
  `status` ∈ `succeeded` | `failed` | `rejected`.
- `closeMcpServer(serverId)` — unregisters tools and closes the session.

### Outcome accuracy

| Situation | Result |
|---|---|
| Unknown id / not allowlisted / invalid args / invalid proposal | Throws `CapabilityError`, `outcome: "rejected"` (before dispatch) |
| Approval denied / unavailable | Returns `rejected` result (agent can react); handler/client never invoked |
| Read handler throw; MCP `isError`; read connection loss/timeout | Returns `failed` result with code |
| Write/irreversible dispatched but unconfirmed (connection loss, timeout, handler throw after possible partial effects) | Throws `CAPABILITY_OUTCOME_UNKNOWN`, `outcome: "unknown"` — never claimed success/failure, **never auto-retried** |
| Caller cancellation before dispatch (incl. during approval) | Propagates as cancellation; nothing executed |
| Caller cancellation after dispatch | Read → cancellation; write/irreversible → `unknown` (may have taken effect) |
| Approval does not complete within timeout | Throws `CAPABILITY_TIMEOUT` with `outcome: "timeout"`; nothing executed (pre-dispatch) |
| Successful dispatch, unusable payload (oversized/uncloneable) | `succeeded` with `result: null` and explicit code (`CAPABILITY_RESULT_TOO_LARGE` / `CAPABILITY_RESULT_INVALID`) — outcome known, payload dropped, never silently truncated |

HTTP transmission alone is never treated as business success. Site handlers
should return structured failures for expected errors; a throw from a
write/irreversible handler is treated as unconfirmed (partial effects are
possible), hence `unknown`.

### Dispatch settlement (timeout/cancellation reliability)

Aborting an `AbortController` does not stop a handler that ignores its
signal. Approvals and dispatches therefore run through `settleWithTimeout`:
the operation promise is raced against caller cancellation and the dispatch
timeout, handlers are attached immediately, and the caller-facing operation
**always settles promptly** — even if the underlying handler never settles.
Timeout and cancellation remain distinguishable; timers and listeners are
always cleaned up; a late handler completion/rejection is observed (never an
unhandled rejection) and discarded without overwriting the settled outcome;
an already-aborted caller signal prevents invocation entirely. The trusted
handler receives the combined dispatch signal (caller cancellation linked,
aborted on timeout). **Settlement does not claim the underlying handler
stopped** — a signal-ignoring handler may run to completion in the
background; for writes its true outcome is exactly why the reported outcome
is `unknown`. Arguments are JSON-normalized after validation, so handlers,
approvals, and MCP calls share one isolated copy (circular/non-serializable
arguments are rejected deterministically before dispatch, and an approver
mutating its context cannot alter what executes).

### Isolation

Only the explicitly proposed arguments reach handlers/MCP servers. No
conversation history, delegation payloads, medical documents, patient context,
or inference credentials are attached by the service or the executor (proven by
tests asserting request-text markers never appear in handler arguments or
`tools/call` bodies). Capability errors/events are content-free (identifiers
and codes only).

## 6. Executor integration (`src/executor.js`)

`createRuntime` accepts optional `capabilities` (registry), `approvals`
(approval manager), and `capabilityFetch` (MCP fetch). Supplying any of them
creates a per-runtime capability service. Runtime methods:
`registerCapability(descriptor, handler)`, `listCapabilities()`,
`registerMcpServer(config, options)`, `closeMcpServer(serverId, options)`.
Without these options there is no capability surface
(`registerCapability` throws `CAPABILITY_NOT_CONFIGURED`; results carry
`capabilityResults: []`).

Policy additions: `maxCapabilityCalls` (default 16, max 1000) and
`allowedCapabilities` (caller allowlist; also filters model-visible
descriptors). Each capability execution consumes one step from the **same**
session budget as provider invocations, uses the same per-invocation timeout
and total `maxExecutionMs` deadline, is bounded by `maxResponseChars` for
results, and honors the caller's `AbortSignal`. Lifecycle events
`capability.started` / `capability.completed` carry identifiers/effect/outcome
only. `result.capabilityResults` lists every executed capability's structured
result in order; `unknown` outcomes propagate as thrown errors with
`outcome: "unknown"` (consistent with AW-25).

Delegation is unchanged and composable: after a capability round-trip the front
agent may still delegate once under all Phase 5 rules.

## 7. Errors

`CapabilityError` (codes include `CAPABILITY_INVALID_DESCRIPTOR`,
`CAPABILITY_DUPLICATE`, `CAPABILITY_UNKNOWN`, `CAPABILITY_UNAUTHORIZED`,
`CAPABILITY_INVALID_ARGUMENTS`, `CAPABILITY_INVALID_PROPOSAL`,
`CAPABILITY_LIMIT_EXCEEDED`, `CAPABILITY_NOT_CONFIGURED`,
`CAPABILITY_APPROVAL_DENIED`, `CAPABILITY_HANDLER_FAILED`,
`CAPABILITY_TIMEOUT`, `CAPABILITY_CONNECTION_FAILED`,
`CAPABILITY_OUTCOME_UNKNOWN`, `CAPABILITY_RESULT_TOO_LARGE`,
`CAPABILITY_RESULT_INVALID`, `CAPABILITY_EXECUTION_FAILED`,
`MCP_TOOL_ERROR`) and `McpError extends CapabilityError` (`MCP_CONFIG_INVALID`,
`MCP_CONNECTION_FAILED`, `MCP_PROTOCOL_ERROR`,
`MCP_PROTOCOL_VERSION_UNSUPPORTED`, `MCP_RESPONSE_TOO_LARGE`,
`MCP_CLIENT_CLOSED`). Messages never contain arguments, credentials, report or
patient contents.

## 8. Tests and evidence limits

- `runtime/tests/site-actions.test.js` (29 tests): registry validation,
  effect classification, approval lifecycle, service outcomes, executor
  integration (proposal flow, allowlist, limits, specialist rejection,
  delegation-after-capability, timeout, argument isolation).
- `runtime/tests/mcp.test.js` (18 tests): config validation, mock-server
  lifecycle (negotiation, pagination, SSE, oversize, duplicates, close),
  credential scoping, approval-before-contact, effect classification,
  unknown/timeout handling, executor integration with context isolation.
- `runtime/tests/phase6-hardening.test.js` (35 tests): dispatch settlement
  against signal-ignoring handlers (timeout, cancellation, races,
  already-aborted, timer/listener cleanup, late completion/rejection,
  approval hangs, approver-mutation and circular-argument isolation),
  transactional MCP registration rollback (conflicts, mid-loop failure,
  cleanup-failure masking, multi-server ownership, re-registration,
  concurrent registration), registry immutability/namespace/size bounds,
  schema-subset strictness, MCP content-type/serverInfo hardening, and
  executor-level unknown-outcome accuracy.
- `runtime/tests/phase6-acceptance.test.js` (30 tests): registration-stage
  timeouts (approval/initialize/discovery/pagination hangs, late-response
  non-registration, hanging-DELETE cleanup dominance, cancellation vs
  timeout distinction, executor policy-timeout default) and protocol-era
  behavior (2026-07-28 stateless flow with _meta/mirrored headers and
  x-mcp-header encoding/exclusion, legacy fallback via discover with
  empty/unrecognized responses, modern-error classification for -32020 /
  -32021 / -32022 including whether `initialize` is sent, 2025-11-25
  negotiation, MRTR `input_required` fail-closed across inputRequests-only /
  requestState-only / both shapes plus complete and legacy results,
  2024-11-05 explicitly unsupported).
- Full runtime suite: 189 tests passing; Phase 3 publication check and backend
  suites unchanged.

The MCP tests use a deterministic in-process mock implementing the JSON-RPC
surface. They prove the client's protocol handling and the runtime's controls;
they do **not** prove interoperability with any live MCP server, real-browser
behavior, or CORS outcomes. Phase 7 (peer interoperability) and a complete
Phase 8 consent/security engine remain future work and are not claimed here.

# VYRA — Agentic Web Conformance Matrix

**Specification:** MVP Profile 0.2
**Project:** VYRA
**Phase:** 5 — Multi-Agent Orchestration (Phase 3/4 rows retained)

## 1. Purpose

This matrix maps the official Agentic Web specification to VYRA's implementation components and verification tests.

A requirement is not complete until its implementation and corresponding tests have been reviewed.

Status key: **Implemented** (code/artifact plus tests pass), **Defined** (contract specified for a later phase, runtime enforcement not yet implemented), **Not implemented** (later phase).

## 2. Conformance Requirements

| ID | Requirement | VYRA implementation | Phase | Verification | Status |
|---|---|---|---|---|---|
| AW-01 | Agent site manifest | `agentic_web/tools/build_publication.py` generates `public/agent-manifest.json` (one network, static deployment, router/peer/link/MCP metadata) | 3 | `tests/test_agentic_web_publication.py::TestManifestValidation`, official builder `--manifest` check | Implemented |
| AW-02 | Network definition | Canonical `agentic_web/source/vyra_medical_intelligence.hocon`, parsed by the pipeline HOCON subset parser | 3 | `TestHoconParser` | Implemented |
| AW-03 | Resolved portable network | Pipeline resolves HOCON to `public/vyra_medical_intelligence.network.json`; byte-identical to the output of the locked official `build_network.mjs` under re-check | 3 | `TestGeneratedArtifacts`, official builder run (exit 0) | Implemented |
| AW-04 | Front agent | `vyra_front_agent` (first agent; official front-man rule selects it) | 3 | `TestNetworkValidation` canonical contract tests | Implemented |
| AW-05 | Report analysis agent | `report_analysis_agent` (specialist, no outgoing references) | 3 | `TestNetworkValidation` canonical contract tests | Implemented |
| AW-06 | Agent references | Front agent declares exactly `tools: ["report_analysis_agent"]`; all references resolve by name | 3 | Reference-resolution and reachability validation tests | Implemented |
| AW-07 | Network publication | Deterministic generator writes network JSON, manifest, `links.json`, `agent-mcp.json`, and `.well-known/` discovery copies into `agentic_web/public/`; FastAPI serves them locally | 3 | `TestGeneratedArtifacts` (freshness/determinism), `TestHttpRetrieval` | Implemented |
| AW-08 | Browser runtime | Dependency-free ES-module runtime in `agentic_web/runtime/src/` (`publication.js`, `validate.js`, `schema.js`, `delegation.js`, `provider.js`, `executor.js`); loads/validates the Phase 3 publication and executes the declared network through a provider interface | 4–5 | `agentic_web/runtime/tests/` (loading, validation, execution, delegation, real-publication integration) | Implemented |
| AW-09 | Agent delegation | Controlled single-step delegation in `executor.js`/`delegation.js`: front agent returns a canonical delegation request; runtime requires the target to exist in the validated network and be declared in the front agent's `tools`, invokes `report_analysis_agent` through the provider boundary, and passes its validated result to a final front invocation as `toolResult`. Recursive and second delegations are rejected | 5 | `runtime/tests/delegation.test.js` (successful chain, resolution, unauthorized/unknown, recursion) | Implemented (front → specialist → front topology) |
| AW-10 | Grounded capabilities | Instructions ground both agents in supplied text only; Phase 5 runtime additionally enforces exact preservation of the question and `REPORT TEXT` section in the delegation payload, validates specialist output against the canonical schema (exact fields/types/safety note, uncertainties preserved), and never presents invalid specialist output as verified analysis | 3 (definition), 5 (runtime) | `TestNetworkValidation` instruction tests; exactness and structured-output tests in `runtime/tests/delegation.test.js` | Implemented (runtime checks; model-side grounding unproven until Phase 9) |
| AW-11 | Site actions and MCP | Manifest declares `agent_mcp` with `available: false` (static bundle; no public MCP facade in Phase 3); site actions are runtime-registered later | 6 | Action execution tests (later phase) | Defined (metadata only) |
| AW-12 | Peer interoperability | Closed lead publication: `allowed_peers: []`, `peer_policy.mode: "closed"`; future third-party contact requires explicit user approval in the runtime | 7 | Second-origin interoperability test (later phase) | Defined (closed policy implemented) |
| AW-13 | User consent | Consent/approval controls are later-phase runtime work; the closed peer policy reserves the approval requirement | 7–8 | Consent enforcement test (later phase) | Not implemented |
| AW-14 | Private context isolation | Runtime security layer (later phase); publication carries no credentials, secrets, or private medical information | 8 | Context isolation test (later phase); artifact hygiene test in Phase 3 | Not implemented (hygiene enforced for artifacts) |
| AW-15 | Execution limits | Network declares `max_steps: 8`; runtime enforces one shared session budget `min(network.max_steps, caller policy)` across front, specialist, and final front invocations, plus delegation-depth, per-invocation timeout, cancellation, and response-size policy — a network can never widen caller policy | 3 (declared), 4–5 (enforced) | `max_steps` validation tests; shared-budget/timeout/cancellation tests in `runtime/tests/execution.test.js` and `delegation.test.js` | Implemented |
| AW-16 | Invalid network handling | Pipeline validation rejects invalid definitions before publication; the Phase 4 runtime re-validates at load time (identity, front agent, references, schemas, models, limits, unsupported keys/forms) and rejects instead of falling back | 3–4 | `TestNetworkValidation` rejection tests; `runtime/tests/publication.test.js`, `validation.test.js` | Implemented (publication-time and load-time) |
| AW-17 | Cycle policy | Publication validation rejects agent reference cycles; the Phase 4 runtime rejects cycles again at load time | 3–4 | Configured cycle rejection test; runtime cycle test | Implemented (publication-time and load-time) |
| AW-18 | Structured results | Input schemas match the HOCON exactly; contracts declared in `agentic_web/source/vyra_schemas.json` and mirrored in instructions; runtime validates front and specialist structured inputs, enforces the canonical specialist-output schema (required fields, nested exact fields/types, exact safety note), and rejects malformed/incomplete output before any final response | 3 (defined), 4 (front), 5 (specialist) | Schema-consistency tests; runtime input, malformed-output, and missing-field tests | Implemented |
| AW-19 | Public independence | Static artifacts only; the backend serves them as static files and nothing in the publication depends on a local backend database or credentials | 13 | Test without local backend (later phase) | Defined (static publication) |
| AW-20 | No paid dependencies | Publication pipeline uses only the Python standard library; no paid API, subscription, or metered service is required by any Phase 3 artifact; the declared default router is browser-local (`browser://webllm`) with an optional visitor-key BYOK path | All | Dependency audit; artifact hygiene tests | Implemented for Phase 3 artifacts |

## 3. Phase 3 Acceptance Criteria

Phase 3 is complete when:

- [x] Official MVP Profile 0.2 baseline is recorded.
- [x] Required network structure is understood.
- [x] Initial two-agent network is defined.
- [x] Front-agent definition exists.
- [x] Report-analysis agent definition exists.
- [x] Agent references resolve correctly.
- [x] Network configuration passes validation.
- [x] Resolved portable network artifact is generated.
- [x] `agent-manifest.json` is generated.
- [x] `links.json` and peer-policy metadata are generated as required.
- [x] Public artifacts contain no credentials or private medical information.
- [x] Automated tests cover Phase 3 publication requirements.

Notes on evidence limits:

- Builder acceptance is a shape check, not proof of inference. The declared default model/router (`Qwen2.5-0.5B-Instruct-q4f16_1-MLC` via `browser://webllm`) names the intended browser-local provider; the runtime defines its adapter contract (`createWebLlmProvider`, failing loudly with `WEBLLM_NOT_IMPLEMENTED`) but executes no browser-local inference — that is Phase 9 work with real browser evidence. Phase 5 tests use deterministic test providers and prove runtime control flow only, not model behavior.
- AW-09/AW-10/AW-18 are implemented for the single-step front → specialist → front topology with runtime-side checks. Whether a real model reliably emits canonical delegation requests with exact report text remains unproven until Phase 9. AW-13/AW-14 remain open by design (Phases 7–8); the runtime provides only the boundaries recorded in `BROWSER_RUNTIME.md` §10.

## 4. Phase 4 Acceptance Criteria

Phase 4 is complete when:

- [x] Modular browser runtime exists under `agentic_web/runtime/` with a documented public API (`BROWSER_RUNTIME.md`).
- [x] Publication loading resolves manifest → network → links with relative URLs, HTTP/JSON checks, and identity validation; missing/malformed artifacts are rejected with no mock fallback.
- [x] Network validation covers front agent, references, cycles, schemas, models, and execution limits at load time.
- [x] Front-agent execution lifecycle runs through a provider interface with structured input/output, bounded steps, timeout, cancellation, and isolated sessions.
- [x] The `browser://webllm` declaration is respected as a Phase 9 contract; no inference is claimed and no `mock-1`/fake response is used as production inference.
- [x] Automated runtime tests cover the Phase 4 test list, and Phase 1–3 backend suites still pass.

## 5. Phase 5 Acceptance Criteria

Phase 5 is complete when:

- [x] Front agent can delegate once to a declared specialist through the provider boundary and returns a final response from the validated specialist result (`delegation.js`, `executor.js`).
- [x] Delegation targets resolve against the validated publication and the front agent's declared `tools` only; unknown and unauthorized targets are rejected without invocation.
- [x] Exact delegation payload is preserved (`request` field: question quoted exactly, `REPORT TEXT` section byte-faithful apart from surrounding blank lines); altered/summarized/omitted/invented text is rejected.
- [x] Specialist output is validated against the canonical schema; malformed or incomplete output is rejected and never presented as verified analysis, with uncertainties preserved on success.
- [x] One shared bounded budget (steps, depth, timeout, cancellation, response size) covers all stages; caller policy always wins; recursive/second delegations are rejected.
- [x] Errors are stage-aware and content-free; lifecycle events carry identifiers only.
- [x] Automated tests cover the Phase 5 list with deterministic providers, and Phase 3/4 suites still pass.

## 6. Implementation Boundaries

Phase 5 does not implement:

- Deeper/chained orchestration beyond front → specialist → front.
- Site actions or MCP execution (Phase 6).
- External peer execution (Phase 7).
- Full consent/privacy/security engine (Phase 8).
- Browser-local WebLLM inference (Phase 9).
- Medical document authentication or PDF processing (Phase 10).
- Medical intelligence execution (Phase 11).
- Frontend integration (Phase 12) or deployment (Phase 13).

These belong to later roadmap phases.

## 7. Development Rule

Every requirement must have:

1. An identified official specification reference.
2. An implementation location.
3. A verification test.
4. A recorded completion status.

Do not mark requirements complete merely because their files exist.

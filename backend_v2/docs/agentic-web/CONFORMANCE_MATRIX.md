
# VYRA — Agentic Web Conformance Matrix

**Specification:** MVP Profile 0.2  
**Project:** VYRA  
**Phase:** 4 — Browser Runtime Foundation (Phase 3 publication rows retained)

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
| AW-08 | Browser runtime | Modular browser runtime under `agentic_web/runtime/`; loads and validates Phase 3 publication artifacts, initializes the declared front agent, and invokes it once through an explicit provider interface. Full multi-agent delegation remains Phase 5; actual browser-local WebLLM inference remains Phase 9. | 4 | `runtime/tests/publication.test.js`, `validation.test.js`, `execution.test.js`, `real-publication.test.js` | Implemented (Phase 4 foundation only) |
| AW-09 | Agent delegation | Delegation contract defined in instructions and schemas (front agent sends one `request` text containing the question and exact report text); orchestration is later-phase runtime work | 5 | Two-agent delegation test (later phase) | Defined |
| AW-10 | Grounded capabilities | Instructions ground both agents in supplied text only (exact values/units/excerpts, no invention, no diagnosis/treatment/classification); capability enforcement is runtime work | 3 (definition), 5–6 (runtime) | Instruction-content validation in `TestNetworkValidation` | Defined (grounding text implemented; runtime enforcement later) |
| AW-11 | Site actions and MCP | Manifest declares `agent_mcp` with `available: false` (static bundle; no public MCP facade in Phase 3); site actions are runtime-registered later | 6 | Action execution tests (later phase) | Defined (metadata only) |
| AW-12 | Peer interoperability | Closed lead publication: `allowed_peers: []`, `peer_policy.mode: "closed"`; future third-party contact requires explicit user approval in the runtime | 7 | Second-origin interoperability test (later phase) | Defined (closed policy implemented) |
| AW-13 | User consent | Consent/approval controls are later-phase runtime work; the closed peer policy reserves the approval requirement | 7–8 | Consent enforcement test (later phase) | Not implemented |
| AW-14 | Private context isolation | Runtime security layer (later phase); publication carries no credentials, secrets, or private medical information | 8 | Context isolation test (later phase); artifact hygiene test in Phase 3 | Not implemented (hygiene enforced for artifacts) |
| AW-15 | Execution limits | Network declares `max_steps: 8`; Phase 4 enforces caller-bounded execution budgets, timeout, cancellation, and response-size limits. The network cannot widen caller execution policy. Full orchestration-level limit enforcement remains subject to later phases. | 3 (declared), 4 (foundation enforcement) | `runtime/tests/validation.test.js`, `runtime/tests/execution.test.js` | Implemented (Phase 4 foundation) |
| AW-16 | Invalid network handling | Pipeline validation rejects invalid definitions before publication; the Phase 4 runtime re-validates at load time (identity, front agent, references, schemas, models, limits, unsupported keys/forms) and rejects instead of falling back | 3–4 | `TestNetworkValidation` rejection tests; `runtime/tests/publication.test.js`, `validation.test.js` | Implemented (publication-time and load-time) |
| AW-17 | Cycle policy | Publication validation rejects agent reference cycles; the Phase 4 runtime rejects cycles again at load time | 3–4 | Configured cycle rejection test; runtime cycle test | Implemented (publication-time and load-time) |
| AW-18 | Structured results | Input schemas match the HOCON exactly; specialist/front output contracts declared in `agentic_web/source/vyra_schemas.json` and mirrored in instructions; Phase 4 runtime validates front-agent structured input and normalizes/checks provider output text (specialist structured-output enforcement is Phase 5) | 3 (defined), 4 (front input/output), 5 (specialist) | Schema-consistency tests; runtime input/malformed-output tests | Implemented (front-agent foundation) |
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

- Builder acceptance is a shape check, not proof of inference. The declared default model/router (`Qwen2.5-0.5B-Instruct-q4f16_1-MLC` via `browser://webllm`) names the intended browser-local provider; Phase 4 defines its adapter contract (`createWebLlmProvider`, failing loudly with `WEBLLM_NOT_IMPLEMENTED`) but executes no browser-local inference — that is Phase 9 work with real browser evidence.
- AW-08 is implemented as a foundation only: the runtime loads/validates publications and invokes the front agent through a provider, but does not delegate (AW-09 enforcement, Phase 5). AW-13/AW-14 remain open by design (Phases 7–8); Phase 4 provides only the boundaries recorded in `BROWSER_RUNTIME.md` §8.
- Phase 4 verification reported by the implementation handoff: 33 runtime tests passed; JavaScript syntax checks passed; the Phase 3 publication check reported 6 artifacts up to date; Phase 3 publication tests reported 38 passed; full backend regression tests reported 144 passed and 5 skipped (PostgreSQL opt-in). These results are implementation-handoff evidence and remain subject to reproduction in the local working tree before final Phase 4 acceptance.
- Runtime tests include publication loading, network validation, front-agent execution, provider failures, malformed outputs, execution limits, timeout, cancellation, session isolation, and checks against the Phase 3 publication artifacts. The runtime does not claim real browser deployment or browser-local inference.

## 4. Phase 4 Acceptance Criteria

Phase 4 is complete when:

- [x] Modular browser runtime exists under `agentic_web/runtime/` with a documented public API (`BROWSER_RUNTIME.md`).
- [x] Publication loading resolves manifest → network → links with relative URLs, HTTP/JSON checks, and identity validation; missing/malformed artifacts are rejected with no mock fallback.
- [x] Network validation covers front agent, references, cycles, schemas, models, and execution limits at load time.
- [x] Front-agent execution lifecycle runs through a provider interface with structured input/output, bounded steps, timeout, cancellation, and isolated sessions.
- [x] The `browser://webllm` declaration is respected as a Phase 9 contract; no inference is claimed and no `mock-1`/fake response is used as production inference.
- [x] Automated runtime tests cover the Phase 4 test list, and Phase 1–3 backend suites still pass according to the implementation handoff; local reproduction remains required for final acceptance.

## 5. Implementation Boundaries

Phase 4 does not implement:

- Full multi-agent orchestration/delegation (Phase 5).
- Site actions or MCP execution (Phase 6).
- External peer execution (Phase 7).
- Full consent/privacy/security engine (Phase 8).
- Browser-local WebLLM inference (Phase 9).
- Medical document authentication or PDF processing (Phase 10).
- Medical intelligence execution (Phase 11).
- Frontend integration (Phase 12) or deployment (Phase 13).

These belong to later roadmap phases.

## 6. Development Rule

Every requirement must have:

1. An identified official specification reference.
2. An implementation location.
3. A verification test.
4. A recorded completion status.

Do not mark requirements complete merely because their files exist.

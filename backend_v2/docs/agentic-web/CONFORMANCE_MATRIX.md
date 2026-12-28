# VYRA — Agentic Web Conformance Matrix

**Specification:** MVP Profile 0.2  
**Project:** VYRA  
**Phase:** 3 — Agentic-Web Publication and Network Specification

## 1. Purpose

This matrix maps the official Agentic Web specification to VYRA's implementation components and verification tests.

A requirement is not complete until its implementation and corresponding tests have been reviewed.

## 2. Conformance Requirements

| ID | Requirement | VYRA implementation | Phase | Verification |
|---|---|---|---|---|
| AW-01 | Agent site manifest | Public publication layer | 3 | Manifest schema test |
| AW-02 | Network definition | HOCON network configuration | 3 | HOCON parsing test |
| AW-03 | Resolved portable network | Network build/resolution layer | 3 | Resolved artifact validation |
| AW-04 | Front agent | `vyra_front_agent` | 3 | Agent existence and configuration test |
| AW-05 | Report analysis agent | `report_analysis_agent` | 3 | Agent existence and configuration test |
| AW-06 | Agent references | Network relationship definitions | 3 | Reference resolution test |
| AW-07 | Network publication | Manifest and artifact generation | 3 | Deterministic publication test |
| AW-08 | Browser runtime | Public browser runtime | 4 | Browser execution test |
| AW-09 | Agent delegation | Front-to-report-analysis orchestration | 5 | Two-agent delegation test |
| AW-10 | Grounded capabilities | Agent capability definitions | 5–6 | Capability grounding test |
| AW-11 | Site actions and MCP | Browser action integration | 6 | Action execution tests |
| AW-12 | Peer interoperability | External peer-network integration | 7 | Second-origin interoperability test |
| AW-13 | User consent | Consent and approval controls | 7–8 | Consent enforcement test |
| AW-14 | Private context isolation | Runtime security layer | 8 | Context isolation test |
| AW-15 | Execution limits | Runtime execution controls | 8 | Budget and timeout tests |
| AW-16 | Invalid network handling | Network validation layer | 3–4 | Invalid network rejection test |
| AW-17 | Cycle policy | VYRA network validation | 3–4 | Configured cycle rejection test |
| AW-18 | Structured results | Agent response contracts | 4–5 | Structured output validation |
| AW-19 | Public independence | Static public deployment | 13 | Test without local backend |
| AW-20 | No paid dependencies | Infrastructure and dependency policy | All | Dependency and deployment audit |

## 3. Phase 3 Acceptance Criteria

Phase 3 is complete when:

- [ ] Official MVP Profile 0.2 baseline is recorded.
- [ ] Required network structure is understood.
- [ ] Initial two-agent network is defined.
- [ ] Front-agent definition exists.
- [ ] Report-analysis agent definition exists.
- [ ] Agent references resolve correctly.
- [ ] Network configuration passes validation.
- [ ] Resolved portable network artifact is generated.
- [ ] `agent-manifest.json` is generated.
- [ ] `links.json` and peer-policy metadata are generated as required.
- [ ] Public artifacts contain no credentials or private medical information.
- [ ] Automated tests cover Phase 3 publication requirements.

## 4. Implementation Boundaries

Phase 3 does not implement:

- Browser execution runtime.
- Full multi-agent orchestration.
- MCP execution.
- External peer execution.
- Full consent engine.
- Local inference implementation.
- Authentication.
- Private PDF upload or medical document processing.
- Frontend integration.

These belong to later roadmap phases.

## 5. Development Rule

Every requirement must have:

1. An identified official specification reference.
2. An implementation location.
3. A verification test.
4. A recorded completion status.

Do not mark requirements complete merely because their files exist.
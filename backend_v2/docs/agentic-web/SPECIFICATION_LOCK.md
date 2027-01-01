# VYRA — Agentic Web Specification Lock

**Project:** VYRA — Cognizant Open Agentic Web Challenge  
**Architecture baseline:** V2  
**Development branch:** backend-v2  
**Phase:** 10 — Medical document processing (Phases 3–9 retained, including the Phase 4.1 conformance upgrade)

## 1. Official Specification

- **Repository:** https://github.com/cognizant-ai-labs/agentic-web
- **Specification:** Minimum Viable Specification for a Worldwide Agentic Web
- **Profile:** MVP Profile 0.2
- **Document date:** 6 November 2026
- **Specification file:** `docs/worldwide_agentic_web_mvp_spec.md`
- **Specification Git blob ID:** `7a09be795cc3eee47f601f1a6bc7dc26d408f7a9` (the Git blob identifier of `docs/worldwide_agentic_web_mvp_spec.md` at the locked revision; not a content SHA-1/SHA-256 hash)
- **Pre-cutoff repository revision:** `d4905e671a572554a0a2bbe4c4b2351722995f6e`
- **Competition submission start:** 11 November 2026, 8:00 PM Pacific Time.

## 2. Lock Decision

MVP Profile 0.2 is the VYRA implementation baseline.

The specification document's Git blob ID was verified against a repository revision created before the competition submission cutoff.

Later specification versions must not silently replace this baseline.

**Phase 4.1 target update:** at the Phase 4.1 instruction, the runtime conformance target for browser execution and pluggable inference is updated to **MVP Profile 0.3** (specification dated 18 November 2026, read from the `main` branch of `cognizant-ai-labs/agentic-web`, sections 1–6). This is an explicit, recorded target change for runtime behavior only: the Phase 3 publication artifacts and their 0.2 lock remain unchanged, and any requirement of Profile 0.3 that Phase 4.1 did not implement at that time (full peer composition, MCP/site actions, consent flow) was recorded as not implemented in `CONFORMANCE_MATRIX.md` rather than claimed; MCP/site actions were subsequently implemented in Phase 6 and peer composition in Phase 7, while the full consent/privacy engine was subsequently completed in Phase 8 (see §5).

## 3. Implementation Principles

1. Follow the official Neuro SAN network model.
2. Use the official HOCON configuration model.
3. Publish a resolved, portable network artifact.
4. Publish the required agent manifest and peer-link metadata.
5. Keep secrets, credentials, and private medical information out of public artifacts.
6. Validate network definitions before publication.
7. Preserve compatibility with MVP Profile 0.2.

## 4. VYRA Phase 3 Scope

- Specification verification and conformance mapping.
- Initial two-agent network definition.
- Front-agent definition.
- Report-analysis agent definition.
- Network references and schemas.
- Network validation.
- Resolved portable network generation.
- Manifest and link metadata generation.
- Automated publication tests.

Browser execution and multi-agent runtime implementation belong to later phases.

## 5. Status

**Specification:** LOCKED — MVP Profile 0.2 (publication baseline); MVP Profile 0.3, §§1–6, is the Phase 4.1+ browser-runtime target (see §2 Phase 4.1 target update)
**Implementation:** Phase 3 publication implemented — canonical HOCON source, deterministic publication pipeline (`agentic_web/tools/build_publication.py`), generated resolved network/manifest/links/discovery artifacts, input/output schemas, and focused publication tests including local HTTP retrieval. Phase 4 browser runtime foundation implemented — dependency-free runtime in `agentic_web/runtime/` that loads and validates the publication and executes the declared front agent through a provider interface, with runtime tests against the real artifacts. Phase 5 multi-agent orchestration implemented — the front agent may delegate once to an agent declared in its `tools` list (canonical specialist `report_analysis_agent`); the runtime enforces exact delegation-payload preservation, validates specialist input and the canonical structured specialist output, shares one bounded budget across all stages, and rejects recursive delegation, with deterministic-provider tests including the real publication. Phase 4.1 browser/inference conformance upgrade implemented against MVP Profile 0.3 §§1–6 — browser-native ES-module entry point with no Node-only execution paths, the publication loading and validating in the browser before any model call, a real OpenAI-compatible streaming/tool-calling provider with classified errors, caller-router precedence with scoped session-only credentials (header-only to the selected router, clearable, never in URLs/prompts/errors or to peer origins), bounded history/concurrency/elapsed-time controls, and accurate outcome reporting including `unknown` for unconfirmed dispatched requests — all with fake-endpoint tests and full Phase 3–5 regression passage. See `PUBLICATION_PIPELINE.md`, `BROWSER_RUNTIME.md`, and `CONFORMANCE_MATRIX.md`.
Phase 6 site actions and MCP integration implemented — caller-registered site actions (`src/capabilities.js`) and an MCP Streamable-HTTP client (`src/mcp.js`) execute through one approval-gated, schema-validated capability service (`src/capability-service.js`, `src/approval.js`) integrated into the existing executor budgets; the model proposes only capability id + arguments; dispatched-but-unconfirmed writes report `unknown` and are never retried; mock-server tests only, no live MCP interoperability evidence. See `PHASE_6_IMPLEMENTATION.md`. Final hardening pass: dispatch settlement is guaranteed against signal-ignoring handlers (timeout/cancellation races with late-result discard), MCP registration is transactional with exact rollback, descriptors are deep-frozen with a reserved `mcp:` namespace, and the schema subset is strictly enforced (closed objects, rejected unsupported constraints, bounded nesting) — 159 runtime tests passing. Final acceptance pass: MCP registration is deadline-bounded across approval/initialize/discovery stages, and the client is dual-era — modern MCP 2026-07-28 (stateless per-request metadata, header mirroring, spec-defined legacy fallback) plus legacy 2025-11-25/2025-06-18/2025-03-26; 2024-11-05 explicitly unsupported (deprecated HTTP+SSE transport) — 182 runtime tests passing. Final protocol corrections: MRTR detection uses the spec discriminant `resultType: "input_required"` (inputRequests-only, requestState-only, or both) and the modern probe recognizes HeaderMismatch (-32020) and MissingRequiredClientCapability (-32021) as fail-closed modern errors alongside UnsupportedProtocolVersion (-32022) negotiation, with legacy fallback only for empty/unrecognized probe responses — 189 runtime tests passing.
Phase 7 peer interoperability implemented per MVP Profile 0.3 §3.2/§6 (`src/peer.js`): exact-name peer resolution from the site-base manifest, explicit per-origin/per-hop approval before any contact, bounded retrieval through existing publication validation, and local execution under the caller's provider/policy with structured results and cycle bounds; coded-tool bundles, registries, and hosted peer execution are not implemented — 238 runtime tests passing (peer fetch lifecycle — streaming-only fail-closed retrieval, never-awaited cleanup, in-lifecycle parse validation — and per-chain depth/cycle semantics corrected after re-audits; see `PHASE_7_IMPLEMENTATION.md`). Baseline verified against Profile 0.2 at competition start (2026-11-11; official repository `https://github.com/cognizant-ai-labs/agentic-web`, commit `fd872b9221aeb8ff762b75a5badbf84b23c133cc`, specification blob `7a09be795cc3eee47f601f1a6bc7dc26d408f7a9`) and Profile 0.3 (official repository commit `a0ceda34e4f2e653223e13e63282abc9b60eaf7c`, specification blob `b72fcdf433e323e30a6052e9e0c0718b835672c1`); these commits belong to the official specification repository, not to this VYRA repository; 0.2-vs-0.3 judging acceptance and team eligibility remain organizer confirmations.
Phase 8 general consent/privacy engine implemented (`src/consent.js`): fail-closed approver-callback consent for model-download, private-inference, and document-processing operations with typed metadata-only contexts, timeout/cancellation racing, per-operation decisions (scoped model-download memory only on explicit opt-in), and private-context exclusion by construction; Phase 6/7 approval semantics retained unchanged — 19 new consent tests, 257 runtime tests passing at that stage. Phase 9 browser-local WebLLM inference implemented (`src/webllm.js`): the declared `browser://webllm` provider now performs real on-device inference behind the unchanged provider contract (declared model `Qwen2.5-0.5B-Instruct-q4f16_1-MLC`), with secure-context/WebGPU gating, consent-gated first load, singleton lifecycle, bounded generation, classified errors, and no mock or paid fallback; 26 fake-engine tests pass (284 runtime tests total), while real-browser/WebGPU evidence remains a separate recorded acceptance step (`examples/webllm-verify.html`) not claimable from the sandbox. Phase 10 medical document processing implemented in the Python backend (authoritative owner): PDF ingestion with size/MIME/signature validation, SHA-256 integrity recorded at ingestion and verifiable thereafter (integrity relative to ingestion — explicitly not issuer authentication), PyMuPDF line-preserving extraction rejecting corrupt/encrypted files, deterministic medical extraction ported from the prototype with verbatim excerpts and line-number provenance kept in backend metadata (canonical specialist schema and Phase 3 publication artifacts unchanged), prohibited-claim screens failing closed, and persistence through the existing document/report/finding models with severity and reference ranges always null; OCR out of scope (scanned PDFs complete with zero findings and an explicit uncertainty) — 163 backend tests passing (144 prior + 5 pre-existing skips + 19 new). See `PHASE_8_IMPLEMENTATION.md`, `PHASE_9_IMPLEMENTATION.md`, `PHASE_10_IMPLEMENTATION.md`, and `CONFORMANCE_MATRIX.md` §5b–§5d. **Not implemented (later phases):** medical intelligence execution (Phase 11), frontend integration (Phase 12), public deployment/live peer interoperability proof (Phase 13), OCR for scanned documents, and real-browser-binary WebGPU evidence for Phase 9 (adapter implemented and fake-engine verified; the recorded browser run on a WebGPU-capable machine remains outstanding and is not claimed here).
**Next task:** Phase 11 medical intelligence execution (not started; Phases 8–10 were completed in one coordinated effort recorded above).
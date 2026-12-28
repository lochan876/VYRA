
# VYRA — Agentic Web Specification Lock

**Project:** VYRA — Cognizant Open Agentic Web Challenge  
**Architecture baseline:** V2  
**Development branch:** backend-v2  
**Phase:** 4 — Browser Runtime Foundation (Phase 3 publication retained)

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

## 3. Implementation Principles

1. Follow the official Neuro SAN network model.
2. Use the official HOCON configuration model.
3. Publish a resolved, portable network artifact.
4. Publish the required agent manifest and peer-link metadata.
5. Keep secrets, credentials, and private medical information out of public artifacts.
6. Validate network definitions before publication.
7. Preserve compatibility with MVP Profile 0.2.

## 4. VYRA Phase 3 and Phase 4 Scope

### Phase 3 — Publication foundation

- Specification verification and conformance mapping.
- Initial two-agent network definition.
- Front-agent definition.
- Report-analysis agent definition.
- Network references and schemas.
- Network validation.
- Resolved portable network generation.
- Manifest and link metadata generation.
- Automated publication tests.

Phase 3 establishes the canonical network definition and its portable public publication artifacts. Its scope and acceptance records remain preserved as the historical publication baseline.

### Phase 4 — Browser runtime foundation

Phase 4 builds the browser-runtime foundation on top of the Phase 3 publication:

- Modular, dependency-free JavaScript browser runtime under `agentic_web/runtime/`.
- Documented public initialization and execution API.
- Publication loading from the manifest through the resolved network and link metadata.
- Relative URL resolution, HTTP and JSON checks, and publication identity validation.
- Network validation covering the front agent, agent references, cycles, schemas, models, and execution limits.
- Front-agent execution through an explicit inference-provider interface.
- Structured input validation and provider-output checking.
- Bounded execution budgets, timeout handling, cancellation, and isolated execution sessions.
- Explicit handling of provider errors and malformed responses.
- Runtime tests covering publication loading, validation, execution, failure handling, and compatibility with the Phase 3 publication.

The declared `browser://webllm` provider is treated as a Phase 9 integration contract. Phase 4 does not claim that actual browser-local WebLLM inference is operational.

Phase 4 executes only the declared front agent through the provider boundary. It does not implement full specialist delegation or multi-agent orchestration.

## 5. Later-Phase Boundaries

The following capabilities remain assigned to their respective later phases:

- Full multi-agent orchestration and delegation — Phase 5.
- Site actions and MCP execution — Phase 6.
- External peer execution and interoperability — Phase 7.
- Full consent, privacy, and security engines — Phase 8.
- Actual browser-local WebLLM inference — Phase 9.
- Medical document authentication and PDF processing — Phase 10.
- Medical intelligence execution — Phase 11.
- Frontend integration — Phase 12.
- Deployment — Phase 13.

The Phase 4 runtime foundation must not be interpreted as completion of these later capabilities.

## 6. Status

**Specification:** LOCKED — MVP Profile 0.2

**Phase 3 implementation:** Publication implemented — canonical HOCON source, deterministic publication pipeline (`agentic_web/tools/build_publication.py`), generated resolved network/manifest/links/discovery artifacts, input/output schemas, and focused publication tests including local HTTP retrieval.

**Phase 4 implementation:** Browser runtime foundation implemented — dependency-free runtime in `agentic_web/runtime/` that loads and validates the Phase 3 publication and executes the declared front agent through an explicit provider interface. Includes structured input validation, provider-output checks, bounded execution, timeout, cancellation, isolated sessions, and automated runtime tests.

The Phase 4 implementation handoff reports 33 passing runtime tests, successful JavaScript syntax checks, a successful Phase 3 publication check, 38 passing Phase 3 publication tests, and 144 passing backend tests with 5 skipped (PostgreSQL opt-in). These results remain subject to reproduction in the local working tree before final Phase 4 acceptance.

See `PUBLICATION_PIPELINE.md`, `BROWSER_RUNTIME.md`, and `CONFORMANCE_MATRIX.md`.

**Not implemented (later phases):** Delegation orchestration (Phase 5), site actions/MCP execution (Phase 6), peer execution (Phase 7), full consent and security engines (Phase 8), browser-local WebLLM inference (Phase 9; `browser://webllm` is a declared contract only), medical document processing (Phase 10), medical intelligence execution (Phase 11), frontend integration (Phase 12), and deployment (Phase 13).

**Next task:** Phase 5 multi-agent orchestration in the browser runtime.

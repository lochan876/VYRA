# VYRA — Agentic Web Specification Lock

**Project:** VYRA — Cognizant Open Agentic Web Challenge  
**Architecture baseline:** V2  
**Development branch:** backend-v2  
**Phase:** 5 — Multi-Agent Orchestration (Phase 3 publication and Phase 4 runtime retained)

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

**Specification:** LOCKED — MVP Profile 0.2
**Implementation:** Phase 3 publication implemented — canonical HOCON source, deterministic publication pipeline (`agentic_web/tools/build_publication.py`), generated resolved network/manifest/links/discovery artifacts, input/output schemas, and focused publication tests including local HTTP retrieval. Phase 4 browser runtime foundation implemented — dependency-free runtime in `agentic_web/runtime/` that loads and validates the publication and executes the declared front agent through a provider interface, with runtime tests against the real artifacts. See `PUBLICATION_PIPELINE.md`, `BROWSER_RUNTIME.md`, and `CONFORMANCE_MATRIX.md`.
**Not implemented (later phases):** Delegation orchestration (Phase 5), site actions/MCP execution (Phase 6), peer execution (Phase 7), full consent and security engines (Phase 8), browser-local WebLLM inference (Phase 9; `browser://webllm` is a declared contract only).
**Next task:** Phase 5 multi-agent orchestration in the browser runtime.
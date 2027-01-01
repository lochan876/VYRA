# VYRA — Phase 8 Implementation: General Consent & Privacy Engine

**Scope:** the general consent/privacy/security engine named in
`SPECIFICATION_LOCK.md` §5 and `CONFORMANCE_MATRIX.md` AW-13/AW-14.
Phase 6 capability approvals and Phase 7 peer approvals are retained
unchanged; this phase adds the missing general layer beside them.

## Implemented

- **`src/consent.js`** — `createConsentManager({ approver, timeoutMs,
  rememberModelDownload })` with typed consent contexts:
  - `model_download` — explicit, scoped consent before first-load model
    download (network contact). Remembered per model id within one
    manager instance **only** when the caller opts in
    (`rememberModelDownload: true`); never persisted; denials never
    remembered.
  - `private_inference` — inference over private caller-supplied input.
  - `document_processing` — private medical-document processing
    (browser-side gate before upload/processing).
  - Generic `requestConsent(context, { signal, timeoutMs })` for other
    protected operations.
- **Fail-closed matrix** (every path denies): no approver
  (`CONSENT_NOT_AVAILABLE`), denial (`CONSENT_DENIED`), approver
  throw/rejection (`CONSENT_FAILED`), timeout (`CONSENT_TIMEOUT`),
  cancellation (`CONSENT_CANCELLED`). Late approver settlements after
  timeout/cancel are discarded and observed (never unhandled, never
  retroactively granting).
- **Privacy by construction:** contexts are sanitized to whitelisted
  metadata fields (`type`, `purpose`, `destination`, `modelId`,
  `documentId`, `mimeType`, `sizeBytes`, `agentName`, `stage`,
  `inputKind`; strings trimmed/length-capped). Raw report text, history,
  and credentials cannot reach the approver even if a caller passes them.
- **`runWithConsent`** converts denial into `ConsentError` (new additive
  export in `src/errors.js`) carrying the precise decision code and
  consent type; messages never echo private content.
- **No unintended caching:** decisions are per-operation by default;
  the Phase 6 scoped in-memory MCP-server memory and Phase 7
  never-cached peer approvals are untouched.

## Verification

- `runtime/tests/consent.test.js` — **20 tests, passing** (incl. audit test: remembered model-download consent never satisfies other context types): decision
  shapes, all fail-closed modes, timeout/cancel racing with late-result
  discard (incl. late-rejection hygiene), pre-aborted signal (approver
  never invoked), no-cache default, scoped model-download memory
  (per-id, per-instance, denials excluded), hostile-field stripping,
  length caps, `runWithConsent` semantics, context immutability.
- Regression: full runtime suite green (238 pre-existing tests intact);
  Phase 6/7 approval behavior byte-unchanged (`approval.js`, `peer.js`
  unmodified).

## Coverage — what is and is not protected (audit F-03)

The engine provides the decision mechanism; protection exists only where
a caller actually routes an operation through it:

- **Protected when wired:** capability execution (Phase 6 manager),
  peer contact (Phase 7 manager), and browser-local model download
  (Phase 9 provider — a consent manager is now **required** on the
  default, non-injected path; `WEBLLM_CONSENT_REQUIRED` otherwise).
- **Not yet protected inside the runtime/backend:** `private_inference`
  and `document_processing` consent contexts are caller-facing APIs with
  no internal consumer. OpenAI-compatible dispatch sends caller-supplied
  text to the caller-selected router without a consent gate (router
  choice itself is the caller's explicit act), and Phase 10 backend
  document processing has no server-side consent/authentication (the API
  is loopback-restricted pending authentication — see
  `PHASE_10_IMPLEMENTATION.md`). The existence of these helper APIs must
  never be represented as protection for those paths. Scoped
  model-download memory never satisfies other context types (tested).

## Boundaries & limitations

- The engine is a library boundary: consent UX is the caller site's
  approver callback. The runtime cannot show UI.
- Browser-side `document_processing` consent gates submission; the
  Phase 10 backend has no auth/session yet, so server-side enforcement
  of that consent is a documented caller responsibility.
- Consent decisions are not persisted anywhere (by design); audit
  trails, if required later, must be caller-side.

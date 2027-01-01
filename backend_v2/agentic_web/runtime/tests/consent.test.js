// Phase 8 consent engine tests: fail-closed decisions, timeout/cancellation
// racing, no unintended caching, scoped model-download memory, and
// privacy-safe context construction (raw private content never reaches
// the approver).

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CONSENT_DECISION_CODES,
  ConsentError,
  createConsentManager,
} from "../src/index.js";

const CTX = { type: "document_processing", documentId: "doc-1", mimeType: "application/pdf" };

test("granted approver (boolean true) grants consent", async () => {
  const manager = createConsentManager({ approver: async () => true });
  const decision = await manager.requestConsent(CTX);
  assert.equal(decision.granted, true);
  assert.equal(decision.code, CONSENT_DECISION_CODES.GRANTED);
});

test("approver decision shapes: {approved:true} and {granted:true} grant; anything else denies", async () => {
  for (const [shape, expected] of [
    [{ approved: true }, true],
    [{ granted: true }, true],
    [{ approved: false }, false],
    [false, false],
    [undefined, false],
    ["yes", false],
    [{}, false],
  ]) {
    const manager = createConsentManager({ approver: async () => shape });
    const decision = await manager.requestConsent(CTX);
    assert.equal(decision.granted, expected, `shape ${JSON.stringify(shape)}`);
    if (!expected) assert.equal(decision.code, CONSENT_DECISION_CODES.DENIED);
  }
});

test("no approver configured denies fail-closed", async () => {
  const manager = createConsentManager();
  const decision = await manager.requestConsent(CTX);
  assert.deepEqual(decision, {
    granted: false,
    code: CONSENT_DECISION_CODES.NOT_AVAILABLE,
  });
});

test("approver throw and rejection deny as CONSENT_FAILED", async () => {
  const throwing = createConsentManager({
    approver: () => {
      throw new Error("ui exploded");
    },
  });
  assert.equal(
    (await throwing.requestConsent(CTX)).code,
    CONSENT_DECISION_CODES.FAILED,
  );
  const rejecting = createConsentManager({
    approver: async () => {
      throw new Error("ui exploded");
    },
  });
  const decision = await rejecting.requestConsent(CTX);
  assert.equal(decision.granted, false);
  assert.equal(decision.code, CONSENT_DECISION_CODES.FAILED);
});

test("hanging approver times out denied; late grant is discarded", async () => {
  let release;
  let calls = 0;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const manager = createConsentManager({
    approver: () => {
      calls += 1;
      return gate;
    },
    timeoutMs: 25,
  });
  const decision = await manager.requestConsent(CTX);
  assert.deepEqual(decision, {
    granted: false,
    code: CONSENT_DECISION_CODES.TIMEOUT,
  });
  release(true); // late grant must not retroactively change the decision
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(decision.code, CONSENT_DECISION_CODES.TIMEOUT);
  assert.equal(decision.granted, false);
  assert.equal(calls, 1); // no hidden re-ask or cached grant resulted
});

test("pre-aborted signal denies cancelled without invoking the approver", async () => {
  let calls = 0;
  const manager = createConsentManager({
    approver: async () => {
      calls += 1;
      return true;
    },
  });
  const controller = new AbortController();
  controller.abort();
  const decision = await manager.requestConsent(CTX, { signal: controller.signal });
  assert.equal(decision.code, CONSENT_DECISION_CODES.CANCELLED);
  assert.equal(calls, 0);
});

test("abort during the wait denies cancelled and the late result is discarded", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const manager = createConsentManager({ approver: () => gate });
  const controller = new AbortController();
  const pending = manager.requestConsent(CTX, { signal: controller.signal });
  controller.abort();
  const decision = await pending;
  assert.equal(decision.code, CONSENT_DECISION_CODES.CANCELLED);
  release(true);
  await new Promise((resolve) => setTimeout(resolve, 10));
});

test("late approver rejection after timeout/cancel is never unhandled", async () => {
  let rejectGate;
  const gate = new Promise((_, reject) => {
    rejectGate = reject;
  });
  const manager = createConsentManager({ approver: () => gate, timeoutMs: 15 });
  const decision = await manager.requestConsent(CTX);
  assert.equal(decision.code, CONSENT_DECISION_CODES.TIMEOUT);
  rejectGate(new Error("late failure"));
  // If this rejection were unhandled, the test process would report it.
  await new Promise((resolve) => setTimeout(resolve, 20));
});

test("decisions are not cached by default: approver runs per operation", async () => {
  let calls = 0;
  const manager = createConsentManager({
    approver: async () => {
      calls += 1;
      return true;
    },
  });
  await manager.requestConsent(CTX);
  await manager.requestConsent(CTX);
  assert.equal(calls, 2);
  assert.deepEqual(manager.rememberedModels(), []);
});

test("model-download consent is ask-every-time by default", async () => {
  let calls = 0;
  const manager = createConsentManager({
    approver: async () => {
      calls += 1;
      return true;
    },
  });
  const meta = { modelId: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC" };
  await manager.requestModelDownloadConsent(meta);
  const second = await manager.requestModelDownloadConsent(meta);
  assert.equal(calls, 2);
  assert.equal(second.code, CONSENT_DECISION_CODES.GRANTED);
});

test("rememberModelDownload scopes memory to one model id in this instance only", async () => {
  let calls = 0;
  const manager = createConsentManager({
    rememberModelDownload: true,
    approver: async () => {
      calls += 1;
      return true;
    },
  });
  const modelA = { modelId: "model-a" };
  const modelB = { modelId: "model-b" };
  await manager.requestModelDownloadConsent(modelA);
  const remembered = await manager.requestModelDownloadConsent(modelA);
  assert.equal(remembered.code, CONSENT_DECISION_CODES.REMEMBERED);
  assert.equal(calls, 1);
  await manager.requestModelDownloadConsent(modelB);
  assert.equal(calls, 2); // different model id is asked again
  assert.deepEqual([...manager.rememberedModels()].sort(), ["model-a", "model-b"]);
  // A new manager instance remembers nothing.
  const fresh = createConsentManager({
    rememberModelDownload: true,
    approver: async () => true,
  });
  assert.deepEqual(fresh.rememberedModels(), []);
  // Denials are never remembered.
  const denying = createConsentManager({
    rememberModelDownload: true,
    approver: async () => false,
  });
  await denying.requestModelDownloadConsent(modelA);
  assert.deepEqual(denying.rememberedModels(), []);
});

test("approver receives only whitelisted metadata; private content is stripped", async () => {
  let seen;
  const manager = createConsentManager({
    approver: async (context) => {
      seen = context;
      return true;
    },
  });
  await manager.requestConsent({
    type: "private_inference",
    agentName: "report_analysis_agent",
    stage: "specialist",
    inputKind: "report_text",
    // Hostile/private extras that must never reach the approver:
    rawText: "Patient name: SECRET REPORT TEXT",
    reportText: "SECRET",
    history: [{ input: { request: "SECRET" } }],
    credentials: { authorization: "Bearer SECRET" },
    purpose: "Explain the supplied report.",
  });
  assert.equal(seen.rawText, undefined);
  assert.equal(seen.reportText, undefined);
  assert.equal(seen.history, undefined);
  assert.equal(seen.credentials, undefined);
  assert.equal(seen.agentName, "report_analysis_agent");
  assert.equal(seen.inputKind, "report_text");
  assert.ok(Object.isFrozen(seen));
});

test("string fields are trimmed and length-capped; invalid sizeBytes is dropped", async () => {
  let seen;
  const manager = createConsentManager({
    approver: async (context) => {
      seen = context;
      return true;
    },
  });
  await manager.requestDocumentProcessingConsent({
    documentId: `  ${"x".repeat(400)}  `,
    mimeType: " application/pdf ",
    sizeBytes: Number.NaN,
  });
  assert.equal(seen.documentId.length, 256);
  assert.equal(seen.mimeType, "application/pdf");
  assert.equal(seen.sizeBytes, undefined);
});

test("invalid contexts and options are TypeErrors, never silent grants", async () => {
  const manager = createConsentManager({ approver: async () => true });
  await assert.rejects(() => manager.requestConsent({}), TypeError);
  await assert.rejects(() => manager.requestConsent(null), TypeError);
  await assert.rejects(() => manager.requestConsent(CTX, { timeoutMs: -1 }), TypeError);
  await assert.rejects(() => manager.requestModelDownloadConsent({}), TypeError);
  assert.throws(() => createConsentManager({ approver: "yes" }), TypeError);
  assert.throws(() => createConsentManager({ timeoutMs: 0 }), TypeError);
});

test("runWithConsent runs the operation only on grant", async () => {
  let ran = 0;
  const granting = createConsentManager({ approver: async () => ({ granted: true }) });
  const value = await granting.runWithConsent(CTX, {}, async (decision) => {
    ran += 1;
    assert.equal(decision.granted, true);
    return "done";
  });
  assert.equal(value, "done");
  assert.equal(ran, 1);
});

test("runWithConsent throws ConsentError with the decision code on denial", async () => {
  const denying = createConsentManager({ approver: async () => false });
  await assert.rejects(
    () =>
      denying.runWithConsent(CTX, {}, async () => {
        throw new Error("must not run");
      }),
    (error) => {
      assert.ok(error instanceof ConsentError);
      assert.equal(error.code, CONSENT_DECISION_CODES.DENIED);
      assert.equal(error.reason, CONSENT_DECISION_CODES.DENIED);
      assert.equal(error.consentType, "document_processing");
      // The message names the type only — never private content.
      assert.ok(!error.message.includes("SECRET"));
      return true;
    },
  );
});

test("runWithConsent without an approver denies and never runs", async () => {
  const manager = createConsentManager();
  await assert.rejects(
    () => manager.runWithConsent(CTX, {}, async () => "ran"),
    (error) => error instanceof ConsentError && error.code === "CONSENT_NOT_AVAILABLE",
  );
});

test("private-inference convenience builder carries no input content", async () => {
  let seen;
  const manager = createConsentManager({
    approver: async (context) => {
      seen = context;
      return true;
    },
  });
  await manager.requestPrivateInferenceConsent({
    agentName: "vyra_front_agent",
    stage: "front_agent",
    inputKind: "report_text",
    request: "SECRET REPORT TEXT",
  });
  assert.equal(seen.type, "private_inference");
  assert.equal(seen.request, undefined);
});

test("mutating the approver-visible clone cannot affect manager state", async () => {
  const manager = createConsentManager({
    approver: async (context) => {
      try {
        context.type = "tampered";
      } catch {
        /* frozen in strict mode modules */
      }
      return true;
    },
  });
  const decision = await manager.requestConsent(CTX);
  assert.equal(decision.granted, true);
  assert.equal(CTX.type, "document_processing"); // caller object untouched
});

test("remembered model-download consent never satisfies private-inference or document contexts (F-03)", async () => {
  let calls = 0;
  const manager = createConsentManager({
    rememberModelDownload: true,
    approver: async () => {
      calls += 1;
      return true;
    },
  });
  const meta = { modelId: "model-a" };
  await manager.requestModelDownloadConsent(meta);
  const remembered = await manager.requestModelDownloadConsent(meta);
  assert.equal(remembered.code, CONSENT_DECISION_CODES.REMEMBERED);
  assert.equal(calls, 1);

  // The scoped memory must not leak across consent types: each of these
  // still goes through the approver, per operation.
  const inference = await manager.requestPrivateInferenceConsent({
    agentName: "vyra_front_agent",
    stage: "front_agent",
    inputKind: "report_text",
  });
  assert.equal(inference.code, CONSENT_DECISION_CODES.GRANTED); // not REMEMBERED
  assert.equal(calls, 2);

  const doc = await manager.requestDocumentProcessingConsent({
    documentId: "doc-9",
    mimeType: "application/pdf",
    sizeBytes: 1234,
  });
  assert.equal(doc.code, CONSENT_DECISION_CODES.GRANTED); // not REMEMBERED
  assert.equal(calls, 3);
});

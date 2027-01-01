// Execution foundation tests: front-agent invocation through a provider,
// structured input/output handling, limits, failures, cancellation, session
// isolation, and the no-mock-fallback guarantees.

import assert from "node:assert/strict";
import test from "node:test";

import { createRuntime } from "../src/executor.js";
import {
  createDeterministicTestProvider,
  createWebLlmProvider,
} from "../src/provider.js";
import { validNetwork, validPublicationObject } from "./helpers.js";

function runtimeWith(provider, policy, network) {
  return createRuntime({
    publication: validPublicationObject(network),
    provider,
    policy,
  });
}

test("executes the front agent once through the provider", async () => {
  const provider = createDeterministicTestProvider("front answer");
  const runtime = runtimeWith(provider);
  const session = runtime.createSession();
  const result = await session.execute({ request: "Explain this term." });

  assert.equal(result.output.text, "front answer");
  assert.equal(result.frontMan, "front_agent");
  assert.deepEqual(result.executedAgents, ["front_agent"]);
  assert.equal(result.stepsUsed, 1);
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].request.agent.name, "front_agent");
  assert.deepEqual(provider.calls[0].request.input, {
    request: "Explain this term.",
  });
  // Phase 4 does not delegate: the specialist is never invoked.
  assert.ok(provider.calls.every((c) => c.request.agent.name === "front_agent"));
});

test("accepts { text } provider results and validates structured input", async () => {
  const provider = createDeterministicTestProvider(() => ({ text: "ok" }));
  const session = runtimeWith(provider).createSession();

  await assert.rejects(session.execute({}), (e) => e.code === "INPUT_INVALID");
  await assert.rejects(session.execute({ request: 42 }), (e) => e.code === "INPUT_INVALID");
  await assert.rejects(session.execute({ request: "  " }), (e) => e.code === "INPUT_INVALID");
  await assert.rejects(
    session.execute({ request: "x", extra: true }),
    (e) => e.code === "INPUT_INVALID",
  );
  await assert.rejects(session.execute("request"), (e) => e.code === "INPUT_INVALID");

  const result = await session.execute({ request: "valid" });
  assert.equal(result.output.text, "ok");
  // Invalid inputs do not consume provider invocations.
  assert.equal(provider.calls.length, 1);
});

test("enforces network and caller step limits without widening policy", async () => {
  const provider = createDeterministicTestProvider("answer");
  // Network declares max_steps 4; caller policy tightens it to 2.
  const runtime = runtimeWith(provider, { maxSteps: 2 });
  assert.equal(runtime.effectiveMaxSteps, 2);
  const session = runtime.createSession();
  await session.execute({ request: "one" });
  await session.execute({ request: "two" });
  await assert.rejects(
    session.execute({ request: "three" }),
    (e) => e.code === "EXECUTION_LIMIT_EXCEEDED",
  );
  assert.equal(provider.calls.length, 2);

  // Caller policy cannot widen the network budget.
  const wide = runtimeWith(provider, { maxSteps: 500 });
  assert.equal(wide.effectiveMaxSteps, 4);

  // Invalid policies are rejected at construction.
  assert.throws(() => runtimeWith(provider, { maxSteps: 0 }), (e) => e.code === "POLICY_INVALID");
  assert.throws(
    () => runtimeWith(provider, { timeoutMs: -1 }),
    (e) => e.code === "POLICY_INVALID",
  );
});

test("propagates provider failures as PROVIDER_ERROR with cause", async () => {
  const boom = new Error("upstream exploded");
  const provider = createDeterministicTestProvider(() => {
    throw boom;
  });
  const session = runtimeWith(provider).createSession();
  await assert.rejects(session.execute({ request: "x" }), (e) => {
    assert.equal(e.code, "PROVIDER_ERROR");
    assert.equal(e.cause, boom);
    // The caller's input is not echoed into the error message.
    assert.ok(!e.message.includes("upstream exploded"));
    return true;
  });
  assert.equal(session.getState().executionsFailed, 1);
});

test("rejects malformed structured provider outputs", async () => {
  for (const bad of ["", "   ", 42, null, {}, { text: "" }, { output: "x" }, []]) {
    const provider = createDeterministicTestProvider(() => bad);
    const session = runtimeWith(provider).createSession();
    await assert.rejects(
      session.execute({ request: "x" }),
      (e) => e.code === "PROVIDER_MALFORMED_RESPONSE",
    );
  }
  // Oversized responses are rejected under the caller size policy.
  const provider = createDeterministicTestProvider("1234567890");
  const session = runtimeWith(provider, { maxResponseChars: 4 }).createSession();
  await assert.rejects(
    session.execute({ request: "x" }),
    (e) => e.code === "PROVIDER_MALFORMED_RESPONSE",
  );
});

test("supports cancellation before and during provider invocation", async () => {
  const provider = createDeterministicTestProvider("answer");
  const session = runtimeWith(provider).createSession();

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    session.execute({ request: "x" }, { signal: preAborted.signal }),
    (e) => e.code === "EXECUTION_CANCELLED",
  );
  assert.equal(provider.calls.length, 0);

  // Provider that only settles when its signal aborts.
  const hanging = {
    id: "hanging",
    complete: (_request, context) =>
      new Promise((_resolve, reject) => {
        context.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      }),
  };
  const hangingSession = runtimeWith(hanging, { timeoutMs: 1000 }).createSession();
  const controller = new AbortController();
  const pending = hangingSession.execute(
    { request: "x" },
    { signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(pending, (e) => e.code === "EXECUTION_CANCELLED");
});

test("times out a provider that never settles", async () => {
  const hanging = {
    id: "hanging",
    complete: (_request, context) =>
      new Promise((_resolve, reject) => {
        context.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      }),
  };
  const session = runtimeWith(hanging, { timeoutMs: 25 }).createSession();
  await assert.rejects(
    session.execute({ request: "x" }),
    (e) => e.code === "EXECUTION_TIMEOUT",
  );
});

test("keeps execution state isolated between sessions", async () => {
  const provider = createDeterministicTestProvider("answer");
  const runtime = runtimeWith(provider, { maxSteps: 1 });
  const first = runtime.createSession();
  const second = runtime.createSession();
  assert.notEqual(first.id, second.id);

  await first.execute({ request: "one" });
  await assert.rejects(
    first.execute({ request: "again" }),
    (e) => e.code === "EXECUTION_LIMIT_EXCEEDED",
  );
  // The second session has its own untouched budget.
  const result = await second.execute({ request: "two" });
  assert.equal(result.stepsUsed, 1);
  assert.equal(first.getState().stepsUsed, 1);
  assert.equal(second.getState().executionsCompleted, 1);
  assert.equal(first.getState().executionsFailed, 1);

  first.close();
  await assert.rejects(
    first.execute({ request: "closed" }),
    (e) => e.code === "EXECUTION_SESSION_CLOSED",
  );
});

test("never installs a default or mock provider", async () => {
  // Missing provider: construction fails instead of substituting anything.
  assert.throws(
    () => createRuntime({ publication: validPublicationObject() }),
    (e) => e.code === "PROVIDER_REQUIRED",
  );
  assert.throws(
    () => createRuntime({ publication: validPublicationObject(), provider: {} }),
    (e) => e.code === "PROVIDER_REQUIRED",
  );

  // The declared browser://webllm provider (Phase 9) fails loudly when the
  // browser-local path cannot run — here, Node has no WebGPU. It never
  // fabricates a response and never falls back to a mock route.
  const webllm = createWebLlmProvider();
  assert.equal(webllm.baseUrl, "browser://webllm");
  const session = runtimeWith(webllm).createSession();
  await assert.rejects(
    session.execute({ request: "x" }),
    (e) => e.code === "WEBLLM_WEBGPU_UNAVAILABLE",
  );
});

test("rejects providers that do not serve the declared router", () => {
  const byok = createDeterministicTestProvider("x", { id: "byok" });
  byok.baseUrl = "https://someone-elses-endpoint.example/v1";
  assert.throws(
    () => runtimeWith(byok),
    (e) => e.code === "PROVIDER_ROUTER_MISMATCH",
  );
  // The manifest's declared BYOK route remains acceptable when a caller
  // deliberately chooses a provider for it.
  const declaredByok = createDeterministicTestProvider("x", { id: "byok" });
  declaredByok.baseUrl = "https://api.openai.com/v1";
  assert.doesNotThrow(() => runtimeWith(declaredByok));
});

test("createRuntime re-validates hand-assembled publications", () => {
  const network = validNetwork();
  network.tools[0].tools = ["ghost_agent"];
  assert.throws(
    () => runtimeWith(createDeterministicTestProvider("x"), undefined, network),
    (e) => e.code === "NETWORK_INVALID",
  );
});

test("lifecycle events carry identifiers only, never input or output", async () => {
  const events = [];
  const provider = createDeterministicTestProvider("secret output text");
  const session = runtimeWith(provider, {
    onEvent: (event) => events.push(event),
  }).createSession();
  await session.execute({ request: "secret input text" });
  assert.deepEqual(
    events.map((e) => e.type),
    ["execution.started", "execution.completed"],
  );
  const serialized = JSON.stringify(events);
  assert.ok(!serialized.includes("secret input"));
  assert.ok(!serialized.includes("secret output"));
});

// Phase 9 WebLLM provider tests: real adapter behind the existing
// provider contract, exercised with injected fake engines (no WebGPU, no
// network, no model download). Covers lifecycle singleton/retry, Phase 8
// consent gating, stage mapping, bounded generation, abort/timeout
// classification, malformed/truncated output handling, and end-to-end
// executor integration proving the adapter cannot bypass runtime
// delegation exactness or specialist-output validation.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_WEBLLM_MODEL_ID,
  ProviderError,
  createConsentManager,
  createRuntime,
  createWebLlmProvider,
} from "../src/index.js";
import {
  validPublicationObject,
  validSpecialistOutput,
  vyraPublicationObject,
} from "./helpers.js";

function choice(content, finishReason = "stop") {
  return { choices: [{ message: { content }, finish_reason: finishReason }] };
}

function fakeEngine(respond) {
  const calls = [];
  const engine = {
    calls,
    unloadCalls: 0,
    async unload() {
      engine.unloadCalls += 1;
    },
    chat: {
      completions: {
        create: async (args) => {
          calls.push(args);
          return respond(args, calls.length);
        },
      },
    },
  };
  return engine;
}

function frontRequest(input = { request: "Explain haemoglobin." }) {
  return {
    agent: { name: "vyra_front_agent", instructions: "You are the front agent." },
    input,
    step: 1,
    stage: "front_agent",
  };
}

function specialistRequest() {
  return {
    agent: { name: "report_analysis_agent", instructions: "You are the specialist." },
    input: { request: "Summarize.\n\nREPORT TEXT:\nHaemoglobin A1c: 42 mmol/mol" },
    step: 2,
    stage: "specialist",
  };
}

function baseContext(extra = {}) {
  return {
    networkName: "vyra_medical_intelligence",
    frontMan: "vyra_front_agent",
    router: { base_url: "browser://webllm", mock: false },
    maxSteps: 8,
    stage: "front_agent",
    tools: [],
    ...extra,
  };
}

test("provider identity: browser-webllm router, declared default model, frozen", () => {
  const provider = createWebLlmProvider({ engineFactory: async () => fakeEngine(() => choice("x")) });
  assert.equal(provider.id, "browser-webllm");
  assert.equal(provider.baseUrl, "browser://webllm");
  assert.equal(provider.modelName, DEFAULT_WEBLLM_MODEL_ID);
  assert.equal(DEFAULT_WEBLLM_MODEL_ID, "Qwen2.5-0.5B-Instruct-q4f16_1-MLC");
  assert.ok(Object.isFrozen(provider));
  assert.equal(typeof provider.complete, "function");
  assert.equal(typeof provider.dispose, "function");
});

test("default provider in Node fails loudly: no WebGPU, no mock, no fallback", async () => {
  const provider = createWebLlmProvider();
  await assert.rejects(
    () => provider.complete(frontRequest(), baseContext()),
    (e) => e instanceof ProviderError && e.code === "WEBLLM_WEBGPU_UNAVAILABLE",
  );
});

test("front-agent plain text passes through; messages mirror the OpenAI provider", async () => {
  const engine = fakeEngine(() => choice("Haemoglobin carries oxygen."));
  const provider = createWebLlmProvider({ engineFactory: async () => engine, maxTokens: 321 });
  const out = await provider.complete(
    frontRequest({ request: "What does haemoglobin measure?" }),
    baseContext(),
  );
  assert.equal(out, "Haemoglobin carries oxygen.");
  assert.equal(engine.calls.length, 1);
  const args = engine.calls[0];
  assert.equal(args.temperature, 0);
  assert.equal(args.max_tokens, 321);
  assert.deepEqual(args.messages[0], { role: "system", content: "You are the front agent." });
  assert.deepEqual(args.messages[1], { role: "user", content: "What does haemoglobin measure?" });
});

test("front-agent history is carried in order (bounded by executor policy upstream)", async () => {
  const engine = fakeEngine(() => choice("ok"));
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  const request = frontRequest();
  request.history = [
    { input: { request: "first question" }, output: { text: "first answer" } },
  ];
  await provider.complete(request, baseContext());
  const roles = engine.calls[0].messages.map((m) => m.role);
  assert.deepEqual(roles.slice(0, 3), ["system", "user", "assistant"]);
  assert.equal(engine.calls[0].messages[1].content, "first question");
});

test("front-agent delegation JSON string is returned as a parsed object", async () => {
  const delegation = {
    delegation: {
      agent: "report_analysis_agent",
      input: { request: "Summarize.\n\nREPORT TEXT:\nHaemoglobin A1c: 42 mmol/mol" },
    },
  };
  const engine = fakeEngine(() => choice(JSON.stringify(delegation)));
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  const out = await provider.complete(
    frontRequest(),
    baseContext({ tools: [{ name: "report_analysis_agent" }] }),
  );
  assert.deepEqual(out, delegation);
  // The delegation suffix instructs exact report copying.
  const suffix = engine.calls[0].messages.at(-1);
  assert.match(suffix.content, /exactly one JSON object/);
  assert.match(suffix.content, /report_analysis_agent/);
});

test("no delegation suffix when the front agent declares no tools", async () => {
  const engine = fakeEngine(() => choice("plain"));
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  await provider.complete(frontRequest(), baseContext({ tools: [] }));
  assert.equal(engine.calls[0].messages.length, 2); // system + user only
});

test("specialist JSON string is returned as a parsed object with strict-schema suffix", async () => {
  const expected = validSpecialistOutput();
  const engine = fakeEngine(() => choice(JSON.stringify(expected)));
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  const out = await provider.complete(specialistRequest(), baseContext({ stage: "specialist" }));
  assert.deepEqual(out, expected);
  const suffix = engine.calls[0].messages.at(-1);
  assert.match(suffix.content, /exactly one JSON object/);
  assert.match(suffix.content, /safety_note/);
});

test("specialist malformed text is returned raw for runtime rejection", async () => {
  const engine = fakeEngine(() => choice("not json at all"));
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  const out = await provider.complete(specialistRequest(), baseContext({ stage: "specialist" }));
  assert.equal(out, "not json at all");
});

test("empty front output is a malformed provider response", async () => {
  const engine = fakeEngine(() => choice("   "));
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  await assert.rejects(
    () => provider.complete(frontRequest(), baseContext()),
    (e) => e instanceof ProviderError && e.code === "PROVIDER_MALFORMED_RESPONSE",
  );
});

test("non-stop finish reason discards truncated output as incomplete", async () => {
  const engine = fakeEngine(() => choice("partial answer", "length"));
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  await assert.rejects(
    () => provider.complete(frontRequest(), baseContext()),
    (e) => e.code === "WEBLLM_INCOMPLETE_OUTPUT" && e.outcome === "failed",
  );
});

test("model loads once (singleton) across sequential and concurrent calls", async () => {
  let factoryCalls = 0;
  const engine = fakeEngine(() => choice("ok"));
  const provider = createWebLlmProvider({
    engineFactory: async () => {
      factoryCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 15));
      return engine;
    },
  });
  await provider.complete(frontRequest(), baseContext());
  await Promise.all([
    provider.complete(frontRequest(), baseContext()),
    provider.complete(frontRequest(), baseContext()),
  ]);
  assert.equal(factoryCalls, 1);
  assert.equal(engine.calls.length, 3);
});

test("load failure is classified, and the next call may retry successfully", async () => {
  let attempts = 0;
  const engine = fakeEngine(() => choice("recovered"));
  const provider = createWebLlmProvider({
    engineFactory: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("weights exploded");
      return engine;
    },
  });
  await assert.rejects(
    () => provider.complete(frontRequest(), baseContext()),
    (e) => e.code === "WEBLLM_LOAD_FAILED" && e.cause instanceof Error,
  );
  const out = await provider.complete(frontRequest(), baseContext());
  assert.equal(out, "recovered");
  assert.equal(attempts, 2);
});

test("consent denial blocks the factory entirely (no download, no inference)", async () => {
  let factoryCalls = 0;
  const consentManager = createConsentManager({ approver: async () => false });
  const provider = createWebLlmProvider({
    consentManager,
    engineFactory: async () => {
      factoryCalls += 1;
      return fakeEngine(() => choice("x"));
    },
  });
  await assert.rejects(
    () => provider.complete(frontRequest(), baseContext()),
    (e) => e.code === "WEBLLM_CONSENT_DENIED",
  );
  assert.equal(factoryCalls, 0);
});

test("granted consent gates first load with a metadata-only context; later calls reuse the engine", async () => {
  const seen = [];
  const consentManager = createConsentManager({
    approver: async (context) => {
      seen.push(context);
      return true;
    },
  });
  let factoryCalls = 0;
  const provider = createWebLlmProvider({
    consentManager,
    engineFactory: async () => {
      factoryCalls += 1;
      return fakeEngine(() => choice("ok"));
    },
  });
  await provider.complete(frontRequest(), baseContext());
  await provider.complete(frontRequest(), baseContext());
  assert.equal(factoryCalls, 1);
  assert.equal(seen.length, 1); // load consent asked once, at first load
  assert.equal(seen[0].type, "model_download");
  assert.equal(seen[0].modelId, DEFAULT_WEBLLM_MODEL_ID);
});

test("generation timeout is classified and late engine results are discarded", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const engine = {
    chat: {
      completions: {
        create: async () => {
          await gate;
          return choice("too late");
        },
      },
    },
  };
  const provider = createWebLlmProvider({
    engineFactory: async () => engine,
    generationTimeoutMs: 30,
  });
  await assert.rejects(
    () => provider.complete(frontRequest(), baseContext()),
    (e) => e.code === "WEBLLM_TIMEOUT" && e.outcome === "timeout",
  );
  release();
  await new Promise((resolve) => setTimeout(resolve, 10)); // no unhandled rejection
});

test("caller abort during generation is classified cancelled", async () => {
  const engine = {
    chat: {
      completions: {
        create: () => new Promise(() => {}), // never settles
      },
    },
  };
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  const controller = new AbortController();
  const pending = provider.complete(
    frontRequest(),
    baseContext({ signal: controller.signal }),
  );
  controller.abort();
  await assert.rejects(pending, (e) => e.code === "WEBLLM_CANCELLED" && e.outcome === "cancelled");
});

test("generic engine failure is classified WEBLLM_GENERATION_FAILED with cause", async () => {
  const boom = new Error("engine exploded");
  const engine = {
    chat: {
      completions: {
        create: async () => {
          throw boom;
        },
      },
    },
  };
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  await assert.rejects(
    () => provider.complete(frontRequest(), baseContext()),
    (e) => e.code === "WEBLLM_GENERATION_FAILED" && e.cause === boom,
  );
});

test("model id resolution: options.modelName beats hint; hint beats default", async () => {
  const seen = [];
  const make = (options) =>
    createWebLlmProvider({
      ...options,
      engineFactory: async (modelId) => {
        seen.push(modelId);
        return fakeEngine(() => choice("ok"));
      },
    });
  await make({ modelName: "explicit-model" }).complete(
    frontRequest(),
    baseContext({ modelHint: "hint-model" }),
  );
  await make({}).complete(frontRequest(), baseContext({ modelHint: "hint-model" }));
  await make({}).complete(frontRequest(), baseContext());
  assert.deepEqual(seen, ["explicit-model", "hint-model", DEFAULT_WEBLLM_MODEL_ID]);
});

test("dispose unloads the engine; the next call reloads", async () => {
  let factoryCalls = 0;
  const engine = fakeEngine(() => choice("ok"));
  const provider = createWebLlmProvider({
    engineFactory: async () => {
      factoryCalls += 1;
      return engine;
    },
  });
  await provider.complete(frontRequest(), baseContext());
  await provider.dispose();
  assert.equal(engine.unloadCalls, 1);
  await provider.complete(frontRequest(), baseContext());
  assert.equal(factoryCalls, 2);
});

test("invalid options are TypeErrors", () => {
  assert.throws(() => createWebLlmProvider({ modelName: "" }), TypeError);
  assert.throws(() => createWebLlmProvider({ engineFactory: 42 }), TypeError);
  assert.throws(() => createWebLlmProvider({ maxTokens: 0 }), TypeError);
  assert.throws(() => createWebLlmProvider({ temperature: 3 }), TypeError);
  assert.throws(() => createWebLlmProvider({ generationTimeoutMs: -5 }), TypeError);
  assert.throws(() => createWebLlmProvider({ consentManager: {} }), TypeError);
});

test("end-to-end: executor delegation + specialist validation over the WebLLM adapter", async () => {
  const specialistOutput = validSpecialistOutput();
  const engine = fakeEngine((args) => {
    const system = args.messages[0]?.content ?? "";
    const hasToolResult = args.messages.some(
      (m) => typeof m.content === "string" && m.content.includes("Specialist result"),
    );
    if (hasToolResult) return choice("Final answer from the validated specialist result.");
    if (/specialist/i.test(system) && !/front agent/i.test(system)) {
      return choice(JSON.stringify(specialistOutput));
    }
    const user = args.messages.find((m) => m.role === "user");
    return choice(
      JSON.stringify({
        delegation: { agent: "report_analysis_agent", input: { request: user.content } },
      }),
    );
  });
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    policy: { maxSteps: 8 },
  });
  const requestText =
    "Summarize this report.\n\nREPORT TEXT:\nHaemoglobin A1c: 42 mmol/mol";
  const result = await runtime.createSession().execute({ request: requestText });
  assert.equal(result.delegated, true);
  assert.deepEqual(result.specialistOutput, specialistOutput);
  assert.match(result.output?.text ?? result.output ?? "", /Final answer/);
  assert.equal(engine.calls.length, 3); // front, specialist, front final
});

test("end-to-end: wrong safety note from the model is rejected by runtime validation", async () => {
  const badOutput = validSpecialistOutput({ safety_note: "Stay safe!" });
  const engine = fakeEngine((args) => {
    const system = args.messages[0]?.content ?? "";
    if (/specialist/i.test(system) && !/front agent/i.test(system)) {
      return choice(JSON.stringify(badOutput));
    }
    const user = args.messages.find((m) => m.role === "user");
    return choice(
      JSON.stringify({
        delegation: { agent: "report_analysis_agent", input: { request: user.content } },
      }),
    );
  });
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    policy: { maxSteps: 8 },
  });
  await assert.rejects(
    () =>
      runtime
        .createSession()
        .execute({ request: "Summarize.\n\nREPORT TEXT:\nHaemoglobin A1c: 42 mmol/mol" }),
    (e) => e.code === "SPECIALIST_OUTPUT_INVALID",
  );
});

test("environment checks precede consent: no approval asked when WebGPU is unavailable (F-06)", async () => {
  let approverCalls = 0;
  const consentManager = createConsentManager({
    approver: async () => {
      approverCalls += 1;
      return false; // would deny — but must never be asked in Node (no WebGPU)
    },
  });
  const provider = createWebLlmProvider({ consentManager });
  await assert.rejects(
    () => provider.complete(frontRequest(), baseContext()),
    (e) => e.code === "WEBLLM_WEBGPU_UNAVAILABLE",
  );
  assert.equal(approverCalls, 0);
});

test("real (non-injected) path refuses to load without a consent manager (F-02)", async () => {
  // Simulate a WebGPU-capable browser so the environment checks pass;
  // loading must then fail closed on the missing consent manager,
  // before any package import or network contact is attempted.
  const originalNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", {
    value: { gpu: { requestAdapter: async () => ({}) } },
    configurable: true,
  });
  try {
    const provider = createWebLlmProvider();
    await assert.rejects(
      () => provider.complete(frontRequest(), baseContext()),
      (e) => e instanceof ProviderError && e.code === "WEBLLM_CONSENT_REQUIRED",
    );
  } finally {
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      configurable: true,
    });
  }
});

test("injected engineFactory path remains embedder-owned and does not require a manager (F-02 boundary)", async () => {
  // engineFactory injection is explicit embedder/test machinery: the
  // caller supplied the engine itself, so no download consent applies.
  // When a manager IS supplied on this path it remains enforced (see the
  // consent-denial test above).
  const engine = fakeEngine(() => choice("embedder ok"));
  const provider = createWebLlmProvider({ engineFactory: async () => engine });
  const out = await provider.complete(frontRequest(), baseContext());
  assert.equal(out, "embedder ok");
});

test("generic publication still constructs with the WebLLM provider (router match)", () => {
  const provider = createWebLlmProvider({
    engineFactory: async () => fakeEngine(() => choice("x")),
  });
  assert.doesNotThrow(() =>
    createRuntime({ publication: validPublicationObject(), provider }),
  );
});

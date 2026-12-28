// Phase 5 orchestration tests: controlled front -> specialist -> front
// delegation through deterministic test providers. These tests prove the
// runtime's delegation, authorization, exact-payload, structured-output,
// and budget controls. They do not prove browser-local model inference.

import assert from "node:assert/strict";
import test from "node:test";

import { createRuntime } from "../src/executor.js";
import { loadPublication } from "../src/publication.js";
import { createDeterministicTestProvider } from "../src/provider.js";
import {
  realPublicationFetch,
  validSpecialistOutput,
  vyraNetwork,
  vyraPublicationObject,
} from "./helpers.js";

const QUESTION = "What does HbA1c mean?";
const REPORT = "Haemoglobin A1c: 42 mmol/mol";
const ORIGINAL = `${QUESTION}\n\nREPORT TEXT\n${REPORT}`;

function delegationProvider({
  delegationInput = { request: ORIGINAL },
  specialist,
  finalText = "Final answer grounded in the specialist result.",
  frontText,
} = {}) {
  return createDeterministicTestProvider((request) => {
    if (request.agent.name === "report_analysis_agent") {
      return specialist !== undefined ? specialist(request) : validSpecialistOutput();
    }
    if (request.stage === "front_agent_final") {
      return typeof finalText === "function" ? finalText(request) : finalText;
    }
    if (frontText !== undefined) return frontText(request);
    return { delegation: { agent: "report_analysis_agent", input: delegationInput } };
  });
}

function runtimeFor(provider, { policy, network } = {}) {
  return createRuntime({
    publication: vyraPublicationObject(network),
    provider,
    policy,
  });
}

test("successful front -> specialist -> front execution preserves the chain", async () => {
  const provider = delegationProvider({});
  const result = await runtimeFor(provider).createSession().execute({ request: ORIGINAL });

  assert.equal(result.output.text, "Final answer grounded in the specialist result.");
  assert.equal(result.delegated, true);
  assert.deepEqual(result.executedAgents, ["vyra_front_agent", "report_analysis_agent"]);
  assert.equal(result.stepsUsed, 3);
  assert.deepEqual(result.specialistOutput, validSpecialistOutput());
  assert.deepEqual(result.specialistOutput.uncertainties, [
    "No reference range was supplied in the report text.",
  ]);

  assert.equal(provider.calls.length, 3);
  assert.deepEqual(
    provider.calls.map((c) => [c.request.agent.name, c.request.stage]),
    [
      ["vyra_front_agent", "front_agent"],
      ["report_analysis_agent", "specialist"],
      ["vyra_front_agent", "front_agent_final"],
    ],
  );
  // The specialist received exactly the delegation payload, and the final
  // front invocation received the validated structured result as data.
  assert.deepEqual(provider.calls[1].request.input, { request: ORIGINAL });
  assert.deepEqual(provider.calls[2].request.toolResult, validSpecialistOutput());
  assert.deepEqual(provider.calls[2].request.input, { request: ORIGINAL });
});

test("resolves the canonical specialist in the real Phase 3 publication", async () => {
  const publication = await loadPublication({
    baseUrl: "https://publication.example/",
    fetchFn: realPublicationFetch(),
  });
  const provider = delegationProvider({
    specialist: () => JSON.stringify(validSpecialistOutput()),
  });
  const runtime = createRuntime({ publication, provider });
  const result = await runtime.createSession().execute({ request: ORIGINAL });
  assert.equal(result.delegated, true);
  assert.deepEqual(result.executedAgents, ["vyra_front_agent", "report_analysis_agent"]);
  assert.equal(provider.calls[1].request.agent.name, "report_analysis_agent");
});

test("front-agent final text without delegation remains a single invocation", async () => {
  const provider = delegationProvider({ frontText: () => "General educational answer." });
  const result = await runtimeFor(provider)
    .createSession()
    .execute({ request: "What is a laboratory test?" });
  assert.equal(result.output.text, "General educational answer.");
  assert.equal(result.delegated, false);
  assert.equal(result.specialistOutput, null);
  assert.deepEqual(result.executedAgents, ["vyra_front_agent"]);
  assert.equal(provider.calls.length, 1);
});

test("accepts canonical toolCall-shaped delegation requests too", async () => {
  const provider = delegationProvider({
    frontText: () => ({
      toolCall: { name: "report_analysis_agent", arguments: { request: ORIGINAL } },
    }),
  });
  const result = await runtimeFor(provider).createSession().execute({ request: ORIGINAL });
  assert.equal(result.delegated, true);
  assert.equal(provider.calls[1].request.agent.name, "report_analysis_agent");
});

test("rejects delegation payloads that alter, summarize, or omit supplied text", async () => {
  const cases = {
    alteredReport: `${QUESTION}\n\nREPORT TEXT\nHaemoglobin A1c: 43 mmol/mol`,
    omittedReport: QUESTION,
    summarizedReport: `${QUESTION}\n\nREPORT TEXT\nHbA1c is elevated.`,
    alteredQuestion: `What does HbA1c measure?\n\nREPORT TEXT\n${REPORT}`,
    inventedReport: `${QUESTION}\n\nREPORT TEXT\n${REPORT}\nCholesterol: 5 mmol/L`,
  };
  for (const [label, delegationText] of Object.entries(cases)) {
    const provider = delegationProvider({ delegationInput: { request: delegationText } });
    await assert.rejects(
      runtimeFor(provider).createSession().execute({ request: ORIGINAL }),
      (error) => {
        assert.equal(error.code, "DELEGATION_INVALID_INPUT", label);
        assert.ok(!error.message.includes("42 mmol/mol"), label);
        return true;
      },
    );
    // The specialist was never invoked with an unfaithful payload.
    assert.equal(provider.calls.length, 1, label);
  }
});

test("rejects unauthorized and unknown delegation targets without invoking them", async () => {
  const network = vyraNetwork();
  network.tools.push({
    name: "other_agent",
    function: {
      description: "Undeclared helper.",
      parameters: {
        type: "object",
        properties: { request: { type: "string" } },
        required: ["request"],
      },
    },
    instructions: "You are an undeclared helper.",
    tools: [],
  });
  const unauthorized = delegationProvider({
    frontText: () => ({
      delegation: { agent: "other_agent", input: { request: ORIGINAL } },
    }),
  });
  await assert.rejects(
    runtimeFor(unauthorized, { network }).createSession().execute({ request: ORIGINAL }),
    (error) => error.code === "DELEGATION_UNAUTHORIZED",
  );
  assert.equal(unauthorized.calls.length, 1);

  // The front agent itself exists but is not in its own tools list.
  const selfTarget = delegationProvider({
    frontText: () => ({ delegation: { agent: "vyra_front_agent", input: { request: ORIGINAL } } }),
  });
  await assert.rejects(
    runtimeFor(selfTarget).createSession().execute({ request: ORIGINAL }),
    (error) => error.code === "DELEGATION_UNAUTHORIZED",
  );

  for (const target of ["ghost_agent", "missing_specialist"]) {
    const unknown = delegationProvider({
      frontText: () => ({ delegation: { agent: target, input: { request: ORIGINAL } } }),
    });
    await assert.rejects(
      runtimeFor(unknown).createSession().execute({ request: ORIGINAL }),
      (error) => error.code === "DELEGATION_UNKNOWN_AGENT",
    );
    assert.equal(unknown.calls.length, 1);
  }
});

test("rejects invalid specialist inputs before invocation", async () => {
  for (const input of [{}, { request: 42 }, { request: "   " }, { request: ORIGINAL, extra: 1 }]) {
    const provider = delegationProvider({ delegationInput: input });
    await assert.rejects(
      runtimeFor(provider).createSession().execute({ request: ORIGINAL }),
      (error) => error.code === "DELEGATION_INVALID_INPUT",
    );
    assert.equal(provider.calls.length, 1);
  }
  // Malformed delegation shapes (no agent / no input) are also rejected.
  const shapeless = delegationProvider({ frontText: () => ({ delegation: {} }) });
  await assert.rejects(
    runtimeFor(shapeless).createSession().execute({ request: ORIGINAL }),
    (error) => error.code === "DELEGATION_INVALID_INPUT",
  );
  assert.equal(shapeless.calls.length, 1);
});

test("rejects malformed, incomplete, or wrongly typed specialist output", async () => {
  const missingUncertainties = validSpecialistOutput();
  delete missingUncertainties.uncertainties;
  const cases = [
    () => "not json at all",
    () => missingUncertainties,
    () => validSpecialistOutput({ findings: "none" }),
    () => validSpecialistOutput({ summary: 3 }),
    () => validSpecialistOutput({ uncertainties: [42] }),
    () => validSpecialistOutput({ safety_note: "Stay safe!" }),
    () => validSpecialistOutput({ extra_field: true }),
    () =>
      validSpecialistOutput({
        findings: [{ label: "HbA1c", value: "42", explanation: "x", source_excerpt: "y" }],
      }),
    () => validSpecialistOutput({ terminology_explanations: [{ term: "HbA1c" }] }),
    () => 42,
  ];
  for (const specialist of cases) {
    const provider = delegationProvider({ specialist });
    await assert.rejects(
      runtimeFor(provider).createSession().execute({ request: ORIGINAL }),
      (error) => error.code === "SPECIALIST_OUTPUT_INVALID",
    );
    // Front agent never receives invalid output as a verified tool result.
    assert.equal(provider.calls.length, 2);
  }
});

test("propagates provider failures at each stage with the stage identified", async () => {
  const boom = new Error("provider exploded");
  const stages = [
    {
      name: "front_agent",
      provider: delegationProvider({
        frontText: () => {
          throw boom;
        },
      }),
      calls: 1,
    },
    {
      name: "specialist",
      provider: delegationProvider({
        specialist: () => {
          throw boom;
        },
      }),
      calls: 2,
    },
    {
      name: "front_agent_final",
      provider: delegationProvider({
        finalText: () => {
          throw boom;
        },
      }),
      calls: 3,
    },
  ];
  for (const { name, provider, calls } of stages) {
    await assert.rejects(
      runtimeFor(provider).createSession().execute({ request: ORIGINAL }),
      (error) => {
        assert.equal(error.code, "PROVIDER_ERROR", name);
        assert.equal(error.stage, name, name);
        assert.equal(error.cause, boom, name);
        assert.ok(!error.message.includes("provider exploded"), name);
        assert.ok(!error.message.includes("HbA1c"), name);
        return true;
      },
    );
    assert.equal(provider.calls.length, calls, name);
  }
});

test("enforces one shared budget across front, specialist, and final calls", async () => {
  // Budget 2: specialist runs, but the final front call would exceed it.
  const providerTwo = delegationProvider({});
  await assert.rejects(
    runtimeFor(providerTwo, { policy: { maxSteps: 2 } })
      .createSession()
      .execute({ request: ORIGINAL }),
    (error) => error.code === "EXECUTION_LIMIT_EXCEEDED",
  );
  assert.equal(providerTwo.calls.length, 2);

  // Budget 1: the specialist is never invoked.
  const providerOne = delegationProvider({});
  await assert.rejects(
    runtimeFor(providerOne, { policy: { maxSteps: 1 } })
      .createSession()
      .execute({ request: ORIGINAL }),
    (error) => error.code === "EXECUTION_LIMIT_EXCEEDED",
  );
  assert.equal(providerOne.calls.length, 1);

  // A caller ceiling can never widen the network budget (max_steps 8).
  assert.equal(
    runtimeFor(delegationProvider({}), { policy: { maxSteps: 500 } }).effectiveMaxSteps,
    8,
  );
  assert.throws(
    () => runtimeFor(delegationProvider({}), { policy: { maxDelegationDepth: -1 } }),
    (error) => error.code === "POLICY_INVALID",
  );

  // Depth 0 disables delegation entirely.
  const noDelegation = delegationProvider({});
  await assert.rejects(
    runtimeFor(noDelegation, { policy: { maxDelegationDepth: 0 } })
      .createSession()
      .execute({ request: ORIGINAL }),
    (error) => error.code === "DELEGATION_DEPTH_EXCEEDED",
  );
  assert.equal(noDelegation.calls.length, 1);
});

test("propagates timeout and cancellation through the specialist stage", async () => {
  const hangingSpecialist = () => ({
    id: "hanging-specialist",
    complete: (request, context) => {
      if (request.agent.name !== "report_analysis_agent") {
        return Promise.resolve({
          delegation: { agent: "report_analysis_agent", input: { request: ORIGINAL } },
        });
      }
      return new Promise((_resolve, reject) => {
        context.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    },
  });

  const timeoutSession = runtimeFor(hangingSpecialist(), { policy: { timeoutMs: 25 } })
    .createSession();
  await assert.rejects(
    timeoutSession.execute({ request: ORIGINAL }),
    (error) => error.code === "EXECUTION_TIMEOUT",
  );

  const cancelSession = runtimeFor(hangingSpecialist(), { policy: { timeoutMs: 5000 } })
    .createSession();
  const controller = new AbortController();
  const pending = cancelSession.execute({ request: ORIGINAL }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => error.code === "EXECUTION_CANCELLED");
});

test("rejects recursive delegation from the specialist and second front delegations", async () => {
  const recursive = delegationProvider({
    specialist: () => ({
      delegation: { agent: "vyra_front_agent", input: { request: ORIGINAL } },
    }),
  });
  await assert.rejects(
    runtimeFor(recursive).createSession().execute({ request: ORIGINAL }),
    (error) => error.code === "DELEGATION_RECURSIVE",
  );
  assert.equal(recursive.calls.length, 2);

  const secondDelegation = delegationProvider({
    finalText: () => ({
      delegation: { agent: "report_analysis_agent", input: { request: ORIGINAL } },
    }),
  });
  await assert.rejects(
    runtimeFor(secondDelegation).createSession().execute({ request: ORIGINAL }),
    (error) => error.code === "DELEGATION_DEPTH_EXCEEDED",
  );
  assert.equal(secondDelegation.calls.length, 3);
});

test("keeps delegation state and budgets isolated between sessions", async () => {
  const provider = delegationProvider({});
  const runtime = runtimeFor(provider);
  const first = runtime.createSession();
  const second = runtime.createSession();

  const firstResult = await first.execute({ request: ORIGINAL });
  const secondResult = await second.execute({ request: ORIGINAL });
  assert.equal(firstResult.stepsUsed, 3);
  assert.equal(secondResult.stepsUsed, 3);
  assert.equal(provider.calls.length, 6);
  assert.equal(first.getState().executionsCompleted, 1);
  assert.equal(second.getState().executionsCompleted, 1);
  assert.notEqual(firstResult.sessionId, secondResult.sessionId);
});

test("lifecycle events identify stages without exposing input or output content", async () => {
  const events = [];
  const provider = delegationProvider({
    specialist: () => validSpecialistOutput({ summary: "summary-secret-value" }),
    finalText: () => "final-secret-value",
  });
  const runtime = runtimeFor(provider, { policy: { onEvent: (event) => events.push(event) } });
  await runtime.createSession().execute({ request: ORIGINAL });

  const types = events.map((e) => e.type);
  assert.ok(types.includes("delegation.started"));
  assert.ok(types.includes("delegation.completed"));
  assert.deepEqual(
    events.filter((e) => e.type === "delegation.started").map((e) => [e.from, e.agent]),
    [["vyra_front_agent", "report_analysis_agent"]],
  );
  const serialized = JSON.stringify(events);
  assert.ok(!serialized.includes("HbA1c"));
  assert.ok(!serialized.includes("42 mmol/mol"));
  assert.ok(!serialized.includes("summary-secret-value"));
  assert.ok(!serialized.includes("final-secret-value"));
});

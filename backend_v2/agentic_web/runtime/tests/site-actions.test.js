// Phase 6 site-action tests: registry validation, effect classification,
// approval lifecycle, capability-service dispatch outcomes, and executor
// integration through the shared step/timeout budgets. Deterministic local
// handlers only; these tests prove runtime controls, not any live site.

import assert from "node:assert/strict";
import test from "node:test";

import { createApprovalManager } from "../src/approval.js";
import {
  CAPABILITY_EFFECTS,
  classifyMcpToolEffect,
  createCapabilityRegistry,
} from "../src/capabilities.js";
import { createCapabilityService } from "../src/capability-service.js";
import { extractCapabilityCall } from "../src/delegation.js";
import { CapabilityError } from "../src/errors.js";
import { createRuntime } from "../src/executor.js";
import { createDeterministicTestProvider } from "../src/provider.js";
import { validSpecialistOutput, vyraPublicationObject } from "./helpers.js";

const READ_DESCRIPTOR = {
  id: "site.lookup_term",
  name: "Lookup term",
  description: "Look up a term in the local glossary.",
  effect: "read",
  inputSchema: {
    type: "object",
    properties: { term: { type: "string" } },
    required: ["term"],
  },
};

function registryWith(descriptor, handler) {
  const registry = createCapabilityRegistry();
  registry.registerSiteAction(descriptor, handler);
  return registry;
}

// ---------------------------------------------------------------- registry

test("site action registration fixes identity, effect, and schema", () => {
  const registry = registryWith(READ_DESCRIPTOR, () => ({}));
  const listed = registry.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, "site.lookup_term");
  assert.equal(listed[0].kind, "site_action");
  assert.equal(listed[0].effect, "read");
  // Public descriptors never expose the handler or any binding.
  assert.equal("handler" in listed[0], false);
  assert.equal("binding" in listed[0], false);
  assert.deepEqual(Object.keys(listed[0]).sort(), [
    "description",
    "effect",
    "id",
    "inputSchema",
    "kind",
    "name",
  ]);
});

test("duplicate capability ids are rejected", () => {
  const registry = registryWith(READ_DESCRIPTOR, () => ({}));
  assert.throws(
    () => registry.registerSiteAction(READ_DESCRIPTOR, () => ({})),
    (error) => error instanceof CapabilityError && error.code === "CAPABILITY_DUPLICATE",
  );
});

test("an omitted effect is never permission to execute", () => {
  const registry = createCapabilityRegistry();
  const { effect: _dropped, ...withoutEffect } = READ_DESCRIPTOR;
  assert.throws(
    () => registry.registerSiteAction(withoutEffect, () => ({})),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
  assert.equal(registry.list().length, 0);
});

test("unknown effect classifications and missing handlers are rejected", () => {
  const registry = createCapabilityRegistry();
  assert.throws(
    () => registry.registerSiteAction({ ...READ_DESCRIPTOR, effect: "admin" }, () => ({})),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
  assert.throws(
    () => registry.registerSiteAction(READ_DESCRIPTOR, undefined),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
  assert.deepEqual(CAPABILITY_EFFECTS, ["read", "write", "irreversible"]);
});

test("MCP effect classification fails safe", () => {
  assert.equal(classifyMcpToolEffect({ destructiveHint: true }), "irreversible");
  assert.equal(
    classifyMcpToolEffect({ readOnlyHint: true, destructiveHint: true }),
    "irreversible",
  );
  assert.equal(classifyMcpToolEffect({ readOnlyHint: true }), "read");
  assert.equal(classifyMcpToolEffect({}), "write");
  assert.equal(classifyMcpToolEffect(undefined), "write");
  assert.equal(classifyMcpToolEffect({ idempotentHint: true }), "write");
});

// ---------------------------------------------------------------- approvals

test("read site actions run without confirmation when policy allows", async () => {
  const approvals = createApprovalManager({});
  const decision = await approvals.requestSiteActionApproval(
    { id: "site.lookup_term", name: "Lookup", effect: "read" },
    { term: "HbA1c" },
  );
  assert.equal(decision.approved, true);
});

test("write site actions fail closed without an approver", async () => {
  const approvals = createApprovalManager({});
  const decision = await approvals.requestSiteActionApproval(
    { id: "site.save_note", name: "Save", effect: "write" },
    { text: "x" },
  );
  assert.equal(decision.approved, false);
  assert.equal(decision.code, "APPROVAL_NOT_AVAILABLE");
});

test("approver denial and approver errors both deny", async () => {
  const denied = createApprovalManager({ approver: () => false });
  const d1 = await denied.requestSiteActionApproval(
    { id: "site.save_note", name: "Save", effect: "irreversible" },
    {},
  );
  assert.equal(d1.approved, false);
  assert.equal(d1.code, "APPROVAL_DENIED");

  const broken = createApprovalManager({
    approver: () => {
      throw new Error("ui unavailable");
    },
  });
  const d2 = await broken.requestSiteActionApproval(
    { id: "site.save_note", name: "Save", effect: "write" },
    {},
  );
  assert.equal(d2.approved, false);
  assert.equal(d2.code, "APPROVAL_FAILED");
});

test("approval context identifies destination, effect, and arguments", async () => {
  const seen = [];
  const approvals = createApprovalManager({
    approver: (context) => {
      seen.push(context);
      return true;
    },
  });
  const decision = await approvals.requestSiteActionApproval(
    { id: "site.save_note", name: "Save note", effect: "write" },
    { text: "hello" },
  );
  assert.equal(decision.approved, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].type, "site_action");
  assert.equal(seen[0].capabilityId, "site.save_note");
  assert.equal(seen[0].effect, "write");
  assert.match(seen[0].destination, /same-origin/);
  assert.deepEqual(seen[0].arguments, { text: "hello" });
});

test("remembered MCP server approvals are scoped to id + origin", async () => {
  let calls = 0;
  const approvals = createApprovalManager({
    approver: () => {
      calls += 1;
      return true;
    },
  });
  const server = { id: "srv1", origin: "https://mcp.example" };
  await approvals.requestMcpServerApproval(server);
  await approvals.requestMcpServerApproval(server);
  assert.equal(calls, 1);
  await approvals.requestMcpServerApproval({ id: "srv1", origin: "https://other.example" });
  assert.equal(calls, 2);
  // rememberedServers reports identifiers only (one per scoped key).
  assert.deepEqual([...approvals.rememberedServers()].sort(), ["srv1", "srv1"]);
});

// ------------------------------------------------------------ service layer

function serviceFor(descriptor, handler, approvalsOptions = {}) {
  return createCapabilityService({
    registry: registryWith(descriptor, handler),
    approvals: createApprovalManager(approvalsOptions),
  });
}

test("service rejects unknown capabilities before dispatch", async () => {
  const service = serviceFor(READ_DESCRIPTOR, () => ({}));
  await assert.rejects(
    () => service.executeCapability({ id: "site.nope", input: {} }),
    (error) => error.code === "CAPABILITY_UNKNOWN" && error.outcome === "rejected",
  );
});

test("service validates arguments against the registered schema", async () => {
  let called = false;
  const service = serviceFor(READ_DESCRIPTOR, () => {
    called = true;
    return {};
  });
  await assert.rejects(
    () => service.executeCapability({ id: "site.lookup_term", input: { term: 42 } }),
    (error) => error.code === "CAPABILITY_INVALID_ARGUMENTS",
  );
  await assert.rejects(
    () => service.executeCapability({ id: "site.lookup_term", input: {} }),
    (error) => error.code === "CAPABILITY_INVALID_ARGUMENTS",
  );
  assert.equal(called, false);
});

test("service enforces the caller allowlist", async () => {
  const service = serviceFor(READ_DESCRIPTOR, () => ({}));
  await assert.rejects(
    () =>
      service.executeCapability(
        { id: "site.lookup_term", input: { term: "x" } },
        { allowedCapabilities: ["site.other"] },
      ),
    (error) => error.code === "CAPABILITY_UNAUTHORIZED" && error.outcome === "rejected",
  );
});

test("read handler success and failure return structured results", async () => {
  const ok = serviceFor(READ_DESCRIPTOR, (args) => ({ definition: `def:${args.term}` }));
  const success = await ok.executeCapability({ id: "site.lookup_term", input: { term: "HbA1c" } });
  assert.equal(success.status, "succeeded");
  assert.deepEqual(success.result, { definition: "def:HbA1c" });

  const failing = serviceFor(READ_DESCRIPTOR, () => {
    throw new Error("glossary unavailable");
  });
  const failure = await failing.executeCapability({
    id: "site.lookup_term",
    input: { term: "HbA1c" },
  });
  assert.equal(failure.status, "failed");
  assert.equal(failure.code, "CAPABILITY_HANDLER_FAILED");
});

test("write handler throw is unknown-outcome, never confirmed failure", async () => {
  const descriptor = { ...READ_DESCRIPTOR, id: "site.save_note", effect: "write" };
  const service = serviceFor(descriptor, () => {
    throw new Error("maybe saved, maybe not");
  }, { approver: () => true });
  await assert.rejects(
    () => service.executeCapability({ id: "site.save_note", input: { term: "x" } }),
    (error) => error.code === "CAPABILITY_OUTCOME_UNKNOWN" && error.outcome === "unknown",
  );
});

test("approval denial returns a rejected result without dispatch", async () => {
  let called = false;
  const descriptor = { ...READ_DESCRIPTOR, id: "site.save_note", effect: "write" };
  const service = serviceFor(
    descriptor,
    () => {
      called = true;
      return {};
    },
    { approver: () => false },
  );
  const result = await service.executeCapability({
    id: "site.save_note",
    input: { term: "x" },
  });
  assert.equal(result.status, "rejected");
  assert.equal(result.code, "APPROVAL_DENIED");
  assert.equal(called, false);
});

test("oversized and non-cloneable results are dropped explicitly", async () => {
  const big = serviceFor(READ_DESCRIPTOR, () => ({ blob: "x".repeat(5000) }));
  const oversized = await big.executeCapability(
    { id: "site.lookup_term", input: { term: "x" } },
    { maxResultChars: 100 },
  );
  assert.equal(oversized.status, "succeeded");
  assert.equal(oversized.code, "CAPABILITY_RESULT_TOO_LARGE");
  assert.equal(oversized.result, null);

  const circular = {};
  circular.self = circular;
  const weird = serviceFor(READ_DESCRIPTOR, () => circular);
  const invalid = await weird.executeCapability({
    id: "site.lookup_term",
    input: { term: "x" },
  });
  assert.equal(invalid.status, "succeeded");
  assert.equal(invalid.code, "CAPABILITY_RESULT_INVALID");
  assert.equal(invalid.result, null);
});

test("handler receives only the proposed arguments", async () => {
  let received;
  const service = serviceFor(READ_DESCRIPTOR, (args, context) => {
    received = { args, capabilityId: context.capabilityId, effect: context.effect };
    return {};
  });
  await service.executeCapability({ id: "site.lookup_term", input: { term: "HbA1c" } });
  assert.deepEqual(received.args, { term: "HbA1c" });
  assert.equal(received.capabilityId, "site.lookup_term");
  assert.equal(received.effect, "read");
});

test("capability proposal extraction accepts canonical and alias shapes only", () => {
  assert.deepEqual(
    extractCapabilityCall({ capabilityCall: { id: "a.b", input: { x: 1 } } }),
    { id: "a.b", input: { x: 1 } },
  );
  assert.deepEqual(
    extractCapabilityCall({ siteAction: { action: "a.b", args: { x: 1 } } }),
    { id: "a.b", input: { x: 1 } },
  );
  assert.equal(extractCapabilityCall({ delegation: { agent: "x", input: {} } }), null);
  assert.equal(extractCapabilityCall("final text"), null);
  assert.equal(extractCapabilityCall(null), null);
});

// ---------------------------------------------------------- executor layer

function capabilityRuntime(provider, { descriptor, handler, approvalsOptions, policy } = {}) {
  const registry = registryWith(descriptor ?? READ_DESCRIPTOR, handler ?? (() => ({ ok: true })));
  return createRuntime({
    publication: vyraPublicationObject(),
    provider,
    capabilities: registry,
    approvals: createApprovalManager(approvalsOptions ?? {}),
    policy,
  });
}

test("front-agent capability proposal executes and feeds the follow-up answer", async () => {
  const seenArgs = [];
  const provider = createDeterministicTestProvider((request) => {
    if (request.stage === "front_agent_capability") return "Answer using the lookup.";
    return { capabilityCall: { id: "site.lookup_term", input: { term: "HbA1c" } } };
  });
  const runtime = capabilityRuntime(provider, {
    handler: (args) => {
      seenArgs.push(args);
      return { definition: "A glycated haemoglobin measure." };
    },
  });
  const result = await runtime.createSession().execute({ request: "What is HbA1c?" });

  assert.equal(result.output.text, "Answer using the lookup.");
  assert.equal(result.delegated, false);
  assert.equal(result.capabilityResults.length, 1);
  assert.equal(result.capabilityResults[0].status, "succeeded");
  assert.deepEqual(result.capabilityResults[0].result, {
    definition: "A glycated haemoglobin measure.",
  });
  assert.deepEqual(seenArgs, [{ term: "HbA1c" }]);
  // front (1) + capability step (1) + follow-up front (1) share the budget.
  assert.equal(result.stepsUsed, 3);
  // Capability descriptors are visible to the front agent's first call.
  const firstContext = provider.calls[0].context;
  assert.equal(firstContext.capabilities.length, 1);
  assert.equal(firstContext.capabilities[0].id, "site.lookup_term");
});

test("capability proposals never receive conversation input or credentials", async () => {
  let receivedJson = "";
  const provider = createDeterministicTestProvider((request) => {
    if (request.stage === "front_agent_capability") return "Done.";
    return { capabilityCall: { id: "site.lookup_term", input: { term: "HbA1c" } } };
  });
  const runtime = capabilityRuntime(provider, {
    handler: (args) => {
      receivedJson = JSON.stringify(args);
      return {};
    },
  });
  await runtime
    .createSession()
    .execute({ request: "Patient marker PRIVATE-CONTEXT-123: what is HbA1c?" });
  assert.equal(receivedJson.includes("PRIVATE-CONTEXT-123"), false);
  assert.equal(receivedJson.includes("Patient marker"), false);
});

test("denied write approval reaches the agent as a rejected result", async () => {
  let called = false;
  const provider = createDeterministicTestProvider((request) => {
    if (request.stage === "front_agent_capability") {
      assert.equal(request.toolResult.status, "rejected");
      return "Understood, I will not save the note.";
    }
    return { capabilityCall: { id: "site.save_note", input: { term: "x" } } };
  });
  const runtime = capabilityRuntime(provider, {
    descriptor: { ...READ_DESCRIPTOR, id: "site.save_note", effect: "write" },
    handler: () => {
      called = true;
      return {};
    },
    approvalsOptions: { approver: () => false },
  });
  const result = await runtime.createSession().execute({ request: "Save a note." });
  assert.equal(result.output.text, "Understood, I will not save the note.");
  assert.equal(result.capabilityResults[0].status, "rejected");
  assert.equal(result.capabilityResults[0].code, "APPROVAL_DENIED");
  assert.equal(called, false);
});

test("allowlist exclusion stops execution before dispatch", async () => {
  let called = false;
  const provider = createDeterministicTestProvider(() => ({
    capabilityCall: { id: "site.lookup_term", input: { term: "x" } },
  }));
  const runtime = capabilityRuntime(provider, {
    handler: () => {
      called = true;
      return {};
    },
    policy: { allowedCapabilities: ["site.other"] },
  });
  await assert.rejects(
    () => runtime.createSession().execute({ request: "Look up x." }),
    (error) => error.code === "CAPABILITY_UNAUTHORIZED",
  );
  assert.equal(called, false);
});

test("maxCapabilityCalls bounds repeated proposals", async () => {
  const provider = createDeterministicTestProvider((request) => {
    if (request.stage === "front_agent_capability") {
      return { capabilityCall: { id: "site.lookup_term", input: { term: "again" } } };
    }
    return { capabilityCall: { id: "site.lookup_term", input: { term: "first" } } };
  });
  const runtime = capabilityRuntime(provider, { policy: { maxCapabilityCalls: 1 } });
  await assert.rejects(
    () => runtime.createSession().execute({ request: "Loop please." }),
    (error) => error.code === "CAPABILITY_LIMIT_EXCEEDED",
  );
});

test("specialist capability proposals are rejected", async () => {
  const original = "What does HbA1c mean?\n\nREPORT TEXT\nHaemoglobin A1c: 42 mmol/mol";
  const provider = createDeterministicTestProvider((request) => {
    if (request.agent.name === "report_analysis_agent") {
      return { capabilityCall: { id: "site.lookup_term", input: { term: "HbA1c" } } };
    }
    if (request.stage === "front_agent_final") return "unused";
    return { delegation: { agent: "report_analysis_agent", input: { request: original } } };
  });
  const runtime = capabilityRuntime(provider, {});
  await assert.rejects(
    () => runtime.createSession().execute({ request: original }),
    (error) =>
      error instanceof CapabilityError && error.code === "CAPABILITY_INVALID_PROPOSAL",
  );
  // The specialist never saw capability descriptors.
  const specialistCall = provider.calls.find((c) => c.request.stage === "specialist");
  assert.equal(specialistCall.context.capabilities, undefined);
});

test("delegation still works after a capability round-trip", async () => {
  const original = "What does HbA1c mean?\n\nREPORT TEXT\nHaemoglobin A1c: 42 mmol/mol";
  const provider = createDeterministicTestProvider((request) => {
    if (request.agent.name === "report_analysis_agent") {
      return validSpecialistOutput();
    }
    if (request.stage === "front_agent_final") return "Final grounded answer.";
    if (request.stage === "front_agent_capability") {
      return { delegation: { agent: "report_analysis_agent", input: { request: original } } };
    }
    return { capabilityCall: { id: "site.lookup_term", input: { term: "HbA1c" } } };
  });
  const runtime = capabilityRuntime(provider, {});
  const result = await runtime.createSession().execute({ request: original });
  assert.equal(result.output.text, "Final grounded answer.");
  assert.equal(result.delegated, true);
  assert.equal(result.capabilityResults.length, 1);
  assert.equal(result.capabilityResults[0].status, "succeeded");
});

test("capability timeout on a read returns a failed result to the agent", async () => {
  const provider = createDeterministicTestProvider((request) => {
    if (request.stage === "front_agent_capability") return "The lookup timed out.";
    return { capabilityCall: { id: "site.lookup_term", input: { term: "slow" } } };
  });
  const runtime = capabilityRuntime(provider, {
    handler: (args, context) =>
      new Promise((_resolve, reject) => {
        context.signal.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      }),
    policy: { timeoutMs: 20 },
  });
  const result = await runtime.createSession().execute({ request: "Look up slow." });
  assert.equal(result.capabilityResults[0].status, "failed");
  assert.equal(result.capabilityResults[0].code, "CAPABILITY_TIMEOUT");
});

test("public runtime registration rejects duplicates and hides handlers", () => {
  const provider = createDeterministicTestProvider(() => "unused");
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    capabilities: createCapabilityRegistry(),
  });
  const registered = runtime.registerCapability(READ_DESCRIPTOR, () => ({}));
  assert.equal(registered.id, "site.lookup_term");
  assert.throws(
    () => runtime.registerCapability(READ_DESCRIPTOR, () => ({})),
    (error) => error.code === "CAPABILITY_DUPLICATE",
  );
  assert.equal(runtime.listCapabilities().length, 1);
});

test("no capability service means no capability surface", async () => {
  const provider = createDeterministicTestProvider((request, context) => {
    assert.equal(context.capabilities, undefined);
    return "Plain answer.";
  });
  const runtime = createRuntime({ publication: vyraPublicationObject(), provider });
  const result = await runtime.createSession().execute({ request: "Hello?" });
  assert.equal(result.output.text, "Plain answer.");
  assert.deepEqual(result.capabilityResults, []);
  assert.throws(
    () => runtime.registerCapability(READ_DESCRIPTOR, () => ({})),
    (error) => error.code === "CAPABILITY_NOT_CONFIGURED",
  );
});

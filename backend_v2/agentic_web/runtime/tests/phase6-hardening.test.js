// Phase 6 hardening tests: dispatch settlement under signal-ignoring
// handlers, transactional MCP registration rollback, registry immutability
// and namespace rules, schema-subset strictness, approval isolation, MCP
// protocol hardening, and executor-level outcome accuracy. Deterministic
// local handlers and an in-process mock MCP server only — no live
// interoperability is claimed.

import assert from "node:assert/strict";
import test from "node:test";

import { createApprovalManager } from "../src/approval.js";
import { createCapabilityRegistry } from "../src/capabilities.js";
import { createCapabilityService } from "../src/capability-service.js";
import { CapabilityError } from "../src/errors.js";
import { createRuntime } from "../src/executor.js";
import { createMcpClient } from "../src/mcp.js";
import { createDeterministicTestProvider } from "../src/provider.js";
import { vyraPublicationObject } from "./helpers.js";

const TERM_SCHEMA = {
  type: "object",
  properties: { term: { type: "string" } },
  required: ["term"],
};

function descriptor(overrides = {}) {
  return {
    id: "site.lookup_term",
    name: "Lookup term",
    description: "Look up a term locally.",
    effect: "read",
    // Per-call copy so mutation tests cannot corrupt the shared fixture.
    inputSchema: JSON.parse(JSON.stringify(TERM_SCHEMA)),
    ...overrides,
  };
}

function serviceWith(descriptorOverrides, handler, approvalsOptions = {}) {
  const registry = createCapabilityRegistry();
  registry.registerSiteAction(descriptor(descriptorOverrides), handler);
  return createCapabilityService({
    registry,
    approvals: createApprovalManager(approvalsOptions),
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------- dispatch settlement

test("read handler ignoring AbortSignal still settles at timeout", async () => {
  let invocations = 0;
  let capturedSignal;
  const service = serviceWith({}, (args, context) => {
    invocations += 1;
    capturedSignal = context.signal;
    return new Promise(() => {}); // never settles, ignores the signal
  });
  const started = Date.now();
  const result = await service.executeCapability(
    { id: "site.lookup_term", input: { term: "x" } },
    { timeoutMs: 30 },
  );
  assert.ok(Date.now() - started < 1000, "dispatch settled promptly at timeout");
  assert.equal(result.status, "failed");
  assert.equal(result.code, "CAPABILITY_TIMEOUT");
  assert.equal(invocations, 1);
  // The combined dispatch signal WAS aborted (cooperating handlers can stop);
  // settlement simply does not depend on the handler obeying it.
  assert.equal(capturedSignal.aborted, true);
});

test("late handler resolution after timeout does not overwrite the outcome", async () => {
  const service = serviceWith({}, () =>
    sleep(80).then(() => ({ definition: "too late" })),
  );
  const result = await service.executeCapability(
    { id: "site.lookup_term", input: { term: "x" } },
    { timeoutMs: 20 },
  );
  assert.equal(result.status, "failed");
  assert.equal(result.code, "CAPABILITY_TIMEOUT");
  await sleep(120); // let the handler actually resolve late
  assert.equal(result.code, "CAPABILITY_TIMEOUT"); // unchanged
});

test("late handler rejection after timeout is not an unhandled rejection", async () => {
  const unhandled = [];
  const collector = (error) => unhandled.push(error);
  process.on("unhandledRejection", collector);
  try {
    const service = serviceWith({}, () =>
      sleep(60).then(() => {
        throw new Error("late boom");
      }),
    );
    const result = await service.executeCapability(
      { id: "site.lookup_term", input: { term: "x" } },
      { timeoutMs: 20 },
    );
    assert.equal(result.code, "CAPABILITY_TIMEOUT");
    await sleep(140);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", collector);
  }
});

test("caller cancellation settles promptly when handler ignores the signal", async () => {
  const service = serviceWith({}, () => new Promise(() => {}));
  const controller = new AbortController();
  const pending = service.executeCapability(
    { id: "site.lookup_term", input: { term: "x" } },
    { signal: controller.signal, timeoutMs: 5000 },
  );
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(pending, (error) => error === controller.signal.reason);
});

test("cancelled dispatched write reports unknown, not cancellation", async () => {
  const service = serviceWith(
    { id: "site.save_note", effect: "write" },
    () => new Promise(() => {}),
    { approver: () => true },
  );
  const controller = new AbortController();
  const pending = service.executeCapability(
    { id: "site.save_note", input: { term: "x" } },
    { signal: controller.signal, timeoutMs: 5000 },
  );
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(
    pending,
    (error) =>
      error instanceof CapabilityError &&
      error.code === "CAPABILITY_OUTCOME_UNKNOWN" &&
      error.outcome === "unknown",
  );
});

test("timeout/cancellation races resolve to whichever fires first", async () => {
  const never = () => new Promise(() => {});

  // Cancellation first.
  const c1 = new AbortController();
  const s1 = serviceWith({}, never);
  const p1 = s1.executeCapability(
    { id: "site.lookup_term", input: { term: "x" } },
    { signal: c1.signal, timeoutMs: 300 },
  );
  setTimeout(() => c1.abort(), 15);
  await assert.rejects(p1, (error) => error === c1.signal.reason);

  // Timeout first.
  const c2 = new AbortController();
  const s2 = serviceWith({}, never);
  const result = await s2.executeCapability(
    { id: "site.lookup_term", input: { term: "x" } },
    { signal: c2.signal, timeoutMs: 20 },
  );
  assert.equal(result.code, "CAPABILITY_TIMEOUT");
  c2.abort(); // after settlement: harmless
});

test("already-aborted caller signal prevents dispatch entirely", async () => {
  let invocations = 0;
  const service = serviceWith({}, () => {
    invocations += 1;
    return {};
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      service.executeCapability(
        { id: "site.lookup_term", input: { term: "x" } },
        { signal: controller.signal, timeoutMs: 1000 },
      ),
    (error) => error === controller.signal.reason,
  );
  assert.equal(invocations, 0);
});

test("dispatch timer is cleaned up after fast success", async () => {
  let capturedSignal;
  const service = serviceWith({}, (args, context) => {
    capturedSignal = context.signal;
    return { ok: true };
  });
  const result = await service.executeCapability(
    { id: "site.lookup_term", input: { term: "x" } },
    { timeoutMs: 30 },
  );
  assert.equal(result.status, "succeeded");
  await sleep(70); // well past the (cleared) timeout
  assert.equal(capturedSignal.aborted, false);
});

test("caller-signal listeners are removed on settlement (success and timeout)", async () => {
  function recordingSignal() {
    return {
      aborted: false,
      reason: undefined,
      added: [],
      removed: [],
      addEventListener(_event, fn) {
        this.added.push(fn);
      },
      removeEventListener(_event, fn) {
        this.removed.push(fn);
      },
    };
  }

  const okSignal = recordingSignal();
  const okService = serviceWith({}, () => ({ ok: true }));
  await okService.executeCapability(
    { id: "site.lookup_term", input: { term: "x" } },
    { signal: okSignal, timeoutMs: 1000 },
  );
  assert.ok(okSignal.added.length >= 1);
  assert.ok(okSignal.removed.includes(okSignal.added[0]));

  const slowSignal = recordingSignal();
  const slowService = serviceWith({}, () => new Promise(() => {}));
  await slowService.executeCapability(
    { id: "site.lookup_term", input: { term: "x" } },
    { signal: slowSignal, timeoutMs: 20 },
  );
  assert.ok(slowSignal.removed.includes(slowSignal.added[0]));
});

test("hung approval settles at timeout before dispatch; nothing executes", async () => {
  let invocations = 0;
  const service = serviceWith(
    { id: "site.save_note", effect: "write" },
    () => {
      invocations += 1;
      return {};
    },
    { approver: () => new Promise(() => {}) }, // approver never decides
  );
  await assert.rejects(
    () =>
      service.executeCapability(
        { id: "site.save_note", input: { term: "x" } },
        { timeoutMs: 30 },
      ),
    (error) =>
      error instanceof CapabilityError &&
      error.code === "CAPABILITY_TIMEOUT" &&
      error.outcome === "timeout",
  );
  assert.equal(invocations, 0);
});

test("cancellation during approval prevents dispatch", async () => {
  let invocations = 0;
  const service = serviceWith(
    { id: "site.save_note", effect: "write" },
    () => {
      invocations += 1;
      return {};
    },
    { approver: () => new Promise(() => {}) },
  );
  const controller = new AbortController();
  const pending = service.executeCapability(
    { id: "site.save_note", input: { term: "x" } },
    { signal: controller.signal, timeoutMs: 5000 },
  );
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(pending, (error) => error === controller.signal.reason);
  assert.equal(invocations, 0);
});

test("approver mutation of arguments cannot change what the handler receives", async () => {
  let handlerArgs;
  const service = serviceWith(
    {
      id: "site.save_note",
      effect: "write",
      inputSchema: {
        type: "object",
        properties: {
          term: { type: "string" },
          nested: {
            type: "object",
            properties: { flag: { type: "boolean" } },
            required: ["flag"],
          },
        },
        required: ["term", "nested"],
      },
    },
    (args) => {
      handlerArgs = args;
      return {};
    },
    {
      approver: (context) => {
        // Top level is frozen (assignment throws in strict mode); nested
        // mutation is the real isolation risk the clone must defeat.
        try {
          context.arguments.term = "MUTATED";
        } catch {
          // frozen — expected
        }
        context.arguments.nested.flag = false;
        return true;
      },
    },
  );
  const outcome = await service.executeCapability({
    id: "site.save_note",
    input: { term: "original", nested: { flag: true } },
  });
  assert.equal(outcome.status, "succeeded");
  assert.deepEqual(handlerArgs, { term: "original", nested: { flag: true } });
});

test("circular arguments are rejected deterministically before dispatch", async () => {
  let invocations = 0;
  const service = serviceWith(
    {
      inputSchema: {
        type: "object",
        properties: { payload: { type: "object" } },
        required: ["payload"],
      },
    },
    () => {
      invocations += 1;
      return {};
    },
  );
  const circular = {};
  circular.self = circular;
  await assert.rejects(
    () =>
      service.executeCapability({
        id: "site.lookup_term",
        input: { payload: circular },
      }),
    (error) => error.code === "CAPABILITY_INVALID_ARGUMENTS",
  );
  assert.equal(invocations, 0);
});

// ------------------------------------------------------------- MCP mock fetch

function stubJson(payload, headers = {}) {
  return {
    status: 200,
    ok: true,
    headers: new Headers(headers),
    text: async () => JSON.stringify(payload),
  };
}

function stubEmpty(status) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    text: async () => "",
  };
}

function tool(name, extra = {}) {
  return {
    name,
    description: `${name} tool`,
    inputSchema: JSON.parse(JSON.stringify(TERM_SCHEMA)),
    ...extra,
  };
}

function createMockMcpFetch({ tools = [tool("alpha")], hangOnCallIgnoreSignal = false, initializeResult, contentType } = {}) {
  const requests = [];
  async function fetchFn(url, opts = {}) {
    const body = typeof opts.body === "string" ? JSON.parse(opts.body) : null;
    requests.push({ url, method: opts.method ?? "POST", headers: opts.headers ?? {}, body });
    if ((opts.method ?? "POST") === "DELETE") return stubEmpty(204);
    const method = body?.method;
    if (method === "initialize") {
      const result = initializeResult ?? {
        protocolVersion: "2025-06-18",
        capabilities: {},
        serverInfo: { name: "mock", version: "1" },
      };
      const headers = { "mcp-session-id": "sess-1" };
      if (contentType !== undefined) headers["content-type"] = contentType;
      return stubJson({ jsonrpc: "2.0", id: body.id, result }, headers);
    }
    if (method === "notifications/initialized") return stubEmpty(202);
    if (method === "tools/list") {
      return stubJson({ jsonrpc: "2.0", id: body.id, result: { tools } });
    }
    if (method === "tools/call") {
      if (hangOnCallIgnoreSignal) return new Promise(() => {}); // ignores opts.signal too
      return stubJson({
        jsonrpc: "2.0",
        id: body.id,
        result: { content: [{ type: "text", text: "ok" }], structuredContent: { echoed: body.params?.arguments } },
      });
    }
    return stubEmpty(404);
  }
  return { fetchFn, requests };
}

const SERVER = { id: "mock", endpoint: "https://mcp.example/mcp", purpose: "hardening tests" };

function mcpService(fetchFn, registry = createCapabilityRegistry(), approver = () => true) {
  return createCapabilityService({
    registry,
    approvals: createApprovalManager({ approver }),
    fetchFn,
  });
}

test("MCP dispatch settles at timeout even if fetch ignores the signal", async () => {
  const mock = createMockMcpFetch({
    hangOnCallIgnoreSignal: true,
    tools: [tool("alpha", { annotations: { readOnlyHint: true } })],
  });
  const service = mcpService(mock.fetchFn);
  await service.registerMcpServer(SERVER);
  const started = Date.now();
  const result = await service.executeCapability(
    { id: "mcp:mock:alpha", input: { term: "x" } },
    { timeoutMs: 30 },
  );
  assert.ok(Date.now() - started < 1000);
  assert.equal(result.status, "failed");
  assert.equal(result.code, "CAPABILITY_TIMEOUT");
});

// ------------------------------------------------------- registration atomicity

test("invalid discovered descriptor aborts registration with registry untouched", async () => {
  const mock = createMockMcpFetch({
    tools: [
      tool("good"),
      { name: "bad", description: "bad schema", inputSchema: { type: "object", properties: { n: { type: "number", minimum: 3 } }, required: [] } },
    ],
  });
  const service = mcpService(mock.fetchFn);
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
  assert.deepEqual(service.listCapabilities(), []);
  // Client was closed (best-effort DELETE with the session id).
  const deletes = mock.requests.filter((r) => r.method === "DELETE");
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].headers["Mcp-Session-Id"], "sess-1");
});

test("pre-existing id conflict aborts before registering any tool", async () => {
  const registry = createCapabilityRegistry();
  const dummyClient = { callTool: async () => ({ content: [] }) };
  registry.registerMcpTool(
    { id: "mcp:mock:beta", name: "beta", description: "pre-existing", effect: "read", inputSchema: TERM_SCHEMA },
    { client: dummyClient, toolName: "beta", serverId: "other", origin: "https://other.example" },
  );
  const mock = createMockMcpFetch({ tools: [tool("alpha"), tool("beta")] });
  const service = mcpService(mock.fetchFn, registry);
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.code === "CAPABILITY_DUPLICATE",
  );
  const ids = service.listCapabilities().map((entry) => entry.id);
  assert.deepEqual(ids, ["mcp:mock:beta"]); // alpha never registered; beta intact
  assert.ok(mock.requests.some((r) => r.method === "DELETE"));
});

test("mid-loop registration failure rolls back this attempt only, preserving original error", async () => {
  const real = createCapabilityRegistry();
  const removedIds = [];
  let registerCalls = 0;
  const sabotaged = Object.freeze({
    registerMcpTool(desc, binding) {
      registerCalls += 1;
      if (registerCalls === 2) {
        const error = new CapabilityError("simulated registry failure", "CAPABILITY_DUPLICATE", {
          capabilityId: desc.id,
        });
        throw error;
      }
      return real.registerMcpTool(desc, binding);
    },
    remove(id) {
      removedIds.push(id);
      return real.remove(id);
    },
    has: (id) => real.has(id),
    list: () => real.list(),
    get: (id) => real.get(id),
    resolveForExecution: (id) => real.resolveForExecution(id),
    unregisterMcpServer: (serverId) => real.unregisterMcpServer(serverId),
  });
  const mock = createMockMcpFetch({ tools: [tool("alpha"), tool("beta"), tool("gamma")] });
  const service = mcpService(mock.fetchFn, sabotaged);
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.code === "CAPABILITY_DUPLICATE" && /simulated/.test(error.message),
  );
  assert.deepEqual(removedIds, ["mcp:mock:alpha"]);
  assert.deepEqual(
    real.list().filter((entry) => entry.kind === "mcp"),
    [],
  );
  assert.ok(mock.requests.some((r) => r.method === "DELETE"));
});

test("rollback cleanup failure never masks the original registration error", async () => {
  const real = createCapabilityRegistry();
  let registerCalls = 0;
  const sabotaged = Object.freeze({
    registerMcpTool(desc, binding) {
      registerCalls += 1;
      if (registerCalls === 2) throw new Error("original boom");
      return real.registerMcpTool(desc, binding);
    },
    remove() {
      throw new Error("cleanup exploded");
    },
    has: (id) => real.has(id),
    list: () => real.list(),
    get: (id) => real.get(id),
    resolveForExecution: (id) => real.resolveForExecution(id),
    unregisterMcpServer: (serverId) => real.unregisterMcpServer(serverId),
  });
  const mock = createMockMcpFetch({ tools: [tool("alpha"), tool("beta")] });
  const service = mcpService(mock.fetchFn, sabotaged);
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.message === "original boom",
  );
});

test("duplicate tool names from one server leave the registry empty", async () => {
  const mock = createMockMcpFetch({ tools: [tool("alpha"), tool("alpha")] });
  const service = mcpService(mock.fetchFn);
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
  assert.deepEqual(service.listCapabilities(), []);
});

test("initialize failure closes the client and registers nothing", async () => {
  const mock = createMockMcpFetch({
    initializeResult: { protocolVersion: "1999-01-01", capabilities: {} },
  });
  const service = mcpService(mock.fetchFn);
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.code === "MCP_PROTOCOL_VERSION_UNSUPPORTED",
  );
  assert.deepEqual(service.listCapabilities(), []);
});

test("closing one MCP server does not affect another server's tools", async () => {
  const mockA = createMockMcpFetch({ tools: [tool("alpha")] });
  const mockB = createMockMcpFetch({ tools: [tool("alpha")] });
  const service = createCapabilityService({
    registry: createCapabilityRegistry(),
    approvals: createApprovalManager({ approver: () => true }),
  });
  await service.registerMcpServer(SERVER, { clientOptions: { fetchFn: mockA.fetchFn } });
  await service.registerMcpServer(
    { id: "mock2", endpoint: "https://mcp2.example/mcp" },
    { clientOptions: { fetchFn: mockB.fetchFn } },
  );
  assert.equal(service.listCapabilities().length, 2);
  await service.closeMcpServer("mock");
  const remaining = service.listCapabilities().map((entry) => entry.id);
  assert.deepEqual(remaining, ["mcp:mock2:alpha"]);
  const result = await service.executeCapability({
    id: "mcp:mock2:alpha",
    input: { term: "still works" },
  });
  assert.equal(result.status, "succeeded");
});

test("re-registration succeeds after a failed attempt and after close", async () => {
  const registry = createCapabilityRegistry();
  const dummyClient = { callTool: async () => ({ content: [] }) };
  registry.registerMcpTool(
    { id: "mcp:mock:alpha", name: "alpha", description: "blocker", effect: "read", inputSchema: TERM_SCHEMA },
    { client: dummyClient, toolName: "alpha", serverId: "other", origin: "https://other.example" },
  );
  const mock = createMockMcpFetch({ tools: [tool("alpha")] });
  const service = mcpService(mock.fetchFn, registry);
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.code === "CAPABILITY_DUPLICATE",
  );
  registry.remove("mcp:mock:alpha");
  const registered = await service.registerMcpServer(SERVER);
  assert.equal(registered.length, 1);
  await service.closeMcpServer("mock");
  const again = await service.registerMcpServer(SERVER);
  assert.equal(again.length, 1);
});

test("cancelling MCP registration during approval makes no network contact", async () => {
  const mock = createMockMcpFetch({});
  const service = createCapabilityService({
    registry: createCapabilityRegistry(),
    approvals: createApprovalManager({ approver: () => new Promise(() => {}) }),
    fetchFn: mock.fetchFn,
  });
  const controller = new AbortController();
  const pending = service.registerMcpServer(SERVER, { signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(pending, (error) => error === controller.signal.reason);
  assert.equal(mock.requests.length, 0);
  assert.deepEqual(service.listCapabilities(), []);
});

test("concurrent registration of the same server is rejected while in flight", async () => {
  let releaseApproval;
  const approverGate = new Promise((resolve) => {
    releaseApproval = resolve;
  });
  const mock = createMockMcpFetch({});
  const service = createCapabilityService({
    registry: createCapabilityRegistry(),
    approvals: createApprovalManager({ approver: () => approverGate }),
    fetchFn: mock.fetchFn,
  });
  const first = service.registerMcpServer(SERVER);
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.code === "CAPABILITY_DUPLICATE",
  );
  releaseApproval(true);
  const registered = await first;
  assert.equal(registered.length, 1);
});

// ------------------------------------------------------------------ registry

test("registered schema cannot be mutated through the caller's descriptor", async () => {
  const registry = createCapabilityRegistry();
  const mutableDescriptor = descriptor();
  registry.registerSiteAction(mutableDescriptor, () => ({ ok: true }));
  // Mutate the caller's object aggressively after registration.
  mutableDescriptor.inputSchema.properties.term.type = "number";
  mutableDescriptor.inputSchema.properties.injected = { type: "string" };
  const service = createCapabilityService({
    registry,
    approvals: createApprovalManager({}),
  });
  const listed = registry.get("site.lookup_term");
  assert.equal(Object.isFrozen(listed.inputSchema.properties.term), true);
  // Original validation semantics still apply.
  const ok = await service.executeCapability({
    id: "site.lookup_term",
    input: { term: "still a string" },
  });
  assert.equal(ok.status, "succeeded");
  await assert.rejects(
    () => service.executeCapability({ id: "site.lookup_term", input: { term: 42 } }),
    (error) => error.code === "CAPABILITY_INVALID_ARGUMENTS",
  );
  await assert.rejects(
    () =>
      service.executeCapability({
        id: "site.lookup_term",
        input: { term: "x", injected: "nope" },
      }),
    (error) => error.code === "CAPABILITY_INVALID_ARGUMENTS",
  );
});

test("mcp: namespace is reserved for MCP tools", () => {
  const registry = createCapabilityRegistry();
  assert.throws(
    () => registry.registerSiteAction(descriptor({ id: "mcp:evil:alpha" }), () => ({})),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
  assert.throws(
    () =>
      registry.registerMcpTool(descriptor({ id: "site.not_mcp" }), {
        client: { callTool: async () => ({}) },
        toolName: "x",
        serverId: "s",
        origin: "https://s.example",
      }),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
});

test("descriptor name/description sizes are bounded", () => {
  const registry = createCapabilityRegistry();
  assert.throws(
    () => registry.registerSiteAction(descriptor({ name: "n".repeat(257) }), () => ({})),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
  assert.throws(
    () =>
      registry.registerSiteAction(descriptor({ description: "d".repeat(4097) }), () => ({})),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
});

test("remove(id) deletes exactly one capability", async () => {
  const registry = createCapabilityRegistry();
  registry.registerSiteAction(descriptor({ id: "site.one" }), () => ({ n: 1 }));
  registry.registerSiteAction(descriptor({ id: "site.two" }), () => ({ n: 2 }));
  assert.equal(registry.remove("site.one"), true);
  assert.equal(registry.remove("site.one"), false);
  assert.deepEqual(registry.list().map((e) => e.id), ["site.two"]);
  const service = createCapabilityService({ registry, approvals: createApprovalManager({}) });
  await assert.rejects(
    () => service.executeCapability({ id: "site.one", input: { term: "x" } }),
    (error) => error.code === "CAPABILITY_UNKNOWN",
  );
  const ok = await service.executeCapability({ id: "site.two", input: { term: "x" } });
  assert.equal(ok.status, "succeeded");
});

test("schema subset rejects unsupported constraints, bad enums, and deep nesting", () => {
  const registry = createCapabilityRegistry();
  assert.throws(
    () =>
      registry.registerSiteAction(
        descriptor({
          inputSchema: {
            type: "object",
            properties: { n: { type: "number", minimum: 1 } },
            required: ["n"],
          },
        }),
        () => ({}),
      ),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
  assert.throws(
    () =>
      registry.registerSiteAction(
        descriptor({
          inputSchema: {
            type: "object",
            properties: { s: { type: "string", enum: [1, 2] } },
            required: ["s"],
          },
        }),
        () => ({}),
      ),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );

  // Deeply nested object schema beyond the depth bound.
  let deep = { type: "string" };
  for (let i = 0; i < 40; i += 1) {
    deep = { type: "object", properties: { child: deep }, required: ["child"] };
  }
  assert.throws(
    () =>
      registry.registerSiteAction(
        descriptor({ inputSchema: { type: "object", properties: { deep }, required: ["deep"] } }),
        () => ({}),
      ),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
});

// ---------------------------------------------------------------- MCP protocol

test("non-JSON/SSE content types are rejected as protocol errors", async () => {
  const mock = createMockMcpFetch({ contentType: "text/html; charset=utf-8" });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  await assert.rejects(
    () => client.initialize(),
    (error) => error.code === "MCP_PROTOCOL_ERROR",
  );
});

test("malformed serverInfo in initialize result is rejected", async () => {
  const mock = createMockMcpFetch({
    initializeResult: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: "oops" },
  });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  await assert.rejects(
    () => client.initialize(),
    (error) => error.code === "MCP_PROTOCOL_VERSION_UNSUPPORTED",
  );
});

test("clientInfo identifies the runtime version", async () => {
  const mock = createMockMcpFetch({});
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  await client.initialize();
  const initRequest = mock.requests.find((r) => r.body?.method === "initialize");
  assert.equal(initRequest.body.params.clientInfo.name, "vyra-browser-runtime");
  assert.equal(initRequest.body.params.clientInfo.version, "0.6.0");
  await client.close();
});

// ------------------------------------------------------------------- executor

test("executor: signal-ignoring hung handler still completes via timeout result", async () => {
  const provider = createDeterministicTestProvider((request) => {
    if (request.stage === "front_agent_capability") {
      assert.equal(request.toolResult.status, "failed");
      assert.equal(request.toolResult.code, "CAPABILITY_TIMEOUT");
      return "The lookup timed out.";
    }
    return { capabilityCall: { id: "site.lookup_term", input: { term: "slow" } } };
  });
  const registry = createCapabilityRegistry();
  registry.registerSiteAction(descriptor(), () => new Promise(() => {}));
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    capabilities: registry,
    policy: { timeoutMs: 30 },
  });
  const started = Date.now();
  const result = await runtime.createSession().execute({ request: "Look up slow." });
  assert.ok(Date.now() - started < 2000);
  assert.equal(result.output.text, "The lookup timed out.");
  assert.equal(result.capabilityResults[0].code, "CAPABILITY_TIMEOUT");
});

test("executor: cancelled dispatched write surfaces outcome unknown", async () => {
  const provider = createDeterministicTestProvider(() => ({
    capabilityCall: { id: "site.save_note", input: { term: "x" } },
  }));
  const registry = createCapabilityRegistry();
  registry.registerSiteAction(descriptor({ id: "site.save_note", effect: "write" }), () =>
    new Promise(() => {}),
  );
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    capabilities: registry,
    approvals: createApprovalManager({ approver: () => true }),
    policy: { timeoutMs: 5000 },
  });
  const controller = new AbortController();
  const pending = runtime
    .createSession()
    .execute({ request: "Save x." }, { signal: controller.signal });
  setTimeout(() => controller.abort(), 25);
  await assert.rejects(
    pending,
    (error) => error.code === "CAPABILITY_OUTCOME_UNKNOWN" && error.outcome === "unknown",
  );
});

test("executor: repeated denied proposals are bounded by maxCapabilityCalls", async () => {
  let handlerCalls = 0;
  const provider = createDeterministicTestProvider(() => ({
    capabilityCall: { id: "site.save_note", input: { term: "x" } },
  }));
  const registry = createCapabilityRegistry();
  registry.registerSiteAction(descriptor({ id: "site.save_note", effect: "write" }), () => {
    handlerCalls += 1;
    return {};
  });
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    capabilities: registry,
    approvals: createApprovalManager({ approver: () => false }),
    policy: { maxCapabilityCalls: 2 },
  });
  await assert.rejects(
    () => runtime.createSession().execute({ request: "Save repeatedly." }),
    (error) => error.code === "CAPABILITY_LIMIT_EXCEEDED",
  );
  assert.equal(handlerCalls, 0);
});

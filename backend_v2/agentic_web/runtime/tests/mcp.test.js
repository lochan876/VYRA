// Phase 6 MCP tests: Streamable-HTTP client lifecycle and capability
// service integration against a deterministic in-process mock MCP server.
// These tests prove the client's protocol handling, approval gating, and
// outcome classification; they do NOT prove interoperability with any live
// MCP server.

import assert from "node:assert/strict";
import test from "node:test";

import { createApprovalManager } from "../src/approval.js";
import { createCapabilityRegistry } from "../src/capabilities.js";
import { createCapabilityService } from "../src/capability-service.js";
import { createRuntime } from "../src/executor.js";
import { createMcpClient, validateMcpServerConfig } from "../src/mcp.js";
import { createDeterministicTestProvider } from "../src/provider.js";
import { vyraPublicationObject } from "./helpers.js";

const SERVER = { id: "mock", endpoint: "https://mcp.example/mcp", purpose: "Test tools" };

function stubJson(payload, headers = {}) {
  return {
    status: 200,
    ok: true,
    headers: new Headers(headers),
    text: async () => JSON.stringify(payload),
  };
}

function stubEmpty(status) {
  return { status, ok: status >= 200 && status < 300, headers: new Headers(), text: async () => "" };
}

const DEFAULT_TOOLS = [
  {
    name: "alpha",
    description: "Read a value",
    inputSchema: {
      type: "object",
      properties: { term: { type: "string" } },
      required: ["term"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "beta",
    description: "Delete a value",
    inputSchema: { type: "object", properties: { term: { type: "string" } }, required: ["term"] },
    annotations: { destructiveHint: true },
  },
  {
    name: "gamma",
    description: "Store a value",
    inputSchema: { type: "object", properties: { term: { type: "string" } }, required: ["term"] },
  },
];

/**
 * Deterministic mock MCP server over fetch. Options:
 * - pages: [{tools, nextCursor?}] tools/list pages in order.
 * - callResult: object or (params) => result for tools/call.
 * - callError: Error thrown by the fetch layer on tools/call.
 * - hangOnCall: tools/call never resolves until the signal aborts.
 * - protocolVersion: version returned by initialize.
 */
function createMockMcpFetch({
  pages = [{ tools: DEFAULT_TOOLS }],
  callResult,
  callError,
  hangOnCall = false,
  protocolVersion = "2025-06-18",
  sessionId = "sess-1",
} = {}) {
  const requests = [];
  let initializeCount = 0;
  const pageByCursor = new Map();
  pages.forEach((page, index) => {
    pageByCursor.set(index === 0 ? undefined : pages[index - 1].nextCursor, page);
  });

  async function fetchFn(url, opts = {}) {
    const body = typeof opts.body === "string" ? JSON.parse(opts.body) : null;
    requests.push({
      url,
      method: opts.method ?? "POST",
      headers: opts.headers ?? {},
      body,
      credentials: opts.credentials,
    });
    if ((opts.method ?? "POST") === "DELETE") return stubEmpty(204);
    const method = body?.method;
    if (method === "initialize") {
      initializeCount += 1;
      return stubJson(
        {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion,
            capabilities: {},
            serverInfo: { name: "mock-mcp", version: "1.0.0" },
          },
        },
        { "mcp-session-id": sessionId },
      );
    }
    if (method === "notifications/initialized") return stubEmpty(202);
    if (method === "tools/list") {
      const page = pageByCursor.get(body.params?.cursor) ?? pages[pages.length - 1];
      const result = { tools: page.tools };
      if (page.nextCursor !== undefined) result.nextCursor = page.nextCursor;
      return stubJson({ jsonrpc: "2.0", id: body.id, result });
    }
    if (method === "tools/call") {
      if (hangOnCall) {
        return new Promise((_resolve, reject) => {
          opts.signal?.addEventListener?.(
            "abort",
            () => reject(opts.signal.reason ?? new Error("Aborted")),
            { once: true },
          );
        });
      }
      if (callError) throw callError;
      const result =
        typeof callResult === "function"
          ? callResult(body.params)
          : (callResult ?? {
              content: [{ type: "text", text: "ok" }],
              structuredContent: { echoed: body.params?.arguments ?? null },
            });
      return stubJson({ jsonrpc: "2.0", id: body.id, result });
    }
    return stubJson({
      jsonrpc: "2.0",
      id: body?.id ?? null,
      error: { code: -32601, message: "method not found" },
    });
  }

  return { fetchFn, requests, get initializeCount() { return initializeCount; } };
}

function approvedService(fetchFn, approver = () => true) {
  return createCapabilityService({
    registry: createCapabilityRegistry(),
    approvals: createApprovalManager({ approver }),
    fetchFn,
  });
}

// ------------------------------------------------------------- configuration

test("MCP server config requires safe absolute endpoints", () => {
  const ok = validateMcpServerConfig(SERVER);
  assert.equal(ok.origin, "https://mcp.example");
  assert.equal(ok.endpoint, "https://mcp.example/mcp");

  const loopback = validateMcpServerConfig({ id: "local", endpoint: "http://127.0.0.1:8787/mcp" });
  assert.equal(loopback.origin, "http://127.0.0.1:8787");

  for (const bad of [
    { id: "x", endpoint: "http://mcp.example/mcp" },
    { id: "x", endpoint: "https://user:pass@mcp.example/mcp" },
    { id: "x", endpoint: "https://mcp.example/mcp?key=1" },
    { id: "x", endpoint: "https://mcp.example/mcp#frag" },
    { id: "x", endpoint: "/relative/mcp" },
    { id: "bad id!", endpoint: "https://mcp.example/mcp" },
    { endpoint: "https://mcp.example/mcp" },
  ]) {
    assert.throws(
      () => validateMcpServerConfig(bad),
      (error) => error.code === "MCP_CONFIG_INVALID",
    );
  }
});

// ------------------------------------------------------------------- client

test("client negotiates, paginates, calls, and closes a session", async () => {
  const mock = createMockMcpFetch({
    pages: [
      { tools: [DEFAULT_TOOLS[0]], nextCursor: "p2" },
      { tools: [DEFAULT_TOOLS[1], DEFAULT_TOOLS[2]] },
    ],
  });
  // Pinned legacy version: exercises the initialize-handshake lifecycle
  // (the unpinned dual-era probe is covered in phase6-acceptance.test.js).
  const client = createMcpClient({
    server: SERVER,
    fetchFn: mock.fetchFn,
    protocolVersion: "2025-06-18",
  });
  const negotiated = await client.initialize();
  assert.equal(negotiated.protocolVersion, "2025-06-18");
  assert.equal(client.protocolVersion, "2025-06-18");

  const tools = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["alpha", "beta", "gamma"]);

  const result = await client.callTool("alpha", { term: "HbA1c" });
  assert.deepEqual(result.structuredContent, { echoed: { term: "HbA1c" } });

  await client.close();

  const methods = mock.requests.map((r) => r.body?.method ?? r.method);
  assert.deepEqual(methods, [
    "initialize",
    "notifications/initialized",
    "tools/list",
    "tools/list",
    "tools/call",
    "DELETE",
  ]);
  // Session id and negotiated version ride subsequent requests; every
  // request omits ambient credentials; no Authorization without a provider.
  for (const request of mock.requests.slice(1)) {
    assert.equal(request.headers["Mcp-Session-Id"], "sess-1");
    assert.equal(request.credentials, "omit");
    assert.equal("Authorization" in request.headers, false);
  }
  const callRequest = mock.requests.find((r) => r.body?.method === "tools/call");
  assert.equal(callRequest.headers["MCP-Protocol-Version"], "2025-06-18");
  assert.deepEqual(callRequest.body.params, { name: "alpha", arguments: { term: "HbA1c" } });
});

test("client sends a caller MCP credential only to its own endpoint", async () => {
  const mock = createMockMcpFetch({});
  const seenOrigins = [];
  const client = createMcpClient({
    server: SERVER,
    fetchFn: mock.fetchFn,
    credentialProvider: (origin) => {
      seenOrigins.push(origin);
      return "mcp-token-123";
    },
  });
  await client.initialize();
  assert.ok(mock.requests.length >= 1);
  for (const request of mock.requests) {
    assert.equal(request.headers.Authorization, "Bearer mcp-token-123");
    assert.equal(request.url, "https://mcp.example/mcp");
  }
  assert.ok(seenOrigins.every((origin) => origin === "https://mcp.example"));
  await client.close();
});

test("unsupported negotiated protocol versions fail closed", async () => {
  const mock = createMockMcpFetch({ protocolVersion: "1999-01-01" });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  await assert.rejects(
    () => client.initialize(),
    (error) => error.code === "MCP_PROTOCOL_VERSION_UNSUPPORTED",
  );
});

test("duplicate discovered tool names are rejected", async () => {
  const mock = createMockMcpFetch({
    pages: [{ tools: [DEFAULT_TOOLS[0], DEFAULT_TOOLS[0]] }],
  });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  await client.initialize();
  await assert.rejects(
    () => client.listTools(),
    (error) => error.code === "CAPABILITY_INVALID_DESCRIPTOR",
  );
});

test("oversized MCP responses are rejected deterministically", async () => {
  const mock = createMockMcpFetch({});
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn, maxResponseBytes: 10 });
  await assert.rejects(
    () => client.initialize(),
    (error) => error.code === "MCP_RESPONSE_TOO_LARGE",
  );
});

test("SSE-framed JSON-RPC responses are accepted", async () => {
  const encoder = new TextEncoder();
  const fetchFn = async (_url, opts = {}) => {
    const body = JSON.parse(opts.body);
    if (body.method === "initialize") {
      const payload = JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        result: { protocolVersion: "2025-03-26", capabilities: {} },
      });
      return {
        status: 200,
        ok: true,
        headers: new Headers({ "content-type": "text/event-stream" }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
            controller.close();
          },
        }),
      };
    }
    return stubEmpty(202);
  };
  const client = createMcpClient({ server: SERVER, fetchFn });
  const negotiated = await client.initialize();
  assert.equal(negotiated.protocolVersion, "2025-03-26");
  await client.close();
});

// ------------------------------------------------------------------ service

test("server approval denial prevents any third-party contact", async () => {
  const mock = createMockMcpFetch({});
  const service = approvedService(mock.fetchFn, () => false);
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.code === "CAPABILITY_APPROVAL_DENIED" && error.outcome === "rejected",
  );
  assert.equal(mock.requests.length, 0);
});

test("approved registration classifies effects fail-safe", async () => {
  const mock = createMockMcpFetch({});
  const service = approvedService(mock.fetchFn);
  const registered = await service.registerMcpServer(SERVER);
  const byId = new Map(registered.map((entry) => [entry.id, entry]));
  assert.equal(byId.get("mcp:mock:alpha").effect, "read");
  assert.equal(byId.get("mcp:mock:beta").effect, "irreversible");
  assert.equal(byId.get("mcp:mock:gamma").effect, "write");
  for (const entry of registered) {
    assert.equal(entry.kind, "mcp");
    assert.equal(entry.serverId, "mock");
    assert.equal(entry.origin, "https://mcp.example");
    assert.equal("binding" in entry, false);
    assert.equal("handler" in entry, false);
  }
});

test("duplicate server registration is rejected before contact", async () => {
  const mock = createMockMcpFetch({});
  const service = approvedService(mock.fetchFn);
  await service.registerMcpServer(SERVER);
  const before = mock.initializeCount;
  await assert.rejects(
    () => service.registerMcpServer(SERVER),
    (error) => error.code === "CAPABILITY_DUPLICATE",
  );
  assert.equal(mock.initializeCount, before);
});

test("MCP read tool executes and normalizes structured results", async () => {
  const mock = createMockMcpFetch({});
  const service = approvedService(mock.fetchFn);
  await service.registerMcpServer(SERVER);
  const result = await service.executeCapability({
    id: "mcp:mock:alpha",
    input: { term: "HbA1c" },
  });
  assert.equal(result.status, "succeeded");
  assert.equal(result.kind, "mcp");
  assert.deepEqual(result.result.structuredContent, { echoed: { term: "HbA1c" } });
  assert.ok(Array.isArray(result.result.content));
});

test("MCP tool errors return failed results, not exceptions", async () => {
  const mock = createMockMcpFetch({
    callResult: { content: [{ type: "text", text: "no such term" }], isError: true },
  });
  const service = approvedService(mock.fetchFn);
  await service.registerMcpServer(SERVER);
  const result = await service.executeCapability({
    id: "mcp:mock:alpha",
    input: { term: "nope" },
  });
  assert.equal(result.status, "failed");
  assert.equal(result.code, "MCP_TOOL_ERROR");
});

test("dispatched write with connection loss is unknown and never retried", async () => {
  const mock = createMockMcpFetch({ callError: new TypeError("network down") });
  const service = approvedService(mock.fetchFn);
  await service.registerMcpServer(SERVER);
  await assert.rejects(
    () => service.executeCapability({ id: "mcp:mock:gamma", input: { term: "x" } }),
    (error) => error.code === "CAPABILITY_OUTCOME_UNKNOWN" && error.outcome === "unknown",
  );
  const calls = mock.requests.filter((r) => r.body?.method === "tools/call");
  assert.equal(calls.length, 1);
});

test("read tool connection loss is a confirmed failure", async () => {
  const mock = createMockMcpFetch({ callError: new TypeError("network down") });
  const service = approvedService(mock.fetchFn);
  await service.registerMcpServer(SERVER);
  const result = await service.executeCapability({
    id: "mcp:mock:alpha",
    input: { term: "x" },
  });
  assert.equal(result.status, "failed");
  assert.equal(result.code, "CAPABILITY_CONNECTION_FAILED");
});

test("write tool timeout is unknown; read tool timeout is failed", async () => {
  const mock = createMockMcpFetch({ hangOnCall: true });
  const service = approvedService(mock.fetchFn);
  await service.registerMcpServer(SERVER);

  await assert.rejects(
    () =>
      service.executeCapability(
        { id: "mcp:mock:gamma", input: { term: "x" } },
        { timeoutMs: 20 },
      ),
    (error) => error.code === "CAPABILITY_OUTCOME_UNKNOWN" && error.outcome === "unknown",
  );

  const read = await service.executeCapability(
    { id: "mcp:mock:alpha", input: { term: "x" } },
    { timeoutMs: 20 },
  );
  assert.equal(read.status, "failed");
  assert.equal(read.code, "CAPABILITY_TIMEOUT");
});

test("closing a server unregisters its tools", async () => {
  const mock = createMockMcpFetch({});
  const service = approvedService(mock.fetchFn);
  await service.registerMcpServer(SERVER);
  assert.equal(service.listCapabilities().length, 3);
  await service.closeMcpServer("mock");
  assert.equal(service.listCapabilities().length, 0);
  await assert.rejects(
    () => service.executeCapability({ id: "mcp:mock:alpha", input: { term: "x" } }),
    (error) => error.code === "CAPABILITY_UNKNOWN",
  );
  assert.ok(mock.requests.some((r) => r.method === "DELETE"));
});

// ----------------------------------------------------------------- executor

test("executor runs an approved MCP tool within shared budgets", async () => {
  const mock = createMockMcpFetch({});
  const provider = createDeterministicTestProvider((request) => {
    if (request.stage === "front_agent_capability") return "MCP lookup complete.";
    return { capabilityCall: { id: "mcp:mock:alpha", input: { term: "HbA1c" } } };
  });
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    capabilities: createCapabilityRegistry(),
    approvals: createApprovalManager({ approver: () => true }),
    capabilityFetch: mock.fetchFn,
  });
  await runtime.registerMcpServer(SERVER);
  const result = await runtime
    .createSession()
    .execute({ request: "PRIVATE-MARKER-9: look up HbA1c" });

  assert.equal(result.output.text, "MCP lookup complete.");
  assert.equal(result.capabilityResults.length, 1);
  assert.equal(result.capabilityResults[0].status, "succeeded");
  assert.equal(result.capabilityResults[0].kind, "mcp");
  assert.deepEqual(result.capabilityResults[0].result.structuredContent, {
    echoed: { term: "HbA1c" },
  });
  assert.equal(result.stepsUsed, 3);

  // Credential/context isolation: the tools/call body carries only the
  // proposed arguments — never the execution request text.
  const call = mock.requests.find((r) => r.body?.method === "tools/call");
  assert.deepEqual(call.body.params.arguments, { term: "HbA1c" });
  assert.equal(JSON.stringify(call.body).includes("PRIVATE-MARKER-9"), false);
  assert.equal(JSON.stringify(call.body).includes("look up HbA1c"), false);
});

test("executor surfaces unknown MCP write outcomes without retry", async () => {
  const mock = createMockMcpFetch({ callError: new TypeError("connection reset") });
  const provider = createDeterministicTestProvider(() => ({
    capabilityCall: { id: "mcp:mock:gamma", input: { term: "x" } },
  }));
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    capabilities: createCapabilityRegistry(),
    approvals: createApprovalManager({ approver: () => true }),
    capabilityFetch: mock.fetchFn,
  });
  await runtime.registerMcpServer(SERVER);
  await assert.rejects(
    () => runtime.createSession().execute({ request: "Store x." }),
    (error) =>
      error.code === "CAPABILITY_OUTCOME_UNKNOWN" && error.outcome === "unknown",
  );
  const calls = mock.requests.filter((r) => r.body?.method === "tools/call");
  assert.equal(calls.length, 1);
});

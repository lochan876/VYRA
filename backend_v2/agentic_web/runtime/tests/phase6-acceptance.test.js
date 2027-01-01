// Phase 6 final acceptance tests:
// A. MCP registration timeouts/cancellation across approval, initialize/probe,
//    discovery, and pagination (deterministic hanging mocks; no live servers).
// B. MCP protocol eras: 2026-07-28 modern (stateless _meta + mirrored
//    headers, x-mcp-header, MRTR fail-closed), legacy fallback with era
//    detection, 2025-11-25 negotiation, and 2024-11-05 explicitly unsupported
//    (requires the deprecated HTTP+SSE transport this client does not implement).
//
// Mock-server tests prove client behavior against the specification's wire
// rules as implemented here; they are not live interoperability evidence.

import assert from "node:assert/strict";
import test from "node:test";

import { createApprovalManager } from "../src/approval.js";
import { createCapabilityRegistry } from "../src/capabilities.js";
import { createCapabilityService } from "../src/capability-service.js";
import { createRuntime } from "../src/executor.js";
import { createMcpClient } from "../src/mcp.js";
import { createDeterministicTestProvider } from "../src/provider.js";
import { vyraPublicationObject } from "./helpers.js";

const TERM_SCHEMA = {
  type: "object",
  properties: { term: { type: "string" } },
  required: ["term"],
};

function stubJson(payload, status = 200, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    text: async () => JSON.stringify(payload),
  };
}

function stubEmpty(status) {
  return { status, ok: status >= 200 && status < 300, headers: new Headers(), text: async () => "" };
}

function tool(name, extra = {}) {
  return {
    name,
    description: `${name} tool`,
    inputSchema: JSON.parse(JSON.stringify(TERM_SCHEMA)),
    ...extra,
  };
}

/**
 * Era-aware mock MCP fetch.
 * - discoverMode: "success" | "success-unsupported" | "rpc-error" |
 *   "http400-rpc" | "http400-empty" | "http400-unsupported" |
 *   "http400-unsupported-none" | "http400-header-mismatch" |
 *   "http400-missing-capability"
 * - hangWhen(rpcMethod, body, httpMethod): return true to never settle
 *   (signal ignored entirely).
 * - toolsListDelayMs: delay tools/list responses by this many ms.
 * - rejectToolsListAfterMs: tools/list rejects after this delay.
 */
function createEraMock({
  discoverMode = "success",
  supportedVersions = ["2026-07-28"],
  pages = [{ tools: [tool("alpha", { annotations: { readOnlyHint: true } })] }],
  hangWhen = () => false,
  toolsListDelayMs = 0,
  rejectToolsListAfterMs = 0,
  callResult,
  initializeVersion,
} = {}) {
  const requests = [];
  const pageByCursor = new Map();
  pages.forEach((page, index) => {
    pageByCursor.set(index === 0 ? undefined : pages[index - 1].nextCursor, page);
  });

  async function fetchFn(url, opts = {}) {
    const body = typeof opts.body === "string" ? JSON.parse(opts.body) : null;
    const rpc = body?.method ?? opts.method ?? "POST";
    requests.push({ rpc, httpMethod: opts.method ?? "POST", headers: opts.headers ?? {}, body });
    if (hangWhen(rpc, body, opts.method ?? "POST")) {
      return new Promise(() => {}); // never settles; ignores abort signals
    }
    if ((opts.method ?? "POST") === "DELETE") return stubEmpty(204);
    const method = body?.method;
    if (method === "server/discover") {
      if (discoverMode === "rpc-error") {
        return stubJson({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "method not found" } });
      }
      if (discoverMode === "http400-rpc") {
        return stubJson(
          { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "method not found" } },
          400,
        );
      }
      if (discoverMode === "http400-empty") {
        return stubEmpty(400);
      }
      if (discoverMode === "http400-header-mismatch") {
        return stubJson(
          {
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32020, message: "Header mismatch" },
          },
          400,
        );
      }
      if (discoverMode === "http400-missing-capability") {
        return stubJson(
          {
            jsonrpc: "2.0",
            id: body.id,
            error: {
              code: -32021,
              message: "Server requires the elicitation capability for this request",
              data: { requiredCapabilities: { elicitation: {} } },
            },
          },
          400,
        );
      }
      if (discoverMode === "http400-unsupported-none") {
        return stubJson(
          {
            jsonrpc: "2.0",
            id: body.id,
            error: {
              code: -32022,
              message: "Unsupported protocol version",
              data: { supported: ["2099-01-01"], requested: "2026-07-28" },
            },
          },
          400,
        );
      }
      if (discoverMode === "http400-unsupported") {
        return stubJson(
          {
            jsonrpc: "2.0",
            id: body.id,
            error: {
              code: -32022,
              message: "Unsupported protocol version",
              data: { supported: ["2025-11-25"], requested: "2026-07-28" },
            },
          },
          400,
        );
      }
      const versions = discoverMode === "success-unsupported" ? ["2099-01-01"] : supportedVersions;
      return stubJson({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          resultType: "complete",
          supportedVersions: versions,
          capabilities: { tools: {} },
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "mock", version: "1" } },
        },
      });
    }
    if (method === "initialize") {
      return stubJson(
        {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: initializeVersion ?? body.params?.protocolVersion ?? "2025-11-25",
            capabilities: {},
            serverInfo: { name: "mock", version: "1" },
          },
        },
        200,
        { "mcp-session-id": "legacy-sess-1" },
      );
    }
    if (method === "notifications/initialized") return stubEmpty(202);
    if (method === "tools/list") {
      if (rejectToolsListAfterMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, rejectToolsListAfterMs));
        throw new TypeError("late failure");
      }
      if (toolsListDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, toolsListDelayMs));
      }
      const page = pageByCursor.get(body.params?.cursor) ?? pages[pages.length - 1];
      const result = { tools: page.tools };
      if (page.nextCursor !== undefined) result.nextCursor = page.nextCursor;
      return stubJson({ jsonrpc: "2.0", id: body.id, result });
    }
    if (method === "tools/call") {
      const result =
        typeof callResult === "function"
          ? callResult(body.params)
          : (callResult ?? {
              content: [{ type: "text", text: "ok" }],
              structuredContent: { echoed: body.params?.arguments },
            });
      return stubJson({ jsonrpc: "2.0", id: body.id, result });
    }
    return stubJson({ jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32601, message: "method not found" } });
  }

  return { fetchFn, requests };
}

const SERVER = { id: "mock", endpoint: "https://mcp.example/mcp", purpose: "acceptance tests" };

function serviceFor(fetchFn, { approver = () => true, registry = createCapabilityRegistry() } = {}) {
  return createCapabilityService({
    registry,
    approvals: createApprovalManager({ approver }),
    fetchFn,
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------ A. registration timeouts

test("registration approval hang settles as timeout with zero network contact", async () => {
  const mock = createEraMock({});
  const service = serviceFor(mock.fetchFn, { approver: () => new Promise(() => {}) });
  await assert.rejects(
    () => service.registerMcpServer(SERVER, { timeoutMs: 40 }),
    (error) =>
      error.code === "CAPABILITY_TIMEOUT" && error.outcome === "timeout" && error.stage === "approval",
  );
  assert.equal(mock.requests.length, 0);
  assert.deepEqual(service.listCapabilities(), []);
});

test("registration initialize/probe hang settles as timeout", async () => {
  const mock = createEraMock({ hangWhen: (rpc) => rpc === "server/discover" });
  const service = serviceFor(mock.fetchFn);
  const started = Date.now();
  await assert.rejects(
    () => service.registerMcpServer(SERVER, { timeoutMs: 40 }),
    (error) => error.code === "CAPABILITY_TIMEOUT" && error.outcome === "timeout" && error.stage === "initialize",
  );
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(service.listCapabilities(), []);
});

test("legacy initialize hang settles as timeout at the initialize stage", async () => {
  const mock = createEraMock({ hangWhen: (rpc) => rpc === "initialize" });
  const service = serviceFor(mock.fetchFn);
  await assert.rejects(
    () =>
      service.registerMcpServer(SERVER, {
        timeoutMs: 40,
        clientOptions: { protocolVersion: "2025-06-18" },
      }),
    (error) => error.code === "CAPABILITY_TIMEOUT" && error.stage === "initialize",
  );
  assert.deepEqual(service.listCapabilities(), []);
});

test("discovery hang settles as timeout, rolls back, and closes the client", async () => {
  const mock = createEraMock({
    discoverMode: "rpc-error",
    hangWhen: (rpc) => rpc === "tools/list",
  });
  const service = serviceFor(mock.fetchFn);
  await assert.rejects(
    () => service.registerMcpServer(SERVER, { timeoutMs: 40 }),
    (error) => error.code === "CAPABILITY_TIMEOUT" && error.stage === "discovery",
  );
  assert.deepEqual(service.listCapabilities(), []);
  assert.ok(mock.requests.some((r) => r.httpMethod === "DELETE"));
});

test("pagination hang settles as timeout with nothing registered", async () => {
  const mock = createEraMock({
    discoverMode: "rpc-error",
    pages: [
      { tools: [tool("one")], nextCursor: "p2" },
      { tools: [tool("two")] },
    ],
    hangWhen: (rpc, body) => rpc === "tools/list" && body?.params?.cursor === "p2",
  });
  const service = serviceFor(mock.fetchFn);
  await assert.rejects(
    () => service.registerMcpServer(SERVER, { timeoutMs: 60 }),
    (error) => error.code === "CAPABILITY_TIMEOUT" && error.stage === "discovery",
  );
  assert.deepEqual(service.listCapabilities(), []);
});

test("late discovery response after timeout registers nothing", async () => {
  const mock = createEraMock({ discoverMode: "rpc-error", toolsListDelayMs: 150 });
  const service = serviceFor(mock.fetchFn);
  await assert.rejects(
    () => service.registerMcpServer(SERVER, { timeoutMs: 40 }),
    (error) => error.code === "CAPABILITY_TIMEOUT",
  );
  await sleep(250);
  assert.deepEqual(service.listCapabilities(), []);
});

test("late discovery rejection after timeout is not unhandled", async () => {
  const unhandled = [];
  const collector = (error) => unhandled.push(error);
  process.on("unhandledRejection", collector);
  try {
    const mock = createEraMock({ discoverMode: "rpc-error", rejectToolsListAfterMs: 80 });
    const service = serviceFor(mock.fetchFn);
    await assert.rejects(
      () => service.registerMcpServer(SERVER, { timeoutMs: 30 }),
      (error) => error.code === "CAPABILITY_TIMEOUT",
    );
    await sleep(180);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", collector);
  }
});

test("cancellation during initialize is distinguishable from timeout", async () => {
  const mock = createEraMock({ hangWhen: (rpc) => rpc === "initialize" });
  const service = serviceFor(mock.fetchFn);
  const controller = new AbortController();
  const pending = service.registerMcpServer(SERVER, {
    signal: controller.signal,
    timeoutMs: 5000,
    clientOptions: { protocolVersion: "2025-06-18" },
  });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(
    pending,
    (error) => error === controller.signal.reason && error.code !== "CAPABILITY_TIMEOUT",
  );
  assert.deepEqual(service.listCapabilities(), []);
});

test("hanging DELETE during rollback close does not delay or mask the timeout", async () => {
  const mock = createEraMock({
    discoverMode: "rpc-error",
    hangWhen: (rpc, _body, httpMethod) => rpc === "tools/list" || httpMethod === "DELETE",
  });
  const service = serviceFor(mock.fetchFn);
  const started = Date.now();
  await assert.rejects(
    () => service.registerMcpServer(SERVER, { timeoutMs: 40 }),
    (error) => error.code === "CAPABILITY_TIMEOUT" && error.stage === "discovery",
  );
  assert.ok(Date.now() - started < 2000, "cleanup close is raced, not awaited indefinitely");
  assert.deepEqual(service.listCapabilities(), []);
});

test("executor registration inherits the policy timeout by default", async () => {
  const mock = createEraMock({ hangWhen: (rpc) => rpc === "server/discover" });
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider: createDeterministicTestProvider(() => "unused"),
    capabilities: createCapabilityRegistry(),
    approvals: createApprovalManager({ approver: () => true }),
    capabilityFetch: mock.fetchFn,
    policy: { timeoutMs: 40 },
  });
  await assert.rejects(
    () => runtime.registerMcpServer(SERVER),
    (error) => error.code === "CAPABILITY_TIMEOUT" && error.outcome === "timeout",
  );
  assert.deepEqual(runtime.listCapabilities(), []);
});

test("registration with a configured timeout succeeds on the happy path", async () => {
  const mock = createEraMock({});
  const service = serviceFor(mock.fetchFn);
  const registered = await service.registerMcpServer(SERVER, { timeoutMs: 5000 });
  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, "mcp:mock:alpha");
});

test("closeMcpServer settles promptly when DELETE hangs", async () => {
  const mock = createEraMock({ hangWhen: (_rpc, _body, httpMethod) => httpMethod === "DELETE" });
  const service = serviceFor(mock.fetchFn);
  await service.registerMcpServer(SERVER, { timeoutMs: 5000 });
  const started = Date.now();
  await service.closeMcpServer("mock", { timeoutMs: 40 });
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(service.listCapabilities(), []);
});

// ------------------------------------------------------- B. protocol compatibility

test("modern era: stateless discover/list/call with _meta and mirrored headers", async () => {
  const mock = createEraMock({});
  const service = serviceFor(mock.fetchFn);
  await service.registerMcpServer(SERVER, { timeoutMs: 5000 });

  const rpcs = mock.requests.map((r) => r.rpc);
  assert.equal(rpcs[0], "server/discover");
  assert.equal(rpcs.includes("initialize"), false);
  assert.equal(rpcs.includes("notifications/initialized"), false);

  const discover = mock.requests[0];
  assert.equal(discover.body.params._meta["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
  assert.equal(discover.headers["MCP-Protocol-Version"], "2026-07-28");
  assert.equal(discover.headers["Mcp-Method"], "server/discover");

  const list = mock.requests.find((r) => r.rpc === "tools/list");
  assert.equal(list.body.params._meta["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
  assert.equal(list.headers["Mcp-Method"], "tools/list");

  for (const request of mock.requests) {
    assert.equal("Mcp-Session-Id" in request.headers, false);
  }

  const result = await service.executeCapability({
    id: "mcp:mock:alpha",
    input: { term: "HbA1c" },
  });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.result.structuredContent, { echoed: { term: "HbA1c" } });

  const call = mock.requests.find((r) => r.rpc === "tools/call");
  assert.equal(call.headers["Mcp-Method"], "tools/call");
  assert.equal(call.headers["Mcp-Name"], "alpha");
  assert.equal(call.headers["MCP-Protocol-Version"], "2026-07-28");
  assert.equal(call.body.params._meta["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
  assert.deepEqual(call.body.params._meta["io.modelcontextprotocol/clientInfo"], {
    name: "vyra-browser-runtime",
    version: "0.6.0",
  });

  await service.closeMcpServer("mock");
  assert.equal(mock.requests.some((r) => r.httpMethod === "DELETE"), false);
});

test("modern era exposes era and negotiated version on the client", async () => {
  const mock = createEraMock({});
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  assert.equal(client.era, null);
  const negotiated = await client.initialize();
  assert.equal(client.era, "modern");
  assert.equal(client.protocolVersion, "2026-07-28");
  assert.equal(negotiated.protocolVersion, "2026-07-28");
  assert.deepEqual(negotiated.serverInfo, { name: "mock", version: "1" });
  await client.close();
});

test("modern x-mcp-header mirroring: plain and base64-encoded values", async () => {
  const annotated = tool("geo", {
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: {
        region: { type: "string", "x-mcp-header": "Region" },
        greeting: { type: "string", "x-mcp-header": "X-Greeting" },
        plain: { type: "string" },
      },
      required: ["region", "greeting", "plain"],
    },
  });
  const mock = createEraMock({ pages: [{ tools: [annotated] }] });
  const service = serviceFor(mock.fetchFn);
  await service.registerMcpServer(SERVER, { timeoutMs: 5000 });
  const result = await service.executeCapability({
    id: "mcp:mock:geo",
    input: { region: "us-west1", greeting: "héllo→", plain: "p" },
  });
  assert.equal(result.status, "succeeded");
  const call = mock.requests.find((r) => r.rpc === "tools/call");
  assert.equal(call.headers["Mcp-Param-Region"], "us-west1");
  const expectedB64 = Buffer.from("héllo→", "utf8").toString("base64");
  assert.equal(call.headers["Mcp-Param-X-Greeting"], `=?base64?${expectedB64}?=`);
  assert.equal("Mcp-Param-plain" in call.headers, false);
});

test("modern era excludes tools with invalid x-mcp-header annotations only", async () => {
  const good = tool("good");
  const badType = tool("badtype", {
    inputSchema: {
      type: "object",
      properties: { n: { type: "number", "x-mcp-header": "X-Num" } },
      required: ["n"],
    },
  });
  const dupHeader = tool("dupheader", {
    inputSchema: {
      type: "object",
      properties: {
        a: { type: "string", "x-mcp-header": "Region" },
        b: { type: "string", "x-mcp-header": "region" },
      },
      required: ["a", "b"],
    },
  });
  const unreachable = tool("unreachable", {
    inputSchema: {
      type: "object",
      properties: {
        arr: { type: "array", items: { type: "string", "x-mcp-header": "X-Arr" } },
      },
      required: ["arr"],
    },
  });
  const mock = createEraMock({ pages: [{ tools: [good, badType, dupHeader, unreachable] }] });
  const service = serviceFor(mock.fetchFn);
  const registered = await service.registerMcpServer(SERVER, { timeoutMs: 5000 });
  assert.deepEqual(registered.map((e) => e.id), ["mcp:mock:good"]);
  assert.deepEqual(service.listCapabilities().map((e) => e.id), ["mcp:mock:good"]);
});

test("legacy fallback: non-modern discover response leads to initialize handshake", async () => {
  const mock = createEraMock({ discoverMode: "http400-rpc" });
  const service = serviceFor(mock.fetchFn);
  await service.registerMcpServer(SERVER, { timeoutMs: 5000 });
  const rpcs = mock.requests.map((r) => r.rpc);
  assert.equal(rpcs[0], "server/discover");
  assert.ok(rpcs.includes("initialize"));
  assert.ok(rpcs.indexOf("initialize") > rpcs.indexOf("server/discover"));
  const init = mock.requests.find((r) => r.rpc === "initialize");
  assert.equal(init.body.params.protocolVersion, "2025-11-25");
  const list = mock.requests.find((r) => r.rpc === "tools/list");
  assert.equal(list.headers["Mcp-Session-Id"], "legacy-sess-1");
  assert.equal(list.headers["MCP-Protocol-Version"], "2025-11-25");
  const result = await service.executeCapability({
    id: "mcp:mock:alpha",
    input: { term: "x" },
  });
  assert.equal(result.status, "succeeded");
});

test("UnsupportedProtocolVersionError identifies a modern server and retries legacy-supported version", async () => {
  const mock = createEraMock({ discoverMode: "http400-unsupported" });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  const negotiated = await client.initialize();
  assert.equal(client.era, "legacy");
  assert.equal(negotiated.protocolVersion, "2025-11-25");
  // -32022 advertises supported versions; the mutually supported one is
  // negotiated exactly once via initialize (no blind fallback, no retry loop).
  const initializes = mock.requests.filter((r) => r.rpc === "initialize");
  assert.equal(initializes.length, 1);
  assert.equal(initializes[0].body.params.protocolVersion, "2025-11-25");
  await client.close();
});

test("HeaderMismatch (-32020) establishes modern era and fails closed without initialize", async () => {
  const mock = createEraMock({ discoverMode: "http400-header-mismatch" });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  await assert.rejects(
    () => client.initialize(),
    (error) =>
      error.code === "MCP_PROTOCOL_HEADER_MISMATCH" &&
      error.outcome === "failed" &&
      error.rpcCode === -32020,
  );
  assert.equal(client.era, "modern");
  assert.deepEqual(mock.requests.map((r) => r.rpc), ["server/discover"]);
});

test("MissingRequiredClientCapability (-32021) establishes modern era and fails closed without initialize", async () => {
  const mock = createEraMock({ discoverMode: "http400-missing-capability" });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  await assert.rejects(
    () => client.initialize(),
    (error) =>
      error.code === "MCP_PROTOCOL_MISSING_REQUIRED_CAPABILITY" &&
      error.outcome === "failed" &&
      error.rpcCode === -32021,
  );
  assert.equal(client.era, "modern");
  assert.deepEqual(mock.requests.map((r) => r.rpc), ["server/discover"]);
});

test("UnsupportedProtocolVersionError (-32022) with no mutually supported version fails closed without initialize", async () => {
  const mock = createEraMock({ discoverMode: "http400-unsupported-none" });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  await assert.rejects(
    () => client.initialize(),
    (error) => error.code === "MCP_PROTOCOL_VERSION_UNSUPPORTED",
  );
  assert.equal(client.era, "modern");
  assert.deepEqual(mock.requests.map((r) => r.rpc), ["server/discover"]);
});

test("empty discover response preserves legacy fallback to initialize", async () => {
  const mock = createEraMock({ discoverMode: "http400-empty" });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  const negotiated = await client.initialize();
  assert.equal(client.era, "legacy");
  assert.equal(negotiated.protocolVersion, "2025-11-25");
  const rpcs = mock.requests.map((r) => r.rpc);
  assert.equal(rpcs[0], "server/discover");
  assert.ok(rpcs.includes("initialize"));
  await client.close();
});

test("modern server with no mutually supported version fails closed", async () => {
  const mock = createEraMock({ discoverMode: "success-unsupported" });
  const service = serviceFor(mock.fetchFn);
  await assert.rejects(
    () => service.registerMcpServer(SERVER, { timeoutMs: 5000 }),
    (error) => error.code === "MCP_PROTOCOL_VERSION_UNSUPPORTED",
  );
  assert.deepEqual(service.listCapabilities(), []);
});

test("pinned legacy 2025-11-25 negotiates via initialize without probing", async () => {
  const mock = createEraMock({ discoverMode: "rpc-error" });
  const client = createMcpClient({
    server: SERVER,
    fetchFn: mock.fetchFn,
    protocolVersion: "2025-11-25",
  });
  const negotiated = await client.initialize();
  assert.equal(client.era, "legacy");
  assert.equal(negotiated.protocolVersion, "2025-11-25");
  assert.equal(mock.requests.map((r) => r.rpc).includes("server/discover"), false);
  await client.close();
  assert.ok(mock.requests.some((r) => r.httpMethod === "DELETE"));
});

test("MRTR input_required read fails closed as MCP_INPUT_REQUIRED, never succeeded", async () => {
  const mock = createEraMock({
    callResult: { resultType: "input_required", inputRequests: { "1": { method: "elicitation/create", params: {} } } },
  });
  const service = serviceFor(mock.fetchFn);
  await service.registerMcpServer(SERVER, { timeoutMs: 5000 });
  const result = await service.executeCapability({
    id: "mcp:mock:alpha",
    input: { term: "x" },
  });
  assert.equal(result.status, "failed");
  assert.equal(result.code, "MCP_INPUT_REQUIRED");
});

test("MRTR input_required write reports unknown and is never resubmitted", async () => {
  const mock = createEraMock({
    pages: [{ tools: [tool("writer")] }],
    callResult: { resultType: "input_required", inputRequests: { "1": { method: "elicitation/create", params: {} } } },
  });
  const service = serviceFor(mock.fetchFn);
  await service.registerMcpServer(SERVER, { timeoutMs: 5000 });
  await assert.rejects(
    () => service.executeCapability({ id: "mcp:mock:writer", input: { term: "x" } }),
    (error) => error.code === "CAPABILITY_OUTCOME_UNKNOWN" && error.outcome === "unknown",
  );
  assert.equal(mock.requests.filter((r) => r.rpc === "tools/call").length, 1);
});

test("MRTR input_required detection covers inputRequests-only, requestState-only, and both", async () => {
  const variants = [
    {
      label: "inputRequests only",
      callResult: {
        resultType: "input_required",
        inputRequests: { "1": { method: "elicitation/create", params: {} } },
      },
    },
    {
      label: "requestState only",
      callResult: { resultType: "input_required", requestState: "opaque-state" },
    },
    {
      label: "both",
      callResult: {
        resultType: "input_required",
        inputRequests: { "1": { method: "sampling/createMessage", params: {} } },
        requestState: "opaque-state",
      },
    },
  ];
  for (const { label, callResult } of variants) {
    const mock = createEraMock({ callResult });
    const service = serviceFor(mock.fetchFn);
    await service.registerMcpServer(SERVER, { timeoutMs: 5000 });
    const result = await service.executeCapability({
      id: "mcp:mock:alpha",
      input: { term: "x" },
    });
    assert.equal(result.status, "failed", label);
    assert.equal(result.code, "MCP_INPUT_REQUIRED", label);
    assert.equal(result.result, null, label);
    assert.equal(mock.requests.filter((r) => r.rpc === "tools/call").length, 1, label);
  }
});

test("ordinary complete result (resultType complete) is returned as tool output", async () => {
  const complete = {
    resultType: "complete",
    content: [{ type: "text", text: "ok" }],
    structuredContent: { echoed: { term: "x" } },
  };
  const mock = createEraMock({ callResult: complete });
  const client = createMcpClient({ server: SERVER, fetchFn: mock.fetchFn });
  await client.initialize();
  assert.equal(client.era, "modern");
  const result = await client.callTool("alpha", { term: "x" });
  assert.deepEqual(result, complete);
  assert.equal(mock.requests.filter((r) => r.rpc === "tools/call").length, 1);
  await client.close();
});

test("legacy result without resultType is returned as tool output", async () => {
  const legacyResult = {
    content: [{ type: "text", text: "ok" }],
    structuredContent: { echoed: { term: "x" } },
  };
  const mock = createEraMock({ callResult: legacyResult });
  const client = createMcpClient({
    server: SERVER,
    fetchFn: mock.fetchFn,
    protocolVersion: "2025-06-18",
  });
  await client.initialize();
  assert.equal(client.era, "legacy");
  const result = await client.callTool("alpha", { term: "x" });
  assert.deepEqual(result, legacyResult);
  assert.equal(mock.requests.filter((r) => r.rpc === "tools/call").length, 1);
  await client.close();
});

test("2024-11-05 is explicitly unsupported (deprecated HTTP+SSE transport)", () => {
  assert.throws(
    () =>
      createMcpClient({
        server: SERVER,
        fetchFn: async () => stubEmpty(200),
        protocolVersion: "2024-11-05",
      }),
    (error) => error.code === "MCP_CONFIG_INVALID",
  );
});

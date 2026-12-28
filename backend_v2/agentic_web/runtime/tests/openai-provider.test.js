// Phase 4.1 OpenAI-compatible provider tests: initialization, response
// normalization, streaming, tool calls, router selection, credential
// scoping/isolation, and error classification. All endpoints are fake
// injected fetches; no live service is contacted.

import assert from "node:assert/strict";
import test from "node:test";

import {
  createOpenAiCompatibleProvider,
  createProviderForRouter,
  inheritCallerProvider,
} from "../src/openai-compatible.js";
import { createSessionCredentialStore } from "../src/credentials.js";

const REQUEST = {
  agent: {
    name: "vyra_front_agent",
    description: "Front.",
    instructions: "You are the front agent.",
    parameters: {
      type: "object",
      properties: { request: { type: "string" } },
      required: ["request"],
    },
  },
  input: { request: "Hello?" },
  step: 1,
  stage: "front_agent",
};
const CONTEXT = {
  signal: new AbortController().signal,
  modelHint: "network-hint-model",
  tools: [
    {
      name: "report_analysis_agent",
      description: "Specialist.",
      parameters: {
        type: "object",
        properties: { request: { type: "string" } },
        required: ["request"],
      },
    },
  ],
};

function jsonResponse(body, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => "application/json" },
  };
}

function chatBody(content) {
  return { choices: [{ message: { role: "assistant", content } }] };
}

test("validates provider configuration and refuses credentials in URLs", () => {
  assert.throws(() => createOpenAiCompatibleProvider({}), (e) => e.code === "PROVIDER_CONFIG_INVALID");
  assert.throws(
    () => createOpenAiCompatibleProvider({ baseUrl: "javascript:alert(1)" }),
    (e) => e.code === "PROVIDER_CONFIG_INVALID",
  );
  assert.throws(
    () => createOpenAiCompatibleProvider({ baseUrl: "https://user:pass@example.com/v1" }),
    (e) => e.code === "PROVIDER_CONFIG_INVALID",
  );
  assert.throws(
    () => createOpenAiCompatibleProvider({ baseUrl: "https://example.com/v1?key=secret" }),
    (e) => e.code === "PROVIDER_CONFIG_INVALID",
  );
  assert.throws(
    () =>
      createOpenAiCompatibleProvider({
        baseUrl: "https://example.com/v1",
        headers: { Authorization: "Bearer x" },
      }),
    (e) => e.code === "PROVIDER_CONFIG_INVALID",
  );
});

test("normalizes a non-streaming response; caller model and credential stay in bounds", async () => {
  const seen = [];
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1/",
    model: "caller-chosen-model",
    apiKey: "test-key-value",
    fetchFn: async (url, init) => {
      seen.push({ url, init });
      return jsonResponse(chatBody("Answer text"));
    },
  });
  const result = await provider.complete(REQUEST, CONTEXT);
  assert.deepEqual(result, { text: "Answer text" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://caller.example/v1/chat/completions");
  assert.ok(!seen[0].url.includes("test-key-value"));
  assert.equal(seen[0].init.credentials, "omit");
  assert.equal(seen[0].init.headers.Authorization, "Bearer test-key-value");
  const body = JSON.parse(seen[0].init.body);
  // Caller-selected model wins over the network hint.
  assert.equal(body.model, "caller-chosen-model");
  assert.ok(!seen[0].init.body.includes("test-key-value"));
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages.at(-1).content, "Hello?");
  // Declared agent tools are offered as model-visible functions.
  assert.equal(body.tools[0].function.name, "report_analysis_agent");
  assert.equal(body.tool_choice, "auto");
});

test("falls back to the network model hint and normalizes tool calls", async () => {
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "http://localhost:11434/v1",
    fetchFn: async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.model, "network-hint-model");
      assert.equal(body.stream, false);
      return jsonResponse({
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: {
                    name: "report_analysis_agent",
                    arguments: JSON.stringify({ request: "delegated text" }),
                  },
                },
              ],
            },
          },
        ],
      });
    },
  });
  const result = await provider.complete(REQUEST, CONTEXT);
  assert.deepEqual(result, {
    toolCall: { name: "report_analysis_agent", input: { request: "delegated text" }, id: "call-1" },
  });
});

test("streams SSE deltas, reports them, and assembles the final text", async () => {
  const deltas = [];
  const sse =
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n' +
    "data: [DONE]\n\n";
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(sse.slice(0, 20)));
      controller.enqueue(encoder.encode(sse.slice(20)));
      controller.close();
    },
  });
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    streaming: true,
    onDelta: (delta) => deltas.push(delta),
    fetchFn: async () => ({
      status: 200,
      ok: true,
      body: stream,
      headers: { get: () => "text/event-stream" },
    }),
  });
  const result = await provider.complete(REQUEST, CONTEXT);
  assert.deepEqual(result, { text: "Hello" });
  assert.deepEqual(deltas, ["Hel", "lo"]);
});

test("assembles streamed tool-call arguments split across chunks", async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"report_analysis_agent","arguments":"{\\"request\\":\\""}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"hi\\"}"}}]}}]}\n\n',
    "data: [DONE]\n\n",
  ];
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    streaming: true,
    fetchFn: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => "text/event-stream" },
      text: async () => chunks.join(""),
    }),
  });
  const result = await provider.complete(REQUEST, CONTEXT);
  assert.equal(result.toolCall.name, "report_analysis_agent");
  assert.deepEqual(result.toolCall.input, { request: "hi" });
});

test("rejects multiple tool calls and malformed tool arguments", async () => {
  const multiple = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    fetchFn: async () =>
      jsonResponse({
        choices: [
          {
            message: {
              tool_calls: [
                { function: { name: "a", arguments: "{}" } },
                { function: { name: "b", arguments: "{}" } },
              ],
            },
          },
        ],
      }),
  });
  await assert.rejects(
    multiple.complete(REQUEST, CONTEXT),
    (e) => e.code === "PROVIDER_MALFORMED_RESPONSE",
  );

  const badArgs = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    fetchFn: async () =>
      jsonResponse({
        choices: [
          { message: { tool_calls: [{ function: { name: "a", arguments: "{no" } }] } },
        ],
      }),
  });
  await assert.rejects(
    badArgs.complete(REQUEST, CONTEXT),
    (e) => e.code === "PROVIDER_MALFORMED_RESPONSE",
  );
});

test("missing required credential stops before any request is sent", async () => {
  let fetchCalls = 0;
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    requireApiKey: true,
    fetchFn: async () => {
      fetchCalls += 1;
      return jsonResponse(chatBody("x"));
    },
  });
  await assert.rejects(
    provider.complete(REQUEST, CONTEXT),
    (e) => e.code === "PROVIDER_MISSING_CREDENTIALS" && e.outcome === "failed",
  );
  assert.equal(fetchCalls, 0);
});

test("classifies authentication, missing-model, and unavailable endpoints without leaking the key", async () => {
  const cases = [
    [401, "PROVIDER_AUTH_FAILED"],
    [403, "PROVIDER_AUTH_FAILED"],
    [404, "PROVIDER_MODEL_NOT_FOUND"],
    [429, "PROVIDER_RATE_LIMITED"],
    [503, "PROVIDER_UNAVAILABLE"],
  ];
  for (const [status, code] of cases) {
    const provider = createOpenAiCompatibleProvider({
      baseUrl: "https://caller.example/v1",
      model: "m1",
      apiKey: "super-secret-key",
      fetchFn: async () => ({
        status,
        ok: false,
        text: async () => JSON.stringify({ error: { message: "super-secret-key echoed" } }),
      }),
    });
    await assert.rejects(provider.complete(REQUEST, CONTEXT), (error) => {
      assert.equal(error.code, code, `status ${status}`);
      assert.equal(error.status, status, `status ${status}`);
      assert.equal(error.outcome, "failed", `status ${status}`);
      assert.ok(!error.message.includes("super-secret-key"), `status ${status}`);
      return true;
    });
  }
});

test("unconfirmed network failures report an unknown outcome and are not retried", async () => {
  let attempts = 0;
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    fetchFn: async () => {
      attempts += 1;
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(provider.complete(REQUEST, CONTEXT), (error) => {
    assert.equal(error.code, "PROVIDER_UNAVAILABLE");
    assert.equal(error.outcome, "unknown");
    return true;
  });
  assert.equal(attempts, 1);
});

test("scoped credential store: only the matching router scope receives the key; clearing works", async () => {
  const store = createSessionCredentialStore();
  store.set("https://caller.example/v1", "scoped-key");
  store.set("https://peer.example/v1", "peer-key");
  assert.deepEqual([...store.scopes()].sort(), ["https://caller.example/v1", "https://peer.example/v1"]);

  const seenAuth = [];
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    credentialStore: store,
    fetchFn: async (_url, init) => {
      seenAuth.push(init.headers.Authorization);
      return jsonResponse(chatBody("ok"));
    },
  });
  assert.equal(provider.hasCredential(), true);
  await provider.complete(REQUEST, CONTEXT);
  assert.deepEqual(seenAuth, ["Bearer scoped-key"]);

  provider.clearCredentials();
  assert.equal(provider.hasCredential(), false);
  assert.equal(store.get("https://caller.example/v1"), null);
  // The peer scope entry is untouched by clearing the caller credential.
  assert.equal(store.get("https://peer.example/v1"), "peer-key");

  provider.setCredential("fresh-key");
  assert.equal(store.get("https://caller.example/v1"), "fresh-key");
  store.clearAll();
  assert.deepEqual(store.scopes(), []);
});

test("router selection: webllm contract, https endpoints, mock refusal, peer inheritance", async () => {
  const webllm = createProviderForRouter({ base_url: "browser://webllm", mock: false });
  assert.equal(webllm.baseUrl, "browser://webllm");

  assert.throws(
    () => createProviderForRouter({ base_url: "browser://mock", mock: true }),
    (e) => e.code === "PROVIDER_MOCK_ROUTER",
  );

  const https = createProviderForRouter(
    { base_url: "https://api.example.com/v1", mock: false },
    { model: "m1", fetchFn: async () => jsonResponse(chatBody("x")) },
  );
  assert.equal(https.baseUrl, "https://api.example.com/v1");

  // A peer manifest cannot replace the caller's provider or steal its key:
  // inheritance returns the caller's provider object unchanged.
  const callerProvider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    apiKey: "caller-key",
    fetchFn: async () => jsonResponse(chatBody("x")),
  });
  const inherited = inheritCallerProvider(callerProvider, {
    base_url: "https://peer.example/v1",
    api_key: "peer-key",
  });
  assert.equal(inherited, callerProvider);
  assert.equal(inherited.baseUrl, "https://caller.example/v1");
});

function sseStream(parts, { onCancel } = {}) {
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (index < parts.length) {
        controller.enqueue(new TextEncoder().encode(parts[index]));
        index += 1;
      } else {
        controller.close();
      }
    },
    cancel() {
      onCancel?.();
    },
  });
}

test("rejects oversized streamed text and cancels the reader", async () => {
  let attempts = 0;
  let cancelled = false;
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    streaming: true,
    maxResponseChars: 5,
    fetchFn: async () => {
      attempts += 1;
      return {
        status: 200,
        ok: true,
        headers: { get: () => "text/event-stream" },
        body: sseStream(
          ['data: {"choices":[{"delta":{"content":"HelloWorld"}}]}\n\n', "data: [DONE]\n\n"],
          { onCancel: () => { cancelled = true; } },
        ),
      };
    },
  });
  await assert.rejects(provider.complete(REQUEST, CONTEXT), (error) => {
    assert.equal(error.code, "PROVIDER_RESPONSE_TOO_LARGE");
    assert.equal(error.outcome, "failed");
    return true;
  });
  assert.equal(cancelled, true);
  assert.equal(attempts, 1);
});

test("rejects streamed responses over the byte and single-event limits", async () => {
  const byBytes = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    streaming: true,
    maxResponseBytes: 10,
    fetchFn: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => "text/event-stream" },
      body: sseStream(['data: {"choices":[{"delta":{"content":"hello world, this is long"}}]}\n\n']),
    }),
  });
  await assert.rejects(
    byBytes.complete(REQUEST, CONTEXT),
    (error) => error.code === "PROVIDER_RESPONSE_TOO_LARGE",
  );

  const byEvent = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    streaming: true,
    maxEventChars: 20,
    fetchFn: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => "text/event-stream" },
      body: sseStream(['data: {"choices":[{"delta":{"content":"this single event is far too long"}}]}']),
    }),
  });
  await assert.rejects(
    byEvent.complete(REQUEST, CONTEXT),
    (error) => error.code === "PROVIDER_RESPONSE_TOO_LARGE",
  );
});

test("rejects oversized non-streaming bodies and text, accepts exact boundary", async () => {
  const longBody = JSON.stringify(chatBody("x".repeat(50)));
  const byBytes = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    maxResponseBytes: 20,
    fetchFn: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => "application/json" },
      text: async () => longBody,
    }),
  });
  await assert.rejects(
    byBytes.complete(REQUEST, CONTEXT),
    (error) => error.code === "PROVIDER_RESPONSE_TOO_LARGE",
  );

  const byChars = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    maxResponseChars: 5,
    fetchFn: async () => jsonResponse(chatBody("123456")),
  });
  await assert.rejects(
    byChars.complete(REQUEST, CONTEXT),
    (error) => error.code === "PROVIDER_RESPONSE_TOO_LARGE",
  );

  const exact = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    maxResponseChars: 5,
    fetchFn: async () => jsonResponse(chatBody("12345")),
  });
  assert.deepEqual(await exact.complete(REQUEST, CONTEXT), { text: "12345" });
});

test("rejects oversized tool arguments without truncating them (streamed and non-streamed)", async () => {
  const streamed = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    streaming: true,
    maxToolArgumentChars: 10,
    fetchFn: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => "text/event-stream" },
      body: sseStream([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"report_analysis_agent","arguments":"{\\"request\\":\\""}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"a long value here\\"}"}}]}}]}\n\n',
      ]),
    }),
  });
  await assert.rejects(
    streamed.complete(REQUEST, CONTEXT),
    (error) => error.code === "PROVIDER_RESPONSE_TOO_LARGE",
  );

  const plain = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    maxToolArgumentChars: 10,
    fetchFn: async () =>
      jsonResponse({
        choices: [
          {
            message: {
              tool_calls: [
                { function: { name: "x", arguments: JSON.stringify({ request: "a long value" }) } },
              ],
            },
          },
        ],
      }),
  });
  await assert.rejects(
    plain.complete(REQUEST, CONTEXT),
    (error) => error.code === "PROVIDER_RESPONSE_TOO_LARGE",
  );
});

test("propagates caller cancellation through a pending stream", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    streaming: true,
    fetchFn: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => "text/event-stream" },
      body: new ReadableStream({
        start() {},
        cancel() {
          cancelled = true;
        },
      }),
    }),
  });
  const pending = provider.complete(REQUEST, { ...CONTEXT, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => error.name === "AbortError");
  assert.equal(cancelled, true);
});

test("stream readers are released (stream unlocked) after success, overflow, and interruption", async () => {
  const encoder = new TextEncoder();
  const tracked = (chunks, { errorAfter = false } = {}) => {
    let index = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (index < chunks.length) {
          controller.enqueue(encoder.encode(chunks[index]));
          index += 1;
        } else if (errorAfter) {
          controller.error(new Error("upstream broke"));
        } else {
          controller.close();
        }
      },
    });
    return stream;
  };
  const streamResponse = (stream) => ({
    status: 200,
    ok: true,
    headers: { get: () => "text/event-stream" },
    body: stream,
  });
  const sse = (content) => `data: {"choices":[{"delta":{"content":"${content}"}}]}\n\n`;

  // Successful streaming read.
  const okStream = tracked([sse("fine"), "data: [DONE]\n\n"]);
  const okProvider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1", model: "m1", streaming: true,
    fetchFn: async () => streamResponse(okStream),
  });
  assert.deepEqual(await okProvider.complete(REQUEST, CONTEXT), { text: "fine" });
  assert.equal(okStream.locked, false);

  // Oversized streamed response overflow.
  const bigStream = tracked([sse("this content is far too large")]);
  const bigProvider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1", model: "m1", streaming: true,
    maxResponseChars: 4,
    fetchFn: async () => streamResponse(bigStream),
  });
  await assert.rejects(
    bigProvider.complete(REQUEST, CONTEXT),
    (error) => error.code === "PROVIDER_RESPONSE_TOO_LARGE",
  );
  assert.equal(bigStream.locked, false);

  // Interrupted stream (underlying source errors mid-read).
  const badStream = tracked([sse("partial")], { errorAfter: true });
  const badProvider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1", model: "m1", streaming: true,
    fetchFn: async () => streamResponse(badStream),
  });
  await assert.rejects(badProvider.complete(REQUEST, CONTEXT), (error) => {
    assert.equal(error.code, "PROVIDER_UNAVAILABLE");
    assert.equal(error.outcome, "unknown");
    return true;
  });
  assert.equal(badStream.locked, false);

  // Successful non-streaming body read.
  const jsonStream = tracked([JSON.stringify(chatBody("non-streamed"))]);
  const jsonProvider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1", model: "m1",
    fetchFn: async () => ({
      status: 200, ok: true,
      headers: { get: () => "application/json" },
      body: jsonStream,
    }),
  });
  assert.deepEqual(await jsonProvider.complete(REQUEST, CONTEXT), { text: "non-streamed" });
  assert.equal(jsonStream.locked, false);

  // Oversized non-streaming body read.
  const hugeStream = tracked([JSON.stringify(chatBody("x".repeat(100)))]);
  const hugeProvider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1", model: "m1",
    maxResponseBytes: 32,
    fetchFn: async () => ({
      status: 200, ok: true,
      headers: { get: () => "application/json" },
      body: hugeStream,
    }),
  });
  await assert.rejects(
    hugeProvider.complete(REQUEST, CONTEXT),
    (error) => error.code === "PROVIDER_RESPONSE_TOO_LARGE",
  );
  assert.equal(hugeStream.locked, false);
});

test("reader is released after caller cancellation of a pending stream", async () => {
  const controller = new AbortController();
  const stream = new ReadableStream({ start() {} });
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    streaming: true,
    fetchFn: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => "text/event-stream" },
      body: stream,
    }),
  });
  const pending = provider.complete(REQUEST, { ...CONTEXT, signal: controller.signal });
  // Let the provider reach its pending read before aborting.
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  await assert.rejects(pending, (error) => error.name === "AbortError");
  assert.equal(stream.locked, false);
});

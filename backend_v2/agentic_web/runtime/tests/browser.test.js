// Phase 4.1 browser-runtime tests. A real browser binary is not available
// in this environment, so these tests exercise the browser entry point and
// browser APIs (fetch, AbortSignal, streams, Web Crypto) under Node's
// browser-compatible globals, plus static scans proving the runtime source
// has no Node-only dependencies. End-to-end execution chains publication
// loading (real Phase 3 artifacts) into the OpenAI-compatible provider.

import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { loadPublication } from "../src/publication.js";
import { createRuntime } from "../src/executor.js";
import { createDeterministicTestProvider } from "../src/provider.js";
import { createOpenAiCompatibleProvider } from "../src/openai-compatible.js";
import {
  validSpecialistOutput,
  vyraPublicationObject,
} from "./helpers.js";
import * as browserEntry from "../src/browser.js";

const QUESTION = "What does HbA1c mean?";
const REPORT = "Haemoglobin A1c: 42 mmol/mol";
const ORIGINAL = `${QUESTION}\n\nREPORT TEXT\n${REPORT}`;

test("browser entry point exposes the public API", () => {
  for (const name of [
    "loadPublication",
    "createRuntime",
    "createOpenAiCompatibleProvider",
    "createWebLlmProvider",
    "createDeterministicTestProvider",
    "createSessionCredentialStore",
    "DelegationError",
  ]) {
    assert.equal(typeof browserEntry[name], "function", name);
  }
});

test("runtime source contains no Node-only references", () => {
  const srcDir = fileURLToPath(new URL("../src/", import.meta.url));
  for (const file of readdirSync(srcDir)) {
    if (!file.endsWith(".js")) continue;
    const source = readFileSync(new URL(file, `file://${srcDir}`), "utf8");
    assert.ok(!source.includes("node:"), file);
    assert.ok(!/\bprocess\./.test(source), file);
    assert.ok(!/\bBuffer\b/.test(source), file);
    assert.ok(!source.includes("__dirname"), file);
  }
});

function jsonChatResponse(body, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => "application/json" },
  };
}

test("end-to-end in a browser-like stack: real publication + OpenAI-compatible delegation", async () => {
  const publicationDir = fileURLToPath(new URL("../../public/", import.meta.url));
  const artifactRequests = [];
  const chatRequests = [];
  const fetchFn = async (url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/chat/completions")) {
      chatRequests.push({ url: String(url), init });
      const body = JSON.parse(init.body);
      const isSpecialist = body.messages[0].content.includes("report analysis specialist");
      if (isSpecialist) {
        return jsonChatResponse({
          choices: [{ message: { content: JSON.stringify(validSpecialistOutput()) } }],
        });
      }
      const hasToolResult = body.messages.some((m) => String(m.content).includes("Specialist result"));
      if (hasToolResult) {
        return jsonChatResponse({
          choices: [{ message: { content: "Final answer from the specialist result." } }],
        });
      }
      return jsonChatResponse({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  function: {
                    name: "report_analysis_agent",
                    arguments: JSON.stringify({ request: ORIGINAL }),
                  },
                },
              ],
            },
          },
        ],
      });
    }
    artifactRequests.push({ url: String(url), init });
    const file = parsed.pathname.split("/").pop();
    const text = readFileSync(`${publicationDir}${file}`, "utf8");
    return {
      status: 200,
      ok: true,
      text: async () => text,
      headers: { get: () => "application/json" },
    };
  };

  const publication = await loadPublication({
    baseUrl: "https://caller.example/agents/",
    fetchFn,
  });
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller-router.example/v1",
    model: "caller-model",
    apiKey: "browser-key",
    callerSelectedRouter: true,
    fetchFn,
  });
  const runtime = createRuntime({ publication, provider });
  const result = await runtime.createSession().execute({ request: ORIGINAL });

  assert.equal(result.output.text, "Final answer from the specialist result.");
  assert.equal(result.delegated, true);
  assert.deepEqual(result.executedAgents, ["vyra_front_agent", "report_analysis_agent"]);
  assert.equal(chatRequests.length, 3);
  assert.ok(chatRequests.every((r) => r.url.startsWith("https://caller-router.example/v1")));
  assert.ok(chatRequests.every((r) => r.init.headers.Authorization === "Bearer browser-key"));
  // Publication fetches never carried the inference credential.
  assert.ok(artifactRequests.length >= 2);
  assert.ok(
    artifactRequests.every((r) => !JSON.stringify(r.init.headers ?? {}).includes("browser-key")),
  );
});

test("bounded conversation history reaches the front agent only, never the specialist", async () => {
  const seenHistoryLengths = [];
  const provider = createDeterministicTestProvider((request) => {
    seenHistoryLengths.push([request.stage, request.history?.length ?? null]);
    if (request.agent.name === "report_analysis_agent") {
      assert.equal(request.history, undefined);
      return validSpecialistOutput();
    }
    if (request.stage === "front_agent_final") return "final";
    if (request.input.request === ORIGINAL) {
      return { delegation: { agent: "report_analysis_agent", input: { request: ORIGINAL } } };
    }
    return `answer-${seenHistoryLengths.length}`;
  });
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    policy: { maxHistoryEntries: 2, maxSteps: 100 },
  });
  const session = runtime.createSession();
  await session.execute({ request: "first question" });
  await session.execute({ request: ORIGINAL });
  await session.execute({ request: "third question" });
  const last = await session.execute({ request: "fourth question" });

  assert.equal(last.historyEntries, 2);
  assert.equal(session.getState().historyEntries, 2);
  // History lengths seen by front invocations never exceed the bound,
  // and the specialist invocation in between carried no history.
  assert.ok(seenHistoryLengths.every(([stage, len]) => stage === "specialist" || len === null || len <= 2));
  assert.ok(seenHistoryLengths.some(([stage, len]) => stage === "front_agent" && len === 2));
});

test("bounded concurrency: one in-flight execution per session by default", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const provider = {
    id: "gated",
    complete: async () => {
      await gate;
      return "done";
    },
  };
  const runtime = createRuntime({ publication: vyraPublicationObject(), provider });
  const first = runtime.createSession();
  const second = runtime.createSession();

  const pending = first.execute({ request: "one" });
  await assert.rejects(
    first.execute({ request: "two" }),
    (error) => error.code === "EXECUTION_CONCURRENCY_LIMIT" && error.outcome === "failed",
  );
  // A different session is independent and may run concurrently.
  const otherPending = second.execute({ request: "other" });
  release();
  assert.equal((await pending).output.text, "done");
  assert.equal((await otherPending).output.text, "done");
  assert.equal(first.getState().activeExecutions, 0);
});

test("total elapsed bound covers all stages and propagates cancellation to the specialist", async () => {
  const provider = {
    id: "hanging-specialist",
    complete: (request, context) => {
      if (request.agent.name === "report_analysis_agent") {
        return new Promise((_resolve, reject) => {
          context.signal.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      }
      return Promise.resolve({
        delegation: { agent: "report_analysis_agent", input: { request: ORIGINAL } },
      });
    },
  };
  const runtime = createRuntime({
    publication: vyraPublicationObject(),
    provider,
    policy: { timeoutMs: 5000, maxExecutionMs: 30 },
  });
  await assert.rejects(
    runtime.createSession().execute({ request: ORIGINAL }),
    (error) => error.code === "EXECUTION_TIMEOUT" && error.outcome === "timeout",
  );
});

test("unknown inference outcomes surface as outcome=unknown and are never retried", async () => {
  let attempts = 0;
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "m1",
    callerSelectedRouter: true,
    fetchFn: async () => {
      attempts += 1;
      throw new TypeError("connection dropped");
    },
  });
  const runtime = createRuntime({ publication: vyraPublicationObject(), provider });
  await assert.rejects(
    runtime.createSession().execute({ request: "hello" }),
    (error) => {
      assert.equal(error.code, "PROVIDER_UNAVAILABLE");
      assert.equal(error.outcome, "unknown");
      return true;
    },
  );
  assert.equal(attempts, 1);
});

test("caller-selected router takes precedence over a peer publication's router hints", async () => {
  const publication = vyraPublicationObject();
  publication.router = { base_url: "https://peer.example/v1", mock: false };
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://caller.example/v1",
    model: "caller-model",
    callerSelectedRouter: true,
    fetchFn: async (url) => {
      assert.ok(String(url).startsWith("https://caller.example/v1"));
      return jsonChatResponse({ choices: [{ message: { content: "peer inherited caller router" } }] });
    },
  });
  const runtime = createRuntime({ publication, provider });
  const result = await runtime.createSession().execute({ request: "hello" });
  assert.equal(result.output.text, "peer inherited caller router");
  assert.equal(result.outcome, "succeeded");
});

test("browser example resolves the publication to the real public artifacts and streams", () => {
  const exampleUrl = new URL("../examples/browser.html", import.meta.url);
  const html = readFileSync(exampleUrl, "utf8");
  const value = html.match(/id="publicationBase" value="([^"]+)"/)?.[1];
  assert.ok(value, "publicationBase input exists");
  // The example is served from agentic_web/runtime/examples/, so the
  // documented static root (agentic_web/) must resolve to /public/.
  const resolved = new URL(value, "https://static.example/runtime/examples/browser.html");
  assert.equal(resolved.pathname, "/public/");
  assert.equal(
    new URL("agent-manifest.json", resolved).pathname,
    "/public/agent-manifest.json",
  );
  // Streaming is requested explicitly and the final result replaces
  // (assigns) the streamed text rather than appending to it twice.
  assert.ok(html.includes("streaming: true"), "example requests streaming");
  assert.ok(html.includes("output.textContent = result.output.text"), "final assignment");
  assert.ok(!html.includes("output.textContent += delta"), "no streamed append duplication");
});

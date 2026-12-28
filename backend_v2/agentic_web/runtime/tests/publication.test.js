// Publication loading tests: manifest/network/links fetching, HTTP and JSON
// failures, missing artifacts, and network-identity checks.

import assert from "node:assert/strict";
import test from "node:test";

import { loadPublication } from "../src/publication.js";
import {
  BASE_URL,
  fakeFetch,
  validLinks,
  validManifest,
  validNetwork,
  validPublicationRoutes,
} from "./helpers.js";

test("loads a complete valid publication and resolves relative URLs", async () => {
  const publication = await loadPublication({
    baseUrl: BASE_URL,
    fetchFn: fakeFetch(validPublicationRoutes()),
  });
  assert.equal(publication.networkName, "test_network");
  assert.equal(publication.frontMan, "front_agent");
  assert.equal(
    publication.networkUrl,
    "https://publication.example/vyra/test_network.network.json",
  );
  assert.equal(publication.router.base_url, "browser://webllm");
  assert.deepEqual(publication.links, validLinks());
});

test("accepts a baseUrl without a trailing slash and a bare manifestUrl", async () => {
  const fetchFn = fakeFetch(validPublicationRoutes());
  const byBase = await loadPublication({
    baseUrl: "https://publication.example/vyra",
    fetchFn,
  });
  assert.equal(byBase.networkName, "test_network");
  const byManifest = await loadPublication({
    manifestUrl: "https://publication.example/vyra/agent-manifest.json",
    fetchFn,
  });
  assert.equal(byManifest.networkName, "test_network");
});

test("rejects HTTP errors for the manifest and the network", async () => {
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch({
        "/vyra/agent-manifest.json": { status: 500, rawBody: "boom" },
      }),
    }),
    (error) => error.code === "PUBLICATION_HTTP_ERROR" && error.status === 500,
  );
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(
        validPublicationRoutes({
          "/vyra/test_network.network.json": { status: 503, rawBody: "down" },
        }),
      ),
    }),
    (error) => error.code === "PUBLICATION_HTTP_ERROR" && error.status === 503,
  );
});

test("rejects malformed JSON in manifest and network", async () => {
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch({
        "/vyra/agent-manifest.json": { rawBody: "{not json" },
      }),
    }),
    (error) => error.code === "PUBLICATION_INVALID_JSON",
  );
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(
        validPublicationRoutes({
          "/vyra/test_network.network.json": { rawBody: "[]" },
        }),
      ),
    }),
    // Valid JSON but not a network object: validation, not a crash.
    (error) => error.code === "NETWORK_INVALID",
  );
});

test("rejects a missing manifest or missing network file (no fallback)", async () => {
  await assert.rejects(
    loadPublication({ baseUrl: BASE_URL, fetchFn: fakeFetch({}) }),
    (error) => error.code === "PUBLICATION_HTTP_ERROR" && error.status === 404,
  );
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch({
        "/vyra/agent-manifest.json": { body: validManifest() },
      }),
    }),
    (error) => error.code === "PUBLICATION_HTTP_ERROR" && error.status === 404,
  );
});

test("rejects incorrect network identity against the manifest", async () => {
  const wrongFront = validManifest();
  wrongFront.networks[0].front_man = "specialist_agent";
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(
        validPublicationRoutes({ "/vyra/agent-manifest.json": { body: wrongFront } }),
      ),
    }),
    (error) => error.code === "NETWORK_INVALID",
  );

  const namedNetwork = validNetwork();
  namedNetwork.name = "some_other_network";
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(
        validPublicationRoutes({
          "/vyra/test_network.network.json": { body: namedNetwork },
        }),
      ),
    }),
    (error) => error.code === "NETWORK_INVALID",
  );

  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(validPublicationRoutes()),
      networkName: "does_not_exist",
    }),
    (error) => error.code === "PUBLICATION_NETWORK_NOT_FOUND",
  );
});

test("rejects a mock router declaration instead of falling back to mock", async () => {
  const manifest = validManifest();
  manifest.llm_router.mock = true;
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(
        validPublicationRoutes({ "/vyra/agent-manifest.json": { body: manifest } }),
      ),
    }),
    (error) => error.code === "PUBLICATION_MOCK_ROUTER",
  );
});

test("requires links.json by default and validates its contents", async () => {
  const routes = validPublicationRoutes();
  delete routes["/vyra/links.json"];
  await assert.rejects(
    loadPublication({ baseUrl: BASE_URL, fetchFn: fakeFetch(routes) }),
    (error) => error.code === "PUBLICATION_HTTP_ERROR" && error.status === 404,
  );

  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(
        validPublicationRoutes({
          "/vyra/links.json": { body: { version: 2, networks: { test_network: {} } } },
        }),
      ),
    }),
    (error) => error.code === "PUBLICATION_INVALID",
  );

  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(
        validPublicationRoutes({
          "/vyra/links.json": { body: { version: 1, networks: { other: {} } } },
        }),
      ),
    }),
    (error) => error.code === "PUBLICATION_INVALID",
  );
});

test("linksMode optional tolerates a missing links file only without linking metadata", async () => {
  const manifest = validManifest();
  delete manifest.linking;
  const routes = validPublicationRoutes({
    "/vyra/agent-manifest.json": { body: manifest },
  });
  delete routes["/vyra/links.json"];
  const publication = await loadPublication({
    baseUrl: BASE_URL,
    fetchFn: fakeFetch(routes),
    linksMode: "optional",
  });
  assert.equal(publication.links, null);
});

test("ambiguous multi-network manifests require an explicit selection", async () => {
  const manifest = validManifest();
  manifest.networks.push({
    name: "second_network",
    front_man: "front_agent",
    hocon: "./test_network.network.json",
  });
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(
        validPublicationRoutes({ "/vyra/agent-manifest.json": { body: manifest } }),
      ),
    }),
    (error) => error.code === "PUBLICATION_INVALID",
  );
});

test("non-http(s) network references are rejected", async () => {
  const manifest = validManifest();
  manifest.networks[0].hocon = "javascript:alert(1)";
  await assert.rejects(
    loadPublication({
      baseUrl: BASE_URL,
      fetchFn: fakeFetch(
        validPublicationRoutes({ "/vyra/agent-manifest.json": { body: manifest } }),
      ),
    }),
    (error) => error.code === "PUBLICATION_INVALID",
  );
});

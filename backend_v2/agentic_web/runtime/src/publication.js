// Publication loading: manifest -> selected network -> network JSON + links.
//
// The loader fetches only the artifacts named by the publication itself,
// validates HTTP status and JSON, checks network identity against the
// manifest, and runs full network validation before returning. It never
// substitutes a mock or bundled network when an artifact is missing or
// malformed: every failure raises PublicationError/NetworkValidationError.

import { PublicationError } from "./errors.js";
import { isPlainObject } from "./schema.js";
import { validateNetwork } from "./validate.js";

/**
 * @typedef {object} Publication
 * @property {object} manifest Parsed agent-manifest.json.
 * @property {object} networkEntry Selected manifest networks[] entry.
 * @property {string} networkName Selected entry name.
 * @property {string} frontMan Resolved front agent name.
 * @property {object} network Parsed, validated network definition.
 * @property {object|null} links Parsed links.json, or null when linksMode is
 *   "optional" and no links document is published.
 * @property {object|undefined} router Manifest llm_router declaration.
 * @property {string} manifestUrl Absolute URL the manifest was loaded from.
 * @property {string} networkUrl Absolute URL the network was loaded from.
 * @property {string} [linksUrl] Absolute URL links were loaded from.
 */

function publicationFail(message, code, options = {}) {
  return new PublicationError(message, code, options);
}

/**
 * Fetch one JSON artifact and parse it. HTTP errors, unreadable bodies, and
 * malformed JSON are all hard failures.
 *
 * @param {(url: string, init: object) => Promise<object>} fetchFn
 * @param {string} url Absolute URL to fetch.
 * @param {object} [options]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{body: unknown, status: number}>}
 */
async function fetchJson(fetchFn, url, options = {}) {
  let response;
  try {
    response = await fetchFn(url, {
      signal: options.signal,
      headers: { Accept: "application/json" },
      credentials: "omit",
    });
  } catch (cause) {
    throw publicationFail(
      `Failed to fetch publication artifact at ${url}.`,
      "PUBLICATION_FETCH_FAILED",
      { cause, url },
    );
  }
  if (response === null || typeof response !== "object") {
    throw publicationFail(
      `Fetch for publication artifact at ${url} returned no response.`,
      "PUBLICATION_FETCH_FAILED",
      { url },
    );
  }
  const status = typeof response.status === "number" ? response.status : 0;
  const ok = typeof response.ok === "boolean" ? response.ok : status >= 200 && status < 300;
  if (!ok) {
    throw publicationFail(
      `Publication artifact at ${url} returned HTTP ${status}.`,
      "PUBLICATION_HTTP_ERROR",
      { status, url },
    );
  }

  let text;
  if (typeof response.text === "function") {
    try {
      text = await response.text();
    } catch (cause) {
      throw publicationFail(
        `Failed to read publication artifact at ${url}.`,
        "PUBLICATION_FETCH_FAILED",
        { cause, url },
      );
    }
  } else if (typeof response.json === "function") {
    try {
      return { body: await response.json(), status };
    } catch (cause) {
      throw publicationFail(
        `Publication artifact at ${url} is not valid JSON.`,
        "PUBLICATION_INVALID_JSON",
        { cause, url },
      );
    }
  } else {
    throw publicationFail(
      `Fetch response for ${url} provides neither text nor JSON content.`,
      "PUBLICATION_FETCH_FAILED",
      { url },
    );
  }

  try {
    return { body: JSON.parse(text), status };
  } catch (cause) {
    throw publicationFail(
      `Publication artifact at ${url} is not valid JSON.`,
      "PUBLICATION_INVALID_JSON",
      { cause, url },
    );
  }
}

function resolveUrl(documentUrl, reference, artifactLabel) {
  let resolved;
  try {
    resolved = new URL(reference, documentUrl);
  } catch (cause) {
    throw publicationFail(
      `Publication ${artifactLabel} reference "${reference}" cannot be resolved.`,
      "PUBLICATION_INVALID",
      { cause },
    );
  }
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    throw publicationFail(
      `Publication ${artifactLabel} reference must use http(s).`,
      "PUBLICATION_INVALID",
      {},
    );
  }
  return resolved.href;
}

/**
 * Validate the manifest envelope and select one network entry.
 *
 * @param {unknown} manifest
 * @param {string|undefined} networkName
 * @returns {object} The selected networks[] entry.
 */
function selectNetworkEntry(manifest, networkName) {
  if (!isPlainObject(manifest)) {
    throw publicationFail("Agent manifest must be a JSON object.", "PUBLICATION_INVALID");
  }
  const networks = manifest.networks;
  if (!Array.isArray(networks) || networks.length === 0) {
    throw publicationFail(
      "Agent manifest must declare at least one network.",
      "PUBLICATION_INVALID",
    );
  }
  const seen = new Set();
  networks.forEach((entry, index) => {
    const label = `networks[${index}]`;
    if (!isPlainObject(entry)) {
      throw publicationFail(`Manifest ${label} must be an object.`, "PUBLICATION_INVALID");
    }
    if (typeof entry.name !== "string" || entry.name.trim() === "") {
      throw publicationFail(
        `Manifest ${label} must declare a non-empty name.`,
        "PUBLICATION_INVALID",
      );
    }
    if (seen.has(entry.name)) {
      throw publicationFail(
        `Manifest declares duplicate network name "${entry.name}".`,
        "PUBLICATION_INVALID",
      );
    }
    seen.add(entry.name);
    if (typeof entry.front_man !== "string" || entry.front_man.trim() === "") {
      throw publicationFail(
        `Manifest ${label} must declare a non-empty front_man.`,
        "PUBLICATION_INVALID",
      );
    }
    if (typeof entry.hocon !== "string" || entry.hocon.trim() === "") {
      throw publicationFail(
        `Manifest ${label} must declare a non-empty hocon URL.`,
        "PUBLICATION_INVALID",
      );
    }
  });

  // Router declaration: a mock router is never an acceptable production
  // publication for this runtime; there is no silent mock fallback.
  const router = manifest.llm_router;
  if (router !== undefined) {
    if (!isPlainObject(router)) {
      throw publicationFail("Manifest llm_router must be an object.", "PUBLICATION_INVALID");
    }
    if (router.mock === true) {
      throw publicationFail(
        "Manifest declares a mock llm_router; refusing to use it.",
        "PUBLICATION_MOCK_ROUTER",
      );
    }
    if (
      router.base_url !== undefined &&
      (typeof router.base_url !== "string" || router.base_url.trim() === "")
    ) {
      throw publicationFail(
        "Manifest llm_router.base_url must be a non-empty string.",
        "PUBLICATION_INVALID",
      );
    }
  }

  if (networkName !== undefined) {
    const selected = networks.find((entry) => entry.name === networkName);
    if (selected === undefined) {
      throw publicationFail(
        `Manifest does not declare network "${networkName}".`,
        "PUBLICATION_NETWORK_NOT_FOUND",
      );
    }
    return selected;
  }
  if (networks.length === 1) return networks[0];
  throw publicationFail(
    "Manifest declares multiple networks; pass networkName to select one.",
    "PUBLICATION_INVALID",
  );
}

/**
 * Validate links.json metadata against the selected network.
 *
 * @param {unknown} links
 * @param {string} networkName
 */
function validateLinks(links, networkName) {
  if (!isPlainObject(links)) {
    throw publicationFail("links.json must be a JSON object.", "PUBLICATION_INVALID");
  }
  if (links.version !== undefined && links.version !== 1) {
    throw publicationFail(
      `Unsupported links.json version: ${String(links.version)}.`,
      "PUBLICATION_INVALID",
    );
  }
  if (links.networks !== undefined) {
    if (!isPlainObject(links.networks)) {
      throw publicationFail(
        "links.json networks must be an object.",
        "PUBLICATION_INVALID",
      );
    }
    if (!(networkName in links.networks)) {
      throw publicationFail(
        `links.json does not contain the selected network "${networkName}".`,
        "PUBLICATION_INVALID",
      );
    }
  }
}

/**
 * Load and validate a complete publication.
 *
 * Exactly one of `manifestUrl` or `baseUrl` selects the manifest location.
 * `baseUrl` is treated as the publication directory: a missing trailing
 * slash is added, then `agent-manifest.json` is resolved against it. The
 * network JSON URL is taken from the selected manifest entry's `hocon`
 * field and resolved against the manifest URL, so relative publication
 * layouts work unchanged on any static host.
 *
 * @param {object} options
 * @param {string} [options.manifestUrl] Full URL of agent-manifest.json.
 * @param {string} [options.baseUrl] Publication directory URL or path prefix.
 * @param {Function} [options.fetchFn] Fetch implementation (defaults to global fetch).
 * @param {string} [options.networkName] Network to select when the manifest
 *   declares more than one (or to assert the single entry).
 * @param {"required"|"optional"} [options.linksMode] Whether links.json is
 *   required next to the manifest. Default "required".
 * @param {AbortSignal} [options.signal] Caller cancellation signal.
 * @returns {Promise<Publication>}
 */
export async function loadPublication(options = {}) {
  const {
    manifestUrl,
    baseUrl,
    networkName,
    linksMode = "required",
    signal,
  } = options;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw publicationFail(
      "No fetch implementation available; pass fetchFn.",
      "PUBLICATION_INVALID",
    );
  }
  if (linksMode !== "required" && linksMode !== "optional") {
    throw publicationFail(
      'linksMode must be "required" or "optional".',
      "PUBLICATION_INVALID",
    );
  }
  if ((manifestUrl === undefined) === (baseUrl === undefined)) {
    throw publicationFail(
      "Pass exactly one of manifestUrl or baseUrl.",
      "PUBLICATION_INVALID",
    );
  }
  if (signal?.aborted) {
    throw publicationFail(
      "Publication loading was cancelled by the caller.",
      "PUBLICATION_CANCELLED",
    );
  }

  let resolvedManifestUrl;
  if (manifestUrl !== undefined) {
    if (typeof manifestUrl !== "string" || manifestUrl.trim() === "") {
      throw publicationFail("manifestUrl must be a non-empty string.", "PUBLICATION_INVALID");
    }
    resolvedManifestUrl = resolveUrl("http://publication.invalid/", manifestUrl, "manifest")
      .replace("http://publication.invalid", "");
    // resolveUrl above only enforced the scheme for absolute input; relative
    // manifest URLs need a document base, which Node lacks. Resolve against
    // the global location when available, otherwise require absolute http(s).
    if (!/^https?:\/\//i.test(manifestUrl)) {
      const base = globalThis.location?.href;
      if (typeof base !== "string") {
        throw publicationFail(
          "A relative manifestUrl requires a document base; pass an absolute URL or baseUrl resolved by the caller.",
          "PUBLICATION_INVALID",
        );
      }
      resolvedManifestUrl = new URL(manifestUrl, base).href;
    }
  } else {
    if (typeof baseUrl !== "string" || baseUrl.trim() === "") {
      throw publicationFail("baseUrl must be a non-empty string.", "PUBLICATION_INVALID");
    }
    const directory = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    if (/^https?:\/\//i.test(directory)) {
      resolvedManifestUrl = new URL("agent-manifest.json", directory).href;
    } else {
      const base = globalThis.location?.href;
      if (typeof base !== "string") {
        throw publicationFail(
          "A relative baseUrl requires a document base; pass an absolute URL.",
          "PUBLICATION_INVALID",
        );
      }
      resolvedManifestUrl = new URL("agent-manifest.json", new URL(directory, base).href).href;
    }
  }

  const { body: manifest } = await fetchJson(fetchFn, resolvedManifestUrl, { signal });
  const entry = selectNetworkEntry(manifest, networkName);
  const networkUrl = resolveUrl(resolvedManifestUrl, entry.hocon.trim(), "network");

  const { body: network } = await fetchJson(fetchFn, networkUrl, { signal });
  const validated = validateNetwork(network, {
    expectedName: entry.name,
    expectedFrontMan: entry.front_man,
  });

  let links = null;
  let linksUrl;
  if (linksMode === "required" || manifest.linking !== undefined) {
    linksUrl = resolveUrl(resolvedManifestUrl, "links.json", "links");
    if (linksMode === "optional") {
      // Optional mode still loads links when the manifest declares linking;
      // a 404 then means the declared metadata is missing, which is an error.
      // Only an explicit 404 with no linking declaration is tolerated below
      // when linksMode is "optional" and linking is absent.
      try {
        links = (await fetchJson(fetchFn, linksUrl, { signal })).body;
      } catch (error) {
        if (error?.code === "PUBLICATION_HTTP_ERROR" && error?.status === 404 && manifest.linking === undefined) {
          links = null;
        } else {
          throw error;
        }
      }
    } else {
      links = (await fetchJson(fetchFn, linksUrl, { signal })).body;
    }
    if (links !== null) {
      validateLinks(links, entry.name);
    }
  }

  return Object.freeze({
    manifest,
    networkEntry: entry,
    networkName: entry.name,
    frontMan: validated.frontMan,
    network,
    links,
    router: isPlainObject(manifest.llm_router) ? manifest.llm_router : undefined,
    manifestUrl: resolvedManifestUrl,
    networkUrl,
    linksUrl,
  });
}

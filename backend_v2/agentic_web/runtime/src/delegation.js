// Controlled multi-agent delegation (Phase 5).
//
// The front agent may ask its provider to delegate by returning a delegation
// request instead of final text. The canonical provider shapes are:
//
//   { delegation: { agent: "<declared-agent>", input: { request: "..." } } }
//   { delegate:   { agent: "...", input: { ... } } }
//   { toolCall:   { name: "...", input: { ... } } }   // input|arguments|args
//   { type: "delegation", agent: "...", input: { ... } }
//
// A JSON string (or `{ text }` JSON string) encoding one of those shapes is
// also recognized. The executor — never the provider — decides whether the
// request is authorized, preserves the exact supplied report text, invokes
// the specialist through the same provider boundary, and validates the
// structured specialist result before the front agent may use it.
//
// Only the front agent may delegate, only to agents named in its declared
// `tools` list, and only once per execution (delegation depth 1). The
// specialist is terminal: a delegation request from any other agent, or a
// second delegation from the front agent after a specialist result, is
// rejected as recursive/depth-exceeded.

import { DelegationError } from "./errors.js";
import { isPlainObject } from "./schema.js";

/** Agent name whose structured output contract is the canonical VYRA schema. */
export const REPORT_ANALYSIS_AGENT = "report_analysis_agent";

/** Exact safety_note required by the canonical specialist-output schema. */
export const SPECIALIST_SAFETY_NOTE =
  "Educational and informational extraction of supplied text only. " +
  "This is not a medical diagnosis, clinical interpretation, or treatment recommendation.";

const SPECIALIST_OUTPUT_FIELDS = [
  "summary",
  "findings",
  "terminology_explanations",
  "uncertainties",
  "safety_note",
];
const FINDING_FIELDS = ["label", "value", "unit", "explanation", "source_excerpt"];
const TERMINOLOGY_FIELDS = ["term", "explanation"];

/** Canonical specialist output contract (mirrors `vyra_schemas.json`). */
export const SPECIALIST_OUTPUT_SCHEMA = Object.freeze({
  type: "object",
  required: Object.freeze([...SPECIALIST_OUTPUT_FIELDS]),
  additionalProperties: false,
  properties: Object.freeze({
    summary: Object.freeze({ type: "string" }),
    findings: Object.freeze({
      type: "array",
      items: Object.freeze({
        type: "object",
        required: Object.freeze([...FINDING_FIELDS]),
        additionalProperties: false,
      }),
    }),
    terminology_explanations: Object.freeze({
      type: "array",
      items: Object.freeze({
        type: "object",
        required: Object.freeze([...TERMINOLOGY_FIELDS]),
        additionalProperties: false,
      }),
    }),
    uncertainties: Object.freeze({ type: "array", items: Object.freeze({ type: "string" }) }),
    safety_note: Object.freeze({ type: "string" }),
  }),
});

function invalidDelegation(message, options = {}) {
  return new DelegationError(message, "DELEGATION_INVALID_INPUT", options);
}

function invalidSpecialistOutput(message, field) {
  return new DelegationError(message, "SPECIALIST_OUTPUT_INVALID", {
    ...(field === undefined ? {} : { field }),
  });
}

function exactKeys(value, expected, label, field) {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, i) => key !== wanted[i])) {
    throw invalidSpecialistOutput(
      `${label} must contain exactly the fields: ${wanted.join(", ")}.`,
      field,
    );
  }
}

function requireStringItems(value, fields, label, field) {
  if (!Array.isArray(value)) {
    throw invalidSpecialistOutput(`${label} must be an array.`, field);
  }
  value.forEach((item, index) => {
    if (!isPlainObject(item)) {
      throw invalidSpecialistOutput(`${label}[${index}] must be an object.`, field);
    }
    exactKeys(item, fields, `${label}[${index}]`, field);
    for (const name of fields) {
      if (typeof item[name] !== "string") {
        throw invalidSpecialistOutput(
          `${label}[${index}].${name} must be a string.`,
          field,
        );
      }
    }
  });
}

/**
 * Validate a structured specialist result against the canonical schema.
 * Error messages name fields only, never values.
 *
 * @param {unknown} value Parsed specialist output.
 * @returns {object} The validated value (not copied).
 */
export function validateSpecialistOutput(value) {
  if (!isPlainObject(value)) {
    throw invalidSpecialistOutput("Specialist output must be a JSON object.");
  }
  exactKeys(value, SPECIALIST_OUTPUT_FIELDS, "Specialist output", "specialist_output");
  if (typeof value.summary !== "string") {
    throw invalidSpecialistOutput("Specialist output summary must be a string.", "summary");
  }
  requireStringItems(value.findings, FINDING_FIELDS, "Specialist findings", "findings");
  requireStringItems(
    value.terminology_explanations,
    TERMINOLOGY_FIELDS,
    "Specialist terminology_explanations",
    "terminology_explanations",
  );
  if (
    !Array.isArray(value.uncertainties) ||
    value.uncertainties.some((entry) => typeof entry !== "string")
  ) {
    throw invalidSpecialistOutput(
      "Specialist uncertainties must be an array of strings.",
      "uncertainties",
    );
  }
  if (value.safety_note !== SPECIALIST_SAFETY_NOTE) {
    throw invalidSpecialistOutput(
      "Specialist safety_note does not match the required safety note.",
      "safety_note",
    );
  }
  return value;
}

function deepFreezeClone(value) {
  const clone = JSON.parse(JSON.stringify(value));
  const freeze = (entry) => {
    if (entry !== null && typeof entry === "object") {
      for (const nested of Object.values(entry)) freeze(nested);
      Object.freeze(entry);
    }
    return entry;
  };
  return freeze(clone);
}

/**
 * Normalize a raw specialist provider result to a validated structured object.
 *
 * Accepted forms: a plain object, a JSON string, or `{ text }` holding JSON.
 * For the canonical `report_analysis_agent` the full schema in
 * {@link validateSpecialistOutput} is enforced; for any other delegated
 * agent the result must still be a structured JSON object.
 *
 * @param {unknown} raw
 * @param {string} agentName
 * @returns {object} Deep-frozen validated specialist output.
 */
export function normalizeSpecialistOutput(raw, agentName) {
  let value = raw;
  if (typeof raw === "string" || (isPlainObject(raw) && typeof raw.text === "string")) {
    const text = typeof raw === "string" ? raw : raw.text;
    try {
      value = JSON.parse(text);
    } catch (cause) {
      throw new DelegationError(
        "Specialist returned malformed structured output.",
        "SPECIALIST_OUTPUT_INVALID",
        { cause, agent: agentName },
      );
    }
  }
  if (!isPlainObject(value)) {
    throw invalidSpecialistOutput("Specialist output must be a JSON object.");
  }
  const validated =
    agentName === REPORT_ANALYSIS_AGENT
      ? validateSpecialistOutput(value)
      : value;
  return deepFreezeClone(validated);
}

function delegationFromObject(candidate) {
  if (!isPlainObject(candidate)) return null;
  const nested = candidate.delegation ?? candidate.delegate;
  if (isPlainObject(nested)) {
    return {
      agent: nested.agent ?? nested.name,
      input: nested.input ?? nested.arguments ?? nested.args,
    };
  }
  const toolCall = candidate.toolCall ?? candidate.tool_call;
  if (isPlainObject(toolCall)) {
    return {
      agent: toolCall.name ?? toolCall.agent ?? toolCall.tool,
      input: toolCall.input ?? toolCall.arguments ?? toolCall.args ?? toolCall.parameters,
    };
  }
  if (candidate.type === "delegation") {
    return {
      agent: candidate.agent ?? candidate.name,
      input: candidate.input ?? candidate.arguments ?? candidate.args,
    };
  }
  return null;
}

/**
 * Extract a delegation request from a raw provider result, if present.
 * Returns null for ordinary final-text results. A recognized delegation
 * shape with missing/mistyped parts returns an object whose `agent`/`input`
 * the executor rejects with a delegation error (never executes partially).
 *
 * @param {unknown} raw
 * @returns {{agent: unknown, input: unknown}|null}
 */
export function extractDelegationRequest(raw) {
  const fromObject = delegationFromObject(raw);
  if (fromObject !== null) return fromObject;
  const text =
    typeof raw === "string"
      ? raw
      : isPlainObject(raw) && typeof raw.text === "string"
        ? raw.text
        : null;
  if (text !== null && text.trim().startsWith("{")) {
    try {
      return delegationFromObject(JSON.parse(text));
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Extract a capability proposal from a raw provider result, if present.
 * Canonical shape: `{ capabilityCall: { id, input } }` (aliases:
 * `capability`, `siteAction` with `id`/`action`/`name` and
 * `input`/`arguments`/`args`). This is distinct from agent delegation:
 * capabilities are site actions or MCP tools resolved by the caller-side
 * capability service, never network agents. Returns null for ordinary
 * final text / delegation / specialist results.
 *
 * @param {unknown} raw
 * @returns {{id: unknown, input: unknown}|null}
 */
export function extractCapabilityCall(raw) {
  if (!isPlainObject(raw)) return null;
  const nested = raw.capabilityCall ?? raw.capability ?? raw.siteAction;
  if (isPlainObject(nested)) {
    return {
      id: nested.id ?? nested.capabilityId ?? nested.action ?? nested.name,
      input: nested.input ?? nested.arguments ?? nested.args,
    };
  }
  return null;
}

const REPORT_HEADING = /^REPORT TEXT(?:\s*:)?$/;

/**
 * Split a request text into the part before a `REPORT TEXT` heading line
 * and the report section after it. Returns null when no heading exists.
 *
 * @param {string} text
 * @returns {{preamble: string, report: string}|null}
 */
export function parseReportSection(text) {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => REPORT_HEADING.test(line.trim()));
  if (index === -1) return null;
  return {
    preamble: lines.slice(0, index).join("\n"),
    report: lines.slice(index + 1).join("\n"),
  };
}

function normalizeReportPart(report) {
  return report.replace(/^\n+/, "").replace(/\s+$/, "");
}

/**
 * Enforce exact delegation-payload preservation between the caller's
 * original front-agent request and the front agent's delegation request.
 *
 * When the original contains a `REPORT TEXT` section, the delegation must
 * contain a `REPORT TEXT` section whose content matches the supplied report
 * exactly (apart from blank lines around the section) and must quote the
 * original preamble (the user's question) exactly. Otherwise the delegation
 * must contain the original request text exactly. Summarized, rewritten,
 * omitted, or invented report text is rejected.
 *
 * @param {string} originalRequest
 * @param {string} delegationRequest
 * @param {object} [options]
 * @param {string} [options.agent] Delegation target name, for the error.
 */
export function validateDelegationExactness(originalRequest, delegationRequest, options = {}) {
  const fail = (message) => {
    throw invalidDelegation(message, {
      ...(options.agent === undefined ? {} : { agent: options.agent }),
      field: "request",
    });
  };
  if (typeof delegationRequest !== "string" || delegationRequest.trim() === "") {
    fail("Delegation request must be a non-empty string.");
  }
  const original = parseReportSection(originalRequest);
  const delegation = parseReportSection(delegationRequest);
  if (original !== null) {
    if (delegation === null) {
      fail("Delegation input is missing the required REPORT TEXT section.");
    }
    if (normalizeReportPart(delegation.report) !== normalizeReportPart(original.report)) {
      fail("Delegation input does not preserve the supplied report text exactly.");
    }
    const question = original.preamble.trim();
    if (question !== "" && !delegationRequest.includes(question)) {
      fail("Delegation input does not quote the user's question exactly.");
    }
    return;
  }
  if (!delegationRequest.includes(originalRequest)) {
    fail("Delegation input does not preserve the supplied request text exactly.");
  }
}

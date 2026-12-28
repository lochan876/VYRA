// Network definition validation for the Phase 4 browser runtime.
//
// The validator follows the official Neuro SAN network model as locked for
// MVP Profile 0.2: a network declares `tools` (agents), each agent optionally
// declares `function` (description + input parameters), `instructions`, and
// `tools` references to other agents. The front agent is the first agent with
// instructions and no class/toolbox, falling back to the first tool.
//
// Phase 4 scope: only instruction-bearing (LLM) agents are supported. Agents
// declared with `class` or `toolbox` are rejected here; executing them is
// later-phase orchestration work. Unknown top-level/agent keys are rejected
// instead of ignored, so unsupported semantics are never silently assumed.

import { NetworkValidationError } from "./errors.js";
import { isPlainObject, validateParametersSchema } from "./schema.js";

const SUPPORTED_NETWORK_KEYS = new Set(["metadata", "llm_config", "max_steps", "tools"]);
const SUPPORTED_AGENT_KEYS = new Set([
  "name",
  "description",
  "function",
  "instructions",
  "tools",
  "llm_config",
]);
const AGENT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const PLACEHOLDER_MODEL = "mock-1";
/** Hard ceiling for a network-declared step budget. */
export const MAX_NETWORK_STEPS = 1000;

function fail(message, field) {
  throw new NetworkValidationError(message, field === undefined ? {} : { field });
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string} The model name, trimmed.
 */
function readModelName(value, label) {
  if (value === undefined) return "";
  if (!isPlainObject(value)) {
    fail(`Model configuration at ${label} must be an object.`, label);
  }
  const modelName = value.model_name;
  if (modelName === undefined) return "";
  if (typeof modelName !== "string" || modelName.trim() === "") {
    fail(`Model name at ${label} must be a non-empty string.`, `${label}.model_name`);
  }
  if (modelName.trim().toLowerCase() === PLACEHOLDER_MODEL) {
    fail(
      `Model name at ${label} must not be the mock placeholder.`,
      `${label}.model_name`,
    );
  }
  return modelName.trim();
}

/**
 * Resolve the front agent using the official rule: the first agent with
 * instructions and no class/toolbox, otherwise the first declared tool.
 *
 * @param {object[]} agents
 * @returns {string} The front agent name.
 */
export function resolveFrontManName(agents) {
  const front = agents.find(
    (agent) =>
      isPlainObject(agent) &&
      typeof agent.instructions === "string" &&
      agent.instructions.trim() !== "" &&
      agent.class === undefined &&
      agent.toolbox === undefined,
  );
  if (front !== undefined) return front.name;
  return agents[0].name;
}

function assertAcyclic(agentsByName) {
  const visiting = new Set();
  const visited = new Set();
  const visit = (name, trail) => {
    if (visited.has(name)) return;
    if (visiting.has(name)) {
      fail(
        `Agent reference cycle detected: ${[...trail, name].join(" -> ")}.`,
        "tools",
      );
    }
    visiting.add(name);
    for (const target of agentsByName.get(name).tools ?? []) {
      visit(target, [...trail, name]);
    }
    visiting.delete(name);
    visited.add(name);
  };
  for (const name of agentsByName.keys()) {
    visit(name, []);
  }
}

/**
 * Validate a resolved network definition.
 *
 * @param {unknown} network Parsed network JSON.
 * @param {object} [options]
 * @param {string} [options.expectedName] Network name declared by the manifest.
 * @param {string} [options.expectedFrontMan] Front agent declared by the manifest.
 * @returns {{frontMan: string, agents: object[], agentByName: Map<string, object>, maxSteps: number, modelName: string}}
 *   Normalized view: resolved front agent, validated agents, effective
 *   network step budget, and the network-level model hint (may be "").
 */
export function validateNetwork(network, options = {}) {
  const { expectedName, expectedFrontMan } = options;

  if (!isPlainObject(network)) {
    fail("Network definition must be a JSON object.");
  }
  for (const key of Object.keys(network)) {
    if (!SUPPORTED_NETWORK_KEYS.has(key)) {
      fail(`Network definition uses unsupported top-level key "${key}".`, key);
    }
  }
  if (
    expectedName !== undefined &&
    network.name !== undefined &&
    network.name !== expectedName
  ) {
    fail("Network identity does not match the manifest entry.", "name");
  }

  if (network.metadata !== undefined && !isPlainObject(network.metadata)) {
    fail("Network metadata must be an object.", "metadata");
  }
  if (isPlainObject(network.metadata)) {
    const { description, sample_queries: sampleQueries } = network.metadata;
    if (description !== undefined && typeof description !== "string") {
      fail("Network metadata description must be a string.", "metadata.description");
    }
    if (
      sampleQueries !== undefined &&
      (!Array.isArray(sampleQueries) || sampleQueries.some((q) => typeof q !== "string"))
    ) {
      fail("Network metadata sample_queries must be an array of strings.", "metadata.sample_queries");
    }
  }

  const maxSteps = network.max_steps;
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_NETWORK_STEPS) {
    fail(
      `Network max_steps must be an integer between 1 and ${MAX_NETWORK_STEPS}.`,
      "max_steps",
    );
  }

  const networkModel = readModelName(network.llm_config, "llm_config");

  const agents = network.tools;
  if (!Array.isArray(agents) || agents.length === 0) {
    fail("Network tools must be a non-empty array of agents.", "tools");
  }

  const agentByName = new Map();
  agents.forEach((agent, index) => {
    const label = `tools[${index}]`;
    if (!isPlainObject(agent)) {
      fail(`Agent at ${label} must be an object.`, label);
    }
    for (const key of Object.keys(agent)) {
      if (key === "class" || key === "toolbox") {
        fail(
          `Agent at ${label} uses "${key}", which Phase 4 does not execute.`,
          `${label}.${key}`,
        );
      }
      if (!SUPPORTED_AGENT_KEYS.has(key)) {
        fail(`Agent at ${label} uses unsupported key "${key}".`, `${label}.${key}`);
      }
    }
    const name = agent.name;
    if (typeof name !== "string" || !AGENT_NAME_PATTERN.test(name)) {
      fail(`Agent at ${label} must declare a valid name.`, `${label}.name`);
    }
    if (agentByName.has(name)) {
      fail(`Duplicate agent name "${name}".`, `${label}.name`);
    }
    agentByName.set(name, agent);

    if (
      typeof agent.instructions !== "string" ||
      agent.instructions.trim() === ""
    ) {
      fail(`Agent "${name}" must declare non-empty instructions.`, `${label}.instructions`);
    }
    if (agent.instructions.includes("${")) {
      fail(
        `Agent "${name}" instructions contain an unresolved substitution.`,
        `${label}.instructions`,
      );
    }
    if (agent.description !== undefined && typeof agent.description !== "string") {
      fail(`Agent "${name}" description must be a string.`, `${label}.description`);
    }

    const agentModel = readModelName(agent.llm_config, `${label}.llm_config`);
    if (agentModel === "" && networkModel === "") {
      fail(
        `Agent "${name}" has no model_name (agent-level or network-level).`,
        `${label}.llm_config.model_name`,
      );
    }

    if (agent.function !== undefined) {
      if (!isPlainObject(agent.function)) {
        fail(`Agent "${name}" function must be an object.`, `${label}.function`);
      }
      if (
        typeof agent.function.description !== "string" ||
        agent.function.description.trim() === ""
      ) {
        fail(
          `Agent "${name}" function must declare a non-empty description.`,
          `${label}.function.description`,
        );
      }
      if (agent.function.parameters !== undefined) {
        validateParametersSchema(agent.function.parameters, `${label}.function.parameters`);
      }
    }

    if (agent.tools !== undefined) {
      if (
        !Array.isArray(agent.tools) ||
        agent.tools.some((target) => typeof target !== "string")
      ) {
        fail(`Agent "${name}" tools must be an array of agent names.`, `${label}.tools`);
      }
      if (new Set(agent.tools).size !== agent.tools.length) {
        fail(`Agent "${name}" tools contains duplicate references.`, `${label}.tools`);
      }
    }
  });

  // Reference resolution: every declared target must exist and must not be
  // the referencing agent itself.
  for (const agent of agents) {
    for (const target of agent.tools ?? []) {
      if (target === agent.name) {
        fail(`Agent "${agent.name}" must not reference itself.`, "tools");
      }
      if (!agentByName.has(target)) {
        fail(
          `Agent "${agent.name}" references unknown agent "${target}".`,
          "tools",
        );
      }
    }
  }
  assertAcyclic(agentByName);

  const frontMan = resolveFrontManName(agents);
  const frontAgent = agentByName.get(frontMan);
  if (!isPlainObject(frontAgent.function) || frontAgent.function.parameters === undefined) {
    fail(
      `Front agent "${frontMan}" must declare function parameters.`,
      "tools",
    );
  }
  if (expectedFrontMan !== undefined && expectedFrontMan !== frontMan) {
    fail(
      "Resolved front agent does not match the manifest front_man.",
      "tools",
    );
  }

  return { frontMan, agents, agentByName, maxSteps, modelName: networkModel };
}

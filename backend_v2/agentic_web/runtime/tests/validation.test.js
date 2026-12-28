// Network validation tests: front-agent resolution, references, cycles,
// schemas, limits, and model declarations.

import assert from "node:assert/strict";
import test from "node:test";

import { validateNetwork } from "../src/validate.js";
import { validNetwork } from "./helpers.js";

function mutated(mutator) {
  const network = validNetwork();
  mutator(network);
  return network;
}

function assertInvalid(network, pattern) {
  assert.throws(
    () => validateNetwork(network, { expectedName: "test_network" }),
    (error) =>
      error.code === "NETWORK_INVALID" &&
      (pattern === undefined || pattern.test(error.message)),
  );
}

test("accepts the valid fixture and resolves the front agent", () => {
  const result = validateNetwork(validNetwork(), {
    expectedName: "test_network",
    expectedFrontMan: "front_agent",
  });
  assert.equal(result.frontMan, "front_agent");
  assert.equal(result.maxSteps, 4);
  assert.equal(result.agentByName.size, 2);
});

test("rejects an invalid front agent (no parameters, no instructions)", () => {
  assertInvalid(
    mutated((n) => {
      delete n.tools[0].function.parameters;
    }),
    /front agent/i,
  );
  assertInvalid(
    mutated((n) => {
      delete n.tools[0].instructions;
    }),
    /instructions/i,
  );
  assertInvalid(
    mutated((n) => {
      n.tools = [];
    }),
    /tools/i,
  );
});

test("rejects invalid agent references and duplicate agents", () => {
  assertInvalid(
    mutated((n) => {
      n.tools[0].tools = ["ghost_agent"];
    }),
    /unknown agent/i,
  );
  assertInvalid(
    mutated((n) => {
      n.tools[1].name = "front_agent";
    }),
    /duplicate/i,
  );
  assertInvalid(
    mutated((n) => {
      n.tools[0].tools = ["front_agent"];
    }),
    /itself/i,
  );
  assertInvalid(
    mutated((n) => {
      n.tools[0].tools = "specialist_agent";
    }),
    /array of agent names/i,
  );
});

test("rejects reference cycles", () => {
  assertInvalid(
    mutated((n) => {
      n.tools[1].tools = ["front_agent"];
    }),
    /cycle/i,
  );
});

test("rejects invalid input schemas", () => {
  assertInvalid(
    mutated((n) => {
      n.tools[0].function.parameters = { type: "array", properties: {} };
    }),
    /type "object"/i,
  );
  assertInvalid(
    mutated((n) => {
      n.tools[0].function.parameters.properties.request = { type: "funky" };
    }),
    /supported type/i,
  );
  assertInvalid(
    mutated((n) => {
      n.tools[0].function.parameters.required = ["missing_field"];
    }),
    /undeclared property/i,
  );
  assertInvalid(
    mutated((n) => {
      n.tools[0].function.parameters.properties.request = {
        type: "string",
        $ref: "#/definitions/x",
      };
    }),
    /unsupported key/i,
  );
  assertInvalid(
    mutated((n) => {
      delete n.tools[0].function.parameters.properties;
    }),
    /properties/i,
  );
});

test("rejects invalid execution limits", () => {
  for (const bad of [0, -1, 1.5, "8", undefined, 100000]) {
    assertInvalid(
      mutated((n) => {
        n.max_steps = bad;
      }),
      /max_steps/i,
    );
  }
});

test("rejects missing or mock-placeholder models", () => {
  assertInvalid(
    mutated((n) => {
      delete n.llm_config;
    }),
    /model_name/i,
  );
  assertInvalid(
    mutated((n) => {
      n.llm_config.model_name = "mock-1";
    }),
    /mock placeholder/i,
  );
  assertInvalid(
    mutated((n) => {
      n.llm_config.model_name = "  ";
    }),
    /non-empty/i,
  );
  // An agent-level model satisfies the requirement without a network model.
  const ok = mutated((n) => {
    delete n.llm_config;
    n.tools[0].llm_config = { model_name: "agent-model" };
    n.tools[1].llm_config = { model_name: "agent-model" };
  });
  assert.equal(validateNetwork(ok).frontMan, "front_agent");
});

test("rejects unsupported agent forms and unresolved substitutions", () => {
  assertInvalid(
    mutated((n) => {
      n.tools[0].class = "SomeClass";
    }),
    /does not execute/i,
  );
  assertInvalid(
    mutated((n) => {
      n.tools[0].instructions = "Use ${secret} here.";
    }),
    /unresolved substitution/i,
  );
  assertInvalid(
    mutated((n) => {
      n.unexpected = true;
    }),
    /unsupported top-level key/i,
  );
});

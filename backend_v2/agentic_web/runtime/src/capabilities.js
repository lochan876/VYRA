// Capability registry (Phase 6): site actions and MCP tools.
//
// The registry distinguishes trusted site-owned handlers from external MCP
// tools. Registration data is validated strictly, deep-cloned, and
// deep-frozen (later mutation of the caller's descriptor object cannot
// change registered semantics); handlers and MCP bindings are held in
// private maps and are never exposed through discovery listings, so a
// model-visible descriptor can never carry (or influence) executable code,
// effect classification, authorization policy, or execution origin. MCP ids
// live in the reserved `mcp:` namespace that site actions may not use. The
// model may propose a capability id and arguments; only the runtime
// resolves this registry. `remove(id)` deletes exactly one entry (used for
// transactional MCP registration rollback).

import { CapabilityError } from "./errors.js";
import { isPlainObject, validateParametersSchema } from "./schema.js";

export const CAPABILITY_EFFECTS = Object.freeze(["read", "write", "irreversible"]);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:\-.]*$/;
const EFFECT_SET = new Set(CAPABILITY_EFFECTS);
const MAX_NAME_CHARS = 256;
const MAX_DESCRIPTION_CHARS = 4096;
// MCP capability ids live in the `mcp:` namespace; site actions must not
// squat it (identifier confusion between kinds would make discovery and
// authorization ambiguous).
const MCP_ID_PREFIX = "mcp:";

/** Deep-clone JSON-shaped data (schemas are validated JSON subset data). */
function jsonCloneData(value, label) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (cause) {
    throw fail(`${label} must be JSON-serializable data.`, "CAPABILITY_INVALID_DESCRIPTOR", {
      cause,
    });
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function fail(message, code = "CAPABILITY_INVALID_DESCRIPTOR", options = {}) {
  return new CapabilityError(message, code, options);
}

function validateDescriptor(descriptor, { requireEffect }) {
  if (!isPlainObject(descriptor)) {
    throw fail("Capability descriptor must be an object.");
  }
  const { id, name, description, effect, inputSchema } = descriptor;
  if (typeof id !== "string" || !ID_PATTERN.test(id) || id.length > 128) {
    throw fail("Capability descriptor must declare a valid id.");
  }
  if (typeof name !== "string" || name.trim() === "" || name.length > MAX_NAME_CHARS) {
    throw fail(
      `Capability descriptor must declare a non-empty name of at most ${MAX_NAME_CHARS} characters.`,
      "CAPABILITY_INVALID_DESCRIPTOR",
      { capabilityId: id },
    );
  }
  if (
    typeof description !== "string" ||
    description.trim() === "" ||
    description.length > MAX_DESCRIPTION_CHARS
  ) {
    throw fail(
      `Capability descriptor must declare a non-empty description of at most ${MAX_DESCRIPTION_CHARS} characters.`,
      "CAPABILITY_INVALID_DESCRIPTOR",
      { capabilityId: id },
    );
  }
  if (effect === undefined) {
    // An omitted effect is never treated as permission to execute.
    throw fail(
      `Capability "${id}" must declare an effect classification (read, write, or irreversible).`,
      "CAPABILITY_INVALID_DESCRIPTOR",
      { capabilityId: id },
    );
  }
  if (!EFFECT_SET.has(effect)) {
    throw fail(
      `Capability "${id}" declares an unsupported effect classification.`,
      "CAPABILITY_INVALID_DESCRIPTOR",
      { capabilityId: id },
    );
  }
  void requireEffect;
  let parameters;
  try {
    parameters = validateParametersSchema(
      inputSchema ?? { type: "object", properties: {}, required: [] },
      `${id} inputSchema`,
    );
  } catch (cause) {
    throw fail(`Capability "${id}" inputSchema is outside the supported schema subset.`, "CAPABILITY_INVALID_DESCRIPTOR", {
      cause,
      capabilityId: id,
    });
  }
  // Deep-clone + deep-freeze the schema: the caller's (or a server's)
  // descriptor object must not be able to mutate registered validation
  // semantics after registration.
  const clonedSchema = deepFreeze(
    jsonCloneData(
      {
        type: "object",
        properties: parameters.properties,
        required: [...parameters.required],
      },
      `Capability "${id}" inputSchema`,
    ),
  );
  return Object.freeze({
    id,
    name,
    description,
    effect,
    inputSchema: clonedSchema,
  });
}

function publicEntry(entry) {
  return Object.freeze({
    id: entry.id,
    kind: entry.kind,
    name: entry.name,
    description: entry.description,
    effect: entry.effect,
    inputSchema: entry.inputSchema,
    ...(entry.serverId !== undefined ? { serverId: entry.serverId } : {}),
    ...(entry.toolName !== undefined ? { toolName: entry.toolName } : {}),
    ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
  });
}

/**
 * Create a capability registry for trusted site actions and bound MCP tools.
 * @returns {object} Frozen registry API.
 */
export function createCapabilityRegistry() {
  const entries = new Map(); // id -> entry (descriptor + kind)
  const handlers = new Map(); // site-action id -> trusted handler
  const bindings = new Map(); // MCP capability id -> {client, toolName}

  function assertRegistrable(id) {
    if (entries.has(id)) {
      throw fail(`Duplicate capability id "${id}".`, "CAPABILITY_DUPLICATE", {
        capabilityId: id,
      });
    }
  }

  return Object.freeze({
    /**
     * Register a website-owned site action. `handler(args, context)` is
     * caller-supplied trusted code; the descriptor it is registered under
     * fixes identity, effect, and schema before any model proposal exists.
     */
    registerSiteAction(descriptor, handler) {
      if (typeof handler !== "function") {
        throw fail("Site action registration requires a trusted handler function.");
      }
      const validated = validateDescriptor(descriptor, { requireEffect: true });
      if (descriptor.kind !== undefined && descriptor.kind !== "site_action") {
        throw fail("Site action descriptor kind must be site_action when supplied.");
      }
      if (validated.id.startsWith(MCP_ID_PREFIX)) {
        throw fail(
          `Site action id "${validated.id}" must not use the reserved ${MCP_ID_PREFIX} namespace.`,
          "CAPABILITY_INVALID_DESCRIPTOR",
          { capabilityId: validated.id },
        );
      }
      assertRegistrable(validated.id);
      entries.set(validated.id, Object.freeze({ ...validated, kind: "site_action" }));
      handlers.set(validated.id, handler);
      return publicEntry(entries.get(validated.id));
    },
    /** Register a bound MCP tool (called only by the capability service). */
    registerMcpTool(descriptor, binding) {
      if (
        binding === null ||
        typeof binding !== "object" ||
        typeof binding.client?.callTool !== "function" ||
        typeof binding.toolName !== "string" ||
        binding.toolName.trim() === ""
      ) {
        throw fail("MCP tool registration requires a bound client and tool name.");
      }
      const validated = validateDescriptor(descriptor, { requireEffect: true });
      if (!validated.id.startsWith(MCP_ID_PREFIX)) {
        throw fail(
          `MCP capability id "${validated.id}" must use the ${MCP_ID_PREFIX} namespace.`,
          "CAPABILITY_INVALID_DESCRIPTOR",
          { capabilityId: validated.id },
        );
      }
      assertRegistrable(validated.id);
      const entry = Object.freeze({
        ...validated,
        kind: "mcp",
        serverId: binding.serverId,
        toolName: binding.toolName,
        origin: binding.origin,
      });
      entries.set(validated.id, entry);
      bindings.set(validated.id, Object.freeze({ client: binding.client, toolName: binding.toolName }));
      return publicEntry(entry);
    },
    /** Public discovery listing (no handlers or bindings). */
    list() {
      return Object.freeze([...entries.values()].map(publicEntry));
    },
    /** Public descriptor by exact id, or undefined. */
    get(id) {
      const entry = entries.get(id);
      return entry === undefined ? undefined : publicEntry(entry);
    },
    has(id) {
      return entries.has(id);
    },
    /**
     * Remove exactly one capability by id (entry + handler/binding).
     * Used by the capability service to roll back a failed MCP
     * registration attempt without touching any other capability.
     * Returns true when an entry was removed.
     */
    remove(id) {
      if (!entries.has(id)) return false;
      entries.delete(id);
      handlers.delete(id);
      bindings.delete(id);
      return true;
    },
    /**
     * Remove every MCP tool registered for a server (session close).
     * Returns the removed capability ids. Site actions are unaffected.
     */
    unregisterMcpServer(serverId) {
      const removed = [];
      for (const [id, entry] of entries) {
        if (entry.kind === "mcp" && entry.serverId === serverId) {
          entries.delete(id);
          bindings.delete(id);
          removed.push(id);
        }
      }
      return Object.freeze(removed);
    },
    /** Internal trusted resolution for the capability service only. */
    resolveForExecution(id) {
      const entry = entries.get(id);
      if (entry === undefined) return undefined;
      return Object.freeze({
        entry,
        handler: handlers.get(id),
        binding: bindings.get(id),
      });
    },
  });
}

/**
 * Classify an MCP tool's effect from its (untrusted) annotations.
 * Fail-safe mapping: explicit destructive => irreversible; explicit
 * readOnly (and not destructive) => read; everything else => write.
 * Server annotations can never make the runtime treat a tool as less
 * protected than write unless readOnlyHint is explicitly true.
 */
export function classifyMcpToolEffect(annotations) {
  if (isPlainObject(annotations)) {
    if (annotations.destructiveHint === true) return "irreversible";
    if (annotations.readOnlyHint === true) return "read";
  }
  return "write";
}

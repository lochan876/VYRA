// Supported input-schema subset and value validation.
//
// Phase 4 deliberately supports only the schema subset used by the locked
// MVP Profile 0.2 publication model: an object schema with named properties,
// where each property declares a scalar/array/object `type` and may carry a
// `description`, nested `properties`/`required` (objects), `items` (arrays),
// or a non-empty `enum` whose entries must match the declared type, plus the
// MCP 2026-07-28 `x-mcp-header` annotation (HTTP-token name, string/integer/
// boolean type only, statically reachable via `properties`, case-insensitively
// unique). Object values are closed: undeclared properties are rejected at every level.
// Anything outside this subset (for example `$ref`, `anyOf`, `pattern`,
// `format`, `minimum`/`maximum`, `minLength`/`maxLength`, `minItems`) is
// rejected rather than silently ignored, so a remote network or MCP server
// cannot smuggle semantics the runtime does not enforce. Schema nesting is
// depth-bounded (MAX_SCHEMA_DEPTH).

import { InputValidationError, NetworkValidationError } from "./errors.js";

const SUPPORTED_TYPES = new Set(["string", "number", "integer", "boolean", "array", "object"]);
// Bound schema nesting so a hostile/deep schema (e.g. from an MCP server)
// cannot exhaust the stack during validation. Value validation recursion is
// bounded by schema depth because it only recurses through typed schema nodes.
const MAX_SCHEMA_DEPTH = 32;
const SUPPORTED_PROPERTY_KEYS = new Set([
  "type",
  "description",
  "items",
  "properties",
  "required",
  "enum",
  // MCP 2026-07-28: mirror this parameter into an HTTP header (see mcp.js).
  "x-mcp-header",
]);
// HTTP field-name token (RFC 9110 §5.1 tchar), required for x-mcp-header.
const HEADER_TOKEN_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Non-throwing scan used by the MCP client (2026-07-28): true when an
 * inputSchema contains an invalid `x-mcp-header` annotation (bad token,
 * non-primitive/number type, unreachable via properties-only path, or a
 * case-insensitive duplicate). The specification requires clients to
 * exclude such tools from tools/list results rather than fail discovery.
 *
 * @param {unknown} schema
 * @returns {boolean}
 */
export function hasInvalidXMcpHeader(schema) {
  const seen = new Set();
  let invalid = false;
  function walk(node, reachable) {
    if (invalid || !isPlainObject(node)) return;
    if (node["x-mcp-header"] !== undefined) {
      const headerName = node["x-mcp-header"];
      if (
        !reachable ||
        typeof headerName !== "string" ||
        !HEADER_TOKEN_PATTERN.test(headerName) ||
        (node.type !== "string" && node.type !== "integer" && node.type !== "boolean")
      ) {
        invalid = true;
        return;
      }
      const lowered = headerName.toLowerCase();
      if (seen.has(lowered)) {
        invalid = true;
        return;
      }
      seen.add(lowered);
    }
    if (isPlainObject(node.items)) walk(node.items, false);
    if (isPlainObject(node.properties)) {
      for (const child of Object.values(node.properties)) walk(child, reachable);
    }
  }
  walk(schema, true);
  return invalid;
}

/**
 * Collect valid `x-mcp-header` annotations reachable via properties chains:
 * `[{path: [keys...], header, type}]`. Used by the MCP client to mirror
 * parameter values into HTTP headers (2026-07-28). Assumes the schema passed
 * structural validation (hasInvalidXMcpHeader === false).
 *
 * @param {unknown} schema
 * @returns {Array<{path: string[], header: string, type: string}>}
 */
export function collectXMcpHeaderAnnotations(schema) {
  const annotations = [];
  function walk(node, path) {
    if (!isPlainObject(node)) return;
    if (typeof node["x-mcp-header"] === "string") {
      annotations.push({ path: [...path], header: node["x-mcp-header"], type: node.type });
    }
    if (isPlainObject(node.properties)) {
      for (const [name, child] of Object.entries(node.properties)) {
        walk(child, [...path, name]);
      }
    }
  }
  walk(schema, []);
  return annotations;
}

/**
 * @param {unknown} value
 * @returns {boolean} true when value is a plain (non-array, non-null) object.
 */
export function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate one property schema within the supported subset.
 * @param {unknown} schema
 * @param {string} label Field label used in error messages (no values).
 */
function validatePropertySchema(schema, label, depth = 0, ctx = null, reachable = true) {
  if (depth > MAX_SCHEMA_DEPTH) {
    throw new NetworkValidationError(`Schema at ${label} exceeds the maximum nesting depth.`, {
      field: label,
    });
  }
  if (!isPlainObject(schema)) {
    throw new NetworkValidationError(`Schema at ${label} must be an object.`, { field: label });
  }
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED_PROPERTY_KEYS.has(key)) {
      throw new NetworkValidationError(
        `Schema at ${label} uses unsupported key "${key}".`,
        { field: label },
      );
    }
  }
  if (typeof schema.type !== "string" || !SUPPORTED_TYPES.has(schema.type)) {
    throw new NetworkValidationError(
      `Schema at ${label} must declare a supported type.`,
      { field: label },
    );
  }
  if (schema.description !== undefined && typeof schema.description !== "string") {
    throw new NetworkValidationError(
      `Schema description at ${label} must be a string.`,
      { field: label },
    );
  }
  if (schema["x-mcp-header"] !== undefined) {
    const headerName = schema["x-mcp-header"];
    if (!reachable) {
      throw new NetworkValidationError(
        `Schema x-mcp-header at ${label} is not statically reachable from the root via properties.`,
        { field: label },
      );
    }
    if (typeof headerName !== "string" || !HEADER_TOKEN_PATTERN.test(headerName)) {
      throw new NetworkValidationError(
        `Schema x-mcp-header at ${label} must be a non-empty HTTP field-name token.`,
        { field: label },
      );
    }
    if (schema.type !== "string" && schema.type !== "integer" && schema.type !== "boolean") {
      throw new NetworkValidationError(
        `Schema x-mcp-header at ${label} requires a string, integer, or boolean type.`,
        { field: label },
      );
    }
    if (ctx !== null) {
      const lowered = headerName.toLowerCase();
      if (ctx.headerNames.has(lowered)) {
        throw new NetworkValidationError(
          `Schema x-mcp-header "${headerName}" at ${label} duplicates an earlier annotation (case-insensitive).`,
          { field: label },
        );
      }
      ctx.headerNames.add(lowered);
    }
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      throw new NetworkValidationError(
        `Schema enum at ${label} must be a non-empty array.`,
        { field: label },
      );
    }
    // Enum entries must be able to match the declared type; otherwise the
    // schema is contradictory and would silently narrow accepted values.
    for (const entry of schema.enum) {
      if (!typeMatches(entry, schema.type)) {
        throw new NetworkValidationError(
          `Schema enum at ${label} contains a value that cannot match type ${schema.type}.`,
          { field: label },
        );
      }
    }
  }
  if (schema.type === "array" && schema.items !== undefined) {
    // Annotations under `items` are not statically reachable via properties.
    validatePropertySchema(schema.items, `${label}.items`, depth + 1, ctx, false);
  }
  if (schema.type === "array" && schema.properties !== undefined) {
    throw new NetworkValidationError(
      `Array schema at ${label} must not declare properties.`,
      { field: label },
    );
  }
  if (schema.type === "object") {
    if (schema.items !== undefined) {
      throw new NetworkValidationError(
        `Object schema at ${label} must not declare items.`,
        { field: label },
      );
    }
    if (schema.properties !== undefined) {
      validateProperties(schema.properties, label, depth + 1, ctx, reachable);
    }
    if (schema.required !== undefined) {
      validateRequired(schema.required, schema.properties, label);
    }
  } else {
    if (schema.properties !== undefined || schema.required !== undefined) {
      throw new NetworkValidationError(
        `Schema at ${label} declares object keywords for a non-object type.`,
        { field: label },
      );
    }
  }
}

/**
 * @param {unknown} properties
 * @param {string} label
 */
function validateProperties(properties, label, depth = 0, ctx = null, reachable = true) {
  if (!isPlainObject(properties)) {
    throw new NetworkValidationError(
      `Schema properties at ${label} must be an object.`,
      { field: label },
    );
  }
  for (const [name, propertySchema] of Object.entries(properties)) {
    validatePropertySchema(propertySchema, `${label}.properties.${name}`, depth, ctx, reachable);
  }
}

/**
 * @param {unknown} required
 * @param {unknown} properties
 * @param {string} label
 */
function validateRequired(required, properties, label) {
  if (!Array.isArray(required) || required.some((entry) => typeof entry !== "string")) {
    throw new NetworkValidationError(
      `Schema required at ${label} must be an array of strings.`,
      { field: label },
    );
  }
  if (new Set(required).size !== required.length) {
    throw new NetworkValidationError(
      `Schema required at ${label} contains duplicates.`,
      { field: label },
    );
  }
  if (isPlainObject(properties)) {
    for (const entry of required) {
      if (!(entry in properties)) {
        throw new NetworkValidationError(
          `Schema required at ${label} names undeclared property "${entry}".`,
          { field: label },
        );
      }
    }
  }
}

/**
 * Validate an agent `function.parameters` schema against the supported subset.
 * The schema itself must be `type: "object"` with a `properties` object.
 *
 * @param {unknown} parameters
 * @param {string} label Field label used in error messages.
 * @returns {{type: "object", properties: object, required: string[]}} Normalized view.
 */
export function validateParametersSchema(parameters, label = "parameters") {
  if (!isPlainObject(parameters)) {
    throw new NetworkValidationError(`Parameters schema at ${label} must be an object.`, {
      field: label,
    });
  }
  for (const key of Object.keys(parameters)) {
    if (!["type", "properties", "required", "description"].includes(key)) {
      throw new NetworkValidationError(
        `Parameters schema at ${label} uses unsupported key "${key}".`,
        { field: label },
      );
    }
  }
  if (parameters.type !== "object") {
    throw new NetworkValidationError(
      `Parameters schema at ${label} must declare type "object".`,
      { field: label },
    );
  }
  if (parameters.properties === undefined) {
    throw new NetworkValidationError(
      `Parameters schema at ${label} must declare properties.`,
      { field: label },
    );
  }
  validateProperties(parameters.properties, label, 0, { headerNames: new Set() }, true);
  if (parameters.description !== undefined && typeof parameters.description !== "string") {
    throw new NetworkValidationError(
      `Parameters description at ${label} must be a string.`,
      { field: label },
    );
  }
  if (parameters.required !== undefined) {
    validateRequired(parameters.required, parameters.properties, label);
  }
  return {
    type: "object",
    properties: parameters.properties,
    required: Array.isArray(parameters.required) ? [...parameters.required] : [],
  };
}

function typeMatches(value, type) {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    default:
      return false;
  }
}

function validateValue(value, schema, label) {
  if (value === null || value === undefined) {
    throw new InputValidationError(`Input field "${label}" must not be null.`, { field: label });
  }
  if (!typeMatches(value, schema.type)) {
    throw new InputValidationError(
      `Input field "${label}" must be of type ${schema.type}.`,
      { field: label },
    );
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => Object.is(entry, value))) {
    throw new InputValidationError(`Input field "${label}" is not an allowed enum value.`, {
      field: label,
    });
  }
  if (schema.type === "array" && schema.items !== undefined) {
    value.forEach((item, index) => validateValue(item, schema.items, `${label}[${index}]`));
  }
  if (schema.type === "object" && (schema.properties !== undefined || schema.required !== undefined)) {
    validateObjectValue(value, {
      properties: schema.properties ?? {},
      required: schema.required ?? [],
    }, label);
  }
}

/**
 * @param {unknown} value
 * @param {{properties: object, required: string[]}} parameters Normalized parameters.
 * @param {string} [label] Root label for error messages.
 */
function validateObjectValue(value, parameters, label) {
  if (!isPlainObject(value)) {
    throw new InputValidationError(`Input at "${label}" must be an object.`, { field: label });
  }
  for (const name of Object.keys(value)) {
    if (!(name in parameters.properties)) {
      throw new InputValidationError(`Input field "${name}" is not declared by the schema.`, {
        field: name,
      });
    }
  }
  for (const name of parameters.required) {
    if (!(name in value)) {
      throw new InputValidationError(`Required input field "${name}" is missing.`, {
        field: name,
      });
    }
  }
  for (const [name, propertyValue] of Object.entries(value)) {
    validateValue(propertyValue, parameters.properties[name], name);
  }
}

/**
 * Validate caller input against a normalized parameters schema
 * (as returned by {@link validateParametersSchema}).
 *
 * @param {unknown} value
 * @param {{properties: object, required: string[]}} parameters
 */
export function validateInputValue(value, parameters) {
  validateObjectValue(value, parameters, "input");
}

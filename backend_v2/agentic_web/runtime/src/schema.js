// Supported input-schema subset and value validation.
//
// Phase 4 deliberately supports only the schema subset used by the locked
// MVP Profile 0.2 publication model: an object schema with named properties,
// where each property declares a scalar/array/object `type` and may carry a
// `description`, nested `properties`/`required` (objects), `items` (arrays),
// or a non-empty `enum`. Anything outside this subset (for example `$ref`,
// `anyOf`, patterns, or formats) is rejected rather than silently ignored,
// so a remote network cannot smuggle semantics the runtime does not enforce.

import { InputValidationError, NetworkValidationError } from "./errors.js";

const SUPPORTED_TYPES = new Set(["string", "number", "integer", "boolean", "array", "object"]);
const SUPPORTED_PROPERTY_KEYS = new Set([
  "type",
  "description",
  "items",
  "properties",
  "required",
  "enum",
]);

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
function validatePropertySchema(schema, label) {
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
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      throw new NetworkValidationError(
        `Schema enum at ${label} must be a non-empty array.`,
        { field: label },
      );
    }
  }
  if (schema.type === "array" && schema.items !== undefined) {
    validatePropertySchema(schema.items, `${label}.items`);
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
      validateProperties(schema.properties, label);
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
function validateProperties(properties, label) {
  if (!isPlainObject(properties)) {
    throw new NetworkValidationError(
      `Schema properties at ${label} must be an object.`,
      { field: label },
    );
  }
  for (const [name, propertySchema] of Object.entries(properties)) {
    validatePropertySchema(propertySchema, `${label}.properties.${name}`);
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
  validateProperties(parameters.properties, label);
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

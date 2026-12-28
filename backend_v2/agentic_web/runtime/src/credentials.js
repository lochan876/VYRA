// Scoped credential handling for caller-selected inference routers.
//
// Credentials live only in the caller's browser. This module provides an
// in-memory, session-scoped store keyed by router scope (normalized base
// URL): a credential stored for one router is never returned for another,
// and there is no persistence unless the caller deliberately supplies its
// own storage adapter implementing the same get/set/clear interface.
// Stored values are never exposed through enumeration helpers.

/**
 * Create an in-memory credential store scoped by router base URL.
 * Suitable as the default session-only store; callers needing persistence
 * across page loads can supply an equivalent object backed by storage they
 * control (and can clear) instead.
 *
 * @returns {{get: Function, set: Function, clear: Function, clearAll: Function, scopes: Function, has: Function}}
 */
export function createSessionCredentialStore() {
  const values = new Map();
  const requireScope = (scope) => {
    if (typeof scope !== "string" || scope.trim() === "") {
      throw new TypeError("Credential scope must be a non-empty string.");
    }
    return scope;
  };
  return Object.freeze({
    get(scope) {
      return values.get(requireScope(scope)) ?? null;
    },
    set(scope, credential) {
      requireScope(scope);
      if (typeof credential !== "string" || credential === "") {
        throw new TypeError("Credential must be a non-empty string.");
      }
      values.set(scope, credential);
    },
    clear(scope) {
      values.delete(requireScope(scope));
    },
    clearAll() {
      values.clear();
    },
    has(scope) {
      return values.has(requireScope(scope));
    },
    /** Scope labels only; credential values are never listed. */
    scopes() {
      return Object.freeze([...values.keys()]);
    },
  });
}

function prefixedStorageKeys(storage, prefix) {
  const unsupported = () =>
    new Error(
      "Storage adapter cannot enumerate its keys, so bulk credential operations are unsupported; clear credentials individually by scope.",
    );
  if (typeof storage.length === "number" && typeof storage.key === "function") {
    const keys = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (typeof key === "string" && key.startsWith(prefix)) keys.push(key);
    }
    return keys;
  }
  if (typeof storage.keys === "function") {
    return [...storage.keys()].filter(
      (key) => typeof key === "string" && key.startsWith(prefix),
    );
  }
  if (typeof storage.entries === "function") {
    return [...storage.entries()]
      .map(([key]) => key)
      .filter((key) => typeof key === "string" && key.startsWith(prefix));
  }
  throw unsupported();
}

/**
 * Adapt a Web Storage-like object ({getItem,setItem,removeItem}) controlled
 * by the caller into a scoped credential store. The runtime itself never
 * touches storage unless the caller explicitly passes such an adapter.
 *
 * Bulk operations are truthful about adapter capability: `clearAll()` and
 * `scopes()` work only when the adapter can enumerate keys (Web Storage
 * `length`/`key(i)`, or `keys()`/`entries()`); otherwise they throw rather
 * than falsely reporting that everything was cleared. Individual `clear`
 * always works through `removeItem`.
 *
 * @param {{getItem: Function, setItem: Function, removeItem: Function}} storage
 * @param {string} [prefix]
 */
export function createStorageCredentialStore(storage, prefix = "vyra-router-credential:") {
  if (
    storage === null ||
    typeof storage !== "object" ||
    typeof storage.getItem !== "function" ||
    typeof storage.setItem !== "function" ||
    typeof storage.removeItem !== "function"
  ) {
    throw new TypeError("Storage adapter must provide getItem, setItem, and removeItem.");
  }
  return Object.freeze({
    get(scope) {
      return storage.getItem(`${prefix}${scope}`) ?? null;
    },
    set(scope, credential) {
      if (typeof credential !== "string" || credential === "") {
        throw new TypeError("Credential must be a non-empty string.");
      }
      storage.setItem(`${prefix}${scope}`, credential);
    },
    clear(scope) {
      storage.removeItem(`${prefix}${scope}`);
    },
    clearAll() {
      for (const key of prefixedStorageKeys(storage, prefix)) {
        storage.removeItem(key);
      }
    },
    has(scope) {
      return storage.getItem(`${prefix}${scope}`) !== null;
    },
    scopes() {
      return Object.freeze(
        prefixedStorageKeys(storage, prefix).map((key) => key.slice(prefix.length)),
      );
    },
  });
}

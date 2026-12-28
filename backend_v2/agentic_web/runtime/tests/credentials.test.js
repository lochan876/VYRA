// Credential-store clearing tests: session store clears everything it
// holds; storage-backed stores clear all only when the adapter can
// enumerate its keys, and otherwise fail loudly instead of falsely
// reporting that all credentials were cleared.

import assert from "node:assert/strict";
import test from "node:test";

import {
  createSessionCredentialStore,
  createStorageCredentialStore,
} from "../src/credentials.js";

test("session store clears individual scopes and all credentials", () => {
  const store = createSessionCredentialStore();
  store.set("https://a.example/v1", "key-a");
  store.set("https://b.example/v1", "key-b");

  store.clear("https://a.example/v1");
  assert.equal(store.get("https://a.example/v1"), null);
  assert.equal(store.get("https://b.example/v1"), "key-b");

  store.clearAll();
  assert.equal(store.get("https://b.example/v1"), null);
  assert.deepEqual(store.scopes(), []);
});

function mapStorage({ enumerable = false } = {}) {
  const map = new Map();
  const storage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
  if (enumerable) {
    Object.defineProperty(storage, "length", { get: () => map.size });
    storage.key = (index) => [...map.keys()][index] ?? null;
  }
  return storage;
}

test("enumerable storage adapter: clearAll removes only prefixed credentials", () => {
  const storage = mapStorage({ enumerable: true });
  const store = createStorageCredentialStore(storage);
  store.set("https://a.example/v1", "key-a");
  store.set("https://b.example/v1", "key-b");
  storage.setItem("unrelated-app-setting", "keep-me");

  assert.deepEqual(
    [...store.scopes()].sort(),
    ["https://a.example/v1", "https://b.example/v1"],
  );
  store.clearAll();
  assert.equal(store.get("https://a.example/v1"), null);
  assert.equal(store.get("https://b.example/v1"), null);
  assert.equal(storage.getItem("unrelated-app-setting"), "keep-me");
  assert.deepEqual(store.scopes(), []);
});

test("non-enumerable storage adapter: individual clear works, clearAll refuses loudly", () => {
  const storage = mapStorage({ enumerable: false });
  const store = createStorageCredentialStore(storage);
  store.set("https://a.example/v1", "key-a");
  store.set("https://b.example/v1", "key-b");

  store.clear("https://a.example/v1");
  assert.equal(store.get("https://a.example/v1"), null);
  assert.equal(store.get("https://b.example/v1"), "key-b");

  assert.throws(() => store.clearAll(), /cannot enumerate/);
  assert.throws(() => store.scopes(), /cannot enumerate/);
  // Nothing was falsely reported as cleared: the remaining entry survives.
  assert.equal(store.get("https://b.example/v1"), "key-b");
});

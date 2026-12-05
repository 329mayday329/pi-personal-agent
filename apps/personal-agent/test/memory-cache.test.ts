// Verifies LRU eviction and expiration for the in-process memory caches.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ExpiringLruCache } from "../src/memory-cache.ts";

test("expires values at the TTL boundary", () => {
	const cache = new ExpiringLruCache<string>(2, 60);
	cache.set("profile", "v1", 100);
	assert.equal(cache.get("profile", 159), "v1");
	assert.equal(cache.get("profile", 160), undefined);
});

test("evicts the least recently used value when capacity is reached", () => {
	const cache = new ExpiringLruCache<string>(2, 60);
	cache.set("a", "first", 0);
	cache.set("b", "second", 0);
	assert.equal(cache.get("a", 1), "first");
	cache.set("c", "third", 2);
	assert.equal(cache.get("a", 3), "first");
	assert.equal(cache.get("b", 3), undefined);
	assert.equal(cache.get("c", 3), "third");
});

test("replaces values and clears all entries", () => {
	const cache = new ExpiringLruCache<string>(2, 60);
	cache.set("profile", "v1", 0);
	cache.set("profile", "v2", 1);
	assert.equal(cache.get("profile", 2), "v2");
	cache.clear();
	assert.equal(cache.get("profile", 3), undefined);
});

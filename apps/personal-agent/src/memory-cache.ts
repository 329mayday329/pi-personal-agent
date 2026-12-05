// Provides bounded in-process LRU storage with time-based expiration.

type Entry<Value> = { value: Value; expiresAt: number };

export class ExpiringLruCache<Value> {
	readonly #capacity: number;
	readonly #ttlMs: number;
	readonly #entries = new Map<string, Entry<Value>>();

	constructor(capacity: number, ttlMs: number) {
		this.#capacity = capacity;
		this.#ttlMs = ttlMs;
	}

	get(key: string, now: number): Value | undefined {
		const entry = this.#entries.get(key);
		if (entry === undefined) return undefined;
		if (entry.expiresAt <= now) {
			this.#entries.delete(key);
			return undefined;
		}
		this.#entries.delete(key);
		this.#entries.set(key, entry);
		return entry.value;
	}

	set(key: string, value: Value, now: number): void {
		this.#entries.delete(key);
		this.#entries.set(key, { value, expiresAt: now + this.#ttlMs });
		while (this.#entries.size > this.#capacity) {
			const oldest = this.#entries.keys().next();
			if (oldest.done) break;
			this.#entries.delete(oldest.value);
		}
	}

	delete(key: string): void {
		this.#entries.delete(key);
	}

	clear(): void {
		this.#entries.clear();
	}
}

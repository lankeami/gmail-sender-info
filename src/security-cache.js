/**
 * SecurityCache — bounded, TTL-aware in-memory cache.
 *
 * Used by the content script to hold auth-results keyed by message ID, and
 * (as a separate 10-entry instance) computed thread-participant rows.
 * - Entries expire after 5 minutes (override with options.ttlMs).
 * - Maximum 20 entries (override with options.maxSize); inserting one more
 *   evicts the oldest by insertion time.
 * - Expired entries are removed lazily on get() and swept eagerly on set().
 *
 * Designed to run in a content-script context (no Node/CommonJS globals
 * required at runtime). The module.exports assignment is for testability.
 */

const TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_SIZE = 20;

class SecurityCache {
  /**
   * @param {Object} [options]
   * @param {() => number} [options.now] — clock function, defaults to Date.now.
   *   Exposed so tests can stub time without monkey-patching globals.
   * @param {number} [options.maxSize] — entry cap, defaults to MAX_SIZE (20); 0 also uses the default.
   * @param {number} [options.ttlMs] — entry lifetime, defaults to TTL_MS (5 min); 0 also uses the default.
   */
  constructor(options) {
    /** @type {Map<string, {value: any, ts: number}>} */
    this._map = new Map();
    this._now = (options && options.now) || Date.now;
    this._maxSize = (options && options.maxSize) || MAX_SIZE;
    this._ttlMs = (options && options.ttlMs) || TTL_MS;
  }

  /**
   * Retrieve a cached value. Returns undefined if the key is missing or
   * expired. An expired entry is deleted on access.
   */
  get(key) {
    const entry = this._map.get(key);
    if (!entry) return undefined;
    if (this._now() - entry.ts >= this._ttlMs) {
      this._map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  /**
   * Store a value. Sweeps all expired entries first, then evicts the oldest
   * entry (by insertion/update time) if the map would exceed the entry cap.
   */
  set(key, value) {
    // Sweep expired entries
    const now = this._now();
    for (const [k, entry] of this._map) {
      if (now - entry.ts >= this._ttlMs) {
        this._map.delete(k);
      }
    }

    // If overwriting, delete first so the new entry lands at the end of
    // Map iteration order (most-recently inserted).
    if (this._map.has(key)) {
      this._map.delete(key);
    }

    // Evict the oldest if at capacity
    if (this._map.size >= this._maxSize) {
      const oldest = this._map.keys().next().value;
      this._map.delete(oldest);
    }

    this._map.set(key, { value, ts: now });
  }

  /**
   * Explicitly remove an entry.
   */
  delete(key) {
    this._map.delete(key);
  }

  /**
   * Current number of entries (including any not-yet-swept expired ones).
   * Primarily for testing.
   */
  size() {
    return this._map.size;
  }
}

// Export for tests (harmless in content-script context where module is undefined)
if (typeof module !== 'undefined') module.exports = SecurityCache;

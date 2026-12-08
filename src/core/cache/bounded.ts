/**
 * A cache with a bound and an eviction policy (REQ-PERF-010).
 *
 * The requirement is not "add a cache" — it is that every cache already in the extension
 * has *a documented bound, an eviction policy, and a clear on repository change*. An
 * unbounded `Map` keyed by document, commit or path is the shape that turns a long editing
 * session into the 250 MB heap REQ-PERF-003 forbids, and it never looks wrong at the call
 * site: `map.set(key, value)` is the same line whether the map holds four entries or forty
 * thousand.
 *
 * Least-recently-used, because a `Map` already iterates in insertion order — re-inserting on
 * read is the whole of the policy, and there is no second data structure to keep in step
 * with the first. `get` is therefore a mutation, which is the one surprising thing here and
 * the reason it is written down.
 *
 * Deliberately not a general utility: it is used where a cache's key space is unbounded, and
 * a `Map` keyed by repository root stays a `Map`, since the bound there is the number of
 * repositories the user has open and evicting one would only cost a re-read.
 */
export class BoundedCache<K, V> {
  private readonly entries = new Map<K, V>();

  /** @param max the documented bound — the most entries this cache may hold at once. */
  constructor(readonly max: number) {
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(`A cache bound must be a positive integer, not ${max}`);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: K): boolean {
    return this.entries.has(key);
  }

  /** Reading marks an entry as recently used, which is what keeps it from being evicted. */
  get(key: K): V | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key) as V;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    // Deleted first so an overwrite counts as a use rather than leaving the entry where it
    // was in the eviction order.
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.max) {
      // `keys()` yields insertion order, so the first is the least recently used.
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  delete(key: K): boolean {
    return this.entries.delete(key);
  }

  /** REQ-PERF-010: what a repository change calls. */
  clear(): void {
    this.entries.clear();
  }

  keys(): IterableIterator<K> {
    return this.entries.keys();
  }

  values(): IterableIterator<V> {
    return this.entries.values();
  }
}

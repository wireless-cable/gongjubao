/**
 * The Log's loaded commits, flat (REQ-PERF-003).
 *
 * The host kept one `{hash, parents: string[], root}` object per commit: measured by E at
 * ~168 B per commit, 40 MB for 250 000, every parent hash a string of its own, and every lookup
 * by hash a linear scan. Here the hashes are one array, a parent is the index of its commit
 * (a typed array, compressed-row: `parentStart[i]…parentStart[i+1]` are commit `i`'s parents),
 * the repository is the index of a root in a short list, and a `Map` answers "where is this
 * hash" — its keys are the same strings as `hashes`, so it costs its entries only.
 *
 * A parent that is not loaded yet — usual in log order, where a parent comes after its child —
 * is kept as `-1 - k`, with `k` its place in `pending`, and becomes an index when its commit is
 * appended. One that never arrives (past the last page, or outside a filter) stays a string.
 */

export interface CommitEntry {
  readonly hash: string;
  readonly parents: readonly string[];
  readonly root: string;
}

export class LogModel {
  private readonly hashList: string[] = [];
  private readonly at = new Map<string, number>();
  private readonly roots: string[] = [];
  private rootOfCommit = new Uint16Array(1024);
  /** `parentStart[i]` is where commit `i`'s parents start in `parentIndex`; length + 1 entries. */
  private parentStart = new Int32Array(1025);
  private parentIndex = new Int32Array(2048);
  private parentCount = 0;
  /**
   * Parents not loaded (yet), as hashes: `-1 - k` in `parentIndex` is `pending.get(k)`. Deleted
   * when the commit arrives, so it holds only what is still missing.
   */
  private readonly pending = new Map<number, string>();
  private nextPending = 0;
  /** For each pending hash, its key in `pending` and where in `parentIndex` it is waiting. */
  private readonly waiting = new Map<string, { key: number; places: number[] }>();

  get length(): number {
    return this.hashList.length;
  }

  /** How many parent hashes are still not loaded: exactly the distinct ones (a UT holds it). */
  get pendingCount(): number {
    return this.pending.size;
  }

  reset(): void {
    this.hashList.length = 0;
    this.at.clear();
    this.roots.length = 0;
    this.parentCount = 0;
    this.pending.clear();
    this.nextPending = 0;
    this.waiting.clear();
  }

  append(page: readonly CommitEntry[]): void {
    for (const commit of page) this.add(commit);
  }

  private add(commit: CommitEntry): void {
    const index = this.hashList.length;
    if (this.at.has(commit.hash)) return;
    this.hashList.push(commit.hash);
    this.at.set(commit.hash, index);

    this.rootOfCommit = grow(this.rootOfCommit, index + 1);
    let root = this.roots.indexOf(commit.root);
    if (root < 0) root = this.roots.push(commit.root) - 1;
    this.rootOfCommit[index] = root;

    this.parentStart = grow(this.parentStart, index + 2);
    this.parentStart[index] = this.parentCount;
    this.parentIndex = grow(this.parentIndex, this.parentCount + commit.parents.length);
    for (const parent of commit.parents) {
      const known = this.at.get(parent);
      if (known !== undefined) {
        this.parentIndex[this.parentCount] = known;
      } else {
        let wait = this.waiting.get(parent);
        if (!wait) {
          wait = { key: this.nextPending++, places: [] };
          this.waiting.set(parent, wait);
          this.pending.set(wait.key, parent);
        }
        wait.places.push(this.parentCount);
        this.parentIndex[this.parentCount] = -1 - wait.key;
      }
      this.parentCount++;
    }
    this.parentStart[index + 1] = this.parentCount;

    // This commit was someone's pending parent: every place waiting for it becomes its index.
    const wait = this.waiting.get(commit.hash);
    if (wait) {
      for (const place of wait.places) this.parentIndex[place] = index;
      this.waiting.delete(commit.hash);
      this.pending.delete(wait.key);
    }
  }

  indexOf(hash: string): number {
    return this.at.get(hash) ?? -1;
  }

  has(hash: string): boolean {
    return this.at.has(hash);
  }

  /** Every loaded hash, in log order. */
  hashes(): readonly string[] {
    return this.hashList;
  }

  rootOf(hash: string): string | undefined {
    const index = this.at.get(hash);
    return index === undefined ? undefined : this.roots[this.rootOfCommit[index]!];
  }

  /** The commit's parents as hashes, loaded or not; empty for a commit that is not loaded. */
  parentsOf(hash: string): string[] {
    const index = this.at.get(hash);
    if (index === undefined) return [];
    const parents: string[] = [];
    for (let at = this.parentStart[index]!; at < this.parentStart[index + 1]!; at++) {
      const parent = this.parentIndex[at]!;
      parents.push(parent >= 0 ? this.hashList[parent]! : this.pending.get(-1 - parent)!);
    }
    return parents;
  }

  /**
   * The loaded commits that name `hash` as a parent, in log order — for a hash not loaded too,
   * as the array answered: its children are the commits still waiting for it.
   */
  childrenOf(hash: string): string[] {
    const loaded = this.at.get(hash);
    const pending = this.waiting.get(hash);
    if (loaded === undefined && pending === undefined) return [];
    const target = loaded ?? -1 - pending!.key;
    const children: string[] = [];
    for (let index = 0; index < this.hashList.length; index++) {
      for (let at = this.parentStart[index]!; at < this.parentStart[index + 1]!; at++) {
        if (this.parentIndex[at] === target) {
          children.push(this.hashList[index]!);
          break;
        }
      }
    }
    return children;
  }
}

/** A typed array with room for `needed` entries, doubled when it has none. */
function grow<T extends Int32Array | Uint16Array>(array: T, needed: number): T {
  if (needed <= array.length) return array;
  const larger = new (array.constructor as new (length: number) => T)(Math.max(needed, array.length * 2));
  larger.set(array);
  return larger;
}

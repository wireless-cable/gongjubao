/**
 * The rows the Changes view shows while git still works (REQ-CMT-096).
 *
 * The status that git will report once an action is done, worked out from the last one it reported. For display only:
 * no command reads it. Where the result is not known from the status alone, the file stays as git last reported it.
 */

import type { FileEntry, WorkingTreeStatus } from '../repository/status';

/** What an action does to files, by their repository paths. */
export interface ExpectedChange {
  /**
   * - `stage`: the working tree's version goes into the index.
   * - `unstage`: HEAD's version goes into the index; the working tree stays.
   * - `revert`: the index's version goes into the working tree.
   * - `remove`: nothing of the change is left (a stash, a rollback, a deleted unversioned file).
   */
  readonly kind: 'stage' | 'unstage' | 'revert' | 'remove';
  readonly paths: readonly string[];
}

/** The entry after the action; null when the file is no longer changed; undefined when it stays as it is, or is not known. */
function after(entry: FileEntry, kind: ExpectedChange['kind']): FileEntry | null | undefined {
  const { staged, unstaged } = entry;
  const is = (index: FileEntry['staged'], worktree: FileEntry['unstaged']): FileEntry => ({ ...entry, staged: index, unstaged: worktree });
  switch (kind) {
    case 'remove':
      return null;
    case 'revert':
      if (unstaged === 'unmodified' || unstaged === 'untracked') return undefined;
      return staged === 'unmodified' ? null : is(staged, 'unmodified');
    case 'stage':
      if (unstaged === 'unmodified') return undefined;
      if (unstaged === 'untracked') return is('added', 'unmodified');
      if (staged === 'unmodified') return is(unstaged, 'unmodified');
      if (staged === 'added') return unstaged === 'deleted' ? null : is('added', 'unmodified');
      // Staged and changed again: the file can be as HEAD has it now, and then it is no longer changed.
      return unstaged === 'deleted' ? is('deleted', 'unmodified') : undefined;
    case 'unstage':
      if (staged === 'unmodified') return undefined;
      // ponytail: an ignored file added with `git add -f` shows as unversioned until git says that it is ignored.
      if (staged === 'added') return unstaged === 'deleted' ? null : is('unmodified', 'untracked');
      if (unstaged === 'unmodified') return is('unmodified', staged);
      // As for stage: the file can be as HEAD has it.
      return unstaged === 'deleted' ? is('unmodified', 'deleted') : undefined;
  }
}

/**
 * `status` as git is expected to report it after `change`; `status` itself when nothing differs. The same answer when
 * git has already done the change, so a status read before, during or after the command gives the same rows.
 *
 * Left as they are: a conflict, a submodule, a nested repository, an ignored file, a rename or a copy, and a path git
 * lists two times.
 */
export function expectedStatus(status: WorkingTreeStatus, change: ExpectedChange): WorkingTreeStatus {
  const paths = new Set(change.paths);
  const listed = new Map<string, number>();
  for (const { path } of status.entries) if (paths.has(path)) listed.set(path, (listed.get(path) ?? 0) + 1);
  const renamed = (entry: FileEntry) => [entry.staged, entry.unstaged].some((side) => side === 'renamed' || side === 'copied');
  const plain = (entry: FileEntry) => !renamed(entry) && entry.submodule === undefined && entry.staged !== 'unmerged'
    && entry.unstaged !== 'ignored' && !entry.path.endsWith('/') && listed.get(entry.path) === 1;

  const next = status.entries.map((entry) => {
    const result = paths.has(entry.path) && plain(entry) ? after(entry, change.kind) : undefined;
    return { entry, result: result === undefined ? entry : result };
  });
  // git can show a file added to the index and one deleted from it as one rename, so a stage that makes such a pair is not known.
  const paired = (side: 'added' | 'deleted') => change.kind === 'stage'
    && next.some(({ result }) => result !== null && (result.staged === side || renamed(result)));
  const [added, deleted] = [paired('added'), paired('deleted')];
  const entries = next.flatMap(({ entry, result }) => {
    if (result === null) return [];
    const unknown = result !== entry && ((result.staged === 'added' && entry.staged !== 'added' && deleted) || (result.staged === 'deleted' && added));
    return [unknown ? entry : result];
  });
  return entries.length === status.entries.length && entries.every((entry, at) => entry === status.entries[at]) ? status : { ...status, entries };
}

/**
 * What the actions still under way will have done, for the Changes view's rows (REQ-CMT-096). An action holds its
 * change from the click, or from the last answer when something is asked, until a status that started after its
 * command has landed, or until git refused it.
 *
 * Display only: the state of a repository stays what git said. A command that reads that state waits for `settled`
 * first, so it works on what the user sees.
 */
export class ExpectedChanges {
  private readonly pending = new Set<{ readonly root: string; readonly changes: readonly ExpectedChange[] }>();
  private waiting: (() => void)[] = [];

  constructor(
    /** What git reported last for the repository at `root`. */
    private readonly reported: (root: string) => WorkingTreeStatus | undefined,
    /** Reads that repository's status again; resolves after a status that started after this call. */
    private readonly read: (root: string) => Promise<void>,
    /** The rows differ from those before, with no new state from git. */
    private readonly changed: () => void,
  ) {}

  /** Shows `changes` in the repository at `root` until the returned function is called; a second call does nothing. */
  show(root: string, ...changes: readonly ExpectedChange[]): () => void {
    const held = { root, changes };
    this.redrawn(root, () => this.pending.add(held));
    return () => {
      if (!this.pending.has(held)) return;
      this.redrawn(root, () => this.pending.delete(held));
      if (this.pending.size === 0) for (const go of this.waiting.splice(0)) go();
    };
  }

  /**
   * An action on one repository after the other. Every row shows its result from now on; with `asks`, a page that
   * each repository shows first, the rows of a repository wait until `act` calls `approved`.
   * `act` answers `done`; `failed`, when git refused it there; or `stop`, a cancel, which ends the rest too. The
   * rows of a repository where it did not happen are git's again at once, the others when their state is read.
   */
  async inTurn<T extends { readonly root: string; readonly changes: readonly ExpectedChange[] }>(
    each: readonly T[], act: (item: T, index: number, approved: () => void) => Promise<'done' | 'failed' | 'stop'>, asks = false,
  ): Promise<void> {
    const ends: ((() => void) | undefined)[] = each.map(({ root, changes }) => (asks ? undefined : this.show(root, ...changes)));
    const reads: Promise<void>[] = [];
    try {
      for (const [index, item] of each.entries()) {
        const outcome = await act(item, index, () => { ends[index] ??= this.show(item.root, ...item.changes); });
        if (outcome !== 'done') ends[index]?.();
        // A read that fails must not keep the caller from saying what git refused; the next refresh reads again.
        reads.push(this.read(item.root).catch(() => undefined).finally(ends[index]));
        if (outcome === 'stop') break;
      }
    } finally {
      for (const end of ends.slice(reads.length)) end?.();
      await Promise.all(reads);
    }
  }

  /** The status with every change under way in it, oldest first; what git reported when there is none. */
  statusOf(root: string, status: WorkingTreeStatus): WorkingTreeStatus {
    let shown = status;
    for (const held of this.pending) if (held.root === root) shown = held.changes.reduce(expectedStatus, shown);
    return shown;
  }

  /** Resolves with true once no action is under way: the state is then the one after each of them. With false when `signal` aborts first. */
  async settled(signal?: AbortSignal): Promise<boolean> {
    while (this.pending.size > 0 && !signal?.aborted) {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    }
    return !signal?.aborted;
  }

  /** The commands that wait in `inOrder`, oldest first: each ends when that command and those before it are over. */
  private readonly turns = new Map<string, Promise<unknown>>();

  /**
   * Runs `act`, a command that reads the state, once no action is under way and the commands that began to wait before
   * it are over. `key` names the command and its rows: the same one while it waits does nothing. `waits` is told of
   * the wait, and of the way to cancel it; a cancelled command does not run.
   */
  async inOrder<T>(key: string, act: () => Promise<T>, waits: (wait: Promise<boolean>, cancel: () => void) => void): Promise<T | undefined> {
    if (this.turns.has(key)) return undefined;
    const before = [...this.turns.values()].at(-1);
    if (before === undefined && this.pending.size === 0) return act();
    const cancel = new AbortController();
    let over!: () => void;
    this.turns.set(key, Promise.all([before, new Promise<void>((resolve) => { over = resolve; })]));
    try {
      const cancelled = new Promise<void>((resolve) => { cancel.signal.addEventListener('abort', () => resolve(), { once: true }); });
      const wait = Promise.race([before, cancelled]).then(() => this.settled(cancel.signal));
      waits(wait, () => cancel.abort());
      const go = await wait;
      this.turns.delete(key);
      return go ? await act() : undefined;
    } finally {
      this.turns.delete(key);
      over();
    }
  }

  /** Makes a change to what is held, and says so only when the rows differ for it. */
  private redrawn(root: string, act: () => void): void {
    const status = this.reported(root);
    const before = status && this.statusOf(root, status);
    act();
    if (status && before && !same(before, this.statusOf(root, status))) this.changed();
  }
}

const same = (a: WorkingTreeStatus, b: WorkingTreeStatus): boolean => a.entries.length === b.entries.length
  && a.entries.every((entry, at) => {
    const other = b.entries[at]!;
    return entry.path === other.path && entry.staged === other.staged && entry.unstaged === other.unstaged;
  });

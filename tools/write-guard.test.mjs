/**
 * The diff and merge views' writes — UT-DIF-118 (one at a time, a press while busy refused) and
 * UT-DIF-119 (the queue's per-repository busy event, which turns a view's writes off while another command runs).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { WriteGuard, writeText, WRITE_TEXT } from '../src/core/diff/write-guard.ts';
import { RepositoryQueue, affects } from '../src/core/git/queue.ts';

const REASON = 'Waiting: another git command runs in repo';

function guard(queued = () => null) {
  const posts = [];
  return { posts, guard: new WriteGuard((state) => posts.push(state), () => REASON, queued) };
}

const defer = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

/** @covers REQ-DIF-118 */
describe('UT-DIF-118 — a view writes once at a time, and a press while busy is refused, not queued', () => {
  it('posts the label at the start, each step, and idle at the end', async () => {
    const { posts, guard: g } = guard();
    const ran = await g.press('Saving…', async () => {
      g.say('Refreshing…');
    });
    expect(ran).toBe(true);
    expect(posts).toEqual([
      { label: 'Saving…', reason: null },
      { label: 'Refreshing…', reason: null },
      { label: null, reason: null },
    ]);
  });

  it('refuses a second press while the first runs, posting the state the page should follow', async () => {
    const { posts, guard: g } = guard();
    const held = defer();
    const writes = [];
    const first = g.press('Staging…', async () => {
      writes.push('first');
      await held.promise;
    });
    const second = await g.press('Staging…', async () => { writes.push('second'); });
    expect(second).toBe(false);
    held.resolve();
    expect(await first).toBe(true);
    expect(writes).toEqual(['first']);
    // The refusal's post is the running write's state, so the page that went busy on the press stays busy, marked
    // refused so the page reads the reason out again.
    expect(posts).toEqual([
      { label: 'Staging…', reason: null },
      { label: 'Staging…', reason: null, refused: true },
      { label: null, reason: null },
    ]);
    // The control: idle again, the next press runs.
    expect(await g.press('Staging…', async () => { writes.push('third'); })).toBe(true);
    expect(writes).toEqual(['first', 'third']);
  });

  it('is idle again after a write that throws', async () => {
    const { posts, guard: g } = guard();
    await expect(g.press('Saving…', async () => { throw new Error('EACCES'); })).rejects.toThrow('EACCES');
    expect(g.busy).toBe(false);
    expect(posts.at(-1)).toEqual({ label: null, reason: null });
  });

  it('refuses a press while another command holds the repository, with the reason', async () => {
    const { posts, guard: g } = guard();
    g.lock('index');
    expect(posts).toEqual([{ label: null, reason: REASON, tree: false }]);
    expect(await g.press('Saving…', async () => { throw new Error('ran'); })).toBe(false);
    expect(posts.at(-1)).toEqual({ label: null, reason: REASON, tree: false, refused: true });
    g.lock(null);
    expect(posts.at(-1)).toEqual({ label: null, reason: null });
    // The same state twice posts nothing.
    const count = posts.length;
    g.lock(null);
    expect(posts.length).toBe(count);
  });

  it('lets a save to the working file through a lock on the index, not one on the working tree', async () => {
    let lock = 'index';
    const { posts, guard: g } = guard(() => lock);
    const writes = [];
    g.lock(lock);
    expect(await g.press('Saving…', async () => { writes.push('index lock'); }, { file: true })).toBe(true);
    // The control: the same lock refuses a press that writes the index.
    expect(await g.press('Staging…', async () => { writes.push('arrow'); })).toBe(false);
    lock = 'tree';
    g.lock(lock);
    expect(posts.at(-1)).toEqual({ label: null, reason: REASON, tree: true });
    expect(await g.press('Saving…', async () => { writes.push('tree lock'); }, { file: true })).toBe(false);
    expect(posts.at(-1)).toEqual({ label: null, reason: REASON, tree: true, refused: true });
    expect(writes).toEqual(['index lock']);
  });

  it('runs the boxes\' held writes in turn under a lock, and ends locked while it holds', async () => {
    const { posts, guard: g } = guard(() => 'index');
    g.lock('index');
    const order = [];
    const first = defer();
    const a = g.hold('Staging…', async () => { order.push('a start'); await first.promise; order.push('a end'); });
    // The second box's write is chained after the first, as the host does per file.
    const b = g.hold('Staging…', async () => { await a; order.push('b'); });
    expect(posts.at(-1)).toEqual({ label: 'Staging…', reason: null });
    expect(await g.press('Saving…', async () => { order.push('press'); })).toBe(false);
    first.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(['a start', 'a end', 'b']);
    // Only after the last write: the lock that is still there, posted once.
    expect(posts.filter((post) => post.label === null && post.refused === undefined)).toEqual([{ label: null, reason: REASON, tree: false }, { label: null, reason: REASON, tree: false }]);
    expect(g.busy).toBe(true);
  });

  it('shows its own write over the lock its own commands make, and ends idle when nothing else is queued', async () => {
    let queued = 'index';
    const { posts, guard: g } = guard(() => queued);
    await g.press('Saving…', async () => {
      // The write's own `git add` makes the repository busy: no post, the label stays.
      g.lock('index');
      queued = null;
    });
    expect(posts).toEqual([{ label: 'Saving…', reason: null }, { label: null, reason: null }]);
    expect(g.busy).toBe(false);
  });

  it('ends a write locked when another command is still queued then', async () => {
    const { posts, guard: g } = guard(() => 'tree');
    await g.press('Saving…', async () => undefined);
    expect(posts.at(-1)).toEqual({ label: null, reason: REASON, tree: true });
    expect(g.busy).toBe(true);
  });

  it('runs a held write (the boxes) even while busy, and is idle only when the last one ends', async () => {
    const { posts, guard: g } = guard();
    const held = defer();
    const save = g.press('Saving…', () => held.promise);
    const boxes = g.hold('Staging…', async () => undefined);
    await boxes;
    expect(posts.at(-1)).toEqual({ label: 'Staging…', reason: null });
    held.resolve();
    await save;
    expect(posts.at(-1)).toEqual({ label: null, reason: null });
  });

  it('stays usable when posting to the page throws (a tab closed while its boxes are written)', async () => {
    let fail = true;
    const posts = [];
    const g = new WriteGuard((state) => { if (fail) throw new Error('Webview is disposed'); posts.push(state); }, () => REASON);
    let ran = false;
    await g.hold('Staging…', async () => { ran = true; });
    expect(ran).toBe(true);
    expect(g.busy).toBe(false);
    fail = false;
    expect(await g.press('Saving…', async () => undefined)).toBe(true);
    expect(posts).toEqual([{ label: 'Saving…', reason: null }, { label: null, reason: null }]);
  });

  it('reads the localised words from the page, English for what is missing or malformed', () => {
    expect(writeText('{"saving":"Speichern…"}')).toMatchObject({ saving: 'Speichern…', staging: 'Staging…', refreshing: 'Refreshing…', waiting: 'Waiting…' });
    expect(writeText('not json')).toMatchObject({ saving: WRITE_TEXT.saving.message, staging: 'Staging…', refreshing: 'Refreshing…' });
    // DESIGN §8.1's tooltip shape, <State>: <what to wait for>.
    expect(writeText('').savingWhy).toBe('Saving: wait for the save to finish');
    expect(writeText('{"saving":3}').saving).toBe('Saving…');
  });
});

/** @covers REQ-DIF-119 */
describe('UT-DIF-119 — the queue tells when a repository is locked by a write, and when it has stayed lower', () => {
  afterEach(() => vi.useRealTimers());

  it('fires the lock at the first job and null once the queue stayed empty, per repository', async () => {
    vi.useFakeTimers();
    const queue = new RepositoryQueue(50);
    const seen = [];
    queue.onBusy((key, lock) => seen.push([key, lock]));
    const held = defer();
    const a = queue.run('/one', () => held.promise);
    const b = queue.run('/one', async () => undefined);
    expect(seen).toEqual([['/one', 'tree']]);
    expect(queue.busyAt('/one')).toBe('tree');
    expect(queue.busyAt('/two')).toBe(null);
    held.resolve();
    await Promise.all([a, b]);
    await vi.advanceTimersByTimeAsync(0);
    // busyAt is the lock now, lower than the last event's over the grace (a view asks it as its own write ends).
    expect(queue.busyAt('/one')).toBe(null);
    expect(seen).toEqual([['/one', 'tree']]);
    await vi.advanceTimersByTimeAsync(50);
    expect(seen).toEqual([['/one', 'tree'], ['/one', null]]);
  });

  it('keeps a chain of awaited commands one busy period, and tells each start', async () => {
    vi.useFakeTimers();
    const queue = new RepositoryQueue(50);
    const seen = [];
    queue.onBusy((key, lock) => seen.push(lock));
    await queue.run('/one', async () => undefined, '', 'index');
    await vi.advanceTimersByTimeAsync(10);
    await queue.run('/one', async () => undefined, '', 'index');
    await vi.advanceTimersByTimeAsync(49);
    expect(seen).toEqual(['index', 'index']);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual(['index', 'index', null]);
  });

  it('locks nothing for a fetch or a kept ref, and rises from the index to the working tree at once', async () => {
    vi.useFakeTimers();
    const queue = new RepositoryQueue(50);
    const seen = [];
    queue.onBusy((key, lock) => seen.push(lock));
    const fetch = defer();
    const fetching = queue.run('/one', () => fetch.promise, 'fetch', affects(['fetch', '--progress']));
    expect(queue.busyAt('/one')).toBe(null);
    const add = queue.run('/one', async () => undefined, 'add', affects(['add', '--', 'a.txt']));
    expect(seen).toEqual(['index']);
    const checkout = queue.run('/one', async () => undefined, 'checkout', affects(['checkout', 'main']));
    expect(seen).toEqual(['index', 'tree']);
    fetch.resolve();
    await Promise.all([fetching, add, checkout]);
    await vi.advanceTimersByTimeAsync(50);
    expect(seen).toEqual(['index', 'tree', null]);
    // The control: a fetch alone never fires.
    seen.length = 0;
    await queue.run('/one', async () => undefined, 'fetch', 'refs');
    await vi.advanceTimersByTimeAsync(50);
    expect(seen).toEqual([]);
  });

  it('stops counting a job cancelled while it waits at once, and only once', async () => {
    vi.useFakeTimers();
    const queue = new RepositoryQueue(50);
    const seen = [];
    queue.onBusy((key, lock) => seen.push(lock));
    const ahead = defer();
    const fetching = queue.run('/one', () => ahead.promise, 'fetch', 'refs');
    const cancel = new AbortController();
    const commit = queue.run('/one', async () => 'skipped', 'commit', 'tree', cancel.signal);
    expect(queue.busyAt('/one')).toBe('tree');
    cancel.abort();
    expect(queue.busyAt('/one')).toBe(null);
    await vi.advanceTimersByTimeAsync(50);
    expect(seen).toEqual(['tree', null]);
    ahead.resolve();
    await Promise.all([fetching, commit]);
    await vi.advanceTimersByTimeAsync(50);
    // Not dropped a second time when it settles: the next index job still locks the index.
    const add = defer();
    const adding = queue.run('/one', () => add.promise, 'add', 'index');
    expect(queue.busyAt('/one')).toBe('index');
    add.resolve();
    await adding;
    // The control: a job cancelled after it started counts until it settles.
    const running = defer();
    const late = new AbortController();
    const started = queue.run('/one', () => running.promise, 'checkout', 'tree', late.signal);
    await vi.advanceTimersByTimeAsync(0);
    late.abort();
    expect(queue.busyAt('/one')).toBe('tree');
    running.resolve();
    await started;
    await vi.advanceTimersByTimeAsync(0);
    expect(queue.busyAt('/one')).toBe(null);
  });

  it('tells what a command can change from its subcommand and options', () => {
    expect(affects(['fetch', '--progress'])).toBe('refs');
    expect(affects(['update-ref', '--end-of-options', 'refs/gongjubao/undo/1-abc', 'abc'])).toBe('refs');
    expect(affects(['update-ref', '-d', 'HEAD'])).toBe('index');
    expect(affects(['update-ref', '--end-of-options', 'refs/heads/main', 'abc'])).toBe('index');
    expect(affects(['add', '--', 'a'])).toBe('index');
    // A file can have the name of an option.
    expect(affects(['rm', '-f', '--', '--cached'])).toBe('tree');
    expect(affects(['restore', '--', '--staged'])).toBe('tree');
    expect(affects(['restore', '--staged', '--', '--worktree'])).toBe('index');
    // A commit runs hooks (pre-commit, lint-staged), which may stash, rewrite and restore the working tree.
    expect(affects(['commit', '-m', 'x'])).toBe('tree');
    // Leading `-c k=v` pairs (the gated commit's `core.hooksPath`) do not change what the command is.
    expect(affects(['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'x'])).toBe('tree');
    expect(affects(['-c', 'core.autocrlf=false', 'add', '--', 'a'])).toBe('index');
    expect(affects(['-c', 'x=y', '-c', 'z=w', 'fetch', '--progress'])).toBe('refs');
    expect(affects(['-c', 'x=y', 'reset', '--hard', 'HEAD'])).toBe('tree');
    // Objects only: no ref, no index, no file.
    expect(affects(['hash-object', '-w', '--stdin'])).toBe('refs');
    expect(affects(['reset', '-q', '--', 'a'])).toBe('index');
    expect(affects(['reset', '--hard', 'HEAD'])).toBe('tree');
    expect(affects(['restore', '--staged', '--', 'a'])).toBe('index');
    expect(affects(['restore', '--staged', '--worktree', '--', 'a'])).toBe('tree');
    expect(affects(['apply', '--cached', '-'])).toBe('index');
    expect(affects(['apply', '-'])).toBe('tree');
    expect(affects(['rm', '--cached', 'a'])).toBe('index');
    expect(affects(['checkout', 'main'])).toBe('tree');
    expect(affects(['stash', 'push'])).toBe('tree');
    // Not in a list: the working tree, so a new command locks too much rather than too little.
    expect(affects(['frobnicate'])).toBe('tree');
  });

  it('stops telling a disposed listener, and one listener\'s throw stops nothing', async () => {
    vi.useFakeTimers();
    const queue = new RepositoryQueue(0);
    const seen = [];
    const gone = queue.onBusy(() => { throw new Error('listener'); });
    const kept = queue.onBusy((key, lock) => seen.push(lock));
    await queue.run('/one', async () => 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['tree', null]);
    gone.dispose();
    kept.dispose();
    await queue.run('/one', async () => 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['tree', null]);
  });
});

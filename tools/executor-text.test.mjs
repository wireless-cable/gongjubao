/**
 * `GitExecutor.textOrNull`: stdout when git succeeded, `null` when it
 * failed — the distinction the stash and conflict adapters would each keep a private copy for.
 *
 * Tier 1: a fake child, no git (REQ-TST-001).
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { GitExecutor } from '../src/git/executor.ts';

function child(stdout, code) {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stdout.setEncoding = () => {};
  c.stderr = new EventEmitter();
  c.stderr.setEncoding = () => {};
  c.stdin = { end: () => {}, on: () => c.stdin };
  c.kill = () => {};
  setImmediate(() => {
    if (stdout) c.stdout.emit('data', stdout);
    c.emit('close', code, null);
  });
  return c;
}

describe('the executor\'s textOrNull', () => {
  it('returns stdout untrimmed when git succeeds', async () => {
    const executor = new GitExecutor('git', () => child('stash@{0}\0msg\n', 0));
    expect(await executor.textOrNull(['stash', 'list'], { cwd: '/repo' })).toBe('stash@{0}\0msg\n');
  });

  it('returns null, not the empty string, when git fails', async () => {
    // The control for the distinction: `text` answers '' for the same failure.
    const executor = new GitExecutor('git', () => child('', 128));
    expect(await executor.textOrNull(['log', '-1'], { cwd: '/repo' })).toBe(null);
    expect(await executor.text(['log', '-1'], { cwd: '/repo' })).toBe('');
  });

  it('answers the empty string for a command that succeeded with no output', async () => {
    const executor = new GitExecutor('git', () => child('', 0));
    expect(await executor.textOrNull(['stash', 'list'], { cwd: '/repo' })).toBe('');
  });
});

describe('a working folder that is not there', () => {
  /** What spawn does with a missing cwd: an `error` event, ENOENT, and the message "spawn git ENOENT". */
  const failing = () => {
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stdout.setEncoding = () => {};
    c.stderr = new EventEmitter();
    c.stderr.setEncoding = () => {};
    c.stdin = { end: () => {}, on: () => c.stdin };
    c.kill = () => {};
    setImmediate(() => c.emit('error', Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })));
    return c;
  };

  it('is a failed run that names the folder, not a rejection that reads as "git not found"', async () => {
    const executor = new GitExecutor('git', failing);
    const result = await executor.run(['rev-parse', '--show-toplevel'], { cwd: '/no/such/folder-77' });
    expect(result.exitCode).toBe(128);
    expect(result.stderr).toBe('The folder /no/such/folder-77 does not exist, so git was not run there.');
    expect(await executor.text(['rev-parse', '--show-toplevel'], { cwd: '/no/such/folder-77' })).toBe('');
  });

  it('still rejects when the folder is there, where ENOENT is git itself missing (the control)', async () => {
    const executor = new GitExecutor('git', failing);
    await expect(executor.run(['version'], { cwd: process.cwd() })).rejects.toThrow(/spawn git ENOENT/);
  });
});

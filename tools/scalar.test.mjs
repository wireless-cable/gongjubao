/**
 * Scalar — UT-GIT-060, UT-GIT-062.
 *
 * Tier 1: no `vscode`, no spawned git or scalar. What `scalar` itself does was measured on git 2.56
 * in a throwaway HOME with the OS scheduler replaced (see src/core/git/scalar.ts); IT-GIT-060 runs it.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import {
  SCALAR_REPOSITORY_KEYS, SCALAR_MAINTENANCE_KEYS, SCALAR_TASKS, registerArgs, unregisterArgs, reconfigureArgs, runArgs,
  cloneArgs, clonedWorkingTree, scalarCandidates, configuredRoots, names, SCALAR_SCHEDULING_TASKS, refusedCloneUrl,
} from '../src/core/git/scalar.ts';

/** @covers REQ-GIT-060 */
describe('UT-GIT-060 — the Scalar commands GongJuBao runs', () => {
  it('registers without background maintenance unless asked, always naming the repository', () => {
    expect(registerArgs('/r', false)).toEqual(['register', '--no-maintenance', '/r']);
    expect(registerArgs('/r', true)).toEqual(['register', '--maintenance', '/r']);
    expect(unregisterArgs('/r')).toEqual(['unregister', '/r']);
    expect(reconfigureArgs('/r')).toEqual(['reconfigure', '/r']);
    expect(runArgs('all', '/r')).toEqual(['run', 'all', '/r']);
  });

  it('offers the tasks 2.56 lists, all last, and marks the two that schedule maintenance', () => {
    expect(SCALAR_TASKS).toEqual(['commit-graph', 'loose-objects', 'pack-files', 'fetch', 'config', 'all']);
    expect(SCALAR_SCHEDULING_TASKS).toEqual(['config', 'all']);
  });

  it('refuses a clone URL that starts with a dash, and only that (control)', () => {
    expect(refusedCloneUrl('--upload-pack=touch /tmp/x')).toBe(true);
    expect(refusedCloneUrl('-x')).toBe(true);
    expect(refusedCloneUrl('https://example.com/a-b.git')).toBe(false);
    expect(refusedCloneUrl('/srv/repo')).toBe(false);
  });

  it('names the measured keys, maintenance ones only with maintenance', () => {
    expect(SCALAR_REPOSITORY_KEYS).toHaveLength(25);
    expect(SCALAR_REPOSITORY_KEYS).toContain('core.fsmonitor');
    expect(SCALAR_REPOSITORY_KEYS.some((key) => key.startsWith('maintenance.'))).toBe(false);
    expect(SCALAR_MAINTENANCE_KEYS).toEqual(['maintenance.auto', 'maintenance.strategy']);
  });

  it('clones without maintenance by default, the URL after --, and opens <enlistment>/src', () => {
    const base = { url: '-oops', enlistment: '/p/e', maintenance: false, full: false, noSrc: false };
    expect(cloneArgs(base)).toEqual(['clone', '--no-maintenance', '--', '-oops', '/p/e']);
    expect(cloneArgs({ ...base, maintenance: true, full: true, noSrc: true, branch: 'b' }))
      .toEqual(['clone', '--maintenance', '--full-clone', '--no-src', '--branch', 'b', '--', '-oops', '/p/e']);
    expect(clonedWorkingTree(base, posix.join)).toBe('/p/e/src');
    expect(clonedWorkingTree({ ...base, noSrc: true }, posix.join)).toBe('/p/e');
  });

  it('looks for scalar beside the git in use, then on PATH', () => {
    expect(scalarCandidates('/usr/bin/git', false, posix.dirname, posix.join)).toEqual(['/usr/bin/scalar', 'scalar']);
    expect(scalarCandidates('C:\\Git\\cmd\\git.exe', true, win32.dirname, win32.join)).toEqual(['C:\\Git\\cmd\\scalar.exe', 'scalar.exe']);
    expect(scalarCandidates('git', false, posix.dirname, posix.join)).toEqual(['scalar']);
  });

  it('reads the registered roots and matches a repository by its root', () => {
    const roots = configuredRoots('/a/r\n/b/s/\n\n');
    expect(roots).toEqual(['/a/r', '/b/s/']);
    expect(names(roots, '/a/r', false)).toBe(true);
    expect(names(roots, '/b/s', false)).toBe(true);
    expect(names(roots, '/a/R', false)).toBe(false);
    expect(names(['C:/Src/R'], 'c:\\src\\r', true)).toBe(true);
    // The control: a different repository under the same parent is not registered.
    expect(names(roots, '/a/r2', false)).toBe(false);
  });
});

/** @covers REQ-GIT-062 */
describe('UT-GIT-062 — scalar delete is not offered', () => {
  const sources = (dir) => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });

  it('no source passes delete to scalar, and the manifest has no such command', () => {
    const scalarSources = sources(join(import.meta.dirname, '..', 'src')).filter((path) => /scalar/i.test(readFileSync(path, 'utf8')));
    expect(scalarSources.length).toBeGreaterThan(1);
    for (const path of scalarSources) {
      expect(readFileSync(path, 'utf8'), path).not.toMatch(/['"`]delete['"`]/);
    }
    const manifest = readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8');
    expect(manifest).not.toMatch(/scalar[A-Za-z]*Delete|scalarDelete/i);
  });

  it('the check would see a delete argument (control)', () => {
    expect("['delete', root]").toMatch(/['"`]delete['"`]/);
  });
});

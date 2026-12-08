/**
 * What the untrusted argv and environment must say about a repository's drivers, and what
 * every argv must say about git's output encoding — UT-ARC-041, UT-GIT-020.
 *
 * Tier 1, pure: `invocation.ts` builds strings and spawns nothing. Both behaviours here were
 * measured against real git 2.56; this file pins the
 * argument and environment shapes that measurement showed to be the cure.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  BASE_CONFIG, baseArgs, DRIVER_QUERY, parseDriverKeys, driverOverrides, buildEnvironment, REPOSITORY_LOCATION_VARIABLES,
} from '../src/core/git/invocation.ts';

/** @covers REQ-ARC-041 */
describe('UT-ARC-041 — a required filter is switched off, not merely emptied', () => {
  // `git lfs install` writes `filter.lfs.required = true` to the global config. With the
  // clean emptied and `required` left standing, git says `clean filter 'lfs' failed` and
  // `status` exits 128 on a stale file — measured — so every untrusted LFS clone lost the
  // one surface the manifest promises.
  it('asks git for the required flag along with the programs', () => {
    const pattern = new RegExp(DRIVER_QUERY[DRIVER_QUERY.length - 1]);
    expect(pattern.test('filter.lfs.required')).toBe(true);
    expect(pattern.test('filter.lfs.clean')).toBe(true);
    expect(pattern.test('filter.lfs.process')).toBe(true);
    // Not every filter key: `required` is the only non-program one that can fail a read.
    expect(pattern.test('filter.lfs.anything')).toBe(false);
  });

  it('turns required off by name, because an empty value reads as true', () => {
    const keys = parseDriverKeys('filter.lfs.clean\ngit-lfs clean -- %f\0filter.lfs.required\ntrue\0');
    const env = driverOverrides(keys, {});
    expect(env).toEqual({
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'filter.lfs.clean', GIT_CONFIG_VALUE_0: '',
      GIT_CONFIG_KEY_1: 'filter.lfs.required', GIT_CONFIG_VALUE_1: 'false',
    });
  });

  it('keeps the other values as they were: programs emptied, textconv passed through', () => {
    const env = driverOverrides(['diff.x.textconv', 'filter.y.process'], {});
    expect(env.GIT_CONFIG_VALUE_0).toBe('cat');
    expect(env.GIT_CONFIG_VALUE_1).toBe('');
  });
});

/** @covers REQ-GIT-020 */
describe('UT-GIT-020 — git is told which encoding to write its output in', () => {
  // `i18n.logOutputEncoding = UTF-16` in a repository's config put a NUL after every byte
  // of `log -z`: 46 NULs for one commit where the format has 2 (measured). Every
  // NUL-delimited parser in the extension then reads garbage, trusted or not.
  it('pins UTF-8 in the base configuration, trusted and untrusted alike', () => {
    expect(BASE_CONFIG).toContain('i18n.logOutputEncoding=UTF-8');
    for (const trusted of [true, false]) {
      const args = baseArgs(trusted);
      const at = args.indexOf('i18n.logOutputEncoding=UTF-8');
      expect(at, `trusted=${trusted}`).toBeGreaterThan(0);
      expect(args[at - 1]).toBe('-c');
    }
  });
});

/** @covers REQ-GIT-020 */
describe('UT-GIT-020 — the host\'s shell cannot move the repository git runs in', () => {
  // Measured: with `GIT_DIR` exported, `status` in one folder reported
  // another repository's index against that folder's files; with `GIT_WORK_TREE` too, the
  // whole parent; with a stray `GIT_INDEX_FILE`, every file deleted and untracked.
  const exported = Object.fromEntries(REPOSITORY_LOCATION_VARIABLES.map((key) => [key, `/elsewhere/${key}`]));

  it('drops every repository-locating variable the parent exported', () => {
    const env = buildEnvironment({ PATH: '/usr/bin', HOME: '/home/u', ...exported }, 'read');
    for (const key of REPOSITORY_LOCATION_VARIABLES) expect(env, key).not.toHaveProperty(key);
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/home/u');
  });

  it('drops the shell\'s glob and icase pathspec settings, which git refuses beside literal ones', () => {
    const env = buildEnvironment({ GIT_GLOB_PATHSPECS: '1', GIT_NOGLOB_PATHSPECS: '1', GIT_ICASE_PATHSPECS: '1' }, 'mutate');
    expect(env.GIT_LITERAL_PATHSPECS).toBe('1');
    for (const key of ['GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS']) expect(env, key).not.toHaveProperty(key);
  });

  it('refuses them through an override as well', () => {
    const env = buildEnvironment({}, 'mutate', { GIT_DIR: '/elsewhere/.git', GIT_WORK_TREE: '/elsewhere' });
    expect(env).not.toHaveProperty('GIT_DIR');
    expect(env).not.toHaveProperty('GIT_WORK_TREE');
  });

  it('leaves the variables that only bound discovery or name the user\'s own files', () => {
    const env = buildEnvironment({ GIT_CEILING_DIRECTORIES: '/home', GIT_CONFIG_GLOBAL: '/home/u/.gitconfig' }, 'read');
    expect(env.GIT_CEILING_DIRECTORIES).toBe('/home');
    expect(env.GIT_CONFIG_GLOBAL).toBe('/home/u/.gitconfig');
  });
});

/** @covers REQ-GIT-001 */
describe('UT-GIT-001 — a configured git path is absolute before it is checked or spawned', () => {
  // Measured: `isExecutable('bin/git')` looks in the extension host's working
  // directory; `spawn('bin/git', …, { cwd: repository })` runs the repository's own file. The
  // adapter resolves the configured path once, so the check and the spawn name the same file.
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'git', 'locator.ts'), 'utf8');

  it('resolves both the override and the built-in setting', () => {
    expect(source).toMatch(/override: absolute\(read<string \| null>\('git\.path'/);
    expect(source).toMatch(/builtIn: absolute\(vscode\.workspace\.getConfiguration\('git'/);
    expect(source).toContain("import { delimiter, join, resolve } from 'node:path';");
  });
});


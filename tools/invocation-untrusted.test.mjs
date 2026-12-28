/**
 * What the untrusted argv and environment must say about a repository's drivers, and what
 * every argv must say about git's output encoding — UT-ARC-041, UT-GIT-020.
 *
 * Tier 1, pure: `invocation.ts` builds strings and spawns nothing. Both behaviours here were
 * measured against real git 2.56; this file pins the
 * argument and environment shapes that measurement showed to be the cure.
 */

import { describe, it, expect } from 'vitest';
import {
  BASE_CONFIG, baseArgs, mayRebase, DRIVER_QUERY, parseDriverKeys, driverOverrides, buildEnvironment, REPOSITORY_LOCATION_VARIABLES, withAbsolutePath,
} from '../src/core/git/invocation.ts';
import { commentMarkerRefusal } from '../src/core/commit/message.ts';
import { renderMessage } from '../src/core/l10n/render.ts';

/** @covers REQ-ARC-041 */
describe('UT-ARC-041 — git looks its helpers up in absolute folders only', () => {
  it('drops the relative and the empty entries of PATH, and an empty PATH', () => {
    expect(withAbsolutePath({ PATH: '.:bin:/usr/bin::/bin:', A: '.:x' }, 'linux')).toEqual({ PATH: '/usr/bin:/bin', A: '.:x' });
    expect(withAbsolutePath({ PATH: '.:bin', A: '1' }, 'linux')).toEqual({ A: '1' });
    expect(withAbsolutePath({ Path: '.;C:\\Windows;bin' }, 'win32')).toEqual({ Path: 'C:\\Windows' });
  });
});

describe('UT-ARC-041 — a required filter is switched off, not merely emptied', () => {
  // `git lfs install` writes `filter.lfs.required = true` to the global config. With the
  // clean emptied and `required` left standing, git says `clean filter 'lfs' failed` and
  // `status` exits 128 on a stale file — measured — so every untrusted LFS clone lost the
  // one surface the manifest promises.
  const listed = (...names) => parseDriverKeys(Buffer.from(names.map((name) => `${name}\0`).join('')));

  it('takes the required flag along with the programs, and no other key of a filter', () => {
    const keys = ['filter.lfs.required', 'filter.lfs.clean', 'filter.lfs.process'];
    expect(listed(...keys, 'filter.lfs.anything', 'diff.noprefix', 'diff.x.xfuncname', 'hook.jobs')).toEqual(keys);
    const pattern = new RegExp(DRIVER_QUERY[DRIVER_QUERY.length - 1]);
    for (const key of [...keys, 'diff.x.command', 'merge.x.driver', 'hook.x.command']) expect(pattern.test(key), key).toBe(true);
  });

  it('turns required off by name, because an empty value reads as true', () => {
    const env = driverOverrides(listed('filter.lfs.clean', 'filter.lfs.required'), {});
    expect(env).toEqual({
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'filter.lfs.clean', GIT_CONFIG_VALUE_0: '',
      GIT_CONFIG_KEY_1: 'filter.lfs.required', GIT_CONFIG_VALUE_1: 'false',
    });
  });

  it('takes a driver of any name: empty, with dots, with a line separator', () => {
    // `[filter ""]` is the key `filter..clean`, and the attribute `filter=` selects it: measured, its program ran.
    const keys = ['filter..clean', 'diff..textconv', 'merge..driver', 'filter.a.b.clean', 'filter.a\u2028b.clean', 'filter.a\rb.clean', 'filter.\ufffd.clean'];
    expect(listed(...keys)).toEqual(keys);
  });

  it('answers null, and not a list with a hole, for a name that is not UTF-8 or a list too long for a process', () => {
    expect(parseDriverKeys(Buffer.from('filter.ok.clean\0filter.\xff.clean\0', 'latin1'))).toBeNull();
    expect(parseDriverKeys(Buffer.from('hook.\xff.command\0', 'latin1'))).toBeNull();
    // A key that runs nothing is not given back to git, so its name does not matter.
    expect(parseDriverKeys(Buffer.from('diff.\xff.xfuncname\0', 'latin1'))).toEqual([]);
    expect(listed(`filter.${'n'.repeat(20_000)}.clean`)).toBeNull();
  });

  it('switches each configured hook off one time, whichever of its keys is listed, and a textconv cache with its driver', () => {
    const keys = listed('hook.x.event', 'hook.x.command', 'hook..command', 'diff.x.cachetextconv');
    expect(keys).toEqual(['hook.x.enabled', 'hook..enabled', 'diff.x.cachetextconv']);
    const env = driverOverrides(keys, {});
    expect([0, 1, 2].map((n) => env[`GIT_CONFIG_VALUE_${n}`])).toEqual(['false', 'false', 'false']);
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
    expect(BASE_CONFIG).toContain('log.showSignature=false');
    // A format with a newline puts the text of a commit in the todo of a rebase as a line of its own.
    expect(BASE_CONFIG).toContain('rebase.instructionFormat=%s');
    for (const trusted of [true, false]) {
      const args = baseArgs(trusted);
      const at = args.indexOf('i18n.logOutputEncoding=UTF-8');
      expect(at, `trusted=${trusted}`).toBeGreaterThan(0);
      expect(args[at - 1]).toBe('-c');
    }
  });

  it('starts no rebase with a comment marker that git can read as a command of the todo', () => {
    const says = (...records) => { const refusal = commentMarkerRefusal(records.map(([key, value]) => `core.comment${key}\n${value}\0`).join('')); return refusal && renderMessage(refusal, (pattern) => pattern, 'en'); };
    for (const marker of ['x touch f #', 'exec  touch f #', ' exec touch f #', '\tx touch f #', 'x', 'X', 'reset main #']) {
      expect(says(['string', marker]), marker).toContain(`"${marker}" (core.commentChar or core.commentString)`);
      expect(says(['char', marker]), marker).toContain('core.commentChar');
    }
    for (const marker of ['#', ';', '//', '%', ';x touch f #', '# exec touch f', 'auto', 'AUTO']) expect(says(['char', marker]), marker).toBeNull();
    expect(says()).toBeNull();
    // An older git does not know the second key, and takes the first.
    expect(says(['char', 'x'], ['string', ';'])).toContain('"x"');
    expect(commentMarkerRefusal(null)).not.toBeNull();
  });

  it('asks for the marker only before what can rebase, and never on a way out', () => {
    const yes = [['rebase', 'main'], ['rebase', '--continue'], ['rebase', '--skip'], ['-c', 'a.b=c', 'rebase', 'main'], ['pull'], ['pull', '--rebase'], ['pull', '--no-rebase', '--rebase=merges'], ['submodule', 'update', '--init', '--', 'lib'],
      // A branch or a folder with the name of an option.
      ['rebase', '--end-of-options', '--abort'], ['submodule', 'update', '--', '--checkout']];
    const no = [['rebase', '--abort'], ['rebase', '--quit'], ['pull', '--no-rebase'], ['submodule', 'update', '--checkout', '--', 'lib'], ['merge', 'rebase'], ['status'], []];
    expect(yes.map(mayRebase)).toEqual(yes.map(() => true));
    expect(no.map(mayRebase)).toEqual(no.map(() => false));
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

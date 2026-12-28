/**
 * UT-TST-065 — the upcoming git: which commit, built once, and the git of the system when there is none.
 *
 * @covers REQ-TST-065
 */
import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { commitOf, gitNextEnv, stepEnv, upcomingGit } from './git-next.mjs';
import { mustUseUpcomingGit } from '../tests/integration/support/upcoming-git.ts';

const COMMIT = 'c2804fe74758b16a89ea57ae9ee836f76070ff36';
const BUILT = { version: '3.0.0.next.20261224.gc2804fe7', date: '2026-12-24' };

/** `upcomingGit` on an empty cache of its own, with stand-ins for the network and the build. */
function setup() {
  const cache = mkdtempSync(join(tmpdir(), 'ut-tst-065-'));
  const say = vi.fn();
  const options = { env: { GONGJUBAO_TEST_CACHE: cache }, say, find: vi.fn(async () => COMMIT), make: vi.fn(async () => BUILT) };
  return { cache, say, options, prefix: join(cache, 'git-next', COMMIT), end: () => rmSync(cache, { recursive: true, force: true }) };
}

/** @covers REQ-TST-065 */
describe('UT-TST-065 — the upcoming git', () => {
  it('takes the commit of the branch next, and nothing that is not a commit', () => {
    expect(commitOf(`${'a'.repeat(40)}\trefs/heads/master\n${COMMIT}\trefs/heads/next\n`)).toBe(COMMIT);
    expect(() => commitOf('')).toThrow('names no commit');
    expect(() => commitOf(`${'a'.repeat(40)}\trefs/heads/next-1\n`)).toThrow('names no commit');
    expect(() => commitOf('../../x\trefs/heads/next\n')).toThrow('names no commit');
  });

  it('builds a commit once, and a new commit again', async () => {
    const { options, prefix, say, end } = setup();
    try {
      const git = { ...BUILT, commit: COMMIT, prefix, bin: join(prefix, 'bin') };
      expect(await upcomingGit(options)).toEqual(git);
      expect(await upcomingGit(options)).toEqual(git);
      expect(options.make.mock.calls).toEqual([[COMMIT, prefix]]);
      expect(say).toHaveBeenLastCalledWith(expect.stringMatching(/git 3\.0\.0\.next\S+ \(next at c2804fe7 of 2026-12-24/));
      options.find.mockResolvedValue('b'.repeat(40));
      expect((await upcomingGit(options)).commit).toBe('b'.repeat(40));
      expect(options.make).toHaveBeenCalledTimes(2);
    } finally { end(); }
  });

  it('gives the git of the system and one line with the reason: no network, or a failed build, which is tried again', async () => {
    const { options, prefix, say, end } = setup();
    try {
      options.find.mockRejectedValueOnce(new Error('Could not resolve host\nmore'));
      expect(await upcomingGit(options)).toBeNull();
      options.make.mockRejectedValueOnce(new Error('the build of c2804fe7 failed'));
      expect(await upcomingGit(options)).toBeNull();
      expect(say.mock.calls).toEqual([
        ['git-next: no upcoming git, this run uses the git of the system: Could not resolve host'],
        ['git-next: no upcoming git, this run uses the git of the system: the build of c2804fe7 failed'],
      ]);
      expect([existsSync(prefix), existsSync(`${prefix}.lock`)]).toEqual([false, false]);
      expect((await upcomingGit(options)).commit).toBe(COMMIT);
    } finally { end(); }
  });

  it('takes the answer that the run handed down, with no network and no build', async () => {
    const { options, prefix, end } = setup();
    try {
      await upcomingGit(options);
      options.find.mockClear();
      options.make.mockClear();
      expect((await upcomingGit({ ...options, env: { GONGJUBAO_GIT_NEXT: prefix } })).bin).toBe(join(prefix, 'bin'));
      expect(await upcomingGit({ ...options, env: { GONGJUBAO_GIT_NEXT: 'system' } })).toBeNull();
      expect([options.find, options.make].map((each) => each.mock.calls.length)).toEqual([0, 0]);
    } finally { end(); }
  });

  it('puts its folder first in PATH, names no default format, and changes nothing without one', () => {
    expect(gitNextEnv({ bin: '/c/bin', prefix: '/c' }, { PATH: '/usr/bin' })).toEqual({ PATH: `/c/bin${delimiter}/usr/bin`, GONGJUBAO_GIT_NEXT: '/c' });
    expect(gitNextEnv(null)).toEqual({});
  });

  it('fails a run whose PATH lost the upcoming git, and names the git that it found', () => {
    const used = (extension, tests) => () => ({ extension, tests });
    expect(() => mustUseUpcomingGit('/c', used('/c/bin/git', '/c/bin/git'))).not.toThrow();
    expect(() => mustUseUpcomingGit('/c', used('/usr/bin/git', '/c/bin/git'))).toThrow('extension must run the upcoming git in /c, not /usr/bin/git');
    expect(() => mustUseUpcomingGit('/c', used('/c/bin/git', '/usr/bin/git'))).toThrow('tests must run the upcoming git in /c, not /usr/bin/git');
    for (const none of ['system', undefined]) expect(() => mustUseUpcomingGit(none, used('/usr/bin/git', '/usr/bin/git'))).not.toThrow();
  });

  it('gives the download and the build no secret of the user, and the build no way to the network', () => {
    const env = { PATH: '/usr/bin', HOME: '/home/me', GITHUB_TOKEN: 't', SSH_AUTH_SOCK: '/s', SSH_ASKPASS: '/a', GIT_DIR: '/g', CARGO_REGISTRY_TOKEN: 't', https_proxy: 'http://p' };
    const build = stepEnv('/h', { env });
    expect(Object.keys(build).sort()).toEqual(['CARGO_NET_OFFLINE', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_TERMINAL_PROMPT', 'HOME', 'PATH', 'RUSTUP_HOME']);
    expect(build.HOME).toBe('/h');
    expect(stepEnv('/h', { env, network: true })).toEqual({ ...build, https_proxy: 'http://p' });
  });
});

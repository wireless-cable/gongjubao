/** UT-HIS-029 — which submodules a new worktree gets, read from git's own output. */
import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inTheWay, isClonedFrom } from '../src/branches/submodules.ts';
import { render } from './render.mjs';
import { initialisedSubmodules, submoduleNames, gitlinks, isPartialClone, fillSubmoduleArgs, isWorktreeRecord, shownAddress, submoduleAddress } from '../src/core/branches/submodules.ts';

/** @covers REQ-HIS-020 */
describe('UT-HIS-029 — the submodules that the user has initialised', () => {
  it('takes a URL in the configuration, and not one that is switched off or whose name leads out of modules/', () => {
    const config = [
      'submodule.a.b.url\nhttps://h/a', 'submodule.off.url\nu', 'submodule.off.active\nfalse', 'submodule.none.url\nu', 'submodule.none.update\nnone',
      'submodule.on.url\nu', 'submodule.on.active', 'submodule.x/../../y.url\nu', 'submodule.x..y.url\nu', 'submodule.new.active\ntrue', '',
    ].join('\0');
    expect([...initialisedSubmodules(config)]).toEqual([['a.b', 'https://h/a'], ['on', 'u'], ['x..y', 'u']]);
    expect(isPartialClone(config)).toBe(false);
    expect(isPartialClone('remote.origin.promisor\ntrue\0')).toBe(true);
  });

  it('reads names by path, and the gitlinks without those outside a sparse checkout', () => {
    expect([...submoduleNames('submodule.a.b.path\nlib/a b\0')]).toEqual([['lib/a b', 'a.b']]);
    // git takes `evil` for y in the first, and clones from its URL in the commit (measured on git 2.56).
    const paths = (...pairs) => submoduleNames(pairs.map(([name, path]) => `submodule.${name}.path\n${path}\0`).join(''));
    expect([...paths(['evil', 'x'], ['trusted', 'y'], ['evil', 'y'], ['other', 'z'])]).toEqual([['z', 'other']]);
    expect([...paths(['evil', 'y'], ['trusted', 'x'], ['trusted', 'y'])]).toEqual([]);
    const oid = 'a'.repeat(40);
    expect(gitlinks(`H 100644 ${oid} 0\tf\0H 160000 ${oid} 0\tlib/a b\0S 160000 ${oid} 0\tout\0`)).toEqual([{ path: 'lib/a b', commit: oid }]);
  });

  it('never runs a configured command, never takes the URL of the commit, and copies the objects of a reference', () => {
    expect(fillSubmoduleArgs('-p')).toEqual(['submodule', 'update', '--checkout', '--', '-p']);
    expect(fillSubmoduleArgs('p', undefined, true)).toContain('--force');
    expect(fillSubmoduleArgs('p', '/r')).toEqual(['submodule', 'update', '--checkout', '--dissociate', '--reference', '/r', '--', 'p']);
  });

  it('deletes only inside the record of a linked worktree, never in the repository or in one around it', () => {
    expect(isWorktreeRecord('/r/.git', '/r/.git/worktrees/n')).toBe(true);
    expect(isWorktreeRecord('/s/.git/modules/r', '/s/.git/modules/r/worktrees/n')).toBe(true);
    for (const other of ['', '/r/.git', '/r/.git/worktrees', '/r/.git/worktrees-x/n', '/s/.git', '/r/.git/modules/a']) expect(isWorktreeRecord('/r/.git', other), other).toBe(false);
    expect(isWorktreeRecord('/s/.git/modules/r', '/s/.git')).toBe(false);
  });

  it('knows the URL of the user again in the form that git gives a relative one, and no other URL', () => {
    // Measured on git 2.56: `../s` in the configuration is `<checkout>/../s` in the clone.
    expect(isClonedFrom('/w/n/../s', '../s', '/w/n')).toBe(true);
    expect(isClonedFrom('/w/n/./../s', './../s', '/w/n')).toBe(true);
    expect(isClonedFrom('https://h/s', 'https://h/s', '/w/n')).toBe(true);
    for (const [origin, url] of [['/w/t', '../s'], ['https://evil/s', 'https://h/s'], ['/w/n/s', 's']]) expect(isClonedFrom(origin, url, '/w/n')).toBe(false);
  });

  it('gives a relative address the same meaning as git does', () => {
    // Measured with `git submodule init` on git 2.56.
    for (const [base, url, address] of [
      ['https://h/a/r', 'https://x/s', 'https://x/s'], ['https://h/a/r', '/x/s', '/x/s'], ['https://h/a/r', 's', 's'],
      ['https://h/a/r.git', '../s.git', 'https://h/a/s.git'], ['https://h/a/r.git/', '../s.git/', 'https://h/a/s.git'],
      ['git@h:a/r.git', '../s', 'git@h:a/s'], ['git@h:r.git', '../s', 'git@h:s'], ['git@h:r.git', '../../s', '.:s'],
      ['/x/y/r', '../s', '/x/y/s'], ['/x/y/r', './s', '/x/y/r/s'], ['/r', '../s', '/s'], ['../up/r', '../s', '../up/s'], ['r', '../s', 's'],
      ['./r', '../../s', null], ['https://h/a/r', '.././../s', 'https://h/s'], ['https://h', '../../../s', 'https:s'],
      ['ssh://git@h:22/a/r', '../../b/s', 'ssh://git@h:22/b/s'],
      // git takes such an address for an option, or has none.
      ['https://h/a/r', '-u', null], ['https://h/a/r', '', null],
    ]) expect(submoduleAddress(url, base), `${base} ${url}`).toBe(address);
  });

  it('shows an address with the host that git connects to and without a password, or refuses it', () => {
    for (const [address, shown] of [
      ['https://h.example/o/r.git', 'https://h.example/o/r.git'], ['https://h.example', 'https://h.example'], ['http://h.example:8080/r', 'http://h.example:8080/r'], ['https://[::1]:8080/r', 'https://[::1]:8080/r'],
      ['https://user:secret@h.example/r', 'https://user:***@h.example/r'], ['https://ghp_abcdefghijklmnopqrstuvwxyz@h.example/r', 'https://***@h.example/r'],
      ['ssh://git@h.example:22/r', 'ssh://git@h.example:22/r'], ['ssh://git:secret@h.example/r', 'ssh://git:***@h.example/r'], ['git://h.example/r', 'git://h.example/r'], ['ssh://a@[::1]:22/r', 'ssh://a@[::1]:22/r'], ['/srv/[a]/r', '/srv/[a]/r'],
      ['ssh://a%40b.example@h.example/r', 'ssh://a%40b.example@h.example/r'], ['git@h.example:@scope/r', 'git@h.example:@scope/r'], ['git@h.example:o/a@b', 'git@h.example:o/a@b'],
      ['git@h.example:o/r.git', 'git@h.example:o/r.git'], ['h.example:/r', 'h.example:/r'], ['git@[::1]:r', 'git@[::1]:r'],
      ['/srv/a b@c/r', '/srv/a b@c/r'], ['../r', '../r'], ['file:///srv/r', 'file:///srv/r'],
      ['https://h.example/a\u202Eb\u200B', 'https://h.example/a⟨U+202E⟩b⟨U+200B⟩'], ['/srv/a\u202Eb', '/srv/a⟨U+202E⟩b'],
      // The first one connects to other.example, and the log shows it as `https://***:***@h.example/r`.
      ...['https://other.example?:a/@h.example/r', 'https://other.example#@h.example/r', 'https://other.example\\@h.example/r', 'https://a@other.example@h.example/r',
        'https://other.example:a/@h.example/r', 'https://other\u2024example/r', 'https://h.example\n/r', 'https:///r', 'https://ghp_abcdefghijkl.example/r',
        'ssh://a@other.example%2f@h.example/r', 'ssh://git%40other.example/r', 'ssh://other.example%40h.example/r',
        'ssh://a%40[other.example]@h.example/r', 'ssh://a%40%5Bother.example%5D@h.example/r', 'ssh://h.example/x@[other.example]/r', 'ssh://h.example/x%40%5bother.example%5d/r', 'ssh://[other.example]@h.example/r',
        'git://h.example/x@[other.example]/r', 'git@h.example:o/x@[other.example]:r', 'https://h.example/[a]/r', 'https://[::1]@[::1]/r', 'ssh://[a:22]/r', '[a:22]:r',
        'ssh://a:b@h.example:22/r', 'ssh://a:b@h.example:/r', 'ssh://h.example:65536/r',
        'ssh://a%2f@h.example/r', 'ssh://other.example?x@h.example/r', 'ssh://a@b@h.example/r', 'git://a@h.example/r',
        'other.example:pw@h.example:r', 'a@b@h.example:r', 'git@other.example:pw@h.example:r', 'git@other.example:pw@h.example/r', 'git@other.example:@h.example/r', 'other.example:@h.example/r', '[git@h.example]:r', '[h.example:22]:r', 'other.example\\x@h.example:r', 'https:/h.example/r', 'ssh:h.example/r',
        'https::https://h.example/r', 'ext::sh -c x', 'foo://h.example/r', 'HTTPS://h.example/r', 'file://h.example/r', '/srv/a\nb',
      ].map((address) => [address, null]),
    ]) expect(shownAddress(address), address).toBe(shown);
  });

  it('refuses a symbolic link on the way and a folder that is not empty', async () => {
    const at = mkdtempSync(join(tmpdir(), 'submodules-'));
    try {
      mkdirSync(join(at, 'real/empty'), { recursive: true });
      mkdirSync(join(at, 'full'));
      writeFileSync(join(at, 'full/f'), '');
      symlinkSync(join(at, 'real'), join(at, 'link'), 'junction');
      expect(await inTheWay(at, 'real/empty')).toBe(null);
      expect(await inTheWay(at, 'not/there')).toBe(null);
      expect(render(await inTheWay(at, 'full'))).toContain('not empty');
      expect(render(await inTheWay(at, 'link'))).toContain('symbolic link');
      expect(render(await inTheWay(at, 'link/empty'))).toContain('symbolic link');
    } finally {
      rmSync(at, { recursive: true, force: true });
    }
  });
});

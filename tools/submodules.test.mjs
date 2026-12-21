/** UT-HIS-029 — which submodules a new worktree gets, read from git's own output. */
import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inTheWay, isClonedFrom } from '../src/branches/submodules.ts';
import { render } from './render.mjs';
import { initialisedSubmodules, submoduleNames, gitlinks, isPartialClone, fillSubmoduleArgs, isWorktreeRecord } from '../src/core/branches/submodules.ts';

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

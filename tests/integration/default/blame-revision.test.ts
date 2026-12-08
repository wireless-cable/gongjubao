import * as assert from 'node:assert/strict';
import { api, git, reset, root, write } from '../support/harness';
import type { BlameSource, LineBlame } from '../../../src/core/blame/revision';

/**
 * IT-BLM-031 — blame of each side of a conflict, since the merge base.
 *
 * @covers REQ-BLM-031
 *
 * Against the real git: `main` and `feature` both change lines 10 to 12 of `app.ts` after a base
 * commit, and merging conflicts. Each side's since-base blame annotates exactly its own three
 * lines with its own commit; the plain blame of the same side (the control) annotates every line,
 * the base commit's included.
 */
describe('IT-BLM-031 — blame of a revision, limited to the commits since the merge base', function () {
  this.timeout(60_000);
  const lines = (changed: string) => Array.from({ length: 12 }, (_, i) => (i >= 9 ? `${changed} ${i + 1}` : `line ${i + 1}`)).join('\n') + '\n';
  const commit = (subject: string) => {
    git('add', '--', 'app.ts');
    git('commit', '-q', '--no-gpg-sign', '-m', subject);
    return git('rev-parse', 'HEAD').trim();
  };

  beforeEach(async () => reset());
  afterEach(async () => {
    try { git('merge', '--abort'); } catch { /* no merge */ }
    git('checkout', '-q', '--force', 'main');
    try { git('branch', '-D', 'feature'); } catch { /* none */ }
    await reset();
  });

  it('annotates only each side\'s own changes since the base; the plain blame annotates every line', async () => {
    write('app.ts', lines('line'));
    const base = commit('base of app.ts');
    git('checkout', '-q', '-b', 'feature');
    write('app.ts', lines('feature'));
    const theirs = commit('feature changes 10-12');
    git('checkout', '-q', 'main');
    write('app.ts', lines('main'));
    const ours = commit('main changes 10-12');
    assert.throws(() => git('merge', '--no-edit', 'feature'), 'the merge conflicts');
    assert.equal(git('merge-base', 'HEAD', 'MERGE_HEAD').trim(), base);

    // Through the extension's API, the surface the comparison columns will use.
    const extension = (await api()) as unknown as { blameOfRevision(root: string, path: string, source: BlameSource): Promise<Array<LineBlame | null> | null> };
    const own = (rows: Array<LineBlame | null> | null) => (rows ?? []).map((row, i) => (row ? `${i + 1}:${row.commit === ours ? 'ours' : row.commit === theirs ? 'theirs' : row.commit === base ? 'base' : row.commit}` : null)).filter(Boolean);

    const incoming = await extension.blameOfRevision(root(), 'app.ts', { rev: 'MERGE_HEAD', base });
    assert.deepEqual(own(incoming), ['10:theirs', '11:theirs', '12:theirs']);
    assert.equal(incoming?.[9]?.summary, 'feature changes 10-12');
    const current = await extension.blameOfRevision(root(), 'app.ts', { rev: 'HEAD', base });
    assert.deepEqual(own(current), ['10:ours', '11:ours', '12:ours']);

    // The control: the plain blame of the same side annotates all twelve, the base's nine included.
    const plain = await extension.blameOfRevision(root(), 'app.ts', { rev: 'MERGE_HEAD' });
    assert.equal(own(plain).length, 12);
    assert.deepEqual(own(plain).slice(0, 2), ['1:base', '2:base']);
  });
});

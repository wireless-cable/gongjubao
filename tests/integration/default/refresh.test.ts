import * as assert from 'node:assert/strict';
import { api, reset, write, remove, rowsFor, waitFor, quiesce, statusOf } from '../support/harness';

/**
 * IT-GIT-014 — the working tree is watched, not only the git directory.
 *
 * @covers REQ-GIT-014
 *
 * The defect this exists for: v0.1.0 watched only the paths under `.git` that invalidate
 * repository state, so an ordinary edit produced no refresh and every view stayed as it
 * was until the window was reloaded. Staging from a terminal *did* refresh, because that
 * writes `.git/index` — which is exactly why it survived eight packages of testing.
 */
describe('IT-GIT-014 — the working tree is watched', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  it('shows a new file as unversioned, with no reload', async () => {
    // The control read has to happen first and then be quiesced away. `statusOf` runs
    // `git status`, git writes `.git/index`, and WP-0.5's state watcher fires on that —
    // so a control assertion placed after the write hands this test a refresh it did not
    // cause. It passed with `watchWorkingTree` removed until this was rearranged.
    const { changes, repositories } = await api();
    write('fresh.txt', 'new content\n');
    assert.equal(statusOf('fresh.txt'), '??', 'git should see it as untracked');
    remove('fresh.txt');
    await repositories.rescan();
    await quiesce(repositories);
    await waitFor(() => rowsFor(changes, 'fresh.txt').length === 0, 'the tree to forget it');

    // From here the working tree is the only thing that changes.
    write('fresh.txt', 'new content\n');
    await waitFor(
      () => rowsFor(changes, 'fresh.txt').some((row) => row.section === 'unversioned'),
      'the new file to appear under Unversioned',
    );
  });

  it('shows files written into a new nested folder as unversioned, with no reload', async () => {
    // An external tool writes 78 files under a brand-new `docs/functions/` tree in one burst;
    // without the fix none of them reached the Changes view.
    const { changes, repositories } = await api();
    await repositories.rescan();
    await quiesce(repositories);

    const paths = [
      'generated/functions/REFERENCE.md',
      ...Array.from({ length: 20 }, (_, i) => `generated/functions/tests/area-${i}.md`),
      ...Array.from({ length: 20 }, (_, i) => `generated/functions/_parts/area-${i}.md`),
    ];
    for (const path of paths) write(path, `# ${path}\n`);
    assert.equal(statusOf(paths[0] as string), '??', 'git should see it as untracked');

    await waitFor(
      () => paths.every((path) => rowsFor(changes, path).some((row) => row.section === 'unversioned')),
      'every file in the new folder to appear under Unversioned',
    );
  });

  it('shows an edit to a tracked file as unstaged, with no reload', async () => {
    write('README.md', 'scratch\n\nline two CHANGED\nline three\nline four\n');
    assert.equal(statusOf('README.md'), ' M');

    const { changes } = await api();
    await waitFor(
      () => rowsFor(changes, 'README.md').some((row) => row.section === 'unstaged'),
      'the edited file to appear under Unstaged',
    );
  });

  it('drops a file that was deleted, with no reload', async () => {
    const { changes } = await api();
    remove('docs/notes.md');

    await waitFor(
      () => rowsFor(changes, 'docs/notes.md').length > 0,
      'the deleted file to appear as a change',
    );

    write('docs/notes.md', 'notes\n');
    await waitFor(
      () => rowsFor(changes, 'docs/notes.md').length === 0,
      'the restored file to leave the tree',
    );
  });
});

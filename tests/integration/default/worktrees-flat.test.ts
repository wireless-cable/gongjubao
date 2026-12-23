import * as assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, git, reset, root } from '../support/harness';

/**
 * IT-BRN-068 — one workspace folder: the Worktrees view is a flat list of its worktrees.
 *
 * @covers REQ-BRN-060
 *
 * REQ-BRN-060's acceptance (1), the picture ("workspace -> src/ main -> wtpath1/
 * feature/ASDF-000 -> wtpath2/ bugfix/FDAS-1234"): one folder with two linked worktrees shows exactly three rows,
 * no heading, the folder's own marked *this window*. The `nestedRepos` label (IT-BRN-060) has two folders and
 * cannot show the flat list.
 */
type Item = { label?: string | { label: string }; description?: string };

describe('IT-BRN-068 — one workspace folder: the Worktrees view is a flat list', function () {
  this.timeout(60_000);
  let away = '';
  beforeEach(async () => {
    await reset();
    away = realpathSync(mkdtempSync(join(tmpdir(), 'it-brn-068-')));
    git('worktree', 'add', '-q', '-b', 'feature/ASDF-000', join(away, 'wtpath1'));
    git('worktree', 'add', '-q', '-b', 'bugfix/FDAS-1234', join(away, 'wtpath2'));
  });
  afterEach(async () => {
    for (const name of ['wtpath1', 'wtpath2']) { try { git('worktree', 'remove', '--force', join(away, name)); } catch { /* gone */ } }
    git('worktree', 'prune');
    for (const branch of ['feature/ASDF-000', 'bugfix/FDAS-1234']) { try { git('branch', '-D', branch); } catch { /* gone */ } }
    rmSync(away, { recursive: true, force: true });
    await reset();
  });

  it('lists the folder and its two worktrees, folder / branch, without a heading', async () => {
    const { worktrees } = await api();
    await worktrees.refresh();
    const top = worktrees.getChildren() as { path?: string; root?: string }[];
    const rows = top.map((element) => {
      const item = worktrees.getTreeItem(element as never) as Item;
      return [typeof item.label === 'string' ? item.label : item.label?.label, item.description, element.path];
    });
    const branch = git('branch', '--show-current').trim();
    const folder = root().split('/').at(-1);
    console.log(`IT-BRN-068 rows: ${JSON.stringify(rows)}`);
    assert.ok(top.every((element) => element.path !== undefined), 'a heading in a one-folder workspace');
    assert.deepEqual(rows.map(([label, description]) => [label, description]), [
      [folder, `${branch} · this window`], ['wtpath1', 'feature/ASDF-000'], ['wtpath2', 'bugfix/FDAS-1234'],
    ]);
  });

  it('a slower older read never puts its list over a newer one', async () => {
    const { worktrees } = await api();
    await worktrees.refresh();
    const { management } = worktrees as unknown as { management: { worktreesOf(repository: unknown): Promise<unknown> } };
    const worktreesOf = management.worktreesOf;
    let holds = false;
    let kept = 0;
    let answered = () => {};
    let release = () => {};
    const first = new Promise<void>((resolve) => { answered = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    management.worktreesOf = async (repository) => {
      const hold = holds;
      const answer = await worktreesOf.call(management, repository);
      if (hold) { kept += 1; answered(); await held; }
      return answer;
    };
    const paths = () => (worktrees.getChildren() as { path?: string }[]).map((each) => each.path);
    try {
      // Only the calls that this refresh makes at once are held, not those of another reader.
      holds = true;
      const older = worktrees.refresh();
      holds = false;
      await Promise.race([first, older]);
      assert.ok(kept > 0, 'the control: the older read is held');
      git('worktree', 'remove', '--force', join(away, 'wtpath2'));
      await worktrees.refresh();
      release();
      await older;
      assert.deepEqual(paths(), [root(), join(away, 'wtpath1')], "the older read's list stayed");
    } finally {
      release();
      management.worktreesOf = worktreesOf;
    }
  });
});

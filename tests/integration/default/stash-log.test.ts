import * as assert from 'node:assert/strict';
import { api, git, reset, waitFor, write } from '../support/harness';

/** @covers REQ-LOG-141 */
describe('IT-LOG-141 — the stash entries are not in the Log', function () {
  this.timeout(60_000);

  it('shows the rows of before while a stash with an index and an unversioned commit is there, and finds none of them', async () => {
    await reset();
    const { graph } = await api();
    await graph.refresh();
    await waitFor(() => graph.shown > 0, 'the rows of before');
    const before = graph.shown;
    const commits = () => git('rev-list', '--count', '--all').trim();
    const reached = Number(commits());
    write('it-log-141.txt', 'stashed\n');
    git('stash', 'push', '-q', '--include-untracked', '-m', 'it-log-141');
    try {
      assert.equal(Number(commits()), reached + 3, 'the control: git\'s --all reaches the entry, its index and its unversioned files');
      await graph.refresh();
      assert.equal(graph.shown, before);
      await graph.receive({ kind: 'setFilterText', text: 'it-log-141', regex: false, matchCase: false });
      await waitFor(() => graph.shown === 0, 'a search for the stash to find nothing');
    } finally {
      await graph.receive({ kind: 'setFilterText', text: '', regex: false, matchCase: false });
      git('stash', 'drop', '-q');
      await reset();
    }
  });
});

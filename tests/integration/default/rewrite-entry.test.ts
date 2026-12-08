import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, git, root, subcommandOf } from '../support/harness';

/**
 * Rewriting commands from the palette, and which resets the guard refuses.
 *
 * @covers REQ-RWR-001, REQ-RWR-060
 *
 * Without the fix, from the Command Palette, Undo Commit, Edit Commit
 * Message, Interactive Rebase and Extract/Drop Selected Changes did nothing and said nothing;
 * and Reset refused a Soft reset of a pushed commit, which REQ-RWR-060 leaves
 * unguarded, while for Hard it asked to confirm before refusing. Outcomes are read from
 * git and from the dialogs the extension opened.
 */
type Window = Record<string, unknown>;

async function answering<T>(
  answers: { pick?: (items: readonly { id?: string; label: string }[]) => unknown; warn?: (text: string, items: unknown[]) => unknown },
  work: () => Thenable<T>,
): Promise<{ warned: string[]; informed: string[] }> {
  const window = vscode.window as unknown as Window;
  const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, info: window.showInformationMessage };
  const warned: string[] = [];
  const informed: string[] = [];
  window.showQuickPick = async (items: readonly { id?: string; label: string }[]) => answers.pick?.(items);
  window.showWarningMessage = async (text: string, ...items: unknown[]) => {
    warned.push(text);
    return answers.warn?.(text, items);
  };
  window.showInformationMessage = async (text: string) => {
    informed.push(text);
    return undefined;
  };
  try {
    await work();
  } finally {
    window.showQuickPick = saved.pick;
    window.showWarningMessage = saved.warn;
    window.showInformationMessage = saved.info;
  }
  return { warned, informed };
}

/** A branch `work` that is not protected, with two commits of its own. */
function work(): { head: string; parent: string } {
  git('checkout', '-q', '-b', 'work');
  git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'work one');
  git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'work two');
  return { head: git('rev-parse', 'HEAD').trim(), parent: git('rev-parse', 'HEAD~1').trim() };
}

function cleanUp(): void {
  for (const args of [['checkout', '-q', '--force', 'main'], ['branch', '-D', 'work'],
    ['--git-dir', `${root()}-remote.git`, 'branch', '-D', 'work']]) {
    try {
      git(...args);
    } catch {
      // Already gone.
    }
  }
}

describe('IT-RWR-001 — rewriting commands from the palette use the Log\'s selection, or say why not', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(cleanUp);

  it('says to select a commit when nothing is selected, and runs nothing', async () => {
    const extension = await api();
    await extension.repositories.rescan();
    // A commit selected and then cleared, as Escape clears it (REQ-LOG-110: the page posts an
    // empty selection). The Log kept the cleared commit as its lead, so these acted on it, and this
    // case passed only when no earlier file had selected a row.
    await extension.graph.receive({ kind: 'select', hashes: [git('rev-parse', 'HEAD').trim()] });
    await extension.graph.receive({ kind: 'select', hashes: [] });
    assert.equal(extension.graph.selectedHash, null, 'an emptied selection leaves no lead commit');
    for (const command of ['undoCommit', 'editCommitMessage', 'interactiveRebase']) {
      const { informed } = await answering({}, () => vscode.commands.executeCommand(`gongjubao.${command}`));
      assert.ok(informed.some((text) => /Select a commit in the Log/.test(text)), `${command} said nothing`);
    }
  });

  it('says where Extract and Drop Selected Changes work', async () => {
    for (const command of ['extractSelectedChanges', 'dropSelectedChanges']) {
      const { informed } = await answering({}, () => vscode.commands.executeCommand(`gongjubao.${command}`));
      assert.ok(informed.some((text) => /changed files in the Log/.test(text)), `${command} said nothing`);
    }
  });

  it('undoes the commit selected in the Log', async () => {
    const extension = await api();
    const { head, parent } = work();
    await extension.repositories.rescan();
    await extension.graph.receive({ kind: 'select', hashes: [head] });
    await answering({ warn: (_text, items) => items.find((item) => typeof item === 'string') },
      () => vscode.commands.executeCommand('gongjubao.undoCommit'));
    assert.equal(git('rev-parse', 'HEAD').trim(), parent, 'HEAD moved back to the parent');
  });
});

describe('IT-RWR-060 — Reset is guarded for every mode but Soft, before it asks anything', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(cleanUp);

  async function pushed(): Promise<{ parent: string; head: string }> {
    const commits = work();
    git('push', '-q', '-u', 'origin', 'work');
    await (await api()).repositories.rescan();
    return commits;
  }

  it('lets a Soft reset of a pushed commit through', async () => {
    const { parent } = await pushed();
    await answering({ pick: (items) => items.find((item) => item.id === 'soft') },
      () => vscode.commands.executeCommand('gongjubao.resetToHere', parent));
    assert.equal(git('rev-parse', 'HEAD').trim(), parent);
  });

  it('refuses a Hard reset of a pushed commit before asking to confirm it', async () => {
    const { head, parent } = await pushed();
    const runs: string[] = [];
    const { repositories } = await api();
    const watching = repositories.git.observe((record) => runs.push(subcommandOf(record.args)));
    let warned: string[];
    try {
      ({ warned } = await answering(
        { pick: (items) => items.find((item) => item.id === 'hard'), warn: () => undefined },
        () => vscode.commands.executeCommand('gongjubao.resetToHere', parent)));
    } finally {
      watching.dispose();
    }
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'nothing was reset');
    assert.ok(!runs.includes('reset'), 'no git reset ran');
    assert.ok(!warned.some((text) => /Reset Hard|discard|lost/i.test(text) && !/pushed|protected/i.test(text)),
      `asked to confirm a reset it then refused: ${warned.join(' | ')}`);
  });
});

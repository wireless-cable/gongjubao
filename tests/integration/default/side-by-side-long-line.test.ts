import * as assert from 'node:assert/strict';
import { getHeapStatistics } from 'node:v8';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { longChangedLine } from '../../../src/core/diff/kinds';
import { splitLines } from '../../../src/core/diff/three-way-view';
import { api, git, reset, root, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * IT-DIF-129 — a minified file in the comparison: the page draws it and says that it is ready.
 *
 * @covers REQ-DIF-129
 *
 * One line of 900 000 characters, changed in three places, opened as the staging view (HEAD ↔ Local, with the boxes).
 * The page is the real one in the tab: it says `ready` only after it has drawn the columns and their marks, which the
 * token diff of that line never let it do (the control: on the code before REQ-DIF-129 the wait times out). The host
 * sends the sentence the page puts in its status. The extension host's heap grows by less than 300 MB meanwhile: REQ-DIF-129's
 * acceptance bound, not the control (the diff runs in the page, so it holds on the code before too). UT-DIF-129 holds the
 * cutoff; E2E-DIF-129 reads the page.
 */
describe('IT-DIF-129 — a minified line: the page is drawn and ready, with the sentence', function () {
  this.timeout(120_000);

  const FILE = 'long-line/side-by-side.min.js';
  const OLD = 'k1,'.repeat(300_000);
  const NEW = `${OLD.slice(0, 1000)}X${OLD.slice(1001, 450_000)}Y${OLD.slice(450_001, 899_000)}Z${OLD.slice(899_001)}`;

  beforeEach(reset);
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  it('opens the staging view of the file, its page ready within 30 s, with the long line\'s sentence, the host heap under 300 MB more', async () => {
    const extension = await api();
    write(FILE, `${OLD}\n`);
    git('add', FILE);
    git('commit', '-q', '--no-gpg-sign', '-m', 'long line');
    write(FILE, `${NEW}\n`);
    const { sideBySide } = extension;
    const real = sideBySide.receive;
    let ready = false;
    // REQ-DIF-129's acceptance bound: sampled on each poll of the wait and on each message of the page.
    let peak = 0;
    const before = getHeapStatistics().used_heap_size;
    const sample = (): void => { peak = Math.max(peak, getHeapStatistics().used_heap_size - before); };
    sideBySide.receive = async function (message) {
      sample();
      const answer = await real.call(this, message);
      sample();
      if ((message as { kind?: unknown }).kind === 'ready') ready = true;
      return answer;
    };
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.showDiff', vscode.Uri.file(join(root(), FILE)));
        await waitFor(() => { sample(); return ready; }, 'the page to be ready, its columns drawn', 30_000);
      });
    } finally {
      sideBySide.receive = real;
    }
    const data = sideBySide.shownData;
    assert.ok(data, 'the data on the page');
    assert.equal(data.longLine, 'Line {0} is too long to compare within it: shown as one changed line.');
    assert.equal(longChangedLine(data.chunks, splitLines(data.panes[0].text), splitLines(data.panes[1].text)), 1,
      'the page names line 1');
    assert.ok(peak < 300 * 1048576, `the extension host's heap grew by ${Math.round(peak / 1048576)} MB (acceptance: under 300 MB)`);
  });
});

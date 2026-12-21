import * as assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, subcommandOf } from '../support/harness';
import type { SwitchPageInput, SwitchPageAnswer } from '../../../src/branches/switch-page';
import type { SwitchChoice } from '../../../src/core/branches/switch-page';

/**
 * REQ-BRN-025: the modal's Show Files (N)… opens the page, one choice per changed
 * file, and Apply runs the commands the page showed. The page itself is tier 3's (E2E-BRN-025);
 * here the page's `open` is answered in its place, and git is checked from outside.
 *
 * The fixture: `other` changes a.txt and b.txt, both changed locally (in the way); c.txt is changed
 * locally only (not in the way). Each local change is on a line `other` does not touch, so Smart's
 * restore is clean.
 */
type Window = Record<string, unknown>;

const lines = (first: string, last: string): string => `${first}\n2\n3\n4\n5\n6\n7\n${last}\n`;
const read = (path: string): string => readFileSync(join(root(), path), 'utf8');

/**
 * `ignored`: `*.log` is ignored and `other` tracks x.log, which is here locally as an ignored file.
 * `conflict`: a.txt's local change is on the line `other` changes, so Smart's restore conflicts.
 */
function fixture(options: { ignored?: boolean; conflict?: boolean } = {}): void {
  for (const path of ['a.txt', 'b.txt', 'c.txt']) write(path, lines('1', '8'));
  if (options.ignored) write('.gitignore', '*.log\n');
  git('add', 'a.txt', 'b.txt', 'c.txt', ...(options.ignored ? ['.gitignore'] : []));
  git('commit', '-q', '--no-gpg-sign', '-m', 'abc');
  git('branch', 'other');
  git('checkout', '-q', 'other');
  write('a.txt', lines('theirs', '8'));
  write('b.txt', lines('theirs', '8'));
  if (options.ignored) {
    write('x.log', 'theirs\n');
    git('add', '-f', 'x.log');
  }
  git('commit', '-q', '--no-gpg-sign', '-am', 'other');
  git('checkout', '-q', 'main');
  for (const path of ['a.txt', 'b.txt', 'c.txt']) write(path, lines('1', `MINE ${path}`));
  if (options.conflict) write('a.txt', lines('MINE a.txt', '8'));
  if (options.ignored) write('x.log', 'precious\n');
}

interface Seen { input: SwitchPageInput | null; asked: string[]; spawned: string[] }

/** Checkout on `other`: the modal's Show Files, then the page answered by `answer`; the Force confirmation by `confirm`. */
async function viaPage(answer: (input: SwitchPageInput) => Promise<SwitchPageAnswer>, confirm: string | undefined): Promise<Seen> {
  const { repositories, switchPage } = await api();
  await repositories.rescan();
  const seen: Seen = { input: null, asked: [], spawned: [] };
  const watching = repositories.git.observe((record) => {
    seen.spawned.push(record.args.slice(record.args.indexOf(subcommandOf(record.args))).join(' '));
  });
  const window = vscode.window as unknown as Window;
  // Saved under their own names: `Object.assign` puts back exactly these keys (as `warn`, `info`, `error` it put none back).
  const saved = { showWarningMessage: window.showWarningMessage, showInformationMessage: window.showInformationMessage, showErrorMessage: window.showErrorMessage };
  const realOpen = switchPage.open;
  switchPage.open = async (input) => { seen.input = input; return answer(input); };
  window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
    seen.asked.push(text);
    const items = rest.filter((each): each is string => typeof each === 'string');
    return text.startsWith('Discard your local changes') ? items.find((item) => item === confirm) : items.find((item) => item.startsWith('Show Files'));
  };
  window.showInformationMessage = async (text: string) => { seen.asked.push(text); return undefined; };
  window.showErrorMessage = async (text: string) => { seen.asked.push(text); return undefined; };
  try {
    await vscode.commands.executeCommand('gongjubao.checkoutBranch', { name: 'other', kind: 'localBranch' });
  } finally {
    watching.dispose();
    switchPage.open = realOpen;
    Object.assign(window, saved);
  }
  return seen;
}

/** The page's Apply: its confirmation first when a file is on Force, as `SwitchPage` does. */
const applying = (choices: SwitchChoice[]) => async (input: SwitchPageInput): Promise<SwitchPageAnswer> =>
  choices.includes('force') && !(await input.confirm(choices)) ? 'cancel' : { choices };

let stashesBefore = '';
function cleanUp(): void {
  git('stash', 'clear');
  git('reset', '-q', '--hard');
  rmSync(join(root(), 'x.log'), { force: true });
  git('checkout', '-q', '--force', 'main');
  git('branch', '-D', 'other');
}

/** @covers REQ-BRN-025 */
describe('IT-BRN-036 — the switch page\'s mixed choices: Smart kept, Keep local untouched, Force backed up', function () {
  this.timeout(30_000);
  beforeEach(async () => { await reset(); stashesBefore = git('stash', 'list'); fixture(); });
  afterEach(cleanUp);

  it('lists every changed file with its default, and Apply runs the commands it showed', async () => {
    const choices: SwitchChoice[] = ['smart', 'force', 'keep'];
    const seen = await viaPage(applying(choices), 'Discard and Switch');
    const input = seen.input;
    assert.ok(input, `the page was not opened: ${JSON.stringify(seen.asked)}`);
    // Acceptance 1: in the way first, Keep local the default only where it is possible.
    assert.deepEqual(input.files.map((file) => [file.path, file.inTheWay]), [['a.txt', true], ['b.txt', true], ['c.txt', false]]);
    assert.deepEqual(input.choices, ['smart', 'smart', 'keep']);
    // Acceptance 3: what the page shows is what ran, word for word (the restore's stash a placeholder).
    // The shown words are shell-quoted; read back, they are what ran.
    const shown = input.view(choices).commands.map((each) => each.words.filter((_, index) => !each.placeholders.includes(index)).slice(1).map(unquote).join(' '));
    const ran = seen.spawned.filter((line) => /^(stash push|stash pop|switch) /.test(line));
    assert.equal(ran[0], 'switch --no-overwrite-ignore --end-of-options other', 'the refused switch first');
    assert.deepEqual(ran.slice(1).map((line) => line.replace(/ (stash@\{\d+\}|[0-9a-f]{64}|[0-9a-f]{40})$/, '')), shown, JSON.stringify(ran));
    // The Force confirmation named the loss.
    assert.ok(seen.asked.includes('Discard your local changes to 1 file and switch?'), JSON.stringify(seen.asked));
    // Acceptance 4.
    assert.equal(git('branch', '--show-current').trim(), 'other', JSON.stringify(seen.asked));
    assert.equal(read('a.txt'), lines('theirs', 'MINE a.txt'), 'Smart: the change is on the new branch');
    assert.equal(read('b.txt'), lines('theirs', '8'), 'Force: the target\'s version');
    assert.equal(read('c.txt'), lines('1', 'MINE c.txt'), 'Keep local: left as it was');
    const added = git('stash', 'list').replace(stashesBefore, '').trim().split('\n');
    assert.equal(added.length, 1, `only the backup stash is left: ${added.join(' | ')}`);
    assert.match(added[0] ?? '', /gongjubao: force switch other backup$/);
    assert.equal(git('show', 'stash@{0}:b.txt'), lines('1', 'MINE b.txt'), 'the Force file\'s change is in the backup');
    assert.equal(git('stash', 'show', '--name-only', 'stash@{0}').trim(), 'b.txt', 'the backup holds the Force files only');
  });

  it('Copy gives each command on one plain line, shell-quoted, the restore commented out', async () => {
    const choices: SwitchChoice[] = ['smart', 'force', 'keep'];
    let copied = '';
    const seen = await viaPage(async (input) => {
      await input.copy(choices);
      copied = await vscode.env.clipboard.readText();
      return 'cancel';
    }, undefined);
    const commands = seen.input?.view(choices).commands ?? [];
    const lines = copied.split('\n');
    assert.equal(lines.length, commands.length * 2, `a comment and one line per command: ${copied}`);
    commands.forEach((command, index) => {
      assert.equal(lines[index * 2], `# ${command.comment}`);
      const line = lines[index * 2 + 1] ?? '';
      if (command.placeholders.length > 0) {
        // `<step 2’s stash>` pasted would be a redirection: the line is there to read, not to run.
        assert.equal(line, `# ${command.words.join(' ')}`);
        return;
      }
      assert.equal(line, command.words.join(' '), 'the line as the page draws it');
      // Read back as a shell would: the words outside quotes split on spaces, each unquoted.
      const words = line.match(/(?:'[^']*'|\\.|[^\s'\\])+/g)?.map(unquote) ?? [];
      assert.deepEqual(words, ['git', ...(seen.input as SwitchPageInput).view(choices).commands[index]!.words.map(unquote).slice(1)]);
      assert.ok(!words.some((word) => word.includes("'")), line);
    });
    assert.match(copied, /'gongjubao: force switch other backup' -- ':\(literal\)b\.txt'/, copied);
  });
});

/** A POSIX shell's reading of a quoted word: '…' literal, \\x the character, the rest as it is. */
const unquote = (word: string): string => word.replace(/'([^']*)'|\\(.)/g, (_, quoted: string | undefined, escaped: string | undefined) => quoted ?? escaped ?? '');

/** @covers REQ-BRN-025 */
describe('IT-BRN-038 — the switch page keeps what git would lose: ignored files the target tracks, a restore that conflicts', function () {
  this.timeout(30_000);
  beforeEach(async () => { await reset(); stashesBefore = git('stash', 'list'); });
  afterEach(cleanUp);

  it('sets aside an ignored file the target tracks before the switch, whatever the choices', async () => {
    fixture({ ignored: true });
    const seen = await viaPage(applying(['smart', 'force', 'keep']), 'Discard and Switch');
    // The page listed it, in the way, with no choice of its own: the modal counts what git names.
    const input = seen.input as SwitchPageInput;
    assert.deepEqual([input.ignored, input.files.length, input.choices.length], [['x.log'], 3, 3]);
    const view = input.view(['smart', 'force', 'keep']);
    assert.deepEqual([view.labels.inTheWay, view.tally], ['In the way (3)', '3 files: 1 Smart · 1 Keep local · 1 Force · 1 ignored, set aside']);
    assert.deepEqual(view.ignored.map((row) => [row.name, row.status, row.inTheWay]), [['x.log', '', true]]);
    assert.equal(git('branch', '--show-current').trim(), 'other', JSON.stringify(seen.asked));
    assert.equal(read('x.log'), 'theirs\n', 'the switch took the target\'s x.log');
    const list = git('stash', 'list').split('\n');
    const at = list.findIndex((line) => line.endsWith('gongjubao: switch other backup (ignored files)'));
    assert.ok(at >= 0, `no stash for the ignored file: ${list.join(' | ')}`);
    // An ignored file is in the stash's third parent, the untracked tree `--all` records.
    assert.equal(git('show', `stash@{${at}}^3:x.log`), 'precious\n', 'the ignored file\'s copy survives in the stash');
    assert.equal(git('stash', 'show', '--name-only', '--only-untracked', `stash@{${at}}`).trim(), 'x.log', 'that stash holds x.log only');
    assert.ok(seen.asked.some((text) => text.includes('gongjubao') || /stash/.test(text)), `the user was told where: ${JSON.stringify(seen.asked)}`);
  });

  it('keeps the Smart stash and warns when its restore conflicts', async () => {
    fixture({ conflict: true });
    const seen = await viaPage(applying(['smart', 'smart', 'keep']), undefined);
    assert.equal(git('branch', '--show-current').trim(), 'other', JSON.stringify(seen.asked));
    assert.ok(seen.asked.some((text) => /your changes are still in .*git stash apply/.test(text)), `no warning naming the stash: ${JSON.stringify(seen.asked)}`);
    const added = git('stash', 'list').replace(stashesBefore, '').trim().split('\n');
    assert.equal(added.length, 1, added.join(' | '));
    assert.match(added[0] ?? '', /gongjubao: update /, 'the Smart stash is kept');
    assert.equal(git('show', 'stash@{0}:a.txt'), lines('MINE a.txt', '8'), 'with the conflicting change in it');
  });
});

/** @covers REQ-BRN-025 */
describe('IT-BRN-037 — the switch page\'s Cancel changes nothing', function () {
  this.timeout(30_000);
  beforeEach(async () => { await reset(); stashesBefore = git('stash', 'list'); fixture(); });
  afterEach(cleanUp);

  it('leaves the branch, the files and the stash list as they were', async () => {
    const seen = await viaPage(async () => 'cancel', undefined);
    assert.ok(seen.input, 'the page was not opened');
    assert.deepEqual(seen.spawned.filter((line) => /^(stash (?!list )|(switch|checkout|reset) )/.test(line)), ['switch --no-overwrite-ignore --end-of-options other'], 'only the refused switch ran');
    assert.equal(git('branch', '--show-current').trim(), 'main');
    for (const path of ['a.txt', 'b.txt', 'c.txt']) assert.equal(read(path), lines('1', `MINE ${path}`), path);
    assert.equal(git('stash', 'list'), stashesBefore, 'nothing was stashed');
  });

  it('a Force Apply whose confirmation is declined runs nothing either', async () => {
    const seen = await viaPage(applying(['force', 'force', 'keep']), undefined);
    assert.ok(seen.asked.includes('Discard your local changes to 2 files and switch?'), JSON.stringify(seen.asked));
    assert.equal(git('branch', '--show-current').trim(), 'main');
    assert.equal(git('stash', 'list'), stashesBefore, 'nothing was stashed');
  });
});

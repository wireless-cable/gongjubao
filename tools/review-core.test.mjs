/**
 * Review mode's pure core: what the page shows of a command, the guard on
 * what the page may send, the checks that what runs is what was approved, which commands are
 * reviewed at each level, and the drift check.
 *
 * Tier 1, no git, no VS Code.
 */
import { describe, it, expect } from 'vitest';
import { copiedArgument, displayCommandLine, displayArgument, displayWords, NOT_COPIED, pasteLine } from '../src/core/review/quote.ts';
import { isFromReviewPage, nextState, STDIN_SHOWN } from '../src/core/review/protocol.ts';
import { planView } from '../src/core/review/view.ts';
import { commandTokens, FILES_OPEN_UP_TO, fileRow, fileDiffSides } from '../src/core/review/page.ts';
import { commitDiffRevisions } from '../src/core/log/files.ts';
import {
  oneStepPlan, putBackStep, ticketFor, verifySpawn, pathsOf, sha256, touchesOf, TOUCHES_SHOWN, claim, settle, newLedger, dryRunAllowed, stdinOf,
} from '../src/core/review/plan.ts';
import { describeCommand, subcommandOf, reachesNetwork, linkAddress, isSubcommand } from '../src/core/review/describe.ts';
import { fingerprintOf, parseStatus, drift, changedFiles, changedRefs, contentPaths, OPERATION_PATHS_READ, CONTENT_READ, stdinPaths } from '../src/core/review/fingerprint.ts';
import { isReviewed, reviewLevelOf, reviewModeChoices, reviewModeStatus } from '../src/core/review/scope.ts';
import { readFileSync } from 'node:fs';
import { hooksFor, ALL_HOOKS } from '../src/core/review/hooks.ts';
import { rewriteStepTitle, describeRewrite, describeCheckout, describePull, describeRollback, rollbackStepTitle, describeCommit, describePublish } from '../src/core/review/describe.ts';
import { linkLabel } from '../src/core/review/protocol.ts';
import { rollbackSteps } from '../src/core/commit/rollback.ts';
import { render as say } from './render.mjs';
import { rewordPlan } from '../src/core/rewrite/reword.ts';
import { squashPlan } from '../src/core/rewrite/squash.ts';
import { extractPlan, dropSelectedPlan } from '../src/core/rewrite/partial.ts';

const render = (m) => m.args.reduce((text, arg, index) => text.replace(`{${index}}`, Array.isArray(arg) ? arg.join(', ') : String(arg)), m.message);
const repository = { root: '/repo', label: 'repo' };
const git = () => '/usr/bin/git';
const viewOptions = { executableFor: git, batch: () => ({ message: '', args: [] }), followup: () => ({ message: '', args: [] }), links: [], dryRun: true };

/** @covers REQ-RVW-001 */
describe('UT-RVW-001 — a command line as the review page shows it', () => {
  it('leaves plain arguments alone and quotes the rest the way a POSIX shell reads them', () => {
    expect(displayCommandLine('/usr/bin/git', ['push', '--progress', '--end-of-options', 'origin', 'HEAD:refs/heads/main'], 'linux'))
      .toBe('git push --progress --end-of-options origin HEAD:refs/heads/main');
    expect(displayArgument('my file.txt', 'linux')).toBe("'my file.txt'");
    expect(displayArgument("it's", 'linux')).toBe("'it'\\''s'");
    expect(displayArgument('', 'linux')).toBe("''");
    expect(displayArgument('$(rm -rf ~)', 'linux')).toBe("'$(rm -rf ~)'");
    expect(displayArgument(':(literal)src/a b.ts', 'linux')).toBe("':(literal)src/a b.ts'");
  });

  it('shows control, format and separator characters as ANSI-C escapes, never raw', () => {
    expect(displayArgument('a\nb', 'linux')).toBe("$'a\\nb'");
    expect(displayArgument("x\r\t'\\", 'linux')).toBe("$'x\\r\\t\\x27\\\\'");
    expect(displayArgument('\u0007', 'linux')).toBe("$'\\x07'");
    expect(displayArgument('main\u202Eexe.txt', 'linux')).toBe("$'main\\u202eexe.txt'");
    expect(displayArgument('a\u2028b', 'linux')).toBe("$'a\\u2028b'");
    expect(displayArgument('\u{E0001}', 'linux')).toBe("$'\\U000e0001'");
    for (const shown of displayWords('git', ['commit', '-m', 'x\u200Fy\n'], 'linux')) expect(shown).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  });

  it('keeps a folder or a message with the word password as it is, shown and for the clipboard', () => {
    const words = ['git', '-C', '/home/me/password manager/repo', 'commit', '-m', 'Fix password reset'];
    expect(displayWords(words[0], words.slice(1), 'linux')).toEqual(['git', '-C', "'/home/me/password manager/repo'", 'commit', '-m', "'Fix password reset'"]);
    expect(pasteLine([words], 'win32')).toEqual({ line: 'git -C "/home/me/password manager/repo" commit -m "Fix password reset"' });
  });

  it('names an argument that has no safe form in a text that is copied whole', () => {
    expect(copiedArgument('$(calc)', 'win32')).toBe(NOT_COPIED);
    expect(copiedArgument('a b', 'win32')).toBe('"a b"');
    expect(copiedArgument('$(calc)', 'linux')).toBe("'$(calc)'");
    expect(displayArgument(NOT_COPIED, 'win32')).toBe(NOT_COPIED);
  });

  it('quotes for zsh and fish too: a leading `=` or `%`, and a backslash before a quote', () => {
    expect(displayArgument('=ls', 'linux')).toBe("'=ls'");
    expect(displayArgument('%self', 'linux')).toBe("'%self'");
    // fish reads `\\'` inside single quotes as a quote, so the backslash stands outside them.
    expect(displayArgument("a\\';id;'", 'linux')).toBe("'a'\\\\''\\'';id;'\\'''");
  });

  it('on Windows quotes with `"`, which PowerShell, cmd and Git Bash all read, and leaves only words that are plain in each', () => {
    const shown = (word) => displayArgument(word, 'win32');
    expect(['git.exe', '--end-of-options', '--', '--index', 'refs/heads/main', '--src-prefix=a/'].map(shown))
      .toEqual(['git.exe', '--end-of-options', '--', '--index', 'refs/heads/main', '--src-prefix=a/']);
    expect(["fix';calc;'", 'fix&calc&x', 'a|b', 'a,b', '@a', 'stash@{0}', 'C:/w/my repo', 'C:\\w', 'abc^2', '-c.x', 'a%20b%2', '(calc)', '#x'].map(shown))
      .toEqual(["\"fix';calc;'\"", '"fix&calc&x"', '"a|b"', '"a,b"', '"@a"', '"stash@{0}"', '"C:/w/my repo"', '"C:\\w"', '"abc^2"', '"-c.x"', '"a%20b%2"', '"(calc)"', '"#x"']);
  });

  it('on Windows shows a word that has no safe form as the literal string of PowerShell', () => {
    expect(displayArgument('$(calc)', 'win32')).toBe("'$(calc)'");
    expect(displayArgument("a$';calc;'\u2019", 'win32')).toBe("'a$'';calc;''\u2019\u2019'");
  });

  it('on Windows gives no line for the clipboard when a shell there reads a part of a word as its own', () => {
    const unsafe = ['$(calc)', '`calc', 'a"b', 'a\u201d;calc;\u201c', 'a\u201eb', '%CMDCMDLINE%', '100%', '!!', 'C:\\w\\', '\\\\server\\s', 'a\nb', 'a\u202eb', ''];
    for (const word of unsafe) {
      expect(pasteLine([['git', 'switch', word]], 'win32'), word).toEqual({ unsafe: word });
      expect(pasteLine([['git', 'switch', word]], 'linux'), word).toHaveProperty('line');
    }
    // What names the word is redacted as the page is.
    expect(pasteLine([['git', 'fetch', `https://me:${'x'.repeat(8)}@h/$a`]], 'win32')).toEqual({ unsafe: 'https://me:***@h/$a' });
    expect(pasteLine([['git', 'diff', 'a b'], ['git', 'apply']], 'win32')).toEqual({ line: 'git diff "a b" | git apply' });
  });

  it('never shows a credential, in a URL, a header or the argument after a secret flag', () => {
    const shown = displayCommandLine('git', ['push', 'https://user:ghp_secret@github.com/o/r.git', '--token', 'abc123']);
    expect(shown).not.toContain('ghp_secret');
    expect(shown).not.toContain('abc123');
    expect(shown).toContain('user:***@github.com');
    expect(displayCommandLine('git', ['-c', 'http.extraHeader=Authorization: Basic dXNlcjpwYXNz', 'fetch'])).not.toContain('dXNlcjpwYXNz');
    expect(displayArgument('https://ghp_token@github.com/o/r')).not.toContain('ghp_token');
  });

  it('shows the feature\'s own -c pairs on the line, and names the executable by its basename', () => {
    expect(displayCommandLine('C:\\Program Files\\Git\\bin\\git.exe', ['-c', 'core.hooksPath=/dev/null', 'commit', '--file=-']))
      .toBe('git.exe -c core.hooksPath=/dev/null commit --file=-');
    expect(displayCommandLine('git', ['commit', '-c', 'HEAD'])).toBe('git commit -c HEAD');
  });
});

/** @covers REQ-RVW-002 */
describe('UT-RVW-002 — what the review page may send, and one decision per plan', () => {
  it('accepts every message the page writes', () => {
    expect(isFromReviewPage({ kind: 'ready' })).toBe(true);
    for (const decision of ['continue', 'cancel', 'dryRun', 'resume', 'close']) {
      expect(isFromReviewPage({ kind: 'decide', planId: 'p1', nonce: 'n1', decision })).toBe(true);
    }
    expect(isFromReviewPage({ kind: 'openLink', planId: 'p1', index: 0 })).toBe(true);
    expect(isFromReviewPage({ kind: 'copy', planId: 'p1', step: 2 })).toBe(true);
    // S7, the dry run: the copy, a listed file, and the result page's tools.
    for (const action of ['window', 'reveal', 'path']) expect(isFromReviewPage({ kind: 'theCopy', planId: 'p1', action })).toBe(true);
    expect(isFromReviewPage({ kind: 'file', planId: 'p1', nonce: 'n1', list: 'files', index: 3, action: 'diff' })).toBe(true);
    expect(isFromReviewPage({ kind: 'file', planId: 'p1', nonce: 'n1', list: 'conflicts', index: 0, action: 'resolve' })).toBe(true);
    // Git integrity's 1: a file action carries the load's nonce, which the host checks.
    expect(isFromReviewPage({ kind: 'file', planId: 'p1', list: 'conflicts', index: 0, action: 'resolve' })).toBe(false);
    expect(isFromReviewPage({ kind: 'tool', planId: 'p1', tool: 'copyDebug' })).toBe(true);
    expect(isFromReviewPage({ kind: 'tool', planId: 'p1', tool: 'console' })).toBe(true);
  });

  it('refuses everything else, and never throws', () => {
    for (const raw of [null, undefined, 'decide', 42, [], {}, { kind: 'run', argv: ['push'] },
      { kind: 'decide', planId: 'p1', decision: 'continue' },
      { kind: 'decide', planId: 'p1', nonce: 'n1', decision: 'yes' },
      { kind: 'decide', planId: '', nonce: 'n1', decision: 'continue' },
      { kind: 'decide', planId: 'p'.repeat(129), nonce: 'n1', decision: 'continue' },
      { kind: 'openLink', planId: 'p1', index: -1 },
      { kind: 'openLink', planId: 'p1', index: 1.5 },
      { kind: 'openLink', planId: 'p1', index: 'https://evil' },
      { kind: 'copy', planId: 'p1' },
      { kind: 'theCopy', planId: 'p1', action: 'delete' }, { kind: 'theCopy', planId: 'p1', action: '/etc' },
      { kind: 'file', planId: 'p1', list: 'files', index: 0, action: 'write' }, { kind: 'file', planId: 'p1', list: '/tmp', index: 0, action: 'open' },
      { kind: 'file', planId: 'p1', list: 'files', index: '../x', action: 'open' }, { kind: 'file', planId: 'p1', list: 'files', path: '/etc/passwd', action: 'open' },
      { kind: 'tool', planId: 'p1', tool: 'shell' }]) {
      expect(isFromReviewPage(raw), JSON.stringify(raw)).toBe(false);
    }
  });

  it('takes one decision per plan, and a dry run only where the plan allows one', () => {
    expect(nextState('awaiting', 'continue', false)).toBe('continuing');
    expect(nextState('awaiting', 'cancel', false)).toBe('cancelled');
    expect(nextState('awaiting', 'dryRun', true)).toBe('dryRunning');
    expect(nextState('awaiting', 'dryRun', false)).toBe(null);
    // A decision meant for a dry run's page does not cancel a plan awaiting its answer.
    for (const decision of ['resume', 'close', 'again']) expect(nextState('awaiting', decision, true), decision).toBe(null);
    expect(nextState('awaitingApply', 'continue', true)).toBe('applying');
    // After the dry run, Cancel on Apply's page cancels the plan; nothing else answers it.
    expect(nextState('awaitingApply', 'cancel', true)).toBe('cancelled');
    for (const state of ['continuing', 'cancelled', 'dryRunning', 'applying', 'done']) {
      for (const decision of ['continue', 'cancel', 'dryRun']) expect(nextState(state, decision, true), `${state} ${decision}`).toBe(null);
    }
    expect(nextState('awaitingApply', 'dryRun', true)).toBe(null);
  });

  it('gives the page text only: quoted, redacted, copied, no argv', () => {
    const argv = ['push', 'https://u:secret@host/r.git', 'HEAD:main'];
    const plan = oneStepPlan({ id: 'p1', executable: 'git', argv, cwd: '/repo', env: { GIT_ASKPASS: 'https://u:secret2@host' }, repository });
    argv[2] = 'changed';
    expect(plan.steps[0].argv[2]).toBe('HEAD:main');
    const view = planView({ ...plan, touches: { ...plan.touches, remote: { name: 'origin', url: 'https://u:secret3@host/r.git' } } }, 'n1', render, viewOptions);
    const text = JSON.stringify(view);
    for (const secret of ['secret@', 'secret2', 'secret3']) expect(text).not.toContain(secret);
    // The remote and its URL with a separator.
    expect(view.remote).toMatch(/^origin · https:\/\/u:\*\*\*@host\/r\.git$/);
    expect(view.steps[0].words).toEqual(['git', 'push', displayArgument('https://u:***@host/r.git'), displayArgument('HEAD:main')]);
    expect(view.steps[0].title).toBe('Push');
    expect(view.steps[0].network).toBe(true);
    expect(view).not.toHaveProperty('argv');
  });

  it('hides the dry run for a plan with a step or a recovery step that reaches a remote', () => {
    const local = oneStepPlan({ id: 'a', executable: 'git', argv: ['merge', 'x'], cwd: '/r', repository });
    const remote = oneStepPlan({ id: 'b', executable: 'git', argv: ['pull'], cwd: '/r', repository });
    expect(dryRunAllowed(local, true)).toBe(true);
    expect(dryRunAllowed(local, false)).toBe(false);
    expect(dryRunAllowed(remote, true)).toBe(false);
    expect(dryRunAllowed({ ...local, recovery: remote.steps }, true)).toBe(false);
    expect(planView(local, 'n', render, viewOptions).dryRun).toBe(true);
    expect(planView(remote, 'n', render, viewOptions).dryRun).toBe(false);
  });

  it('draws no control, format or line-separator character: each is a visible escape', () => {
    const hidden = '\u202E\u2066\u2067\u2068\u2069\u200B\u2028\r\u001b';
    const todo = `pick 3f2a91c Parser${hidden}\n\treword 8c1d07e txt.evil\n`;
    const plan = oneStepPlan({ id: 'u', executable: 'git', argv: ['rebase', '-i', 'main'], cwd: '/r', env: { GIT_EDITOR: `ed${hidden}` }, stdin: todo, repository });
    const view = planView({ ...plan, touches: { files: [`a.txt${hidden}`], more: 0, refs: [`refs/heads/x${hidden}`], hooks: [`pre${hidden}`], outside: [`/o${hidden}`] } }, 'n', render, viewOptions);
    const shown = view.steps[0].stdin;
    const drawn = [shown.text, ...view.steps[0].env, ...view.files, ...view.refs, ...view.hooks, ...view.outside];
    for (const text of drawn) expect(text.replace(/[\n\t]/g, ''), JSON.stringify(text)).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    expect(shown.text).toBe('pick 3f2a91c Parser⟨U+202E⟩⟨U+2066⟩⟨U+2067⟩⟨U+2068⟩⟨U+2069⟩⟨U+200B⟩⟨U+2028⟩⟨U+000D⟩⟨U+001B⟩\n\treword 8c1d07e txt.evil\n');
    expect(view.files[0]).toBe('a.txt⟨U+202E⟩⟨U+2066⟩⟨U+2067⟩⟨U+2068⟩⟨U+2069⟩⟨U+200B⟩⟨U+2028⟩⟨U+000D⟩⟨U+001B⟩');
    // A path and a remote are names: a character that is drawn as nothing shows too, also in an emoji.
    const named = planView({ ...plan, touches: { files: ['a\u3164', '\u{1f469}\u200d\u{1f4bb}\ufe0f'], more: 0, refs: [], hooks: [], outside: [], remote: { name: 'o\ufe0f' } } }, 'n', render, viewOptions);
    expect([...named.files, named.remote]).toEqual(['a⟨U+3164⟩', '\u{1f469}⟨U+200D⟩\u{1f4bb}⟨U+FE0F⟩', 'o⟨U+FE0F⟩']);
    // The bytes and the sha256 are the input's own, not the drawn text's.
    expect(shown).toMatchObject({ bytes: Buffer.byteLength(todo), sha256: sha256(todo) });
  });

  it('sends at most 64 KiB of a step\'s input, with its size and sha256', () => {
    const big = 'x'.repeat(STDIN_SHOWN + 10);
    const plan = oneStepPlan({ id: 'c', executable: 'git', argv: ['apply', '--reverse', '-'], cwd: '/r', stdin: big, repository });
    const shown = planView(plan, 'n', render, viewOptions).steps[0].stdin;
    expect(shown.text).toHaveLength(STDIN_SHOWN);
    expect(shown).toMatchObject({ truncated: true, bytes: STDIN_SHOWN + 10, sha256: sha256(big) });
  });
});

/** @covers REQ-RVW-003 */
describe('UT-RVW-003 — what runs is what was approved, once and in order', () => {
  it('leaves a display-only step out of the ticket, and refuses one before a reviewed step', () => {
    const shownStep = (argv, displayOnly) => ({ executable: 'git', argv, cwd: '/repo', network: false, ...(displayOnly ? { displayOnly } : {}) });
    const plan = { id: 'p', operation: 'pull', repository, steps: [shownStep(['stash', 'push']), shownStep(['pull']), shownStep(['stash', 'pop', '<x>'], true)],
      description: describeCommand(['pull']), touches: { files: [], more: 0, refs: [], hooks: [] } };
    const ticket = ticketFor(plan, () => '/usr/bin/git');
    expect(ticket.steps).toBe(2);
    expect(ticket.spawns.map((each) => each.argv.join(' '))).toEqual(['stash push', 'pull']);
    // The pop is not a spawn the ticket allows: a third claim finds no step.
    const ledger = newLedger(ticket);
    expect(claim(ledger, ticket, 0)).toBeNull();
    expect(claim(ledger, ticket, 1)).toBeNull();
    expect(claim(ledger, ticket, 2)).not.toBeNull();
    expect(() => ticketFor({ ...plan, steps: [plan.steps[2], plan.steps[0]] }, () => 'git')).toThrow(/display-only/);
    // The page draws it without Copy, its placeholder unquoted and marked.
    const back = planView({ ...plan, steps: [plan.steps[0], plan.steps[1], putBackStep('/repo', 'pull')] }, 'n', render, viewOptions).steps[2];
    expect(back.displayOnly).toBe(true);
    expect(back.words).toEqual(['git', 'stash', 'pop', '--index', '--end-of-options', '<the stash step 1 makes>']);
    expect(back.placeholders).toEqual([5]);
    expect(back.followups[0]).toMatch(/^Runs after step 2/);
    expect(planView(plan, 'n', render, viewOptions).steps[0]).not.toHaveProperty('displayOnly');
  });

  const plan = oneStepPlan({ id: 'p1', executable: 'git', argv: ['commit', '--file=-'], cwd: '/repo', stdin: 'message\n', env: { GIT_EDITOR: ':' }, repository });
  const ticket = ticketFor(plan, git);
  const actual = { executable: '/usr/bin/git', argv: ['commit', '--file=-'], cwd: '/repo', env: { GIT_EDITOR: ':' }, stdin: 'message\n' };

  it('lets the approved spawn through (the control)', () => {
    expect(verifySpawn(ticket.spawns[0], actual)).toBe(null);
    expect(verifySpawn(ticket.spawns[0], { ...actual, stdin: new TextEncoder().encode('message\n') })).toBe(null);
  });

  it('refuses any difference: executable, an argument, the folder, the input, the environment, a missing step', () => {
    const differs = [
      { ...actual, executable: '/tmp/git' },
      { ...actual, argv: ['commit', '--file=-', '--no-verify'] },
      { ...actual, argv: ['commit', '--file=- '] },
      { ...actual, argv: ['commit'] },
      { ...actual, cwd: '/repo/' },
      { ...actual, stdin: 'message' },
      { ...actual, stdin: undefined },
      { ...actual, env: {} },
      { ...actual, env: { GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: 'x' } },
      { ...actual, env: { GIT_EDITOR: 'vi' } },
    ];
    for (const each of differs) expect(verifySpawn(ticket.spawns[0], each), JSON.stringify(each)).not.toBe(null);
    expect(verifySpawn(ticket.spawns[1], actual)).not.toBe(null);
  });

  it('names each step\'s own executable, puts recovery after the steps, and hashes the input as bytes', () => {
    const recovery = { ...plan.steps[0], executable: 'scalar', argv: ['reset', '--soft', 'ORIG_HEAD'], stdin: undefined };
    const both = ticketFor({ ...plan, recovery: [recovery] }, (step) => (step.executable === 'scalar' ? '/usr/bin/scalar' : '/usr/bin/git'));
    expect(both.spawns.map((s) => [s.executable, s.argv[0]])).toEqual([['/usr/bin/git', 'commit'], ['/usr/bin/scalar', 'reset']]);
    expect(both.steps).toBe(1);
    expect(both.spawns[0].stdin).toBe(sha256('message\n'));
    const bytes = new Uint8Array([0xff, 0x00, 0x41]);
    expect(stdinOf(bytes)).toMatchObject({ bytes: 3, sha256: sha256(bytes) });
  });

  const three = ticketFor({ ...plan, steps: [plan.steps[0], plan.steps[0], plan.steps[0]], recovery: [plan.steps[0], plan.steps[0]] }, git);

  it('claims each step once and exactly in order, and one retry after a lock', () => {
    const ledger = newLedger(three);
    expect(claim(ledger, three, 0)).toBe(null);
    expect(render(claim(ledger, three, 0))).toBe('This reviewed step has already run.');
    expect(render(claim(ledger, three, 2))).toBe('This reviewed step runs out of order.');
    expect(render(claim(ledger, three, 3))).toBe('A recovery step runs only after a step failed.');
    settle(ledger, three, 0, { exitCode: 0, refusedOnLock: false });
    expect(claim(ledger, three, 1)).toBe(null);
    settle(ledger, three, 1, { exitCode: 128, refusedOnLock: true });
    expect(claim(ledger, three, 1)).toBe(null);
    expect(claim(ledger, three, 1)).not.toBe(null);
    expect(claim(newLedger(three), three, -1)).not.toBe(null);
  });

  it('opens the recovery on any failure, in order from the first recovery step', () => {
    const ledger = newLedger(three);
    expect(claim(ledger, three, 0)).toBe(null);
    // A lock that stays taken is a failure too: the approved recovery may run.
    settle(ledger, three, 0, { exitCode: 128, refusedOnLock: true });
    expect(render(claim(ledger, three, 4))).toBe('This reviewed step runs out of order.');
    expect(claim(ledger, three, 3)).toBe(null);
    expect(claim(ledger, three, 4)).toBe(null);
    expect(claim(ledger, three, 3)).not.toBe(null);
  });

  it('ignores the outcome of a step never claimed, and a ledger used with another plan\'s ticket', () => {
    const ledger = newLedger(three);
    settle(ledger, three, 2, { exitCode: 1, refusedOnLock: true });
    expect(ledger.failed).toBe(false);
    expect(render(claim(ledger, three, 3))).toBe('A recovery step runs only after a step failed.');
    const other = { ...three, planId: 'other' };
    expect(render(claim(ledger, other, 0))).toBe('This review ticket belongs to another plan.');
    expect(claim(ledger, three, 0)).toBe(null);
    settle(ledger, other, 0, { exitCode: 1, refusedOnLock: false });
    expect(ledger.failed).toBe(false);
  });

  it('builds a one-command plan from an argv: the paths after --, the network, a generic description', () => {
    expect(pathsOf(['restore', '--worktree', '--', ':(literal)a b.txt', 'c'])).toEqual(['a b.txt', 'c']);
    expect(pathsOf(['commit', '-m', 'x'])).toEqual([]);
    const fetch = oneStepPlan({ id: 'f', executable: 'git', argv: ['fetch', 'origin'], cwd: '/r', repository });
    expect(fetch.steps[0].network).toBe(true);
    expect(fetch.steps[0]).not.toHaveProperty('env');
    expect(fetch.description.generic).toBe(true);
    const many = touchesOf(Array.from({ length: TOUCHES_SHOWN + 3 }, (_, i) => `f${i}`));
    expect([many.files.length, many.more]).toEqual([TOUCHES_SHOWN, 3]);
  });
});

/** @covers REQ-RVW-004 */
describe('UT-RVW-004 — the description table names git\'s command', () => {
  it('names every step of every rewrite plan by what it does, and the checkout back', () => {
    const context = { hash: 'c'.repeat(40), abbreviated: 'cccccccc', head: 'h'.repeat(40), branch: 'topic', protectedPatterns: [], parents: 1 };
    const partial = { commit: 'c'.repeat(40), branch: 'topic', paths: ['a.txt'] };
    const plans = [rewordPlan(context, 'm'), squashPlan({ oldest: 'o', newest: 'n' }, 'topic', 'm'), extractPlan(partial, 'k', 'e'), dropSelectedPlan(partial, 'm')];
    const titles = plans.flatMap((plan) => plan.steps.map((step) => rewriteStepTitle(step.args).message));
    // Only the replay falls to the last line; every other step has its own words.
    const replay = 'Replay the later commits and move the branch onto them';
    expect(titles.filter((title) => title === replay)).toHaveLength(plans.length);
    expect(new Set(titles).size).toBeGreaterThanOrEqual(8);
    expect(rewriteStepTitle(['checkout', '--end-of-options', 'topic']).message).toBe('Check the branch out again');
    expect(rewriteStepTitle(['rebase', '--abort']).message).toBe('Abort the rebase');
    // A file or a branch can have the name of an option.
    expect(rewriteStepTitle(['commit', '--only', '--', '--amend']).message).toBe('Commit');
    expect(rewriteStepTitle(['rebase', '--end-of-options', '--abort']).message).not.toBe('Abort the rebase');
    expect(rewriteStepTitle(['rebase', '-i', '--end-of-options', 'x^']).message).toBe('Rebase as the plan says');
    // An amend of HEAD replays nothing and has no recovery, so "how" says nothing of one.
    expect(describeRewrite({ kind: 'reword', commit: 'cccccccc', branch: 'topic', replays: false }).how).toBeNull();
    expect(describeRewrite({ kind: 'reword', commit: 'cccccccc', branch: 'topic', replays: true }).how?.message).toMatch(/checked out again; nothing you have not committed is overwritten/);
    expect(describeRewrite({ kind: 'drop', commit: 'cccccccc', branch: null, count: 2 }).title).toEqual({ message: 'Drop {0} {0,choice,1#commit|2#commits} from {1}', args: [2, 'HEAD'] });
    // One dropped commit by its id; "after them" for a fold of several.
    expect(describeRewrite({ kind: 'drop', commit: 'ceb793ba', branch: 'other', count: 1 }).what).toEqual({ message: 'Removes {0} from {1}; its changes are gone from the branch.', args: ['ceb793ba', 'other'] });
    expect(describeRewrite({ kind: 'squash', commit: 'c', branch: 'other', count: 2, replays: true }).how?.message).toMatch(/^The commits after them/);
    expect(describeRewrite({ kind: 'reword', commit: 'c', branch: 'other', replays: true }).how?.message).toMatch(/^The commits after it /);
    expect(describeCheckout({ ref: 'origin/x', create: 'x' }).title).toEqual({ message: 'Check out {0} as the new branch {1}', args: ['origin/x', 'x'] });
  });

  it('names the hooks git can run for each command, as measured, failing closed', () => {
    const pull = hooksFor(['pull', '--progress', '--end-of-options', 'origin', 'refs/heads/main']);
    // Measured: post-index-change in every pull mode, post-commit in a rebase pull; gc --auto may run.
    for (const hook of ['post-index-change', 'post-commit', 'pre-auto-gc', 'post-merge', 'pre-rebase', 'post-rewrite', 'post-checkout', 'reference-transaction']) {
      expect(pull, hook).toContain(hook);
    }
    expect(hooksFor(['stash', 'push', '--include-untracked', '-m', 'x'])).toEqual(expect.arrayContaining(['post-index-change', 'reference-transaction']));
    expect(hooksFor(['commit', '--cleanup=strip', '--file=-'])).toEqual(expect.arrayContaining(['pre-commit', 'commit-msg', 'prepare-commit-msg', 'post-commit', 'post-index-change']));
    expect(hooksFor(['commit', '--only', '--', '--amend', '--no-verify'])).toContain('pre-commit');
    expect(hooksFor(['commit', '--only', '--', '--amend'])).not.toContain('post-rewrite');
    // --no-verify skips pre-commit and commit-msg only (githooks(5)).
    const quiet = hooksFor(['commit', '--file=-', '--no-verify']);
    expect(quiet).not.toContain('pre-commit');
    expect(quiet).not.toContain('commit-msg');
    expect(quiet).toContain('prepare-commit-msg');
    expect(hooksFor(['push', '--progress', 'origin', 'main'])).toContain('pre-push');
    // Measured: an amend runs post-rewrite, a plain commit not;
    // restore runs post-checkout with --worktree, --staged or both.
    expect(hooksFor(['commit', '--amend', '--only', '--file=-'])).toContain('post-rewrite');
    expect(hooksFor(['commit', '--file=-'])).not.toContain('post-rewrite');
    for (const mode of [['--worktree'], ['--staged'], ['--staged', '--worktree']]) {
      expect(hooksFor(['restore', ...mode, '--', 'a'])).toContain('post-checkout');
    }
    expect(hooksFor(['clean', '-f', '-q', '--', 'a'])).toEqual([]);
    // Unknown, or no subcommand: any hook may run.
    expect([...hooksFor(['frobnicate'])].sort()).toEqual([...ALL_HOOKS].sort());
    expect([...hooksFor([])].sort()).toEqual([...ALL_HOOKS].sort());
  });

  it('finds the subcommand past -c pairs, options, and the values of --git-dir and its kin', () => {
    expect(subcommandOf(['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'x'])).toBe('commit');
    expect(subcommandOf(['--no-pager', 'push'])).toBe('push');
    for (const option of ['--git-dir', '--work-tree', '--namespace', '--super-prefix']) {
      expect(subcommandOf([option, '/x/.git', 'commit']), option).toBe('commit');
    }
    expect(subcommandOf(['--git-dir=/x/.git', 'commit'])).toBe('commit');
    expect(subcommandOf([])).toBe(null);
    expect(isSubcommand('/x/.git')).toBe(false);
    expect(isSubcommand('./run')).toBe(false);
    expect(isSubcommand('cherry-pick')).toBe(true);
  });

  it('describes known commands, keeps unknown ones', () => {
    expect(render(describeCommand(['merge', 'feature']).title)).toBe('Merge');
    expect(describeCommand(['merge', 'feature']).links).toEqual([{ kind: 'git-doc', command: 'merge' }]);
    expect(render(describeCommand(['--git-dir', '/x', 'commit']).title)).toBe('Commit');
    expect(render(describeCommand(['frobnicate']).title)).toBe('Run a git command');
    expect(describeCommand(['frobnicate']).links).toEqual([]);
  });

  it('says the network, failing closed on what it does not know', () => {
    for (const argv of [['push'], ['fetch'], ['pull'], ['clone', 'u'], ['ls-remote', 'origin'], ['submodule', 'update'],
      ['submodule', 'add', 'u'], ['remote', 'add', 'o', 'u'], ['maintenance', 'run'], ['register'], ['run', 'fetch'], ['frobnicate'], [], ['--git-dir', '/x']]) {
      expect(reachesNetwork(argv), argv.join(' ')).toBe(true);
    }
    for (const argv of [['commit'], ['merge', 'x'], ['--git-dir', '/x/.git', 'reset', '--hard'], ['update-ref', 'refs/x', 'y'], ['status']]) {
      expect(reachesNetwork(argv), argv.join(' ')).toBe(false);
    }
  });

  // REQ-RVW-004: every reviewed command is shown with a title and what it does, and a link to git's documentation.
  const shown = (described) => ({
    title: say(described.title), what: say(described.what), how: say(described.how), result: say(described.result), generic: described.generic,
    docs: described.links.filter((link) => link.kind === 'git-doc').map((link) => link.command),
    refs: described.links.filter((link) => link.kind === 'ref').map((link) => link.name),
  });

  it('describes a pull by the integration chosen, into the branch or HEAD, and says nothing is pushed (REQ-SYN-010)', () => {
    const pull = (options, into = 'main') => shown(describePull({ remote: 'origin', branch: 'dev', into, options }));
    const plain = pull([]);
    expect(plain).toMatchObject({ title: 'Pull origin/dev into main', what: 'Fetches dev from origin and brings its commits into main.', generic: false, docs: ['pull'], refs: ['origin/dev'] });
    expect(plain.result).toBe('main has the commits of origin/dev. Nothing is pushed.');
    expect(plain.how).toMatch(/pull\.rebase\) decides/);
    // Each option's effect in prose, not as the bare flag (REQ-SYN-010).
    expect(pull(['rebase', 'autostash']).how).toMatch(/^Your commits on main are replayed on top of the fetched ones \(rebase\), so they get new commit ids\.$/);
    expect(pull(['ffOnly']).how).toMatch(/fast-forward only\); otherwise git stops and changes nothing/);
    expect(pull(['noFf']).how).toMatch(/by a merge commit, even where a fast-forward would do/);
    for (const options of [['rebase'], ['ffOnly'], ['noFf']]) expect(pull(options).how, options[0]).not.toMatch(/--/);
    expect(pull([], null).title).toBe('Pull origin/dev into HEAD');
  });

  it('says a squash pull commits nothing and a no-commit pull stops before the merge commit, as git 2.56 does (cova fix)', () => {
    const pull = (options, setAside) => shown(describePull({ remote: 'origin', branch: 'dev', into: 'main', options, ...(setAside ? { setAside } : {}) }));
    // Measured: `pull --squash` (with --ff-only too) stages the changes and leaves HEAD where it was.
    for (const options of [['squash'], ['squash', 'ffOnly'], ['squash', 'noCommit']]) {
      const squash = pull(options);
      expect(squash.what, options.join(' ')).toBe('Fetches dev from origin and stages its changes in main, without committing.');
      expect(squash.how, options.join(' ')).toBe('The changes of the fetched commits are staged as one change: no commit is made and no merge is recorded, so main does not move. You commit them yourself.');
      expect(squash.result, options.join(' ')).toBe('main has the changes of origin/dev staged as one change, not committed. Nothing is pushed.');
    }
    // Measured: `--no-commit` still fast-forwards where it can, and stops a needed merge before its commit.
    const stop = pull(['noCommit']);
    expect(stop.how).toMatch(/pull\.rebase\) decides between a merge and a rebase\. Where a merge commit would be needed it is not made: the result is staged and you commit it yourself; where the branch can just move forward, it does\.$/);
    expect(stop.result).toBe('main has the commits of origin/dev; where a merge was needed, it is staged, not committed. Nothing is pushed.');
    const noFf = pull(['noFf', 'noCommit']);
    expect(noFf.how).toMatch(/The merge commit is not made: the result is staged and you commit it yourself\.$/);
    expect(noFf.result).toBe('main has the merge of origin/dev staged, not committed. Nothing is pushed.');
    // Measured: a rebase replays and commits whatever --no-commit says; fast-forward only makes no merge commit at all.
    expect(pull(['rebase', 'noCommit'])).toEqual(pull(['rebase']));
    expect(pull(['ffOnly', 'noCommit'])).toEqual(pull(['ffOnly']));
    // Set aside around it, the same honesty.
    expect(pull(['squash'], 'smart').result).toBe('main has the changes of origin/dev staged as one change, not committed. Your changes are as they were. Nothing is pushed.');
    expect(pull(['squash'], 'force').result).toMatch(/^main has the changes of origin\/dev staged as one change, not committed\. Your changes to those files are in the new stash/);
  });

  it('describes Smart Pull and Force Pull by what is set aside and how it comes back (REQ-SYN-011)', () => {
    const smart = shown(describePull({ remote: 'origin', branch: 'dev', into: 'main', options: ['rebase'], setAside: 'smart' }));
    expect(smart.title).toBe('Set your changes aside, pull origin/dev, put them back');
    expect(smart.what).toMatch(/untracked files included, in a stash; pulls origin\/dev into main; then puts the changes back/);
    expect(smart.how).toMatch(/^Your commits on main are replayed .* applied with --index, so what was staged comes back staged/);
    expect(smart.result).toBe('main has the commits of origin/dev, and your changes are as they were. Nothing is pushed.');
    expect(smart.docs).toEqual(['pull', 'stash']);
    const force = shown(describePull({ remote: 'origin', branch: 'dev', into: null, options: ['ffOnly'], setAside: 'force' }));
    expect(force.title).toBe('Set the files in the way aside and pull origin/dev');
    expect(force.what).toMatch(/the files git named, staged and unstaged, in a stash, and pulls origin\/dev into HEAD/);
    expect(force.how).toMatch(/fast-forward only/);
    expect(force.result).toMatch(/in the new stash, which `git stash apply` brings back\. Nothing is pushed\.$/);
    expect(force.docs).toEqual(['pull', 'stash']);
  });

  it('describes a rollback by its file count, deleting added files only when asked, and says it cannot be undone (REQ-CMT-060)', () => {
    const kept = shown(describeRollback({ files: 1, deletes: false }));
    expect(kept.title).toBe('Roll back 1 file');
    expect(kept.what).toMatch(/added files are unstaged and stay on disk/);
    expect(kept.result).toMatch(/added files are untracked.*this cannot be undone/);
    expect(kept.docs).toEqual(['restore']);
    const deleted = shown(describeRollback({ files: 3, deletes: true }));
    expect(deleted.title).toBe('Roll back 3 files');
    expect(deleted.what).toMatch(/deletes the local copies of the added ones/);
    expect(deleted.result).toMatch(/the deleted copies, are not kept anywhere: this cannot be undone/);
    expect(deleted.docs).toEqual(['restore', 'clean']);
  });

  it('heads each rollback step by what it does, for every command rollbackSteps builds', () => {
    const target = (path, extra = {}) => ({ path, repositoryPath: path, status: 'modified', ...extra });
    const plan = {
      revert: [target('w', { side: 'unstaged' }), target('s', { side: 'staged', stagedOnly: true }), target('b')],
      unstageFirst: [target('n', { status: 'added' })],
      deleteUntracked: [target('u', { status: 'untracked' })],
    };
    expect(rollbackSteps(plan, true).map((argv) => [argv.slice(0, argv.indexOf('--')).join(' '), say(rollbackStepTitle(argv))])).toEqual([
      ['restore --worktree', 'Put the working tree back as the index has it'],
      ['restore --staged', 'Unstage the staged changes'],
      ['restore --staged --worktree', 'Put the files back as the last commit has them'],
      ['rm --cached -r', 'Unstage the added files'],
      ['clean -f -q', 'Delete the added files'],
    ]);
  });

  it('describes a commit and an amend on the branch or HEAD, and Commit and Push with the push after it, whose failure keeps the commit (REQ-CMT-075)', () => {
    const commit = (extra) => shown(describeCommit({ branch: 'main', files: 2, amend: false, push: null, ...extra }));
    expect(commit({})).toMatchObject({ title: 'Commit on main', what: 'Records the 2 staged files as a new commit on main, with the message shown below.', how: null, result: 'main has the new commit. Nothing is pushed.', docs: ['commit'] });
    expect(commit({ files: 1 }).what).toMatch(/^Records the 1 staged file as/);
    expect(commit({ files: 0 }).what).toMatch(/^Records the 0 staged files as/);
    const amend = commit({ amend: true, branch: null });
    expect(amend.title).toBe('Amend the last commit on HEAD');
    expect(amend.what).toBe('Replaces the last commit on HEAD with one that has the 2 staged files and the message shown below.');
    expect(amend.result).toMatch(/the commit it replaces stays reachable through the reflog\. Nothing is pushed\.$/);
    const push = { remote: 'origin', branch: 'main' };
    const pushed = commit({ push });
    expect(pushed.title).toBe('Commit on main and push to origin/main');
    expect(pushed.how).toBe('Then pushes main to origin/main. If the push fails, the commit stays.');
    expect(pushed.result).toBe('main has the new commit, and so has origin/main.');
    expect(pushed.docs).toEqual(['commit', 'push']);
    expect(commit({ push, amend: true }).title).toBe('Amend the last commit on main and push it to origin/main');
  });

  it('describes Add Commits to Remote Branch as copies with new hashes, pushed from a temporary worktree, the user\'s branch untouched (REQ-SYN-039)', () => {
    const one = shown(describePublish({ commits: 1, remote: 'origin', branch: 'feature' }));
    expect(one.title).toBe('Copy 1 commit onto origin/feature and push');
    expect(shown(describePublish({ commits: 2, remote: 'origin', branch: 'feature' })).title).toBe('Copy 2 commits onto origin/feature and push');
    expect(one.what).toMatch(/in a temporary worktree under the extension's storage, and pushes the result to origin\./);
    expect(one.how).toMatch(/detached at origin\/feature, so no local branch is made.*the worktree is removed \(a cherry-pick in it is aborted first\)/);
    // "The confirmation MUST say so before the push": copies with new hashes.
    expect(one.result).toBe('origin/feature on the remote has copies of the commits, with new hashes; your HEAD, branches and files are as they were.');
    expect(one.refs).toEqual(['origin/feature']);
    expect(one.docs).toEqual(['cherry-pick', 'push', 'worktree']);
  });

  it('describes Smart Checkout, Discard and Check Out, and a reset-then-checkout by what each sets aside or moves (REQ-BRN-020, REQ-BRN-021)', () => {
    const smart = shown(describeCheckout({ ref: 'feat', setAside: 'smart', command: 'switch' }));
    expect(smart.title).toBe('Set your changes aside, check out feat, put them back');
    expect(smart.how).toMatch(/^Switches HEAD and the working tree to feat\. Afterwards that same stash is applied with --index/);
    expect(smart.result).toBe('HEAD is on feat, and your changes are as they were. Nothing is pushed.');
    expect(smart.docs).toEqual(['switch', 'stash']);
    const force = shown(describeCheckout({ ref: 'origin/x', create: 'x', setAside: 'force' }));
    expect(force.title).toBe('Set your changes aside and check out origin/x');
    expect(force.how).toBe('Creates the branch x, tracking origin/x, and switches HEAD and the working tree to it.');
    expect(force.result).toMatch(/Your changes are in the new stash, which `git stash apply` brings back/);
    expect(force.docs).toEqual(['checkout', 'stash']);
    const reset = shown(describeCheckout({ ref: 'feat', resetTo: 'origin/feat' }));
    expect(reset.title).toBe('Reset feat to origin/feat and check it out');
    expect(reset.result).toMatch(/^HEAD is on feat, at the commit of origin\/feat\. The commits feat had that origin\/feat does not stay reachable through the reflog/);
    expect(reset.refs).toEqual(['feat', 'origin/feat']);
    expect(reset.docs).toEqual(['checkout', 'branch']);
    expect(shown(describeCheckout({ ref: 'v1.0' }))).toMatchObject({ title: 'Check out v1.0', how: null, result: expect.stringMatching(/^HEAD is on v1\.0\./) });
  });

  it('describes Modify\'s steps and the interactive rebases by what git does at each, and Undo by reset (REQ-RWR-005)', () => {
    const rewrite = (kind, extra = {}) => shown(describeRewrite({ kind, commit: 'c1', branch: 'topic', ...extra }));
    expect(rewrite('modify')).toMatchObject({ title: 'Modify c1 on topic', how: expect.stringMatching(/^git stops at c1 and waits/) });
    expect(rewrite('modifyStage')).toMatchObject({ title: 'Stage the changes of c1 on topic', how: null });
    expect(rewrite('modifyAmend')).toMatchObject({ title: 'Amend c1 on topic', how: null });
    for (const kind of ['modifyContinue', 'modifyDrop']) expect(rewrite(kind).how, kind).toMatch(/^git rebase --continue replays the later commits/);
    for (const kind of ['rebase', 'rebaseOnto']) {
      expect(rewrite(kind).how, kind).toMatch(/^git runs the plan from the rebase editor/);
      expect(rewrite(kind).docs, kind).toEqual(['rebase']);
    }
    expect(rewrite('undo')).toMatchObject({ title: 'Undo c1', docs: ['reset', 'update-ref'] });
    expect(rewrite('fixup', { count: 3, replays: true }).how).toMatch(/^The commits after them are replayed/);
    expect(rewrite('into', { count: 2, branch: null }).title).toBe('Squash 2 commits into the oldest on HEAD');
    expect(rewrite('drop', { count: 1 }).how).toMatch(/^git rebase replays the commits after them onto their parent/);
    expect(rewrite('extract', { count: 2 }).title).toBe('Move 2 files out of c1 into a new commit');
    expect(rewrite('dropSelected', { count: 2 }).title).toBe('Remove 2 files\' changes from c1');
    expect(rewrite('dropSelected', { count: 1 }).title).toBe('Remove 1 file\'s changes from c1');
  });

  it('heads the backup, branch-delete and clean steps of a rewrite by what each does', () => {
    expect(say(rewriteStepTitle(['update-ref', '-d', '--end-of-options', 'refs/heads/topic', 'c'.repeat(40)]))).toBe('Delete the branch, which leaves it with no commit');
    expect(say(rewriteStepTitle(['update-ref', '--end-of-options', 'refs/gongjubao/backup/x', 'c'.repeat(40)]))).toBe('Keep the commit under a backup reference');
    expect(say(rewriteStepTitle(['clean', '-f', '-q', '--', 'a.txt']))).toBe('Delete the copies of the selected files the commit deleted');
    expect(say(rewriteStepTitle(['clean', '-f', '--', 'a.txt']))).toBe('Delete the selected files the commit added');
    expect(say(rewriteStepTitle(['reset', '--no-quiet', 'c'.repeat(40), '--']))).toBe('Move HEAD back to the commit, keeping the files as they are');
  });

  it('labels each kind of link with its own label, passing the command, path or ref', () => {
    const labels = {
      gitDoc: (command) => ({ message: 'git {0} docs', args: [command] }), ourDoc: { message: 'Our docs', args: [] }, diff: { message: 'Diff', args: [] },
      file: (path) => ({ message: 'Open {0}', args: [path] }), patch: { message: 'Patch', args: [] }, ref: (name) => ({ message: 'Show {0}', args: [name] }),
    };
    const links = [
      { kind: 'git-doc', command: 'merge' }, { kind: 'our-doc', slug: 'sync' }, { kind: 'diff', left: 'a', right: 'b' },
      { kind: 'file', path: 'src/a.ts' }, { kind: 'patch', step: 1 }, { kind: 'ref', name: 'origin/dev' },
    ];
    expect(links.map((link) => linkLabel(link, say, labels))).toEqual(['git merge docs', 'Our docs', 'Diff', 'Open src/a.ts', 'Patch', 'Show origin/dev']);
  });

  it('builds a documentation address only from a name it can trust', () => {
    expect(linkAddress({ kind: 'git-doc', command: 'cherry-pick' }, 'v1')).toBe('https://git-scm.com/docs/git-cherry-pick');
    expect(linkAddress({ kind: 'git-doc', command: '../../evil' }, 'v1')).toBe(null);
    expect(linkAddress({ kind: 'our-doc', slug: 'sync' }, 'v0.12.0')).toBe('https://github.com/wireless-cable/gongjubao/blob/v0.12.0/docs/functions/REFERENCE.md#sync');
    expect(linkAddress({ kind: 'our-doc', slug: 'a#b' }, 'v1')).toBe(null);
    expect(linkAddress({ kind: 'file', path: 'a' }, 'v1')).toBe(null);
  });
});

/** @covers REQ-RVW-005 */
describe('UT-RVW-005 — whether the repository moved since the plan was shown', () => {
  const head = 'a'.repeat(40);
  const base = {
    head: `${head}\n`, refs: 'refs/heads/main x\n', index: '100644 x 0\ta\0', status: ' M a.txt\0?? new file.txt\0R  new.ts\0old.ts\0',
    operation: [null, null, null, null, null, null, null, null, null], contents: 'h1\nh2\nh3\n',
  };

  it('reads porcelain v1 -z, renames included, and hashes the content of what is not deleted', () => {
    expect(parseStatus(base.status)).toEqual({ 'a.txt': ' M', 'new file.txt': '??', 'new.ts': 'R ' });
    expect(parseStatus('')).toEqual({});
    expect(contentPaths({ 'b.txt': ' M', 'a.txt': '??', 'gone.txt': ' D', 'staged-gone.txt': 'D ', 'both.txt': 'AD', 'x\ny': ' M' })).toEqual(['a.txt', 'b.txt', 'x\ny']);
    // git reads a line that starts with a quote as a quoted name, and drops a return at its end.
    expect(stdinPaths(['a b', '"a\\b', 'c\r', 'x\ny'])).toBe('"a b"\n"\\"a\\\\b"\n"c\\r"\n"x\\ny"\n');
    expect(CONTENT_READ).toEqual(['hash-object', '--no-filters', '--stdin-paths']);
    expect(OPERATION_PATHS_READ.slice(0, 3)).toEqual(['rev-parse', '--git-path', 'MERGE_HEAD']);
  });

  it('says nothing when nothing moved (the control), and names each kind of change', () => {
    const before = fingerprintOf(base);
    expect(before.head).toBe(head);
    expect(drift(before, fingerprintOf(base))).toEqual([]);
    expect(render(drift(before, fingerprintOf({ ...base, head: `${'b'.repeat(40)}\n` }))[0])).toBe('HEAD moved from aaaaaaa to bbbbbbb.');
    expect(drift(before, fingerprintOf({ ...base, refs: 'refs/heads/main y\n' }))).toHaveLength(1);
    expect(drift(before, fingerprintOf({ ...base, index: '' }))).toHaveLength(1);
    const merging = fingerprintOf({ ...base, operation: [`${head}\n`, null, null, null, null, null, null, null, null] });
    expect(render(drift(before, merging)[0])).toMatch(/^A merge, rebase/);
    const edited = fingerprintOf({ ...base, contents: 'h1\nh2-changed\nh3\n' });
    expect(render(drift(before, edited)[0])).toBe('The content of changed files is different.');
    const added = fingerprintOf({ ...base, status: ' M a.txt\0 M b.txt\0' });
    expect(changedFiles(before, added)).toEqual(['b.txt', 'new file.txt', 'new.ts']);
    expect(fingerprintOf({ ...base, head: '' }).head).toBe(null);
  });

  it('never takes a repository that could not be read as unchanged: a failed read is drift, on either side', () => {
    const empty = { ...base, head: '', refs: '', index: '', status: '', contents: '' };
    expect(drift(fingerprintOf(empty), fingerprintOf(empty))).toEqual([]);
    const failed = fingerprintOf({ ...empty, unreadable: true });
    expect(render(drift(failed, fingerprintOf({ ...empty, unreadable: true }))[0])).toMatch(/could not be read/);
    expect(drift(fingerprintOf(base), fingerprintOf({ ...base, unreadable: true }))).toHaveLength(1);
    expect(drift(fingerprintOf({ ...base, unreadable: true }), fingerprintOf(base))).toHaveLength(1);
  });

  it('names each reference that changed by its full name, added, removed or moved, three and a count', () => {
    const deep = (m) => m.args.reduce((text, arg, index) => text.replace(`{${index}}`,
      Array.isArray(arg) ? arg.map((each) => (typeof each === 'string' ? each : deep(each))).join(', ') : typeof arg === 'object' ? deep(arg) : String(arg)), m.message);
    const two = { ...base, refs: 'refs/heads/main x\nrefs/remotes/origin/main o1\n' };
    const before = fingerprintOf(two);
    expect(before.refs).toEqual({ 'refs/heads/main': 'x', 'refs/remotes/origin/main': 'o1' });
    expect(drift(before, fingerprintOf(two))).toEqual([]);
    const fetched = drift(before, fingerprintOf({ ...two, refs: 'refs/heads/main x\nrefs/remotes/origin/main o2\n' }));
    expect(fetched.map(deep)).toEqual(['Changed references: refs/remotes/origin/main (moved).']);
    const many = 'refs/heads/main y\nrefs/stash s\nrefs/tags/v1 t\nrefs/tags/v2 t\nrefs/tags/v\u202e3 t\n';
    expect(drift(before, fingerprintOf({ ...two, refs: many })).map(deep)).toEqual([
      'Changed references: refs/heads/main (moved), refs/remotes/origin/main (removed), refs/stash (added), 3 more.',
    ]);
    expect(changedRefs({ a: '1', b: '2' }, { b: '3', c: '4' })).toEqual([
      { name: 'a', change: 'removed' }, { name: 'b', change: 'moved' }, { name: 'c', change: 'added' },
    ]);
    // A name is git data: a bidi override is shown escaped (DESIGN D7); HEAD moving names the branch too.
    const odd = drift(fingerprintOf({ ...two, refs: '' }), fingerprintOf({ ...two, refs: 'refs/tags/v\u202e3 t\n', head: `${'b'.repeat(40)}\n` }));
    expect(odd.map(deep)).toEqual(['HEAD moved from aaaaaaa to bbbbbbb.', 'Changed references: refs/tags/v⟨U+202E⟩3 (added).']);
  });

  it('a remote-tracking reference that moved counts only when the plan reads it', () => {
    const deep = (m) => m.args.reduce((text, arg, index) => text.replace(`{${index}}`,
      Array.isArray(arg) ? arg.map((each) => (typeof each === 'string' ? each : deep(each))).join(', ') : typeof arg === 'object' ? deep(arg) : String(arg)), m.message);
    const two = { ...base, refs: 'refs/heads/main x\nrefs/heads/dev d\nrefs/remotes/origin/main o1\nrefs/remotes/origin/dev o3\n' };
    const before = fingerprintOf(two);
    // A fetch: origin/main and origin/dev moved, origin/new added, origin/old removed.
    const fetched = fingerprintOf({ ...two, refs: 'refs/heads/main x\nrefs/heads/dev d\nrefs/remotes/origin/main o2\nrefs/remotes/origin/dev o4\nrefs/remotes/origin/new n\n' });
    const step = (...argv) => ({ executable: 'git', argv, cwd: '/r', network: false });
    const plan = (...steps) => ({ steps });
    const says = (p) => drift(before, fetched, p).map(deep);
    // Smart Checkout of a local branch: stash, checkout, put back; none of them reads a remote ref.
    const smart = plan(step('stash', 'push', '--include-untracked', '-m', 'Smart Checkout dev'), step('checkout', '--end-of-options', 'dev'),
      { ...step('stash', 'pop', '--index', '--end-of-options', '<the stash step 1 makes>'), displayOnly: true });
    expect(says(smart)).toEqual([]);
    expect(says(plan(step('commit', '-m', 'x'), step('reset', '--hard', 'HEAD~1')))).toEqual([]);
    // No plan: every reference counts, as before.
    expect(says(undefined)).toEqual(['Changed references: refs/remotes/origin/dev (moved), refs/remotes/origin/main (moved), refs/remotes/origin/new (added).']);
    // A step that names the ref, in any of git's spellings, still stops on it, and on nothing else.
    for (const argv of [['reset', '--hard', 'refs/remotes/origin/main'], ['cherry-pick', 'dev..origin/main'],
      ['checkout', '--detach', 'remotes/origin/main^{commit}'], ['restore', '--source=origin/main~2', '--', 'a']]) {
      expect(says(plan(step('stash', 'push'), step(...argv))), argv.join(' ')).toEqual(['Changed references: refs/remotes/origin/main (moved).']);
    }
    // A symmetric difference names both sides (git-integrity B1): `checkout A...B` detaches at their merge base.
    for (const argv of [['checkout', '--end-of-options', 'main...origin/dev'], ['cherry-pick', 'main...origin/dev'], ['restore', '--source=main...origin/dev', '--', 'a']]) {
      expect(says(plan(step(...argv))), argv.join(' ')).toEqual(['Changed references: refs/remotes/origin/dev (moved).']);
    }
    // `update-ref --stdin -z` separates by NUL.
    expect(says(plan({ ...step('update-ref', '--stdin', '-z'), stdin: { kind: 'other', text: 'update\0refs/heads/x\0origin/new\0', bytes: 1, sha256: '' } })))
      .toEqual(['Changed references: refs/remotes/origin/new (added).']);
    // Recovery steps count too; a name in stdin counts.
    expect(says({ steps: [step('commit')], recovery: [step('reset', 'origin/main')] })).toEqual(['Changed references: refs/remotes/origin/main (moved).']);
    expect(says(plan({ ...step('update-ref', '--stdin'), stdin: { kind: 'other', text: 'update refs/heads/x origin/new\n', bytes: 1, sha256: '' } })))
      .toEqual(['Changed references: refs/remotes/origin/new (added).']);
    // A bare name a checkout guesses from a remote branch counts when no local branch or tag has it (checkout's DWIM).
    expect(says(plan(step('checkout', '--end-of-options', 'new')))).toEqual(['Changed references: refs/remotes/origin/new (added).']);
    // Through the upstream, the previous branch, every ref, or a command that may: every remote-tracking ref counts.
    for (const argv of [['rebase', '--onto', 'origin/main', 'x'], ['rebase', 'origin'], ['reset', '--hard', '@{u}'], ['reset', 'dev@{UPSTREAM}'], ['checkout', '-'], ['checkout', '@{-1}'], ['pull', '--ff-only'], ['push', '--force-with-lease'],
      ['rebase'], ['merge'], ['branch', '-d', 'dev'], ['gc'], ['rev-list', '--all'], ['co', 'dev'], ['-c', 'x=y']]) {
      expect(says(plan(step(...argv))), argv.join(' ')).toHaveLength(1);
      expect(says(plan(step(...argv)))[0], argv.join(' ')).toMatch(/origin\/main \(moved\)/);
    }
    expect(says(plan({ ...step('anything'), executable: { tool: 'difftool' } }))).toHaveLength(1);
    // Everything else still stops: a local branch, a tag, the stash, HEAD, beside an ignored fetch.
    const local = fingerprintOf({ ...two, refs: 'refs/heads/main y\nrefs/heads/dev d\nrefs/remotes/origin/main o2\nrefs/remotes/origin/dev o3\nrefs/tags/v1 t\nrefs/stash s\n', head: `${'b'.repeat(40)}\n` });
    expect(drift(before, local, smart).map(deep)).toEqual(['HEAD moved from aaaaaaa to bbbbbbb.', 'Changed references: refs/heads/main (moved), refs/stash (added), refs/tags/v1 (added).']);
    // A local branch removed beside the guessed name: the guess now reads the remote ref.
    const gone = fingerprintOf({ ...two, refs: 'refs/heads/main x\nrefs/remotes/origin/main o1\nrefs/remotes/origin/dev o4\n' });
    expect(drift(fingerprintOf({ ...two, refs: 'refs/heads/main x\nrefs/remotes/origin/main o1\nrefs/remotes/origin/dev o3\n' }), gone, plan(step('checkout', 'dev'))).map(deep))
      .toEqual(['Changed references: refs/remotes/origin/dev (moved).']);
  });
});

/** @covers REQ-RVW-004 */
describe('UT-RVW-006 — which commands are reviewed at each level, failing closed', () => {
  const at = (level, argv, intent = 'mutate') => isReviewed(argv, level, intent);

  it('reviews nothing at none, the default, and reads the setting safely', () => {
    expect(at('none', ['reset', '--hard'])).toBe(false);
    expect(reviewLevelOf('some')).toBe('some');
    for (const value of [undefined, true, 'ALL', 1]) expect(reviewLevelOf(value)).toBe('none');
  });

  it('reviews the history-changing writes, commit, checkout and rollback at some and all', () => {
    for (const argv of [['merge', 'x'], ['rebase', '-i', 'x'], ['pull'], ['cherry-pick', 'a'], ['revert', 'a'], ['reset', '--hard'],
      ['commit', '--file=-'], ['commit', '--amend'], ['branch', '-D', 'x'], ['branch', '--force', 'x', 'y'], ['tag', '-d', 'v1'],
      ['push', '--force-with-lease=main:abc', 'origin'], ['push', 'origin', '+main'], ['push', 'origin', ':gone'], ['push', 'origin', 'main'],
      ['worktree', 'remove', '--force', 'w'], ['checkout', 'main'], ['checkout', '-B', 'x', 'y'], ['switch', 'main'],
      ['restore', '--worktree', '--', 'a'], ['restore', '--', 'a'], ['clean', '-f', '--', 'a'], ['apply', '--reverse', '-'],
      ['update-ref', 'refs/heads/x', 'abc'], ['update-ref', '-d', 'refs/heads/x'], ['update-ref', '--stdin'],
      ['read-tree', '-m', '-u', 'HEAD'], ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'x'],
      ['--git-dir', '/x/.git', 'commit', '-m', 'x'], ['frobnicate'], [], ['/x/.git', 'commit']]) {
      for (const level of ['some', 'all']) expect(at(level, argv), `${level}: ${argv.join(' ')}`).toBe(true);
    }
  });

  it('reviews staging at all only, and stash, fetch and status never', () => {
    for (const argv of [['add', '--', 'a'], ['restore', '--staged', '--', 'a'], ['rm', '--cached', '--', 'a'], ['update-index', '--add'],
      ['hash-object', '-w', 'a'], ['apply', '--cached', '-']]) {
      expect(at('some', argv), `some: ${argv.join(' ')}`).toBe(false);
      expect(at('all', argv), `all: ${argv.join(' ')}`).toBe(true);
    }
    for (const argv of [['stash', 'push'], ['stash', 'pop', '--index'], ['fetch', 'origin'], ['status']]) {
      for (const level of ['some', 'all']) expect(at(level, argv), `${level}: ${argv.join(' ')}`).toBe(false);
    }
  });

  it('catches a write run with read intent, and lets real reads through', () => {
    for (const argv of [['rebase', '-i', 'main'], ['update-ref', 'refs/x', 'y'], ['checkout', 'x'], ['read-tree', '-m', '-u', 'HEAD'], ['/x', 'commit']]) {
      expect(at('some', argv, 'read'), argv.join(' ')).toBe(true);
    }
    for (const argv of [['log'], ['branch', '--list'], ['tag', '-l'], ['worktree', 'list'], ['apply', '--check', '-'], ['read-tree', 'HEAD'],
      ['rev-parse', 'HEAD'], ['merge-base', 'a', 'b'], ['stash', 'list'], ['--version'], ['--exec-path'], ['symbolic-ref', 'HEAD'],
      ['config', '--get', 'user.name'], ['config', 'get', 'user.name'], ['remote'], ['remote', 'get-url', 'origin'], ['submodule', 'status'],
      ['sparse-checkout', 'list'], ['notes', 'show', 'HEAD'], ['reflog', 'show'], ['replace', '-l']]) {
      expect(at('all', argv, 'read'), argv.join(' ')).toBe(false);
    }
    for (const argv of [['symbolic-ref', 'HEAD', 'refs/heads/x'], ['symbolic-ref', '--delete', 'HEAD'], ['config', 'user.name', 'x'],
      ['config', '--unset', 'x'], ['sparse-checkout', 'set', 'a'], ['remote', 'add', 'o', 'u'], ['submodule', 'update'], ['notes', 'add', '-m', 'x'],
      ['reflog', 'expire', '--all'], ['reflog', 'delete', 'HEAD@{1}'], ['gc'], ['prune'], ['replace', 'a', 'b'], ['maintenance', 'run']]) {
      expect(at('some', argv, 'read'), argv.join(' ')).toBe(true);
    }
    // With no subcommand: a read is not a write; a write, or a path in its place, fails closed.
    expect(at('some', ['--version'], 'mutate')).toBe(true);
    expect(at('some', ['/x', 'commit'], 'read')).toBe(true);
  });

  it('reviews a fetch that writes a local branch or tag, not one into remote-tracking branches (reviewfix 1)', () => {
    // The branch popup's Update on a branch not checked out (`updateArgs`): a branch moved with no page before.
    for (const argv of [['fetch', '--end-of-options', 'origin', 'refs/heads/main:refs/heads/feature'], ['fetch', 'origin', '+main:feature'],
      ['fetch', 'origin', 'refs/tags/v1:refs/tags/v1'], ['fetch', 'origin', 'main:refs/heads/x', 'refs/heads/y:refs/remotes/origin/y']]) {
      for (const level of ['some', 'all']) for (const intent of ['mutate', 'read']) expect(at(level, argv, intent), `${level} ${intent}: ${argv.join(' ')}`).toBe(true);
    }
    // GI N1 of reviewfix: a refspec after `--end-of-options` that starts with `-`, and one in an option's value.
    for (const argv of [['fetch', '--end-of-options', 'origin', '-x:refs/heads/y'], ['fetch', '--refmap=+refs/heads/*:refs/heads/*', 'origin', 'main']]) {
      expect(at('some', argv), argv.join(' ')).toBe(true);
    }
    // GI N2: `--prune-tags` (and `-P`) deletes local tags the remote lacks: Fetch with the tag mode `sync` builds it.
    for (const argv of [['fetch', '--progress', '--prune', '--prune-tags', '--end-of-options', 'origin'], ['fetch', '-P', 'origin']]) {
      expect(at('some', argv), argv.join(' ')).toBe(true);
    }
    expect(at('all', ['fetch', '--progress', '--end-of-options', 'origin']), 'the default fetch').toBe(false);
    for (const argv of [['fetch'], ['fetch', '--progress', '--end-of-options', 'origin'], ['fetch', 'origin', 'refs/heads/x:refs/remotes/origin/x'],
      ['fetch', 'origin', '+refs/heads/*:refs/remotes/origin/*'], ['fetch', 'origin', 'main'], ['fetch', '--unshallow']]) {
      expect(at('all', argv), argv.join(' ')).toBe(false);
    }
  });

  it('reads no option after `--` or `--end-of-options`: a file or a tag can have the name of one', () => {
    for (const argv of [['rm', '-f', '--', 'a', '--cached'], ['restore', '--source=HEAD', '--', '--staged'], ['apply', '--', '--cached']]) {
      expect(at('some', argv), argv.join(' ')).toBe(true);
    }
    for (const argv of [['merge', '--end-of-options', '--abort'], ['rebase', '--end-of-options', '--quit'], ['cherry-pick', '--end-of-options', '--abort']]) {
      for (const level of ['some', 'all']) expect(at(level, argv), `${level}: ${argv.join(' ')}`).toBe(true);
    }
    expect(at('all', ['tag', '--end-of-options', '--list'], 'read')).toBe(true);
    // The controls: the option itself, before a path or a name of any kind.
    expect(at('some', ['rm', '--cached', '--', '--worktree'])).toBe(false);
    expect(at('some', ['restore', '--staged', '--', '--worktree'])).toBe(false);
    expect(at('all', ['merge', '--abort'])).toBe(false);
  });

  it('lets Prune Remote\'s preview, `remote prune --dry-run`, through as a read; the prune itself is reviewed (reviewfix 2)', () => {
    for (const argv of [['remote', 'prune', '--dry-run', '--end-of-options', 'origin'], ['remote', 'prune', '-n', 'origin']]) {
      expect(at('all', argv, 'read'), argv.join(' ')).toBe(false);
    }
    expect(at('some', ['remote', 'prune', '--end-of-options', 'origin'], 'read')).toBe(true);
    expect(at('some', ['remote', 'prune', '--end-of-options', 'origin'], 'mutate')).toBe(true);
    expect(at('some', ['remote', 'prune', '--dry-run', 'origin'], 'mutate'), 'a dry run asked for as a write is still asked about').toBe(true);
  });
});

/** @covers REQ-RVW-006 */
describe('UT-RVW-016 — Set Review Mode… and its status-bar item', () => {
  it('offers None, Some and All in the setting\'s order, each with the setting\'s own description, the current one marked', () => {
    const choices = reviewModeChoices('some');
    expect(choices.map((each) => [each.level, each.label.message, each.current])).toEqual([['none', 'None', false], ['some', 'Some', true], ['all', 'All', false]]);
    // The details are the setting's enumDescriptions, word for word.
    const nls = JSON.parse(readFileSync(new URL('../package.nls.json', import.meta.url), 'utf8'));
    expect(choices.map((each) => each.detail.message)).toEqual(['none', 'some', 'all'].map((level) => nls[`configuration.gongjubao.reviewMode.${level}`]));
    expect(reviewModeChoices('none').filter((each) => each.current).map((each) => each.level)).toEqual(['none']);
  });

  it('shows Review: Some or Review: All, and nothing at none, the default', () => {
    expect(reviewModeStatus('none')).toBeNull();
    expect(reviewModeStatus('some')).toEqual({ text: { message: '$(eye) Review: {0}', args: [{ message: 'Some', args: [] }] }, tooltip: expect.objectContaining({ message: 'Review mode: {0}. Click to change it.' }) });
    expect(reviewModeStatus('all')?.text.args).toEqual([{ message: 'All', args: [] }]);
  });
});

/** @covers REQ-RVW-023 */
describe('UT-RVW-023 — the command box\'s colours', () => {
  const words = ['git', 'commit', '--cleanup=strip', '--file=-', '-q', '--end-of-options', 'main', '--', 'a b.txt', '-n'];
  const tokens = commandTokens(words);
  it('tells the executable, the options, the values and the paths apart', () => {
    expect(tokens.map((runs) => runs.map((run) => `${run.kind}:${run.text}`))).toEqual([
      ['executable:git'], ['executable:commit'], ['option:--cleanup=', 'value:strip'], ['option:--file=', 'value:-'], ['option:-q'],
      ['option:--end-of-options'], ['value:main'], ['option:--'], ['path:a b.txt'], ['path:-n'],
    ]);
  });
  it('draws the same characters: each word\'s runs joined are the word', () => {
    expect(tokens.map((runs) => runs.map((run) => run.text).join(''))).toEqual(words);
    expect(commandTokens(['git', '--option=', '-'])).toEqual([[{ text: 'git', kind: 'executable' }], [{ text: '--option=', kind: 'option' }], [{ text: '-', kind: 'value' }]]);
  });
  it('leaves the copied command line alone (the host builds it from the plan)', () => {
    expect(displayCommandLine('git', words)).toBe(displayCommandLine('git', tokens.map((runs) => runs.map((run) => run.text).join(''))));
  });
});

/** @covers REQ-RVW-024 */
describe('UT-RVW-024 — a plan\'s files as a list that folds', () => {
  it('folds a list of more than five', () => {
    expect(FILES_OPEN_UP_TO).toBe(5);
  });
  it('shows each file\'s name, then its folder', () => {
    expect(fileRow('src/ast/node.ts')).toEqual({ name: 'node.ts', dir: 'src/ast' });
    expect(fileRow('README.md')).toEqual({ name: 'README.md', dir: '' });
  });
  it('lets the page ask for a file\'s diff by index only', () => {
    expect(isFromReviewPage({ kind: 'openFile', planId: 'p', index: 3 })).toBe(true);
    expect(isFromReviewPage({ kind: 'openFile', planId: 'p', index: -1 })).toBe(false);
    expect(isFromReviewPage({ kind: 'openFile', planId: 'p', path: '/etc/passwd' })).toBe(false);
  });
  it('opens a rewrite\'s file as its commit changed it, and any other plan\'s against HEAD', () => {
    const commit = 'a'.repeat(40);
    const parent = 'b'.repeat(40);
    expect(fileDiffSides({ left: parent, right: commit })).toEqual({ left: { kind: 'commit', rev: parent }, right: { kind: 'commit', rev: commit } });
    // A root commit's left side is the empty tree, as Show Commit's (commitDiffRevisions, REQ-LOG-105): no `~1`.
    const root = commitDiffRevisions(commit, [], 'sha1');
    expect(fileDiffSides(root)).toEqual({ left: { kind: 'commit', rev: '4b825dc642cb6eb9a060e54bf8d69288fbee4904' }, right: { kind: 'commit', rev: commit } });
    expect(fileDiffSides(undefined)).toEqual({ left: { kind: 'commit', rev: 'HEAD' }, right: { kind: 'working' } });
  });
});

/** @covers REQ-RVW-025 */
describe('UT-RVW-025 — a one-command page\'s expected result, from its arguments', () => {
  // A nested message rendered too (the "and N more" of a long path list).
  const deep = (m) => m.args.reduce((text, arg, index) => text.replace(`{${index}}`,
    Array.isArray(arg) ? arg.map((each) => (typeof each === 'string' ? each : deep(each))).join(', ') : typeof arg === 'object' ? deep(arg) : String(arg)), m.message);
  const result = (argv) => {
    const described = describeCommand(argv);
    return described.result === null ? null : deep(described.result);
  };

  it('names the paths and refs the command names', () => {
    expect(result(['add', '--', 'src/a.ts', 'b.md'])).toBe('The index (staging area) has the current content of src/a.ts, b.md; the next commit will include it. The files themselves do not change.');
    expect(result(['-c', 'core.quotePath=false', 'add', '--', ':(literal)x y.txt'])).toContain('x y.txt');
  });

  it('lists three paths and counts the rest', () => {
    expect(result(['add', '--', 'a', 'b', 'c', 'd', 'e'])).toContain('a, b, c and 2 more');
  });

  it('keeps today\'s text, through null, for a command or an option with no template', () => {
    expect(result(['frobnicate', 'x'])).toBe(null);
    expect(result(['notes', 'add', '-m', 'x'])).toBe(null);
    expect(result(['add'])).toBe(null);
  });
});

/** @covers REQ-RVW-025 */
describe('UT-RVW-025 — the first templates: unstage, lines, push, Update Project', () => {
  const deep = (m) => m.args.reduce((text, arg, index) => text.replace(new RegExp(`\\{${index}(,choice,[^}]*)?\\}`), (_, choice) => {
    if (choice) return choice.slice(8).split('|').map((form) => form.split('#')).reduce((picked, [at, word]) => (arg >= Number(at) ? word : picked), '');
    return Array.isArray(arg) ? arg.map((each) => (typeof each === 'string' ? each : deep(each))).join(', ') : typeof arg === 'object' ? deep(arg) : String(arg);
  }), m.message);
  const result = (argv) => {
    const described = describeCommand(argv);
    return described.result === null ? null : deep(described.result);
  };

  it('unstages the named files, and says the files keep the changes', () => {
    expect(result(['restore', '--staged', '--', 'a.ts'])).toBe('a.ts is unstaged: the index has the last commit\'s version again, and the files themselves keep your changes.');
    expect(result(['restore', '--staged', '--', 'a.ts', 'b.ts'])).toMatch(/^a\.ts, b\.ts are unstaged/);
    expect(result(['restore', '--worktree', '--', 'a.ts']), 'no source: no template').toBe(null);
  });

  it('stages and unstages selected lines', () => {
    expect(result(['apply', '--cached', '--whitespace=nowarn', '-'])).toMatch(/^The lines in the patch below are staged/);
    expect(result(['apply', '--cached', '--reverse', '--whitespace=nowarn', '-'])).toMatch(/^The lines in the patch below are unstaged/);
    expect(result(['apply', '--3way', '-']), 'an option with no template').toBe(null);
  });

  it('pushes the Push dialog\'s branch, saying force, upstream and tags', () => {
    expect(result(['push', '--progress', '--end-of-options', 'origin', 'refs/heads/main:refs/heads/main']))
      .toBe('refs/heads/main on origin points at refs/heads/main, if that only adds commits to it; otherwise git refuses and nothing changes. Your branches and files do not change.');
    const forced = result(['push', '--progress', '--follow-tags', '--set-upstream', '--force-with-lease', '--force-if-includes', '--end-of-options', 'origin', 'refs/heads/f:refs/heads/g']);
    expect(forced).toContain('refs/heads/g on origin points at refs/heads/f, even where that drops commits it had');
    expect(forced).toContain('refs/heads/f then tracks refs/heads/g on origin.');
    expect(forced).toContain('The annotated tags on the pushed commits are pushed too.');
    const sent = ['--end-of-options', 'origin', 'refs/heads/f:refs/heads/g'];
    expect(result(['push', '--progress', `--force-with-lease=refs/heads/g:${'a'.repeat(40)}`, ...sent]))
      .toBe('refs/heads/g on origin points at refs/heads/f, even where that drops commits it had, unless it is no longer at aaaaaaa (force with lease). Your branches and files do not change.');
    expect(result(['push', '--progress', `--force-with-lease=refs/heads/other:${'a'.repeat(40)}`, ...sent]), 'a lease on another branch').toBe(null);
    expect(result(['push', '--delete', '--end-of-options', 'origin', 'refs/notes/x']), 'a ref that is neither branch nor tag').toBe(null);
  });

  it('pulls the current branch from its upstream, by the method chosen', () => {
    expect(result(['pull', '--progress', '--rebase'])).toContain('replayed on top of them (rebase)');
    expect(result(['pull', '--progress', '--no-rebase'])).toContain('joined by a merge commit');
    expect(result(['pull', '--progress'])).toContain('(pull.rebase) decides');
    expect(result(['pull', '--squash']), 'an option with no template').toBe(null);
  });
});

/** @covers REQ-RVW-025 */
describe('UT-RVW-025 — a sentence per remaining command shape', () => {
  const render = (m) => m.message.replace(/\{(\d+)(,choice,[^}]*)?\}/g, (_, index, choice) => {
    const arg = m.args[Number(index)];
    if (choice) return choice.slice(8).split('|').map((form) => form.split('#')).reduce((picked, [at, word]) => (arg >= Number(at) ? word : picked), '');
    return Array.isArray(arg) ? arg.map((each) => (typeof each === 'string' ? each : render(each))).join(', ') : typeof arg === 'object' ? render(arg) : String(arg);
  });
  const result = (argv) => {
    const described = describeCommand(argv);
    return described.result === null ? null : render(described.result);
  };
  // Argument vector -> the sentence the page shows; null is a shape no sentence was written for.
  const SHAPES = [
    [['add', '--all', '--', '.', ':(exclude,literal)vendor/sdk'], 'Every change in the working tree is staged: new files, edits and deletions. The next commit will include them. The files themselves do not change. Left out: vendor/sdk.'],
    [['add', '--update', '--', '.'], 'Every change to a file git already tracks is staged: edits and deletions. New (untracked) files are left out. The next commit will include them. The files themselves do not change.'],
    [['add', '--pathspec-from-file=-', '--pathspec-file-nul'], null],
    [['rm', '--cached', '-r', '--', 'a.ts', 'b.ts'], 'a.ts, b.ts will be left out of the next commit (removed from the index); the files themselves stay in the folder.'],
    [['rm', '-f', '--', 'x.ts'], 'The file x.ts is deleted from the folder and removed from the index, even where it has changes that were not committed: those changes are lost.'],
    [['rm', '--cached', '-r', '--pathspec-from-file=-', '--pathspec-file-nul'], null],
    [['update-index', '--cacheinfo', '100644,0123456789abcdef0123456789abcdef01234567,src/a,b.ts'], 'The index records src/a,b.ts with the content 0123456 (mode 100644) without reading the file; the file in the folder does not change.'],
    [['update-index', '--add', '--cacheinfo', '100755,0123456789abcdef0123456789abcdef01234567,run.sh'], 'The index records run.sh with the content 0123456 (mode 100755) without reading the file; the file in the folder does not change. It is added to the index if it was not there.'],
    // No option is not --force-remove: git refreshes the entry of a path it tracks (cova fix, the --init sibling).
    [['update-index', '--', 'f'], null],
    [['update-index', '--force-remove', '--', 'old.ts'], 'old.ts will be left out of the next commit (removed from the index); a file still in the folder stays there.'],
    [['update-index', '--add', '--', 'new.ts'], 'The index has the current content of new.ts, added to the index if it was not there. The files themselves do not change.'],
    [['update-index', '-z', '--index-info'], null],
    [['hash-object', '-w', '--no-filters', '--stdin'], 'The text given on standard input is stored in the repository as a new object. No branch, the index or file changes; nothing refers to the object yet. It is stored as it is, without line-ending or other conversion.'],
    [['hash-object', '-t', 'tree', '/dev/null'], null],
    [['apply', '-R', '-'], 'The changes in the patch below are undone in the files in the folder (the patch is applied backwards); the index does not change.'],
    [['apply', '-p2', '--include', 'a.ts', '--include', 'b.ts'], 'The changes in the patch below are applied to the files in the folder; the index does not change. Only the changes to a.ts, b.ts are used; the other files in the patch are not touched.'],
    [['apply', '-R', '--include', 'a.ts'], 'The changes in the patch below are undone in the files in the folder (the patch is applied backwards); the index does not change. Only the changes to a.ts are used; the other files in the patch are not touched.'],
    [['apply', '--check', '--include', 'a.ts'], 'Nothing changes: git only checks whether the patch below would apply. Only the changes to a.ts are used; the other files in the patch are not touched.'],
    [['apply', '--reverse', '--whitespace=nowarn', '--index', '-'], 'The changes in the patch below are undone in the files in the folder and in the index (the patch is applied backwards).'],
    [['apply', '--reverse', '--whitespace=nowarn', '-'], 'The changes in the patch below are undone in the files in the folder (the patch is applied backwards); the index does not change.'],
    [['apply', '--3way', '-'], null],
    [['checkout', '--ours', '--end-of-options', '--', 'a.ts', 'b.ts'], 'a.ts, b.ts take the "ours" side of the conflict (the branch you are on in a merge; the branch rebased onto in a rebase), replacing the conflicted content. They are not staged yet.'],
    [['checkout', '--theirs', '--end-of-options', '--', 'a.ts'], 'a.ts takes the "theirs" side of the conflict (the branch merged in during a merge; your own commit being replayed in a rebase), replacing the conflicted content. It is not staged yet.'],
    [['restore', '--source=0123456789abcdef0123456789abcdef01234567', '--worktree', '--overlay', '--', 'a.ts'], 'a.ts in the folder is replaced by its version in 0123456: your uncommitted changes in it are lost. The index and the branch do not change.'],
    [['restore', '--worktree', '--', 'a.ts'], null],
    [['branch', '--end-of-options', 'feat', 'main'], 'The branch feat is created at main; it is not checked out and no file changes. Git refuses if feat exists already.'],
    [['branch', '--force', '--track', '--end-of-options', 'feat', 'origin/feat'], 'feat is created at origin/feat, or moved there if it exists already (its old commits are then reachable only through the reflog). No file changes; git refuses if feat is checked out. feat tracks origin/feat as its upstream.'],
    [['branch', '--no-track', '--end-of-options', 'feat'], 'The branch feat is created at the current commit; it is not checked out and no file changes. Git refuses if feat exists already.'],
    [['switch', '--no-overwrite-ignore', '-c', 'feat', '--track', '--end-of-options', 'origin/feat'], 'The new branch feat starts at origin/feat and is checked out: the files in the folder change to match origin/feat. feat tracks origin/feat as its upstream. Local changes that do not clash are carried along; if one is in the way, git refuses and nothing changes.'],
    [['switch', '--no-overwrite-ignore', '-C', 'feat', '--end-of-options', 'HEAD'], 'The branch feat is created at HEAD, or moved there if it exists already (its old commits are then reachable only through the reflog), and checked out: the files in the folder change to match HEAD. Local changes that do not clash are carried along; if one is in the way, git refuses and nothing changes.'],
    [['branch', '--unset-upstream', '--end-of-options', 'feat'], 'feat no longer has an upstream branch (its tracking setting is removed). Commits and files do not change.'],
    [['branch', '-d', '--end-of-options', 'feat'], 'feat is deleted if fully merged (into the upstream branch, or into HEAD when there is none); otherwise git refuses and nothing changes. Files and other branches do not change.'],
    [['branch', '-D', '--end-of-options', 'feat'], 'feat is deleted even if not merged. Commits only on it become unreachable (the reflog can still find them for a while). Files and other branches do not change.'],
    [['branch', '--end-of-options', 'feat', '0123456789abcdef0123456789abcdef01234567'], 'The branch feat is created at 0123456; it is not checked out and no file changes. Git refuses if feat exists already.'],
    [['branch', '-m', '--end-of-options', 'old', 'new'], 'The branch old is renamed new, with its upstream setting and reflog. Commits and files do not change. Git refuses if new exists already.'],
    [['branch', '--force', '--end-of-options', 'feat', '0123456789abcdef0123456789abcdef01234567'], 'feat is created at 0123456, or moved there if it exists already (its old commits are then reachable only through the reflog). No file changes; git refuses if feat is checked out.'],
    [['switch', '--no-overwrite-ignore', '--end-of-options', 'main'], 'You are switched to main: the files in the folder change to match it, and HEAD follows (a branch becomes the current branch; a commit or a tag leaves HEAD detached). Local changes that do not clash are carried along; if one is in the way, git refuses and nothing changes.'],
    [['checkout', '--no-overwrite-ignore', '--end-of-options', 'v1.0'], 'You are switched to v1.0: the files in the folder change to match it, and HEAD follows (a branch becomes the current branch; a commit or a tag leaves HEAD detached). Local changes that do not clash are carried along; if one is in the way, git refuses and nothing changes.'],
    [['checkout', '--no-overwrite-ignore', '--detach', '--end-of-options', '0123456789abcdef0123456789abcdef01234567'], 'HEAD is detached at 0123456: the files in the folder change to match that commit, and no branch is current. Local changes that do not clash are carried along; if one is in the way, git refuses and nothing changes.'],
    [['checkout', '--end-of-options', 'main'], 'You are switched to main: the files in the folder change to match it, and HEAD follows (a branch becomes the current branch; a commit or a tag leaves HEAD detached). Local changes that do not clash are carried along; if one is in the way, git refuses and nothing changes.'],
    [['tag', '--end-of-options', 'v1'], 'The tag v1 is created at the current commit. Git refuses if a tag v1 exists already. Nothing is pushed; branches and files do not change.'],
    [['tag', '--force', '--annotate', '--message', 'Release', '--end-of-options', 'v1', '0123456789abcdef0123456789abcdef01234567'], 'The annotated tag v1 is created at 0123456, carrying your message. A tag v1 that exists already is replaced. Nothing is pushed; branches and files do not change.'],
    [['tag', '--delete', '--end-of-options', 'v1'], 'The local tag v1 is deleted; the commit it pointed at stays. A copy of the tag on a remote is not touched.'],
    [['update-ref', '--end-of-options', 'refs/kept/x', '0123456789abcdef0123456789abcdef01234567'], 'The reference refs/kept/x is set to 0123456 (created if it does not exist). Commits, the index and the files do not change.'],
    [['update-ref', '--end-of-options', 'refs/tags/v1', '0123456789abcdef0123456789abcdef01234567', ''], 'The reference refs/tags/v1 is created at 0123456, only if it does not exist yet; otherwise git refuses and nothing changes. Commits, the index and the files do not change.'],
    [['update-ref', '--no-deref', '-d', '--end-of-options', 'refs/kept/x', '0123456789abcdef0123456789abcdef01234567'], 'The reference refs/kept/x itself is deleted (not what it points at), only if it is still at 0123456; otherwise git refuses and nothing changes. Commits, the index and the files do not change.'],
    [['update-ref', '--end-of-options', 'refs/heads/main', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], 'The reference refs/heads/main is moved to aaaaaaa, only if it is still at bbbbbbb; otherwise git refuses and nothing changes. Commits, the index and the files do not change.'],
    [['update-ref', '-d', '--end-of-options', 'refs/heads/gone', '0123456789abcdef0123456789abcdef01234567'], 'The reference refs/heads/gone is deleted, only if it is still at 0123456; otherwise git refuses and nothing changes. Commits, the index and the files do not change.'],
    [['update-ref', '--no-deref', '--end-of-options', 'HEAD', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], 'The reference HEAD is moved to aaaaaaa, only if it is still at bbbbbbb; otherwise git refuses and nothing changes. HEAD itself is overwritten with the commit, not the branch it names, so HEAD ends up detached. Commits, the index and the files do not change.'],
    [['update-ref', '--stdin'], null],
    [['read-tree', '-m', '-u', '--end-of-options', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], 'The index and the files in the folder move from aaaaaaa to bbbbbbb: files that differ between them take bbbbbbb\'s version, and your other local changes are kept. If a local change is in the way, git refuses and nothing changes. No branch moves.'],
    [['reset', '--soft', '--end-of-options', 'HEAD~2'], 'HEAD (the current branch) moves to HEAD~2. The index and the files do not change, so the changes of the commits after HEAD~2 show as staged.'],
    [['reset', '--mixed', '--end-of-options', 'HEAD~2'], 'HEAD (the current branch) moves to HEAD~2 and the index is reset to match it. The files do not change, so the changes of the commits after HEAD~2 show as unstaged.'],
    [['reset', '--hard', '--end-of-options', '0123456789abcdef0123456789abcdef01234567'], 'HEAD (the current branch) moves to 0123456, and the index and the files in the folder are reset to match it: every change not committed is lost.'],
    [['reset', '--keep', '--end-of-options', 'main'], 'HEAD (the current branch) moves to main, and the index and the files are updated to match it, keeping local changes that do not clash. If one does, git refuses and nothing changes.'],
    [['merge', '--end-of-options', 'feat'], 'feat is merged into the current branch: it moves forward if it has not diverged from feat, otherwise a merge commit joins the two. Where both sides changed the same lines, the merge stops with conflicts for you to resolve.'],
    [['merge', '--no-ff', '--no-commit', '-m', 'msg', '--end-of-options', 'feat'], 'feat is merged into the current branch with a merge commit, even where moving forward would have been enough. Where both sides changed the same lines, the merge stops with conflicts for you to resolve. The merge commit is not made: the result is staged and you commit it yourself.'],
    [['merge', '--ff-only', '--end-of-options', 'feat'], 'The current branch moves forward to feat. If it cannot (each has commits the other lacks), git refuses and nothing changes.'],
    [['merge', '--squash', '--end-of-options', 'feat'], 'The changes of feat are staged together with your files, as one change: no commit is made and no merge is recorded, so HEAD does not move. Where both sides changed the same lines, the merge stops with conflicts for you to resolve.'],
    [['merge', '--continue'], 'The merge in progress is finished: a merge commit is made from the files you resolved and staged.'],
    [['rebase', '--end-of-options', 'main'], 'The commits of the current branch that are not in main are replayed on top of main, one by one, as new commits with new hashes; the branch then points at the last of them. Where a replayed commit conflicts, the rebase stops for you to resolve it; Abort puts everything back as it was.'],
    [['rebase', '--onto', 'release', '--end-of-options', 'main', 'feat'], 'feat is checked out, then its commits after main are replayed on top of release, one by one, as new commits with new hashes; feat then points at the last of them. Where a replayed commit conflicts, the rebase stops for you to resolve it; Abort puts everything back as it was.'],
    [['rebase', '--onto', 'HEAD', '--end-of-options', 'abc1234', 'feat'], 'feat is checked out, then its commits after abc1234 are replayed on top of HEAD, one by one, as new commits with new hashes; feat then points at the last of them. Where a replayed commit conflicts, the rebase stops for you to resolve it; Abort puts everything back as it was.'],
    [['rebase', '--continue'], 'The rebase in progress carries on: the files you resolved and staged go into the commit being replayed, then the remaining commits are replayed. It stops again at the next conflict.'],
    [['rebase', '--skip'], 'The commit being replayed is left out of the rebase: its changes are not applied. The rebase carries on with the next commit.'],
    [['rebase', '-i', '--end-of-options', 'main'], null],
    [['cherry-pick', '-x', '--empty=drop', '--end-of-options', '0123456789abcdef0123456789abcdef01234567', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], '0123456, bbbbbbb are applied on top of HEAD (the current branch) as new commits with new hashes; the originals stay where they are. Each new commit\'s message ends with a line naming the commit it was picked from. A commit whose changes are in the branch already is left out. Where a commit conflicts, the cherry-pick stops for you to resolve it.'],
    [['cherry-pick', '--allow-empty', '--end-of-options', 'abc1234'], 'abc1234 is applied on top of HEAD (the current branch) as a new commit with new hashes; the originals stay where they are. A commit with no changes is kept as an empty commit instead of making git stop. Where a commit conflicts, the cherry-pick stops for you to resolve it.'],
    [['cherry-pick', '--continue'], 'The cherry-pick in progress is finished: its commit is made from the files you resolved and staged, then any remaining commits are picked.'],
    [['revert', '-m', '1', '--end-of-options', 'abc1234'], 'abc1234 gets a new commit on the current branch that undoes its changes; the originals stay in the history. For a merge commit, the undo is measured against its parent number 1. Where the undo conflicts, the revert stops for you to resolve it.'],
    [['revert', '--end-of-options', 'abc1234', 'def5678'], 'abc1234, def5678 each get a new commit on the current branch that undoes its changes; the originals stay in the history. Where the undo conflicts, the revert stops for you to resolve it.'],
    [['revert', '--continue'], 'The revert in progress is finished: its commit is made from the files you resolved and staged, then any remaining commits are reverted.'],
    [['push', '--force-with-lease=refs/heads/old:0123456789abcdef0123456789abcdef01234567', '--delete', '--end-of-options', 'origin', 'refs/heads/old'], 'The branch old is deleted on origin, only if it is still at 0123456 there; otherwise git refuses and nothing changes. Your local branches and files do not change.'],
    [['push', '--force-with-lease=refs/tags/v1:0123456789abcdef0123456789abcdef01234567', '--delete', '--end-of-options', 'origin', 'refs/tags/v1'], 'The tag v1 is deleted on origin, only if it is still at 0123456 there; otherwise git refuses and nothing changes. Your local tag and files do not change.'],
    [['push', '--force-with-lease=refs/heads/old:', '--delete', '--end-of-options', 'origin', 'refs/heads/old'], 'Git does not delete old on origin: this repository does not know its commit there. Nothing changes.'],
    [['push', '--end-of-options', 'origin', 'refs/tags/v1'], 'The tag v1 is on origin now, pointing at the commit of your tag. If origin has a tag of that name pointing elsewhere, git refuses and nothing changes. Your local tags and files do not change.'],
    [['push', '--force-with-lease=refs/tags/v1:0123456789abcdef0123456789abcdef01234567', '--end-of-options', 'origin', 'refs/tags/v1'], 'The tag v1 on origin is moved to point at your tag\'s commit, only if it is still at 0123456 there; otherwise git refuses and nothing changes. Your local tags and files do not change.'],
    [['pull', '--ff-only'], 'The current branch moves forward to the new commits of its upstream branch if that is possible without a merge; otherwise git refuses and nothing changes. Nothing is pushed.'],
    [['pull', '--rebase', '--end-of-options', 'origin', 'refs/heads/main'], 'main is fetched from origin and the current branch is rebased onto it: your commits are replayed on top of it, so they get new hashes. Nothing is pushed.'],
    [['pull', '--no-rebase', '--end-of-options', 'origin', 'refs/heads/main'], 'main is fetched from origin and merged into the current branch, with a merge commit where both have moved. Nothing is pushed.'],
    [['remote', 'add', '--end-of-options', 'up', 'https://example.com/r.git'], 'A remote named up for https://example.com/r.git is added to this repository\'s configuration. Nothing is downloaded and no branch changes.'],
    [['remote', 'rename', '--end-of-options', 'up', 'upstream'], 'The remote up is renamed upstream, and so are its remote-tracking branches (up/… becomes upstream/…) and the settings that name it. Nothing is downloaded.'],
    [['remote', 'set-url', '--push', '--end-of-options', 'up', 'git@example.com:r.git'], 'The URL that up is pushed to becomes git@example.com:r.git; fetching keeps its own URL. Nothing is downloaded or sent.'],
    [['remote', 'set-url', '--end-of-options', 'up', 'git@example.com:r.git'], 'The URL of the remote up becomes git@example.com:r.git. Nothing is downloaded or sent.'],
    [['remote', 'remove', '--end-of-options', 'up'], 'The remote up is removed from this repository, with its remote-tracking branches and settings. The repository on the remote itself is not touched.'],
    [['remote', 'prune', '--end-of-options', 'up'], 'The remote-tracking branches of up whose branch no longer exists there are deleted. Your own branches and files do not change.'],
    [['remote', 'prune', '--dry-run', '--end-of-options', 'up'], 'Nothing changes: git lists the remote-tracking branches of up whose branch no longer exists there.'],
    [['worktree', 'add', '--end-of-options', '../w', 'main'], 'A new working folder ../w is created with main checked out. Your current folder, branch and files do not change.'],
    [['worktree', 'add', '--detach', '--end-of-options', '../w', 'abc1234'], 'A new working folder ../w is created with the commit of abc1234 checked out, detached from any branch. Your current folder, branch and files do not change.'],
    [['worktree', 'add', '--track', '-b', 'feat', '--end-of-options', '../w', 'origin/feat'], 'A new working folder ../w is created with a new branch feat that starts at origin/feat and tracks it. Your current folder, branch and files do not change.'],
    [['worktree', 'add', '-b', 'feat', '--end-of-options', '../w', 'HEAD'], 'A new working folder ../w is created with a new branch feat that starts at HEAD. Your current folder, branch and files do not change.'],
    [['worktree', 'add', '--no-checkout', '-b', 'feat', '--end-of-options', '../w', 'HEAD'], 'A new working folder ../w is created with a new branch feat that starts at HEAD. No files are written into it yet. Your current folder, branch and files do not change.'],
    [['sparse-checkout', 'set', '--cone', '--end-of-options', 'src', 'docs'], 'This working folder keeps only the files directly in its top folder and the folders src, docs with everything in them; other files are removed from the folder but stay in git.'],
    // Without --cone the patterns follow core.sparseCheckoutCone, which the argv does not carry.
    [['sparse-checkout', 'set', '--end-of-options', 'src', 'docs'], null],
    [['sparse-checkout', 'set', '--no-cone', '--end-of-options', 'src'], null],
    [['submodule', 'update', '--init', '--', 'vendor/sdk'], 'The submodule vendor/sdk is set up and, if it is not in the folder yet, cloned from its remote; it is checked out at the commit this repository records for it. Other files and branches do not change.'],
    [['worktree', 'remove', '--force', '--end-of-options', '../w'], 'The working folder ../w is deleted, even if it has changes that were not committed: those changes are lost. Its branch and commits stay.'],
    [['worktree', 'remove', '--end-of-options', '../w'], 'The working folder ../w is deleted if it has no changes that were not committed; otherwise git refuses and nothing changes. Its branch and commits stay.'],
    [['worktree', 'prune'], 'The records of linked working folders whose folder no longer exists are deleted. No folder that exists is touched.'],
    [['worktree', 'prune', '--dry-run', '--verbose'], 'Nothing changes: git lists the records of working folders whose folder no longer exists.'],
    [['init', '--object-format=sha256', '--', '/tmp/new'], '/tmp/new becomes a git repository: a .git folder is made in it (the folder too, if it does not exist). Files already there are not touched, and nothing is committed. Its object format is sha256.'],
    [['clone', '--', 'https://example.com/r.git', '/tmp/r'], 'The repository at https://example.com/r.git is copied into the new folder /tmp/r: its branches are kept as remote-tracking branches of a remote named origin, and its default branch is checked out.'],
    [['maintenance', 'stop'], 'The schedule of background maintenance is switched off for your user account, not only for this repository (it is not removed from the list of maintained repositories, so starting maintenance again resumes it). Your repository\'s branches and files do not change.'],
    [['notes', 'add', '-m', 'x'], null],
    // The guards each template keeps (an option or a count it was not written for is null), and the variants left.
    [['--version'], null],
    [['/x/.git'], null],
    [['push', '--mirror', '--end-of-options', 'origin', 'a:b'], null],
    [['push', '--end-of-options', 'origin', 'main'], null],
    [['push', '--tags', '--end-of-options', 'origin', 'refs/heads/main:refs/heads/main'], 'refs/heads/main on origin points at refs/heads/main, if that only adds commits to it; otherwise git refuses and nothing changes. Your branches and files do not change. Every tag is pushed too.'],
    [['add', '-f', '--', 'x'], null],
    [['add', '--all', '--update', '--', '.'], null],
    [['rm', '--', 'x'], null],
    [['rm', '-f', '--', 'a', 'b'], 'The files a, b are deleted from the folder and removed from the index, even where they have changes that were not committed: those changes are lost.'],
    [['update-index', '--cacheinfo', '100644,abc'], null],
    [['update-index', '--chmod=+x', '--', 'f'], null],
    [['update-index', '--force-remove', '--', 'a', 'b', 'c', 'd', 'e'], 'a, b, c and 2 more will be left out of the next commit (removed from the index); a file still in the folder stays there.'],
    [['hash-object', '-w', '--stdin'], 'The text given on standard input is stored in the repository as a new object. No branch, the index or file changes; nothing refers to the object yet.'],
    [['apply', 'a.patch'], null],
    [['apply', '--cached', '-'], 'The lines in the patch below are staged: the index takes them, and the files themselves do not change.'],
    [['apply', '--index', '-'], 'The changes in the patch below are applied to the files in the folder and to the index.'],
    [['restore', '--staged', '--worktree', '--', 'a'], null],
    [['restore', '--source=0123456789abcdef0123456789abcdef01234567', '--worktree', '--overlay', '--', 'a', 'b'], 'a, b in the folder are replaced by their version in 0123456: your uncommitted changes in them are lost. The index and the branch do not change.'],
    [['switch', '-c', 'feat', '--detach', '--end-of-options', 'main'], null],
    [['switch', '-c', 'feat', '--no-track', '--end-of-options', 'main'], 'The new branch feat starts at main and is checked out: the files in the folder change to match main. feat has no upstream branch. Local changes that do not clash are carried along; if one is in the way, git refuses and nothing changes.'],
    [['switch', '--track', '--end-of-options', 'origin/x'], null],
    [['switch', '--', 'a'], null],
    [['switch', '--detach', '--end-of-options', 'main'], 'HEAD is detached at main: the files in the folder change to match that commit, and no branch is current. Local changes that do not clash are carried along; if one is in the way, git refuses and nothing changes.'],
    [['branch', '--unset-upstream', '--end-of-options', 'a', 'b'], null],
    [['branch', '-d', '--force', '--end-of-options', 'a'], null],
    [['branch', '-d', '--end-of-options', 'refs/heads/a', 'b'], 'a, b are deleted if fully merged (into the upstream branch, or into HEAD when there is none); otherwise git refuses and nothing changes. Files and other branches do not change.'],
    [['branch', '-m', '--end-of-options', 'a'], null],
    [['branch', '--no-track', '--end-of-options', 'feat', 'main'], 'The branch feat is created at main; it is not checked out and no file changes. Git refuses if feat exists already. feat has no upstream branch.'],
    [['branch', '--force', '--end-of-options', 'feat'], 'feat is created at the current commit, or moved there if it exists already (its old commits are then reachable only through the reflog). No file changes; git refuses if feat is checked out.'],
    [['branch', '--list'], null],
    [['branch', '--end-of-options', 'a', 'b', 'c'], null],
    [['tag', '--delete', '--end-of-options', 'v1', 'abc'], null],
    [['tag', '-s', '--end-of-options', 'v1'], null],
    [['tag', '--annotate', '--message', 'x', '--end-of-options', 'v1'], 'The annotated tag v1 is created at the current commit, carrying your message. Git refuses if a tag v1 exists already. Nothing is pushed; branches and files do not change.'],
    [['tag', '--end-of-options', 'v1', '0123456789abcdef0123456789abcdef01234567'], 'The tag v1 is created at 0123456. Git refuses if a tag v1 exists already. Nothing is pushed; branches and files do not change.'],
    [['update-ref', '-d', '--end-of-options', 'refs/x'], 'The reference refs/x is deleted. Commits, the index and the files do not change.'],
    [['update-ref', '-d', '--end-of-options', 'refs/x', 'a', 'b'], null],
    [['update-ref', '--end-of-options', 'refs/x'], null],
    [['update-ref', '--end-of-options', 'refs/x', '0123456789abcdef0123456789abcdef01234567', ''], 'The reference refs/x is created at 0123456, only if it does not exist yet; otherwise git refuses and nothing changes. Commits, the index and the files do not change.'],
    [['read-tree', '-m', '--end-of-options', 'a', 'b'], null],
    [['reset', '--soft', '--hard', '--end-of-options', 'a'], null],
    [['merge', '--squash', '--no-ff', '--end-of-options', 'feat'], null],
    [['merge', '--ff-only', '--no-commit', '--end-of-options', 'feat'], null],
    [['merge', '--no-commit', '--end-of-options', 'feat'], 'feat is merged into the current branch: it moves forward if it has not diverged from feat, otherwise a merge commit joins the two. Where both sides changed the same lines, the merge stops with conflicts for you to resolve. Where a merge commit would be needed it is not made: the result is staged and you commit it yourself; where the branch can just move forward, it does.'],
    [['merge', '--no-verify', '--allow-unrelated-histories', '--end-of-options', 'feat'], 'feat is merged into the current branch: it moves forward if it has not diverged from feat, otherwise a merge commit joins the two. Where both sides changed the same lines, the merge stops with conflicts for you to resolve. The pre-merge-commit and commit-msg hooks are skipped. Histories without a common ancestor are merged too.'],
    [['merge', '--continue', '--no-verify'], null],
    [['merge', '--abort'], null],
    [['rebase', '--onto', '', '--end-of-options', 'main'], null],
    [['rebase', '--onto', 'x', '--end-of-options', 'main'], 'The commits of the current branch after main are replayed on top of x, one by one, as new commits with new hashes; the branch then points at the last of them. Where a replayed commit conflicts, the rebase stops for you to resolve it; Abort puts everything back as it was.'],
    [['rebase', '--update-refs', '--rebase-merges', '--keep-empty', '--autosquash', '--end-of-options', 'main'], 'The commits of the current branch that are not in main are replayed on top of main, one by one, as new commits with new hashes; the branch then points at the last of them. Other branches that point at replayed commits are moved along. Merge commits are recreated rather than flattened. Commits that are empty are kept. Commits marked fixup! or squash! are folded into the commit they name. Where a replayed commit conflicts, the rebase stops for you to resolve it; Abort puts everything back as it was.'],
    [['rebase', '--skip', '--end-of-options', 'x'], null],
    [['rebase', '--end-of-options', 'main', 'feat'], 'feat is checked out, then its commits that are not in main are replayed on top of main, one by one, as new commits with new hashes; feat then points at the last of them. Where a replayed commit conflicts, the rebase stops for you to resolve it; Abort puts everything back as it was.'],
    [['cherry-pick', '--no-commit', '--end-of-options', 'abc'], null],
    [['cherry-pick', '--continue', '--end-of-options', 'abc'], null],
    [['revert', '--no-commit', '--end-of-options', 'abc'], 'The changes that undo abc are applied to the index and the files, as staged changes; no commit is made. Where the undo conflicts, the revert stops for you to resolve it.'],
    [['revert', '-m', '', '--end-of-options', 'abc'], null],
    [['push', '--delete', '--force', '--end-of-options', 'origin', 'refs/heads/x'], null],
    [['pull', '--progress', '--rebase', '--end-of-options', 'origin', 'refs/heads/dev'], 'dev is fetched from origin and the current branch is rebased onto it: your commits are replayed on top of it, so they get new hashes. Nothing is pushed.'],
    [['pull', '--progress', '--no-rebase', '--end-of-options', 'origin', 'refs/heads/dev'], 'dev is fetched from origin and merged into the current branch, with a merge commit where both have moved. Nothing is pushed.'],
    [['pull', '--progress', '--end-of-options', 'origin', 'refs/heads/dev'], null],
    [['pull', '--', 'x'], null],
    [['remote', 'add', '--end-of-options', 'up', 'https://e/r.git'], 'A remote named up for https://e/r.git is added to this repository\'s configuration. Nothing is downloaded and no branch changes.'],
    [['remote', 'rename', '--end-of-options', 'a', 'b'], 'The remote a is renamed b, and so are its remote-tracking branches (a/… becomes b/…) and the settings that name it. Nothing is downloaded.'],
    [['remote', 'set-url', '--end-of-options', 'a', 'u'], 'The URL of the remote a becomes u. Nothing is downloaded or sent.'],
    [['remote', 'set-url', '--push', '--end-of-options', 'a', 'u'], 'The URL that a is pushed to becomes u; fetching keeps its own URL. Nothing is downloaded or sent.'],
    [['remote', 'remove', '--end-of-options', 'a'], 'The remote a is removed from this repository, with its remote-tracking branches and settings. The repository on the remote itself is not touched.'],
    [['remote', 'prune', '--end-of-options', 'a'], 'The remote-tracking branches of a whose branch no longer exists there are deleted. Your own branches and files do not change.'],
    [['remote', 'prune', '--dry-run', '--end-of-options', 'a'], 'Nothing changes: git lists the remote-tracking branches of a whose branch no longer exists there.'],
    [['remote', 'show', '--end-of-options', 'a'], null],
    [['remote', 'add', '--end-of-options', 'a'], null],
    [['worktree', 'prune', 'x'], null],
    [['worktree', 'remove', '--end-of-options', '/w'], 'The working folder /w is deleted if it has no changes that were not committed; otherwise git refuses and nothing changes. Its branch and commits stay.'],
    [['worktree', 'remove', '--force', '--end-of-options', '/w'], 'The working folder /w is deleted, even if it has changes that were not committed: those changes are lost. Its branch and commits stay.'],
    [['worktree', 'add', '--detach', '--end-of-options', '/w', '0123456789abcdef0123456789abcdef01234567'], 'A new working folder /w is created with the commit of 0123456 checked out, detached from any branch. Your current folder, branch and files do not change.'],
    [['worktree', 'add', '--end-of-options', '/w', 'main'], 'A new working folder /w is created with main checked out. Your current folder, branch and files do not change.'],
    [['worktree', 'add', '--track', '-b', 'feat', '--end-of-options', '/w', 'origin/feat'], 'A new working folder /w is created with a new branch feat that starts at origin/feat and tracks it. Your current folder, branch and files do not change.'],
    [['worktree', 'add', '-b', 'feat', '--no-checkout', '--end-of-options', '/w', 'main'], 'A new working folder /w is created with a new branch feat that starts at main. No files are written into it yet. Your current folder, branch and files do not change.'],
    [['worktree', 'add', '-b', '', '--end-of-options', '/w', 'main'], null],
    [['worktree', 'lock', '--end-of-options', '/w'], null],
    [['sparse-checkout', 'set', '--no-cone', '--end-of-options', 'src'], null],
    [['submodule', 'update', '--init', '--', 'lib'], 'The submodule lib is set up and, if it is not in the folder yet, cloned from its remote; it is checked out at the commit this repository records for it. Other files and branches do not change.'],
    // Without --init git skips a submodule that is not set up, so the --init sentence would claim too much (cova fix).
    [['submodule', 'update', '--', 'lib'], null],
    [['init', '--object-format=sha256', '--ref-format=reftable', '--', '/n'], '/n becomes a git repository: a .git folder is made in it (the folder too, if it does not exist). Files already there are not touched, and nothing is committed. Its object format is sha256. Its reference format is reftable.'],
    [['init', '--', '/n'], '/n becomes a git repository: a .git folder is made in it (the folder too, if it does not exist). Files already there are not touched, and nothing is committed.'],
    [['init', '--bare', '--', '/n'], null],
    [['clone', '--ref-format=reftable', '--', 'https://e/r.git', '/n'], 'The repository at https://e/r.git is copied into the new folder /n: its branches are kept as remote-tracking branches of a remote named origin, and its default branch is checked out. The new repository\'s reference format is reftable.'],
    [['clone', '--', 'https://e/r.git', '/n'], 'The repository at https://e/r.git is copied into the new folder /n: its branches are kept as remote-tracking branches of a remote named origin, and its default branch is checked out.'],
    [['clone', '--', 'https://e/r.git'], null],
    [['maintenance', 'start'], null],
  ];

  it.each(SHAPES)('%j', (argv, expected) => {
    expect(result(argv)).toBe(expected);
  });

  it('writes a sentence for most shapes and keeps the generic text, through null, for the rest', () => {
    expect(SHAPES.filter(([, expected]) => expected !== null).length).toBeGreaterThan(80);
    // Paths or objects read from standard input, a lone object write and an unknown subcommand have no sentence.
    for (const argv of [['add', '--pathspec-from-file=-', '--pathspec-file-nul'], ['update-ref', '--stdin'], ['update-index', '-z', '--index-info'], ['notes', 'add', '-m', 'x']]) {
      expect(describeCommand(argv).result, argv.join(' ')).toBe(null);
    }
  });

  it('shows no URL credentials: the view redacts the sentence (remote add, clone)', () => {
    for (const argv of [['remote', 'add', '--end-of-options', 'up', 'https://user:secret@example.com/r.git'], ['clone', '--', 'https://user:secret@example.com/r.git', '/tmp/r']]) {
      const plan = oneStepPlan({ id: 'p2', executable: 'git', argv, cwd: '/repo', env: {}, repository });
      const shown = JSON.stringify(planView(plan, 'n2', render, viewOptions));
      expect(shown, argv.join(' ')).not.toContain('secret@');
      expect(shown, argv.join(' ')).toContain('https://user:***@example.com/r.git');
    }
  });
});

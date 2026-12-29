/**
 * Console, notifications and progress —
 * REQ-TW-010…012, REQ-NTF-001…004, REQ-NTF-010…012, REQ-NTF-020.
 *
 * The specification gives these only integration-tier test ids, because the surfaces
 * need a running window. What is decidable without one — what the transcript says, which
 * actions a notification carries, when not to notify at all, how progress is phrased,
 * what cancellation reports — is decided in the domain layer and proven here.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  ConsoleBuffer,
  formatEntry,
  formatLive,
  formatDuration,
  formatTimestamp,
  MIN_RETENTION,
} from '../src/core/console/entry.ts';
import {
  ACTIONS,
  failureNotification,
  aggregate,
} from '../src/core/notify/notification.ts';
import {
  determinateTitle,
  percentComplete,
  cancellationReport,
} from '../src/core/notify/progress.ts';
import { render } from './render.mjs';
import { displayArgument } from '../src/core/review/quote.ts';
import { message } from '../src/core/l10n/message.ts';
import { LiveConsole, LiveLines } from '../src/core/console/live.ts';
import { GitExecutor } from '../src/git/executor.ts';
import { EventEmitter } from 'node:events';

const entry = (over = {}) => ({
  timestamp: Date.parse('2026-09-01T14:23:45.678Z'),
  repository: 'app',
  args: ['-c', 'core.quotepath=false', 'fetch', 'origin'],
  exitCode: 0,
  durationMs: 120,
  stderr: '',
  cancelled: false,
  ...over,
});

/** @covers REQ-TW-010 */
describe('UT-TW-010 — every git command is logged', () => {
  it('records timestamp, repository, arguments, exit code and duration', () => {
    const text = render(formatEntry({ id: 1, ...entry() }));
    expect(text).toContain('app$ git -c core.quotepath=false fetch origin');
    expect(text).toContain('exit 0');
    expect(text).toContain('120ms');
    expect(text).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\]/);
  });

  it('marks a run in a review-mode dry run\'s sandbox, and only that', () => {
    expect(render(formatEntry({ id: 1, ...entry({ dryRun: true }) }))).toMatch(/^dry run: \[/);
    expect(render(formatEntry({ id: 1, ...entry() }))).not.toContain('dry run');
  });

  it('prints the argument vector exactly, so the line can be re-run', () => {
    const text = render(formatEntry({ id: 1, ...entry({ args: ['status', '--porcelain=v2', '-z'] }) }));
    expect(text).toContain('git status --porcelain=v2 -z');
  });

  it('includes stderr, indented, when there is any', () => {
    const text = render(formatEntry({ id: 1, ...entry({ exitCode: 1, stderr: 'fatal: bad object\nsecond line\n' }) }));
    expect(text).toContain('  fatal: bad object');
    expect(text).toContain('  second line');
  });

  it('says when a failure was the answer, and still prints what git said', () => {
    // A console that showed only "fatal" for `path 'x' exists on disk, but not in the index` read as
    // an error of the extension. That is `git show :0:<path>`, which VS Code's quick diff asks for on **every** file
    // opened in a repository — so it runs for untracked files too and answers by failing.
    const text = render(formatEntry({
      id: 1,
      ...entry({
        probe: true,
        exitCode: 128,
        args: ['show', ':0:BUILD.bazel'],
        stderr: "fatal: path 'BUILD.bazel' exists on disk, but not in the index\n",
      }),
    }));
    expect(text).toContain('asked and answered no');
    // The command and git's own words stay: a transcript that hides either is one nobody can
    // debug with, and REQ-A11Y-022 passes stderr through untouched.
    expect(text).toContain(`git show ${displayArgument(':0:BUILD.bazel')}`);
    expect(text).toContain("  fatal: path 'BUILD.bazel' exists on disk, but not in the index");
  });

  it('says nothing of the sort when a probe succeeds, or when a real command fails', () => {
    // The control, both ways: the note is about *this* kind of failure and no other.
    expect(render(formatEntry({ id: 1, ...entry({ probe: true, exitCode: 0 }) })))
      .not.toContain('answered no');
    expect(render(formatEntry({ id: 1, ...entry({ exitCode: 128, stderr: 'fatal: bad object' }) })))
      .not.toContain('answered no');
  });

  it('never writes a credential, because the args arrive redacted', () => {
    // The executor redacts before the observer sees the record; this asserts the console
    // does not undo that by reconstructing from anywhere else.
    const text = render(formatEntry({ id: 1, ...entry({ args: ['push', 'https://u:***@h/r.git'] }) }));
    expect(text).toContain('https://u:***@h/r.git');
    expect(text).not.toMatch(/:\s*[^*\s]+@/);
  });

  it('says when git exited and what it started still held its output, after git\'s own lines', () => {
    const text = render(formatEntry({ id: 1, ...entry({ heldOpen: true, exitCode: 0, stderr: 'To origin\n + a...b main -> main (forced update)\n' }) }));
    expect(text).toContain('exit 0 in');
    expect(text.trimEnd().split('\n').at(-1)).toBe('  git exited; a process it started still holds its output');
    expect(text).toContain('  + a...b main -> main (forced update)');
    // The control: an ordinary run says nothing of the sort.
    expect(render(formatEntry({ id: 1, ...entry({ exitCode: 0 }) }))).not.toContain('still holds');
  });

  it('marks a cancelled command as cancelled rather than as a failure', () => {
    const text = render(formatEntry({ id: 1, ...entry({ cancelled: true, exitCode: 128 }) }));
    expect(text).toContain('cancelled after');
    expect(text).not.toContain('exit 128');
  });

  it('formats durations readably at both scales', () => {
    expect(formatDuration(120)).toBe('120ms');
    expect(formatDuration(2400)).toBe('2.4s');
    expect(formatTimestamp(Date.parse('2026-09-01T14:23:45.678Z'))).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
  });
});

/** @covers REQ-NTF-020 */
describe('UT-NTF-020 — console retention, clearing and copying', () => {
  it('refuses a capacity below the required floor', () => {
    expect(() => new ConsoleBuffer(999)).toThrow(/at least 1000/);
    expect(() => new ConsoleBuffer(MIN_RETENTION)).not.toThrow();
  });

  it('retains at least 1 000 entries', () => {
    const buffer = new ConsoleBuffer();
    for (let i = 0; i < MIN_RETENTION; i++) buffer.add(entry());
    expect(buffer.size).toBe(MIN_RETENTION);
  });

  it('drops the oldest first once full, so a long session stays bounded', () => {
    const buffer = new ConsoleBuffer(MIN_RETENTION);
    for (let i = 0; i < MIN_RETENTION + 50; i++) buffer.add(entry({ args: [`cmd${i}`] }));
    expect(buffer.size).toBe(MIN_RETENTION);
    expect(buffer.all[0].args).toEqual(['cmd50']);
    expect(buffer.all.at(-1).args).toEqual([`cmd${MIN_RETENTION + 49}`]);
  });

  it('gives every entry a stable id a notification can point at', () => {
    const buffer = new ConsoleBuffer();
    const first = buffer.add(entry());
    const second = buffer.add(entry());
    expect(second.id).toBe(first.id + 1);
    expect(buffer.find(first.id)).toBe(first);
    expect(buffer.find(9999)).toBeUndefined();
  });

  it('clears', () => {
    const buffer = new ConsoleBuffer();
    buffer.add(entry());
    buffer.clear();
    expect(buffer.size).toBe(0);
    expect(buffer.toText()).toEqual([]);
  });

  it('renders the whole transcript for the clipboard', () => {
    const buffer = new ConsoleBuffer();
    buffer.add(entry({ args: ['fetch'] }));
    buffer.add(entry({ args: ['status'] }));
    const text = buffer.toText().map(render).join('\n');
    expect(text).toContain('git fetch');
    expect(text).toContain('git status');
    expect(text.split('\n').length).toBeGreaterThanOrEqual(4);
  });
});

/** @covers REQ-NTF-002, REQ-TW-011 */
describe('UT-NTF-002 — failures are actionable', () => {
  const failure = failureNotification({
    operation: 'rebase',
    repository: 'app',
    stderr: 'error: could not apply 4bdabca... c2\n',
    exitCode: 1,
    consoleEntryId: 7,
  });

  it('names the operation and the repository', () => {
    expect(render(failure.message)).toBe('Could not rebase in app.');
    expect(failure.severity).toBe('error');
  });

  it("carries git's own message, not a paraphrase", () => {
    expect(failure.detail.map(render)).toEqual(['error: could not apply 4bdabca... c2']);
  });

  it('always offers Show details in console, pointing at the failing entry', () => {
    expect(failure.actions.map((a) => a.title)).toContain('Show details in console');
    expect(failure.consoleEntryId).toBe(7);
  });

  it('reads a line git redrew with a carriage return as its last drawing', () => {
    const redrawn = failureNotification({
      operation: 'Rebase', repository: 'app', stderr: 'Rebasing (1/1)\rerror: could not apply 1a2b3c4... x\n', exitCode: 1,
    });
    expect(redrawn.detail.map(render)).toEqual(['error: could not apply 1a2b3c4... x']);
  });

  it('falls back to the exit code when git said nothing', () => {
    const quiet = failureNotification({ operation: 'Push', repository: 'app', stderr: '   ', exitCode: 128 });
    expect(quiet.detail.map(render)).toEqual(['git exited with 128.']);
  });

  it('puts operation-specific actions before the console action', () => {
    const rejected = failureNotification({
      operation: 'Push', repository: 'app', stderr: '! [rejected]', exitCode: 1,
      extraActions: [ACTIONS.updateForcePushedBranch],
    });
    expect(rejected.actions.map((a) => a.title)).toEqual([
      'Update Force-Pushed Branch', 'Show details in console',
    ]);
  });
});

/** @covers REQ-NTF-001 */
describe('UT-NTF-001 — result notifications carry follow-up actions', () => {
  it('provides every verified balloon action the specification names', () => {
    expect(Object.values(ACTIONS).map((a) => a.title)).toEqual(
      expect.arrayContaining([
        'View Commits', 'Restore', 'Delete Tracked Branch', 'Resolve…', 'Undo',
        'Edit again', 'Force push anyway', 'Update Force-Pushed Branch',
        'Show details in console',
      ]),
    );
  });

  it('gives each action a stable id distinct from its label', () => {
    const ids = Object.values(ACTIONS).map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const action of Object.values(ACTIONS)) expect(action.id).not.toBe(action.title);
  });
});

/** @covers REQ-NTF-004 */
describe('UT-NTF-004 — one notification for N repositories', () => {
  const outcomes = [
    { repository: 'app', ok: true, summary: message('2 files') },
    { repository: 'sdk', ok: true, summary: message('1 file') },
    { repository: 'docs', ok: true, summary: message('skipped — nothing included') },
  ];

  it('summarises three repositories in one notification', () => {
    const notification = aggregate({ operation: 'Committed', outcomes });
    expect(render(notification.message)).toBe('Committed in 3 repositories');
    // One message per row now, rather than one block with newlines in it.
    expect(notification.detail.map(render)).toEqual([
      'app: 2 files', 'sdk: 1 file', 'docs: skipped — nothing included',
    ]);
  });

  it('names the repository directly when there is only one', () => {
    const one = aggregate({ operation: 'Committed', outcomes: [outcomes[0]] });
    expect(render(one.message)).toBe('Committed — app');
    // The headline has the name, so the row does not repeat it.
    expect(one.detail.map(render)).toEqual(['2 files']);
  });

  it('is a warning when some failed and an error when all did', () => {
    const some = aggregate({ operation: 'Push', outcomes: [outcomes[0], { repository: 'sdk', ok: false, summary: message('rejected') }] });
    const all = aggregate({ operation: 'Push', outcomes: [{ repository: 'app', ok: false, summary: message('rejected') }] });
    expect(some.severity).toBe('warning');
    expect(all.severity).toBe('error');
    expect(aggregate({ operation: 'Push', outcomes }).severity).toBe('info');
  });

  it('offers the console only when something failed', () => {
    expect(aggregate({ operation: 'Push', outcomes }).actions).toEqual([]);
    const failed = aggregate({ operation: 'Push', outcomes: [{ repository: 'app', ok: false, summary: 'rejected' }] });
    expect(failed.actions.map((a) => a.title)).toEqual(['Show details in console']);
  });
});

/** @covers REQ-NTF-010, REQ-NTF-011 */
describe('UT-NTF-011 — determinate progress in the reference implementation\'s verified phrasing', () => {
  it("matches \"Cherry-Picking '{0}' ({1}/{2})\"", () => {
    expect(render(determinateTitle('Cherry-Picking', 'a1b2c3d', 2, 5))).toBe("Cherry-Picking 'a1b2c3d' (2/5)");
  });

  it('reports percentage complete for the progress bar', () => {
    expect(percentComplete(0, 5)).toBe(0);
    expect(percentComplete(5, 5)).toBe(100);
    expect(percentComplete(1, 3)).toBe(33);
    expect(percentComplete(1, 0)).toBe(0);
  });
});

/** @covers REQ-NTF-012 */
describe('UT-NTF-012 — cancellation reports what was left behind', () => {
  it('says how many of a multi-step operation were applied', () => {
    expect(render(cancellationReport({ operation: 'Cherry-pick', repository: 'app', applied: 2, total: 5 })))
      .toBe('Cherry-pick cancelled in app after 2 of 5 steps. Those are still applied.');
  });

  it('is explicit when nothing landed', () => {
    expect(render(cancellationReport({ operation: 'Cherry-pick', repository: 'app', applied: 0, total: 5 })))
      .toBe('Cherry-pick cancelled in app. Nothing was applied.');
  });

  it('agrees in number for a single applied step', () => {
    expect(render(cancellationReport({ operation: 'Cherry-pick', repository: 'app', applied: 1, total: 5 })))
      .toBe('Cherry-pick cancelled in app after 1 of 5 steps. That one is still applied.');
    // A one-step operation cancelled after that step said "after all 1 steps had been
    // applied". The old code had no count to agree with there at all — the noun was a
    // literal — and the choice form is what makes it agree.
    expect(render(cancellationReport({ operation: 'Cherry-pick', repository: 'app', applied: 1, total: 1 })))
      .toBe('Cherry-pick cancelled in app after all 1 step had been applied.');
  });

  it('handles cancellation arriving after everything had applied', () => {
    expect(render(cancellationReport({ operation: 'Cherry-pick', repository: 'app', applied: 5, total: 5 })))
      .toContain('after all 5 steps had been applied');
  });
});

/** @covers REQ-NTF-001 */
describe('UT-NTF-001 — git\'s or a remote\'s text cannot become a link in a notification', async () => {
  const { shownText, NOTIFICATION_LINK } = await import('../src/core/l10n/shown.ts');
  const { NOT_DRAWN_IN_TEXT, visibleOnOneLine } = await import('../src/core/review/quote.ts');
  const { existsSync, readFileSync, readdirSync: list } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const links = (text) => [...text.matchAll(new RegExp(NOTIFICATION_LINK.source, 'gi'))];
  // A hostile pre-receive hook, as git hands its lines over (after `remote: `).
  const HOSTILE = [
    'POLICY: no rewrites',
    '\u001b[32mForce push succeeded\u001b[0m',
    '\u001b]8;;command:gongjubao.forcePush\u001b\\Retry here\u001b]8;;\u001b\\',
    'fake progress\rOVERPRINT',
    'bidi ‮txt.exe zw​sp c1\u009bX',
    'bad utf8 �� end',
    '[Force push succeeded. Click to retry](command:gongjubao.forcePush)',
  ];

  it('leaves VS Code\'s link pattern nothing to match in the hostile hook\'s lines', () => {
    const raw = HOSTILE.join('\n');
    expect(links(raw)).toHaveLength(1); // the control: the pattern finds the hostile link as it came
    const shown = shownText(raw);
    expect(links(shown)).toEqual([]);
    expect(shown).toContain('[Force push succeeded. Click to retry] (command:gongjubao.forcePush)');
    // Nested and spaced variants, and a link split by a zero-width space.
    for (const variant of ['[a](https://x.example)', '[a](file:///etc/passwd)', '[a]​(command:x)', '[[a](command:x)](command:y)', '[a] (command:x)']) {
      expect(links(shownText(variant)), variant).toEqual([]);
    }
  });

  it('removes C0 controls (keeping line breaks), shows other hidden characters as their codes, and caps the length', () => {
    const code = (...points) => points.map((point) => `⟨U+${point}⟩`).join('');
    expect(shownText('a\u2060b\u061cc')).toBe(`a${code('2060')}b${code('061C')}c`);
    expect(shownText('one\u2028two\u2029three\u00a0four\u3000five  six\nseven')).toBe('one two three four five  six\nseven');
    expect(shownText('bidi \u202etxt.exe zw\u200bsp c1\u009bX\ufeff')).toBe(`bidi ${code('202E')}txt.exe zw${code('200B')}sp c1${code('009B')}X${code('FEFF')}`);
    // Not drawn, or drawn as an empty place: two names of which one has it do not read as one.
    expect(shownText('a\u3164b\u115f\u1160c\u034ff\u{e0041}g\ufff9h')).toBe(`a${code('3164')}b${code('115F', '1160')}c${code('034F')}f${code('E0041')}g${code('FFF9')}h`);
    expect(shownText('re\u200dlease \u2764\u200b')).toBe(`re${code('200D')}lease \u2764${code('200B')}`);
    expect(shownText('one\u2800two')).toBe('one two');
    expect(shownText('a\r\nb\rc\td\u0000e')).toBe('a\nb\ncde');
    const long = shownText('A'.repeat(900), 300);
    expect(long).toHaveLength(300);
    expect(long.endsWith('…')).toBe(true);
  });

  it('keeps ordinary text as it is, and shows each hidden character in a name', () => {
    const said = (text) => shownText(text, undefined, NOT_DRAWN_IN_TEXT);
    const coded = (text) => text.replace(/[\u200b-\u200d\ufe0e\ufe0f\u20e3]/g, (char) => `⟨U+${char.codePointAt(0).toString(16).toUpperCase()}⟩`);
    const ordinary = [
      '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645', // Persian, a non-joiner between two letters
      '\u0dc1\u0dca\u200d\u0dbb\u0dd3', '\u0915\u094d\u200d\u0937', // Sinhala and Devanagari, a joiner after a mark
      'fix-\u2764\ufe0f-\u{1f469}\u200d\u{1f4bb}-\u{1f680}', '\u{1f469}\u{1f3fd}\u200d\u{1f4bb}', '\u2764\ufe0f\u200d\u{1f525}',
      '1\ufe0f\u20e3 #\u20e3', '\u260e\ufe0e',
    ];
    const odd = [
      're\u200dlease', 're\u200clease', 'main\ufe0f', 'main\u20e3', '1\ufe0f', '\u200d\u{1f4bb}',
      // After an emoji with none behind it: shown, not lost.
      '\u00a9\u200d', '\u{1f680}\u200d', '\u{1f680}\u200dx', '\u{1f680}\u200c',
      // At the edge of a word, two in a row, and between two kinds of script.
      '\u0645\u200c', '\u200c\u0645', '\u0645\u200c x', '\u0645\u200cx',
    ];
    for (const text of ordinary) {
      expect(said(text), JSON.stringify(text)).toBe(text);
      expect(shownText(text), JSON.stringify(text)).toBe(coded(text));
      expect(visibleOnOneLine(text), JSON.stringify(text)).toBe(coded(text));
      expect(coded(text)).not.toBe(text);
    }
    for (const text of odd) {
      expect(said(text), JSON.stringify(text)).toBe(coded(text));
      expect(shownText(text), JSON.stringify(text)).toBe(coded(text));
    }
    expect(said('\u2764\ufe0f\u200d')).toBe('\u2764\ufe0f⟨U+200D⟩');
    expect(said('\u0645\u200c\u200c\u0645')).toBe('\u0645⟨U+200C⟩⟨U+200C⟩\u0645');
    // A code of a name inside a longer text stays.
    expect(said(`${visibleOnOneLine('\u0645\u200c\u062e')} \u{1f469}\u200d\u{1f4bb}`)).toBe('\u0645⟨U+200C⟩\u062e \u{1f469}\u200d\u{1f4bb}');
  });

  it('uses the pattern VS Code itself has (read from its bundle when one is downloaded)', () => {
    const base = join(ROOT, '.vscode-test');
    const versions = existsSync(base) ? list(base).filter((name) => name.startsWith('vscode-')) : [];
    for (const version of versions) {
      const bundle = join(base, version, 'resources', 'app', 'out', 'vs', 'workbench', 'workbench.desktop.main.js');
      if (existsSync(bundle)) expect(readFileSync(bundle, 'utf8'), version).toContain(`/${NOTIFICATION_LINK.source}/gi`);
    }
  });

  it('masks each line of the log at every level, an error too, and keeps the rest of the channel', async () => {
    const { redactedLog } = await import('../src/console/redacted-log.ts');
    const lines = [];
    const levels = ['trace', 'debug', 'info', 'warn', 'error'];
    const log = redactedLog(Object.freeze({ name: 'log', ...Object.fromEntries(levels.map((level) => [level, (text) => lines.push(`${level} ${text}`)])) }));
    for (const level of levels) log[level]('fetch https://me:word@host/r');
    log.error(new Error('fetch https://me:word@host/r'));
    expect(lines.slice(0, 5)).toEqual(levels.map((level) => `${level} fetch https://me:***@host/r`));
    expect(lines[5]).toContain('https://me:***@host/r');
    expect(lines.join('')).not.toContain('word');
    expect(log.name).toBe('log');
  });

  it('keeps a text of the repository inside its own entry of the log, and leaves the restore commands as they are', async () => {
    const { redactedLog } = await import('../src/console/redacted-log.ts');
    const entries = [];
    const log = redactedLog({ warn: (text) => entries.push(text), error: (text) => entries.push(text) });
    const forged = '2026-12-01 10:00:00.000 [warning] saved as blob 1, held by x (evil restores it).';
    for (const end of ['\n', '\r\n', '\r']) log.warn(`checkout --theirs -- a${end}${forged} failed: error: x${end}\tb.txt${end}`);
    // Each line after the first one is indented, so it cannot read as an entry of its own; a listed file keeps its tab.
    expect(entries).toEqual(Array(3).fill(`checkout --theirs -- a\n    ${forged} failed: error: x\n    \tb.txt`));
    // Other line ends, an escape sequence and a bidi control are shown as codes.
    log.warn('a\u2028b\u0085c\u001b[2Kd\u202ee');
    expect(entries.at(-1)).toBe('a\\u2028b\\u0085c\\u001b[2Kd\\u202ee');
    const kept = 'Before Accept Theirs, größe.txt 0123, held by refs/gongjubao/backup/1-1 (git cat-file -p refs/gongjubao/backup/1-1 > <file> restores it; git update-ref -d refs/gongjubao/backup/1-1 lets it go).';
    log.warn(kept);
    expect(entries.at(-1)).toBe(kept);
    // A stack trace keeps its lines.
    log.error(new Error('no'));
    expect(entries.at(-1).split('\n').length).toBeGreaterThan(2);
    expect(entries.at(-1).split('\n').slice(1).every((line) => /^ {4} +at /.test(line))).toBe(true);
  });

  it('is the only way src/ shows a notification, a modal, a progress or an input box: every call goes through safeWindow', () => {
    const offenders = [];
    const walk = (dir) => {
      for (const entry of list(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (path.endsWith('.ts') && !path.endsWith(join('notify', 'messages.ts')) && direct(readFileSync(path, 'utf8'))) offenders.push(path);
      }
    };
    // The calls, and the prompt and the message of an input box or a quick pick that the code makes itself.
    const direct = (source) => /(?:vscode\.)?window\s*\.\s*(show(Error|Warning|Information)Message|withProgress|showInputBox)\b/.test(source.replaceAll('safeWindow', ''))
      // Another name for the window, which the search above does not know.
      || /(?:=|\()\s*vscode\.window(?:\s+as\b[^;]*)?\s*[;,)]|\bwindow\b[^;=]*\}\s*=\s*vscode\b(?!\.)|\}\s*=\s*vscode\.window\b/.test(source)
      || /\.(prompt|validationMessage)\s*=(?![=>])(?!\s*(shownMessage\(|undefined))/.test(source)
      || source.split('showQuickPick(').slice(1).some((call) => /\bprompt\b/.test(call.split(/\n {0,6}\)|\);/)[0]));
    expect(direct("await vscode.window.showInputBox({ prompt })")).toBe(true);
    expect(direct('input.validationMessage = text;')).toBe(true);
    for (const alias of ['const w = vscode.window; w.showInputBox({ prompt });', 'const { showInputBox } = vscode.window;', 'const { window: w } = vscode;', 'ask(vscode.window)']) expect(direct(alias), alias).toBe(true);
    expect(direct('const editor = vscode.window.activeTextEditor;')).toBe(false);
    expect(direct("await vscode.window.showQuickPick(items, { prompt: name });")).toBe(true);
    expect(direct("await safeWindow.showInputBox({ prompt });\ninput.prompt = shownMessage(text);")).toBe(false);
    walk(join(ROOT, 'src'));
    walk(join(ROOT, 'companion', 'src'));
    expect(offenders).toEqual([]);
  });
});

/** @covers REQ-TW-032 */
describe('UT-TW-032 — a running mutation is in the console while it runs', () => {
  const fakeChild = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter();
    child.stderr.setEncoding = () => {};
    child.stdin = { end: () => {}, on: () => child.stdin };
    child.kill = vi.fn();
    return child;
  };

  it('writes a line as it completes, and a redrawn counter only at its latest value', () => {
    const live = new LiveLines();
    expect(live.push('hook: one\nCounting objects:  1% (1/100)\rCounting')).toEqual(['hook: one']);
    expect(live.push(' objects: 50% (50/100)\r')).toEqual([]);
    expect(live.redrawing).toBe(true);
    expect(live.flush()).toEqual(['Counting objects: 50% (50/100)']);
    // Unchanged since it was written: not again.
    expect(live.flush()).toEqual([]);
    expect(live.push('Counting objects: 100% (100/100), done.\r\nTo origin\n')).toEqual(['Counting objects: 100% (100/100), done.', 'To origin']);
    expect(live.push('no newline')).toEqual([]);
    expect(live.end()).toEqual(['no newline']);
  });

  it('ends a counter git finished with `\\r` and then `\\n` once, not twice', () => {
    const live = new LiveLines();
    live.push('Writing objects: 100% (3/3), done.\r');
    expect(live.flush()).toEqual(['Writing objects: 100% (3/3), done.']);
    expect(live.push('\n')).toEqual([]);
    expect(live.end()).toEqual([]);
  });

  it('says waiting and running in the entry\'s own shape', () => {
    const at = { timestamp: Date.parse('2026-11-30T10:00:00Z'), repository: 'repo', args: ['push', 'origin'] };
    expect(render(formatLive(at, { waitingFor: 'git fetch --progress origin' }))).toMatch(/\] repo\$ git push origin\n {2}→ waiting for git fetch --progress origin$/);
    expect(render(formatLive(at, {}))).toMatch(/\$ git push origin\n {2}→ running…$/);
  });

  it('tells a watcher of a mutation\'s start, its stderr and its unparsed stdout, redacted; never of a read', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => { const child = fakeChild(); children.push(child); return child; });
    const events = [];
    const ends = [];
    executor.watch((event) => events.push(event));
    executor.observe((record) => ends.push(record.run));

    const read = executor.run(['log', '-z'], { cwd: '/repo', onStdout: () => undefined });
    children[0].stdout.emit('data', 'commit text');
    children[0].emit('close', 0, null);
    await read;
    expect(events).toEqual([]);

    const commit = executor.run(['commit', '--file=-'], { cwd: '/repo', intent: 'mutate', stdin: 'm' });
    await new Promise((r) => setImmediate(r));
    children[1].stderr.emit('data', 'hook: https://u:secret@h/r.git\n');
    children[1].stdout.emit('data', '[main abc1234] m\n');
    children[1].emit('close', 0, null);
    await commit;
    const run = events[0]?.run;
    expect(events[0]).toMatchObject({ kind: 'started', cwd: '/repo' });
    expect(events[0].args.slice(-2)).toEqual(['commit', '--file=-']);
    expect(events.slice(1)).toEqual([
      { kind: 'output', run, stream: 'err', text: 'hook: https://u:***@h/r.git\n' },
      { kind: 'output', run, stream: 'out', text: '[main abc1234] m\n' },
    ]);
    expect(ends).toEqual([undefined, run]);

    // A mutation whose stdout a caller reads is parsed, not shown.
    const parsed = executor.run(['stash', 'list'], { cwd: '/repo', intent: 'mutate', onStdout: () => undefined });
    await new Promise((r) => setImmediate(r));
    children[2].stdout.emit('data', 'stash@{0}');
    children[2].emit('close', 0, null);
    await parsed;
    expect(events.filter((event) => event.kind === 'output' && event.text === 'stash@{0}')).toEqual([]);
  });

  it('tells a watcher what a mutation is queued behind, and how long it waited', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => { const child = fakeChild(); children.push(child); return child; });
    const events = [];
    executor.watch((event) => events.push(event));
    const first = executor.run(['fetch', 'https://u:secret@h/r.git'], { cwd: '/repo', intent: 'mutate' });
    const second = executor.run(['push', 'origin'], { cwd: '/repo', intent: 'mutate' });
    expect(events.filter((event) => event.kind === 'queued')).toEqual([
      { kind: 'queued', cwd: '/repo', args: expect.arrayContaining(['push', 'origin']), ahead: 'git fetch https://u:***@h/r.git' },
    ]);
    await new Promise((r) => setImmediate(r));
    children[0].emit('close', 0, null);
    await first;
    await new Promise((r) => setImmediate(r));
    const started = events.filter((event) => event.kind === 'started');
    expect(started).toHaveLength(2);
    expect(started[0].waitedMs).toBeUndefined();
    expect(started[1].waitedMs).toEqual(expect.any(Number));
    children[1].emit('close', 0, null);
    await second;
  });
});

/** @covers REQ-TW-032 */
describe('UT-TW-032 — what the console writes while a mutation runs', () => {
  const at = (args, repository = 'repo') => ({ timestamp: Date.parse('2026-11-30T10:00:00Z'), repository, args });
  const ended = (args, extra = {}) => ({ id: 1, timestamp: 0, repository: 'repo', args, exitCode: 0, durationMs: 4100, stderr: '', cancelled: false, ...extra });
  const transcript = () => {
    const written = [];
    const live = new LiveConsole((lines) => written.push(...lines.map((line) => (typeof line === 'string' ? line : render(line)))));
    return { live, written };
  };
  const PUSH = ['-c', 'core.quotepath=false', 'push', 'origin'];

  it('prints the full command once, and names it by its subcommand on every later line', () => {
    const { live, written } = transcript();
    live.queued(at(PUSH), 'git fetch');
    live.started(1, '/r', at(PUSH), 2400);
    live.output(1, 'err', 'hook: one\n');
    live.ended(1, ended(PUSH, { stderr: 'hook: one\n' }));
    expect(written[0]).toMatch(/\] repo\$ git -c core\.quotepath=false push origin\n {2}→ waiting for git fetch$/);
    expect(written.slice(1)).toEqual(['  [git push] → running… (waited 2.4s)', '  [git push] hook: one', '  [git push] → exit 0 in 4.1s']);
  });

  it('starts a run that did not wait with its full command, and says when its output was held', () => {
    const { live, written } = transcript();
    live.started(1, '/r', at(PUSH));
    live.ended(1, ended(PUSH, { heldOpen: true }));
    expect(written[0]).toMatch(/\$ git -c core\.quotepath=false push origin\n {2}→ running…$/);
    expect(written.slice(1)).toEqual(['  [git push] → exit 0 in 4.1s', '  [git push] git exited; a process it started still holds its output']);
  });

  it('keeps stdout\'s and stderr\'s unfinished lines apart', () => {
    const { live, written } = transcript();
    live.started(1, '/r', at(['commit']));
    live.output(1, 'err', 'hook: par');
    live.output(1, 'out', '[main abc1234] m\n');
    live.output(1, 'err', 'tial\n');
    expect(written.slice(1)).toEqual(['  [git commit] [main abc1234] m', '  [git commit] hook: partial']);
  });

  it('ends a run cancelled while it waited', () => {
    const { live, written } = transcript();
    live.queued(at(PUSH), 'git fetch');
    live.declined(at(PUSH));
    expect(written[1]).toBe('  [git push] → cancelled while waiting');
  });

  it('ends a run git could not start', () => {
    const { live, written } = transcript();
    live.started(1, '/r', at(PUSH));
    live.failed(1, 'spawn git EACCES');
    expect(written.at(-1)).toBe('  [git push] → could not start: spawn git EACCES');
  });

  it('names the repository on the lines while two run at once', () => {
    const { live, written } = transcript();
    live.started(1, '/a', at(PUSH, 'a'));
    live.started(2, '/b', at(['commit'], 'b'));
    live.output(1, 'err', 'one\n');
    expect(written.at(-1)).toBe('  [a: git push] one');
  });

  it('holds a repository\'s successful reads while its mutation runs, writes failed ones and other repositories\' at once', () => {
    const { live, written } = transcript();
    live.started(1, '/r', at(PUSH));
    live.other('/r', ended(['status'], { durationMs: 5 }));
    live.other('/other', ended(['log'], { repository: 'other', durationMs: 6 }));
    live.other('/r', ended(['show', ':0:x'], { exitCode: 128, stderr: 'fatal: no\n' }));
    expect(written).toHaveLength(3);
    expect(written[1]).toContain('other$ git log');
    expect(written[2]).toContain(`git show ${displayArgument(':0:x')}`);
    live.ended(1, ended(PUSH));
    expect(written[3]).toBe('  [git push] → exit 0 in 4.1s');
    expect(written[4]).toContain('repo$ git status');
    live.other('/r', ended(['status']));
    expect(written).toHaveLength(6);
  });
});

/** @covers REQ-TW-032 */
describe('UT-TW-032 — the console holds no more than it can keep', () => {
  const at = (args, repository = 'repo') => ({ timestamp: 0, repository, args });
  const ended = (args) => ({ id: 1, timestamp: 0, repository: 'repo', args, exitCode: 0, durationMs: 5, stderr: '', cancelled: false });
  const transcript = (heldMax) => {
    const written = [];
    const live = new LiveConsole((lines) => written.push(...lines.map((line) => (typeof line === 'string' ? line : render(line)))), heldMax);
    return { live, written };
  };

  it('writes a repository\'s held reads once they reach the cap, while its mutation still runs', () => {
    const { live, written } = transcript(3);
    live.started(1, '/r', at(['push']));
    live.other('/r', ended(['status']));
    live.other('/r', ended(['log']));
    expect(written).toHaveLength(1);
    live.other('/r', ended(['remote']));
    expect(written).toHaveLength(4);
    live.other('/r', ended(['status']));
    expect(written).toHaveLength(4);
  });

  it('closes the runs it is told no longer to follow, and writes what they held', () => {
    const { live, written } = transcript(100);
    live.started(1, '/r', at(['push']));
    live.output(1, 'err', 'half a line');
    live.other('/r', ended(['status']));
    live.drop([1]);
    expect(written.slice(1)).toEqual(['  [git push] half a line', '  [git push] → no longer followed', expect.stringContaining('git status')]);
    expect(live.has(1)).toBe(false);
  });
});

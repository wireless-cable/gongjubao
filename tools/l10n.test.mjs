/**
 * The localisation rules — UT-A11Y-020, UT-A11Y-021, UT-A11Y-022.
 *
 * Every rule is proven in both directions: a sample that must be rejected and one that
 * must be accepted. A rule that has only ever seen clean code has not been shown to work,
 * and these three are absence checks, which are the easiest kind to write backwards.
 */

import { describe, it, expect } from 'vitest';
import { checkL10n, checkManifestL10n, checkCoreProse } from './l10n.mjs';
import { expandChoices } from '../src/core/l10n/plural.ts';
import { renderMessage } from '../src/core/l10n/render.ts';
import { message } from '../src/core/l10n/message.ts';
import { unmergedConfirmation, deleteManyConfirmation } from '../src/core/branches/remove.ts';
import { readFileSync } from 'node:fs';

const check = (text) => checkL10n({ file: 'sample.ts', text });
const rules = (text) => check(text).map((problem) => problem.rule);

/** @covers REQ-A11Y-020 */
describe('UT-A11Y-020 — user-visible text goes through l10n.t', () => {
  it('rejects a literal passed to a notification', () => {
    expect(rules(`vscode.window.showInformationMessage('Committed.');`))
      .toEqual(['REQ-A11Y-020']);
  });

  it('rejects a literal in an options object VS Code renders', () => {
    expect(rules(`vscode.window.showInputBox({ title: 'Branch name', prompt: 'New branch' });`))
      .toEqual(['REQ-A11Y-020', 'REQ-A11Y-020']);
  });

  it('reads the options object where the API actually takes it', () => {
    // `showQuickPick(items, options)` is the one that takes its items first. The rule read
    // argument 0 for every API, so these two had never been checked at all: 45 literal
    // titles and placeholders across `src/**`, two of them pluralising with a ternary.
    expect(rules(`vscode.window.showQuickPick(items, { title: 'Stashes', placeHolder: 'Pick one' });`))
      .toEqual(['REQ-A11Y-020', 'REQ-A11Y-020']);
  });

  it('does not read a quick pick\'s items as its options', () => {
    // The items are an array, not an object literal, so nothing matches — but the labels
    // inside are prose the rule still cannot see. It is a gate on the options object only.
    expect(check(`vscode.window.showQuickPick([{ label: 'Normal' }], { title: l10n.t('Patch') });`))
      .toEqual([]);
  });

  it('rejects a template literal, which is a literal with extra steps', () => {
    expect(rules('vscode.window.showErrorMessage(`Cannot push to ${name}`);'))
      .toEqual(['REQ-A11Y-020']);
  });

  it('accepts the same text through l10n.t', () => {
    expect(check(`vscode.window.showInformationMessage(vscode.l10n.t('Committed.'));`))
      .toEqual([]);
    expect(check(`vscode.window.showInputBox({ title: l10n.t('Branch name') });`)).toEqual([]);
  });

  it('accepts a variable, which it cannot see inside and must not guess about', () => {
    expect(check(`vscode.window.showInformationMessage(message);`)).toEqual([]);
  });

  it('ignores arguments the user never reads', () => {
    // The button labels of `showWarningMessage` are localised too, but the modal options
    // object between them is not text — flagging it would be noise, and noise gets a rule
    // suppressed rather than obeyed.
    expect(check(`vscode.window.showWarningMessage(l10n.t('Discard?'), { modal: true });`))
      .toEqual([]);
  });

  it('rejects a word picked by a ternary and passed into the sentence', () => {
    // `file{1}` with `'s` or `s'`: renders right in English, but a translator sees half a word.
    expect(rules(`l10n.t('Remove {0} file{1} changes?', n, n === 1 ? "'s" : "s'");`)).toEqual(['REQ-A11Y-020']);
    expect(rules(`vscode.l10n.t('Remove {0} {1}?', n, n === 1 ? 'branch' : \`branches\`);`)).toEqual(['REQ-A11Y-020']);
  });

  it('accepts a ternary between values, and a choice form for the count', () => {
    expect(check(`l10n.t('Remove {0} from {1}?', n, pick ? a : b);`)).toEqual([]);
    expect(check(`message('Remove {0} {0,choice,1#file\\'s|2#files\\'} changes?', n);`)).toEqual([]);
  });

  it('says which call and which argument, so the fix needs no searching', () => {
    const [problem] = check(`vscode.window.withProgress({ title: 'Pushing' }, run);`);
    expect(problem.message).toContain('withProgress({ title })');
    expect(problem.line).toBe(1);
  });
});

/** @covers REQ-A11Y-021 */
describe('UT-A11Y-021 — counted messages are parameterised, not "(s)"', () => {
  it('rejects "(s)"', () => {
    const [problem] = check(`l10n.t('{0} commit(s) pushed', count);`);
    expect(problem.rule).toBe('REQ-A11Y-021');
    expect(problem.message).toContain('{0,choice,1#commit|2#commits}');
  });

  it('accepts the reference implementation\'s verified choice form in a Message', () => {
    expect(check(`localise(message('{0,choice,1#commit|2#commits} pushed', count));`)).toEqual([]);
    // The pattern alone, for a page that puts the count in.
    expect(check(`l10n.t('{0} {0,choice,1#file|2#files} selected');`)).toEqual([]);
  });

  it('rejects a choice form in l10n.t with arguments, also inside expandChoices', () => {
    expect(rules(`l10n.t('Wrote {0} {0,choice,1#file|2#files} to {1}.', n, path);`)).toEqual(['REQ-A11Y-021']);
    const [problem] = check(`expandChoices(l10n.t('Wrote {0} {0,choice,1#file|2#files} to {1}.', n, path), [n]);`);
    expect(problem.rule).toBe('REQ-A11Y-021');
    expect(problem.message).toContain('localise(message(');
  });
});

/** @covers REQ-A11Y-022 */
describe('UT-A11Y-022 — git\'s own vocabulary is never translated', () => {
  it.each([['--force'], ['-m'], ['HEAD'], ['MERGE_HEAD'], ['refs/heads/main'], ['a1b2c3d4e5f6']])(
    'rejects l10n.t(%s)', (token) => {
      expect(rules(`l10n.t('${token}');`)).toContain('REQ-A11Y-022');
    });

  it('accepts prose that merely mentions a branch', () => {
    // The rule is about a string that *is* git vocabulary, not one that talks about it.
    // Refusing to translate "Delete branch main?" would be the rule working backwards.
    expect(check(`l10n.t('Delete branch main?');`)).toEqual([]);
    expect(check(`l10n.t('Reset to HEAD, discarding changes');`)).toEqual([]);
  });

  it('leaves git arguments alone, because they never reach l10n.t', () => {
    expect(check(`const args = ['push', '--force-with-lease', 'HEAD'];`)).toEqual([]);
  });
});

/**
 * Expanding the choice form — UT-A11Y-021.
 *
 * @covers REQ-A11Y-021
 *
 * The rule above rejects "(s)"; this is the other half — the form it demands instead has
 * to actually render. `l10n.t` substitutes `{0}` and has no plural support, so a message
 * carrying `{0,choice,…}` reaches the user with the pattern still in it unless something
 * expands it.
 */
describe('UT-A11Y-021 — the choice form renders', () => {
  const applied = (count) =>
    expandChoices('Applied {0} {0,choice,1#file|2#files}.', [count]);

  it('picks the singular at the threshold and the plural above it', () => {
    expect(applied(1)).toBe('Applied {0} file.');
    expect(applied(2)).toBe('Applied {0} files.');
    expect(applied(97)).toBe('Applied {0} files.');
  });

  it('falls back to the first alternative below every threshold', () => {
    // ICU's own behaviour, and the only answer that cannot render an empty string.
    expect(applied(0)).toBe('Applied {0} file.');
  });

  it('selects on the argument the index names, not on the first one', () => {
    const message = 'Applied {0}; skipped {1} {1,choice,1#file|2#files}.';
    expect(expandChoices(message, [9, 1])).toBe('Applied {0}; skipped {1} file.');
    expect(expandChoices(message, [1, 4])).toBe('Applied {0}; skipped {1} files.');
  });

  it('expands every form in one message', () => {
    expect(expandChoices('{0,choice,1#commit|2#commits} and {1,choice,1#file|2#files}', [1, 2]))
      .toBe('commit and files');
  });

  it('leaves a form alone when its argument is not a number', () => {
    // Better a visible pattern than a silently wrong word: this can only happen if the
    // call site and the message disagree, which is a bug to see rather than to paper over.
    expect(expandChoices('{0,choice,1#file|2#files}', ['not a number'])).toBe('{0,choice,1#file|2#files}');
    expect(expandChoices('{1,choice,1#file|2#files}', [3])).toBe('{1,choice,1#file|2#files}');
  });

  it('says the plural at 0 where a count can be 0', () => {
    // Below every threshold the first alternative wins, so `1#entry|2#entries` read "Copied 0 Git console entry".
    const en = (value) => renderMessage(value, (pattern) => pattern, 'en');
    /** The quoted pattern in `file` that starts with `start`: these call sites are not importable. */
    const quoted = (file, start) => {
      const text = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
      const escaped = start.replace(/[{}]/g, '\\$&');
      const found = text.match(new RegExp(`'(${escaped}(?:[^'\\\\]|\\\\.)*)'`));
      expect(found, `${start} in ${file}`).not.toBeNull();
      return found[1];
    };
    const copied = quoted('extension.ts', 'Copied {0} Git console ');
    const paths = quoted('history/view.ts', '{0} {0,choice,');
    const forms = (pattern) => [0, 1, 2].map((count) => expandChoices(pattern, [count]));
    expect(forms(copied)).toEqual(['Copied {0} Git console entries to the clipboard.',
      'Copied {0} Git console entry to the clipboard.', 'Copied {0} Git console entries to the clipboard.']);
    expect(forms(paths)).toEqual(['{0} paths', '{0} path', '{0} paths']);
    expect([0, 1, 2].map((count) => en(unmergedConfirmation('x', count)).split(' that')[0]))
      .toEqual(['x has 0 commits', 'x has 1 commit', 'x has 2 commits']);
    const lost = (count) => Array.from({ length: count }, (_, index) => ({ hash: `h${index}`, subject: 's' }));
    expect([0, 1, 2].map((commits) => en(deleteManyConfirmation([{ branch: 'x', sha: 'a1', unmerged: true, lost: lost(commits) },
      { branch: 'y', sha: 'b2', unmerged: false, lost: [] }]).detail[0])))
      .toEqual(['x at a1 — not merged: 0 commits no other branch has', 'x at a1 — not merged: 1 commit no other branch has',
        'x at a1 — not merged: 2 commits no other branch has']);
  });

  it('never reads an argument as a pattern, in either language', () => {
    // A translation with its own order and its own forms, as a bundle gives it.
    const german = { 'Discard {0} {0,choice,1#file|2#files}: {1}.': '{1}: {0} {0,choice,1#Datei|2#Dateien} verwerfen.' };
    const texts = { en: (pattern) => pattern, de: (pattern) => german[pattern] ?? pattern };
    const say = (language, ...args) => renderMessage(message('Discard {0} {0,choice,1#file|2#files}: {1}.', ...args), texts[language], language);
    // One form that starts in the first name and ends in the last: the name between them must stay.
    const names = ['a{0,choice,0#.txt|999999999#', 'src/mine.ts', 'z}'];
    expect(say('en', 3, names)).toBe('Discard 3 files: a{0,choice,0#.txt|999999999#, src/mine.ts, and z}.');
    expect(say('de', 3, names)).toBe('a{0,choice,0#.txt|999999999#, src/mine.ts und z}: 3 Dateien verwerfen.');
    expect(say('en', 1, 'x{1}{0}{0,choice,1#a|2#b}')).toBe('Discard 1 file: x{1}{0}{0,choice,1#a|2#b}.');
    // A message inside a message is rendered before it goes in, and is not a pattern after that.
    expect(renderMessage(message('Rollback will {0}. {1,choice,1#One|2#Two}.', message('replace {0}', '{1,choice,1#p|2#q}'), 2), texts.en, 'en'))
      .toBe('Rollback will replace {1,choice,1#p|2#q}. Two.');
    // An alternative can have a placeholder of its own.
    expect(renderMessage(message('{0,choice,0#no files|1#{0} file of {1}|2#{0} files of {1}}.', 2, '{0,choice,1#a}'), texts.en, 'en')).toBe('2 files of {0,choice,1#a}.');
    // A choice selects on the number, not on its digits as the reader's language groups them.
    expect(say('de', 5000, 'x')).toBe('x: 5.000 Dateien verwerfen.');
  });

  it('leaves ordinary substitutions to renderMessage', () => {
    expect(expandChoices('Wrote {0} to {1}.', [3, 'x'])).toBe('Wrote {0} to {1}.');
  });
});

/**
 * The manifest bundle — UT-A11Y-020.
 *
 * @covers REQ-A11Y-020
 *
 * VS Code resolves `%key%` against `package.nls.json` silently: an unresolved key renders
 * as the literal `%key%` in the command palette, and an un-keyed string simply never
 * translates. Neither fails a build and neither is visible while you are reading English,
 * so both directions are asserted here.
 */
describe('UT-A11Y-020 — the manifest goes through package.nls.json', () => {
  const manifest = (contributes) => ({ displayName: '%extension.displayName%', contributes });
  const base = { 'extension.displayName': 'GongJuBao' };

  it('accepts a manifest whose fields are all keys the bundle defines', () => {
    expect(checkManifestL10n({
      manifest: manifest({ commands: [{ command: 'x.y', title: '%command.x.y.title%' }] }),
      nls: { ...base, 'command.x.y.title': 'Do the thing' },
    })).toEqual([]);
  });

  it('rejects a literal left in the manifest', () => {
    const [problem] = checkManifestL10n({
      manifest: manifest({ commands: [{ command: 'x.y', title: 'Do the thing' }] }),
      nls: base,
    });
    expect(problem).toContain('commands[x.y].title is a literal');
  });

  it('reaches a view\'s welcome text, which was an English literal until DP2', () => {
    const [problem] = checkManifestL10n({
      manifest: manifest({ viewsWelcome: [{ view: 'x.view', contents: 'Nothing here.' }] }),
      nls: base,
    });
    expect(problem).toContain('viewsWelcome[0:x.view].contents is a literal');
  });

  it('rejects a key the bundle does not define', () => {
    const [problem] = checkManifestL10n({
      manifest: manifest({ commands: [{ command: 'x.y', title: '%missing%' }] }),
      nls: base,
    });
    expect(problem).toContain('package.nls.json does not define');
  });

  it('rejects a key the manifest never references, so the bundle cannot rot', () => {
    const [problem] = checkManifestL10n({
      manifest: manifest({}),
      nls: { ...base, 'command.gone.title': 'Removed last year' },
    });
    expect(problem).toContain('the manifest never references');
  });

  it('rejects an empty translation, which renders as nothing at all', () => {
    const [problem] = checkManifestL10n({
      manifest: manifest({ commands: [{ command: 'x.y', title: '%command.x.y.title%' }] }),
      nls: { ...base, 'command.x.y.title': '   ' },
    });
    expect(problem).toContain('renders as nothing');
  });

  it('fails a manifest it found no fields in, rather than passing over nothing', () => {
    const [problem] = checkManifestL10n({ manifest: { contributes: {} }, nls: {} });
    expect(problem).toContain('nothing was checked');
  });

  it('reaches settings, containers, views and contributed colours', () => {
    const problems = checkManifestL10n({
      manifest: manifest({
        configuration: { properties: { 'a.b': { markdownDescription: 'literal' } } },
        viewsContainers: { activitybar: [{ id: 'c', title: 'literal' }], panel: [{ id: 'p', title: 'literal' }] },
        views: { c: [{ id: 'v', name: 'literal' }] },
        colors: [{ id: 'col', description: 'literal' }],
      }),
      nls: base,
    });
    expect(problems.map((problem) => problem.split('  ')[1].split(' is')[0])).toEqual([
      'configuration.a.b.markdownDescription',
      'viewsContainers[c].title',
      // A panel container's title is a user-visible string too; the scanner used to walk
      // `activitybar` alone and would have missed it.
      'viewsContainers[p].title',
      'views[v].name',
      'colors[col].description',
    ]);
  });
});

/**
 * Prose assembled in the pure layer — UT-A11Y-020.
 *
 * @covers REQ-A11Y-020
 *
 * The rule that stops `${n} conflict${n === 1 ? '' : 's'}` coming back. It is a heuristic —
 * "two English-looking words in the literal chunks" — so both directions matter more than
 * usual: too eager and it fires on every git argument built by interpolation, too shy and
 * it lets a sentence through.
 */
describe('UT-A11Y-020 — the pure layer does not assemble prose', () => {
  const found = (text) => checkCoreProse({ file: 'src/core/sample.ts', text });

  it('rejects a sentence built from fragments', () => {
    expect(found('const m = `Branch ${name} already exists`;')).toHaveLength(1);
  });

  it('rejects a concatenated plural, which is the shape the rule exists for', () => {
    expect(found("const m = `${n} conflict${n === 1 ? '' : 's'} remaining`;")).toHaveLength(1);
  });

  it('does not fire on a ref built by interpolation', () => {
    // REQ-A11Y-022: this is protocol, not text, and translating it would be the bug.
    expect(found('const ref = `refs/heads/${branch}`;')).toEqual([]);
    expect(found('const spec = `${remote}/${branch}`;')).toEqual([]);
  });

  it('does not fire on a git argument or a path', () => {
    expect(found('const arg = `--pretty=${format}`;')).toEqual([]);
    expect(found('const p = `${root}/${path}`;')).toEqual([]);
  });

  it('accepts a Message, which is what the fragments become', () => {
    expect(found("const m = message('Branch {0} already exists', name);")).toEqual([]);
  });

  it('takes an exemption by line, and only by line', () => {
    const text = 'const a = `Branch ${name} already exists`;\nconst b = `Tag ${name} already exists`;\n';
    expect(found(text)).toHaveLength(2);
    const exempt = (_file, line) => (line === 1 ? 'the trailer git itself writes' : undefined);
    // The second literal keeps its problem: an exemption covers the line it names and
    // nothing else, so a literal added later cannot inherit one.
    const remaining = checkCoreProse({ file: 'src/core/sample.ts', text, exempt });
    expect(remaining).toHaveLength(1);
    expect(remaining[0].line).toBe(2);
  });

  it('names the literal, so the fix needs no searching', () => {
    const [problem] = found('const m = `Branch ${name} already exists`;');
    expect(problem.message).toContain('Branch ${name} already exists');
    expect(problem.message).toContain('return a Message');
  });
});

/**
 * Rendering a message — UT-A11Y-020, UT-A11Y-021.
 *
 * @covers REQ-A11Y-020, REQ-A11Y-021
 *
 * `src/l10n.ts` is three lines because all of this is pure, which is the point: the text a
 * user reads is decided here, where it can be asserted, rather than inside an adapter that
 * needs a VS Code host to run.
 */
describe('UT-A11Y-020 — a Message becomes text', () => {
  const en = (value) => renderMessage(value, (pattern) => pattern, 'en');

  it('substitutes positional arguments', () => {
    expect(en(message('Branch {0} already exists', 'main'))).toBe('Branch main already exists');
  });

  it('translates the pattern, not the finished sentence', () => {
    // The pattern is the translation key. Substituting first would mean looking a string up
    // with its arguments already spliced in, which no bundle contains — so the lookup must
    // see `{0}`, and this asserts the order rather than trusting it.
    const seen = [];
    renderMessage(message('Branch {0} already exists', 'main'), (pattern) => {
      seen.push(pattern);
      return pattern;
    }, 'en');
    expect(seen).toEqual(['Branch {0} already exists']);
  });

  it('renders a list the way the language does, not with a hardcoded comma', () => {
    expect(en(message('Staged: {0}.', ['a', 'b', 'c']))).toBe('Staged: a, b, and c.');
    // Spanish joins with "y" and drops the serial comma. Hardcoding ", " here would be
    // wrong in most languages and is the reason the list arrives as an array.
    expect(renderMessage(message('Staged: {0}.', ['a', 'b', 'c']), (p) => p, 'es'))
      .toBe('Staged: a, b y c.');
  });

  it('renders a message nested inside another', () => {
    const reason = message('is a reserved device name');
    expect(en(message('{0} — {1}', 'CON.ts', reason))).toBe('CON.ts — is a reserved device name');
  });

  it('renders a list of messages, translating each', () => {
    const items = [message('{0} is too large', 'a.bin'), message('{0} is too large', 'b.bin')];
    expect(en(message('Problems: {0}.', items))).toBe('Problems: a.bin is too large and b.bin is too large.');
  });

  it('groups a number the way the language does, and still counts on the raw value', () => {
    // `toLocaleString('en')` used to be called in the pure layer, which hardcoded English
    // grouping into a message a French reader would read as five.
    expect(en(message('{0} revisions', 5_000))).toBe('5,000 revisions');
    expect(renderMessage(message('{0} revisions', 5_000), (p) => p, 'fr'))
      .toBe('5\u202f000 revisions');
    // The choice form selects on the number before it is grouped: `Number('5,000')` is NaN,
    // and a NaN count silently takes the first alternative — "5,000 file".
    expect(en(message('{0} {0,choice,1#file|2#files}', 5_000))).toBe('5,000 files');
  });

  it('expands a choice form against the argument it names', () => {
    expect(en(message('{0} {0,choice,1#file|2#files}', 1))).toBe('1 file');
    expect(en(message('{0} {0,choice,1#file|2#files}', 4))).toBe('4 files');
  });

  it('leaves a placeholder alone when nothing was passed for it', () => {
    // Better a visible `{1}` than a silent empty string: it can only happen when the call
    // site and the pattern disagree, which is a bug to see rather than to swallow.
    expect(en(message('{0} then {1}', 'a'))).toBe('a then {1}');
  });
});

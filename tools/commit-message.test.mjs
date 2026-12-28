/**
 * The commit message — UT-CMT-041, UT-CMT-042, UT-CMT-044, UT-CMT-045, UT-CMT-047.
 *
 * @covers REQ-CMT-040, REQ-CMT-041, REQ-CMT-042, REQ-CMT-044, REQ-CMT-045, REQ-CMT-046, REQ-CMT-047
 */

import { describe, it, expect } from 'vitest';
import {
  stripComments, toggledSignOff, withoutSignOffs, removeSignOff, hasSignOff,
  signOffTrailer, adviseMessage, subjectOf, DEFAULT_SUBJECT_LENGTH, IDENT_ARGS, parseIdent, CLEANUP_ARGS,
} from '../src/core/commit/message.ts';
import {
  NOT_AMENDING, enableAmend, disableAmend, messageFor, commitArgsFor,
  amendWarning, isProtected, pushedProbeArgs,
} from '../src/core/commit/amend.ts';
import { render } from './render.mjs';
import { signingStatus, SIGNING_KEYS } from '../src/core/commit/signing.ts';
import { oid } from './records.mjs';
import { historyArgs, parseHistory, dedupe, rememberTyped, stepTyped, TYPED_LIMIT } from '../src/core/commit/history.ts';
import { TEMPLATE_QUERY, parseScopedValue, templateSource, templateQueryFailure, TEMPLATE_UNSUPPORTED } from '../src/core/commit/template.ts';

const me = { name: 'Alice Reyes', email: 'alice@example.com' };

/** @covers REQ-CMT-041 */
describe('UT-CMT-041 — commit.template', () => {
  const template = [
    'Subject here',
    '',
    '# Please enter the commit message for your changes.',
    '# Lines starting with # will be ignored.',
    'Body line',
    '',
  ].join('\n');

  it('tells the repository\'s template from the user\'s by scope, not by origin path', () => {
    // Measured on git 2.56: the local origin is printed relative to the working tree, so the
    // old check against the absolute git directory never matched and a repository's
    // `commit.template` was honoured as the user's.
    expect(TEMPLATE_QUERY).toEqual(['config', '--type=path', '--show-scope', '--show-origin', '--get', 'commit.template']);
    expect(parseScopedValue('local\tfile:.git/config\t../x\n')).toEqual({ scope: 'local', value: '../x' });
    expect(parseScopedValue('global\tfile:/home/me/.gitconfig\t~/.gitmessage\n')).toEqual({ scope: 'global', value: '~/.gitmessage' });
    expect(parseScopedValue('')).toBeNull();
    expect(parseScopedValue('local\tfile:.git/config\t\n')).toBeNull();

    expect(templateSource('global', '/home/me/.gitmessage')).toEqual({ kind: 'user', path: '/home/me/.gitmessage' });
    expect(templateSource('system', 'C:/Users/me/.gitmessage')).toEqual({ kind: 'user', path: 'C:/Users/me/.gitmessage' });
    // Relative: the file is the repository's, whoever set the path, so the adapter checks its links.
    expect(templateSource('global', '.gitmessage')).toEqual({ kind: 'repository', relative: '.gitmessage' });
    expect(templateSource('global', '../outside.txt')).toEqual({ kind: 'refused' });
    expect(templateSource('local', '.gitmessage')).toEqual({ kind: 'repository', relative: '.gitmessage' });
    expect(templateSource('local', './docs/template.txt')).toEqual({ kind: 'repository', relative: 'docs/template.txt' });
    for (const [scope, value] of [
      ['local', '../outside.txt'], ['local', '/home/me/.aws/credentials'], ['local', 'docs/../../x'],
      ['local', '.git/config'], ['worktree', '../x'], ['command', '/etc/passwd'], ['included', '../x'],
      ['local', 'C:\\Users\\me\\secret'],
    ]) {
      expect(templateSource(scope, value), `${scope} ${value}`).toEqual({ kind: 'refused' });
    }
  });

  it('says why no template was read on a git without --show-scope (REQ-CI-003)', () => {
    // git < 2.26 exits 129 naming the option; an unset key exits 1 and says nothing.
    expect(templateQueryFailure(1, '')).toBe('unset');
    expect(templateQueryFailure(129, "error: unknown option `show-scope'\n")).toBe('unsupported');
    expect(templateQueryFailure(null, "error: unknown option `show-scope'")).toBe('unsupported');
    expect(TEMPLATE_UNSUPPORTED).toMatch(/2\.26/);
  });

  it('strips the comment lines git would strip itself', () => {
    expect(stripComments(template)).toBe('Subject here\n\nBody line');
  });

  it('honours a different core.commentChar', () => {
    expect(stripComments('Subject\n; a note', ';')).toBe('Subject');
  });

  it('collapses trailing blank lines', () => {
    expect(stripComments('Subject\n\n\n')).toBe('Subject');
  });

  it('reports a template with nothing typed into it as empty', () => {
    // What the commit's empty-message guard sees: the message with its comments stripped.
    expect(stripComments('# only comments\n#\n').trim()).toBe('');
    expect(stripComments('# comment\nreal subject').trim()).toBe('real subject');
  });

  it('keeps a # that is not at the start of a line', () => {
    expect(stripComments('Fix #42')).toBe('Fix #42');
  });
});

/** @covers REQ-CMT-044 */
describe('UT-CMT-044 — sign-off', () => {
  const signed = 'Subject\n\nSigned-off-by: Alice Reyes <alice@example.com>';

  it('ticks the box without touching the text: git adds the trailer at commit time', () => {
    expect(toggledSignOff(false, 'Subject', me)).toEqual({ signOff: true, message: 'Subject' });
    expect(toggledSignOff(false, '', me)).toEqual({ signOff: true, message: '' });
  });

  it('unticks it, taking out a trailer the user typed and nothing else', () => {
    expect(toggledSignOff(true, 'Subject', me)).toEqual({ signOff: false, message: 'Subject' });
    expect(toggledSignOff(true, signed, me)).toEqual({ signOff: false, message: 'Subject' });
  });

  it('does not grow the text however many times it is toggled', () => {
    let state = { signOff: false, message: 'Subject' };
    for (let round = 0; round < 4; round += 1) state = toggledSignOff(state.signOff, state.message, me);
    expect(state).toEqual({ signOff: false, message: 'Subject' });
  });

  it('takes every Signed-off-by line out of a message that comes in, under any name and in any case', () => {
    expect(withoutSignOffs(signed)).toBe('Subject');
    expect(withoutSignOffs(`Subject\n\nCo-authored-by: Bo <bo@example.com>\n${signOffTrailer(me)}\n`))
      .toBe('Subject\n\nCo-authored-by: Bo <bo@example.com>\n');
    expect(withoutSignOffs(`Subject\n\n${signOffTrailer(me)}\nReviewed-by: Bo <bo@example.com>`)).toBe('Subject\n\nReviewed-by: Bo <bo@example.com>');
    expect(withoutSignOffs('Subject\n\nSigned-off-by: Robert Meier <robert@example.com>')).toBe('Subject');
    expect(withoutSignOffs('Subject\n\nsigned-off-by: Bo <bo@example.com>\nSIGNED-OFF-BY : Al <al@example.com>')).toBe('Subject');
  });

  /**
   * Only git's trailer block. Each message's `git interpret-trailers
   * --parse --no-divider` output (git commit ignores the divider) was captured with git 2.56.0 (HOME and system config empty) and is the comment beside it; the
   * Signed-off-by lines it lists, and only those, go.
   */
  it('takes Signed-off-by lines out of git\'s trailer block only, never out of the body', () => {
    const cases = [
      // parse: "Change-Id: I1" (the Signed-off-by line is inside a paragraph)
      ['paragraph', 'Subject\n\nTo sign off, end the message with a line like\nSigned-off-by: Your Name <you@example.com>\nand git checks it.\n\nChange-Id: I1\n', null],
      // parse: nothing (an indented example)
      ['codeblock', 'Subject\n\nExample:\n\n    $ git commit -s\n    Signed-off-by: Example <e@x>\n\nMore text.\n', null],
      // parse: nothing (a fenced block)
      ['fenced', 'Subject\n\n```\nSigned-off-by: In Fence <f@x>\n```\n\nEnd.\n', null],
      // parse: nothing (a paragraph with text after it)
      ['middle-para', 'Subject\n\nSigned-off-by: Early <e@x>\n\nMore text after.\n', null],
      // parse: "Signed-off-by: Alice", "Acked-by: Bob", "Signed-off-by: t"
      ['chain', 'Subject\n\nBody.\n\nSigned-off-by: Alice <a@x>\nAcked-by: Bob <b@x>\nSigned-off-by: t <t@t>\n', 'Subject\n\nBody.\n\nAcked-by: Bob <b@x>\n'],
      // parse: "Signed-off-by: t", "Change-Id: I2" (the Co-authored-by paragraph above is body)
      ['blank-sep', 'Subject\n\nBody.\n\nCo-authored-by: A <a@x>\n\nSigned-off-by: t <t@t>\nChange-Id: I2\n', 'Subject\n\nBody.\n\nCo-authored-by: A <a@x>\n\nChange-Id: I2\n'],
      // parse: "Signed-off-by: Al <a@x> continued here", "Acked-by: Bo" (the indented line is a continuation)
      ['continuation', 'Subject\n\nBody.\n\nSigned-off-by: Al <a@x>\n  continued here\nAcked-by: Bo <b@x>\n', 'Subject\n\nBody.\n\nAcked-by: Bo <b@x>\n'],
      // parse: "Signed-off-by: t" (git's own prefix, a third of the lines are trailers)
      ['a quarter', 'Subject\n\nBody.\n\nsome words here\nmore words\nSigned-off-by: t <t@t>\n', 'Subject\n\nBody.\n\nsome words here\nmore words\n'],
      // parse: nothing (one trailer among five lines: under a quarter)
      ['under a quarter', 'Subject\n\nBody.\n\none\ntwo\nthree\nfour\nSigned-off-by: t <t@t>\n', null],
      // parse --no-divider: "Signed-off-by: t" (`---` is an ordinary line; the indented line after it stays)
      ['divider', 'Subject\n\nBody.\n\nSigned-off-by: t <t@t>\n---\n a.txt | 1 +\n', 'Subject\n\nBody.\n\n---\n a.txt | 1 +\n'],
      // parse --no-divider: "Signed-off-by: t", "Signed-off-by: Below" (NB1: git commit reads below `---`)
      ['adv-divider', 'Subject\n\nBody.\n\nSigned-off-by: t <t@t>\n---\nNotes below the divider.\nSigned-off-by: Below <b@x>\n',
        'Subject\n\nBody.\n\n---\nNotes below the divider.\n'],
      // parse --no-divider: "Signed-off-by: Below"
      ['adv-divider-only-below', 'Subject\n\nBody.\n---\nSigned-off-by: Below <b@x>\n', 'Subject\n\nBody.\n---\n'],
      // parse: nothing (the title is never a trailer block)
      ['subject-only', 'Signed-off-by: t <t@t>\n', null],
      // parse: "signed-off-by: t", "SIGNED-OFF-BY: Other", "Co-authored-by: A"
      ['oddkey', 'Subject\n\nBody.\n\nsigned-off-by : t <t@t>\nSIGNED-OFF-BY: Other <o@x>\nCo-authored-by: A <a@x>\n', 'Subject\n\nBody.\n\nCo-authored-by: A <a@x>\n'],
      // parse: "Co-authored-by: A", "Signed-off-by: t"
      ['crlf', 'Subject\r\n\r\nBody.\r\n\r\nCo-authored-by: A <a@x>\r\nSigned-off-by: t <t@t>\r\n', 'Subject\r\n\r\nBody.\r\n\r\nCo-authored-by: A <a@x>\r\n'],
    ];
    for (const [name, message, expected] of cases) expect(withoutSignOffs(message), name).toBe(expected ?? message);
  });

  it('leaves a message without a sign-off line exactly as it is (the control)', () => {
    expect(withoutSignOffs('Subject\n\nBody mentions Signed-off-by: in a sentence\n')).toBe('Subject\n\nBody mentions Signed-off-by: in a sentence\n');
    expect(withoutSignOffs('Subject\n')).toBe('Subject\n');
  });

  it('recognises a trailer that is already there, and removes it', () => {
    expect(hasSignOff(signed, me)).toBe(true);
    expect(hasSignOff('Subject', me)).toBe(false);
    expect(removeSignOff(signed, me)).toBe('Subject');
  });
});

/** @covers REQ-CMT-042 */
describe('UT-CMT-042 — subject and body guidance', () => {
  it('flags a subject over the configured length', () => {
    expect(adviseMessage('x'.repeat(73)).subjectTooLong).toBe(true);
    expect(adviseMessage('x'.repeat(72)).subjectTooLong).toBe(false);
    expect(DEFAULT_SUBJECT_LENGTH).toBe(72);
  });

  it('honours a configured length', () => {
    expect(adviseMessage('x'.repeat(60), 50).subjectTooLong).toBe(true);
  });

  it('flags a body with no blank line after the subject', () => {
    expect(adviseMessage('Subject\nBody').missingBlankLine).toBe(true);
    expect(adviseMessage('Subject\n\nBody').missingBlankLine).toBe(false);
    expect(adviseMessage('Subject').missingBlankLine).toBe(false);
  });

  it('measures the message git will receive, not the template', () => {
    expect(adviseMessage('# a very long comment line that exceeds the limit by some margin indeed yes\nShort')
      .subjectTooLong).toBe(false);
  });

  it('reports the subject a commit will carry', () => {
    expect(subjectOf('# comment\nReal subject\n\nBody')).toBe('Real subject');
  });
});

/** @covers REQ-CMT-045 */
describe('UT-CMT-045 — amend mode', () => {
  it('restores the typed message when amend is switched off', () => {
    // The acceptance criterion, literally: type, enable, disable, get it back.
    const typed = 'Work in progress';
    const state = enableAmend(typed, 'HEAD subject');
    expect(state.enabled).toBe(true);
    expect(messageFor(state, '')).toBe('HEAD subject');

    const { state: off, message } = disableAmend(state);
    expect(off).toEqual(NOT_AMENDING);
    expect(message).toBe(typed);
  });

  it('keeps an edit made while amending, rather than reverting to HEAD', () => {
    const state = enableAmend('draft', 'HEAD subject');
    expect(messageFor(state, 'edited while amending')).toBe('edited while amending');
  });

  it('adds --amend to the commit invocation, and only that', () => {
    expect(commitArgsFor(NOT_AMENDING, ['commit', '-m', 'x'])).toEqual(['commit', '-m', 'x']);
    expect(commitArgsFor(enableAmend('', ''), ['commit', '-m', 'x'])).toEqual(['commit', '-m', 'x', '--amend']);
  });
});

/** @covers REQ-CMT-046 */
describe('UT-CMT-046 — amending a published commit warns', () => {
  it('says nothing for an unpushed commit on an ordinary branch', () => {
    expect(amendWarning({ branch: 'feature/x', protectedBranch: false, pushed: false, upstream: null })).toBeNull();
  });

  it('names the branch when it is protected', () => {
    const warning = render(amendWarning({ branch: 'main', protectedBranch: true, pushed: false, upstream: null }));
    expect(warning).toContain('main');
    expect(warning).toContain('protected branch');
    expect(warning).toContain('force push');
  });

  it('warns when the commit has been pushed, naming the upstream', () => {
    const warning = render(amendWarning({ branch: 'feature/x', protectedBranch: false, pushed: true, upstream: 'origin/feature/x' }));
    expect(warning).toContain('origin/feature/x');
  });

  it('gives both reasons when both apply', () => {
    // Two reasons joined by the adapter, not by the pure layer: `Intl.ListFormat` is what
    // decides how a list reads, and it differs by language.
    const warning = render(amendWarning({ branch: 'main', protectedBranch: true, pushed: true, upstream: 'origin/main' }));
    expect(warning).toContain('protected branch');
    expect(warning).toContain('origin/main');
    expect(warning).toContain('and');
  });

  it('matches protected-branch globs', () => {
    const patterns = ['main', 'master', 'release/*'];
    expect(isProtected('main', patterns)).toBe(true);
    expect(isProtected('release/2026.1', patterns)).toBe(true);
    expect(isProtected('release/2026/hotfix', patterns)).toBe(false);
    expect(isProtected('feature/main', patterns)).toBe(false);
    expect(isProtected(null, patterns)).toBe(false);
    expect(isProtected('a+b', ['a+b', 'aab'])).toBe(true);
    expect(isProtected('x/release', ['*/rel*se', '*'])).toBe(true);
    expect(isProtected('x/release', ['*', '?/release', 'x/*/release'])).toBe(false);
  });

  it('reads a branch name one time for a pattern with many stars', () => {
    const pattern = `${'*a'.repeat(15)}*b`;
    expect(isProtected('a'.repeat(200), [pattern])).toBe(false);
    expect(isProtected(`${'a'.repeat(200)}b`, [pattern])).toBe(true);
  });

  it('asks git whether HEAD is an ancestor of the upstream', () => {
    expect(pushedProbeArgs()).toEqual(['merge-base', '--is-ancestor', 'HEAD', '@{upstream}']);
  });
});

/** @covers REQ-CMT-047 */
describe('UT-CMT-047 — signing status', () => {
  it('reports SSH signing without special-casing it', () => {
    // The acceptance criterion: gpg.format=ssh and commit.gpgsign=true.
    const status = signingStatus({ gpgsign: 'true', format: 'ssh', signingKey: '~/.ssh/id_ed25519.pub' });
    expect(status.enabled).toBe(true);
    expect(status.format).toBe('ssh');
    expect(render(status.message)).toContain('SSH');
    expect(render(status.message)).toContain('~/.ssh/id_ed25519.pub');
  });

  it('reports GPG signing in the verified phrasing', () => {
    expect(render(signingStatus({ gpgsign: 'true', format: 'openpgp', signingKey: 'ABC123' }).message))
      .toBe('Commits are signed with GPG key: ABC123');
  });

  it('defaults to openpgp when no format is set', () => {
    expect(signingStatus({ gpgsign: 'true', format: null, signingKey: null }).format).toBe('openpgp');
  });

  it('says signing is not configured when it is off', () => {
    const status = signingStatus({ gpgsign: 'false', format: null, signingKey: null });
    expect(status.enabled).toBe(false);
    expect(render(status.message)).toContain('not configured');
    expect(status.setting).toBe('commit.gpgsign');
  });

  it('points at the key setting once signing is on', () => {
    expect(signingStatus({ gpgsign: 'true', format: 'ssh', signingKey: null }).setting).toBe('user.signingkey');
  });

  it('reads only git-owned keys, never a shadow setting', () => {
    expect([...SIGNING_KEYS]).toEqual(['commit.gpgsign', 'gpg.format', 'user.signingkey']);
  });
});

/** @covers REQ-CMT-040 */
describe('UT-CMT-040 — message history', () => {
  it('asks git for hash, subject and full body', () => {
    expect(historyArgs(5)).toEqual(['log', '--max-count=5', '-z', '--format=%H%x00%s%x00%B']);
  });

  it('parses records into past messages, keeping the body', () => {
    const parsed = parseHistory([oid('abc'), 'Subject one', 'Subject one\n\nBody one\n', oid('def'), 'Subject two', 'Subject two\n']);
    expect(parsed).toEqual([
      { hash: oid('abc'), subject: 'Subject one', body: 'Subject one\n\nBody one' },
      { hash: oid('def'), subject: 'Subject two', body: 'Subject two' },
    ]);
  });

  it('keeps a body containing blank lines intact', () => {
    const [message] = parseHistory([oid('abc'), 'S', 'S\n\nline one\n\nline two\n']);
    expect(message.body).toBe('S\n\nline one\n\nline two');
  });

  it('drops repeated messages, keeping the most recent', () => {
    const messages = parseHistory([oid('a'), 'S', 'S\n', oid('b'), 'S', 'S\n', oid('c'), 'T', 'T\n']);
    expect(dedupe(messages).map((m) => m.hash)).toEqual([oid('a'), oid('c')]);
  });

  it('ignores an empty trailing record', () => {
    expect(parseHistory([oid('abc'), 'S', 'S\n', ''])).toHaveLength(1);
    // A message can have a very long run of empty lines: it is read one time.
    const body = `S${'\n'.repeat(200_000)}x`;
    expect(parseHistory([oid('abc'), 'S', `${body}\n\n`])[0].body === body).toBe(true);
  });

  it('leaves out what is no commit and what was cut short, and keeps the message of each other commit its own', () => {
    expect(parseHistory([oid('a'), 'S', 'S\n', 'no id', 'x', 'x', oid('c'), 'T\x1f', 'T\x1f\n', oid('d'), 'cut']))
      .toEqual([{ hash: oid('a'), subject: 'S', body: 'S' }, { hash: oid('c'), subject: 'T\x1f', body: 'T\x1f' }]);
  });

  it('keeps the messages typed in the box, newest first, each once', () => {
    let typed = rememberTyped([], 'first try');
    typed = rememberTyped(typed, 'second\n\nbody');
    typed = rememberTyped(typed, '  first try \n');
    expect(typed).toEqual(['first try', 'second\n\nbody']);
    expect(rememberTyped(typed, '   ')).toBe(typed);
    const many = Array.from({ length: TYPED_LIMIT + 5 }, (_, i) => `m${i}`).reduce(rememberTyped, []);
    expect(many).toHaveLength(TYPED_LIMIT);
    expect(many[0]).toBe(`m${TYPED_LIMIT + 4}`);
  });

  it('steps through them with Up and Down, Down past the newest back to the draft', () => {
    // -1 is the draft being typed; 0 the newest message typed before.
    expect(stepTyped(2, -1, 'older')).toBe(0);
    expect(stepTyped(2, 0, 'older')).toBe(1);
    expect(stepTyped(2, 1, 'older')).toBe(1);
    expect(stepTyped(2, 1, 'newer')).toBe(0);
    expect(stepTyped(2, 0, 'newer')).toBe(-1);
    expect(stepTyped(2, -1, 'newer')).toBe(-1);
    expect(stepTyped(0, -1, 'older')).toBe(-1);
  });
});

describe('UT-CMT-044 — the effective identity, not just the config', () => {
  it('asks git to resolve it', () => {
    expect([...IDENT_ARGS]).toEqual(['var', 'GIT_AUTHOR_IDENT']);
  });

  it('parses the form git var returns', () => {
    // Config alone is not enough: git also honours GIT_AUTHOR_NAME and friends, and a
    // repository configured that way would otherwise sign off with nothing.
    expect(parseIdent('Alice Reyes <alice@example.com> 1700000000 +0000'))
      .toEqual({ name: 'Alice Reyes', email: 'alice@example.com' });
  });

  it('copes with a name containing spaces and punctuation', () => {
    expect(parseIdent("Bo O'Neill-Smith <bo@example.com> 1700000000 +0100").name).toBe("Bo O'Neill-Smith");
  });

  it('reads a name with a very long run of spaces one time', () => {
    const name = `a${' '.repeat(200_000)}b`;
    expect(parseIdent(`${name} <a@example.com> 1700000000 +0000`)).toEqual({ name, email: 'a@example.com' });
  });

  it('returns null for output it cannot read', () => {
    expect(parseIdent('a <b')).toBeNull();
    expect(parseIdent('')).toBeNull();
    expect(parseIdent('nonsense')).toBeNull();
    // An identity with neither a name nor an email would sign off as nobody: none.
    expect(parseIdent('<> 1700000000 +0000')).toBeNull();
  });
});

describe('UT-CMT-041 — git must be told to strip, as well', () => {
  it('asks for --cleanup=strip', () => {
    // Verified against git 2.55: `git commit -F -` defaults to `whitespace` cleanup,
    // which keeps comment lines. A template's guidance would be committed verbatim.
    expect([...CLEANUP_ARGS]).toEqual(['--cleanup=strip']);
  });

  it('agrees with what git produces under that mode', () => {
    // git --cleanup=strip on the same template gave exactly this.
    const template = 'Subject line here\n\n# Please enter the commit message.\n# Lines starting with # are ignored.\nBody kept';
    expect(stripComments(template)).toBe('Subject line here\n\nBody kept');
  });
});

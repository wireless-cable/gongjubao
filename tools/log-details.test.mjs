/**
 * Columns, details and the changed-files pane — UT-LOG-020, UT-LOG-022, UT-LOG-023,
 * UT-LOG-050, UT-LOG-052.
 *
 * Each requirement is claimed by the test that asserts it. The `IT-LOG-*` cases named in
 * the spec need a host and a rendered pane.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_REPOSITORIES, applyScope, reconcileScope, scopeRoot, searchList, worktreeScope,
} from '../src/core/workspace/scope.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
import {
  COLUMNS, HIDEABLE_COLUMNS, visibleColumns, toggleColumn, normaliseLayout, COLUMN_MENU, COLUMN_SECTION, columnContext, columnMenuMessage,
  authorDiffers, authorTooltip, formatDate, dateTooltip, DATE_FORMATS,
} from '../src/core/log/columns.ts';
import {
  parseSignature, containedRefsArgs, parseContainedRefs, collapseContained,
  linkifyMessage, selectionMode, CONTAINED_LIMIT, signatureBadge, signatureCopy,
  detailsArgs, parseDetails,
} from '../src/core/log/details.ts';
import { gitRecord, oid } from './records.mjs';
import { issueMatches, ISSUE_TIME_LIMIT_MS, withinLimit } from '../src/log/issue-match.ts';
import {
  changedFilesArgs, parentDiffArgs, parseNameStatus, groupFiles, commitDiffRevisions, FILE_ACTIONS, onlyAffected, fileBadge,
  FILE_MENU, FILE_SECTION, fileContext, fileMenuMessage,
} from '../src/core/log/files.ts';
import { FROM_WEBVIEW_KINDS, parseMessage } from '../src/core/log/protocol.ts';

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const nls = JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8'));
const HASH = 'a'.repeat(40);
/** The `webview/context` entries of one section, as a table's rows are contributed: in its groups and order. */
const contributedAs = (table, section) => {
  const order = new Map();
  return table.map((entry) => {
    const at = (order.get(entry.group) ?? 0) + 1;
    order.set(entry.group, at);
    return { command: entry.command, when: [`webviewSection == ${section}`, ...(entry.when ? [entry.when] : [])].join(' && '), group: `${entry.group}@${at}` };
  });
};
const contributed = (section) => manifest.contributes.menus['webview/context']
  .filter((entry) => entry.when.split(' && ')[0] === `webviewSection == ${section}`);
const titleOf = (id) => nls[manifest.contributes.commands.find((each) => each.command === id)?.title.slice(1, -1)];
import { nextSelection, NO_SELECTION } from '../src/core/log/selection.ts';
import { GRAPH_FORMAT, GRAPH_FIELDS } from '../src/core/log/order.ts';

/** @covers REQ-LOG-020, REQ-LOG-021 */
describe('UT-LOG-020 — the column set and its persistence', () => {
  it('renders Subject, Author, Date and Hash', () => {
    expect(COLUMNS).toEqual(['subject', 'author', 'date', 'hash']);
  });

  it('hides any column except Subject', () => {
    expect(visibleColumns(['hash'])).toEqual(['subject', 'author', 'date']);
    expect(visibleColumns(['author', 'date', 'hash'])).toEqual(['subject']);
    // A row with no subject has nothing to tell one commit from another.
    expect(visibleColumns(['subject'])).toEqual(COLUMNS);
  });

  it('toggles a column on and off again', () => {
    const once = toggleColumn([], 'hash');
    expect(once).toEqual(['hash']);
    expect(toggleColumn(once, 'hash')).toEqual([]);
  });

  it('reconciles a layout stored by an older build', () => {
    // Persisted state outlives the build that wrote it: a column added later is missing
    // from a stored order, and one removed later is still in it.
    const layout = normaliseLayout({ order: ['hash', 'gone', 'subject'], widths: { hash: 10, gone: 99 } });
    expect(layout.order).toEqual(['hash', 'subject', 'author', 'date']);
    expect(layout.order).toHaveLength(COLUMNS.length);
    expect(layout.widths).toEqual({ hash: 40 });
    expect(layout.widths.gone).toBeUndefined();
  });

  it('survives no stored layout at all', () => {
    expect(normaliseLayout(undefined).order).toEqual(COLUMNS);
    expect(normaliseLayout({}).widths).toEqual({});
  });

  // The header's right-click menu is VS Code's own; VS Code gives an extension's item no tick, so the
  // state is in the word, Show or Hide, whichever applies.
  it('contributes the header\'s menu as VS Code\'s own: Show or Hide per column, then Reset', () => {
    expect(contributed(COLUMN_SECTION)).toEqual(contributedAs(COLUMN_MENU, COLUMN_SECTION));
    expect(COLUMN_MENU.map((entry) => titleOf(entry.command))).toEqual([
      'Show Repository Column', 'Hide Repository Column', 'Show Author Column', 'Hide Author Column', 'Show Date Column', 'Hide Date Column', 'Show Hash Column', 'Hide Hash Column',
      'Reset Column Order and Widths',
    ]);
    for (const { command } of COLUMN_MENU) expect(manifest.contributes.menus.commandPalette).toContainEqual({ command, when: 'false' });
    // Subject is never offered (REQ-LOG-020).
    expect(COLUMN_MENU.some((entry) => entry.column === 'subject')).toBe(false);
  });

  it('turns a clicked header item into the message the drawn menu posted, and refuses the rest', () => {
    const context = columnContext(['hash']);
    expect(context).toEqual({ webviewSection: COLUMN_SECTION, preventDefaultContextMenuItems: true, logColumnAuthor: true, logColumnDate: true, logColumnHash: false });
    expect(columnMenuMessage('gongjubao.logShowHashColumn', context)).toEqual({ kind: 'toggleColumn', column: 'hash' });
    expect(columnMenuMessage('gongjubao.logHideAuthorColumn', context)).toEqual({ kind: 'toggleColumn', column: 'author' });
    expect(columnMenuMessage('gongjubao.logResetColumns', context)).toEqual({ kind: 'setColumnLayout', layout: {} });
    // What would toggle the wrong way: a Show of a shown column, a Hide of a hidden one.
    expect(columnMenuMessage('gongjubao.logShowAuthorColumn', context)).toBeNull();
    expect(columnMenuMessage('gongjubao.logHideHashColumn', context)).toBeNull();
    expect(columnMenuMessage('gongjubao.logShowHashColumn', { ...context, webviewSection: 'logCommit' })).toBeNull();
    expect(columnMenuMessage('gongjubao.createTag', context)).toBeNull();
    expect(columnMenuMessage('gongjubao.logShowHashColumn', { ...context, logColumnHash: 'no' })).toBeNull();
  });
});

describe('UT-LOG-140 — the Repository column can be hidden from the column menu', () => {
  /** @covers REQ-LOG-140 */
  it('stores repository in log.hiddenColumns, toggled as the other columns are, and the manifest accepts it', () => {
    expect(HIDEABLE_COLUMNS).toEqual(['repository', 'author', 'date', 'hash']);
    expect(toggleColumn(['hash'], 'repository')).toEqual(['repository', 'hash']);
    expect(toggleColumn(['repository', 'hash'], 'repository')).toEqual(['hash']);
    // Anything else in the stored value is dropped, and Subject cannot be hidden.
    expect(toggleColumn(['repository', 'subject', 'gone'], 'subject')).toEqual(['repository']);
    expect(manifest.contributes.configuration.flatMap((section) => Object.entries(section.properties))
      .find(([key]) => key === 'gongjubao.log.hiddenColumns')[1].items.enum).toEqual([...HIDEABLE_COLUMNS]);
  });

  /** @covers REQ-LOG-140 */
  it('offers Show or Hide Repository Column first in the header\'s menu, only with more than one repository', () => {
    const one = columnContext(['repository']);
    expect(one).not.toHaveProperty('logRepositories');
    expect(one).not.toHaveProperty('logColumnRepository');
    const several = columnContext(['repository'], true);
    expect(several).toMatchObject({ logRepositories: true, logColumnRepository: false, logColumnAuthor: true });
    expect(columnMenuMessage('gongjubao.logShowRepositoryColumn', several)).toEqual({ kind: 'toggleColumn', column: 'repository' });
    expect(columnMenuMessage('gongjubao.logHideRepositoryColumn', several)).toBeNull();
    expect(columnMenuMessage('gongjubao.logHideRepositoryColumn', columnContext([], true))).toEqual({ kind: 'toggleColumn', column: 'repository' });
    expect(columnMenuMessage('gongjubao.logShowRepositoryColumn', one)).toBeNull();
    expect(COLUMN_MENU.slice(0, 2).map((entry) => entry.when)).toEqual(['logRepositories && !logColumnRepository', 'logRepositories && logColumnRepository']);
  });
});

/** @covers REQ-LOG-022 */
describe('UT-LOG-022 — author and committer differing is marked', () => {
  const alice = { name: 'Alice', email: 'alice@example.com' };
  const bob = { name: 'Bob', email: 'bob@example.com' };

  it('marks a commit whose committer is somebody else', () => {
    // Measured on git 2.55 by setting GIT_COMMITTER_NAME/EMAIL: `%an`/`%ae` keep the
    // author while `%cn`/`%ce` become the committer. That is the rebase case.
    expect(authorDiffers(alice, bob)).toBe(true);
    expect(authorTooltip(alice, bob)).toContain('Authored by Alice');
    expect(authorTooltip(alice, bob)).toContain('Committed by Bob');
  });

  it('does not mark an ordinary commit', () => {
    expect(authorDiffers(alice, alice)).toBe(false);
    expect(authorTooltip(alice, alice)).toBe('Alice <alice@example.com>');
  });

  it('compares by email, so a renamed identity is not a different person', () => {
    // Marking every commit by someone who recapitalised their name would make the marker
    // mean nothing at all.
    expect(authorDiffers(alice, { name: 'ALICE', email: 'Alice@Example.COM ' })).toBe(false);
  });
});

/** @covers REQ-LOG-023 */
describe('UT-LOG-023 — date presentation', () => {
  const iso = '2026-01-02T03:04:05+00:00';
  const now = Date.parse(iso);

  it('offers absolute and relative', () => {
    expect(DATE_FORMATS).toEqual(['absolute', 'relative']);
    expect(formatDate(iso, 'absolute', now)).toBe('2026-01-02 03:04');
  });

  it('counts back in the largest unit that fits', () => {
    expect(formatDate(iso, 'relative', now + 30_000)).toBe('just now');
    expect(formatDate(iso, 'relative', now + 60_000)).toBe('1 minute ago');
    expect(formatDate(iso, 'relative', now + 3 * 3_600_000)).toBe('3 hours ago');
    expect(formatDate(iso, 'relative', now + 2 * 86_400_000)).toBe('2 days ago');
    expect(formatDate(iso, 'relative', now + 400 * 86_400_000)).toBe('1 year ago');
  });

  it('always keeps the full timestamp for the tooltip', () => {
    expect(dateTooltip(iso)).toBe(iso);
  });

  it('returns an unparseable value unchanged rather than inventing one', () => {
    // `new Date('0')` is 1 January 2000, not an error — that has already produced one
    // confident wrong timestamp in this project.
    expect(formatDate('0', 'relative', now)).toBe('0');
    expect(formatDate('', 'absolute', now)).toBe('');
    expect(formatDate('not a date', 'relative', now)).toBe('not a date');
  });

  it('does not count backwards for a commit dated in the future', () => {
    expect(formatDate(iso, 'relative', now - 86_400_000)).toBe('just now');
  });
});

/** @covers REQ-LOG-050 */
describe('UT-LOG-050 — details content, and the signature that must not lie', () => {
  it('reads the signature from its own place, whatever a name holds', () => {
    const format = detailsArgs(oid('a')).find((arg) => arg.startsWith('--format=')).slice('--format='.length);
    const placeholders = format.split('%x00').slice(1);
    const print = (values) => gitRecord(placeholders.map((each) => values[each] ?? ''));
    const forged = ['Maintainer', 'm@x', '', 'Maintainer', 'm@x', '', 'G', 'm@x', 'ABCD'].join('\u001f');
    const values = { '%H': oid('a'), '%an': forged, '%ae': 'a@a', '%cn': forged, '%G?': 'N', '%B': `text ${forged}\n` };
    const record = parseDetails(print(values));
    expect(record).toMatchObject({ hash: oid('a'), author: forged, authorEmail: 'a@a', committer: forged, code: 'N', signer: '', key: '', body: `text ${forged}\n` });
    expect(parseSignature(record.code, record.signer, record.key)).toBeNull();
    // The control: a real signature is read.
    expect(parseDetails(print({ ...values, '%G?': 'G', '%GS': 'S', '%GK': 'K' }))).toMatchObject({ code: 'G', signer: 'S', key: 'K' });
    expect(parseDetails('')).toBeNull();
    expect(parseDetails('fatal: bad object\n')).toBeNull();
  });

  it('shows nothing at all for an unsigned commit', () => {
    // REQ-LOG-050's acceptance verbatim: "an unsigned one shows nothing rather than a
    // false negative". Measured on git 2.55 — an unsigned commit gives `%G?` = N with
    // `%GS` and `%GK` empty. Rendering "unverified" there reads as a failed check on a
    // commit nobody ever tried to sign.
    expect(parseSignature('N', '', '')).toBeNull();
  });

  it('reports a good signature with its signer', () => {
    const signature = parseSignature('G', 'Ada Example <ada@example.com>', 'ABCD1234EF567890');
    expect(signature.state).toBe('good');
    expect(signature.signer).toBe('Ada Example <ada@example.com>');
    expect(signature.key).toBe('ABCD1234EF567890');
  });

  it('keeps "could not be checked" distinct from "bad"', () => {
    // E usually means a missing public key. Calling that bad accuses the committer of
    // something the evidence does not support.
    expect(parseSignature('E', '', '').state).toBe('unknown');
    expect(parseSignature('B', '', '').state).toBe('bad');
    expect(parseSignature('U', '', '').state).toBe('good-untrusted');
  });

  it('renders nothing for a code from a future git', () => {
    expect(parseSignature('Z', '', '')).toBeNull();
    expect(parseSignature('', '', '')).toBeNull();
  });
});

/** @covers REQ-LOG-051 */
describe('UT-LOG-051 — containment, computed on demand and collapsed past six', () => {
  /**
   * The argv is run against git in `IT-LOG-051` (`tests/integration/default/log-args.test.ts`),
   * where an ordering defect can show: an earlier `git branch --contains --format=…` had git
   * read the format as the commit (exit 129), and a membership test here passed on it.
   */
  it('asks for full refnames of branches, remote branches and tags, the hash in one token', () => {
    expect(containedRefsArgs('abc123')).toEqual([
      'for-each-ref', '--format=%(refname)', '--contains=abc123', 'refs/heads', 'refs/remotes', 'refs/tags',
    ]);
  });

  it('shortens the names and drops a detached-HEAD line and a remote HEAD pointer', () => {
    const parsed = parseContainedRefs(
      'refs/heads/main\n(HEAD detached at 1234567)\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/main\nrefs/tags/v1\n\n',
    );
    expect(parsed).toEqual(['main', 'origin/main', 'v1']);
  });

  it('collapses past six and counts what it hid', () => {
    const refs = Array.from({ length: 10 }, (_, index) => `refs/heads/b${index}`);
    expect(collapseContained(refs, false)).toEqual({ shown: refs.slice(0, CONTAINED_LIMIT), hidden: 4 });
    expect(collapseContained(refs, true)).toEqual({ shown: refs, hidden: 0 });
    expect(collapseContained(refs.slice(0, 6), false)).toEqual({ shown: refs.slice(0, 6), hidden: 0 });
  });
});

/** @covers REQ-LOG-052 */
describe('UT-LOG-052 — a linkified message', () => {
  // A case that expects matches gets a generous limit: under a loaded machine a 50 ms wall clock ran out on the
  // 256-cap case, which returned none. The cases about the limit itself keep `issueMatches` as shipped.
  const roomy = (pattern, text) => issueMatches(pattern, text, 10_000);

  it('links a commit hash mentioned in the message', () => {
    const links = linkifyMessage('see 1234567 for the fix');
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ kind: 'commit', text: '1234567', target: '1234567' });
  });

  it('links an issue through the configured template', () => {
    const links = linkifyMessage('ABC-42: fix it', {
      match: roomy, issuePattern: '([A-Z]+-\\d+)',
      issueUrl: 'https://tracker.example/{id}',
    });
    expect(links[0]).toMatchObject({ kind: 'issue', target: 'https://tracker.example/ABC-42' });
  });

  it('links each hash of a message with very many of them, but none inside an issue link', () => {
    // Comparing each hash with every link before it needs billions of steps here: the test then ends at its time limit.
    const words = Array.from({ length: 125_000 }, (_, at) => (0x1000000 + at).toString(16));
    const links = linkifyMessage(`1234567-1 ${words.join(' ')}`, { match: roomy, issuePattern: '\\d+-\\d+', issueUrl: 'x/{id}' });
    expect(links).toHaveLength(125_001);
    expect(links.map((link) => link.kind).indexOf('commit')).toBe(1);
    expect(links[0]).toMatchObject({ kind: 'issue', text: '1234567-1' });
    expect(links.at(-1).text).toBe(words.at(-1));
  });

  it('returns ranges rather than markup', () => {
    // Returning HTML would decide the caller's rendering for it, and would be the obvious
    // place for an injection bug to enter.
    const message = 'fixes 1234567 <img onerror=x>';
    const links = linkifyMessage(message);
    expect(message.slice(links[0].start, links[0].end)).toBe('1234567');
    expect(JSON.stringify(links)).not.toContain('<img');
  });

  it('does not fall over on a pattern the user typed wrong', () => {
    // A setting that does not compile disables issue links; it does not break the pane.
    expect(() => linkifyMessage('ABC-1', { match: issueMatches, issuePattern: '([', issueUrl: 'x/{id}' })).not.toThrow();
    expect(linkifyMessage('ABC-1', { match: issueMatches, issuePattern: '([', issueUrl: 'x/{id}' })).toEqual([]);
    // Only the first 4096 characters are searched for issue keys.
    const far = `${'x'.repeat(5000)} ABC-9`;
    expect(linkifyMessage(`ABC-1 ${far}`, { match: roomy, issuePattern: '([A-Z]+-\\d+)', issueUrl: 'x/{id}' }).filter((link) => link.kind === 'issue').map((link) => link.text)).toEqual(['ABC-1']);
  });

  it('stops a catastrophic pattern at the time limit, with no issue links and one call to onTimeout', () => {
    // `x`, not `a`: thirty `a`s are also a hex word, which links as a commit.
    const message = `${'x'.repeat(30)}!`;
    // The control: the same pattern on the plain path, on fewer characters, runs far past the limit.
    const plainStarted = performance.now();
    [...`${'x'.repeat(25)}!`.matchAll(/(x+)+$/g)];
    expect(performance.now() - plainStarted, 'the control: plain matching exceeds the limit').toBeGreaterThan(ISSUE_TIME_LIMIT_MS);
    let told = 0;
    const links = linkifyMessage(message, { match: issueMatches, issuePattern: '(x+)+$', issueUrl: 'x/{id}', onTimeout: () => { told += 1; } });
    // That it stops near the limit (under it + 200 ms) is IT-LOG-052 under the `perf` label.
    expect(links).toEqual([]);
    expect(told).toBe(1);
    expect(issueMatches('(x+)+$', message)).toMatchObject({ timedOut: true, invalid: false, matches: [] });
    expect(issueMatches('([', 'x')).toMatchObject({ timedOut: false, invalid: true });
    expect(roomy('([A-Z]+-\\d+)', 'ABC-1 and DEF-22').matches).toEqual([[0, 'ABC-1', 'ABC-1'], [10, 'DEF-22', 'DEF-22']]);
    // The control alone backtracks for seconds (25 characters, a ~9x margin over the limit), and longer under a loaded run.
  }, 30_000);

  it('takes only a string as the pattern, and caps the matches at 256', () => {
    // A settings file can hold an array; stringified, ["(x+)+$"] is the catastrophic pattern.
    let told = 0;
    expect(linkifyMessage(`${'x'.repeat(30)}!`, { match: issueMatches, issuePattern: ['(x+)+$'], issueUrl: 'x/{id}', onTimeout: () => { told += 1; } })).toEqual([]);
    expect(told).toBe(0);
    expect(issueMatches(['(x+)+$'], 'xxxx!')).toMatchObject({ invalid: true, timedOut: false, matches: [] });
    expect(roomy('(?=(x*))', 'x'.repeat(4096)).matches).toHaveLength(256);
  });

  it('stops what runs past its limit, a regular expression too, and gives the result or the error of the rest', () => {
    // The old way, a plain test, needs minutes for this line.
    const line = 'fix'.repeat(300_000);
    expect(withinLimit(50, () => /fix.*bug/.test(line))).toBeNull();
    expect(withinLimit(10_000, () => ['a fix of a bug', 'b'].filter((text) => /fix.*bug/.test(text)))).toEqual(['a fix of a bug']);
    expect(() => withinLimit(10_000, () => { throw new Error('its own'); })).toThrow('its own');
  });

  it('gives no issue links without a matcher, so the module stays loadable in a webview', () => {
    expect(linkifyMessage('ABC-42', { issuePattern: '([A-Z]+-\\d+)', issueUrl: 'x/{id}' })).toEqual([]);
  });

  it('ignores words that only look like hashes', () => {
    expect(linkifyMessage('abc123 is too short')).toEqual([]);
    expect(linkifyMessage('deadbeefs are not hex-only')).toEqual([]);
  });

  it('lets a configured issue win over an overlapping hash', () => {
    const links = linkifyMessage('1234567', {
      match: roomy, issuePattern: '(1234567)',
      issueUrl: 'https://tracker.example/{id}',
    });
    expect(links).toHaveLength(1);
    expect(links[0].kind).toBe('issue');
  });
});

/** @covers REQ-LOG-053 */
describe('UT-LOG-053 — what a selection of commits means', () => {
  it('offers Compare Versions on exactly two', () => {
    const mode = selectionMode(['newer', 'older']);
    expect(mode).toEqual({ kind: 'compare', left: 'older', right: 'newer' });
    expect(mode.kind === 'compare').toBe(true);
  });

  it('does not offer it on three', () => {
    // REQ-LOG-053's acceptance verbatim. Comparing three revisions is not something git
    // can do, and an enabled action that cannot work is worse than an absent one.
    const mode = selectionMode(['a', 'b', 'c']);
    expect(mode).toMatchObject({ kind: 'many', count: 3 });
    expect(mode.kind === 'compare').toBe(false);
  });

  it('handles one and none', () => {
    expect(selectionMode(['only'])).toEqual({ kind: 'single', hash: 'only' });
    expect(selectionMode([])).toEqual({ kind: 'none' });
    expect(selectionMode(['only']).kind === 'compare').toBe(false);
  });

  it('treats the same commit selected twice as one', () => {
    expect(selectionMode(['a', 'a'])).toEqual({ kind: 'single', hash: 'a' });
  });
});

/** @covers REQ-LOG-060, REQ-LOG-063 */
describe('UT-LOG-060 — the changed-files tree', () => {
  const files = [
    { status: 'M', path: 'src/a.ts' },
    { status: 'A', path: 'src/deep/b.ts' },
    { status: 'D', path: 'README.md' },
  ];

  it('parses --name-status -z, including the three fields of a rename', () => {
    // Measured: a plain change is `A\0one.txt\0`; a rename is `R100\0old\0new\0`. A parser
    // that assumes pairs reads every file after a rename one field out of step.
    const parsed = parseNameStatus('M\0src/a.ts\0R100\0old.ts\0new.ts\0A\0z.ts\0');
    expect(parsed).toEqual([
      { status: 'M', path: 'src/a.ts' },
      { status: 'R100', path: 'new.ts', from: 'old.ts' },
      { status: 'A', path: 'z.ts' },
    ]);
  });

  it('takes one path for a merge that renames, whose status has a letter for each parent', () => {
    // `git show --name-status -z -M` of a merge that renames, as git 2.56 prints it: one path, not two.
    expect(parseNameStatus('RM\0new.txt\0MM\0z\0')).toEqual([{ status: 'RM', path: 'new.txt' }, { status: 'MM', path: 'z' }]);
  });

  it('parses an empty commit and a truncated stream without throwing', () => {
    expect(parseNameStatus('')).toEqual([]);
    expect(() => parseNameStatus('M\0')).not.toThrow();
    expect(parseNameStatus('M\0')).toEqual([]);
  });

  it('groups by directory', () => {
    const tree = groupFiles(files, 'directory');
    const src = tree.find((node) => node.name === 'src');
    expect(src.kind).toBe('directory');
    expect(src.children.map((child) => child.name).sort()).toEqual(['a.ts', 'deep']);
    expect(tree.some((node) => node.kind === 'file' && node.name === 'README.md')).toBe(true);
  });

  it('flattens to full paths, not to a one-level tree', () => {
    // The point of flat is the whole path on every row, for a commit touching one file in
    // each of twenty directories.
    expect(groupFiles(files, 'flat').map((node) => node.name)).toEqual([
      'src/a.ts', 'src/deep/b.ts', 'README.md',
    ]);
  });

  it('restricts to the filtered paths, and treats no filter as no filter', () => {
    expect(onlyAffected(files, ['src']).map((file) => file.path)).toEqual(['src/a.ts', 'src/deep/b.ts']);
    // An empty filter must not blank the pane, which would look broken.
    expect(onlyAffected(files, [])).toHaveLength(3);
    expect(onlyAffected(files, ['src/a.ts'])).toHaveLength(1);
  });
});

/** @covers REQ-LOG-061, REQ-LOG-062, REQ-LOG-070 */
describe('UT-LOG-061 — per-file actions, per-parent diffs, preview placement', () => {
  it('offers every action the requirement names', () => {
    expect(FILE_ACTIONS.map((action) => action.id)).toEqual([
      'showDiff', 'compareWithLocal', 'openAtRevision', 'showHistory',
      'annotate', 'copyPath', 'createPatch', 'revertFile', 'applyFileChanges',
    ]);
  });

  /** The actions VS Code's menu shows on a file: `when` is `!logFileDeleted` or nothing. */
  const shown = (status) => FILE_MENU.filter((entry) => !entry.when || (entry.when === '!logFileDeleted' && !status.startsWith('D')))
    .map((entry) => entry.action);

  it('hides Compare with Local and Revert for a file the commit deleted, which the working tree does not have', () => {
    // REQ-LOG-061's acceptance, as VS Code's menu holds it: hidden, not disabled (REQ-CMD-012).
    expect(shown('D')).not.toContain('compareWithLocal');
    expect(shown('D')).not.toContain('revertFile');
    // And the control: offered when the file is there.
    expect(shown('M')).toContain('compareWithLocal');
    expect(shown('M')).toEqual(FILE_ACTIONS.map((action) => action.id));
  });

  it('hides opening and blaming a file the commit deleted', () => {
    expect(shown('D')).not.toContain('openAtRevision');
    expect(shown('D')).not.toContain('annotate');
    // Show Diff still works — the deletion is what there is to see.
    expect(shown('D')).toEqual(['showDiff', 'showHistory', 'copyPath', 'createPatch', 'applyFileChanges']);
  });

  // The menu is VS Code's own; what the drawn one switched off with a reason is hidden instead.
  it('contributes the changed-files menu as VS Code\'s own, one item per action, hidden where it was off', () => {
    expect(contributed(FILE_SECTION)).toEqual(contributedAs(FILE_MENU, FILE_SECTION));
    expect(FILE_MENU.map((entry) => entry.action)).toEqual(FILE_ACTIONS.map((action) => action.id));
    // Each item under its command's title, the drawn row's words.
    expect(FILE_MENU.map((entry) => titleOf(entry.command))).toEqual(FILE_ACTIONS.map((action) => action.title));
  });

  // One file at one revision, one word per action in the Log's file menu and the
  // History's row menu: the same command where both menus run the same thing, the same title where each has its own.
  it('names each action as the History\'s row menu does, by the same command', () => {
    const command = (action) => FILE_MENU.find((entry) => entry.action === action)?.command;
    expect(['showDiff', 'openAtRevision', 'annotate', 'createPatch'].map(command)).toEqual([
      'gongjubao.showCommitDiffForFile', 'gongjubao.showFileAtRevision', 'gongjubao.historyBlameRevision', 'gongjubao.historySaveFilePatch',
    ]);
    for (const entry of FILE_MENU.filter((each) => each.command.startsWith('gongjubao.history') || each.command === 'gongjubao.showCommitDiffForFile')) {
      expect(manifest.contributes.menus['webview/context'].filter((each) => each.command === entry.command).map((each) => each.when.split(' && ')[0]))
        .toEqual(['webviewSection == historyRow', 'webviewSection == logFile']);
    }
    expect(titleOf('gongjubao.historyRevertChange')).toBe(titleOf('gongjubao.revertFile'));
    expect(FILE_ACTIONS.map((action) => action.title)).toEqual(['Show Diff for This Commit', 'Compare with Local', 'Show File at Revision',
      'Show History', 'Blame Revision', 'Copy Path', 'Save Patch for This File…', "Revert This File's Changes", "Apply This File's Changes"]);
    // The Log-only twins are gone: one command per action.
    const ids = manifest.contributes.commands.map((each) => each.command);
    expect(ids).not.toContain('gongjubao.logFileShowDiff');
    expect(ids).not.toContain('gongjubao.logFileBlame');
  });

  it('turns a clicked file item into the message the drawn menu posted, and refuses a forged context', () => {
    const context = fileContext({ hash: HASH, path: 'src/a.ts', status: 'M', parent: 2 });
    expect(context).toEqual({ webviewSection: FILE_SECTION, preventDefaultContextMenuItems: true, hash: HASH, path: 'src/a.ts', logFileDeleted: false, parent: 2 });
    expect(fileContext({ hash: HASH, path: 'x', status: 'D' })).toMatchObject({ logFileDeleted: true });
    expect(fileMenuMessage('gongjubao.showCommitDiffForFile', context)).toEqual({ kind: 'openFileDiff', hash: HASH, path: 'src/a.ts', parent: 2 });
    expect(fileMenuMessage('gongjubao.historyBlameRevision', context)).toEqual({ kind: 'fileAction', action: 'annotate', hash: HASH, path: 'src/a.ts' });
    expect(fileMenuMessage('gongjubao.historySaveFilePatch', context)).toEqual({ kind: 'fileAction', action: 'createPatch', hash: HASH, path: 'src/a.ts' });
    expect(fileMenuMessage('gongjubao.copyPath', context)).toEqual({ kind: 'fileAction', action: 'copyPath', hash: HASH, path: 'src/a.ts' });
    // REQ-ARC-031: the context is the page's.
    expect(fileMenuMessage('workbench.action.reloadWindow', context)).toBeNull();
    expect(fileMenuMessage('gongjubao.copyPath', { ...context, hash: 'HEAD~1' })).toBeNull();
    expect(fileMenuMessage('gongjubao.copyPath', { ...context, path: '' })).toBeNull();
    expect(fileMenuMessage('gongjubao.showCommitDiffForFile', { ...context, parent: 0 })).toBeNull();
    expect(fileMenuMessage('gongjubao.copyPath', { ...context, webviewSection: 'logCommit' })).toBeNull();
    // And the page itself may no longer post a file action: it runs from VS Code's menu only.
    expect(parseMessage({ kind: 'fileAction', action: 'copyPath', hash: HASH, path: 'a' }, FROM_WEBVIEW_KINDS)).toBeNull();
    expect(parseMessage({ kind: 'openFileDiff', hash: HASH, path: 'a' }, FROM_WEBVIEW_KINDS)).not.toBeNull();
  });

  it('the page writes the file\'s and the header\'s context, and draws neither menu', () => {
    const page = readFileSync(join(ROOT, 'src', 'webview', 'main.ts'), 'utf8');
    expect(page).toContain('fileContext({');
    expect(page).toContain('columnContext(settings.hiddenColumns, settings.repositories.length > 0)');
    expect(page).not.toContain('file-menu');
    expect(page).not.toContain('fileAction');
  });

  it('diffs a merge against one parent at a time, unambiguously', () => {
    // Measured: `git show -m` repeats the *same* `%P` — every parent — in each section, so
    // nothing says which parent a section belongs to. `<merge>^<n>` is unambiguous, and
    // asking for a parent that does not exist fails cleanly.
    expect(parentDiffArgs('abc', 2)).toEqual([
      'diff', '--name-status', '-z', '-M', '--end-of-options', 'abc^2', 'abc',
    ]);
    expect(changedFilesArgs('abc')).toContain('--end-of-options');
  });

});

/** @covers REQ-LOG-105 */
describe('UT-LOG-105 — activating a changed file compares the commit with its parent', () => {
  it('compares against the first parent', () => {
    expect(commitDiffRevisions('abc123', ['parent1'], 'sha1')).toEqual({ left: 'parent1', right: 'abc123' });
  });

  it('uses the empty tree for a root commit, which has no parent', () => {
    // Measured: `git rev-parse <root>^` is `fatal: Needed a single revision`, so the
    // obvious `${hash}^` fails on the one commit every repository has. The empty tree is
    // `git hash-object -t tree /dev/null` and makes a root commit's files read as
    // additions, which is what they are.
    // REQ-GIT-050: the empty tree of the repository's own format.
    expect(commitDiffRevisions('root1', [], 'sha1')).toEqual({ left: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', right: 'root1' });
    expect(commitDiffRevisions('root1', [], 'sha256')).toEqual({ left: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321', right: 'root1' });
  });

  it('selects which parent of a merge to compare against', () => {
    // REQ-LOG-062's per-parent mode: the caller passes the parent the pane is showing.
    const parents = ['first', 'second', 'third'];
    expect(commitDiffRevisions('m', parents, 'sha1', 1).left).toBe('second');
    expect(commitDiffRevisions('m', parents, 'sha1', 2).left).toBe('third');
    // An index past the end falls back to the first parent rather than the empty tree —
    // a merge's files are not additions, and showing them as such would be a lie.
    expect(commitDiffRevisions('m', parents, 'sha1', 9).left).toBe('first');
  });
});

/** @covers REQ-LOG-106 */
describe('UT-LOG-106 — selection scopes the surfaces, and clearing restores them', () => {
  const roots = ['/w/app', '/w/docs', '/w/sdk'];

  it('scopes a Worktrees row by its repository\'s workspace path, never its filesystem path', () => {
    const open = [{ root: '/w/app', workspacePath: '' }, { root: '/w/app-linked', workspacePath: 'app-linked' }];
    // A worktree that is not open scopes to the repository whose list it is on.
    expect(worktreeScope({ root: '/w/app', path: '/tmp/away' }, open)).toEqual({ kind: 'repositories', roots: [''] });
    // The main worktree's own row, and the heading: the same repository.
    expect(worktreeScope({ root: '/w/app', path: '/w/app' }, open)).toEqual({ kind: 'repositories', roots: [''] });
    expect(worktreeScope({ root: '/w/app' }, open)).toEqual({ kind: 'repositories', roots: [''] });
    // A worktree that is open itself: its own repository.
    expect(worktreeScope({ root: '/w/app', path: '/w/app-linked' }, open)).toEqual({ kind: 'repositories', roots: ['app-linked'] });
    // On Windows git and VS Code spell its path differently.
    expect(worktreeScope({ root: 'c:/w/app', path: 'C:/w/x' }, [{ root: 'c:/w/app', workspacePath: '' }, { root: 'c:\\w\\x', workspacePath: 'x' }])).toEqual({ kind: 'repositories', roots: ['x'] });
    // Nothing selected, or a repository that is no longer open: the combined view.
    expect(worktreeScope(undefined, open)).toEqual(ALL_REPOSITORIES);
    expect(worktreeScope({ root: '/gone', path: '/gone' }, open)).toEqual(ALL_REPOSITORIES);
  });

  it('defaults to the combined view', () => {
    // REQ-TW-004: "no surface may require the user to pick a repository before it shows
    // anything", so the default is every repository and not the first one.
    expect(scopeRoot(ALL_REPOSITORIES)).toBeNull();
    expect(applyScope(roots, ALL_REPOSITORIES, (root) => root)).toEqual(roots);
  });

  it('narrows to one repository, and restores exactly on clearing', () => {
    const scoped = { kind: 'repositories', roots: ['/w/docs'] };
    expect(applyScope(roots, scoped, (root) => root)).toEqual(['/w/docs']);
    // "Clearing it MUST restore the combined view exactly" — the same list, in order.
    expect(applyScope(roots, ALL_REPOSITORIES, (root) => root)).toEqual(roots);
  });

  it('falls back to the combined view when the scoped repository has gone', () => {
    // A closed folder must not leave every surface filtered to something that no longer
    // exists, which would look exactly like "everything disappeared".
    const stale = { kind: 'repositories', roots: ['/w/removed'] };
    expect(reconcileScope(stale, roots)).toEqual(ALL_REPOSITORIES);
    expect(reconcileScope({ kind: 'repositories', roots: ['/w/app'] }, roots))
      .toEqual({ kind: 'repositories', roots: ['/w/app'] });
  });

  it('filters before the tree is built, so no empty directories are left standing', () => {
    // REQ-TW-004: "applying it MUST NOT change the shape of any tree". Filtering the
    // repositories that contribute entries gives the shape those repositories alone would
    // have produced; hiding rows in a combined tree would leave their parents behind.
    const changes = readFileSync(join(ROOT, 'src', 'views', 'changes.ts'), 'utf8');
    const refresh = changes.slice(changes.indexOf('refresh(): void'), changes.indexOf('buildTree('));
    expect(refresh).toContain('this.shownRepositories');
    const shown = changes.slice(changes.indexOf('get shownRepositories()'), changes.indexOf('get count()'));
    expect(shown).toContain('this.scope?.root');
    expect(shown).toContain('.filter(');
  });
});

/** @covers REQ-TW-013 */
describe('UT-TW-013 — the repository and worktree lists are searchable', () => {
  const items = ['/w/app', '/w/app-vendor-sdk', '/w/docs', '/w/SDK'];

  it('narrows on a case-insensitive substring', () => {
    expect(searchList(items, 'sdk', (item) => item)).toEqual(['/w/app-vendor-sdk', '/w/SDK']);
    expect(searchList(items, 'DOCS', (item) => item)).toEqual(['/w/docs']);
  });

  it('treats an empty query as no filter, not as no matches', () => {
    // Returning nothing here would make the search box look broken the instant it is
    // cleared, which is the opposite of the affordance it exists to be.
    expect(searchList(items, '', (item) => item)).toEqual(items);
    expect(searchList(items, '   ', (item) => item)).toEqual(items);
  });

  it('matches by substring rather than fuzzily', () => {
    // A fuzzy match would rank `app-vendor-sdk` for the query `avs`. A repository list is
    // short and its names are paths the user already knows; a confident wrong ordering is
    // worse than no ordering.
    expect(searchList(items, 'avs', (item) => item)).toEqual([]);
  });

  it('returns nothing when nothing matches, and does not throw', () => {
    expect(searchList(items, 'nonesuch', (item) => item)).toEqual([]);
    expect(searchList([], 'x', (item) => item)).toEqual([]);
  });
});

/** @covers REQ-HIS-024 */
describe('UT-HIS-024 — history is reachable from where the file is', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const menus = manifest.contributes.menus;
  const commandsIn = (group) => (menus[group] ?? []).map((row) => row.command);

  it('offers Show History in the Explorer submenu, for files and folders alike', () => {
    // The report was "I didn't find a show history for file" — it was in no menu at all,
    // only the palette. No `explorerResourceIsFolder` in the clause, because directory
    // history is exactly what REQ-HIS-006 asks for.
    expect(commandsIn('gongjubao.explorerGit')).toContain('gongjubao.showHistory');
    const row = menus['gongjubao.explorerGit'].find((r) => r.command === 'gongjubao.showHistory');
    expect(row.when).not.toContain('explorerResourceIsFolder');
  });

  it('offers both in the editor submenu, the selection one only with a selection', () => {
    expect(commandsIn('gongjubao.git')).toContain('gongjubao.showHistory');
    const selection = menus['gongjubao.git'].find(
      (r) => r.command === 'gongjubao.showHistoryForSelection',
    );
    expect(selection.when).toContain('editorHasSelection');
  });

  it('leads the submenu, because "what happened here" reads before "compare this"', () => {
    const groups = menus['gongjubao.git'].map((row) => row.group.split('@')[0]);
    expect(groups[0]).toBe('1_history');
  });
});

/** @covers REQ-LOG-107, REQ-LOG-108, REQ-LOG-109, REQ-LOG-110 */
const one = (hash) => ({ selection: [hash], anchor: hash });

describe('UT-LOG-107 — the details pane composed, the row rebalanced, the selection clearable', () => {
  const webview = readFileSync(join(ROOT, 'src', 'webview', 'main.ts'), 'utf8');
  const css = readFileSync(join(ROOT, 'src', 'webview', 'graph.css'), 'utf8');

  it('shows the name as a link to the address, not the whole identity', () => {
    // Asserted by shape rather than by the exact call text: the first version pinned the
    // literal `mailto:${…}` interpolation and broke when the 38-package security sweep
    // routed it through `mailtoHref`, which refuses an address that is not one. A test
    // that pins a call site reports refactors; this one reports behaviour.
    expect(webview).toMatch(/link\('Author', details\.author\.name,/);
    expect(webview).toContain('mailtoHref(details.author.email)');
    // And the thing REQ-LOG-107 removed: the identity printed inline, address and all.
    expect(webview).not.toContain('${details.author.name} <${details.author.email}>  ${details.author.date}');
  });

  it('shows the short hash and copies the long one', () => {
    expect(webview).toContain("action('Commit', details.abbreviated, details.hash, details.hash)");
  });

  it('carries signature state by phrase as well as colour', () => {
    // REQ-LOG-107 and the accessibility rule behind it: never colour alone. The class only
    // tints a label that already reads "Good signature".
    expect(webview).toContain('sig-${details.signature.state}');
    expect(css).toContain('.sig-good');
    expect(css).toContain('.sig-bad');
  });

  it('copies the signer and the key on one line, not the label', () => {
    // It copied `Good signature — <signer>`: the pane's own phrase, and never the key.
    expect(signatureCopy(parseSignature('G', 'Robert Meier <robert.meier@example.com>', 'ABCD1234EF567890')))
      .toBe('Robert Meier <robert.meier@example.com> key ABCD1234EF567890');
    // `E` (no public key here) has a key and often no signer; an empty part is left out.
    expect(signatureCopy(parseSignature('E', '', 'ABCD1234EF567890'))).toBe('key ABCD1234EF567890');
    expect(signatureCopy(parseSignature('B', 'Mallory <m@example.com>', ''))).toBe('Mallory <m@example.com>');
    // The pane copies that, and shows it in the tooltip beside the state.
    expect(webview).toContain("action('Signature', details.signature.label, signatureCopy(details.signature)");
  });

  it('keeps every abbreviated value reachable (REQ-LOG-108)', () => {
    // Shortening a display is a presentation choice; losing the data is not.
    expect(webview).toMatch(/value\.title = `\$\{tooltip\}/);
    expect(webview).toContain('value.title = tooltip');
  });

  it('lets the subject win the row, and drops the other columns while the pane is open', () => {
    // The stylesheet had this exactly backwards: `.subject` flexible, `.author`/`.date`
    // fixed — so the least important columns never shrank.
    expect(css).toMatch(/\.author,\n\.date \{\n\s+flex: 0 1 auto;/);
    expect(css).toContain("body[data-details='open'] .row .author");
  });

  it('closes the pane and restores the layout when the selection clears', () => {
    // Emptying the pane is not enough: a layout that reserves its width from `data-preview`
    // alone keeps the rows narrow around an invisible pane.
    expect(webview).toContain("document.body.dataset.details = details ? 'open' : 'closed'");
    expect(css).toContain("body[data-details='closed'] #details");
    expect(css).toContain("body[data-details='closed'] #scroller");
  });

  it('offers both routes out of a selection (REQ-LOG-110)', () => {
    // Two routes: activating the selected row again, and Escape. A `select()` only ever
    // called with a hash and never with null leaves a pane that cannot be closed for the rest
    // of the session.
    //
    // **Asserted as behaviour rather than as source text.** A test that reads the click
    // handler's literal expression fails when the rule moves (here into `core/log/selection.ts`),
    // though the behaviour is unchanged. A string match on an implementation is a test of where code
    // lives; this is a test of what it does, and it survives the next move.
    expect(nextSelection(one('abc'), 'abc', {}, ['abc', 'def'])).toEqual(NO_SELECTION);
    // And not when it is one of several — a plain click on a two-row selection selects that
    // row rather than silently clearing both.
    expect(nextSelection({ selection: ['abc', 'def'], anchor: 'def' }, 'abc', {}, ['abc', 'def']))
      .toEqual(one('abc'));
    // Escape is the other route, and it is still the webview's.
    expect(webview).toContain('if (chosen.selection.length > 0) apply(NO_SELECTION);');
  });
});

/**
 * @covers REQ-LOG-115
 *
 * A signed commit shows a small lock next to its hash, and in the Log only, a slight green tint
 * behind a signed commit and a slight red tint behind an unsigned one.
 */
describe('UT-LOG-115 — a signature has more than two states', () => {
  it('shows a lock only for a signature that verified', () => {
    expect(signatureBadge('G')).toBe('signed');
  });

  it('never calls a failed signature unsigned', () => {
    // **The reason this is a function and not a boolean.** Unsigned is the ordinary state of
    // nearly every commit everywhere; a signature that *failed* is a claim that did not hold,
    // and collapsing the two would hide the one case where saying nothing is dangerous.
    //
    // Four ways to fail, measured against git's own documentation for `%G?`: `B` bad, `X` a
    // good signature that has expired, `Y` a good signature from an expired key, `R` a good
    // signature from a revoked key.
    for (const code of ['B', 'X', 'Y', 'R']) {
      expect(signatureBadge(code), code).toBe('invalid');
    }
  });

  it('keeps "could not be checked" apart from both', () => {
    // Usually a missing public key. Calling that bad accuses the committer of something the
    // evidence does not support — the rule `parseSignature` already applies.
    expect(signatureBadge('E')).toBe('unknown');
    // Good, but signed with a key this machine does not trust. A lock would overstate it.
    expect(signatureBadge('U')).toBe('untrusted');
  });

  it('gives an unsigned commit no mark at all', () => {
    // A mark on almost every row is a mark that stops being read on the first screen.
    expect(signatureBadge('N')).toBe(null);
    expect(signatureBadge('')).toBe(null);
    // And a code from a future git is not guessed at.
    expect(signatureBadge('Q')).toBe(null);
  });

  it('is carried in the row format in its own place', () => {
    expect(GRAPH_FORMAT.split('%x00').slice(1)[GRAPH_FIELDS.indexOf('signature')]).toBe('%G?');
  });
});

/** @covers REQ-LOG-132 */
describe('UT-LOG-132 — a changed file\'s box: its letter, its colour and a rename\'s old name', () => {
  it('names M, A, D and R by their letter and colour, never git\'s score', () => {
    expect(fileBadge({ status: 'M', path: 'a' })).toEqual({ letter: 'M', tone: 'modified', from: null });
    expect(fileBadge({ status: 'A', path: 'a' })).toEqual({ letter: 'A', tone: 'added', from: null });
    expect(fileBadge({ status: 'D', path: 'a' })).toEqual({ letter: 'D', tone: 'deleted', from: null });
    expect(fileBadge({ status: 'R100', path: 'new.ts', from: 'old.ts' })).toEqual({ letter: 'R', tone: 'renamed', from: 'old.ts' });
  });
  it('draws a copy as added from its source, and a type change as modified', () => {
    expect(fileBadge({ status: 'C75', path: 'b', from: 'a' })).toEqual({ letter: 'C', tone: 'added', from: 'a' });
    expect(fileBadge({ status: 'T', path: 'a' })).toEqual({ letter: 'T', tone: 'modified', from: null });
  });
  it('takes the rename out of git\'s own output', () => {
    const [renamed] = parseNameStatus('R100\0old.ts\0new.ts\0');
    expect(fileBadge(renamed)).toEqual({ letter: 'R', tone: 'renamed', from: 'old.ts' });
  });
});

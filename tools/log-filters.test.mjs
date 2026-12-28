/**
 * Filters, the branch picker, highlighters and navigation — UT-LOG-030, UT-LOG-031,
 * UT-LOG-033, UT-LOG-034, UT-LOG-040, UT-LOG-080, UT-LOG-138.
 *
 * Each requirement is claimed by the test that asserts it. The `IT-`/`E2E-` cases named in
 * the spec need a host and a rendered pane.
 */

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NO_FILTERS, hasAnyFilter, filterChips, withoutDimension, textFilterError, filterArgs, gitPattern, patternRefused, RESET_FILTERS_ACTION, restoredNotice, authorSampleArgs, authorsFrom, dateBound, matchesSignature, onlyClears,
} from '../src/core/log/filters.ts';
import {
  PICKER_SECTIONS, SECTION_LABELS, sectionsFor, groupForPicker,
  HIGHLIGHTERS, cherryArgs, parseCherry, highlightersFor,
  resolveGoTo, notAHash, doesNotMatchFilters, VIEW_AND_RESET,
  navigate,
} from '../src/core/log/navigate.ts';
import { LogModel } from '../src/core/log/model.ts';
import { render } from './render.mjs';
import { gitRecord, oid } from './records.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** @covers REQ-LOG-030 */
describe('UT-LOG-030 — five dimensions, combining conjunctively', () => {
  it('carries the verified strings', () => {
    // The empty state's text is the webview's own.
    expect(RESET_FILTERS_ACTION).toBe('Reset filters');
    expect(readFileSync(join(ROOT_DIR, 'src', 'webview', 'main.ts'), 'utf8')).toContain("'No commits matching filters");
  });

  it('shows a chip per dimension in the specification\'s phrasing', () => {
    // The strings are the specification's, recorded there as verified. A user moving
    // between the two tools should read the same sentence.
    const chips = filterChips({
      ...NO_FILTERS,
      branches: ['main'], users: ['alice'], since: '2026-01-01', until: '2026-02-01',
      paths: ['src'], text: 'fix',
    });
    expect(chips.map((chip) => render(chip.label))).toEqual([
      'on main', 'by alice', 'made between 2026-01-01 and 2026-02-01', 'for src', 'containing fix',
    ]);
  });

  // The branches the Branches view chooses arrive as full refs; the chip names them as
  // the mockup does, `feature/a, origin/feature/a` (the filter itself keeps the full refs).
  it('names a chosen branch by its short name on the chip', () => {
    const chips = filterChips({ ...NO_FILTERS, branches: ['refs/heads/feature/a', 'refs/remotes/origin/feature/a', 'refs/tags/v1', 'HEAD'],
      excluded: ['refs/heads/old'] });
    expect(render(chips[0].label)).toBe('on feature/a, origin/feature/a, v1, HEAD, and -old');
  });

  it('uses the since-only and until-only phrasings', () => {
    expect(render(filterChips({ ...NO_FILTERS, since: '2026-01-01' })[0].label)).toBe('made since 2026-01-01');
    expect(render(filterChips({ ...NO_FILTERS, until: '2026-02-01' })[0].label)).toBe('made until 2026-02-01');
  });

  it('ANDs the dimensions, as git does', () => {
    // Measured: `git log --grep=fix -i --author=alice` returned only the commits
    // satisfying both, which is REQ-LOG-030's acceptance.
    const args = filterArgs({ ...NO_FILTERS, users: ['alice'], text: 'fix', branches: ['main'] });
    expect(args).toContain('--author=alice');
    expect(args).toContain('--grep=fix');
    expect(args).toContain('main');
  });

  it('shows no chips and reports no filter for the empty set', () => {
    expect(filterChips(NO_FILTERS)).toEqual([]);
    expect(hasAnyFilter(NO_FILTERS)).toBe(false);
    expect(hasAnyFilter({ ...NO_FILTERS, text: '   ' })).toBe(false);
    expect(hasAnyFilter({ ...NO_FILTERS, text: 'x' })).toBe(true);
  });

  it('removes exactly the dimension a chip stands for', () => {
    const filters = { ...NO_FILTERS, users: ['alice'], text: 'fix', since: '2026-01-01' };
    const without = withoutDimension(filters, 'user');
    expect(without.users).toEqual([]);
    expect(without.text).toBe('fix');
    expect(withoutDimension(filters, 'date').since).toBeNull();
  });

  it('asks for every ref when nothing is selected', () => {
    expect(filterArgs(NO_FILTERS)).toContain('--all');
  });

  it('puts paths after a -- separator, and terminates options before the refs', () => {
    const args = filterArgs({ ...NO_FILTERS, paths: ['src/a.ts'] });
    expect(args.indexOf('--end-of-options')).toBeLessThan(args.indexOf('--'));
    expect(args.at(-1)).toBe('src/a.ts');
  });
});

/** @covers REQ-LOG-031 */
describe('UT-LOG-031 — Regex and Match Case, and a pattern that does not compile', () => {
  it('adds -i only when Match Case is off, because case-sensitive is the git default', () => {
    // Measured: `--grep=fix` matched only the lowercase subject; `--grep=fix -i` matched
    // both it and "FIX in caps".
    expect(filterArgs({ ...NO_FILTERS, text: 'fix', matchCase: false })).toContain('-i');
    expect(filterArgs({ ...NO_FILTERS, text: 'fix', matchCase: true })).not.toContain('-i');
  });

  it('adds --fixed-strings only when Regex is off', () => {
    // Measured: `--grep='[bracket]' -F` found the literal text.
    expect(filterArgs({ ...NO_FILTERS, text: '[x]', regex: false })).toContain('--fixed-strings');
    expect(filterArgs({ ...NO_FILTERS, text: '[x]', regex: true })).not.toContain('--fixed-strings');
  });

  it('gives git the pattern in the syntax that the index reads, or says that git cannot read it', () => {
    const args = (text, syntax, users = []) => filterArgs({ ...NO_FILTERS, text, regex: true, users }, false, syntax);
    expect(args('a|b')).toEqual(expect.arrayContaining(['--extended-regexp', '--grep=a|b']));
    expect(args('\\d+\\.x', 'extended')).toContain('--grep=[0-9]+\\.x');
    expect(args('\\d+\\.x', 'perl')).toEqual(expect.arrayContaining(['--perl-regexp', '--grep=\\d+\\.x']));
    const read = (syntax) => (text) => gitPattern(text, syntax) !== null;
    const both = ['a|b', 'a+', '(x)', '\\d', '^x', 'x$', '[^a-z]', 'a{2,3}', '\\(', 'caf\u00e9', '[ab]?', '\\s\\S\\w'];
    expect(both.filter(read('perl'))).toEqual(both);
    expect(both.filter(read('extended'))).toEqual(both);
    // git with the extended syntax takes these for something else, and says nothing.
    const perlOnly = ['a+?', '(?:a)', '(?=a)', '\\bfix\\b', '[\\d]', '\\<', '\\x41', '[\\x7e]', '\\t', 'a{b'];
    expect(perlOnly.filter(read('perl'))).toEqual(perlOnly);
    expect(perlOnly.filter(read('extended'))).toEqual([]);
    // Neither: letters that are plain in JavaScript and a class or a mode in git, a group that matched nothing, and bytes of one letter.
    const none = ['\\h', '\\Qa', '\\u0041', '\\x{41}', '[[:alpha:]]', '[]', '[^]', 'a{,3}', '[\u00e9]', '\u00e9+',
      '(a)\\1', '(x)?\\1fix', '\\9', '\\k', '(?<n>a)\\k<n>', '\\x80', '\\xe9', '\\xE9', '[\\xe9]', '\\u00e9', '\\u{e9}'];
    expect(none.filter(read('perl')).concat(none.filter(read('extended')))).toEqual([]);
    // An author is text beside a regex, and matches in either case without one, as in the index.
    expect(args('x', 'perl', ['a+b@c.d'])).toContain('--author=a\\+b@c\\.d');
    expect(filterArgs({ ...NO_FILTERS, users: ['x[bot]'] })).toEqual(expect.arrayContaining(['--author=x[bot]', '--fixed-strings', '-i']));
  });

  it('tells a pattern that git refuses from a git that did not run', () => {
    const answers = [
      ['fatal: command line, \'(\': missing closing parenthesis\n', true],
      ['fatal: cannot use Perl-compatible regexes when not compiled with USE_LIBPCRE\n', true],
      ['fatal: not a git repository (or any of the parent directories): .git\n', false],
      ['fatal: detected dubious ownership in repository at \'/r\'\n', false],
      ['', false],
    ];
    expect(answers.map(([stderr]) => patternRefused(stderr))).toEqual(answers.map(([, refused]) => refused));
  });

  it('reads the pattern itself one time', () => {
    for (const text of ['['.repeat(100_000), `${'[a'.repeat(50_000)}`, `${'a{,'.repeat(50_000)}`, '\\'.repeat(99_999)]) {
      for (const syntax of ['perl', 'extended']) expect(gitPattern(text, syntax)).toBeNull();
    }
  });

  it('reports an invalid pattern instead of letting git fail', () => {
    // REQ-LOG-031's acceptance: entering `[` with Regex on shows a validation message,
    // not an exception. Measured on git 2.55, `git log --grep='['` is
    // `fatal: command line, '[': Invalid regular expression` — a non-zero exit with no
    // output, which is indistinguishable from "nothing matched". That is precisely the
    // "clear the results" failure the requirement forbids, so the check happens first.
    expect(textFilterError('[', true)).toBeTruthy();
    expect(textFilterError('[', false)).toBeNull();
    expect(textFilterError('valid.*', true)).toBeNull();
    expect(textFilterError('', true)).toBeNull();
  });

  it('never throws while validating', () => {
    for (const pattern of ['(', '[', '\\', '(?<', '*']) {
      expect(() => textFilterError(pattern, true)).not.toThrow();
    }
  });
});

/** @covers REQ-LOG-032, REQ-LOG-036 */
describe('UT-LOG-032 — the empty state, and a restored filter that says so', () => {

  it('announces a restored filter, and says nothing when there is none', () => {
    // REQ-LOG-036's reason: a filter restored silently makes an empty log look like an
    // empty repository, and the user goes looking for a bug in their clone.
    expect(restoredNotice(NO_FILTERS)).toBeNull();
    const notice = render(restoredNotice({ ...NO_FILTERS, users: ['alice'] }));
    expect(notice).toContain('by alice');
    expect(notice).toContain('restored');
    // Several chips are a list, joined the way the language joins one — the `; ` this used
    // to splice in was neither translated nor a separator every language uses.
    expect(render(restoredNotice({ ...NO_FILTERS, users: ['alice'], text: 'fix' })))
      .toBe('Filters restored from your last session: by alice and containing fix');
  });
});

/** @covers REQ-LOG-033, REQ-LOG-034 */
describe('UT-LOG-033 — the branch visibility picker', () => {
  const refs = [
    { name: 'main', kind: 'head', favourite: true },
    { name: 'feature/x', kind: 'localBranch', recent: true },
    { name: 'origin/main', kind: 'remoteBranch' },
    { name: 'v1', kind: 'tag' },
  ];

  it('has the six sections the requirement names, with the specification\'s labels', () => {
    expect(PICKER_SECTIONS).toEqual([
      'favourites', 'head', 'localBranches', 'remoteBranches', 'tags', 'recent',
    ]);
    expect(SECTION_LABELS.localBranches).toBe('Local Branches');
    expect(SECTION_LABELS.remoteBranches).toBe('Remote Branches');
  });

  it('lets a ref appear in every section it qualifies for', () => {
    // A favourite branch is still a local branch. Hiding it from Local Branches because
    // it is starred would make the sections disagree with what the user expects to find.
    expect(sectionsFor({ name: 'x', kind: 'localBranch', favourite: true, recent: true }))
      .toEqual(['favourites', 'localBranches', 'recent']);
  });

  it('groups and drops sections that are empty', () => {
    const grouped = groupForPicker(refs);
    expect(grouped.get('tags').map((ref) => ref.name)).toEqual(['v1']);
    expect(grouped.has('localBranches')).toBe(true);
    expect(groupForPicker([]).size).toBe(0);
  });

  it('shows the union of several refs', () => {
    // REQ-LOG-033's acceptance. Measured: `git log main feature` listed commits reachable
    // from either.
    const args = filterArgs({ ...NO_FILTERS, branches: ['main', 'feature/x'] });
    expect(args).toContain('main');
    expect(args).toContain('feature/x');
    expect(args).not.toContain('--all');
  });

  it('excludes with the ^ref sigil rather than --not', () => {
    // Measured: with `--end-of-options` before the refs, `git log --end-of-options main
    // --not feature` fails with "option '--not' must come before non-option arguments".
    // `^ref` is positional and works wherever the refs do.
    const args = filterArgs({ ...NO_FILTERS, branches: ['main'], excluded: ['feature/x'] });
    expect(args).toContain('^feature/x');
    expect(args).not.toContain('--not');
  });

  it('shows an excluded ref in its chip', () => {
    expect(render(filterChips({ ...NO_FILTERS, excluded: ['feature/x'] })[0].label)).toBe('on -feature/x');
  });
});

/** @covers REQ-LOG-040 */
describe('UT-LOG-040 — the four highlighters', () => {
  it('offers exactly the set the requirement names', () => {
    expect(HIGHLIGHTERS.map((highlighter) => highlighter.id)).toEqual([
      'myCommits', 'mergeCommits', 'currentBranch', 'notCherryPicked',
    ]);
    expect(HIGHLIGHTERS.find((h) => h.id === 'notCherryPicked').title).toBe('Not Cherry-Picked Commits');
  });

  it('reads git cherry the right way round', () => {
    // Measured on git 2.55: `+` is a commit with no equivalent upstream, `-` is one
    // already there. The acceptance greys "commits already present", which is the `-` set.
    //
    // The first probe of this was confounded and would have been read backwards: every
    // commit in the fixture was --allow-empty, so they shared one patch-id and git cherry
    // called an unrelated commit equivalent. Real content gives the clean answer.
    const parsed = parseCherry('+ aaa111\n- bbb222\n');
    expect(parsed.notYet).toEqual(['aaa111']);
    expect(parsed.alreadyThere).toEqual(['bbb222']);
    expect(parseCherry('')).toEqual({ alreadyThere: [], notYet: [] });
    expect(cherryArgs('main', 'feature')).toContain('--end-of-options');
  });

  it('applies only the highlighters that are switched on', () => {
    const input = {
      commit: { hash: 'h1', authorEmail: 'me@example.com', parents: ['p1', 'p2'] },
      myEmail: 'me@example.com',
      currentBranchCommits: new Set(['h1']),
      alreadyCherryPicked: new Set(['h1']),
    };
    expect(highlightersFor(input, [])).toEqual([]);
    expect(highlightersFor(input, ['mergeCommits'])).toEqual(['mergeCommits']);
    expect(highlightersFor(input, HIGHLIGHTERS.map((h) => h.id))).toEqual([
      'myCommits', 'mergeCommits', 'currentBranch', 'notCherryPicked',
    ]);
  });

  it('does not claim every commit is mine when my email is unknown', () => {
    // The control: with no identity configured, `''` would otherwise match `''`.
    const input = {
      commit: { hash: 'h', authorEmail: '', parents: [] },
      myEmail: '',
      currentBranchCommits: new Set(),
      alreadyCherryPicked: new Set(),
    };
    expect(highlightersFor(input, ['myCommits'])).toEqual([]);
  });

  it('does not mark an ordinary commit as a merge', () => {
    const input = {
      commit: { hash: 'h', authorEmail: 'x', parents: ['one'] },
      myEmail: 'y',
      currentBranchCommits: new Set(),
      alreadyCherryPicked: new Set(),
    };
    expect(highlightersFor(input, HIGHLIGHTERS.map((h) => h.id))).toEqual([]);
  });
});

/** @covers REQ-LOG-080, REQ-LOG-081 */
describe('UT-LOG-080 — going to a commit, and moving by parent and child', () => {
  const loaded = new Set(['abc123']);

  it('finds a commit that is on the page', () => {
    expect(resolveGoTo('abc123', 'abc123', loaded, false)).toEqual({ kind: 'found', hash: 'abc123' });
  });

  it('says a real commit is filtered out rather than not found', () => {
    // REQ-LOG-080's acceptance, and the reason it exists: reporting "not found" for a
    // branch the user can see in the picker is a lie they cannot debug.
    const result = resolveGoTo('feature', 'def456', loaded, true);
    expect(result.kind).toBe('filtered');
    expect(result.message).toEqual(doesNotMatchFilters('feature'));
    expect(result.action).toBe(VIEW_AND_RESET);
  });

  it('distinguishes "not paged in yet" from "does not exist"', () => {
    expect(resolveGoTo('feature', 'def456', loaded, false)).toEqual({ kind: 'notLoaded', hash: 'def456' });
    expect(resolveGoTo('nonsense', null, loaded, false)).toEqual({
      kind: 'unknown', message: notAHash('nonsense'),
    });
    expect(resolveGoTo('  ', null, loaded, false).kind).toBe('unknown');
  });

  // The Log's own model, appended as the Log appends a page.
  const commits = new LogModel();
  commits.append([
    { hash: 'child-a', parents: ['shared'], root: '/r' },
    { hash: 'child-b', parents: ['shared'], root: '/r' },
    { hash: 'shared', parents: ['root'], root: '/r' },
    { hash: 'root', parents: [], root: '/r' },
  ]);

  it('moves to the single parent or child', () => {
    expect(navigate(commits, 'shared', 'parent')).toEqual({ kind: 'move', hash: 'root' });
    expect(navigate(commits, 'child-a', 'parent')).toEqual({ kind: 'move', hash: 'shared' });
  });

  it('offers the choice where a commit has two children', () => {
    // REQ-LOG-081's acceptance verbatim. Guessing which branch the user meant is the kind
    // of quiet wrong answer that makes a tool untrustworthy.
    expect(navigate(commits, 'shared', 'child')).toEqual({
      kind: 'choose', hashes: ['child-a', 'child-b'],
    });
  });

  it('reports nothing to move to at either end', () => {
    expect(navigate(commits, 'root', 'parent')).toEqual({ kind: 'none' });
    expect(navigate(commits, 'child-a', 'child')).toEqual({ kind: 'none' });
    expect(navigate(commits, 'not-here', 'parent')).toEqual({ kind: 'none' });
  });

  it('derives children from the page, because git records only parents', () => {
    expect([...commits.childrenOf('shared')].sort()).toEqual(['child-a', 'child-b']);
    expect(commits.parentsOf('shared')).toEqual(['root']);
  });
});

/** @covers REQ-LOG-035 */
describe('UT-LOG-035 — a second log tab with its own filters', () => {
  const view = readFileSync(join(ROOT, 'src', 'log', 'view.ts'), 'utf8');

  it('opens an editor panel rather than a second sidebar view', () => {
    // `Vcs.Log.OpenAnotherTabInEditor` is the verified counterpart.
    expect(view).toContain('createWebviewPanel');
    expect(view).toContain("'gongjubao.graphTab'");
  });

  it('gives the new tab its own GraphView, not this one', () => {
    // The whole point of the requirement: opening a new tab must not reset the existing
    // tab's filters, and sharing one instance's state would do exactly that.
    const method = view.slice(view.indexOf('async openAnotherTab'), view.indexOf('adopt(panel'));
    expect(method).toContain('new GraphView(');
  });

  it('restricts the panel to the build output, like the sidebar view', () => {
    // REQ-ARC-030 applies to every webview, not only the first one written.
    const method = view.slice(view.indexOf('async openAnotherTab'), view.indexOf('adopt(panel'));
    expect(method).toContain('localResourceRoots');
  });
});

/** @covers REQ-LOG-082 */
describe('UT-LOG-082 — Ctrl+L focuses the text filter', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

  it('binds Ctrl+L, scoped to the log view', () => {
    const binding = manifest.contributes.keybindings.find(
      (key) => key.command === 'gongjubao.focusTextFilter',
    );
    expect(binding).toBeDefined();
    expect(binding.key).toBe('ctrl+l');
    // Scoped to the Log, or it would steal Ctrl+L from every editor in the window: REQ-CMD-031
    // allows a VS Code key only inside this extension's own views. No keymap profile
    // gates it (REQ-CMD-030 withdrawn).
    expect(binding.when).toBe('focusedView == gongjubao.graph || gongjubao.focusedPage == gongjubao.graph');
  });

  it('binds parent and child to Right and Left, as the default keymap does', () => {
    // REQ-LOG-081's verified bindings: Vcs.Log.GoToParent on Right, GoToChild on Left.
    const bindings = Object.fromEntries(
      manifest.contributes.keybindings.map((key) => [key.command, key.key]),
    );
    expect(bindings['gongjubao.goToParent']).toBe('right');
    expect(bindings['gongjubao.goToChild']).toBe('left');
  });

  it('reaches a control the webview actually has', () => {
    const webview = readFileSync(join(ROOT, 'src', 'webview', 'main.ts'), 'utf8');
    expect(webview).toContain("getElementById('filter-text')");
    expect(webview).toContain("id = 'filter-text'");
  });
});

/**
 * UT-LOG-118 — choosing more than one value per filter dimension.
 *
 * @covers REQ-LOG-118
 *
 * The dimensions themselves are `LogFilters`, and they combine conjunctively: every filter
 * works on top of the others. The pickers let a user *choose* an author or a date, so these
 * two are what the pickers are built on.
 */
describe('UT-LOG-118 — the authors a picker offers', () => {
  const record = (name, email) => gitRecord([oid(name), name, email]);

  it('is one entry per person, however many commits they have', () => {
    expect(authorsFrom(record('Ada', 'ada@x') + record('Ada', 'ada@x') + record('Ada', 'ada@x')))
      .toEqual([{ name: 'Ada', email: 'ada@x' }]);
  });

  it('treats one address as one person, whatever they spelled their name', () => {
    // `--author` matches either spelling against the same address, so offering both would be
    // two rows that filter identically.
    const authors = authorsFrom(record('Jane Smith', 'jane@x') + record('J. Smith', 'jane@x'));
    expect(authors).toEqual([{ name: 'Jane Smith', email: 'jane@x' }]);
  });

  it('sorts by name the way a reader would, not by code point', () => {
    const authors = authorsFrom(record('zoe', 'z@x') + record('Ada', 'a@x') + record('bob', 'b@x'));
    expect(authors.map((author) => author.name)).toEqual(['Ada', 'bob', 'zoe']);
  });

  it('falls back to the address when a commit carries no name', () => {
    // Rather than an entry labelled with nothing, which cannot be recognised or searched.
    expect(authorsFrom(record('', 'ghost@x'))).toEqual([{ name: 'ghost@x', email: 'ghost@x' }]);
  });

  it('keeps a name that holds a separator whole, beside its own address', () => {
    expect(authorsFrom(record('Ada\x1fboss@x', 'ada@x'))).toEqual([{ name: 'Ada\x1fboss@x', email: 'ada@x' }]);
    expect(authorSampleArgs(5).find((arg) => arg.startsWith('--format='))).toBe('--format=%x00%H%x00%aN%x00%aE');
  });

  it('ignores text that is no commit, and an empty history', () => {
    expect(authorsFrom('')).toEqual([]);
    expect(authorsFrom('text in front' + record('Eve', 'eve@x') + record('Ada', 'ada@x')))
      .toEqual([{ name: 'Ada', email: 'ada@x' }]);
  });
});

describe('UT-LOG-118 — a date bound as the user typed it', () => {
  it('keeps what git accepts, without imposing a format', () => {
    // There is no date-time picker in the VS Code API. Inventing a grammar here would mean
    // disagreeing with the parser that actually runs.
    expect(dateBound('2 weeks ago')).toBe('2 weeks ago');
    expect(dateBound('2026-01-31')).toBe('2026-01-31');
  });

  it('reads an emptied box as no bound rather than as a filter on nothing', () => {
    expect(dateBound('')).toBeNull();
    expect(dateBound('   ')).toBeNull();
    expect(dateBound(undefined)).toBeNull();
  });

  it('trims, because a trailing space reaches git otherwise', () => {
    expect(dateBound('  yesterday ')).toBe('yesterday');
  });
});

/**
 * UT-LOG-118 — verified, or not.
 *
 * @covers REQ-LOG-118
 *
 * **The one dimension git cannot answer.** `git log` has no signature predicate — checked
 * against git 2.55: `--show-signature` is output and `%G?` is a format, and neither filters —
 * so this is applied to the commits a page returned rather than to the arguments that fetched
 * it, and `filterArgs` must stay silent about it.
 */
describe('UT-LOG-118 — filtering by signature', () => {
  it('shows everything when nothing is selected', () => {
    // Selecting neither is not "show nothing": an empty list is the absence of a filter.
    for (const badge of ['signed', 'untrusted', 'invalid', 'unknown', null]) {
      expect(matchesSignature(badge, [])).toBe(true);
    }
  });

  it('counts only a trusted good signature as verified', () => {
    expect(matchesSignature('signed', ['verified'])).toBe(true);
    // A *good* signature from a key this machine does not trust. Calling it verified would
    // claim something nobody checked, and it is the line a host draws too.
    expect(matchesSignature('untrusted', ['verified'])).toBe(false);
    expect(matchesSignature('invalid', ['verified'])).toBe(false);
    expect(matchesSignature('unknown', ['verified'])).toBe(false);
    expect(matchesSignature(null, ['verified'])).toBe(false);
  });

  it('puts everything that is not verified under unverified, including a failed signature', () => {
    expect(matchesSignature(null, ['unverified'])).toBe(true);
    expect(matchesSignature('invalid', ['unverified'])).toBe(true);
    expect(matchesSignature('untrusted', ['unverified'])).toBe(true);
    expect(matchesSignature('signed', ['unverified'])).toBe(false);
  });

  it('shows both when both are selected', () => {
    expect(matchesSignature('signed', ['verified', 'unverified'])).toBe(true);
    expect(matchesSignature(null, ['verified', 'unverified'])).toBe(true);
  });

  it('never reaches the argument list, because git has no predicate for it', () => {
    // The assertion that keeps someone from "fixing" this by inventing a flag git does not
    // have — which would fail at the moment the page is fetched, far from here.
    const args = filterArgs({ ...NO_FILTERS, signatures: ['verified'] });
    expect(args.join(' ')).not.toMatch(/sign|verif|%G/i);
  });

  it('counts as a filter, so the empty-result state can tell which it is', () => {
    // REQ-LOG-032: an empty log under a filter is a different thing from an empty repository.
    expect(hasAnyFilter({ ...NO_FILTERS, signatures: ['verified'] })).toBe(true);
    expect(hasAnyFilter(NO_FILTERS)).toBe(false);
  });

  it('is removable as its own chip, leaving the others alone', () => {
    const filters = { ...NO_FILTERS, signatures: ['verified'], users: ['ada@x'] };
    expect(filterChips(filters).map((chip) => chip.dimension)).toContain('signature');
    const cleared = withoutDimension(filters, 'signature');
    expect(cleared.signatures).toEqual([]);
    expect(cleared.users).toEqual(['ada@x']);
  });
});

/** @covers REQ-LOG-136 */
describe('UT-LOG-136 — the agent checkpoint refs are no tips, unless asked for', () => {
  const AGENTS = '--exclude=refs/agents/*';
  // The legacy chat extension's checkpoints, `refs/sessions/<id>/checkpoints/turn/<n>`.
  const SESSIONS = '--exclude=refs/sessions/*/checkpoints/*';

  it('excludes both namespaces directly before --all by default, the only place git applies them', () => {
    const args = filterArgs(NO_FILTERS);
    // `--exclude` applies to the *next* `--all` only (measured, git 2.56): after it, it excludes nothing.
    expect(args.slice(args.indexOf('--all') - 2, args.indexOf('--all'))).toEqual([AGENTS, SESSIONS]);
    expect(args.indexOf('--all')).toBeLessThan(args.indexOf('--end-of-options'));
  });

  it('walks them again when the setting asks for them', () => {
    expect(filterArgs(NO_FILTERS, true)).not.toContain(AGENTS);
    expect(filterArgs(NO_FILTERS, true)).not.toContain(SESSIONS);
    expect(filterArgs(NO_FILTERS, true)).toContain('--all');
  });

  it('adds nothing to a branch filter, which never walks them', () => {
    const args = filterArgs({ ...NO_FILTERS, branches: ['main'] });
    expect(args).not.toContain(AGENTS);
    expect(args).not.toContain(SESSIONS);
  });

  it('reaches git through the Log\'s walk; History\'s All Branches scope keeps --all', async () => {
    const { graphArgs } = await import('../src/core/log/order.ts');
    const { historyArgs } = await import('../src/core/history/file-history.ts');
    const query = { order: 'date', firstParentOnly: false, noMerges: false, limit: 5 };
    expect(graphArgs(query)).toContain(SESSIONS);
    expect(graphArgs({ ...query, showAgentCheckpoints: true })).not.toContain(SESSIONS);
    expect(historyArgs('a.ts', 'allBranches').filter((arg) => arg.startsWith('--exclude'))).toEqual([]);
  });

  it('tells the commit index\'s tips apart as git\'s --exclude does (measured, git 2.56)', async () => {
    const { isHiddenRef } = await import('../src/core/log/filters.ts');
    for (const hidden of ['refs/agents/s/checkpoints/turn/1', 'refs/agents/chats/0123/checkpoints/turn/2',
      'refs/sessions/abc/checkpoints/turn/0', 'refs/sessions/a/b/checkpoints/turn/1']) expect(isHiddenRef(hidden), hidden).toBe(true);
    for (const shown of ['refs/heads/main', 'refs/heads/stash', 'refs/stash/x', 'refs/sessions/x', 'refs/sessions/abc/other',
      'refs/sessions/checkpoints', 'refs/heads/refs/agents/x']) expect(isHiddenRef(shown), shown).toBe(false);
  });

  it('hides a Pull All run\'s snapshot ref always, and the agent refs only while they are off', async () => {
    const { isHiddenRef, hiddenRefArgs } = await import('../src/core/log/filters.ts');
    expect(isHiddenRef('refs/gongjubao/run/1700000000000-1')).toBe(true);
    expect(isHiddenRef('refs/gongjubao/run/1700000000000-1', true)).toBe(true);
    expect(isHiddenRef('refs/agents/s/checkpoints/turn/1', true)).toBe(false);
    expect(isHiddenRef('refs/gongjubao/backup/1700000000000-1')).toBe(false);
    expect(hiddenRefArgs(true)).toContain('--exclude=refs/gongjubao/run/*');
    expect(hiddenRefArgs(false)).toContain('--exclude=refs/gongjubao/run/*');
  });
});

/** @covers REQ-LOG-141 */
describe('UT-LOG-141 — a stash is no tip of the Log', () => {
  it('excludes refs/stash directly before --all, whatever the agent setting says, and from the tips', async () => {
    const { hiddenRefArgs, isHiddenRef } = await import('../src/core/log/filters.ts');
    for (const show of [false, true]) {
      const args = filterArgs(NO_FILTERS, show);
      expect(args.indexOf('--exclude=refs/stash')).toBeGreaterThanOrEqual(0);
      expect(args.slice(args.indexOf('--exclude=refs/stash'), args.indexOf('--all')).every((arg) => arg.startsWith('--exclude='))).toBe(true);
      expect(hiddenRefArgs(show)).toContain('--exclude=refs/stash');
      expect(isHiddenRef('refs/stash', show)).toBe(true);
    }
  });
});

/** @covers REQ-LOG-138 */
describe('UT-LOG-138 — a filter set that lists every commit the one before listed', () => {
  const filtered = { ...NO_FILTERS, users: ['ada@x'], text: 'fix', branches: ['main'], excluded: ['old'] };

  it('counts every condition removed as a removal', () => {
    expect(onlyClears(filtered, withoutDimension(filtered, 'user'))).toBe(true);
    expect(onlyClears(filtered, withoutDimension(filtered, 'branch'))).toBe(true);
    expect(onlyClears(filtered, NO_FILTERS)).toBe(true);
    // The text field emptied: `setFilterText` with '' keeps the regex and case flags.
    expect(onlyClears({ ...filtered, regex: true }, { ...filtered, regex: true, text: '' })).toBe(true);
    // A picker left with nothing chosen.
    expect(onlyClears(filtered, { ...filtered, users: [] })).toBe(true);
    // One of two date bounds removed, either one.
    const dated = { ...filtered, since: '2020-01-02', until: '2020-01-03' };
    expect(onlyClears(dated, { ...dated, since: null })).toBe(true);
    expect(onlyClears(dated, { ...dated, until: null })).toBe(true);
    // One excluded ref taken out of two.
    expect(onlyClears({ ...filtered, excluded: ['old', 'older'] }, filtered)).toBe(true);
    // A value added to a union: the author, ref, path and signature pickers list either value.
    expect(onlyClears(filtered, { ...filtered, users: ['ada@x', 'bob@x'] })).toBe(true);
    expect(onlyClears(filtered, { ...filtered, branches: ['main', 'next'] })).toBe(true);
    expect(onlyClears({ ...filtered, paths: ['a'] }, { ...filtered, paths: ['a', 'b'] })).toBe(true);
    expect(onlyClears({ ...filtered, signatures: ['verified'] }, { ...filtered, signatures: ['verified', 'unverified'] })).toBe(true);
    expect(onlyClears(filtered, filtered)).toBe(true);
  });

  it('does not count a condition added or changed as a removal', () => {
    expect(onlyClears(NO_FILTERS, filtered)).toBe(false);
    expect(onlyClears(filtered, { ...filtered, text: 'fi' })).toBe(false);
    expect(onlyClears(filtered, { ...filtered, users: [], since: '2026-01-01' })).toBe(false);
    expect(onlyClears(filtered, { ...filtered, regex: true })).toBe(false);
    expect(onlyClears({ ...filtered, since: '2020-01-02' }, { ...filtered, since: '2020-01-01' })).toBe(false);
    expect(onlyClears(filtered, { ...filtered, excluded: ['old', 'older'] })).toBe(false);
    // A value taken out of a union narrows it: Ada's or Bob's commits, then Ada's only.
    expect(onlyClears({ ...filtered, users: ['ada@x', 'bob@x'] }, filtered)).toBe(false);
    expect(onlyClears({ ...filtered, branches: ['main', 'next'] }, filtered)).toBe(false);
    expect(onlyClears({ ...filtered, paths: ['a', 'b'] }, { ...filtered, paths: ['a'] })).toBe(false);
    // No ref picked is every ref; picking one narrows.
    expect(onlyClears({ ...filtered, branches: [] }, filtered)).toBe(false);
  });
});

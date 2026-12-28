/**
 * UT-GIT-052 and UT-GIT-054 — what a later git adds is left alone, and nothing Git 3.0 removes is relied on.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMENT_QUERY, commentStringFrom, commentMarkerFor, stripComments } from '../src/core/commit/message.ts';
import { emptyState } from '../src/core/changes/rows.ts';
import { parseTodo, verbShadowedBy, swallowedLine, buildTodo } from '../src/core/rewrite/todo.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function sources(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

/** Lines of `src/` (comments included: a removed command named in a comment is still a plan to use it). */
function offences(patterns) {
  const found = [];
  for (const file of sources(join(ROOT, 'src'))) {
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      for (const [name, pattern] of patterns) {
        if (pattern.test(line)) found.push(`${relative(ROOT, file)}:${index + 1} ${name}: ${line.trim()}`);
      }
    });
  }
  return found;
}

/** REQ-GIT-052: the extension never writes, or names to write, an `extensions.*` key. */
const EXTENSIONS_KEY = [['extensions.* key', /['"`]extensions\.[A-Za-z]/]];

/** @covers REQ-GIT-052 */
describe('UT-GIT-052 — what the extension does not know is never rejected or corrupted', () => {
  it('names no extensions.* key anywhere in src/', () => {
    expect(offences(EXTENSIONS_KEY)).toEqual([]);
  });

  it('the scan can fail: it matches a planted write', () => {
    expect(EXTENSIONS_KEY[0][1].test("['config', 'extensions.objectFormat', 'sha256']")).toBe(true);
    expect(EXTENSIONS_KEY[0][1].test('vscode.extensions.all')).toBe(false);
  });

  it('says on an empty Changes page that git did not read a repository, in the words of git, and not that nothing changed', () => {
    const unread = { label: 'shared', why: "fatal: detected dubious ownership in repository at '//localhost/shared'" };
    const state = emptyState(false, true, 0, false, unread);
    expect([state.text.message, state.text.args]).toEqual(['The changes of {0} could not be read: {1}', [unread.label, unread.why]]);
    expect(state.links.map((link) => link.command)).toEqual(['gongjubao.showGitPanel']);
    // What git says can hold the name of a folder that somebody else chose.
    const hostile = emptyState(false, true, 0, false, { label: 'a\u202eb', why: `fatal: \u001b[31m\u2066x\u2069${'y'.repeat(5000)}` }).text.args;
    expect(hostile[0]).toBe('a⟨U+202E⟩b');
    expect(hostile[1].startsWith('fatal: [31m⟨U+2066⟩x⟨U+2069⟩yyy')).toBe(true);
    expect(hostile[1]).toHaveLength(2000);
    // The filter hides rows that git did read.
    expect(emptyState(false, true, 1, false, unread).text.message).toBe('No conflicted files. The filter hides 1 changed file.');
  });
});

/** REQ-GIT-054: what git 2.56's BreakingChanges.adoc lists for removal in Git 3.0, and `master`. */
const REMOVED = [
  ['git whatchanged', /whatchanged/],
  ['name-rev --stdin', /name-rev.*--stdin|--stdin.*name-rev/],
  ['grafts', /info\/grafts|['"`]grafts/],
  ['$GIT_DIR/branches remotes', /(gitDir|commonDir|GIT_DIR)\b.*['"`/]branches\b/],
  ['core.preferSymlinkRefs', /preferSymlinkRefs/i],
  ['a default branch named master', /['"`](refs\/heads\/)?master['"`]/],
];

/** @covers REQ-GIT-054 */
describe('UT-GIT-054 — ready for Git 3.0', () => {
  it('uses nothing Git 3.0 removes, and assumes no master', () => {
    expect(offences(REMOVED)).toEqual([]);
  });

  it('the scan can fail: each pattern matches a planted use', () => {
    const planted = [
      "['whatchanged', '--oneline']", "['name-rev', '--stdin']", "join(gitDir, 'info/grafts')",
      "join(commonDir, 'branches/origin')", "'core.preferSymlinkRefs'", "const fallback = 'master';",
    ];
    REMOVED.forEach(([name, pattern], index) => expect(pattern.test(planted[index]), name).toBe(true));
    expect(REMOVED[1][1].test("['name-rev', '--name-only', '--refs=refs/heads/*']")).toBe(false);
  });

  it('reads git\'s comment marker: the last of core.commentChar and core.commentString, # when unset', () => {
    expect(COMMENT_QUERY).toEqual(['config', '-z', '--get-regexp', '^core\\.comment(char|string)$']);
    expect(commentStringFrom('')).toBe('#');
    expect(commentStringFrom('core.commentchar\n;\0')).toBe(';');
    expect(commentStringFrom('core.commentstring\n//\0core.commentchar\n;\0')).toBe(';');
    expect(commentStringFrom('core.commentchar\n;\0core.commentstring\n//\0')).toBe('//');
    expect(commentStringFrom('core.commentstring\nauto\0')).toBe('auto');
  });

  it('reads core.commentString only from git 2.45; an older git keeps commentChar alone', () => {
    const both = 'core.commentchar\n;\0core.commentstring\n//\0';
    expect(commentStringFrom(both, true)).toBe('//');
    // Measured: 2.29 and 2.26 ignore commentString.
    expect(commentStringFrom(both, false)).toBe(';');
    expect(commentStringFrom('core.commentstring\n//\0', false)).toBe('#');
  });

  it('an unknown git version gives the marker only when both readings agree, else null (unknown)', () => {
    const both = 'core.commentchar\n;\0core.commentstring\n//\0';
    expect(commentMarkerFor(both, { major: 2, minor: 45, patch: 0 })).toBe('//');
    expect(commentMarkerFor(both, { major: 2, minor: 44, patch: 4 })).toBe(';');
    expect(commentMarkerFor(both, null)).toBeNull();
    expect(commentMarkerFor('core.commentstring\nf\0', null)).toBeNull();
    expect(commentMarkerFor('core.commentstring\n//\0core.commentchar\n;\0', null)).toBe(';');
    expect(commentMarkerFor('core.commentchar\n;\0', null)).toBe(';');
    expect(commentMarkerFor('', null)).toBe('#');
  });

    it('names the verb a comment marker would swallow, and none for the usual ones', () => {
    for (const [marker, verb] of [['f', 'fixup'], ['s', 'squash'], ['r', 'reword'], ['e', 'edit'], ['d', 'drop'], ['p', 'pick'], ['u', 'update-ref'], ['fix', 'fixup']]) {
      expect(verbShadowedBy(marker), marker).toBe(verb);
    }
    for (const marker of ['#', ';', '//', 'auto', 'x']) expect(verbShadowedBy(marker), marker).toBeNull();
    // A marker that extends a verb ("fixup ", "fixup -", "pick 1") is refused as well.
    for (const [marker, verb] of [['fixup ', 'fixup'], ['reword ', 'reword'], ['edit ', 'edit'], ['squash ', 'squash'], ['fixup -', 'fixup'], ['pick 1', 'pick']]) {
      expect(verbShadowedBy(marker), marker).toBe(verb);
    }
    // What the writer would emit with f: the row git reads as a comment.
    expect(buildTodo([{ action: 'fixup', hash: 'abc1234', ref: null, rest: 'x' }]).startsWith('f')).toBe(true);
  });

  it('finds the exact todo row git would read as a comment, an id-prefix marker included', () => {
    const todo = buildTodo([
      { action: 'pick', hash: '1a2b3c4', ref: null, rest: 'one' },
      { action: 'fixup', hash: '9f8e7d6', ref: null, rest: 'two', flag: '-C' },
    ]);
    expect(swallowedLine(todo, 'pick 1')).toBe('pick 1a2b3c4 one');
    expect(swallowedLine(todo, 'pick 9')).toBeNull();
    expect(swallowedLine(todo, 'fixup -')).toBe('fixup -C 9f8e7d6 two');
    expect(swallowedLine(todo, 'fixup ')).toBe('fixup -C 9f8e7d6 two');
    expect(swallowedLine(`  ${todo}`, 'pick')).toBe('  pick 1a2b3c4 one');
    expect(swallowedLine(todo, '#')).toBeNull();
    expect(swallowedLine(todo, 'auto')).toBeNull();
  });

  it('strips the lines git would: the configured marker, and none with auto', () => {
    const message = 'subject\n#123 keep me\n; semi\n// slash\n';
    // Each expectation is what `git commit -F - --cleanup=strip` committed on git 2.56.
    expect(stripComments(message, ';')).toBe('subject\n#123 keep me\n// slash');
    expect(stripComments(message, '//')).toBe('subject\n#123 keep me\n; semi');
    expect(stripComments(message, 'auto')).toBe('subject\n#123 keep me\n; semi\n// slash');
    expect(stripComments(message)).toBe('subject\n; semi\n// slash');
  });

  it('reads a rebase todo whose comments use the configured marker', () => {
    // As git 2.56 wrote it with core.commentChar=; (measured).
    const todo = 'pick eb204c7 # a ; empty\npick 465d7e4 # b ; empty\n\n; Rebase 27b2895..465d7e4 onto 27b2895 (2 commands)\n;\n; Commands:\n';
    const parsed = parseTodo(todo, ';');
    expect(parsed.rows.map((row) => row.hash)).toEqual(['eb204c7', '465d7e4']);
    expect(parsed.unrepresented).toEqual([]);
    // The control: read with the old fixed `#`, the comment block is "rows this editor cannot show".
    expect(parseTodo(todo).unrepresented.length).toBeGreaterThan(0);
    // With auto, git writes `#`.
    expect(parseTodo('pick abc1234 x\n# Rebase\n', 'auto').unrepresented).toEqual([]);
  });
});

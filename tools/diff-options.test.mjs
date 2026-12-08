/**
 * Diff options and external tools — UT-DIF-020, UT-DIF-023.
 *
 * `IT-DIF-*` and `E2E-DIF-022` need a host; `IT-DIF-023` is in `tests/integration/default/external-tools.test.ts`.
 */

import { describe, it, expect } from 'vitest';
import { settingProperties } from './manifest.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  IGNORE_POLICIES, IGNORE_POLICY_LABELS, ignorePolicyArgs, isIgnorePolicy,
  DIFF_SURFACES, surfaceStateKey,
  PANE_TITLES, yoursColumn, theirsColumn,
  policyFor,
} from '../src/core/diff/options.ts';
import { changedFilesArgs, rangeFilesArgs } from '../src/core/log/files.ts';
import {
  substituteArgs, toolsFor, isExternalTool, readTools, exitCodePolicy, programOnPath,
  MERGE_SUCCEEDED_QUESTION,
} from '../src/core/diff/external.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

/**
 * REQ-DIF-022's verified diff keys (the default keymap), mapped to VS Code's *native* diff
 * navigation: those already work in every diff editor, including ones this extension did not
 * open. The manifest's keybindings are the implementation; this table is what they must match.
 */
const KEYMAP_DIFF_KEYS = [
  { key: 'f7', command: 'workbench.action.compareEditor.nextChange', action: 'NextDiff' },
  { key: 'shift+f7', command: 'workbench.action.compareEditor.previousChange', action: 'PreviousDiff' },
  { key: 'alt+shift+right', command: 'workbench.action.compareEditor.nextChange', action: 'Diff.NextChange' },
  { key: 'alt+shift+left', command: 'workbench.action.compareEditor.previousChange', action: 'Diff.PrevChange' },
  { key: 'ctrl+shift+tab', command: 'workbench.action.compareEditor.focusOtherSide', action: 'Diff.FocusOppositePane' },
];

/** @covers REQ-DIF-020 */
describe('UT-DIF-020 — the policy reaches the Log\'s file lists', () => {
  // The policy was stored and read by nothing.
  it('prefers the surface\'s own pick, then the setting, then none', () => {
    expect(policyFor('whitespace', 'trim')).toBe('whitespace');
    expect(policyFor(undefined, 'trim')).toBe('trim');
    expect(policyFor('nonsense', undefined)).toBe('none');
  });

  it('puts the flags before the end of options', () => {
    const args = changedFilesArgs('abc', ignorePolicyArgs('whitespaceAndEmptyLines'));
    expect(args.slice(0, args.indexOf('--end-of-options'))).toEqual(
      expect.arrayContaining(['-w', '--ignore-blank-lines']));
    expect(args.at(-1)).toBe('abc');
    expect(rangeFilesArgs('a', 'b', ['-b'])).toEqual(['diff', '--name-status', '-z', '-M', '-b', '--end-of-options', 'a', 'b']);
    expect(changedFilesArgs('abc')).not.toContain('-w');
  });
});

describe('UT-DIF-020 — the whitespace policy changes the comparison, not the rendering', () => {
  it('offers the four verified policies', () => {
    expect(IGNORE_POLICIES).toEqual(['none', 'trim', 'whitespace', 'whitespaceAndEmptyLines']);
    expect(IGNORE_POLICY_LABELS.none).toBe('Do not ignore');
    expect(IGNORE_POLICY_LABELS.whitespaceAndEmptyLines).toBe('Ignore whitespaces and empty lines');
  });

  it('maps each policy to the flags measured to produce it', () => {
    // Measured on git 2.55 against one file edited to add leading spaces, an internal tab
    // and a blank line, reading `git diff --numstat`:
    //   (no flag)                3  2
    //   -b                       2  1
    //   -w                       1  0
    //   -w --ignore-blank-lines  no change reported at all
    // Four genuinely different answers, which is why there are four policies.
    expect(ignorePolicyArgs('none')).toEqual([]);
    expect(ignorePolicyArgs('trim')).toEqual(['-b']);
    expect(ignorePolicyArgs('whitespace')).toEqual(['-w']);
    expect(ignorePolicyArgs('whitespaceAndEmptyLines')).toEqual(['-w', '--ignore-blank-lines']);
  });

  it('does not use --ignore-space-at-eol for trim, though the name fits better', () => {
    // Measured: on the same file it reported 3/2 — identical to no flag — because it
    // ignores only *trailing* whitespace, while the specification's `Trim whitespaces` trims both
    // ends. `-b` behaves as the label promises; the better-sounding flag does not.
    expect(ignorePolicyArgs('trim')).not.toContain('--ignore-space-at-eol');
  });

  it('rejects a policy name it does not know', () => {
    expect(isIgnorePolicy('whitespace')).toBe(true);
    expect(isIgnorePolicy('ignoreEverything')).toBe(false);
    expect(isIgnorePolicy(undefined)).toBe(false);
  });
});

/** @covers REQ-DIF-021, REQ-DIF-022 */
describe('UT-DIF-021 — remembered per surface, and the optional keymap', () => {
  it('keeps a separate key for each of the three surfaces', () => {
    // The useful default genuinely differs: reviewing a commit you want to see
    // everything, while reading blame you rarely want a reformat commit in the way.
    expect(DIFF_SURFACES).toEqual(['log', 'commit', 'blame']);
    const keys = DIFF_SURFACES.map(surfaceStateKey);
    expect(new Set(keys).size).toBe(3);
    expect(surfaceStateKey('blame')).toContain('blame');
  });

  it('leaves the verified diff keys to VS Code, now that the keymap profile is gone', () => {
    // REQ-CMD-030 withdrawn: the profile that bound these to the native
    // diff commands is removed, so the manifest must bind none of them — the F7 key and Ctrl+Shift+Tab
    // keep their VS Code meaning, and no setting can turn them into something else.
    const bound = manifest.contributes.keybindings.filter(
      (binding) => KEYMAP_DIFF_KEYS.some((row) => row.key === binding.key));
    expect(bound).toEqual([]);
    expect(Object.keys(settingProperties(manifest)).filter((key) => key.startsWith('gongjubao.keymap.'))).toEqual([]);
  });
});

/** @covers REQ-DIF-023 */
describe('UT-DIF-023 — external tools', () => {
  // Node on Windows looks for a bare program name in the child's working folder (the repository)
  // before PATH, so a repository's `bcompare.exe` or `scalar.exe` would run in place of the user's.
  it('runs a tool named without a folder from PATH, never from the repository', () => {
    const present = new Set(['C:\\Tools/bcompare.exe', 'C:\\repo/scalar.exe', '/usr/bin/difftool']);
    const isExecutable = (path) => present.has(path);
    expect(programOnPath('bcompare', 'C:\\Tools;C:\\bin', isExecutable, 'win32')).toBe('C:\\Tools/bcompare.exe');
    // Only in the repository folder, which is not on PATH: nothing to run.
    expect(programOnPath('scalar', 'C:\\bin', isExecutable, 'win32')).toBeNull();
    expect(programOnPath('difftool', '/usr/local/bin:/usr/bin', isExecutable, 'linux')).toBe('/usr/bin/difftool');
    // A path the user wrote is used as written.
    expect(programOnPath('C:\\Tools\\bcompare.exe', '', isExecutable, 'win32')).toBe('C:\\Tools\\bcompare.exe');
    expect(programOnPath('/opt/difftool/bin/difftool', '', isExecutable, 'linux')).toBe('/opt/difftool/bin/difftool');
  });

  it('takes on Windows the first program a spawn without a shell can start, in PATHEXT order', () => {
    // A `.cmd` cannot be spawned without a shell (EINVAL), so an earlier folder's `bcompare.cmd` must not hide
    // a later folder's `bcompare.exe`. In one folder, PATHEXT's order decides between `.com` and `.exe`.
    const present = new Set(['C:\\a/bcompare.cmd', 'C:\\b/bcompare.exe', 'C:\\c/tool.exe', 'C:\\c/tool.com']);
    const isExecutable = (path) => present.has(path);
    expect(programOnPath('bcompare', 'C:\\a;C:\\b', isExecutable, 'win32', '.COM;.EXE;.BAT;.CMD')).toBe('C:\\b/bcompare.exe');
    expect(programOnPath('tool', 'C:\\c', isExecutable, 'win32', '.COM;.EXE;.BAT;.CMD')).toBe('C:\\c/tool.com');
    expect(programOnPath('tool', 'C:\\c', isExecutable, 'win32', '.EXE;.COM')).toBe('C:\\c/tool.exe');
    expect(programOnPath('tool.exe', 'C:\\c', isExecutable, 'win32', '.COM;.EXE')).toBe('C:\\c/tool.exe');
  });

  it('never runs a program from a relative PATH entry or a relative path, which resolve in the repository', () => {
    // The spawn's working folder is the repository root, so `.` or `node_modules/.bin` on PATH, or a command
    // `./tool` or `bin/tool`, would start the repository's own program.
    const present = new Set(['./difftool', 'node_modules/.bin/difftool', '/usr/bin/difftool', 'C:\\repo/tool.exe']);
    const isExecutable = (path) => present.has(path);
    expect(programOnPath('difftool', '.:node_modules/.bin:/usr/bin', isExecutable, 'linux')).toBe('/usr/bin/difftool');
    expect(programOnPath('difftool', '.:node_modules/.bin', isExecutable, 'linux')).toBeNull();
    expect(programOnPath('tool', '.;repo', isExecutable, 'win32', '.EXE')).toBeNull();
    expect(programOnPath('./difftool', '/usr/bin', isExecutable, 'linux')).toBeNull();
    expect(programOnPath('bin/difftool', '/usr/bin', isExecutable, 'linux')).toBeNull();
    expect(programOnPath('tools\\tool.exe', '', isExecutable, 'win32')).toBeNull();
  });

  const difftool = { name: 'difftool', command: 'difftool', args: ['%1', '%2'] };

  it('substitutes the four verified placeholders', () => {
    expect(substituteArgs(['%1', '%2', '%3', '%4'], {
      left: '/tmp/a', right: '/tmp/b', base: '/tmp/base', output: '/tmp/out',
    })).toEqual(['/tmp/a', '/tmp/b', '/tmp/base', '/tmp/out']);
  });

  it('launches difftool with the right two files — the acceptance, verbatim', () => {
    expect(substituteArgs(difftool.args, { left: '/tmp/left.ts', right: '/tmp/right.ts' }))
      .toEqual(['/tmp/left.ts', '/tmp/right.ts']);
  });

  it('empties a placeholder with no file rather than leaving the literal', () => {
    // A tool handed the text `%3` would try to open a file by that name and fail in a way
    // that looks like the tool's bug rather than a missing base version.
    expect(substituteArgs(['%1', '%3'], { left: 'a', right: 'b' })).toEqual(['a', '']);
  });

  it('substitutes per argument, never into one command line', () => {
    // Joining is what makes quoting matter, and quoting is what goes wrong. A path with a
    // space stays one argument.
    const args = substituteArgs(['--left=%1', '%2'], { left: '/tmp/a b.ts', right: '/tmp/c;d.ts' });
    expect(args).toEqual(['--left=/tmp/a b.ts', '/tmp/c;d.ts']);
    expect(args).toHaveLength(2);
  });

  it('substitutes in one pass: a file name is taken as written, never read as a pattern or a placeholder', () => {
    // `$$`, `$&` and `` $` `` are replacement patterns of `String.replace`; a `%2` in a substituted name is text.
    expect(substituteArgs(['%1', '%2'], { left: '/tmp/a$$b', right: '/tmp/c$&d' })).toEqual(['/tmp/a$$b', '/tmp/c$&d']);
    expect(substituteArgs(['x%1', '%3'], { left: '/tmp/e$`f', right: 'r', base: "/tmp/g$'h" })).toEqual(['x/tmp/e$`f', "/tmp/g$'h"]);
    expect(substituteArgs(['%1', '%2'], { left: '/tmp/50%2 off', right: '/tmp/r%1' })).toEqual(['/tmp/50%2 off', '/tmp/r%1']);
  });

  it('picks tools by extension, and treats an empty list as any file', () => {
    const tools = [
      { ...difftool, name: 'images', extensions: ['png', '.jpg'] },
      { ...difftool, name: 'any' },
    ];
    expect(toolsFor(tools, 'a.png').map((tool) => tool.name)).toEqual(['images', 'any']);
    expect(toolsFor(tools, 'a.ts').map((tool) => tool.name)).toEqual(['any']);
    expect(toolsFor(tools, 'noextension').map((tool) => tool.name)).toEqual(['any']);
  });

  it('skips a malformed entry instead of throwing on the whole table', () => {
    // The table is `object[]` from a settings file, so it may be anything. One bad row
    // should not stop the other rows working, and must not stop the diff.
    expect(readTools([difftool, null, 'nonsense', { name: 'x' }, { ...difftool, args: [1] }]))
      .toEqual([difftool]);
    expect(readTools(undefined)).toEqual([]);
    expect(isExternalTool(difftool)).toBe(true);
    expect(isExternalTool({ name: '', command: 'x', args: [] })).toBe(false);
  });

  it('asks whether the merge succeeded unless the tool is trusted', () => {
    // Several tools exit 0 when their window is closed without saving; treating that as
    // success would mark a conflict resolved that is not.
    expect(exitCodePolicy(difftool)).toBe('ask');
    expect(exitCodePolicy({ ...difftool, trustExitCode: false })).toBe('ask');
    expect(exitCodePolicy({ ...difftool, trustExitCode: true })).toBe('trust');
    expect(MERGE_SUCCEEDED_QUESTION).toContain('successfully');
  });
});

/** @covers REQ-DIF-030, REQ-DIF-031 */
describe('UT-DIF-031 — the three-way viewer pane roles', () => {
  it('uses the four pane titles, Yours and Theirs for the sides (DESIGN.md D1 A)', () => {
    expect(PANE_TITLES).toEqual({
      ours: 'Yours',
      base: 'Base version',
      theirs: 'Theirs',
      result: 'Result',
    });
  });

  it('names the branch in the merge tool columns', () => {
    expect(yoursColumn('main')).toBe('Yours (main)');
    expect(theirsColumn('feature/x')).toBe('Theirs (feature/x)');
  });
});

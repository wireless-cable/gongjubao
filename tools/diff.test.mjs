/**
 * The diff plumbing — UT-DIF-002, UT-DIF-004, UT-DIF-012.
 *
 * @covers REQ-DIF-002, REQ-DIF-004, REQ-DIF-010, REQ-DIF-012
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  SCHEME, HEAD, INDEX, WORKING, showSpec, shortRev, diffTitle, diffTooltip, encodeQuery, decodeQuery, renameProbeArgs, formerPath, isOptionLike, END_OF_OPTIONS, reasonFor,
} from '../src/core/diff/revision.ts';
import { parseSpecTable } from './spec.mjs';
import { COMPARISON_COMMANDS } from '../src/core/diff/commands.ts';
import { sameDocument } from '../tests/integration/support/spec-tables.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const comparisons = readFileSync(join(ROOT, 'src', 'diff', 'comparisons.ts'), 'utf8');
const commit = (rev) => ({ kind: 'commit', rev });

/** @covers REQ-DIF-002 */
describe('UT-DIF-002 — virtual documents, never temp files', () => {
  it('encodes repository, revision and path into the URI', () => {
    const ref = { repositoryRoot: '/w/app', path: 'src/a.ts', revision: commit('a1b2c3d') };
    const query = new URLSearchParams(encodeQuery(ref));
    expect(query.get('root')).toBe('/w/app');
    expect(query.get('kind')).toBe('commit');
    expect(query.get('rev')).toBe('a1b2c3d');
  });

  it('round-trips', () => {
    const ref = { repositoryRoot: '/w/app', path: 'src/a.ts', revision: commit('a1b2c3d') };
    expect(decodeQuery('/src/a.ts', encodeQuery(ref))).toEqual(ref);
    expect(decodeQuery('/src/a.ts', encodeQuery({ ...ref, revision: INDEX })).revision).toEqual(INDEX);
  });

  it('gives the same revision and path one URI, so one document is reused', () => {
    const a = { repositoryRoot: '/w/app', path: 'src/a.ts', revision: commit('a1b2c3d') };
    const b = { repositoryRoot: '/w/app', path: 'src/a.ts', revision: commit('a1b2c3d') };
    expect(sameDocument(a, b)).toBe(true);
    expect(sameDocument(a, { ...a, revision: commit('e4f5g6h') })).toBe(false);
    expect(sameDocument(a, { ...a, path: 'src/b.ts' })).toBe(false);
  });

  it('reads a staged version from the index rather than from disk', () => {
    expect(showSpec(INDEX, 'src/a.ts')).toBe(':0:src/a.ts');
    expect(showSpec(HEAD, 'src/a.ts')).toBe('HEAD:src/a.ts');
    expect(showSpec(commit('a1b2c3d'), 'src/a.ts')).toBe('a1b2c3d:src/a.ts');
  });

  it('has no spec for the working tree, which is read from disk', () => {
    expect(showSpec(WORKING, 'src/a.ts')).toBeNull();
  });

  it('uses one dedicated scheme', () => {
    expect(SCHEME).toBe('gongjubao-git');
  });
});

/** @covers REQ-DIF-004 */
describe('UT-DIF-004 — titles identify both sides', () => {
  it('distinguishes a revision against the working tree from one against another revision', () => {
    // The acceptance criterion, literally.
    const vsWorking = diffTitle('src/a.ts', commit('a1b2c3d'), WORKING);
    const vsOther = diffTitle('src/a.ts', commit('a1b2c3d'), commit('e4f5g6a'));
    expect(vsWorking).not.toBe(vsOther);
    expect(vsWorking).toBe('a.ts (a1b2c3d ↔ Local)');
    expect(vsOther).toBe('a.ts (a1b2c3d ↔ e4f5g6a)');
  });

  it('abbreviates a hash to seven characters but leaves a ref name alone', () => {
    expect(shortRev(commit('a1b2c3d4e5f6a7b8c9d0'))).toBe('a1b2c3d');
    expect(shortRev(commit('feature/log-filters'))).toBe('feature/log-filters');
    expect(shortRev(INDEX)).toBe('Staged');
    expect(shortRev(WORKING)).toBe('Local');
  });

  it('uses the basename, not the whole path, so the tab stays readable', () => {
    expect(diffTitle('a/very/deep/path/file.ts', HEAD, WORKING)).toBe('file.ts (HEAD ↔ Local)');
  });

  it('names the former path when a rename was followed', () => {
    expect(diffTitle('src/new.ts', commit('a1b2c3d'), WORKING, 'src/old.ts'))
      .toBe('new.ts ← old.ts (a1b2c3d ↔ Local)');
  });

  it('puts the full paths and revisions in the tooltip', () => {
    const tooltip = diffTooltip('src/new.ts', commit('a1b2c3d'), WORKING, 'src/old.ts');
    expect(tooltip).toContain('src/old.ts — revision a1b2c3d');
    expect(tooltip).toContain('src/new.ts — local');
  });
});

/** @covers REQ-DIF-012 */
describe('UT-DIF-012 — comparisons follow renames', () => {
  /** Real `git diff -M --name-status -z` output: R<score>, old path, new path. */
  const records = ['M', 'untouched.ts', 'R100', 'src/old.ts', 'src/new.ts', 'A', 'added.ts'];

  it('asks git to detect renames', () => {
    expect(renameProbeArgs('a1b2c3d', 'HEAD')).toEqual([
      'diff', '-M', '--name-status', '-z', '--end-of-options', 'a1b2c3d', 'HEAD',
    ]);
  });

  // A ref name may begin with `-`. `git branch` refuses to create one; the plumbing does
  // not, and `for-each-ref --format=%(refname:short)` — which fills the branch picker —
  // echoes it verbatim. Measured on git 2.55: passed where a revision belongs,
  // `--output=<path>` overwrote that file and the command exited 0. With
  // `--end-of-options` first, the file was untouched.
  it('stops git reading a revision as an option', () => {
    const argv = renameProbeArgs('--output=/home/you/.bashrc', 'HEAD');
    expect(argv.indexOf(END_OF_OPTIONS)).toBeLessThan(argv.indexOf('--output=/home/you/.bashrc'));
    // `--` would not do it: that separates paths from revisions, not options from either.
    expect(argv).not.toContain('--');
  });

  it('recognises a revision git would read as an option', () => {
    expect(isOptionLike('--output=/tmp/x')).toBe(true);
    expect(isOptionLike('-e')).toBe(true);
    expect(isOptionLike('main')).toBe(false);
    expect(isOptionLike('release-1.0')).toBe(false);
    expect(isOptionLike('a1b2c3d')).toBe(false);
  });

  it('finds the former path of a renamed file', () => {
    expect(formerPath(records, 'src/new.ts')).toBe('src/old.ts');
  });

  it('returns null for a file that was not renamed', () => {
    expect(formerPath(records, 'untouched.ts')).toBeNull();
    expect(formerPath(records, 'added.ts')).toBeNull();
  });

  it('does not mistake the old path for a record of its own', () => {
    // The three fields are consumed together; treating the old path as a status would
    // desynchronise every record after it.
    expect(formerPath(records, 'src/old.ts')).toBeNull();
  });

  it('handles several renames in one listing', () => {
    const many = ['R100', 'a.ts', 'b.ts', 'R80', 'c.ts', 'd.ts'];
    expect(formerPath(many, 'b.ts')).toBe('a.ts');
    expect(formerPath(many, 'd.ts')).toBe('c.ts');
  });

  it('copes with an empty listing', () => {
    expect(formerPath([], 'a.ts')).toBeNull();
    expect(formerPath([''], 'a.ts')).toBeNull();
  });
});

/** @covers REQ-DIF-010 */
describe('UT-DIF-010 — the comparison command set', () => {
  const specified = parseSpecTable('> **REQ-DIF-010', '> **Requirement:** All of the above');

  it('reads all eight rows from the specification', () => {
    expect(specified).toHaveLength(8);
  });

  it.each(parseSpecTable('> **REQ-DIF-010', '> **Requirement:** All of the above').map((row) => [row[0], row[1]]))(
    'implements %s',
    (_title, action) => {
      // The action id is the stable identity; the title varies with wording.
      //
      // Asserted against the exported mapping, not against the file's source text. The
      // text form passed if the id appeared anywhere in `comparisons.ts` — in a comment,
      // in a different row, in a string that had nothing to do with it — and it made the
      // mapping table read as dead code to every scan, because no identifier referenced
      // it. Now the table is genuinely used and the assertion is about the mapping.
      const first = action.split(' / ')[0].replace(/`/g, '').trim();
      expect(COMPARISON_COMMANDS.map((command) => command.action)).toContain(first);
    },
  );

  it('maps every comparison command to a contributed one', () => {
    const declared = new Set(manifest.contributes.commands.map((command) => command.command));
    for (const command of COMPARISON_COMMANDS) {
      expect(declared.has(command.id), command.id).toBe(true);
    }
  });

  it('contributes every command to the palette', () => {
    const palette = new Set(manifest.contributes.menus.commandPalette.map((entry) => entry.command));
    for (const id of [
      'gongjubao.showDiff', 'gongjubao.compareWithBranch', 'gongjubao.compareWithRevision',
      'gongjubao.compareWithLatest', 'gongjubao.compareWithLocal', 'gongjubao.compareBeforeWithLocal',
      'gongjubao.compareVersions', 'gongjubao.showDiffInNewWindow', 'gongjubao.compareWithClipboard',
    ]) {
      expect(palette, id).toContain(id);
    }
  });

  it('binds Show Diff to the verified Ctrl+D', () => {
    const binding = manifest.contributes.keybindings.find((k) => k.command === 'gongjubao.showDiff');
    expect(binding).toMatchObject({ key: 'ctrl+d', mac: 'cmd+d' });
  });

  it('offers comparisons on the editor context menu as well as the tree', () => {
    // REQ-EDT-040 moved these behind the single Git submenu the editor menu carries, so
    // reachability is now one level down rather than at the top of the context menu.
    const [entry] = manifest.contributes.menus['editor/context'];
    expect(entry.submenu).toBe('gongjubao.git');
    const editor = manifest.contributes.menus[entry.submenu].map((item) => item.command);
    expect(editor).toContain('gongjubao.showDiff');
    expect(editor).toContain('gongjubao.compareWithClipboard');
  });
});

/**
 * @covers REQ-DIF-044
 *
 * The guard, not the cause. Show Diff and Show Staged Version could fail with an unexpected
 * error whose cause is not known — so this turns whatever it is into a sentence naming the
 * comparison rather than a stack trace naming `vscode.diff`.
 */
describe('UT-DIF-044 — a failure a user can read', () => {
  it('takes the message off an Error', () => {
    expect(reasonFor(new Error('Cannot add model because it already exists!')))
      .toBe('Cannot add model because it already exists!');
  });

  it('survives everything a rejection is allowed to be', () => {
    // `catch` gives `unknown`, and a thrown non-`Error` is not exotic here: the platform
    // rejects with strings, and `executeCommand` can reject with a bare object. A guard that
    // assumed `Error` would throw inside the handler that exists to stop a throw.
    expect(reasonFor('a plain string')).toBe('a plain string');
    expect(reasonFor({ toString: () => 'an object' })).toBe('an object');
    expect(reasonFor(undefined)).toBe('undefined');
    expect(reasonFor(null)).toBe('null');
  });

  it('says something rather than nothing when the reason is empty', () => {
    // An error whose message is blank renders as "Could not open X: " — a sentence that
    // stops mid-thought, which reads as a defect in the message rather than in the diff.
    expect(reasonFor(new Error(''))).toBe('the editor gave no reason');
    expect(reasonFor('   ')).toBe('the editor gave no reason');
  });

  it('bounds what reaches a notification', () => {
    // The message goes into a notification, and an unbounded one from a rejected promise
    // makes a dialog nobody can dismiss.
    const long = reasonFor(new Error('x'.repeat(5_000)));
    expect(long.length).toBeLessThanOrEqual(201);
    expect(long.endsWith('…')).toBe(true);
  });
});

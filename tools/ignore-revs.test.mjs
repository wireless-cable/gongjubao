/**
 * Ignore a revision (REQ-BLM-034) — UT-BLM-034.
 *
 * The ignore-revs file is the team's, committed beside the code, so what this writes into it has
 * to be what git reads back: one full hash per line, the comments left as they were, and no
 * second line for a hash already there.
 */

import { describe, it, expect } from 'vitest';
import { ignoredRevisions, addRevision } from '../src/core/blame/ignore-revs.ts';
import { COMMIT_MENU } from '../src/core/log/commit-menu.ts';
import { isMenuCommand, invocationFor } from '../src/core/log/menu.ts';
import { HISTORY_MENU, historyMenuInvocation } from '../src/core/history/protocol.ts';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sources = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
});

const A = 'a'.repeat(40);
const B = '0123456789abcdef0123456789abcdef01234567';
const SHA256 = 'c'.repeat(64);

describe('UT-BLM-034 — the ignore-revs file: read, appended to, and the row actions', () => {
  it('reads the hashes as git does: comments and blank lines skipped, a trailing comment cut', () => {
    const text = `# Reformat with prettier\n${A}\n\n  ${B}  # the second one\n#${SHA256}\nnot-a-hash\n`;
    expect([...ignoredRevisions(text)]).toEqual([A, B]);
    expect([...ignoredRevisions(`${SHA256.toUpperCase()}\r\n`)]).toEqual([SHA256]);
    // An abbreviation is not something git reads from this file, so it marks nothing.
    expect(ignoredRevisions('abcdef12\n').size).toBe(0);
  });

  it('appends one full hash on a line of its own, keeping what was there', () => {
    const before = `# Formatting commits\n${A}`;
    expect(addRevision(before, B)).toEqual({ text: `${before}\n${B}\n`, added: true });
    expect(addRevision('', B)).toEqual({ text: `${B}\n`, added: true });
    expect(addRevision(`# only a comment\n`, B)).toEqual({ text: `# only a comment\n${B}\n`, added: true });
  });

  it('follows the file\'s line endings', () => {
    expect(addRevision(`${A}\r\n`, B).text).toBe(`${A}\r\n${B}\r\n`);
  });

  it('adds nothing for a hash already listed, in any case or with a comment after it', () => {
    for (const text of [`${B}\n`, `${B.toUpperCase()}\n`, `  ${B} # big rename\n`]) {
      expect(addRevision(text, B)).toEqual({ text, added: false });
    }
    // A hash in a comment is not listed: git does not read it, so it is added.
    expect(addRevision(`# ${B}\n`, B).added).toBe(true);
  });

  it('refuses anything but a full hash', () => {
    for (const hash of ['abcdef12', 'HEAD', `${B}\n${A}`, `${B} # x`, '']) {
      expect(() => addRevision('', hash)).toThrow();
    }
  });

  it('offers both actions on a Log row, for any number of commits', () => {
    for (const id of ['gongjubao.addToIgnoreRevsFile', 'gongjubao.ignoreRevisionForSession']) {
      const item = COMMIT_MENU.find((entry) => entry.id === id);
      expect(item?.selection).toBe('any');
      expect(isMenuCommand(id)).toBe(true);
      expect(invocationFor({ command: id, hash: A }, [B, A])).toEqual({ command: id, args: [A, B] });
    }
  });

  it('offers both actions on a History row, with the row\'s file', () => {
    for (const id of ['gongjubao.addToIgnoreRevsFile', 'gongjubao.ignoreRevisionForSession']) {
      expect(HISTORY_MENU.some((entry) => entry.id === id)).toBe(true);
      expect(historyMenuInvocation(id, A, 'src/a.ts', 'file:///r/src/a.ts')).toEqual({ command: id, args: [A, 'file:///r/src/a.ts'] });
    }
  });

  it('gives every blame the same options: the editor\'s and the comparisons\' strips through blameOptions alone', () => {
    // Every blame respects the ignore file: one function builds every blame's options, so no strip builds
    // its arguments without the ignore-revs file and the session list.
    const callers = {};
    for (const file of sources(join(ROOT, 'src'))) {
      const path = relative(ROOT, file);
      const text = readFileSync(file, 'utf8');
      if (path.startsWith('src/core/blame/')) continue;
      if (/\bblameArgs\(|\brevisionBlameArgs\(/.test(text)) callers[path] = text;
      // Nobody spells a blame command of their own.
      expect(text, path).not.toMatch(/\[\s*'blame'\s*,/);
    }
    expect(Object.keys(callers).sort()).toEqual(['src/blame/annotations.ts', 'src/blame/revision-blame.ts']);
    for (const [path, text] of Object.entries(callers)) {
      expect(text, path).toMatch(/const options = await blameOptions\(/);
      expect(text, path).toMatch(/(?:blameArgs|revisionBlameArgs)\([^)]*\boptions\b/);
    }
  });
});

describe('UT-BLM-034 — a strip keeps the newest blame it asked for', () => {
  it('drops an older ask that settles after a newer one: its strip would show what the options were before', async () => {
    const { newestOnly } = await import('../src/core/blame/strip.ts');
    const ask = newestOnly();
    let release;
    const old = ask(() => new Promise((resolve) => { release = resolve; }));
    const fresh = ask(async () => 'with the ignore-revs file');
    expect(await fresh).toBe('with the ignore-revs file');
    release('without it');
    expect(await old).toBeUndefined();
  });

  it('keeps every ask that is still the newest when it settles', async () => {
    const { newestOnly } = await import('../src/core/blame/strip.ts');
    const ask = newestOnly();
    expect(await ask(async () => 1)).toBe(1);
    expect(await ask(async () => 2)).toBe(2);
  });

  it('is what the side-by-side, three-pane and merge views go through', () => {
    for (const file of ['src/diff/side-by-side-blame.ts', 'src/conflicts/merge-editor.ts']) {
      expect(readFileSync(join(ROOT, file), 'utf8'), file).toMatch(/newestOnly\(\)/);
    }
  });
});

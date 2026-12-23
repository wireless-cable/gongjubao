/**
 * UT-CMT-090 — the Changes view as webview rows.
 *
 * @covers REQ-CMT-090
 */

import { describe, it, expect } from 'vitest';
import { visibleRows, groupMark, inlineActionsFor, rowContext, rowIdOf, dividers, emptyState } from '../src/core/changes/rows.ts';

const file = (id, section = 'unstaged') => ({ kind: 'file', id, label: id, path: id, section, children: [] });
const dir = (id, children, section = 'unstaged') => ({ kind: 'directory', id, label: id, path: id, section, children });
const section = (id, children) => ({ kind: 'section', id: `section:${id}`, label: id, path: '', section: id, children });

/** @covers REQ-CMT-090 */
describe('UT-CMT-090 — rows, marks, inline actions and the menu context', () => {
  const roots = [
    section('staged', [file('s1', 'staged')]),
    section('unstaged', [dir('src', [file('src/a'), file('src/b')]), file('top')]),
  ];

  it('lists what is visible, with each row\'s level, place and open state, as a tree reader needs', () => {
    const open = new Set(['section:staged', 'section:unstaged', 'src']);
    const rows = visibleRows(roots, (node) => open.has(node.id));
    expect(rows.map((row) => [row.node.id, row.level, row.position, row.siblings, row.expanded])).toEqual([
      ['section:staged', 1, 1, 2, true],
      ['s1', 2, 1, 1, null],
      ['section:unstaged', 1, 2, 2, true],
      ['src', 2, 1, 2, true],
      ['src/a', 3, 1, 2, null],
      ['src/b', 3, 2, 2, null],
      ['top', 2, 2, 2, null],
    ]);
    open.delete('src');
    expect(visibleRows(roots, (node) => open.has(node.id)).map((row) => row.node.id)).not.toContain('src/a');
  });

  it('marks a group ✓ when every file is, empty when none is, and – between', () => {
    const marks = { 'src/a': 'checked', 'src/b': 'unchecked', top: 'mixed', s1: 'checked' };
    const mark = (node) => marks[node.id];
    expect(groupMark(roots[0], mark)).toBe('checked');
    expect(groupMark(roots[1].children[0], mark)).toBe('mixed');
    expect(groupMark(dir('d', [file('x'), file('y')]), () => 'unchecked')).toBe('unchecked');
    expect(groupMark(dir('d', [file('x')]), () => 'mixed')).toBe('mixed');
    expect(groupMark(dir('empty', []), mark)).toBe('unchecked');
  });

  it('offers the tree\'s inline actions, in its order', () => {
    const names = (viewItem) => inlineActionsFor(viewItem).map((action) => action.command.replace('gongjubao.', ''));
    expect(names('file.modified')).toEqual(['showLocalVersion', 'rollback', 'stashRow', 'stage']);
    expect(names('file.modified.staged')).toEqual(['showLocalVersion', 'rollback', 'unstage']);
    expect(names('section.unversioned')).toEqual(['deleteUntracked', 'stage']);
    // REQ-CNF-034: a conflict row merges or takes a side.
    expect(names('file.conflicted')).toEqual(['showLocalVersion', 'openMergeEditor', 'acceptYours', 'acceptTheirs']);
    // The Compared section went to the Compare view (REQ-DIF-114), which draws Close on its roots.
    expect(names('compared.section')).toEqual([]);
  });

  it('hands the webview menu the row\'s context value and id, and reads the id back', () => {
    const context = rowContext(file('src/a').id, 'file.modified');
    expect(context).toEqual({ webviewSection: 'row', viewItem: 'file.modified', rowId: 'src/a', preventDefaultContextMenuItems: true });
    expect(rowIdOf({ ...context, webview: 'gongjubao.changes' })).toBe('src/a');
    expect(rowIdOf(file('src/a'))).toBeNull();
    expect(rowIdOf(undefined)).toBeNull();
  });
});

/** @covers REQ-CMT-091 */
describe('UT-CMT-090 — the Staged band and the line after it (REQ-CMT-091)', () => {
  it('draws the line above the first top-level row after Staged, and nowhere else', () => {
    const rows = [
      { level: 1, staged: true }, { level: 2, staged: true },
      { level: 1, staged: false }, { level: 2, staged: false }, { level: 1, staged: false },
    ];
    expect(dividers(rows)).toEqual([false, false, true, false, false]);
  });

  it('draws no line with nothing staged, or with only Staged', () => {
    expect(dividers([{ level: 1, staged: false }, { level: 1, staged: false }])).toEqual([false, false]);
    expect(dividers([{ level: 1, staged: true }, { level: 2, staged: true }])).toEqual([false, false]);
  });

  it('reads each row a bounded number of times, one pass over the rows, not one pass a row', () => {
    // B with 50 000 files: Staged's rows, then Unstaged's, each a root over folders over files.
    const shape = (staged) => [{ level: 0, staged }, { level: 1, staged }, ...Array.from({ length: 2_000 }, (_, at) => ({ level: at % 5 === 0 ? 2 : 3, staged }))];
    const rows = [...shape(true), ...shape(false)];
    let reads = 0;
    const counted = new Proxy(rows, { get(target, key, receiver) { if (typeof key === 'string' && /^\d+$/.test(key)) reads++; return Reflect.get(target, key, receiver); } });
    const lines = dividers(counted);
    expect(lines.filter(Boolean)).toHaveLength(1);
    expect(lines[2_002]).toBe(true);
    expect(reads).toBeLessThanOrEqual(2 * rows.length);
  });
});

/** @covers REQ-CMT-090, REQ-GIT-001 */
describe('UT-CMT-090 — the empty page says what the tree\'s welcome said', () => {
  const text = (state) => ({ text: state.text.message, links: state.links.map((link) => [link.label.message, link.command]) });

  it('says it is looking while a scan runs with no repository yet, and offers nothing', () => {
    expect(text(emptyState(true, false))).toEqual({ text: 'Looking for Git repositories in this workspace…', links: [] });
  });

  it('offers Initialize and Clone once a scan ended without a repository', () => {
    expect(text(emptyState(false, false))).toEqual({ text: 'No Git repository is open in this workspace.', links: [
      ['Initialize Repository…', 'gongjubao.initRepository'], ['Clone Repository…', 'gongjubao.cloneRepository'],
    ] });
  });

  it('says there are no changes with a repository, scanning or not', () => {
    for (const scanning of [true, false]) {
      expect(text(emptyState(scanning, true))).toEqual({ text: 'There are no changes: every file matches the last commit.',
        links: [['Show Git Panel', 'gongjubao.showGitPanel']] });
    }
  });
});

/**
 * UT-CMT-091 — Staged's band keeps every text on it at 4.5:1.
 *
 * @covers REQ-CMT-091
 *
 * Measured, not assumed: `tests/fixtures/changes-colours-vscode-1.138.json` holds the colours the page draws with
 * in each built-in theme, read from the page by E2E-CMT-090's capture case. The band is the added colour mixed
 * into the side bar at the strength `bandStrength` picks; the texts on it are a Staged row's: the foreground, the
 * description, and the label and letter colours of added, modified, deleted and renamed.
 */
describe('UT-CMT-091 — the Staged band keeps its texts at 4.5:1', async () => {
  const { readFileSync } = await import('node:fs');
  const { parseColour, contrast, bandColour, bandStrength } = await import('../src/webview/band.ts');
  const themes = JSON.parse(readFileSync(new URL('../tests/fixtures/changes-colours-vscode-1.138.json', import.meta.url), 'utf8')).themes;
  const STAGED = ['foreground', 'descriptionForeground', ...['added', 'modified', 'deleted', 'renamed'].map((each) => `gitDecoration.${each}ResourceForeground`)];
  const of = (theme) => {
    const colour = (name) => parseColour(theme.colours[name]);
    return { sideBar: colour('sideBar.background'), tint: colour('gitDecoration.addedResourceForeground'), texts: STAGED.map((name) => [name, colour(name)]) };
  };

  it('reads every theme colour it was captured with', () => {
    expect(Object.keys(themes)).toHaveLength(8);
    for (const theme of Object.values(themes)) for (const name of [...STAGED, 'sideBar.background']) expect(parseColour(theme.colours[name]), name).not.toBeNull();
  });

  it('keeps every text that reads at 4.5:1 off the band at 4.5:1 on it, in all eight built-in themes', () => {
    const failing = [];
    const strengths = {};
    for (const [name, theme] of Object.entries(themes)) {
      const { sideBar, tint, texts } = of(theme);
      const strength = bandStrength(sideBar, tint, texts.map(([, text]) => text));
      strengths[name] = strength;
      const band = bandColour(sideBar, tint, strength);
      for (const [id, text] of texts) {
        const off = contrast(text, bandColour(sideBar, tint, 0));
        const on = contrast(text, band);
        if (off >= 4.5 && on < 4.5) failing.push(`${name} ${id}: ${on.toFixed(2)}`);
      }
    }
    expect(failing).toEqual([]);
    // What holds each back: Dark 2026 the description (#8c8c8c), Light 2026 and Light Modern the added colour (4.68 and
    // 4.60:1 off the band), High Contrast the deleted colour (4.58:1). Light+'s added is under 4.5:1 already, so it holds nothing.
    expect(strengths).toEqual({
      'Dark 2026': 0.07, 'Light 2026': 0.03, 'Default Dark Modern': 0.14, 'Default Light Modern': 0.01, 'Default Dark+': 0.13,
      'Default Light+': 0.14, 'Default High Contrast': 0.01, 'Default High Contrast Light': 0.14,
    });
  });

  /**
   * The band is held back only by the status colours of the Staged rows shown now
   * (`bandColours`), so only modified files staged give a visible band in Light Modern and High Contrast, and a deleted
   * file staged in High Contrast (or an added one in Light Modern) fades it back to 1 %.
   */
  it('follows the statuses in Staged: visible with only modified files, faint again with a deleted one in High Contrast', async () => {
    const { bandColours } = await import('../src/webview/band.ts');
    const row = (colour, staged = true, partial = false) => ({ staged, partial, status: colour ? { colour: `gitDecoration.${colour}ResourceForeground` } : null });
    const strengthIn = (theme, rows) => {
      const { sideBar, tint } = of(themes[theme]);
      const colour = (name) => parseColour(themes[theme].colours[name]);
      return bandStrength(sideBar, tint, ['foreground', 'descriptionForeground', ...bandColours(rows)].map(colour));
    };
    // Only the Staged rows' colours, once each; not an unstaged row's, not a partly staged row's (its own band), not a heading's.
    expect(bandColours([row(null), row('modified'), row('modified'), row('deleted', false), row('added', true, true), row('renamed')]))
      .toEqual(['gitDecoration.modifiedResourceForeground', 'gitDecoration.renamedResourceForeground']);
    const modifiedOnly = [row(null), row('modified'), row('modified')];
    expect(Object.fromEntries(Object.keys(themes).map((theme) => [theme, strengthIn(theme, modifiedOnly)]))).toEqual({
      'Dark 2026': 0.07, 'Light 2026': 0.08, 'Default Dark Modern': 0.14, 'Default Light Modern': 0.14, 'Default Dark+': 0.13,
      'Default Light+': 0.14, 'Default High Contrast': 0.14, 'Default High Contrast Light': 0.14,
    });
    expect(strengthIn('Default High Contrast', [...modifiedOnly, row('deleted')])).toBe(0.01);
    expect(strengthIn('Default Light Modern', [...modifiedOnly, row('added')])).toBe(0.01);
    // Unstaging it gives the band back.
    expect(strengthIn('Default High Contrast', [...modifiedOnly, row('deleted', false)])).toBe(0.14);
  });

  it('fails at the fixed 14 % it replaced (the control): A in Light Modern at 3.86:1', () => {
    const { sideBar, tint } = of(themes['Default Light Modern']);
    expect(contrast(tint, bandColour(sideBar, tint, 0.14))).toBeCloseTo(3.86, 2);
  });

  it('is what the page draws: the band takes its strength from --band, which the page writes from bandStrength', () => {
    const css = readFileSync(new URL('../src/webview/changes.css', import.meta.url), 'utf8');
    const page = readFileSync(new URL('../src/webview/changes.ts', import.meta.url), 'utf8');
    expect(css).toMatch(/(:where\(\.row\)|\.row)\.staged\s*\{[^}]*color-mix\(in srgb, var\(--vscode-gitDecoration-addedResourceForeground\) var\(--band, 0%\), transparent\)/);
    expect(page).toMatch(/bandStrength\(/);
    expect(page).toMatch(/#changes \{ --band: \$\{percent\('gitDecoration-addedResourceForeground', texts\(\[\.\.\.common, \.\.\.onBand\]\)\)\}%/);
    // Written again when the rows change the statuses in Staged, before they are drawn.
    expect(page).toMatch(/bandColours\(message\.rows\)/);
  });
});

/**
 * UT-CMT-096 — no box on a row, and a partly staged file on a band of its own.
 *
 * @covers REQ-CMT-096
 *
 * No checkboxes: the + stages. A partly staged file has a band of its own colour, the tooltip says partly staged, and a
 * small mark beside the status letter does not rely on colour. The
 * row's band is Staged's (REQ-CMT-091) in the modified colour, its strength from `bandStrength` as the band's is,
 * measured against the colours UT-CMT-091 reads; and a mark beside the status letter. The texts that hold the band back
 * are the ones the row draws: the foreground, the description, the mark in the modified
 * colour and the row's own status colour, so the strength is one per status (`--partial-band-<status colour>`).
 */
describe('UT-CMT-096 — no box, and the partly staged band and mark', async () => {
  const { readFileSync } = await import('node:fs');
  const { isPartlyStaged } = await import('../src/core/changes/rows.ts');
  const { parseColour, contrast, bandColour, bandStrength } = await import('../src/webview/band.ts');
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const themes = JSON.parse(read('tests/fixtures/changes-colours-vscode-1.138.json')).themes;
  const STATUSES = ['added', 'modified', 'deleted', 'renamed'].map((each) => `gitDecoration.${each}ResourceForeground`);
  const MODIFIED = 'gitDecoration.modifiedResourceForeground';
  /** What a partly staged row of `status` draws on its band. */
  const drawn = (status) => ['foreground', 'descriptionForeground', MODIFIED, status];
  const of = (theme, names) => {
    const colour = (name) => parseColour(theme.colours[name]);
    return { sideBar: colour('sideBar.background'), tint: colour(MODIFIED), texts: names.map((name) => [name, colour(name)]) };
  };
  const strengths = (status, strengthOf = bandStrength) => Object.fromEntries(Object.entries(themes).map(([name, theme]) => {
    const { sideBar, tint, texts } = of(theme, drawn(status));
    return [name, strengthOf(sideBar, tint, texts.map(([, text]) => text))];
  }));
  /** The texts that read at 4.5:1 on the side bar and not on the band at `strengthOf(theme)`, in each theme and status. */
  const failing = (strengthOf) => STATUSES.flatMap((status) => Object.entries(themes).flatMap(([name, theme]) => {
    const { sideBar, tint, texts } = of(theme, drawn(status));
    const band = bandColour(sideBar, tint, strengthOf(sideBar, tint, texts.map(([, text]) => text)));
    return texts.filter(([, text]) => contrast(text, bandColour(sideBar, tint, 0)) >= 4.5 && contrast(text, band) < 4.5).map(([id]) => `${name} ${status} ${id}`);
  }));

  it('is a file staged and changed again, never a folder or a file staged or changed only', () => {
    const entry = (partial) => ({ path: 'a', status: 'modified', side: 'staged', ...(partial ? { partial: 'modified' } : {}) });
    expect(isPartlyStaged({ ...file('a', 'staged'), entry: entry(true) })).toBe(true);
    expect(isPartlyStaged({ ...file('a', 'staged'), entry: entry(false) })).toBe(false);
    expect(isPartlyStaged(file('b'))).toBe(false);
    expect(isPartlyStaged(dir('d', [{ ...file('d/a', 'staged'), entry: entry(true) }], 'staged'))).toBe(false);
  });

  it('keeps every text the row draws that reads at 4.5:1 off the band at 4.5:1 on it, in all eight built-in themes and every status', () => {
    expect(failing(bandStrength)).toEqual([]);
    // An M row (MM): 14 % in all four default themes (Light Modern (232,225,214), High
    // Contrast (32,27,20)); were every status colour to hold it, Light Modern and High Contrast would be 1 %.
    expect(strengths(MODIFIED)).toEqual({
      'Dark 2026': 0.07, 'Light 2026': 0.08, 'Default Dark Modern': 0.14, 'Default Light Modern': 0.14, 'Default Dark+': 0.11,
      'Default Light+': 0.14, 'Default High Contrast': 0.14, 'Default High Contrast Light': 0.14,
    });
    // An A row (AM) draws the added colour, 4.60:1 on Light Modern's side bar and 4.68:1 on Light 2026's: there its band
    // is Staged's, as faint, by the same rule.
    expect(strengths('gitDecoration.addedResourceForeground')).toMatchObject({ 'Light 2026': 0.03, 'Default Light Modern': 0.01, 'Default High Contrast': 0.14 });
    const { sideBar, tint } = of(themes['Default Light Modern'], []);
    expect(bandColour(sideBar, tint, 0.14).map(Math.round)).toEqual([232, 225, 214, 1]);
  });

  it('fails at a fixed 14 % (the control)', () => {
    expect(failing(() => 0.14).length).toBeGreaterThan(0);
  });

  it('contributes no colour of its own: the band is the theme\'s modified colour, as Staged\'s is its added colour', () => {
    expect(JSON.parse(read('package.json')).contributes.colors.map((each) => each.id)).not.toContain('gongjubao.partlyStagedBackground');
  });

  it('is what the page draws: no box, the band on a .partial row from --partial-band, the mark beside the letter', () => {
    const css = read('src/webview/changes.css');
    const page = read('src/webview/changes.ts');
    expect(page).not.toMatch(/'box|\blead\(/);
    expect(page).toMatch(/classList\.toggle\('partial', row\.partial\)/);
    expect(page).toMatch(/--partial-band-\$\{status\}: \$\{percent\(modified, texts\(\[\.\.\.common, modified, status\]\)\)\}%/);
    expect(page).toMatch(/setProperty\('--partial-band', `var\(--partial-band-\$\{row\.status\.colour\.replace/);
    expect(page).toMatch(/icon\('partial'\)/);
    expect(css).not.toMatch(/\.box\b/);
    expect(css).toMatch(/:where\(\.row\)\.partial\s*\{\s*background: color-mix\(in srgb, var\(--vscode-gitDecoration-modifiedResourceForeground\) var\(--partial-band, 0%\), transparent\)/);
    expect(css).toMatch(/\.partial-mark\s*\{[^}]*color: var\(--vscode-gitDecoration-modifiedResourceForeground\)/);
  });
});

/**
 * UT-CMT-097 — what a redraw keeps of the place the user was at.
 *
 * @covers REQ-CMT-097
 *
 * Staging a row, even one above the view, keeps the scrolled position: neither the list nor the window jumps. `keptPlace` gives the rows the view must scroll by
 * so the rows in view stay where they are, and the row the focus goes to when its row is gone.
 */
describe('UT-CMT-097 — staging keeps the place in the list', async () => {
  const { keptPlace: kept } = await import('../src/core/tree-page.ts');
  const { drawnAsAsked } = await import('../src/core/changes/rows.ts');
  /** The page hands over the new rows' indices by id. */
  const keptPlace = (before, after, ...rest) => kept(before, new Map(after.map((id, index) => [id, index])), ...rest);
  const unstaged = Array.from({ length: 10 }, (_, at) => `unstaged:f${at}`);
  const before = ['section:unstaged', ...unstaged];

  it('scrolls by the rows a new Staged section adds above, and follows neither the staged file nor its new row', () => {
    // f6 staged, rows 5…9 (f4…f8) in view: Staged, its folder and f6 come above; f6 leaves the Unstaged list.
    const after = ['section:staged', 'staged:d/', 'staged:f6', 'section:unstaged', ...unstaged.filter((id) => id !== 'unstaged:f6')];
    expect(keptPlace(before, after, 5, 9, null)).toEqual({ shift: 3, focus: null, follow: false });
  });

  it('does so when the staged row is the first in view, and moves the focus to the next row, in place', () => {
    const after = ['section:staged', 'staged:f4', 'section:unstaged', ...unstaged.filter((id) => id !== 'unstaged:f4')];
    // f5…f8 stay where they were: Staged's two rows above, less f4's own; f3 comes into view in f4's place.
    expect(keptPlace(before, after, 5, 9, 'unstaged:f4')).toEqual({ shift: 1, focus: 'unstaged:f5', follow: true });
  });

  it('keeps the focus where it is when its row is still there, and moves it to the row above at the end of the list', () => {
    const after = ['section:staged', 'staged:f9', 'section:unstaged', ...unstaged.slice(0, 9)];
    expect(keptPlace(before, after, 5, 10, 'unstaged:f2')).toEqual({ shift: 2, focus: 'unstaged:f2', follow: false });
    expect(keptPlace(before, after, 5, 10, 'unstaged:f9').focus).toBe('unstaged:f8');
  });

  it('changes nothing when nothing in view moved, and nothing when nothing in view is left', () => {
    expect(keptPlace(before, before, 2, 6, 'unstaged:f3')).toEqual({ shift: 0, focus: 'unstaged:f3', follow: true });
    expect(keptPlace(before, ['section:staged'], 2, 6, null)).toEqual({ shift: 0, focus: null, follow: false });
    // A focused row gone with no row left to take it, or one that was never a row here, leaves no focus.
    expect(keptPlace(before, ['section:staged'], 2, 6, 'unstaged:f3')).toEqual({ shift: 0, focus: null, follow: true });
    expect(keptPlace(before, before.slice(1), 2, 6, 'staged:x')).toEqual({ shift: -1, focus: null, follow: false });
  });

  it('keeps a folder the user closed or opened where it is on screen, and scrolls to the focus only when it was in view', () => {
    const open = ['section:unstaged', 'unstaged:d/', 'unstaged:d/a', 'unstaged:d/b', 'unstaged:d/c', 'unstaged:x', 'unstaged:y', 'unstaged:z'];
    const closed = ['section:unstaged', 'unstaged:d/', 'unstaged:x', 'unstaged:y', 'unstaged:z'];
    // The folder is the first row in view; the rows under it follow it, up on a close and down on an open.
    expect(keptPlace(open, closed, 1, 6, 'section:unstaged', 'unstaged:d/')).toEqual({ shift: 0, focus: 'section:unstaged', follow: false });
    expect(keptPlace(closed, open, 1, 4, 'section:unstaged', 'unstaged:d/')).toEqual({ shift: 0, focus: 'section:unstaged', follow: false });
    // The control: without the folder named, the rows below it keep their place and the folder moves.
    expect(keptPlace(open, closed, 1, 6, null).shift).toBe(-3);
    expect(keptPlace(closed, open, 1, 4, null).shift).toBe(3);
    // The folder holds its place also when the focused row in view is pushed out below it by the open.
    expect(keptPlace(closed, open, 1, 4, 'unstaged:z', 'unstaged:d/')).toEqual({ shift: 0, focus: 'unstaged:z', follow: false });
    // A folder out of view does not hold the rows in view; a focused row in view stays followed.
    expect(keptPlace(open, closed, 5, 7, 'unstaged:y', 'unstaged:d/')).toEqual({ shift: -3, focus: 'unstaged:y', follow: true });
  });

  it('tells a row the user staged or unstaged (its box flipped against its section) from one that went unasked', () => {
    // Only the first moves the selection on; a file changed outside keeps it where it is.
    expect(drawnAsAsked({ mark: 'checked', staged: false })).toBe(true);
    expect(drawnAsAsked({ mark: 'unchecked', staged: true })).toBe(true);
    expect(drawnAsAsked({ mark: 'unchecked', staged: false })).toBe(false);
    expect(drawnAsAsked({ mark: 'checked', staged: true })).toBe(false);
    expect(drawnAsAsked({ mark: 'mixed', staged: true })).toBe(false);
    expect(drawnAsAsked({ mark: null, staged: false })).toBe(false);
  });
});

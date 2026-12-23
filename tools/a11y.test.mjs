import { readFileSync } from 'node:fs';
import { MERGE_PANES } from '../src/core/conflicts/merge-session.ts';
import { describe, it, expect } from 'vitest';
import {
  rowLabel, conflictAnnouncement,
} from '../src/core/a11y/announce.ts';
import { render } from './render.mjs';
import {
  DECORATIONS,
} from '../src/core/changes/decoration.ts';
import { NON_COLOUR_CUES, REDUCED_MOTION, REQUIRED_STATUSES } from '../tests/integration/support/spec-tables.ts';
import { selectedTextColour } from '../src/webview/selection.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** @covers REQ-A11Y-003 */
describe('UT-A11Y-003 — what a screen reader is told', () => {
  const row = {
    subject: 'Fix the parser', author: 'Ada', date: '2 hours ago', hash: 'abc12345',
    refs: [{ kind: 'branch', name: 'main' }, { kind: 'tag', name: 'v1.0' }],
  };

  it('names subject, author, date and refs in one label', () => {
    // REQ-A11Y-003 verbatim. One string rather than four cell labels, because a reader
    // moving down the list reads the row's name — and a row named only by its subject makes
    // the user step into it to learn who wrote it.
    expect(rowLabel(row))
      .toBe('Fix the parser, by Ada, 2 hours ago, commit abc12345, branch main, tag v1.0');
  });

  it('names the kind of each ref, not just its name', () => {
    // `main` alone does not say whether it is a branch, a tag or a remote, and REQ-A11Y-004
    // forbids leaving that to the chip's colour.
    expect(rowLabel(row)).toContain('branch main');
    expect(rowLabel(row)).toContain('tag v1.0');
  });

  it('names the repository after the hash when there is one to name', () => {
    expect(rowLabel({ ...row, refs: [], repository: 'app' }))
      .toBe('Fix the parser, by Ada, 2 hours ago, commit abc12345, in app');
  });

  it('drops empty parts rather than reading commas', () => {
    expect(rowLabel({ ...row, author: '', refs: [] }))
      .toBe('Fix the parser, 2 hours ago, commit abc12345');
  });

  it('exposes the graph as a grid, with the rows inside it', () => {
    // A `role="row"` with no grid or table ancestor announces nothing — an invalid ARIA tree
    // rather than a partial one, which is what this was before.
    const shell = read('src/log/view.ts');
    expect(shell).toContain('role="grid"');
    expect(shell).toContain('aria-label="Git log"');
    expect(shell).toContain('role="rowgroup"');
    // The canvas draws lanes that every row's label already describes, so it is hidden
    // rather than announced as an unlabelled image.
    expect(shell).toContain('<canvas id="lanes" aria-hidden="true">');

    const script = read('src/webview/main.ts');
    expect(script).toContain("setAttribute('role', 'row')");
    expect(script).toContain("setAttribute('role', 'gridcell')");
    expect(script).toContain('aria-rowcount');
  });

  it('announces a sentence, not a number, when the count changes', () => {
    // A live region reads its content. "3" alone says nothing about what there are three of.
    // Rendered the way the adapter renders it, so this asserts what is announced.
    expect(render(conflictAnnouncement(3))).toBe('3 conflicts left');
    expect(render(conflictAnnouncement(1))).toBe('1 conflict left');
    expect(render(conflictAnnouncement(0))).toBe('All conflicts resolved');
  });

  it('pluralises with the choice form rather than a suffix', () => {
    expect(conflictAnnouncement(1).message).toContain('{0,choice,1#conflict|2#conflicts}');
    expect(conflictAnnouncement(5).message).not.toContain('${');
  });

  it('makes the merge panes labelled regions with a live counter', () => {
    // The merge view's page, a bundle of its own (`out/merge.js`).
    const source = read('src/webview/merge.ts');
    expect(source).toContain("setAttribute('role', 'region')");
    // The counter is read out through the page's one live region (waiting.ts), not a second one.
    // What the status shows is what is read out: `say` ends by announcing the status's own text.
    expect(source).toMatch(/function say\(text: string, force = false\): void \{[^}]*\n  announce\(status\.textContent, force\);\n\}/);
    expect(source).not.toContain("setAttribute('role', 'status')");
    // The regions carry the columns' headings; the base column's is the verified pane title.
    expect(MERGE_PANES.base).toBe('Base version');
    // The status is the count, rendered from conflictAnnouncement (merge-state.ts).
    expect(read('src/webview/merge-state.ts')).toContain('conflictAnnouncement(remaining(state))');
  });

  it('gives every webview page one live region at most (DESIGN §8.1)', () => {
    // Each page bundle (tools/build.mjs) with the local modules it imports: every place that makes a
    // role="status" counts, and waiting.ts's shared region is one when the page brings it in. Two on
    // a page and a screen reader may read both (the review page and the side-by-side page had two).
    const PAGES = ['main', 'history', 'three-way', 'side-by-side', 'merge', 'review'];
    const closure = (file, seen = new Set()) => {
      if (seen.has(file)) return seen;
      seen.add(file);
      for (const [, spec] of read(file).matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
        const target = new URL(`${spec}.ts`, new URL(`../${file}`, import.meta.url)).pathname.split('/src/').pop();
        if (target) closure(`src/${target}`, seen);
      }
      return seen;
    };
    const counts = Object.fromEntries(PAGES.map((page) => {
      const files = [...closure(`src/webview/${page}.ts`)];
      const made = files.reduce((sum, file) => sum + (read(file).match(/setAttribute\('role', 'status'\)/g) ?? []).length, 0);
      return [page, made];
    }));
    expect(counts).toEqual(Object.fromEntries(PAGES.map((page) => [page, counts[page] > 1 ? 1 : counts[page]])));
    // The control: the pages known to read things out have their one.
    for (const page of ['main', 'side-by-side', 'merge', 'review']) expect(counts[page], page).toBe(1);
  });

  it('keeps every embedded script free of backticks', () => {
    // Those scripts sit inside template literals. A backtick closes the literal and a
    // dollar-brace is interpolated by the extension host instead of the browser — both were
    // introduced while writing this package, and both were caught by the typechecker only
    // because they happened to be syntax errors. This assertion catches the ones that are not.
    for (const file of [
      'src/conflicts/merge-editor.ts', 'src/rewrite/rebase-editor.ts',
      'src/diff/three-way.ts', 'src/log/view.ts',
    ]) {
      const blocks = read(file).match(/<script nonce=[\s\S]*?<\/script>/g) ?? [];
      for (const block of blocks) {
        expect(block.split('`').length - 1, `${file} embeds a backtick`).toBe(0);
      }
    }
  });
});

/** @covers REQ-A11Y-004 */
describe('UT-A11Y-004 — nothing is carried by colour alone', () => {
  it('gives every file status a badge as well as a colour', () => {
    // Asserted against the decoration table rather than restated: the first draft of the cue
    // list said unversioned was `U` when git and this project both use `?`, which is exactly
    // how a second copy goes wrong.
    for (const status of REQUIRED_STATUSES) {
      const decoration = DECORATIONS[status];
      expect(decoration.badge.length, status).toBeGreaterThan(0);
      expect(decoration.label.length, status).toBeGreaterThan(0);
    }
    expect(DECORATIONS.unversioned.badge).toBe('?');
    expect(DECORATIONS.conflicted.badge).toBe('U');
  });

  it('names a non-colour carrier for every other state', () => {
    expect(NON_COLOUR_CUES.length).toBeGreaterThan(0);
    for (const entry of NON_COLOUR_CUES) {
      expect(entry.cue.trim(), entry.state).not.toBe('');
    }
  });

  it('gives ref chips a glyph and a spoken kind', () => {
    const script = read('src/webview/main.ts');
    expect(script).toContain("chip.setAttribute('aria-label'");
    expect(script).toContain('cue.glyph');
  });
});

/** @covers REQ-A11Y-006 */
describe('UT-A11Y-006 — motion is suppressed when the user asks', () => {
  it('carries the media query in the stylesheet', () => {
    // The stylesheet declares no animation today, and the rule is there anyway: a transition
    // added later inherits the suppression instead of needing someone to remember.
    expect(read('src/webview/graph.css')).toContain(REDUCED_MOTION);
  });

  it('suppresses transitions as well as animations', () => {
    const css = read('src/webview/graph.css');
    const guarded = css.slice(css.indexOf(REDUCED_MOTION));
    expect(guarded).toContain('animation-duration');
    expect(guarded).toContain('transition-duration');
    expect(guarded).toContain('scroll-behavior');
  });
});

/** @covers REQ-A11Y-001 */
/** @covers REQ-A11Y-002 */
describe('UT-A11Y-002 — the webview scripts are operable, and their code is real', () => {
  // Embedded scripts: TypeScript never checks a line of them. The merge view's is not in this list:
  // it is `src/webview/merge.ts`, which tsc checks; the operability checks below still
  // read it, as `pages`.
  const scripts = [
    ['src/rewrite/rebase-editor.ts', 'interactive rebase editor'],
  ];
  const pages = [...scripts, ['src/webview/merge.ts', 'merge view']];

  const blockOf = (path) => (path.startsWith('src/webview/') ? read(path)
    : (read(path).match(/<script nonce=[\s\S]*?<\/script>/) ?? [''])[0]);

  it('calls nothing it has not defined', () => {
    // These scripts live inside template literals, so TypeScript never type-checks a line of
    // them — `post('escape', {})` was written into the merge view where no `post` exists, and
    // nothing but this assertion would have caught it before a user pressed Escape.
    const provided = new Set(['acquireVsCodeApi']);
    for (const [path, what] of scripts) {
      const block = blockOf(path);
      const called = new Set([...block.matchAll(/(?<![.\w])([a-z][A-Za-z]*)\s*\(/g)].map((m) => m[1]));
      const defined = new Set([
        ...[...block.matchAll(/function ([A-Za-z]+)\s*\(/g)].map((m) => m[1]),
        ...[...block.matchAll(/const ([A-Za-z]+) =/g)].map((m) => m[1]),
      ]);
      const keywords = new Set(['if', 'for', 'while', 'switch', 'return', 'catch', 'typeof']);
      const unknown = [...called].filter(
        (name) => !defined.has(name) && !keywords.has(name) && !provided.has(name),
      );
      expect(unknown, `${what} calls something undefined`).toEqual([]);
    }
  });

  it('focuses a first element and listens for Escape', () => {
    // REQ-A11Y-002: opening places focus somewhere sensible, and Escape dismisses. Without
    // the first, a keyboard user tabs in from the workbench before anything can be done.
    for (const [path, what] of pages) {
      const block = blockOf(path);
      expect(block, `${what} focuses something`).toContain('.focus()');
      expect(block, `${what} handles Escape`).toContain("event.key === 'Escape'");
    }
  });

  it('does not trap focus', () => {
    // REQ-A11Y-002: "Focus MUST NOT be trapped." Nothing here intercepts Tab, so Escape is
    // the way out rather than the only way out.
    for (const [path, what] of pages) {
      expect(blockOf(path), `${what} intercepts Tab`).not.toContain("'Tab'");
    }
  });

  it('gives every rebase row a keyboard route to reorder it', () => {
    // REQ-A11Y-001: "No function may require a mouse", and drag is the one gesture with no
    // keyboard equivalent unless one is written.
    const block = blockOf('src/rewrite/rebase-editor.ts');
    expect(block).toContain('tabIndex = 0');
    expect(block).toContain("event.key === 'ArrowUp'");
    expect(block).toContain("event.key === 'ArrowDown'");
  });
});

/** @covers REQ-A11Y-005 */
describe('UT-A11Y-005 — contrast follows the theme, because nothing is fixed', () => {
  // What this suite can and cannot check, stated plainly. Measuring a contrast ratio needs a
  // rendered page in four themes, which is `E2E-A11Y-005` and is tier 3. What is checkable
  // here is the *mechanism* the requirement depends on: every colour comes from a VS Code
  // theme token, so Light, Dark and both High Contrast themes each supply their own
  // AA-compliant pair rather than this extension guessing one that works everywhere.
  const css = read('src/webview/graph.css');

  it('hard-codes no colour in the stylesheet', () => {
    const literals = css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g) ?? [];
    expect(literals).toEqual([]);
  });

  it('uses theme tokens throughout', () => {
    // The control: a stylesheet with no colours at all would also pass the assertion above.
    expect((css.match(/var\(--vscode-/g) ?? []).length).toBeGreaterThan(20);
  });

  it('draws the canvas from theme tokens as well', () => {
    // The lanes are painted in JavaScript, where a stylesheet audit cannot see them.
    const script = read('src/webview/main.ts');
    const painted = script.slice(script.indexOf('getComputedStyle'));
    expect(painted).toContain('--vscode-editorLineNumber-foreground');
    expect(script).not.toMatch(/(fillStyle|strokeStyle)\s*=\s*['"#]/);
  });
});

/**
 * The blame column's author colours read at 4.5:1 on their band, in every built-in theme.
 *
 * @covers REQ-A11Y-005
 *
 * Measured, not assumed: `tests/fixtures/theme-colours-vscode-1.141.json` holds every built-in
 * theme's resolved colours, read from a VS Code 1.141 window. The author's text in the column
 * (`gongjubao.blameAuthorN`, a theme colour per kind) is composited over the run's band
 * (`gongjubao.blameBandN`, a translucent literal) over the editor's background, and must clear
 * REQ-A11Y-005's 4.5:1 in all four theme kinds. The control is the palette it replaced, the
 * Log's lane colours (the chart colours), which do not.
 */
describe('UT-A11Y-005 — the blame author colours clear 4.5:1 on their band', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const measured = JSON.parse(readFileSync(new URL('../tests/fixtures/theme-colours-vscode-1.141.json', import.meta.url), 'utf8')).themes;
  const defaults = (id) => manifest.contributes.colors.find((colour) => colour.id === id).defaults;
  const rgba = (value) => {
    const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value ?? '');
    if (hex) return [0, 2, 4].map((at) => Number.parseInt(hex[1].slice(at, at + 2), 16)).concat(hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1);
    const fn = /rgba?\(([^)]*)\)/.exec(value ?? '');
    if (fn) { const parts = fn[1].split(',').map(Number); return [parts[0], parts[1], parts[2], parts[3] ?? 1]; }
    return null;
  };
  const over = (top, under) => top.slice(0, 3).map((channel, at) => channel * top[3] + under[at] * (1 - top[3])).concat(1);
  const luminance = (colour) => colour.slice(0, 3).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, at) => sum + value * [0.2126, 0.7152, 0.0722][at], 0);
  const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  /** The worst ratio per theme kind, for the text ids `text(n, kind)` names. */
  const table = (text) => {
    const worst = {};
    for (const theme of Object.values(measured)) {
      for (let n = 1; n <= 6; n++) {
        const background = rgba(theme.colours['editor.background']);
        const ground = over(rgba(defaults(`gongjubao.blameBand${n}`)[theme.kind]), background);
        const fg = rgba(theme.colours[text(n, theme.kind)]);
        const value = fg ? ratio(over(fg, ground), ground) : 0;
        const key = `${theme.kind} ${n}`;
        worst[key] = Math.min(worst[key] ?? Infinity, value);
      }
    }
    return worst;
  };

  it('clears 4.5:1 for all six authors in all four theme kinds', () => {
    const worst = table((n, kind) => defaults(`gongjubao.blameAuthor${n}`)[kind]);
    expect(Object.keys(worst)).toHaveLength(24);
    const failing = Object.entries(worst).filter(([, value]) => value < 4.5).map(([key, value]) => `${key}: ${value.toFixed(2)}`);
    expect(failing).toEqual([]);
  });

  it('fails with the lane colours it replaced (the control)', () => {
    const worst = table((n, kind) => defaults(`gongjubao.graphLane${n}`)[kind]);
    expect(Object.values(worst).some((value) => value < 4.5)).toBe(true);
    expect(worst['light 3']).toBeLessThan(2);
  });
});

/**
 * @covers REQ-A11Y-005
 *
 * The selected text's colour: the theme's editor.selectionForeground when it sets
 * one; otherwise, when editor.foreground on editor.selectionBackground (composited over editor.background) is under
 * 3:1, black or white, whichever reads better; otherwise nothing, and the syntax colours stay.
 */
describe('UT-A11Y-005 — the selected text\'s colour, when the theme\'s own would not read', () => {
  const dark2026 = { background: '#121314', foreground: '#bbbebf', selectionBackground: '#276782dd', selectionForeground: '' };
  it('leaves Dark 2026 and Light 2026 alone: the theme\'s text reads on its selection', () => {
    expect(selectedTextColour(dark2026)).toBeNull();
    expect(selectedTextColour({ background: '#ffffff', foreground: '#202020', selectionBackground: '#0069cc40', selectionForeground: '' })).toBeNull();
  });
  it('chooses black on a pale opaque selection with no selectionForeground', () => {
    expect(selectedTextColour({ ...dark2026, background: '#1e1e2e', foreground: '#cdd6f4', selectionBackground: '#ecdff0' })).toBe('#000000');
  });
  it('chooses white on a dark opaque selection under light text that is too close', () => {
    expect(selectedTextColour({ background: '#ffffff', foreground: '#202020', selectionBackground: '#303030', selectionForeground: '' })).toBe('#ffffff');
  });
  it('takes the theme\'s selectionForeground when it sets one (high contrast)', () => {
    expect(selectedTextColour({ background: '#000000', foreground: '#ffffff', selectionBackground: '#ffffff', selectionForeground: '#000000' })).toBe('#000000');
  });
  it('says nothing for a colour it cannot read', () => {
    expect(selectedTextColour({ ...dark2026, selectionBackground: 'transparent' })).toBeNull();
  });
});

/**
 * The read-only columns of the diff, merge and three-pane pages.
 *
 * @covers REQ-DIF-116, REQ-DIF-117
 *
 * The behaviour in a real window is E2E-DIF-116's and E2E-DIF-117's; this is the page's half that runs under plain Node: the
 * Ctrl+A handler with a stand-in document, and the columns' setup read from the source.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => readFileSync(join(ROOT, 'src/webview', file), 'utf8');

/** A keydown as the page sees it, sent to `target` (the document, or a stand-in field). */
function press(target, init) {
  const event = new Event('keydown', { cancelable: true, bubbles: true });
  Object.assign(event, { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...init });
  let stopped = false;
  const stop = event.stopPropagation.bind(event);
  event.stopPropagation = () => { stopped = true; stop(); };
  target.dispatchEvent(event);
  return { prevented: event.defaultPrevented, stopped };
}

describe('UT-DIF-116 — Ctrl+A in a page with text columns selects a column, never the page', () => {
  let page;
  let selected;
  let hasColumn = true;
  beforeAll(async () => {
    // Under Node: the field classes the handler tests for, and the document it listens on.
    globalThis.HTMLTextAreaElement = class extends EventTarget { select() { selected = 'field'; } };
    globalThis.HTMLInputElement = class extends EventTarget {};
    page = new EventTarget();
    globalThis.document = page;
    const { keepSelectAllInFields } = await import('../src/webview/select-all.ts');
    keepSelectAllInFields(() => { if (!hasColumn) return false; selected = 'column'; return true; });
  });

  it('selects the column and stops the key before VS Code\'s frame, which would select the page DOM', () => {
    selected = undefined;
    expect(press(page, { ctrlKey: true, key: 'a' })).toEqual({ prevented: true, stopped: true });
    expect(selected).toBe('column');
  });

  it('still selects a text field itself, not the column', () => {
    selected = undefined;
    const field = new HTMLTextAreaElement();
    // A stand-in document has no tree for the event to come from: the field is set as its target.
    const event = new Event('keydown', { cancelable: true });
    Object.assign(event, { ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, key: 'a' });
    Object.defineProperty(event, 'target', { value: field });
    page.dispatchEvent(event);
    expect(selected).toBe('field');
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves other keys alone, and Ctrl+A to the page when there is no column to select', () => {
    selected = undefined;
    expect(press(page, { ctrlKey: true, key: 'c' })).toEqual({ prevented: false, stopped: false });
    hasColumn = false;
    expect(press(page, { ctrlKey: true, key: 'a' })).toEqual({ prevented: false, stopped: false });
    hasColumn = true;
    expect(selected).toBeUndefined();
  });

  it('makes every CodeMirror column focusable, read-only ones through EditorState.readOnly alone', () => {
    // `EditorView.editable.of(false)` made a read-only column `contenteditable=false`: it never took the focus,
    // so Ctrl+A, Ctrl+C and the arrow keys reached the page instead of CodeMirror.
    for (const file of ['side-by-side.ts', 'merge.ts']) {
      expect(source(file), file).not.toMatch(/EditorView\.editable\.of\(/);
      expect(source(file), file).toMatch(/EditorState\.readOnly\.of\(/);
    }
  });

  it('gives each page with text columns a column to select', () => {
    for (const file of ['side-by-side.ts', 'merge.ts', 'three-way.ts']) {
      expect(source(file), file).toMatch(/keepSelectAllInFields\(\(\) =>/);
    }
  });
});

describe('UT-DIF-117 — the read-only columns\' tint is a contributed theme colour', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const nls = JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8'));
  const TINT = 'var(--vscode-gongjubao-readOnlyBackground, transparent)';

  it('contributes gongjubao.readOnlyBackground with a slight tint, and none in high contrast', () => {
    const colour = manifest.contributes.colors.find((each) => each.id === 'gongjubao.readOnlyBackground');
    expect(colour?.defaults).toEqual({ dark: '#ffffff08', light: '#00000008', highContrast: '#00000000', highContrastLight: '#00000000' });
    expect(nls[colour.description.slice(1, -1)]).toMatch(/read-only column/);
  });

  it('paints it under the text and the gutter of a read-only column, and a dashed contrastBorder edge', () => {
    const sideBySide = source('side-by-side.css');
    expect(sideBySide).toContain(`.side-by-side-column.side-by-side-ro .cm-editor {\n  background: linear-gradient(${TINT}, ${TINT}), var(--vscode-editor-background);`);
    expect(sideBySide).toContain(`.side-by-side-column.side-by-side-ro .cm-gutters {\n  background-image: linear-gradient(${TINT}, ${TINT});`);
    expect(sideBySide).toMatch(/\.side-by-side-ro \.cm-editor:not\(\.cm-focused\) \{\n {2}outline: 1px dashed var\(--vscode-contrastBorder, transparent\);/);
    expect(source('three-way.css')).toContain(`.tw-ro .tw-scroll { background: ${TINT}; }`);
  });

  it('marks every read-only column: the diff\'s but the working tree\'s, the merge view\'s, the three-pane view\'s', () => {
    expect(source('side-by-side.ts')).toContain("parent.className = editable ? 'side-by-side-column' : 'side-by-side-column side-by-side-ro';");
    expect(source('merge.ts')).toContain("if (readOnly) element.classList.add('side-by-side-ro');");
    expect(source('three-way.ts')).toContain("column.className = pane.readOnly ? 'tw-pane tw-ro' : 'tw-pane';");
  });
});

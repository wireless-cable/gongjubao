/**
 * Menu placement, dismissal and look — UT-CMD-032, UT-CMD-033, UT-CMD-034.
 *
 * A menu closes on an outside click, and is wholly visible in a narrow sidebar.
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { placeMenu, dismissesMenu, DISMISS_EVENTS } from '../src/core/log/placement.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const menu = { width: 200, height: 160 };
const roomy = { width: 800, height: 600 };

/** @covers REQ-CMD-033 */
describe('UT-CMD-033 — a menu is wholly visible, and always a menu (no sheet)', () => {
  it('opens at the pointer when there is room', () => {
    expect(placeMenu({ x: 100, y: 80 }, menu, roomy)).toEqual({ left: 100, top: 80 });
  });

  it('pulls back from the right and bottom edges rather than being cut off', () => {
    // The reported symptom: opened near an edge, part of the menu was outside the webview
    // frame, and a webview cannot draw outside its own frame.
    expect(placeMenu({ x: 780, y: 80 }, menu, roomy)).toMatchObject({ left: 596 });
    expect(placeMenu({ x: 100, y: 580 }, menu, roomy)).toMatchObject({ top: 436 });
  });

  it('opens above its button when it does not fit below it (DESIGN §7.4)', () => {
    // The button's bottom at 500, its top at 478: 160 px below do not fit in 600, above do.
    expect(placeMenu({ x: 100, y: 500 }, menu, roomy, 478)).toEqual({ left: 100, top: 318 });
    // Neither fits: pulled back from the bottom edge, as without a button.
    expect(placeMenu({ x: 100, y: 500 }, menu, { width: 800, height: 520 }, 100)).toEqual({ left: 100, top: 356 });
  });

  it('never places the menu at a negative coordinate', () => {
    expect(placeMenu({ x: -50, y: -50 }, menu, roomy)).toEqual({ left: 4, top: 4 });
  });

  it('takes the view\'s width or height less 4 px each side where it cannot fit, never a sheet', () => {
    // REQ-CMD-033's real teeth: clamping cannot help a viewport narrower than the menu, and
    // clipping is not an acceptable degradation. The touch-sized sheet is gone (DESIGN §7.4): the
    // menu wraps its labels in the view's width and scrolls in its height.
    expect(placeMenu({ x: 10, y: 10 }, menu, { width: 180, height: 600 })).toEqual({ left: 4, top: 10, width: 172 });
    expect(placeMenu({ x: 10, y: 10 }, menu, { width: 800, height: 120 })).toEqual({ left: 10, top: 4, height: 112 });
    // The acceptance names 200px, where a 200px menu plus margins does not fit.
    expect(placeMenu({ x: 10, y: 10 }, menu, { width: 200, height: 600 })).toEqual({ left: 4, top: 10, width: 192 });
    expect(placeMenu({ x: 999, y: 999 }, menu, { width: 100, height: 100 })).toEqual({ left: 4, top: 4, width: 92, height: 92 });
  });
});

/** @covers REQ-CMD-032 */
describe('UT-CMD-032 — a menu closes when the user looks away', () => {
  it('dismisses on more than Escape', () => {
    // The report: "when I right click on the file and then somewhere else, the popup stays
    // and doesn't disappear". Only `keydown`/Escape was bound.
    expect(DISMISS_EVENTS).toContain('pointerdown');
    expect(DISMISS_EVENTS).toContain('focusout');
    expect(DISMISS_EVENTS).toContain('resize');
  });

  it('dismisses on scroll, because the menu would otherwise point at the wrong row', () => {
    // It is positioned against the viewport while the content beneath it moves.
    expect(DISMISS_EVENTS).toContain('scroll');
  });
});

/**
 * UT-CMD-032 — which of the dismiss events actually dismiss.
 *
 * @covers REQ-CMD-032, REQ-A11Y-001
 *
 * The defect this exists for was found by `E2E-A11Y-001` and took instrumenting the test to
 * see: focus walked five of the log context menu's twenty-two items and then landed on
 * `BODY`. The menu had closed under the keyboard.
 *
 * The cause is the interaction of two correct-looking decisions. `scroll` dismisses the menu
 * because the menu is positioned against the viewport while the content beneath it moves —
 * right, for the page scrolling. But in a panel the menu is a sheet shorter than its own
 * contents, and arrowing onto an item below the fold makes the **browser** scroll it into
 * view. That scroll fired the same listener, and sixteen entries became unreachable by
 * keyboard.
 */
describe('UT-CMD-032 — a menu is not dismissed by its own scrolling', () => {
  it('dismisses on a scroll of the content underneath', () => {
    expect(dismissesMenu('scroll', false)).toBe(true);
  });

  it('does not dismiss when the menu itself scrolled', () => {
    // The fix, and the whole defect in one line: keyboard navigation into a scrollable menu
    // scrolls it, and that must not be read as the page moving.
    expect(dismissesMenu('scroll', true)).toBe(false);
  });

  it('keeps the two exemptions that already existed', () => {
    expect(dismissesMenu('pointerdown', true)).toBe(false);
    expect(dismissesMenu('pointerdown', false)).toBe(true);
    expect(dismissesMenu('focusout', true)).toBe(false);
    expect(dismissesMenu('focusout', false)).toBe(true);
  });

  it('always dismisses on resize, which has no node to be inside of', () => {
    // Not an oversight that `inside` is ignored: a resize is the window changing shape, and
    // a menu positioned against the old viewport is wrong wherever the event came from.
    expect(dismissesMenu('resize', false)).toBe(true);
    expect(dismissesMenu('resize', true)).toBe(true);
  });

  it('decides every event the dismiss list names, so none is left to chance', () => {
    // The control on the rule's coverage: if `DISMISS_EVENTS` grows, this fails until the
    // new event has an answer here rather than silently taking the default.
    for (const event of DISMISS_EVENTS) {
      expect(typeof dismissesMenu(event, true), event).toBe('boolean');
      expect(typeof dismissesMenu(event, false), event).toBe('boolean');
    }
    expect(DISMISS_EVENTS).toEqual(['pointerdown', 'focusout', 'scroll', 'resize', 'blur', 'visibilitychange']);
  });

  it('dismisses when the page loses the focus to VS Code, or is hidden', () => {
    // A click in the editor or another view reaches no event in the webview's document: the
    // page only learns that its window lost the focus (`blur` on the window) or that it was hidden.
    expect(DISMISS_EVENTS).toContain('blur');
    expect(DISMISS_EVENTS).toContain('visibilitychange');
    // `inside` for blur: an element's own blur, a move inside the page (focusout judges those).
    expect(dismissesMenu('blur', false)).toBe(true);
    expect(dismissesMenu('blur', true)).toBe(false);
    // `inside` for visibilitychange: the page is still visible.
    expect(dismissesMenu('visibilitychange', false)).toBe(true);
    expect(dismissesMenu('visibilitychange', true)).toBe(false);
  });
});

/**
 * UT-CMD-034 — a button's drop-down takes VS Code's menu's look (DESIGN §7.4's measured table).
 *
 * @covers REQ-CMD-034
 *
 * The stylesheet's declarations, read as text: the design's third column, so a change to one of them is a change to
 * the design. Whether they draw what VS Code draws is E2E-CMD-034's question, in the rendered page.
 */
describe('UT-CMD-034 — the drop-down\'s stylesheet is the measured menu', () => {
  const css = readFileSync(join(ROOT, 'src', 'webview', 'base.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  /** The declarations of the first rule whose selector list is exactly `selector`. */
  const rule = (selector) => {
    const found = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].find(([, head]) => head.trim() === selector);
    expect(found, selector).toBeDefined();
    return Object.fromEntries(found[2].split(';').map((each) => each.split(':').map((part) => part.trim())).filter(([name]) => name));
  };

  it('the box: the workbench font, the menu border and radius, 4 px padding, as wide as its labels', () => {
    expect(rule('.ij-menu')).toMatchObject({
      'font-family': 'var(--vscode-font-family)',
      'font-size': 'var(--vscode-font-size)',
      border: '1px solid var(--vscode-menu-border, transparent)',
      'border-radius': '8px',
      padding: '4px 0',
      width: 'max-content',
      'min-width': '160px',
      color: 'var(--vscode-menu-foreground)',
      background: 'var(--vscode-menu-background)',
    });
  });

  it('the rows: 24 px, inset 4 px with 6 px corners, 2 em label padding; the key at 70 % on the right', () => {
    expect(rule(".ij-menu [role^='menuitem']")).toMatchObject({ 'min-height': '24px', margin: '0 4px', 'border-radius': '6px', padding: '0 2em' });
    expect(rule('.ij-menu .menu-key')).toMatchObject({ 'margin-left': 'auto', opacity: '.7' });
  });

  it('the separator: 1 px in menu.separatorBackground, 5 px above and below', () => {
    expect(rule('.ij-menu hr')).toMatchObject({ margin: '5px 0', border: '0', 'border-top': '1px solid var(--vscode-menu-separatorBackground)' });
  });

  it('has no sheet left in any webview stylesheet or the code that places the menu', () => {
    const webview = join(ROOT, 'src', 'webview');
    for (const file of readdirSync(webview).filter((name) => name.endsWith('.css') || name === 'icons.ts')) {
      expect(readFileSync(join(webview, file), 'utf8'), file).not.toMatch(/\.sheet\b|classList\.(add|remove)\('sheet'\)/);
    }
  });
});

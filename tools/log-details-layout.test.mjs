import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

/**
 * REQ-LOG-111: closing the details pane returns its space.
 *
 * The original defect was a cascade tie, not a missing rule — the "closed" override and the
 * placement rule had **identical specificity**, so the one declared later won and the log
 * kept a 40% margin beside a hidden pane. A test that merely asserted the closed rule exists
 * would have passed throughout.
 *
 * So this resolves the cascade the way a browser does — specificity first, source order to
 * break ties — and asks what `right` actually ends up as. Written here rather than shipped,
 * because it is a check on the stylesheet and not a part of the extension.
 */
const css = readFileSync(new URL('../src/webview/graph.css', import.meta.url), 'utf8');

/** Every rule, in source order, with its selector and declarations. */
function rules(text) {
  const withoutComments = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = pattern.exec(withoutComments)) !== null) {
    const selector = match[1].trim();
    // Skip at-rule preludes such as `@media (...)`, whose body is a nested block.
    if (selector.startsWith('@')) continue;
    const declarations = new Map(
      match[2]
        .split(';')
        .map((part) => part.split(':').map((half) => half && half.trim()))
        .filter((pair) => pair.length >= 2 && pair[0])
        .map(([property, ...rest]) => [property, rest.join(':').trim()]),
    );
    out.push({ selector, declarations, order: out.length });
  }
  return out;
}

/** CSS specificity as (ids, attributes-and-classes, elements). */
function specificity(selector) {
  const ids = (selector.match(/#[\w-]+/g) ?? []).length;
  const attrs = (selector.match(/\[[^\]]+\]/g) ?? []).length + (selector.match(/\.[\w-]+/g) ?? []).length;
  const elements = (selector.match(/(^|[\s>+~])[a-z]+/g) ?? []).length;
  return [ids, attrs, elements];
}

/** Does this selector apply to `#scroller` in the given body state? */
function matches(selector, state) {
  if (!/#scroller\b/.test(selector)) return false;
  for (const [, name, value] of selector.matchAll(/\[([\w-]+)=['"]([^'"]+)['"]\]/g)) {
    const key = name.replace(/^data-/, '');
    if (state[key] !== value) return false;
  }
  return true;
}

/** The value `#scroller` ends up with, resolving the cascade. */
function resolve(property, state) {
  const applicable = rules(css)
    .filter((rule) => matches(rule.selector, state) && rule.declarations.has(property));
  if (applicable.length === 0) return undefined;
  applicable.sort((a, b) => {
    const [ai, aa, ae] = specificity(a.selector);
    const [bi, ba, be] = specificity(b.selector);
    return ai - bi || aa - ba || ae - be || a.order - b.order;
  });
  return applicable[applicable.length - 1].declarations.get(property);
}

/** @covers REQ-LOG-111 */
describe('UT-LOG-111 — closing the details pane returns its space', () => {
  it('reserves no width once the commit is deselected', () => {
    // A closed pane takes no space: the log is not left squished beside an empty area on the right.
    expect(resolve('right', { details: 'closed', preview: 'right' })).toBeUndefined();
    expect(resolve('bottom', { details: 'closed', preview: 'bottom' })).toBeUndefined();
  });

  it('still reserves it while the pane is open — the control', () => {
    // Without this, deleting the placement rules entirely would pass the test above.
    expect(resolve('right', { details: 'open', preview: 'right' })).toBe('40%');
    expect(resolve('bottom', { details: 'open', preview: 'bottom' })).toBe('40%');
  });

  it('reserves nothing in either state when the preview is off', () => {
    expect(resolve('right', { details: 'open', preview: 'off' })).toBeUndefined();
    expect(resolve('right', { details: 'closed', preview: 'off' })).toBeUndefined();
  });

  it('leaves the bottom placement alone when the preview is on the right', () => {
    expect(resolve('bottom', { details: 'open', preview: 'right' })).toBeUndefined();
  });

  it('hides the pane itself when the selection is cleared', () => {
    const hidden = rules(css).find(
      (rule) => rule.selector === "body[data-details='closed'] #details",
    );
    expect(hidden?.declarations.get('display')).toBe('none');
  });

  it('would have caught the original defect', () => {
    // The regression this suite exists for, reconstructed: the old stylesheet had
    // `body[data-details='closed'] #scroller { right: 0 }` *before* an equally specific
    // `body[data-preview='right'] #scroller { right: 40% }`. Resolving that cascade gives
    // 40% — the bug — which is what the first assertion above now rules out.
    const old = `
      body[data-details='closed'] #scroller { right: 0; }
      body[data-preview='right'] #scroller { right: 40%; }
    `;
    const applicable = rules(old)
      .filter((rule) => matches(rule.selector, { details: 'closed', preview: 'right' }));
    applicable.sort((a, b) => {
      const [ai, aa, ae] = specificity(a.selector);
      const [bi, ba, be] = specificity(b.selector);
      return ai - bi || aa - ba || ae - be || a.order - b.order;
    });
    expect(applicable[applicable.length - 1].declarations.get('right')).toBe('40%');
  });
});

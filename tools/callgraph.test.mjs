/**
 * The call-graph helper's own controls — UT-ARC-034's checker, checked.
 *
 * The project's rule, from `BUILD-PLAN.md`: every test that asserts a checker *accepts*
 * something must also assert it *rejects* the near-miss. This file is that pair for
 * `callgraph.mjs`, whose whole purpose is to be harder to fool than the text window it
 * replaced — so a version of it that could not fail would be worse than the string
 * matching, not better, because it would look rigorous.
 *
 * The fixtures are written here in full rather than sliced out of the real webview: a
 * fixture that is a copy of the subject cannot show that the checker distinguishes a good
 * subject from a bad one.
 */

import { describe, it, expect } from 'vitest';
import {
  parse, functionsByName, callsIn, methodCallsIn, listenerFor, reachable,
  litUsesIn, litRenderAliases, litOnPath,
} from './callgraph.mjs';

/** A clean webview: the frame path is plain DOM, Lit is used only for the chrome. */
const CLEAN = `
import { html, render as litRender } from 'lit';

function paint(a, b) { canvas.getContext('2d').clearRect(a, b, 1, 1); }
function buildRow(row) {
  const element = document.createElement('div');
  element.textContent = row.hash;
  return element;
}
function render() { buildRow(rows[0]); paint(0, 1); }
const persist = () => vscode.setState({ scrollTop: scroller.scrollTop });

scroller.addEventListener('scroll', () => {
  requestAnimationFrame(() => { render(); persist(); });
});

function renderChrome() { litRender(html\`<b>chrome</b>\`, host); }
document.addEventListener('DOMContentLoaded', () => renderChrome());
`;

describe('the call-graph helper accepts a correct subject', () => {
  const source = parse(CLEAN);

  it('finds a listener by target and event', () => {
    expect(listenerFor(source, 'scroller', 'scroll')).not.toBeNull();
    // …and reports absence rather than returning something empty that reads as a pass.
    expect(listenerFor(source, 'scroller', 'wheel')).toBeNull();
    expect(listenerFor(source, 'nosuch', 'scroll')).toBeNull();
  });

  it('finds functions however they are spelled', () => {
    const named = functionsByName(source);
    // A declaration, and a `const` arrow — the second is the spelling the first cut missed.
    expect([...named.keys()]).toEqual(
      expect.arrayContaining(['paint', 'buildRow', 'render', 'persist', 'renderChrome']),
    );
  });

  it('walks transitively, not one level', () => {
    const handler = listenerFor(source, 'scroller', 'scroll');
    const names = reachable(source, handler).map(([name]) => name);
    // `render` is one call away, `buildRow` and `paint` are two.
    expect(names).toEqual(expect.arrayContaining(['render', 'buildRow', 'paint', 'persist']));
    // And it does not wander into what the frame path never calls.
    expect(names).not.toContain('renderChrome');
  });

  it('reads bare and method calls separately', () => {
    const render = functionsByName(source).get('render');
    expect([...callsIn(render)]).toEqual(expect.arrayContaining(['buildRow', 'paint']));
    expect(methodCallsIn(functionsByName(source).get('buildRow')))
      .toContain('document.createElement');
  });

  it('passes the clean frame path, and still sees the Lit that is legitimately there', () => {
    const handler = listenerFor(source, 'scroller', 'scroll');
    expect(litOnPath(source, handler)).toEqual([]);
    // The control: the checker is not simply blind to Lit. From the chrome entry it finds
    // both the template and the render call.
    const chrome = functionsByName(source).get('renderChrome');
    expect(litUsesIn(chrome, litRenderAliases(source)).map((use) => use.kind).sort())
      .toEqual(['html` template', 'litRender() call']);
  });

  it('takes the render alias from the import rather than guessing at the name', () => {
    expect(litRenderAliases(source)).toEqual(['litRender']);
    // A local `function render()` doing virtualisation is not Lit's render, and a checker
    // that assumed otherwise would fail the correct implementation.
    expect(litRenderAliases(parse("import { html } from 'lit';"))).toEqual([]);
    expect(litUsesIn(parse('function f() { render(); }'))).toEqual([]);
  });
});

describe('the call-graph helper rejects the near-misses', () => {
  const rejects = (source, note) => {
    const parsed = parse(source);
    const handler = listenerFor(parsed, 'scroller', 'scroll');
    expect(handler, note).not.toBeNull();
    expect(litOnPath(parsed, handler).length, note).toBeGreaterThan(0);
  };

  it('catches a Lit template directly in the handler', () => {
    rejects(CLEAN.replace('render(); persist();', 'litRender(html`<i>x</i>`, host);'), 'direct');
  });

  it('catches one hidden a call deeper — the case the text window missed', () => {
    // Measured on the real tree before this file existed: adding exactly this to
    // `render()` left all 1679 tier-1 tests green.
    rejects(CLEAN.replace('function render() { buildRow(rows[0]); paint(0, 1); }',
      'function render() { buildRow(rows[0]); paint(0, 1); litRender(html`<i>x</i>`, host); }'),
      'one call deep');
  });

  it('catches one hidden two calls deep', () => {
    rejects(CLEAN.replace('element.textContent = row.hash;',
      'litRender(html`<i>${row.hash}</i>`, element);'), 'two calls deep');
  });

  it('catches a Lit render renamed at the import', () => {
    rejects(CLEAN
      .replace("render as litRender", "render as paintChrome")
      .replace('litRender(html`<b>chrome</b>`, host)', 'paintChrome(html`<b>chrome</b>`, host)')
      .replace('function render() { buildRow(rows[0]); paint(0, 1); }',
        'function render() { buildRow(rows[0]); paint(0, 1); paintChrome(html`<i>x</i>`, host); }'),
      'aliased import');
  });

  it('catches a requestUpdate on the frame path', () => {
    rejects(CLEAN.replace('function render() { buildRow(rows[0]); paint(0, 1); }',
      'function render() { buildRow(rows[0]); paint(0, 1); chrome.requestUpdate(); }'),
      'requestUpdate');
  });

  it('does not confuse a Lit use that is off the path for one on it', () => {
    // The complement of the rejections above, and the reason they mean something: the
    // clean fixture already contains a Lit render, reachable from a *different* entry.
    const parsed = parse(CLEAN);
    expect(litOnPath(parsed, listenerFor(parsed, 'scroller', 'scroll'))).toEqual([]);
    expect(litOnPath(parsed, listenerFor(parsed, 'document', 'DOMContentLoaded')).length)
      .toBeGreaterThan(0);
  });
});

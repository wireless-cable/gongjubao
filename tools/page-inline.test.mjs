/**
 * UT-ARC-035 — every webview page carries its script and stylesheet inline, never by URL.
 *
 * @covers REQ-ARC-035
 *
 * VS Code 1.145.2 keeps a webview resource in its service worker's Cache Storage and answers later loads of the
 * same URL from it while the file's ETag is unchanged; a webview disposed mid-stream leaves the cut body there
 * as if whole. IT-CNF-044's merge page got `out/merge.js` cut at 256 KiB for the rest of a window. A page with
 * no URL to load has nothing to cut and nothing to cache.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inlineScript, inlineStyle, webviewDocument } from '../src/core/log/csp.ts';

const ROOT = join(import.meta.dirname, '..');
const sources = () => readdirSync(join(ROOT, 'src'), { recursive: true })
  .map((f) => `src/${String(f).replaceAll('\\', '/')}`)
  .filter((f) => f.endsWith('.ts') && !f.startsWith('src/webview/'));

describe('UT-ARC-035 — a page loads no script or stylesheet by URL', () => {
  it('builds no webview URI and writes no src= or stylesheet link in any page', () => {
    const byUrl = sources().filter((f) => /asWebviewUri\(|<script[^>]*\ssrc=|rel="stylesheet"/.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(byUrl).toEqual([]);
    // The control: the pages are still found, so an empty list is not a walk that read nothing.
    expect(sources().filter((f) => readFileSync(join(ROOT, f), 'utf8').includes('inlineScript(')).length).toBeGreaterThanOrEqual(8);
  });

  it('draws the script with the load\'s nonce and the stylesheet inline, and refuses what would end the element', () => {
    expect(inlineScript('n0nce', 'go();')).toBe('<script nonce="n0nce">go();</script>');
    expect(() => inlineScript('n', 'a = "</script>";')).toThrow(/<\/script/);
    expect(() => inlineScript('n', 'a = "</SCRIPT>";')).toThrow();
    expect(() => inlineScript('n', 'a = "<!--";')).toThrow();
    expect(inlineStyle('a{b:c}')).toBe('<style>a{b:c}</style>');
    expect(() => inlineStyle('a{}</style><script>')).toThrow(/<\/style/);
    expect(() => inlineStyle("@import './base.css';")).toThrow(/@import/);
    const page = webviewDocument({ cspSource: 'x', nonce: 'n', title: 'T', style: 'a{b:c}' }, '');
    expect(page).toContain('<style>a{b:c}</style>');
    expect(page).not.toContain('<link');
  });

  it('can inline every built page file: no bundle ends its element early, no stylesheet imports by URL', () => {
    const out = join(ROOT, 'out');
    expect(existsSync(join(out, 'merge.js')), 'out/ is not built; run npm run build first').toBe(true);
    const named = new Set(sources().flatMap((f) => [...readFileSync(join(ROOT, f), 'utf8').matchAll(/(?:pageFile\([^,]+,\s*|asset\(|file\()'([\w-]+\.(?:js|css))'/g)].map((m) => m[1])));
    expect([...named].sort()).toEqual(expect.arrayContaining(['merge.css', 'merge.js', 'side-by-side.js', 'three-way.js', 'webview.js', 'history.js', 'review.js', 'switch-page.js', 'worktree-page.js']));
    for (const name of named) {
      const text = readFileSync(join(out, name), 'utf8');
      expect(() => (name.endsWith('.js') ? inlineScript('n', text) : inlineStyle(text)), name).not.toThrow();
    }
  });
});

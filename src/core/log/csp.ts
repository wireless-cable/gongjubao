/**
 * The webview's Content-Security-Policy and its per-load nonce (REQ-ARC-030).
 *
 * Kept out of the adapter because the policy is the security boundary, and a security
 * boundary that can only be checked by launching a VS Code host is one nobody checks.
 * Here it is a string-returning function with a unit test.
 *
 * `default-src 'none'` is the whole point: everything the webview may load is then named
 * explicitly, so a directive that is missing fails closed rather than open.
 */

import { randomBytes } from 'node:crypto';

/**
 * A fresh nonce for one load.
 *
 * 128 bits, base64. REQ-ARC-030's acceptance asks that two loads differ, which is the
 * property that matters: a nonce reused across loads is a nonce an injected script can
 * be written against.
 */
export function createNonce(random: (size: number) => Buffer = randomBytes): string {
  return random(16).toString('base64');
}

/**
 * The policy for one load.
 *
 * `cspSource` is the webview's own origin, which VS Code supplies and which differs
 * between the desktop and the browser — hardcoding either is how a webview that works
 * locally fails in vscode.dev.
 *
 * Styles allow `'unsafe-inline'` deliberately and scripts never do. Lit sets element
 * styles through the CSSOM, and there is no nonce to attach to a style VS Code's own
 * theming injects; a script, by contrast, always has a tag to carry one. Allowing inline
 * script is what turns a rendering bug into code execution, so it is the one thing this
 * policy will not do.
 */
export function contentSecurityPolicy(cspSource: string, nonce: string): string {
  return [
    "default-src 'none'",
    `img-src ${cspSource} data:`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    `font-src ${cspSource} data:`,
  ].join('; ');
}

/**
 * The `<meta>` tag carrying it.
 *
 * A meta tag rather than a header because a webview's HTML is handed to VS Code as a
 * string; there is no response to put a header on.
 */
export function cspMetaTag(cspSource: string, nonce: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(cspSource, nonce)}">`;
}

/**
 * Every webview page's frame: the doctype, the charset, this load's policy, the
 * stylesheet and the title. Six panels wrote it out by hand, which is six places for the policy
 * tag to go missing; `body` is each page's own markup and scripts, which carry the same nonce.
 */
export function webviewDocument(
  // `style` is the page's stylesheet as text, drawn inline (`inlineStyle`).
  page: { cspSource: string; nonce: string; title: string; style: string; viewport?: boolean },
  body: string,
): string {
  const viewport = page.viewport ? '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n' : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
${cspMetaTag(page.cspSource, page.nonce)}
${viewport}${inlineStyle(page.style)}
<title>${escapeText(page.title)}</title>
</head>
<body>
${body}
</body>
</html>`;
}

/**
 * A page's script and stylesheet travel inside its HTML, never by URL.
 *
 * VS Code 1.145.2 serves a webview's resources through a service worker that keeps each response in Cache
 * Storage and answers later loads of the same URL from it when the file's ETag is unchanged. A webview
 * disposed while a file is still streaming closes that stream cleanly, after the 256 KiB chunks already
 * sent, and the worker stores the cut body as if it were whole: from then on every page of that window
 * that loads the URL gets the cut copy. IT-CNF-044's merge page got `out/merge.js` cut at byte 262144
 * (`Unexpected end of input`) for the rest of the window, and so would a user who closed a merge tab as it
 * opened. Inline there is no request, no worker and no cache.
 *
 * A source that could end its element early is refused rather than escaped: rewriting `</script` inside
 * minified code can change what the code means, and none of the bundles holds one today.
 */
export function inlineScript(nonce: string, source: string): string {
  if (/<\/script|<!--/i.test(source)) throw new Error('a page script holds </script or <!--, which would end its element');
  return `<script nonce="${nonce}">${source}</script>`;
}

/** The stylesheet inline. An `@import` would load by URL again, so the build must have bundled it. */
export function inlineStyle(source: string): string {
  if (/<\/style/i.test(source)) throw new Error('a page stylesheet holds </style, which would end its element');
  if (/@import\b/.test(source)) throw new Error('a page stylesheet still has an @import, which loads by URL');
  return `<style>${source}</style>`;
}

/** Text for an HTML element: the merge view's title is a repository path, someone else's to choose. */
const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function escapeText(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ENTITIES[c] ?? c);
}

/**
 * A JSON payload safe to embed in a `<script>` element (REQ-ARC-030).
 *
 * `JSON.stringify` escapes what JavaScript cares about and nothing HTML does, so a value
 * containing `</script>` closes the element it was written into and the rest of the payload
 * is parsed as markup. Every panel here embeds one: the merge view's is the *contents of a
 * conflicted file*, and the rebase editor's is a list of commit subjects — repository data
 * in both cases, so the string is somebody else's to choose.
 *
 * The policy above is what stops that being code execution — an injected `<script>` carries
 * no nonce and never runs. What it does not stop is the panel's own script being cut in
 * half, and `style-src 'unsafe-inline'` leaves an injected `<style>` free to redress what is
 * left. Escaping `<` closes both, and a browser parses `<` back to the same string, so
 * nothing downstream sees a different value.
 *
 * `three-way.ts` carried this as an inline `.replace` from WP-3.9; the two panels written
 * after it did not, each with a comment explaining that `textContent` made them safe. It
 * does — for the rendering. The payload is not the rendering.
 */
export function scriptPayload(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * Rendering a `Message` the way the extension does, for tier-1 tests.
 *
 * Not a test itself — the shared stub the tests use, so that an assertion about "what the
 * user reads" is checked against the *real* renderer rather than each file's own idea of
 * one. Three test files had grown private copies of this before it existed; they agreed
 * with each other and none had been compared with `src/l10n.ts`.
 *
 * Two things `vscode` supplies are stubbed, and both are honest stand-ins rather than
 * simplifications: identity translation, which is exactly what `l10n.t` does when no bundle
 * is loaded, and English for `Intl.ListFormat`.
 */

import { renderMessage } from '../src/core/l10n/render.ts';

/** The text a message renders to, or `null` for a `null` message. */
export const render = (value) =>
  (value === null || value === undefined ? value : renderMessage(value, (pattern) => pattern, 'en'));

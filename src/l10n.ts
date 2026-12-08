/**
 * The one place a {@link Message} from the pure layer becomes text (REQ-A11Y-020).
 *
 * `src/core/**` cannot import `vscode` (REQ-ARC-020), so it builds a pattern and its
 * arguments and stops there. This finishes the job, and it is deliberately three lines: the
 * rendering itself is pure and lives in `core/l10n/render.ts`, so a test can assert the
 * text a user actually sees rather than its own idea of it.
 *
 * What `vscode` supplies is the two things rendering cannot know on its own — the bundle to
 * translate against, and the language to format a list in.
 */

import * as vscode from 'vscode';
import { renderMessage } from './core/l10n/render';
import type { Message } from './core/l10n/message';

export function localise(value: Message): string {
  // `l10n.t` is given the pattern alone. It translates and would also substitute, but the
  // pattern is the translation key — substituting first would mean looking up a string with
  // the arguments already spliced into it, which no bundle contains.
  return renderMessage(value, (pattern) => vscode.l10n.t(pattern), vscode.env.language);
}

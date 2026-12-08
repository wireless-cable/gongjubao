/**
 * The Log's issue pattern, matched under a hard time limit (webfollow, after webharden).
 *
 * Host side only: `node:vm` cannot load in a webview, which is why `linkifyMessage`
 * (core/log/details.ts, also bundled into the Log's webview) takes this as a parameter.
 */

import { Script, createContext, type Context } from 'node:vm';

/**
 * How long the issue pattern may run on one message (webfollow). A pattern from the user's settings
 * or a trusted folder's ran on the extension host's thread, and a catastrophic one (`(a+)+$`)
 * backtracks for seconds on a few dozen characters, freezing every extension. `vm`'s `timeout`
 * interrupts a running regular expression (measured on Node 26: `(a+)+$` on 31 characters stopped
 * at 102 ms with a 100 ms limit), so the match runs there and the limit is hard.
 */
export const ISSUE_TIME_LIMIT_MS = 50;

let script: Script | undefined;
const SOURCE =
  // At most 256 matches: `(?=(x*))` on 4096 characters made 4097, 8.4 M captured characters and a
  // 17 MB details message.
  'JSON.stringify(Array.from(text.matchAll(new RegExp(pattern, "g")), (m) => [m.index, m[0], m[1] === undefined ? null : m[1]]).slice(0, 256))';
let issueContext: Context | undefined;

/**
 * The issue pattern's matches in `text`, run under a hard time limit: `timedOut` when it was
 * stopped (no links then), `invalid` when the pattern does not compile.
 */
export function issueMatches(pattern: string, text: string, timeoutMs = ISSUE_TIME_LIMIT_MS):
  { matches: Array<[number, string, string | null]>; timedOut: boolean; invalid: boolean } {
  if (typeof pattern !== 'string' || typeof text !== 'string') return { matches: [], timedOut: false, invalid: true };
  issueContext ??= createContext({});
  issueContext.pattern = pattern;
  issueContext.text = text;
  try {
    // A string across the realm boundary, so nothing from the context comes out as an object.
    script ??= new Script(SOURCE);
    const parsed: unknown = JSON.parse(script.runInContext(issueContext, { timeout: timeoutMs }) as string);
    if (!Array.isArray(parsed)) return { matches: [], timedOut: false, invalid: true };
    return { matches: parsed as Array<[number, string, string | null]>, timedOut: false, invalid: false };
  } catch (error) {
    const timedOut = (error as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
    return { matches: [], timedOut, invalid: !timedOut };
  } finally {
    issueContext.text = '';
  }
}


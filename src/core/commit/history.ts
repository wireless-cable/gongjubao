/**
 * Recent commit messages, for reuse (REQ-CMT-040).
 */
import { valueRows, withoutEndLines } from '../git/delimited';
import { isFullOid } from '../git/object-id';

/** NUL-delimited so a message containing newlines survives, which most do. */
export function historyArgs(limit = 30): string[] {
  return ['log', `--max-count=${limit}`, '-z', '--format=%H%x00%s%x00%B'];
}

interface PastMessage {
  hash: string;
  subject: string;
  /** The full message, which is what gets inserted. */
  body: string;
}

/**
 * Parse the history listing.
 *
 * Records arrive as hash, subject, body, repeating. The body is what a user wants back —
 * inserting only the subject would silently drop a carefully written body.
 */
export function parseHistory(records: readonly string[]): PastMessage[] {
  return valueRows(records, 3, ([hash = '']) => isFullOid(hash))
    .map(([hash = '', subject = '', body = '']) => ({ hash, subject, body: withoutEndLines(body) }));
}

/** Most recent first, and never the same message twice. */
export function dedupe(messages: readonly PastMessage[]): PastMessage[] {
  const seen = new Set<string>();
  const out: PastMessage[] = [];
  for (const message of messages) {
    const key = message.body.trim();
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(message);
  }
  return out;
}

/** How many messages typed in the box are kept. */
export const TYPED_LIMIT = 20;

/**
 * The messages typed in the message box, newest first, each
 * once, including ones never committed. `text` goes first; blank text changes nothing.
 */
export function rememberTyped(typed: readonly string[], text: string): string[] {
  const key = text.trim();
  if (key === '') return typed as string[];
  return [key, ...typed.filter((each) => each !== key)].slice(0, TYPED_LIMIT);
}

/**
 * Up (`older`) and Down (`newer`) through `count` typed messages. `-1` is the draft
 * being typed, `0` the newest message typed before it; Up stops at the oldest, Down at the draft.
 */
export function stepTyped(count: number, index: number, direction: 'older' | 'newer'): number {
  return direction === 'older' ? Math.min(index + 1, count - 1) : Math.max(index - 1, -1);
}

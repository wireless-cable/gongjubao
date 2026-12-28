/**
 * How long a git read may go unanswered before the extension says so and moves on.
 *
 * Thirty seconds: a cold 100 000-file working tree on WSL can honestly take ten
 * for `git status`, and a stuck one must still surface. One constant, named in the message, and
 * no setting until a row shows a need for one.
 */
import { message, type Message } from '../l10n/message';

export const GIT_DEADLINE_MS = 30_000;

let deadlineMs = GIT_DEADLINE_MS;

/** The deadline in force: `GIT_DEADLINE_MS`, unless a test host shortened it. */
export function gitDeadlineMs(): number {
  return deadlineMs;
}

/**
 * The test host's way to shorten the deadline, so IT-GIT-041 does not wait out 30 s.
 *
 * `activate` passes whether VS Code started it as a test host (`ExtensionMode.Test`, which only
 * `--extensionTestsPath` sets); anywhere else this is undefined, so neither a workspace, a setting
 * nor another extension can change the deadline. Called with nothing, it restores the 30 s.
 */
export function testDeadline(isTestHost: boolean): ((ms?: number) => void) | undefined {
  return isTestHost ? (ms) => { deadlineMs = ms ?? GIT_DEADLINE_MS; } : undefined;
}

/** The reason an abort carries when it is the deadline, not a newer request superseding it. */
export const DEADLINE = 'git-deadline';

/**
 * What a repository row and the Log say when `git status` did not answer, naming
 * `core.fsmonitor` and where it is set when it is: a stuck filesystem monitor makes `status` wait
 * for ever while `log`, `for-each-ref` and `rev-parse` answer at once (measured).
 */
export function statusDidNotAnswer(fsmonitor?: { readonly value: string; readonly origin: string }): Message {
  const seconds = deadlineMs / 1000;
  return fsmonitor
    ? message('git status did not answer in {0} s (core.fsmonitor is {1}, set in {2})', seconds, fsmonitor.value, fsmonitor.origin)
    : message('git status did not answer in {0} s', seconds);
}

/** The Log's step that did not finish: its git was stopped, and the next refresh tries again. */
export function logDidNotAnswer(): Message {
  return message('git did not answer in {0} s; the Log stopped waiting and tries again on the next refresh', deadlineMs / 1000);
}

/** The same for a regex filter: its pattern is the likely reason. */
export function logFilterTooSlow(): Message {
  return message('git did not answer in {0} s. A regular expression can be too slow for a very long commit message. Change the filter, or turn Regex off.', deadlineMs / 1000);
}

/** `git config --show-origin --get core.fsmonitor`'s answer: `file:/path<TAB>value`, or nothing. */
export function parseConfigOrigin(output: string): { value: string; origin: string } | undefined {
  const line = output.split('\n')[0] ?? '';
  const tab = line.indexOf('\t');
  if (tab < 0) return undefined;
  const value = line.slice(tab + 1).trim();
  return value === '' ? undefined : { value, origin: line.slice(0, tab).replace(/^file:/, '') };
}

/** A Log page that threw; the next refresh tries again. */
export function logCouldNotLoad(error: string): Message {
  return message('the Log could not load: {0}; it tries again on the next refresh', error);
}

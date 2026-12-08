/**
 * Operands `git pull` passes on to its own `git fetch`.
 *
 * `git pull --end-of-options <remote> <ref>` does **not** protect them: pull forwards its
 * operands to the fetch it runs internally, where a remote or ref named `--upload-pack=<path>`
 * is read as that option and runs `<path>`. A remote can advertise `refs/heads/--upload-pack=…`,
 * and an ordinary fetch brings it in as a remote-tracking ref, so the name is somebody else's to
 * choose. Measured through `GitExecutor`: the script ran.
 *
 * So every operand `pull` is given is checked here, once, by every builder that makes one.
 * The guard rather than replacing `pull` with `fetch` plus `merge`/`rebase FETCH_HEAD`: the
 * dialogs' *branch default* passes no flag on purpose, so that `pull.rebase`, `pull.ff`,
 * `branch.<name>.rebase` and `rebase.autoStash` decide, and re-implementing that resolution
 * here is a larger and less certain change than refusing a name git itself would misread.
 */

import { message, type Message } from '../l10n/message';

/** The first operand that `git pull` would hand its fetch as an option, or null when none would be. */
export function optionLikeOperand(...operands: readonly string[]): string | null {
  return operands.find((operand) => operand.startsWith('-')) ?? null;
}

/** Why the pull was not run, naming the operand. */
export function optionLikeRefusal(operand: string): Message {
  return message('GongJuBao will not pull {0}: a remote or branch name that begins with "-" reaches git\'s fetch as an option, which can run a program.', operand);
}

/**
 * The program git runs as its editor (REQ-RWR-047).
 *
 * REQ-RWR-047 is explicit that the rebase must be git's own: *"The editor MUST drive
 * `git rebase -i` with `GIT_SEQUENCE_EDITOR` pointed at a helper that writes the computed
 * todo, and `GIT_EDITOR` pointed at a helper that supplies reworded messages. It MUST NOT
 * reimplement rebase by cherry-picking."* This is that helper — both halves of it, since git
 * distinguishes them by the file it hands over and nothing else.
 *
 * It is a separate bundle because it runs as a separate process, spawned by git, with no
 * `vscode` module and no extension host around it. It does the least it possibly can: copy a
 * file the extension prepared before the rebase started. No logic here means no logic that
 * can differ from what REQ-RWR-043 showed the user.
 *
 * Communication is by directory, named in `GONGJUBAO_REBASE_DIR`:
 *
 * - `todo`      — the exact bytes for `git-rebase-todo`
 * - `messages`  — `hash NUL message` pairs, NUL-separated, one per `reword` row
 *
 * git also opens the message editor for a squash group, an `edit` row's amend and a commit
 * after a conflict, so call order says nothing about which commit is asking. The last line
 * of `rebase-merge/done`, beside the file git hands over, is the command being carried out:
 * a message is written only when that is a `reword` of a commit we hold one for.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/**
 * NUL, written as an escape.
 *
 * A commit message may contain any other byte, newlines included, so nothing printable can
 * separate them. Written as `\0` rather than typed because a literal control byte in source
 * is what `check:encoding` exists to reject — this project has produced five of them.
 */
const MESSAGE_SEPARATOR = '\0';

export function main(argv: readonly string[], env: NodeJS.ProcessEnv): number {
  const target = argv[2];
  const directory = env.GONGJUBAO_REBASE_DIR;
  if (!target || !directory) return 1;

  // git names the todo file `git-rebase-todo`; everything else it hands an editor during a
  // rebase is a commit message. Matching on the name rather than on call order, because a
  // rebase that stops for a conflict can open the message editor at a moment we did not
  // predict, and guessing wrong there would write a todo into a commit message.
  if (basename(target) === 'git-rebase-todo') {
    // Capture mode: copy git's own todo out and fail, so git abandons the rebase.
    //
    // The editor needs the todo git *would* have used — with `--update-refs` that includes
    // `update-ref` rows whose positions cannot be worked out from a commit list. Measured on
    // git 2.55: a sequence editor exiting non-zero leaves git at exit 1 with HEAD unchanged
    // and **no rebase in progress**, which is what makes reading the plan first safe.
    if (env.GONGJUBAO_REBASE_CAPTURE) {
      writeFileSync(env.GONGJUBAO_REBASE_CAPTURE, readFileSync(target, 'utf8'), 'utf8');
      return 1;
    }
    const todo = join(directory, 'todo');
    if (!existsSync(todo)) return 1;
    writeFileSync(target, readFileSync(todo, 'utf8'), 'utf8');
    return 0;
  }

  const messages = join(directory, 'messages');
  if (!existsSync(messages)) {
    // No queued messages: leave whatever git prepared, which is the original message. That
    // is the right outcome for an `edit` row's amend, and for a stop at a conflict.
    return 0;
  }

  const done = join(dirname(target), 'rebase-merge', 'done');
  if (!existsSync(done)) return 0;
  const current = readFileSync(done, 'utf8').trimEnd().split('\n').pop() ?? '';
  const commit = /^(?:reword|r)\s+([0-9a-f]+)/.exec(current)?.[1];
  if (commit === undefined) return 0;

  const queued = readFileSync(messages, 'utf8').split(MESSAGE_SEPARATOR);
  for (let index = 0; index + 1 < queued.length; index += 2) {
    const hash = queued[index] as string;
    // The todo holds abbreviated hashes and `done` full ones.
    if (hash !== '' && commit.startsWith(hash)) {
      writeFileSync(target, queued[index + 1] as string, 'utf8');
      return 0;
    }
  }
  return 0;
}

/* c8 ignore start -- the process entry point; `main` is what the tests call. */
if (require.main === module) {
  process.exit(main(process.argv, process.env));
}
/* c8 ignore stop */

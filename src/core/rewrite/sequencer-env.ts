/**
 * The environment that points git at our helper (REQ-RWR-047).
 *
 * Pure, so the quoting — the part most likely to be wrong and least likely to be noticed —
 * is testable without spawning anything.
 *
 * **git runs the editor through a shell.** `GIT_SEQUENCE_EDITOR` is a command line, not an
 * argv, and git appends the filename to it before handing the whole string to `sh -c`. So
 * both the interpreter and the script path have to survive shell word-splitting, which they
 * do not on any machine whose user name has a space in it — `C:\Users\Ada Lovelace` and
 * `/Users/Ada Lovelace` are both ordinary. Each is quoted for that reason.
 */

interface SequencerPaths {
  /** The interpreter: node, or Electron running as node. */
  readonly execPath: string;
  /** The bundled helper, `out/rebase-helper.js`. */
  readonly helperPath: string;
  /** Scratch directory the helper reads its instructions from. */
  readonly directory: string;
}

/**
 * Wrap a path so a shell hands it back as one word.
 *
 * Single quotes, with the POSIX escape for an embedded single quote, because a
 * double-quoted string still expands `$`, backticks and `\` — and a repository path is not
 * something this extension controls.
 */
export function shellQuote(path: string): string {
  return `'${path.split("'").join(`'\\''`)}'`;
}

/**
 * The same environment, but the helper copies git's todo out and fails instead.
 *
 * Two phases rather than one, because REQ-RWR-041's `update-ref` rows are git's to place and
 * the editor has to show them before the user plans anything.
 */
export function captureEnvironment(paths: SequencerPaths, capturePath: string): Record<string, string> {
  return { ...sequencerEnvironment(paths), GONGJUBAO_REBASE_CAPTURE: capturePath };
}

export function sequencerEnvironment(paths: SequencerPaths): Record<string, string> {
  const command = `${shellQuote(paths.execPath)} ${shellQuote(paths.helperPath)}`;
  return {
    // REQ-RWR-047: one helper, both roles. git tells them apart by the filename it passes.
    GIT_SEQUENCE_EDITOR: command,
    GIT_EDITOR: command,
    GONGJUBAO_REBASE_DIR: paths.directory,
    // The extension host's `process.execPath` is the Electron binary, not node. Without
    // this it would try to open a window instead of running the script. Harmless when the
    // interpreter really is node, which is what makes one code path serve both.
    ELECTRON_RUN_AS_NODE: '1',
  };
}

/**
 * Reworded messages, each after the hash of the `reword` row it belongs to, all NUL-separated.
 *
 * NUL because a commit message may contain every other byte, newlines included. Keyed rather
 * than queued: git opens the message editor for a squash or fixup group too, and a queue
 * consumed in call order gave the reword's message to the squash before it.
 */
export function queuedMessages(messages: readonly (readonly [hash: string, message: string])[]): string {
  return messages.flat().join('\0');
}

/**
 * External diff and merge tools (REQ-DIF-023).
 *
 * The specification's four placeholders, verified: `%1` left, `%2` right, `%3` base, `%4` output,
 * with a per-tool "trust process exit code" option.
 *
 * **This module builds an argument vector and nothing else.** It does not spawn, and the
 * strings it produces are passed to a process **without a shell**. That is the whole
 * safety story: a tool command is user configuration naming a program to run, so it is
 * trusted by construction — but the *file paths* substituted into it come from the
 * repository, and a path containing `; rm -rf ~` is only dangerous if something feeds the
 * result to a shell. Nothing here does: the tools are started by `src/diff/external-tools.ts`, git by
 * `src/git/executor.ts` and gpg by `src/log/signature-trust.ts`, none with `shell: true`. The program is
 * found by `programOnPath`, which takes only absolute paths, because the tool's working folder is the
 * repository.
 */

export interface ExternalTool {
  /** Shown in the picker when more than one tool matches. */
  readonly name: string;
  /** The program to run. Not a shell line — the first element of an argv. */
  readonly command: string;
  /** Arguments, each of which may contain placeholders. */
  readonly args: readonly string[];
  /** Glob-ish extensions this tool handles, or empty for "any file". */
  readonly extensions?: readonly string[];
  /**
   * Whether a zero exit means the user finished successfully.
   *
   * The specification calls this `Trust process exit code`. With it off, the user is asked whether
   * the merge succeeded — which is right for tools that exit 0 when you close the window
   * without saving, and there are several.
   */
  readonly trustExitCode?: boolean;
}

interface ToolFiles {
  readonly left: string;
  readonly right: string;
  readonly base?: string;
  readonly output?: string;
}

/**
 * Substitute the placeholders.
 *
 * A placeholder with no corresponding file becomes the empty string rather than being
 * left as `%3`: a diff tool handed the literal text `%3` would try to open a file by that
 * name and fail in a way that looks like the tool's bug rather than a missing base.
 *
 * Substitution is done **per argument**, never by joining into a command line. Joining is
 * what would make quoting matter, and quoting is what goes wrong.
 */
export function substituteArgs(args: readonly string[], files: ToolFiles): string[] {
  const values: Record<string, string> = { '%1': files.left, '%2': files.right, '%3': files.base ?? '', '%4': files.output ?? '' };
  // One pass with a function: a replacement string reads `$$`, `$&` and `` $` `` as patterns, and a
  // later pass would substitute a `%2` inside a file name substituted earlier.
  return args.map((arg) => arg.replace(/%[1-4]/g, (placeholder) => values[placeholder]!));
}

/** Which configured tools apply to a path. */
export function toolsFor(tools: readonly ExternalTool[], path: string): ExternalTool[] {
  const extension = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : '';
  return tools.filter((tool) => {
    if (!tool.extensions || tool.extensions.length === 0) return true;
    return tool.extensions.some((candidate) => candidate.replace(/^[*.]+/, '').toLowerCase() === extension);
  });
}

/**
 * Whether a tool entry is usable.
 *
 * Configuration arrives as `object[]` from the settings file, so it may be anything at
 * all. A malformed entry is skipped rather than throwing: one bad row in a tool table
 * should not stop the other rows working, and it certainly should not stop the diff.
 */
export function isExternalTool(value: unknown): value is ExternalTool {
  if (typeof value !== 'object' || value === null) return false;
  const tool = value as Record<string, unknown>;
  return (
    typeof tool.name === 'string' && tool.name !== '' &&
    typeof tool.command === 'string' && tool.command !== '' &&
    Array.isArray(tool.args) && tool.args.every((arg) => typeof arg === 'string')
  );
}

export function readTools(value: unknown): ExternalTool[] {
  return Array.isArray(value) ? value.filter(isExternalTool) : [];
}

/**
 * What to do with the tool's exit code (REQ-DIF-023).
 *
 * `'trust'` takes the exit code as the answer. `'ask'` puts the question to the user,
 * which is the right default for a merge: several tools exit 0 when their window is closed
 * without saving anything, and treating that as "merged successfully" would mark a
 * conflict resolved that is not.
 */
export function exitCodePolicy(tool: ExternalTool): 'trust' | 'ask' {
  return tool.trustExitCode === true ? 'trust' : 'ask';
}

export const MERGE_SUCCEEDED_QUESTION = 'Did the merge complete successfully?';

/**
 * The first directory on `PATH` holding an executable `name`, or `null`.
 *
 * Asked of the `PATH` the extension host has, which is what spawning by name would use.
 * `isExecutable` is the one filesystem question, passed in so this stays pure.
 */
export function findOnPath(
  name: string,
  pathVariable: string,
  isExecutable: (candidate: string) => boolean,
  platform: string = process.platform,
  pathExtensions: string = process.env.PATHEXT ?? '.COM;.EXE',
): string | null {
  const separator = platform === 'win32' ? ';' : ':';
  const names = platform === 'win32' ? windowsNames(name, pathExtensions) : [name];
  // A relative entry (`.`, `node_modules/.bin`) resolves in the spawn's working folder, the repository.
  for (const directory of pathVariable.split(separator).filter((entry) => isAbsolute(entry, platform))) {
    for (const candidate of names) {
      const full = `${directory.replace(/[\\/]+$/, '')}/${candidate}`;
      if (isExecutable(full)) return full;
    }
  }
  return null;
}

/**
 * The names a spawn without a shell can start on Windows, in `PATHEXT` order: `.com` and `.exe` only, as a
 * `.cmd` or `.bat` needs a shell (Node refuses it with EINVAL). A name that already ends in one is taken as written.
 */
function windowsNames(name: string, pathExtensions: string): string[] {
  const spawnable = pathExtensions.split(';').map((ext) => ext.trim().toLowerCase()).filter((ext) => ext === '.com' || ext === '.exe');
  return /\.(?:com|exe)$/i.test(name) ? [name] : spawnable.map((ext) => `${name}${ext}`);
}

/** Whether `path` is absolute on `platform`: a drive or UNC path on Windows, a leading `/` elsewhere. */
function isAbsolute(path: string, platform: string): boolean {
  return platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(path) : path.startsWith('/');
}

/**
 * The program to start for `command`: a name without a folder is looked up on `PATH` here, because
 * Node on Windows looks in the child's working folder first, and that is the repository, which can hold a
 * `bcompare.exe` or a `scalar.exe` of its own. Null when `PATH` has none: not started. An absolute path is
 * used as written; a relative one is null, as it resolves in the repository too.
 */
export function programOnPath(
  command: string,
  pathVariable: string,
  isExecutable: (candidate: string) => boolean,
  platform: string = process.platform,
  pathExtensions?: string,
): string | null {
  if (/[\\/]/.test(command)) return isAbsolute(command, platform) ? command : null;
  return findOnPath(command, pathVariable, isExecutable, platform, pathExtensions);
}

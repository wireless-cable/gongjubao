/**
 * What must be checked before a commit (REQ-CMT-051…058).
 *
 * Every guard returns the same shape, so the caller runs them in order and stops at the
 * first that blocks. Two kinds: a *block* the user cannot proceed past, and a *confirm*
 * they can, with the choices the requirement names.
 *
 * Pure: what a guard decides, and the words it decides it in, are provable without a
 * dialog.
 */

import { message, type Message } from '../l10n/message';

/** The title of a confirm over a page. */
export const COMMIT_ANYWAY = message('Commit anyway?');

type GuardSeverity = 'block' | 'confirm';

export interface GuardResult {
  id: string;
  severity: GuardSeverity;
  /** A pattern and its arguments; `src/l10n.ts` turns it into text (REQ-A11Y-020). */
  message: Message;
  /** For a confirm over a page, whose title is `COMMIT_ANYWAY`: `message` without that question, when it has it. */
  text?: Message;
  /**
   * For a confirm: the buttons, in order. **The first is the cancel choice**: a modal draws
   * its own Cancel, so the adapter shows only the rest and reads a dismissed dialog as the
   * first. A guard that lists Cancel anywhere else commits when the user presses it.
   */
  choices?: string[];
  /** The setting that silences this warning, where one exists (REQ-CMT-053…056). */
  suppressedBy?: string;
  /** What the caller should focus so the user can fix it. */
  focus?: 'message' | 'changes';
}

export interface CommitContext {
  includedPaths: readonly string[];
  message: string;
  allowEmptyCommit: boolean;
  detached: boolean;
  operation: string;
  workspaceTrusted: boolean;
  branch: string | null;
}

/**
 * REQ-CMT-058: hooks must not run in an untrusted workspace, and the acceptance is
 * explicit that commit is disabled entirely rather than run with `--no-verify`.
 *
 * Quietly skipping hooks would be worse than refusing: a repository's `pre-commit` may be
 * the only thing stopping a secret being committed, and the user would never know it had
 * not run.
 */
export function untrustedWorkspaceGuard(context: CommitContext): GuardResult | null {
  if (context.workspaceTrusted) return null;
  return {
    id: 'untrusted',
    severity: 'block',
    message: message('This workspace is not trusted, so committing is disabled.'
      + ' A repository can configure hooks that run on commit, and those must not run'
      + ' untrusted. Trust the workspace to commit.'),
  };
}

/** REQ-CMT-051 */
export function emptyCommitGuard(context: CommitContext): GuardResult | null {
  if (context.includedPaths.length > 0 || context.allowEmptyCommit) return null;
  return {
    id: 'empty-commit',
    severity: 'block',
    message: message('Nothing is staged, so there is nothing to commit.'
      + ' Stage a change, or choose Commit Empty.'),
    focus: 'changes',
  };
}

/** REQ-CMT-052 */
export function emptyMessageGuard(context: CommitContext): GuardResult | null {
  if (context.message.trim() !== '') return null;
  return {
    id: 'empty-message',
    severity: 'block',
    message: message('A commit message is required.'),
    focus: 'message',
  };
}

/** REQ-CMT-053 — naming the state, and suppressible. */
export function repositoryStateGuard(context: CommitContext): GuardResult | null {
  if (!context.detached && context.operation === 'none') return null;

  // Two whole questions rather than one sentence with a clause spliced in. The clause was
  // the concatenation REQ-A11Y-020 forbids, and a translator cannot reorder "Commit
  // anyway?" around a fragment it never sees.
  const what = context.detached
    ? message('Commit anyway? HEAD is detached, so this commit will not update any branch'
      + ' and is easily lost.')
    : message('Commit anyway? A {0} is in progress, so this commit becomes part of it.',
      context.operation);

  return {
    id: 'repository-state',
    severity: 'confirm',
    message: what,
    text: context.detached
      ? message('HEAD is detached, so this commit will not update any branch and is easily lost.')
      : message('A {0} is in progress, so this commit becomes part of it.', context.operation),
    choices: ['Cancel', 'Commit'],
    suppressedBy: 'warnAboutDetachedHead',
  };
}

// --- CRLF (REQ-CMT-054) --------------------------------------------------------------

interface CrlfSettings {
  /** `core.autocrlf`: true, input, or false. */
  autocrlf: string | null;
  /** Whether `.gitattributes` marks the path as text with LF endings. */
  attributeWantsLf: boolean;
}

/**
 * Whether the repository stores LF for a path, so that staged CRLF content is what the warning is for.
 *
 * `core.autocrlf=input` and `=true` both mean the repository stores LF; an explicit
 * `eol=lf` attribute says the same more locally.
 */
export function wantsLf(settings: CrlfSettings): boolean {
  const autocrlf = settings.autocrlf?.trim().toLowerCase();
  return settings.attributeWantsLf || autocrlf === 'input' || autocrlf === 'true';
}

/**
 * The reads the CRLF check makes, at most four git runs (these three and `config --get
 * core.autocrlf`) whatever the number of staged files.
 *
 * It ran `git show :0:<path>` and `git check-attr` for each staged file, and every git run loads
 * the whole index: on the stress fixture (90 201 files) about 60 ms a file, so 59 s for 1 000
 * staged files, before Commit showed anything at all.
 *
 * - `STAGED_BLOBS_READ`: the index, NUL-delimited, for each staged path's stage-0 object id.
 * - `BLOBS_READ`: those objects' content, object ids on stdin, one per line (an id has no newline,
 *   which a path may).
 * - `EOL_READ`: the `eol` attribute of the paths that have CRLF, NUL-delimited on stdin; run only
 *   when `core.autocrlf` does not already ask for LF.
 */
export const STAGED_BLOBS_READ = ['ls-files', '--stage', '-z'] as const;
export const BLOBS_READ = ['cat-file', '--batch'] as const;
export const EOL_READ = ['check-attr', '-z', '--stdin', 'eol'] as const;

/**
 * One `ls-files --stage -z` record (`<mode> <oid> <stage>\t<path>`) as `[path, oid]`, when it is a
 * stage-0 entry for a path in `wanted` and not a submodule (whose id is a commit in another
 * repository; `git show :0:<submodule>` failed on it, and it was skipped then too).
 */
export function stagedBlob(record: string, wanted: ReadonlySet<string>): [string, string] | null {
  const tab = record.indexOf('\t');
  if (tab < 0) return null;
  const path = record.slice(tab + 1);
  const [mode, oid, stage] = record.slice(0, tab).split(' ');
  if (stage !== '0' || mode === '160000' || oid === undefined || !wanted.has(path)) return null;
  return [path, oid];
}

/**
 * Reads `cat-file --batch` output a chunk at a time and collects the object ids whose content holds
 * CRLF, without keeping any content: a staged file of any size costs no memory here.
 *
 * Each object is `<oid> <type> <size>\n<content>\n`; one git cannot read is `<name> missing\n`.
 */
export class CrlfScanner {
  readonly found = new Set<string>();
  private header = '';
  private oid = '';
  /** Bytes of the current object still to come, its trailing newline included; 0 while reading a header. */
  private remaining = 0;
  private lastWasCr = false;
  private readonly decoder = new TextDecoder();

  push(chunk: Uint8Array): void {
    let at = 0;
    while (at < chunk.length) {
      if (this.remaining > 0) {
        const take = Math.min(chunk.length - at, this.remaining);
        // The object's last byte is the newline git adds after the content, not content.
        this.scan(chunk, at, at + Math.min(take, this.remaining - 1));
        this.remaining -= take;
        at += take;
        continue;
      }
      const newline = chunk.indexOf(0x0a, at);
      if (newline < 0) {
        this.header += this.decoder.decode(chunk.subarray(at));
        return;
      }
      const fields = (this.header + this.decoder.decode(chunk.subarray(at, newline))).split(' ');
      this.header = '';
      at = newline + 1;
      if (fields.length !== 3) continue;
      this.oid = fields[0] as string;
      this.remaining = Number(fields[2]) + 1;
      this.lastWasCr = false;
    }
  }

  private scan(chunk: Uint8Array, from: number, to: number): void {
    if (from >= to || this.found.has(this.oid)) return;
    if (this.lastWasCr && chunk[from] === 0x0a) this.found.add(this.oid);
    for (let at = chunk.indexOf(0x0d, from); at >= 0 && at < to - 1; at = chunk.indexOf(0x0d, at + 1)) {
      if (chunk[at + 1] === 0x0a) {
        this.found.add(this.oid);
        break;
      }
    }
    this.lastWasCr = chunk[to - 1] === 0x0d;
  }
}

/** The paths `check-attr -z eol` gives `eol=lf`: its output is `<path>\0eol\0<value>\0` per path. */
export function eolLfPaths(output: string): Set<string> {
  const fields = output.split('\0');
  const lf = new Set<string>();
  for (let at = 0; at + 2 < fields.length; at += 3) {
    if (fields[at + 1] === 'eol' && fields[at + 2] === 'lf') lf.add(fields[at] as string);
  }
  return lf;
}

/** The CRLF choice that normalises the staged content before committing (REQ-CMT-054). */
export const CRLF_FIX = 'Fix and Commit';

/**
 * CRLF to LF, and nothing else: a lone CR is content, not a line ending. On the blob's bytes:
 * every other byte is left exactly as it was, so a file that
 * is not UTF-8 keeps its encoding; it was decoded as UTF-8 and written back with U+FFFD.
 */
export function crlfToLf(bytes: Buffer): Buffer {
  const out = Buffer.allocUnsafe(bytes.length);
  let length = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] === 0x0d && bytes[index + 1] === 0x0a) continue;
    out[length] = bytes[index] as number;
    length += 1;
  }
  return out.subarray(0, length);
}

/** REQ-CMT-054's verified choices. */
export function crlfGuard(paths: readonly string[]): GuardResult | null {
  if (paths.length === 0) return null;
  const named = paths.slice(0, 3);
  const extra = paths.length - named.length;
  return {
    id: 'crlf',
    severity: 'confirm',
    // Two whole sentences, chosen by whether the list was truncated, rather than one with
    // "and N more" appended. The paths are a list the adapter renders with
    // `Intl.ListFormat`; their contents are git data and are never translated.
    message: extra === 0
      ? message('{0} staged {0,choice,1#file uses|2#files use} CRLF line separators,'
        + " which this repository's settings say should be LF: {1}.", paths.length, named)
      : message('{0} staged {0,choice,1#file uses|2#files use} CRLF line separators,'
        + " which this repository's settings say should be LF: {1}, and {2} more.",
      paths.length, named, extra),
    choices: ['Cancel', CRLF_FIX, 'Commit As Is'],
    suppressedBy: 'warnAboutCrlf',
  };
}

// --- Large files (REQ-CMT-055) --------------------------------------------------------

export interface SizedPath {
  path: string;
  bytes: number;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

/** Files over the configured megabyte threshold; `null` disables the check. */
export function oversizedFiles(files: readonly SizedPath[], limitMb: number | null): SizedPath[] {
  if (limitMb === null) return [];
  const limit = limitMb * 1024 * 1024;
  return files.filter((file) => file.bytes > limit);
}

export function largeFileGuard(files: readonly SizedPath[]): GuardResult | null {
  if (files.length === 0) return null;
  // `path (size)` is not prose: the path is git data and the size is a number in units git
  // and every file manager already agree on. It is one list item, not a sentence.
  const named = files.slice(0, 3).map((file) => `${file.path} (${formatBytes(file.bytes)})`);
  const extra = files.length - named.length;
  return {
    id: 'large-file',
    severity: 'confirm',
    message: extra === 0
      ? message('Committing large {0,choice,1#file|2#files}: {1}.', files.length, named)
      : message('Committing large {0,choice,1#file|2#files}: {1}, and {2} more.',
        files.length, named, extra),
    choices: ['Cancel', 'Commit'],
    suppressedBy: 'warnAboutLargeFilesMb',
  };
}

// --- Problematic filenames (REQ-CMT-056) ----------------------------------------------

/** Device names Windows reserves, with or without an extension. */
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

/**
 * Characters Windows forbids in a path component.
 *
 * Deliberately *not* including the space: Windows allows spaces in filenames, and
 * flagging every path containing one would make the warning noise the user learns to
 * dismiss. A *trailing* space is a separate problem and is checked below.
 *
 * The control range is spelled with escapes rather than raw bytes. Written literally it
 * put a NUL byte in this file, and `grep` then treats the whole file as binary: a scan
 * over `src/` skips it without saying so.
 */
const WINDOWS_ILLEGAL = /[<>:"|?*\x00-\x1f]/;

interface FilenameProblem {
  path: string;
  /** Why, as a pattern the adapter localises (REQ-A11Y-020). */
  reason: Message;
}

/**
 * Names that will not check out somewhere else (REQ-CMT-056).
 *
 * Two distinct hazards. A name Windows refuses outright makes the repository unusable
 * there. Two paths differing only in case coexist happily on Linux and collide on the
 * default macOS and Windows filesystems, where checking out one silently overwrites the
 * other.
 */
export function problematicFilenames(
  staged: readonly string[],
  tracked: readonly string[],
): FilenameProblem[] {
  const problems: FilenameProblem[] = [];

  for (const path of staged) {
    for (const segment of path.split('/')) {
      if (segment === '') continue;
      if (WINDOWS_RESERVED.test(segment)) {
        problems.push({ path, reason: message('"{0}" is a reserved device name on Windows', segment) });
        break;
      }
      if (WINDOWS_ILLEGAL.test(segment)) {
        problems.push({ path, reason: message('contains a character Windows does not allow in a filename') });
        break;
      }
      if (/[. ]$/.test(segment)) {
        problems.push({ path, reason: message('ends in a dot or a space, which Windows silently strips') });
        break;
      }
    }
  }

  // Case collisions, against everything already tracked and within the staged set itself.
  const byLower = new Map<string, string>();
  for (const path of tracked) byLower.set(path.toLowerCase(), path);
  for (const path of staged) {
    const existing = byLower.get(path.toLowerCase());
    if (existing !== undefined && existing !== path) {
      problems.push({
        path,
        reason: message('differs only in case from "{0}", which collides on macOS and Windows', existing),
      });
    } else {
      byLower.set(path.toLowerCase(), path);
    }
  }

  return problems;
}

export function filenameGuard(problems: readonly FilenameProblem[]): GuardResult | null {
  if (problems.length === 0) return null;
  // Each item is a message of its own — a path, then the reason it is a problem — because
  // the reason is prose and has to reach the reader in their language too. The adapter
  // renders each and joins them with `Intl.ListFormat`.
  const named = problems.slice(0, 3).map((problem) => message('{0} — {1}', problem.path, problem.reason));
  const extra = problems.length - named.length;
  return {
    id: 'bad-filename',
    severity: 'confirm',
    message: extra === 0
      ? message('{0} staged {0,choice,1#file has a name|2#files have names} that may cause'
        + ' problems on other systems: {1}.', problems.length, named)
      : message('{0} staged {0,choice,1#file has a name|2#files have names} that may cause'
        + ' problems on other systems: {1}, and {2} more.', problems.length, named, extra),
    choices: ['Cancel', 'Commit'],
    suppressedBy: 'warnAboutBadFileNames',
  };
}

/**
 * Run the blocking guards in order.
 *
 * Trust first, because REQ-CMT-058 disables committing outright and nothing else should
 * be evaluated — let alone shown — once that holds.
 */
export function blockingGuards(context: CommitContext): GuardResult | null {
  return (
    untrustedWorkspaceGuard(context) ??
    emptyMessageGuard(context) ??
    emptyCommitGuard(context) ??
    null
  );
}

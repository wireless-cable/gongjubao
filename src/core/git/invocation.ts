/**
 * How every `git` invocation is built (REQ-GIT-020, REQ-GIT-021).
 *
 * Pure: it produces argv and an environment, and spawns nothing.
 */

/** A read-only query must not take optional locks; a mutating one may. */
export type Intent = 'read' | 'mutate';

/**
 * Configuration git must not be allowed to pick up from the user or the repository,
 * because it would change how output parses.
 *
 * `core.quotepath=false` returns non-ASCII paths literally instead of escaped, which is
 * what makes `ü/ä.txt` survive the round trip.
 */
export const BASE_CONFIG: readonly string[] = [
  '-c', 'core.quotepath=false',
  // A repository's `i18n.logOutputEncoding = UTF-16` put a NUL after every byte of
  // `log -z` (46 NULs for one commit instead of 2, measured), which no NUL-delimited parser
  // survives. The extension decodes UTF-8, so git is told to produce it.
  '-c', 'i18n.logOutputEncoding=UTF-8',
  // Every patch this extension builds and applies is read from a diff with `a/` and
  // `b/` (`parsePatch`, `apply -p1`). A user's `diff.noprefix=true` made `diff --git f f`, and
  // `-p1` then patched the wrong file; `diff.mnemonicPrefix` and `diff.srcPrefix`/`dstPrefix`
  // change them too. Overridden here, once, for every diff, show and stash show (measured on
  // git 2.56: each restores `a/` and `b/`; an older git ignores a key it does not know).
  '-c', 'diff.noprefix=false',
  '-c', 'diff.mnemonicPrefix=false',
  '-c', 'diff.srcPrefix=a/',
  '-c', 'diff.dstPrefix=b/',
  // With the setting on, git prints a signature check in front of each signed commit of `log`, `show`, `reflog` and
  // `stash list`, which no parser expects. A format with `%G?` and an explicit `--show-signature` still check.
  '-c', 'log.showSignature=false',
  // Git writes this format in the todo of a rebase, one line for each commit, and does not look for a newline in it. With
  // `%s%n%b`, a line `exec <command>` in the message of a commit ran as a step, also in a rebase that shows no todo and in
  // `pull --rebase` (measured on 2.56). `%s` is one line for every message.
  '-c', 'rebase.instructionFormat=%s',
];

import { optionWords, subcommandAt } from '../review/describe';
import { readOnlyUse } from '../review/scope';
import { isAbsoluteOn } from '../workspace/paths';

/**
 * Configuration that makes a repository run a program of its choosing (REQ-ARC-041).
 *
 * Git reads these from the repository's own `.git/config`, which anyone who hands over a
 * folder controls. Each one is set empty, which is how git is told there is no helper:
 *
 * - `core.fsmonitor` runs on `git status` — and `status` is the first thing this extension
 *   does on activation, so a hostile folder would execute code before the user clicks
 *   anything. Verified against git 2.55: with a helper configured, our exact status argv
 *   ran it.
 * - `diff.external` replaces the diff machinery with a program, and every gutter marker
 *   and change action runs `git diff`.
 * - `core.hooksPath` redirects hooks, and `core.sshCommand` / `core.askpass` /
 *   `credential.helper` name programs a network command would run.
 *
 * Applied only while the workspace is untrusted. Once the user has trusted a folder they
 * have accepted its configuration, and disabling `core.fsmonitor` there would take away a
 * setting people adopt precisely because it makes `status` fast on a large repository.
 *
 * - `gpg.program`, `gpg.ssh.program` and `gpg.x509.program` run on every `%G?` the Log asks
 *   for. Measured on git 2.56: a repository `gpg.program` pointing
 *   at a script ran when this extension's untrusted argv read one signed commit with
 *   `--format=%G?`. Emptied, `%G?` answers `N` and nothing runs.
 * - `core.alternateRefsCommand` runs on `--alternate-refs`, for a repository with alternates.
 * - `diff.autoRefreshIndex` lets `git diff` write the index, also with `GIT_OPTIONAL_LOCKS=0`, and that
 *   write starts the `post-index-change` hook. Off, a read writes nothing.
 *
 * This is not the whole of the defence. Attributes name `filter` and `diff` drivers, and
 * those are per-driver keys no fixed list can name — and they run on *reads*, not only on
 * the mutating commands that are refused outright: measured on git 2.56, a clean filter ran
 * on `status` when a file's stat information was stale (any freshly copied folder), and
 * `blame` ran both the clean filter and the textconv. `driverOverrides` covers them, from
 * the repository's own configuration, because only that can say which drivers exist.
 */
export const UNTRUSTED_CONFIG: readonly string[] = [
  '-c', 'core.fsmonitor=',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'diff.external=',
  '-c', 'core.sshCommand=',
  '-c', 'core.askpass=',
  '-c', 'credential.helper=',
  '-c', 'protocol.ext.allow=never',
  '-c', 'uploadpack.packObjectsHook=',
  '-c', 'gpg.program=',
  '-c', 'gpg.ssh.program=',
  '-c', 'gpg.x509.program=',
  '-c', 'core.alternateRefsCommand=',
  '-c', 'diff.autoRefreshIndex=false',
];

/**
 * Lists the names of the keys that can hold a driver or a hook. Names only: a value is never needed, and one that is
 * not UTF-8 must not matter. The pattern matches the section alone and `parseDriverKeys` reads the rest, because a
 * driver's name is any bytes but a newline and a NUL, the empty name included.
 */
export const DRIVER_QUERY: readonly string[] = ['config', '-z', '--name-only', '--get-regexp', '^(filter|diff|merge|hook)\\.'];

/**
 * The configuration keys through which attributes run a program, and the configured hooks.
 *
 * `filter.<driver>.clean|smudge|process` run when content goes in or out of the index — on
 * `status` too, whenever a file's stat information is stale. `diff.<driver>.textconv` runs
 * on `blame`, `log -p`, `log -L`. `diff.<driver>.command` and `merge.<driver>.driver` are
 * external diff and merge programs. The attribute that selects a driver can come from the
 * tree's `.gitattributes`, `.git/info/attributes` or a repository-set `core.attributesFile`
 * — `--attr-source` reaches only the first, which is why the drivers are disarmed rather than
 * the attributes hidden.
 *
 * `diff.<driver>.cachetextconv` runs nothing, but it makes a `diff` or a `blame` write objects, a ref and its reflog.
 *
 * `hook.<name>.*` (git 2.54 and later) runs a program whatever `core.hooksPath` is.
 */
const DRIVER_KEY = /^(?:filter\..*\.(?:clean|smudge|process|required)|diff\..*\.(?:textconv|command|cachetextconv)|merge\..*\.driver)$/s;
const HOOK_KEY = /^(hook\..*\.)[^.]+$/s;

/** More than this many characters of keys is no real configuration, and could exceed what a process may be given. */
const DRIVER_KEYS_MAX = 16 * 1024;

/**
 * The keys to override, from `DRIVER_QUERY`'s output, or null when one cannot be given back to git exactly: Node
 * passes text, so a name that is not UTF-8 would reach git as another name and leave the real driver in place.
 * Bytes, not text, for that reason. A hook is named by its `enabled` key, whichever of its keys was listed.
 */
export function parseDriverKeys(stdout: Uint8Array): string[] | null {
  const readable = new TextDecoder('utf-8', { ignoreBOM: true });
  const exact = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const keys = new Set<string>();
  let size = 0;
  for (let from = 0, to = 0; from < stdout.length; from = to + 1) {
    to = stdout.indexOf(0, from);
    if (to < 0) to = stdout.length;
    const bytes = stdout.subarray(from, to);
    const name = readable.decode(bytes);
    const hook = HOOK_KEY.exec(name)?.[1];
    if (hook === undefined && !DRIVER_KEY.test(name)) continue;
    try {
      exact.decode(bytes);
    } catch {
      return null;
    }
    const key = hook === undefined ? name : `${hook}enabled`;
    if (keys.has(key)) continue;
    keys.add(key);
    size += key.length;
    if (size > DRIVER_KEYS_MAX) return null;
  }
  return [...keys];
}

/**
 * The value that disarms `key`.
 *
 * Empty for a filter means "no filter", and git then reads the file as it is. Empty for a
 * textconv makes `blame` fail with "cannot run" (measured), so a textconv becomes `cat`, which
 * git runs through its own shell and which reproduces the blob unchanged.
 *
 * `required` is listed so it can be turned *off*: with `required = true` git treats an
 * emptied clean as a failed one and `status` dies with exit 128 (measured) — and
 * `git lfs install` writes `filter.lfs.required = true` to the global config, so that is
 * every untrusted LFS repository with stale stat information. An empty value would read
 * as `true`, hence the word.
 */
function disarmed(key: string): string {
  if (key.endsWith('.textconv')) return 'cat';
  return /\.(?:required|cachetextconv|enabled)$/.test(key) ? 'false' : '';
}

/**
 * The environment that disarms every driver in `keys`.
 *
 * **Environment, not `-c`.** `-c` splits at the first `=`, and a driver may be named `a=b`:
 * measured on git 2.56, `-c 'diff.a=b.textconv=cat'` left the repository's textconv running,
 * while `GIT_CONFIG_KEY_0='diff.a=b.textconv'` disarmed it. Both are command scope, so both
 * beat the repository's own configuration.
 *
 * Numbered after any `GIT_CONFIG_COUNT` the user's environment already carries, so their own
 * entries survive.
 */
export function driverOverrides(
  keys: readonly string[],
  parent: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  if (keys.length === 0) return {};
  const start = Number.parseInt(parent.GIT_CONFIG_COUNT ?? '', 10);
  const first = Number.isInteger(start) && start > 0 ? start : 0;
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(first + keys.length) };
  keys.forEach((key, index) => {
    env[`GIT_CONFIG_KEY_${first + index}`] = key;
    env[`GIT_CONFIG_VALUE_${first + index}`] = disarmed(key);
  });
  return env;
}

/**
 * The same as `-c` options, for git before 2.31, which ignores `GIT_CONFIG_COUNT` (measured on 2.25, 2.26 and
 * 2.29: a named clean filter ran). Null when a name holds a `=`, which `-c` cannot say.
 */
export function driverArguments(keys: readonly string[]): string[] | null {
  return keys.some((key) => key.includes('=')) ? null : keys.flatMap((key) => ['-c', `${key}=${disarmed(key)}`]);
}

/**
 * The same command as it runs while untrusted: external diff off, and kept out of submodules.
 *
 * `-c diff.external=` stays in `UNTRUSTED_CONFIG` as the fail-closed default, and on its
 * own it broke every patch: measured on git 2.56, `git -c diff.external= diff` in a repository with
 * no attributes at all failed with "cannot run : No such file or directory". `--no-ext-diff` makes
 * the patch commands ignore both `diff.external` and `diff.<driver>.command`.
 *
 * a read in a superproject starts git inside each submodule (`status` asks whether it is
 * dirty; `diff`, `log -p` and `show` with a repository's `diff.submodule=diff` diff inside it), and
 * that child reads the submodule's own config, whose drivers `driverOverrides` never listed: its clean
 * filter and diff command ran (measured on git 2.56). `--ignore-submodules=dirty` stops the first,
 * `--submodule=short` the second; on the command line, because a repository's
 * `submodule.<name>.ignore=none` beat `-c diff.ignoreSubmodules=dirty`. A caller's own weaker
 * option is dropped, as git lets the later one win; `--ignore-submodules=all` is kept. Cost: an
 * untrusted superproject does not show "modified content" inside a submodule; a moved submodule
 * commit still shows.
 *
 * `format-patch` gets `--no-signature`: a repository's `format.signatureFile` names any file the user can read, and
 * git puts its content at the end of the patch.
 */
export function untrustedArgs(args: readonly string[]): readonly string[] {
  const at = subcommandAt(args);
  if (at < 0) return args;
  const stashShow = args[at] === 'stash' && args[at + 1] === 'show';
  // `reflog` is `log -g`: options go after `reflog show`, or after `reflog` when no other subcommand follows.
  const reflogShow = args[at] === 'reflog' && args[at + 1] === 'show';
  if (args[at] === 'reflog' && REFLOG_SUBCOMMANDS.has(args[at + 1] ?? '')) return args;
  const sub = stashShow ? 'stash show' : args[at] as string;
  const patches = ['diff', 'log', 'show', 'stash show', 'reflog'].includes(sub);
  // The plumbing does not read `diff.submodule`, but a caller's `--submodule=diff` diffs inside the submodule.
  const diffs = patches || ['format-patch', 'diff-tree', 'diff-index', 'diff-files'].includes(sub);
  if (!diffs && sub !== 'status') return args;
  const from = at + (stashShow || reflogShow ? 2 : 1);
  const end = args.findIndex((arg, index) => index >= from && (arg === '--' || arg === '--end-of-options'));
  const to = end < 0 ? args.length : end;
  const options = args.slice(from, to);
  const ignoresAll = options.some((arg) => arg === '--ignore-submodules' || arg === '--ignore-submodules=all');
  const kept = options.filter((arg) => (ignoresAll || !arg.startsWith('--ignore-submodules'))
    && !(diffs && (arg === '--submodule' || arg.startsWith('--submodule='))));
  return [
    ...args.slice(0, from),
    ...(patches ? ['--no-ext-diff'] : []),
    ...(diffs ? ['--submodule=short'] : []),
    ...(ignoresAll ? [] : ['--ignore-submodules=dirty']),
    ...(sub === 'format-patch' ? ['--no-signature'] : []),
    ...kept,
    ...args.slice(to),
  ];
}

/** The reflog subcommands other than `show`, which take no diff options. */
const REFLOG_SUBCOMMANDS = new Set(['expire', 'delete', 'exists', 'list', 'drop']);

/** Why an untrusted read is refused when the repository's drivers could not be listed. */
export const UNTRUSTED_DRIVERS_UNKNOWN =
  'This repository is not trusted, and GongJuBao could not list and switch off the programs this ' +
  "repository's attributes and hooks would run, so it did not run git here.";

/**
 * The environment of every run while untrusted: no transport at all. A network
 * command runs programs the repository names (`remote.<name>.uploadpack`, `core.gitProxy`), and
 * `-c protocol.allow=never` does not stop it: a repository's `protocol.file.allow=always` beat it
 * (measured on git 2.56). Git checks this whitelist before any configuration; empty allows none.
 *
 * A read can fetch too: in a partial clone (one with a promisor remote), `show`, `cat-file`,
 * `log -p`, `blame` and `diff` start `git fetch` for an object that is not on disk. `contactsRemote` sees only
 * the read, so for that path this environment is the only lock. `GIT_NO_LAZY_FETCH=1` (git 2.45 and later;
 * older git ignores it) stops the fetch itself; the read then fails on the missing object. Untrusted only: a
 * trusted partial clone needs the fetch to show a file at all.
 */
export const UNTRUSTED_ENV: Readonly<Record<string, string>> = { GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' };

/**
 * `env` with only the absolute entries of its `PATH`, for a run while untrusted. Git runs in the repository and looks its
 * helpers up again there (`sh` runs `cat` for a disarmed textconv), so a relative entry, or an empty one, would start a
 * file of the repository. With no entry left the variable goes: an empty `PATH` is the current folder too.
 */
export function withAbsolutePath(env: Readonly<Record<string, string>>, platform: string): Record<string, string> {
  const separator = platform === 'win32' ? ';' : ':';
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    // Windows writes it `Path`.
    const isPath = platform === 'win32' ? key.toUpperCase() === 'PATH' : key === 'PATH';
    const entries = isPath ? value.split(separator).filter((entry) => isAbsoluteOn(entry, platform)).join(separator) : value;
    if (!isPath || entries !== '') kept[key] = entries;
  }
  return kept;
}

/**
 * Whether a command contacts a remote: refused while untrusted, whatever intent the
 * caller gave. `remote` stays local when it only lists, prints a URL or shows with `-n`.
 */
export function contactsRemote(args: readonly string[]): boolean {
  const at = subcommandAt(args);
  if (at < 0) return false;
  const sub = args[at];
  const rest = args.slice(at + 1);
  if (sub === 'remote') {
    const verb = rest.find((arg) => !arg.startsWith('-'));
    return !(verb === undefined || verb === 'get-url' || (verb === 'show' && rest.includes('-n')));
  }
  return ['ls-remote', 'fetch', 'pull', 'push', 'clone', 'submodule'].includes(sub as string);
}

/** Subcommands that only read, with any options the extension passes. */
const UNTRUSTED_READS: ReadonlySet<string> = new Set([
  'status', 'log', 'show', 'diff', 'diff-tree', 'diff-index', 'diff-files', 'blame', 'cat-file', 'rev-parse', 'rev-list',
  'for-each-ref', 'ls-files', 'ls-tree', 'merge-base', 'show-ref', 'name-rev', 'var', 'version', 'check-attr',
  'check-ignore', 'check-ref-format', 'cherry', 'stripspace',
]);

/** Subcommands that read in some forms only: those forms are review mode's `readOnlyUse`. */
const UNTRUSTED_READ_FORMS: ReadonlySet<string> = new Set([
  'branch', 'tag', 'worktree', 'apply', 'symbolic-ref', 'config', 'sparse-checkout', 'notes', 'reflog',
]);

/**
 * `--output=<file>` in any spelling git takes, before the terminator. Every command of the diff family has it, `rev-list`
 * too, and it empties the file: a value from the repository that lands where git reads options must not write.
 */
function writesOutput(argv: readonly string[]): boolean {
  const end = argv.findIndex((arg) => arg === '--' || arg === '--end-of-options');
  return argv.slice(0, end < 0 ? argv.length : end).some((arg) => /^--out?p?u?t?(?:-directory)?(?:=|$)/.test(arg));
}

/**
 * Whether a command may run while the workspace is untrusted: an allow-list, not the
 * caller's intent. `read` is the default intent, so a call site that forgot `intent: 'mutate'` ran its
 * command in Restricted Mode (ls-remote and remote prune --dry-run did). Anything not named here is refused: a new read the
 * extension needs untrusted is added here, after checking it neither writes, contacts a remote nor
 * runs a configured program (`interpret-trailers` runs `trailer.*.command`, `hook` runs hooks).
 */
export function untrustedAllows(args: readonly string[]): boolean {
  if (contactsRemote(args)) return false;
  const at = subcommandAt(args);
  if (at < 0) return args.length === 1 && args[0] === '--version';
  const argv = args.slice(at);
  const sub = argv[0] as string;
  if (writesOutput(argv)) return false;
  if (UNTRUSTED_READS.has(sub) || sub === 'remote') return true;
  switch (sub) {
    case 'stash': return argv[1] === 'list' || argv[1] === 'show';
    // `-w`, also in a bundle (`-wt blob`).
    case 'hash-object': return !argv.some((arg) => /^-[a-z]*w/.test(arg));
    case 'merge-file': return argv.includes('-p') || argv.includes('--stdout');
    case 'format-patch': return argv.includes('--stdout');
    default: return UNTRUSTED_READ_FORMS.has(sub) && readOnlyUse(sub, argv);
  }
}

/** Why a read is refused while the workspace is untrusted. */
export const UNTRUSTED_READ_REFUSAL =
  'This repository is not trusted, so GongJuBao runs only git commands that read it. ' +
  'This command can contact a remote, write a file or run a program the repository configures, so it did not run.';

/** Why no git runs at all in a repository that is not trusted, on Windows. */
export const UNTRUSTED_WINDOWS_REFUSAL =
  'This repository is not trusted, so GongJuBao does not run git in it. On Windows, git can open paths on other computers ' +
  'that the repository names. Trust the folder to use it.';

export function baseArgs(trusted = true): string[] {
  return trusted ? [...BASE_CONFIG] : [...BASE_CONFIG, ...UNTRUSTED_CONFIG];
}

/**
 * Why a mutating command is refused while the workspace is untrusted (REQ-ARC-041).
 *
 * Staging, committing, applying and checking out all run the repository's clean, smudge
 * and filter drivers, and those are programs it names. The requirement's acceptance is
 * explicit — read-only surfaces work, every mutating command is disabled with an
 * explanatory message — so this is the message, and it is refused at the one place every
 * command passes through rather than at each call site that might remember to.
 */
/** Pathspec magic back on, for what needs it: Stage All, and `stash push` via `pathspecEnvFor`. */
export const PATHSPEC_MAGIC_ENV: Readonly<Record<string, string>> = { GIT_LITERAL_PATHSPECS: '0' };

/**
 * `git stash push` needs pathspec magic for itself: it removes what it stashed through a `:/`
 * pathspec, which literal mode reads as a file named `:/`. Measured on git 2.55: with
 * `--include-untracked` the untracked files went into the stash *and stayed on disk*, so the
 * pop then failed with "could not restore untracked files from stash". The one
 * caller that passes paths to `stash push` (REQ-CNF-050's `stashUnstagedArgs`) makes each one
 * `:(literal)` itself.
 */
export function pathspecEnvFor(args: readonly string[]): Readonly<Record<string, string>> {
  return args[0] === 'stash' && args[1] === 'push' ? PATHSPEC_MAGIC_ENV : {};
}

const READ_ONLY_REFUSAL =
  'The repository "{0}" is read-only in GongJuBao until you say that you trust it. ' +
  'This action can change it, contact a remote or start a program that it configures, so it did not run';

/**
 * The repositories that git did not say the place of, by folder, each with git's words (`FolderTrust.belongs`). Nothing is
 * changed there until it does, and the trust of the user is no cure for it.
 */
export const unanswered = new Map<string, string>();

const UNANSWERED =
  'git did not say where the repository "{0}" is ({1}), so GongJuBao does not change it. ' +
  'GongJuBao asks git again by itself';

/** What a message says about `folder`, one of `unanswered`. */
export const unansweredText = (folder: string): string =>
  UNANSWERED.replace(/\{[01]\}/g, (part) => (part === '{0}' ? folder : unanswered.get(folder) || 'no answer'));

/** Why a command is refused in one repository that the user does not trust, while the workspace is trusted. */
export const readOnlyRefusal = (folder: string): string =>
  (unanswered.has(folder) ? unansweredText(folder) : READ_ONLY_REFUSAL.replace('{0}', () => folder));

/** The folder that a message with `readOnlyRefusal` in it names; undefined for another message. */
export const readOnlyFolder = (text: string): string | undefined =>
  /The repository "([^\n]+)" is read-only in GongJuBao/.exec(text)?.[1];

/** Whether git reads no repository's configuration for `args`: it makes a new one, or tells about itself. */
export const readsNoRepository = (args: readonly string[]): boolean =>
  ['init', 'clone', 'version', '--version', '--exec-path'].includes(args[0] ?? '');

/**
 * Whether git can carry out the todo of a rebase for `args`: a rebase, a pull that is not told to merge, and an update of a
 * submodule, whose configuration can name a rebase. Not `--abort` and `--quit`, the ways out.
 */
export function mayRebase(args: readonly string[]): boolean {
  const at = subcommandAt(args);
  const rest = optionWords(args.slice(at + 1));
  switch (args[at]) {
    case 'rebase': return !rest.includes('--abort') && !rest.includes('--quit');
    case 'pull': return !rest.includes('--no-rebase') || rest.some((arg) => arg.startsWith('--rebase'));
    case 'submodule': return rest.includes('update') && !rest.includes('--checkout');
    default: return false;
  }
}

export const UNTRUSTED_REFUSAL =
  'This repository is not trusted, so GongJuBao will not run commands that change it. ' +
  'A repository configures the programs git runs when content is staged or checked out — ' +
  'clean and smudge filters, hooks — and those must not run until you trust the folder.';

/**
 * The environment for a git child process.
 *
 * `LC_ALL=C` fixes the language of git's own messages, so parsing never depends on the
 * user's locale. `GIT_TERMINAL_PROMPT=0` makes a credential prompt fail immediately
 * instead of hanging a background query forever. `GIT_OPTIONAL_LOCKS=0` is set for reads
 * only: it stops a query refreshing the index, which is what lets a read run while
 * another command holds `index.lock`.
 */
/**
 * Variables that tell git *which repository* it is in, dropped from the child's environment.
 *
 * The executor says where git runs with `cwd`, and every path it reads back is joined to that
 * root. A host whose shell exported one of these — the dotfiles pattern `GIT_DIR=~/.dotfiles
 * GIT_WORK_TREE=~`, a `GIT_INDEX_FILE` left over from a script — would silently win over `cwd`.
 * Measured: with `GIT_DIR` set, `status` in one folder reported another repository's index
 * against that folder's files; with `GIT_WORK_TREE` too, the whole parent; with a stray
 * `GIT_INDEX_FILE`, every file deleted and untracked — and Stage All or Discard would have
 * acted on that. `GIT_CEILING_DIRECTORIES` and the config-file variables are left alone: they
 * bound discovery or name the user's own files, and never move the repository.
 */
export const REPOSITORY_LOCATION_VARIABLES: readonly string[] = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE',
];

export function buildEnvironment(
  parent: Readonly<Record<string, string | undefined>>,
  intent: Intent,
  overrides: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(parent)) {
    if (value !== undefined) env[key] = value;
  }

  env.LC_ALL = 'C';
  env.LANG = 'C';
  env.GIT_TERMINAL_PROMPT = '0';
  if (intent === 'read') env.GIT_OPTIONAL_LOCKS = '0';
  else delete env.GIT_OPTIONAL_LOCKS;

  // An editor or pager would block a child process that has no terminal.
  env.GIT_PAGER = 'cat';
  env.PAGER = 'cat';

  // Pathspec magic survives `--`. `--` separates paths from revisions; it does not stop
  // git reading `:(glob)**` as a pattern, and every path this extension passes came out
  // of `git status`, which reports a file literally named `:(glob)**` under that name.
  // Measured: `git clean -n -- ':(glob)**'` offered to remove a whole directory, where
  // the confirmation had counted one file.
  //
  // Literal by default, therefore, and what genuinely needs magic overrides it: Stage All,
  // which excludes nested repositories with `:(exclude)`, and `stash push`
  // (`pathspecEnvFor`). A default that is safe and an exception that is stated beats the
  // reverse.
  env.GIT_LITERAL_PATHSPECS = '1';
  // A shell's own GIT_GLOB_PATHSPECS, GIT_NOGLOB_PATHSPECS or
  // GIT_ICASE_PATHSPECS made git refuse every pathspec ("global 'literal' pathspec setting is
  // incompatible with all other global pathspec settings", measured on 2.56) or match without case.
  delete env.GIT_GLOB_PATHSPECS;
  delete env.GIT_NOGLOB_PATHSPECS;
  delete env.GIT_ICASE_PATHSPECS;

  // Git's own tracing is stripped, not merely left unset (REQ-GIT-020).
  //
  // These are the user's shell settings, inherited through `process.env`, and two of them
  // break this extension outright. Measured on git 2.55, on a failing
  // `git checkout nonexistent-branch`:
  //
  //   (none)                     error: pathspec 'nonexistent-branch' did not match …
  //   GIT_TRACE_PERFORMANCE=1    …trace.c:416performance: 0.000351848 s: git command: …
  //   GIT_TRACE2=1               …tr2_tgt_normal.c:128 atexit elapsed:0.000676 code:1
  //
  // Trace output goes to stderr, and twelve call sites take the *last* line of stderr as
  // the error to show the user — so a developer with either variable set would have seen
  // a timing line in place of every git error this extension reports.
  //
  // `GIT_TRACE_CURL` and `GIT_CURL_VERBOSE` are the same problem with a sharper edge:
  // they put HTTP request headers on stderr, `GIT_TRACE_REDACT=0` turns off git's own
  // masking of them, and REQ-NTF-020 makes the console transcript copyable for a bug
  // report. Dropping the whole `GIT_TRACE` family covers the ones git adds later too.
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_TRACE') || key === 'GIT_CURL_VERBOSE') delete env[key];
  }
  for (const key of REPOSITORY_LOCATION_VARIABLES) delete env[key];

  // Overrides first, then the variables no call site may undo.
  //
  // REQ-SYN-041 says *every* invocation sets `GIT_TERMINAL_PROMPT=0`, so no override may set
  // it to `'1'`. The cost of getting it wrong is a child
  // process blocked for ever on a prompt written to a terminal nobody is looking at.
  // `LC_ALL` and `LANG` are here for the same reason at one remove: every parser in this
  // extension assumes git's messages are in C.
  //
  // `GIT_LITERAL_PATHSPECS` is deliberately *not* in this set — Stage All needs pathspec
  // magic for `:(exclude)` (REQ-GIT-032), and that is the one exception.
  const final: Record<string, string> = {
    ...env,
    ...overrides,
    LC_ALL: 'C',
    LANG: 'C',
    GIT_TERMINAL_PROMPT: '0',
  };
  // Again after the overrides, for the same reason `GIT_TERMINAL_PROMPT` is repeated
  // there: no call site may hand tracing back.
  for (const key of Object.keys(final)) {
    if (key.startsWith('GIT_TRACE') || key === 'GIT_CURL_VERBOSE') delete final[key];
  }
  // And these, so no call site can hand a repository location back through an override.
  for (const key of REPOSITORY_LOCATION_VARIABLES) delete final[key];
  return final;
}

/**
 * How `git status` must always be invoked (REQ-GIT-021, REQ-GIT-032).
 *
 * `-z` because paths may contain newlines. `--untracked-files=all` because git otherwise
 * collapses an untracked directory to its shortest form: a host containing a repository
 * at `app/vendor/sdk` reports `?? vendor/` rather than `?? vendor/sdk/`, and the
 * collapsed entry cannot be attributed to either repository. Verified against git 2.55.
 *
 * `--porcelain=v2 --branch` returns HEAD, the upstream and the ahead/behind counts in
 * the same output as the file states, which is what lets one invocation serve every
 * surface — REQ-GIT-010 requires exactly one `git status` per refresh cycle.
 */
export const STATUS_ARGS: readonly string[] = [
  'status',
  '--porcelain=v2',
  '--branch',
  '-z',
  '--untracked-files=all',
  // **`--ignored=matching`, and without it `Show Ignored Files` could never show anything.**
  //
  // The parser reads `!` records and `buildTree` filters on `status === 'ignored'`; git
  // emits them only when asked, or the toggle flips a filter over entries that cannot exist.
  //
  // `matching` rather than `traditional`, and it is measured rather than assumed. On this
  // repository, which has `node_modules/` and `.vscode-test/` in it:
  //
  //     current args (no --ignored)        25 ms
  //     --ignored=matching                  5 ms
  //     --ignored=traditional             316 ms
  //
  // `matching` reports the ignore rule that matched — one `node_modules/` entry — instead of
  // walking into it, so it is *cheaper* than not asking: git stops descending at the
  // directory. `traditional` lists every ignored file and is the one that costs. On
  // `torvalds/linux` it is 166 ms against 143 ms without, which keeps REQ-GIT-010's one
  // status per refresh cycle rather than adding a second query when the toggle is on.
  '--ignored=matching',
];

/**
 * Refresh Changes' status (REQ-GIT-086): the same, run with optional locks allowed so git writes the
 * refreshed stat data back, and without descending into submodules. Allowed to lock, a superproject's
 * status also rewrites each submodule's index (measured), outside the queue slot our own mutations in
 * that submodule take, which are queued by their own folder; a checkout there was refused in 2 of 200
 * rounds. Each submodule is its own repository and refreshes
 * under its own slot. The output is not read; the rescan after it reads the state.
 */
export const REFRESH_STATUS_ARGS: readonly string[] = [...STATUS_ARGS, '--ignore-submodules=all'];

/**
 * Operands of the commands that do not take `--end-of-options` on every git this extension supports (2.25 and
 * later): `checkout`, `reset`, `blame` and `remote rename|remove`. Measured on git 2.25.0, 2.26.0 and 2.29.0: they
 * read the terminator as an operand, so `checkout --detach
 * --end-of-options <hash>` is "fatal: git checkout: --detach does not take a path argument '--end-of-options'"
 * and `reset --soft --end-of-options <rev>` is "option '--end-of-options' must come before non-option
 * arguments", exit 128 (blame: "bad revision '<path>'"); 2.44.4, 2.45.0 and 2.56.0 accept it (git's release
 * notes put the fix for checkout and reset in 2.43.1; the versions between 2.29 and 2.44.4 were not built).
 * Every other command the extension terminates accepted it on all six.
 *
 * So these take their operands without it, and the protection it gave is kept here: a value that begins with
 * `-` would be read as an option, and is refused. Every caller passes a hash, a revision built from one, a
 * branch name (which git never lets begin with `-`), a remote name, or a revision the caller has shape-checked;
 * the one loss is a tag whose name begins with `-` (git allows it): Checkout Tag or Revision refuses it now.
 */
export function notOptions(...values: string[]): string[] {
  const option = values.find((value) => value.startsWith('-'));
  if (option !== undefined) throw new Error(`Refused to pass "${option}" to git: it begins with "-", so git would read it as an option.`);
  return values;
}

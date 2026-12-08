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
];

import { subcommandAt } from '../review/describe';
import { readOnlyUse } from '../review/scope';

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
];

/**
 * The configuration keys through which attributes run a program.
 *
 * `filter.<driver>.clean|smudge|process` run when content goes in or out of the index — on
 * `status` too, whenever a file's stat information is stale. `diff.<driver>.textconv` runs
 * on `blame`, `log -p`, `log -L`. `diff.<driver>.command` and `merge.<driver>.driver` are
 * external diff and merge programs. The attribute that selects a driver can come from the
 * tree's `.gitattributes`, `.git/info/attributes` or a repository-set `core.attributesFile`
 * — `--attr-source` reaches only the first, which is why the drivers are disarmed rather than
 * the attributes hidden.
 */
export const DRIVER_QUERY: readonly string[] = [
  'config', '-z', '--get-regexp',
  '^(filter\\..+\\.(clean|smudge|process|required)|diff\\..+\\.(textconv|command)|merge\\..+\\.driver)$',
];

/** The keys in `git config -z --get-regexp` output: each record is `key\nvalue`. */
export function parseDriverKeys(stdout: string): string[] {
  return stdout.split('\0').map((record) => record.split('\n')[0] ?? '').filter((key) => key !== '');
}

/**
 * The environment that disarms every driver in `keys`.
 *
 * **Environment, not `-c`.** `-c` splits at the first `=`, and a driver may be named `a=b`:
 * measured on git 2.56, `-c 'diff.a=b.textconv=cat'` left the repository's textconv running,
 * while `GIT_CONFIG_KEY_0='diff.a=b.textconv'` disarmed it. Both are command scope, so both
 * beat the repository's own configuration.
 *
 * Empty for a filter means "no filter", and git then reads the file as it is. Empty for a
 * textconv makes `blame` fail with "cannot run" (measured), so a textconv becomes `cat`, which
 * git runs through its own shell and which reproduces the blob unchanged.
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
    // `required` is listed so it can be turned *off*: with `required = true` git treats an
    // emptied clean as a failed one and `status` dies with exit 128 (measured) — and
    // `git lfs install` writes `filter.lfs.required = true` to the global config, so that is
    // every untrusted LFS repository with stale stat information. An empty value would read
    // as `true`, hence the word.
    env[`GIT_CONFIG_VALUE_${first + index}`] = key.endsWith('.textconv') ? 'cat'
      : key.endsWith('.required') ? 'false' : '';
  });
  return env;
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
    ...kept,
    ...args.slice(to),
  ];
}

/** The reflog subcommands other than `show`, which take no diff options. */
const REFLOG_SUBCOMMANDS = new Set(['expire', 'delete', 'exists', 'list', 'drop']);

/** Why an untrusted read is refused when the repository's drivers could not be listed. */
export const UNTRUSTED_DRIVERS_UNKNOWN =
  'This workspace is not trusted, and GongJuBao could not list the programs this ' +
  "repository's attributes would run, so it did not run git here.";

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
  if (UNTRUSTED_READS.has(sub) || sub === 'remote') return true;
  switch (sub) {
    case 'stash': return argv[1] === 'list' || argv[1] === 'show';
    case 'hash-object': return !argv.includes('-w');
    case 'merge-file': return argv.includes('-p') || argv.includes('--stdout');
    case 'format-patch': return argv.includes('--stdout');
    default: return UNTRUSTED_READ_FORMS.has(sub) && readOnlyUse(sub, argv);
  }
}

/** Why a read is refused while the workspace is untrusted. */
export const UNTRUSTED_READ_REFUSAL =
  'This workspace is not trusted, so GongJuBao runs only git commands that read it. ' +
  'This command can contact a remote or run a program the repository configures, so it did not run.';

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

export const UNTRUSTED_REFUSAL =
  'This workspace is not trusted, so GongJuBao will not run commands that change it. ' +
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

/**
 * The dry-run sandbox, planned (design §4). Pure: it decides what is
 * copied, what is rewritten and in which environment git runs in the copy; the host
 * (`src/review/sandbox.ts`) does the copying and spawns git.
 *
 * The sandbox is a full copy of the repository with two cuts (design §4.1 (b)): the git
 * directory is copied **without `objects/`**, whose content is borrowed read-only through
 * `objects/info/alternates`, and the working tree is copied without ignored files. Every
 * object the dry run creates lands in the sandbox; no content is written to the real store.
 * Git may still freshen the modification time of a real object it would have written anyway
 * (its "freshen" of an existing object, gc's grace period); content, never. Automatic gc,
 * maintenance and commit-graph writes are off in the sandbox (`sandboxConfig`).
 *
 * Nothing in the sandbox may reach the real remote or run a program of the repository's
 * choosing (design §4.2), twice over: in the environment of every sandbox run
 * (`sandboxEnvironment`), and on disk in the sandbox's own `.git/config`
 * (`sandboxConfigRewrites`), so that git run by hand in the copy is contained as well.
 * Measured on git 2.56: `-c remote.origin.url=…` does not replace the configured URL (the key
 * is multi-valued) and `-c protocol.allow=never` leaves `file://` and plain paths open;
 * `GIT_ALLOW_PROTOCOL=none` refuses every transport, local paths included.
 *
 * **Config keys that point git at a path it writes, or a program it runs**, each neutralised or refused:
 * - `core.worktree` (any scope, includes too): refused (`worktreeRefusal`), and the copy's own top
 *   level and git directory are checked before every step: one set made the real working tree the
 *   sandbox's work tree;
 * - the `refStorage` extension, `GIT_REFERENCE_BACKEND` and `GIT_REF_STORAGE_FORMAT` with a path, and `.git/commondir`: refused,
 *   the references would be written there;
 * - the `objectStorage` extension and `GIT_OBJECT_STORAGE_FORMAT` with a path (git 2.98 and later): refused, the objects would be
 *   written there;
 * - `include.path` and `includeIf.<condition>.path` to a file of the working tree: refused, a step can put new programs in it.
 *   A driver that another include adds after a step stops the dry run (`driversChangedRefusal`);
 * - `core.hooksPath`: an empty directory, by environment and on disk; `hooks/` is not copied;
 * - `trace2.normalTarget`, `perfTarget`, `eventTarget`: off (they write a log to any path);
 * - `core.editor`, `sequence.editor`: `:` in sandbox runs (a step's `GIT_EDITOR` still wins);
 *   `diff.external`, `core.sshCommand`, `core.askPass`, `credential.helper`, the gpg programs,
 *   `core.fsmonitor`, `uploadpack.packObjectsHook`: off; attribute drivers (filters, textconv,
 *   merge drivers) disarmed (`driverOverrides`);
 * - `gc.auto`, `maintenance.auto`, `fetch.writeCommitGraph`: off. Index, rerere, commit-graph
 *   and multi-pack-index files are fixed paths inside the copy's git directory; objects are only
 *   written to the copy's own store (alternates are read-only to the borrower);
 * - in a step: any subcommand but the ones a dry run is for (`DRY_RUN_COMMANDS`), global options
 *   before the subcommand that move git (`-C`, `-c`, `--config-env`, `--git-dir`, `--work-tree`,
 *   `--exec-path`), `GIT_CONFIG*`, the location variables, `GIT_EXEC_PATH` and `GIT_TRACE*`, and any
 *   path argument (attached to a short option too) that leaves the copy, lexically here and through
 *   a symbolic link in the host.
 *
 * What git typed by hand in an opened copy is **not** held by (the result page says so): the
 * on-disk block stops a configured remote, but `git clone <url>`, `git submodule add <url>` and
 * any command run with `GIT_ALLOW_PROTOCOL` exported, or with `-c protocol.allow=always`, reach
 * the network; only the extension's own runs carry `GIT_ALLOW_PROTOCOL=none`.
 */

import { message, type Message } from '../l10n/message';
import { joinPath, normalise, type RepositoryKind } from '../repository/gitdir';
import { driverOverrides } from '../git/invocation';
import { atLeast, parseVersion } from '../git/version';
import type { PlanStep, Ticket } from './plan';
import { subcommandOf } from './describe';
import { isWithin, rootWithSlashes, withoutEndSlashes } from '../workspace/paths';

const POSIX = (path: string) => withoutEndSlashes(rootWithSlashes(path));

/** Where a sandbox lives: `<dir>/tree` is the working tree, `<dir>/no-hooks` an empty hooks directory. */
export interface SandboxLayout {
  /** The real repository's working tree. */
  readonly realRoot: string;
  /** The real repository's git directory (an ordinary repository's `<root>/.git`). */
  readonly realGitDir: string;
  /** The sandbox's own directory, under the extension's global storage, never in a workspace. */
  readonly dir: string;
}

export function sandboxTree(layout: SandboxLayout): string {
  return joinPath(layout.dir, 'tree');
}

export function sandboxGitDir(layout: SandboxLayout): string {
  return joinPath(layout.dir, 'tree', '.git');
}

export function sandboxHooks(layout: SandboxLayout): string {
  return joinPath(layout.dir, 'no-hooks');
}

/** The URL every remote of the sandbox is set to: a path under the sandbox that is never created. */
export function blockedRemote(layout: SandboxLayout): string {
  return joinPath(layout.dir, 'no-remote');
}

// --- Refusals -------------------------------------------------------------------------------

export interface SandboxSubject {
  readonly kind: RepositoryKind;
  /** `.gitmodules` in the working tree or `modules/` in the git directory. */
  readonly submodules: boolean;
  /** The repository has linked worktrees: entries in `.git/worktrees/`. */
  readonly linkedWorktrees: boolean;
  /** `.git/commondir`: git keeps the references and the objects in the directory that it names. */
  readonly commonDir: boolean;
  readonly trusted: boolean;
}

/**
 * Why there is no dry run for this repository, or `null` when there is one (design §4.1, §5).
 * Linked worktrees and submodules share or nest git directories the copy would have to merge;
 * slice 1 refuses them and says so on the page.
 */
export function sandboxRefusal(subject: SandboxSubject): Message | null {
  if (!subject.trusted) return message('No dry run in an untrusted workspace: it would run git in a copy of the folder.');
  if (subject.kind === 'bare') return message('No dry run for a bare repository: there is no working tree to copy.');
  if (subject.kind === 'worktree') return message('No dry run for a linked worktree yet: its git directory is shared with the main working tree.');
  if (subject.kind === 'submodule') return message('No dry run inside a submodule yet: its git directory lives in the parent repository.');
  if (subject.submodules) return message('No dry run for a repository with submodules yet.');
  // A copied `worktrees/<id>` points at the real linked worktree, and `git worktree repair` in the
  // copy rewrote that worktree's `.git` file.
  if (subject.linkedWorktrees) return message('No dry run for a repository with linked worktrees yet: the copy would point at them.');
  if (subject.commonDir) return message('No dry run for a repository with a .git/commondir file: git in the copy would write to another repository.');
  return null;
}

/** A symbolic link inside the copied git directory: git would write through it. */
export function symlinkRefusal(relative: string): Message {
  return message('No dry run: .git/{0} is a symbolic link, and git in the copy would write through it.', relative);
}

/** A directory in the working-tree listing: an untracked repository nested in this one. */
export function nestedRepositoryRefusal(relative: string): Message {
  return message('No dry run for a repository with a nested repository yet: {0}', relative);
}

/** `core.worktree` is set somewhere the copy reads it: git would work on that tree, not the copy. */
export function worktreeRefusal(): Message {
  return message('No dry run for a repository with core.worktree set: git in the copy would work on the real files.');
}

/** The reference store is at a path of its own: git in the copy would write the references there. */
export function refStorageRefusal(value: string): Message {
  return message('No dry run: the references of the repository are in {0}, and git in the copy would write there.', value);
}

/** The object store is at a path of its own: git in the copy would write the objects there. */
export function objectStorageRefusal(value: string): Message {
  return message('No dry run: the objects of the repository are in {0}, and git in the copy would write there.', value);
}

/** Read where git keeps the references, and the objects. The keys are only read, never written (REQ-GIT-052). */
export const REF_STORAGE_QUERY: readonly string[] = ['config', '-z', '--get-regexp', '^extensions\\.refstorage$'];
export const OBJECT_STORAGE_QUERY: readonly string[] = ['config', '-z', '--get-regexp', '^extensions\\.objectstorage$'];

/**
 * Whether git keeps the references (or the objects) in the git directory: a value of the extension or of its variable is
 * the name of a format alone, also one of a later git. `<format>://<path>` names another place.
 */
function inGitDir(value: string): boolean {
  return /^[\w-]*$/.test(value);
}

/**
 * Why there is no dry run with these stores, or null, from the outputs of `REF_STORAGE_QUERY` and `OBJECT_STORAGE_QUERY`.
 * A variable wins over the configuration, and git reads both names of the variable of the references.
 */
export function storageElsewhere(refStores: string, objectStores: string, env: Readonly<Record<string, string | undefined>>): Message | null {
  const elsewhere = (stdout: string, variables: readonly string[]) =>
    [...stdout.split('\0').map((record) => record.slice(record.indexOf('\n') + 1)), ...variables.map((name) => env[name] ?? '')]
      .find((value) => !inGitDir(value));
  const refs = elsewhere(refStores, ['GIT_REFERENCE_BACKEND', 'GIT_REF_STORAGE_FORMAT']);
  if (refs !== undefined) return refStorageRefusal(refs);
  const objects = elsewhere(objectStores, ['GIT_OBJECT_STORAGE_FORMAT']);
  return objects === undefined ? null : objectStorageRefusal(objects);
}

/** Lists the files that the configuration includes, each with the file that names it, also when the condition is not met. */
export const INCLUDE_QUERY: readonly string[] = ['config', '-z', '--show-origin', '--get-regexp', '^include(if\\..*)?\\.path$'];

/**
 * The first include of `INCLUDE_QUERY`'s output that names a file of the working tree at `tree`, or null. A step can
 * change such a file, and git reads the configuration again in each process that the step starts.
 */
export function includedFromTree(stdout: string, tree: string): string | null {
  const parts = stdout.split('\0');
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const origin = /^file:([\s\S]*)$/.exec(parts[index] as string)?.[1];
    const record = parts[index + 1] as string;
    const value = record.slice(record.indexOf('\n') + 1);
    // `~` and `%(prefix)` start an absolute path, which cannot name a copy that did not exist yet.
    if (origin === undefined || /^(~|%\()/.test(value)) continue;
    const file = normalise(joinPath(tree, origin, '..', value));
    if (isWithin(normalise(POSIX(tree)), file) && !isWithin(normalise(joinPath(tree, '.git')), file)) return value;
  }
  return null;
}

/** The configuration includes a file of the working tree. */
export function includedFromTreeRefusal(path: string): Message {
  return message('No dry run: the configuration of the repository includes {0}, a file of the working tree. A step can change this file, and git in the copy would then run programs that are not switched off.', path);
}

/** The configuration of the copy has programs that the environment of the dry run does not switch off. */
export function driversChangedRefusal(keys: readonly string[]): Message {
  return message('The dry run stopped: the configuration of the copy now has programs that are not switched off: {0}.', keys);
}

/** The first git that reads configuration from the environment (`GIT_CONFIG_COUNT`), where the isolation is. */
const ISOLATION_SINCE = { major: 2, minor: 31 } as const;

/** Why this git makes no dry run, from the output of `git --version`; null when it can. */
export function gitTooOldRefusal(version: string): Message | null {
  if (atLeast(parseVersion(version), ISOLATION_SINCE)) return null;
  return message('No dry run: it needs git 2.31 or later, and this git says: {0}.', version.trim() || '-');
}

/** A read of the configuration ended with an error, or did not end. */
export function configUnreadRefusal(): Message {
  return message('No dry run: git could not read the configuration of the repository, or did not finish in time.');
}

/** What the dry run left is not known, so there is nothing that Apply could compare with. */
export function resultUnreadRefusal(): Message {
  return message('The dry run stopped: git could not read its result in the copy. Apply is not offered.');
}

/** The programs of the copy's configuration are not known, or git cannot be told to switch one of them off. */
export function driversRefusal(): Message {
  return message('No dry run: the programs that the attributes and the hooks of the repository run could not be listed or switched off.');
}

/** The copy's git does not see the copy as its own repository. */
export function notOwnRepositoryRefusal(path: string): Message {
  return message('No dry run: git in the copy works on {0}, not on the copy.', path);
}

/** The sandbox's own directory, or one above it, is a symbolic link. */
export function storageRefusal(path: string): Message {
  return message('No dry run: {0} is a symbolic link or already exists.', path);
}

// --- What is copied -------------------------------------------------------------------------

/**
 * Whether a path inside the real git directory, relative and with `/`, is copied.
 *
 * Not copied: the object store (borrowed through alternates), except `objects/info/` without
 * its `alternates` (written by `alternatesFor`); `lfs/` (LFS objects; the filter is disarmed,
 * so the copy holds pointers); `hooks/` (the host makes it empty); `worktrees/` and `modules/`
 * (their files point at real directories; a repository with either is refused anyway); lock
 * files of a git that is running now; the fsmonitor daemon's socket; `commondir`, which sends git to another directory
 * (a repository with one is refused anyway).
 */
export function copiedFromGitDir(relative: string): boolean {
  const path = POSIX(relative).replace(/^\.\//, '');
  if (path === '' || path === 'objects' || path === 'objects/info') return true;
  if (path === 'objects/info/alternates') return false;
  if (path.startsWith('objects/info/')) return true;
  if (path.startsWith('objects/')) return false;
  const top = path.split('/')[0] as string;
  if (['lfs', 'hooks', 'worktrees', 'modules', 'commondir'].includes(top)) return false;
  const name = path.split('/').pop() ?? '';
  if (name.endsWith('.lock')) return false;
  if (name.startsWith('fsmonitor--daemon')) return false;
  return true;
}

/**
 * The sandbox's `objects/info/alternates`: the real object store first, then the real
 * repository's own alternates, a relative one resolved against the real `objects` directory
 * as git does. A C-quoted line is kept as it is.
 */
export function alternatesFor(realGitDir: string, realAlternates: string | null): string {
  const objects = joinPath(realGitDir, 'objects');
  const lines = [objects];
  for (const raw of (realAlternates ?? '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '' || line.startsWith('#')) continue;
    if (line.startsWith('"')) lines.push(line);
    else lines.push(line.startsWith('/') || /^[A-Za-z]:/.test(line) ? POSIX(line) : normalise(joinPath(objects, line)));
  }
  return `${[...new Set(lines)].join('\n')}\n`;
}

/** The working-tree files to copy: tracked and untracked, ignored left out. Run in the real root. */
export const WORKING_FILES_QUERY: readonly string[] = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];

/** `WORKING_FILES_QUERY`'s output as paths, each once (an unmerged path is listed per stage). */
export function workingFiles(stdout: string): string[] {
  return [...new Set(stdout.split('\0').filter((path) => path !== ''))];
}

// --- The sandbox's own configuration ---------------------------------------------------------

/** Every key that names where a remote is, read from the sandbox's copied config. Run with `--file`. */
export const REMOTE_CONFIG_QUERY: readonly string[] = [
  'config', '-z', '--get-regexp',
  '^(remote\\..+\\.(url|pushurl)|branch\\..+\\.(remote|pushremote)|remote\\.pushdefault)$',
];

/**
 * The edits to the sandbox's `.git/config`, each the arguments after `git config --file
 * <sandbox>/.git/config` (design §4.2). Every remote's `url` and `pushurl` become the blocked
 * path; a branch's `remote`/`pushRemote` or `remote.pushDefault` that names a URL rather than a
 * configured remote is blocked too; hooks point at an empty directory; signing, fsmonitor and
 * every transport are off.
 *
 * `--replace-all` with the value pattern omitted replaces every value of a multi-valued key, so
 * a remote with two URLs keeps none of them.
 */
export function sandboxConfigRewrites(remoteConfig: string, layout: SandboxLayout): string[][] {
  const blocked = blockedRemote(layout);
  const records = remoteConfig.split('\0').filter((record) => record !== '').map((record) => {
    const at = record.indexOf('\n');
    return at < 0 ? { key: record, value: '' } : { key: record.slice(0, at), value: record.slice(at + 1) };
  });
  const remotes = new Set<string>();
  for (const { key } of records) {
    const match = /^remote\.(.+)\.(url|pushurl)$/.exec(key);
    if (match) remotes.add(match[1] as string);
  }
  const edits: string[][] = [];
  const done = new Set<string>();
  for (const { key, value } of records) {
    if (done.has(key)) continue;
    if (/^remote\..+\.(url|pushurl)$/.test(key)) {
      done.add(key);
      edits.push(['--replace-all', key, blocked]);
    } else if (value !== '.' && !remotes.has(value)) {
      // `branch.<b>.remote = https://…` is a remote by URL; `.` is the repository itself.
      done.add(key);
      edits.push(['--replace-all', key, blocked]);
    }
  }
  return edits;
}

/** Every transport git knows by name; `protocol.<name>.allow` beats `protocol.allow`, so each is set. */
const PROTOCOLS = ['file', 'git', 'ssh', 'http', 'https', 'ext'];

/** Names `protocol.<name>.allow` is set for anywhere (an include, the user's config): `--name-only -z`. */
export const PROTOCOL_CONFIG_QUERY: readonly string[] = ['config', '-z', '--name-only', '--get-regexp', '^protocol\\..+\\.allow$'];

/**
 * The isolation persisted in the sandbox, for git run there by hand: each key with the value git
 * must resolve it to. `configured` is `PROTOCOL_CONFIG_QUERY`'s output, so a transport that an
 * include or the user's config opens is closed too.
 */
export function persistedIsolation(layout: SandboxLayout, configured = ''): Array<[string, string]> {
  const named = configured.split('\0').map((key) => /^protocol\.(.+)\.allow$/i.exec(key)?.[1]).filter((name): name is string => !!name);
  const protocols = [...new Set([...PROTOCOLS, ...named.map((name) => name.toLowerCase())])];
  return [
    ['core.hooksPath', sandboxHooks(layout)],
    ['commit.gpgSign', 'false'],
    ['tag.gpgSign', 'false'],
    ['core.fsmonitor', 'false'],
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
    ['trace2.normalTarget', 'false'],
    ['trace2.perfTarget', 'false'],
    ['trace2.eventTarget', 'false'],
    ['protocol.allow', 'never'],
    ...protocols.map((name): [string, string] => [`protocol.${name}.allow`, 'never']),
  ];
}

/** A value in git's config syntax: quoted, `\\`, `"` and newlines escaped. */
const configValue = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;

/**
 * `persistedIsolation` as text **appended** to the sandbox's `config` and `config.worktree`
 * (which git reads only with its worktree config on): a section after every `[include]` of the file, so
 * the last value, which is the one git uses, is ours. `git config --replace-all` edited the first
 * `[core]` instead, and a later include won.
 */
export function isolationBlock(isolation: ReadonlyArray<readonly [string, string]>): string {
  const lines = ['', '# GongJuBao dry-run sandbox: no hooks, no transport. Keep this section last.'];
  for (const [key, value] of isolation) {
    const at = key.indexOf('.');
    const last = key.lastIndexOf('.');
    const section = key.slice(0, at);
    const sub = at === last ? '' : ` ${configValue(key.slice(at + 1, last))}`;
    lines.push(`[${section}${sub}]`, `\t${key.slice(last + 1)} = ${configValue(value)}`);
  }
  return `${lines.join('\n')}\n`;
}

// --- The environment of every sandbox run -----------------------------------------------------

/**
 * Configuration given to every git run in the sandbox, at command scope (it beats the copied
 * config): no hooks, no signing (a passphrase prompt would be the one interactive thing left),
 * no helper programs, no fsmonitor. Through `GIT_CONFIG_*` rather than `-c`, so a key cannot be
 * split at an `=` (the reason `driverOverrides` uses it).
 */
export function sandboxConfig(layout: SandboxLayout): Array<[string, string]> {
  return [
    ['core.hooksPath', sandboxHooks(layout)],
    ['commit.gpgSign', 'false'],
    ['tag.gpgSign', 'false'],
    ['core.fsmonitor', 'false'],
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
    ['fetch.writeCommitGraph', 'false'],
    ['trace2.normalTarget', 'false'],
    ['trace2.perfTarget', 'false'],
    ['trace2.eventTarget', 'false'],
    ['core.editor', ':'],
    ['sequence.editor', ':'],
    ['core.askPass', ''],
    ['core.sshCommand', ''],
    ['credential.helper', ''],
    ['diff.external', ''],
    ['gpg.program', ''],
    ['gpg.ssh.program', ''],
    ['gpg.x509.program', ''],
    ['uploadpack.packObjectsHook', ''],
  ];
}

/**
 * The environment overrides for a sandbox run: no transport at all (`GIT_ALLOW_PROTOCOL=none`),
 * no prompt, `sandboxConfig`, and every attribute driver in `driverKeys` disarmed as
 * `driverOverrides` does it (a textconv becomes `cat`, a `required` filter `false`). Numbered
 * after a `GIT_CONFIG_COUNT` the parent environment already carries.
 */
export function sandboxEnvironment(
  layout: SandboxLayout,
  driverKeys: readonly string[],
  parent: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const config = sandboxConfig(layout);
  const start = Number.parseInt(parent.GIT_CONFIG_COUNT ?? '', 10);
  const first = Number.isInteger(start) && start > 0 ? start : 0;
  const env: Record<string, string> = {
    GIT_ALLOW_PROTOCOL: 'none',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: String(first + config.length),
  };
  config.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${first + index}`] = key;
    env[`GIT_CONFIG_VALUE_${first + index}`] = value;
  });
  // The drivers numbered after these, by the same rule the untrusted reads use.
  return { ...env, ...driverOverrides(driverKeys, { ...parent, GIT_CONFIG_COUNT: env.GIT_CONFIG_COUNT }) };
}

// --- Re-rooting --------------------------------------------------------------------------------

export interface Reroot {
  readonly from: string;
  readonly to: string;
}

/** The real root to the sandbox's tree; the host adds a clone's parent or a temporary worktree. */
export function rerootsFor(layout: SandboxLayout, extra: readonly Reroot[] = []): Reroot[] {
  return [{ from: layout.realRoot, to: sandboxTree(layout) }, ...extra];
}

/**
 * A step's working directory in the sandbox, by the longest `from` that contains it, or `null`
 * when none does: a step that would run outside everything copied refuses the dry run
 * (design §4.3). `..` is collapsed first, so `<root>/../elsewhere` is not inside the root.
 */
export function reroot(cwd: string, reroots: readonly Reroot[]): string | null {
  const path = normalise(POSIX(cwd));
  let best: Reroot | undefined;
  for (const each of reroots) {
    const from = normalise(POSIX(each.from));
    if (!isWithin(from, path)) continue;
    if (!best || from.length > normalise(POSIX(best.from)).length) best = each;
  }
  if (!best) return null;
  const rest = path.slice(normalise(POSIX(best.from)).length);
  return `${normalise(POSIX(best.to))}${rest}`;
}

/** Git's location variables: a sandbox run never needs one, and one names the real repository. */
const LOCATION_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR',
  'GIT_OBJECT_STORAGE_FORMAT', 'GIT_REF_STORAGE_FORMAT', 'GIT_REFERENCE_BACKEND'];

/**
 * Why one step cannot run in the sandbox, or `null`.
 * Only the working directory is re-rooted, so an argument that names a path outside the sandbox
 * would act there: `worktree add -- <real root>/wt` made files in the real tree. Refused:
 *
 * - `worktree add`, `move`, `repair` and `remove`, which write `.git` files of other trees;
 * - an absolute path, as an argument or an `--option=` value, outside the sandbox's directory;
 * - a relative one with `..` that leaves it from the step's (re-rooted) directory;
 * - git's location variables in the step's environment.
 */
export function stepRefusal(argv: readonly string[], cwd: string, layout: SandboxLayout, env: Readonly<Record<string, string>> = {}): Message | null {
  const command = subcommandOf(argv);
  // Only the commands a dry run is for. Anything else (`worktree`, `maintenance`, `config`,
  // `bundle`, `format-patch`, `archive`, `gc`…) may write where the copy cannot hold it.
  if (!command || !DRY_RUN_COMMANDS.has(command)) return message('No dry run of git {0}: a dry run runs only the commands that change a repository in place.', command ?? '');
  // Global options that move git or set its configuration for this run: a step's own
  // `-c core.hooksPath=<real>` ran the real hooks.
  const first = argv.indexOf(command);
  const global = argv.slice(0, first).find((arg) => ['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--exec-path'].some((option) => arg === option || arg.startsWith(`${option}=`)));
  if (global) return message('No dry run of a step with the git option {0}.', global);
  const location = Object.keys(env).find((key) => LOCATION_ENV.includes(key) || /^GIT_(CONFIG|TRACE|EXEC_PATH)/.test(key));
  if (location) return message('No dry run of a step that sets {0}.', location);
  const inside = normalise(POSIX(layout.dir));
  const absolute = (path: string) => path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
  for (const arg of argv) {
    for (const each of pathCandidates(arg)) {
      const posix = POSIX(each);
      let target: string | null = null;
      if (absolute(each)) target = normalise(posix);
      else if (posix.split('/').includes('..')) target = normalise(joinPath(cwd, posix));
      if (target !== null && !isWithin(inside, target)) return message('No dry run of a step with the path {0}: it is outside the copy.', each);
    }
  }
  return null;
}

/** The subcommands a dry run runs; every other one refuses it. */
const DRY_RUN_COMMANDS: ReadonlySet<string> = new Set([
  'merge', 'rebase', 'cherry-pick', 'revert', 'reset', 'commit', 'checkout', 'switch', 'branch', 'tag', 'stash', 'apply',
  'restore', 'rm', 'mv', 'add', 'update-index', 'hash-object', 'update-ref', 'read-tree', 'clean', 'notes',
]);

/**
 * The texts in one argument that may name a path: the argument, an `--option=` value, and the text
 * attached to a single-letter option (`-o<path>`, `-f<path>`).
 */
export function pathCandidates(arg: string): string[] {
  const long = /^--[^=]+=(.*)$/s.exec(arg)?.[1];
  const short = /^-[A-Za-z](.+)$/s.exec(arg)?.[1];
  return [...new Set([arg, ...(long !== undefined ? [long] : []), ...(short !== undefined ? [short] : [])])].filter((each) => each !== '');
}

// --- The size, before copying ------------------------------------------------------------------

export interface SizeTally {
  readonly files: number;
  readonly bytes: number;
  /** False when the count stopped at its time budget: the numbers are a floor. */
  readonly complete: boolean;
}

/** Bytes for a person: 1 decimal from KB up, binary multiples named as people say them. */
export function formatBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} ${units[0]}` : `${value.toFixed(1)} ${units[unit]}`;
}

/** What the page says before the copy starts (design §4.1). */
export function sizeSummary(tally: SizeTally): Message {
  return tally.complete
    ? message('The dry run copies {0} in {1} files; the objects are shared, not copied.', formatBytes(tally.bytes), tally.files)
    : message('The dry run copies at least {0} in {1} files (counting stopped); the objects are shared, not copied.', formatBytes(tally.bytes), tally.files);
}

// --- Which steps run in the sandbox ------------------------------------------------------------

/**
 * Whether the sandbox runs this step: never a network step. A plan that has one is not offered a
 * dry run at all (`dryRunAllowed`); this is the second lock, and
 * `GIT_ALLOW_PROTOCOL=none` the third.
 */
export function runsInSandbox(step: Pick<PlanStep, 'network'>): boolean {
  return !step.network;
}

// --- Conflicts resolved in the dry run, replayed by Apply ---------------------------------------

/**
 * One conflicted path as git left it: the index's stage ids, which are the conflict's whole
 * input. Read with `UNMERGED_QUERY` after the step that stopped, in the sandbox and again in the
 * real repository.
 */
export interface ConflictPreimage {
  readonly path: string;
  readonly base?: StageEntry;
  readonly ours?: StageEntry;
  readonly theirs?: StageEntry;
}

export interface StageEntry {
  readonly mode: string;
  readonly oid: string;
}

/** What the user made of one conflict in the dry run: a file (mode, blob) or a deletion. */
export type Resolution = { readonly mode: string; readonly oid: string } | { readonly deleted: true };

export interface RecordedResolution {
  readonly preimage: ConflictPreimage;
  readonly resolution: Resolution;
}

/** The unmerged entries: `<mode> <oid> <stage>\t<path>`, NUL-separated. */
export const UNMERGED_QUERY: readonly string[] = ['ls-files', '-z', '--unmerged'];

/** `UNMERGED_QUERY`'s output, one preimage per path, in git's order. */
export function parseUnmerged(stdout: string): ConflictPreimage[] {
  const byPath = new Map<string, { base?: StageEntry; ours?: StageEntry; theirs?: StageEntry }>();
  for (const record of stdout.split('\0')) {
    const match = /^(\d{6}) ([0-9a-f]{40,64}) ([123])\t([\s\S]+)$/.exec(record);
    if (!match) continue;
    const [, mode, oid, stage, path] = match as unknown as [string, string, string, string, string];
    const entry = byPath.get(path) ?? {};
    const slot = stage === '1' ? 'base' : stage === '2' ? 'ours' : 'theirs';
    entry[slot] = { mode, oid };
    byPath.set(path, entry);
  }
  return [...byPath].map(([path, stages]) => ({ path, ...stages }));
}

const sameEntry = (a?: StageEntry, b?: StageEntry) => (a === undefined) === (b === undefined) && (a === undefined || (a.mode === b?.mode && a.oid === b?.oid));
const samePreimage = (a: ConflictPreimage, b: ConflictPreimage) => a.path === b.path && sameEntry(a.base, b.base) && sameEntry(a.ours, b.ours) && sameEntry(a.theirs, b.theirs);

export type ReplayDecision =
  | { readonly replay: readonly RecordedResolution[] }
  | { readonly differs: Message; readonly paths: readonly string[] };

/**
 * Whether Apply may replay the dry run's resolutions where the real run stopped.
 *
 * Only when the real run hit **the same conflicts**: the same paths, each with the same three
 * stage ids, which are the whole input of a conflict, so the same resolution is the same
 * answer. Anything else stops Apply and names the paths that differ: a conflict the dry run did
 * not see, one it saw and the real run did not, or one whose sides changed.
 *
 * Not git's rerere (measured on git 2.56, this file's tests' probe): rerere keys a resolution on
 * the conflict hunks' text, so it replayed into a file whose `ours` side had changed elsewhere
 * (stage 2 id different); it recorded nothing for a modify/delete conflict; it leaves the index
 * unmerged; and it needs `rerere.enabled` and an `rr-cache` written into the real repository.
 */
export function replayDecision(recorded: readonly RecordedResolution[], real: readonly ConflictPreimage[]): ReplayDecision {
  const differing = new Set<string>();
  for (const each of real) {
    const match = recorded.find((record) => record.preimage.path === each.path);
    if (!match || !samePreimage(match.preimage, each)) differing.add(each.path);
  }
  for (const record of recorded) {
    if (!real.some((each) => each.path === record.preimage.path)) differing.add(record.preimage.path);
  }
  if (differing.size > 0) {
    const paths = [...differing].sort();
    return { differs: message('The real run stopped on different conflicts than the dry run: {0}. Nothing was replayed.', paths), paths };
  }
  return { replay: real.map((each) => recorded.find((record) => record.preimage.path === each.path) as RecordedResolution) };
}

/**
 * The arguments that put one recorded resolution into the real index, after the host has copied
 * the resolved blob from the sandbox's store into the real one (`cat-file blob` there,
 * `hash-object -w --stdin` here: the sandbox's new objects are not in the real store) and
 * written the file. A deletion removes the path from the index.
 */
export function replayArgs(record: RecordedResolution): string[] {
  return 'deleted' in record.resolution
    ? ['update-index', '--force-remove', '--', record.preimage.path]
    : ['update-index', '--cacheinfo', `${record.resolution.mode},${record.resolution.oid},${record.preimage.path}`];
}

// --- The dry run's own ticket ----------------------------------------------------------------------

/**
 * The approved plan's ticket as the sandbox runs it: each spawn's directory re-rooted and the
 * sandbox's environment over the spawn's own, the executable, argv and stdin unchanged. The executor
 * issues it only for a ticket it issued itself (`GitExecutor.dryRunTicket`), so a sandbox run neither
 * asks for review again nor is exempt. `null` when a spawn does not re-root: no dry run (design §4.3).
 */
export function rerootTicket(ticket: Ticket, reroots: readonly Reroot[], env: Readonly<Record<string, string>>): Ticket | null {
  const spawns = ticket.spawns.map((spawn) => {
    const cwd = reroot(spawn.cwd, reroots);
    return cwd === null ? null : { ...spawn, argv: [...spawn.argv], cwd, env: { ...spawn.env, ...env } };
  });
  if (spawns.some((spawn) => spawn === null)) return null;
  return { planId: `${ticket.planId}:dry-run`, steps: ticket.steps, spawns: spawns as Ticket['spawns'][number][], dryRun: true };
}

/**
 * Whether a step only concludes a stopped operation, which the dry run's page may run in the
 * sandbox on the dry run's own ticket (`GitExecutor.continuationTicket`): `commit --no-edit`,
 * `<merge|rebase|cherry-pick|revert|am> --continue`, or `add -- <path>` (Mark as Resolved: one
 * relative path, no `..`, no `.git`), with no environment and no input. Anything else is reviewed
 * as usual.
 */
export function isContinuation(step: Pick<PlanStep, 'argv' | 'env' | 'stdin'>): boolean {
  if (step.stdin !== undefined || Object.keys(step.env ?? {}).length > 0) return false;
  if (step.argv.length === 3 && step.argv[0] === 'add' && step.argv[1] === '--') return inTree(step.argv[2] as string);
  if (step.argv.length !== 2) return false;
  const [command, option] = step.argv;
  return (command === 'commit' && option === '--no-edit') || (['merge', 'rebase', 'cherry-pick', 'revert', 'am'].includes(command as string) && option === '--continue');
}

/** A path git named in the working tree: relative, no `.`, `..` or `.git` segment, no drive or backslash. */
function inTree(path: string): boolean {
  if (path === '' || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\') || path.startsWith(':')) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..' && segment.toLowerCase() !== '.git');
}

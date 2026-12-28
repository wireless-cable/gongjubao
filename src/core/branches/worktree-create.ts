import { message, type Message } from '../l10n/message';
import { atLeast, type GitVersion } from '../git/version';
import { redactArgument } from '../git/redact';
import { withoutEndSlashes } from '../workspace/paths';
import { displayWords, pasteLine, type PasteLine } from '../review/quote';

/**
 * The Create Worktree page's commands (REQ-BRN-061; REQ-BRN-064), built from the form so the
 * page can show exactly what Create runs (acceptance (5): the commands shown equal the argv run).
 *
 * Every command here was run on git 2.56 before it was written down:
 * the sparse three steps with `-b` and a start ref; `submodule update --init -- <path>`, which works with the
 * submodule's path outside the cone; `worktree add --track -b <b> <dst> origin/<b>` in a nested repository.
 */

/** A repository inside the one a worktree is made of, as the page lists it. */
export interface NestedSource {
  /** Its path inside the main checkout, `/`-separated, no trailing slash (`vendor/sdk`). */
  readonly path: string;
  readonly kind: 'submodule' | 'plain';
  /** A plain one's own root, which its `git worktree add` runs in. */
  readonly root: string;
  /** Unchecked on the page: not created. */
  readonly keep: boolean;
}

/** What a plain nested repository has of the branch (REQ-BRN-061). */
export interface BranchHolding {
  /** `refs/heads/<branch>` exists. */
  readonly local: boolean;
  /** That local branch is checked out in one of its own worktrees, so git refuses a second one. */
  readonly checkedOut: boolean;
  /** `refs/remotes/origin/<branch>` exists. */
  readonly remote: boolean;
}

/** How a plain nested repository gets the branch. */
export type BranchSource = 'local' | 'detached' | 'tracking' | 'new';

export function branchSource(holding: BranchHolding): BranchSource {
  if (holding.local) return holding.checkedOut ? 'detached' : 'local';
  return holding.remote ? 'tracking' : 'new';
}

export interface CreateForm {
  /** The main checkout's root. */
  readonly root: string;
  readonly branch: string;
  /** Set for a new branch: the ref it starts from. */
  readonly from?: string;
  readonly path: string;
  /** The checked folders for a sparse checkout; null for Full checkout. */
  readonly folders: readonly string[] | null;
  readonly nested: readonly NestedSource[];
}

export interface PlannedCommand {
  /** Where it runs: the main checkout, the new worktree, or a nested repository's root. */
  readonly cwd: string;
  readonly args: readonly string[];
  /** The comment above it in the page's code box. */
  readonly note: Message;
  /** The nested repository it creates, for the progress rows and the result. */
  readonly nested?: string;
}

/**
 * The cone set: the checked folders and every plain nested repository kept. A nested repository is ignored or
 * untracked in the main repository, and a later `sparse-checkout set`, `add` or `reapply` deletes an ignored
 * folder outside the cone whole — measured on git 2.56: a nested worktree's ` M f` and `?? new.txt` gone, rc 0, no
 * warning. Listed in the cone, it is kept. Submodules stay out: they work outside the
 * cone, and git refuses a gitlink's path in the set once the index is populated ("is not a directory").
 * The one place a sparse set for these worktrees is built, so no caller can leave the nested repositories out.
 */
export function sparseSetArgs(folders: readonly string[], nested: readonly NestedSource[]): string[] {
  const keep = nested.filter((each) => each.keep && each.kind === 'plain').map((each) => each.path);
  return ['sparse-checkout', 'set', '--cone', '--end-of-options', ...new Set([...folders, ...keep])];
}

/**
 * The first git whose `sparse-checkout set` takes `--cone` (v2.35.0; measured 2.34.0/2.35.0): before it `set` took
 * `--cone` as a pattern and removed the top-level files. Below 2.35 sparse is not offered.
 */
export const SPARSE_SINCE = { major: 2, minor: 35 } as const;

/** Why sparse checkout is off on this git (REQ-BRN-064, REQ-CI-003), or null from git 2.35; an unknown version is off. */
export function sparseUnavailable(version: GitVersion | null): Message | null {
  if (atLeast(version, SPARSE_SINCE)) return null;
  return version
    ? message('Sparse checkout needs git 2.35 or later; this is git {0}.{1}.{2}.', version.major, version.minor, version.patch)
    : message('Sparse checkout needs git 2.35 or later; git did not give its version.');
}

/** Writes the accepted address of a submodule. `submodule update --init` clones from it, and from no other. */
export const submoduleAddressArgs = (name: string, address: string): string[] => ['config', '--', `submodule.${name}.url`, address];

/**
 * `plan` as the page shows it, with the step that writes the address of each submodule in `addresses`: one whose address only
 * the commit has. Without the steps of a submodule that is null there: git does not run for it.
 */
export function withAddresses(plan: readonly PlannedCommand[], addresses: ReadonlyMap<string, { readonly name: string; readonly address: string } | null>): PlannedCommand[] {
  return plan.flatMap((command) => {
    const own = command.args[0] === 'submodule' && command.nested !== undefined ? addresses.get(command.nested) : undefined;
    if (own === undefined) return [command];
    return own === null ? [] : [{
      ...command, args: submoduleAddressArgs(own.name, own.address),
      note: message('The address of {0}, after you accept it: it stays in the configuration that all worktrees of the repository share', command.nested!),
    }, command];
  });
}

/**
 * What to run again after a plan stopped: the failed commands, but not one that a check of the page stopped (`notStarted`), and, when a step on the worktree itself
 * failed, every step after it, which did not run (`runPlan` stops there).
 */
export function retryCommands(plan: readonly PlannedCommand[], outcomes: readonly { readonly ok: boolean; readonly nested?: string; readonly notStarted?: true }[]): { cwd: string; args: readonly string[] }[] {
  const stoppedAt = outcomes.findIndex((outcome) => !outcome.ok && outcome.nested === undefined);
  const failed = plan.filter((_, index) => outcomes[index]?.ok === false && !outcomes[index].notStarted);
  const rest = stoppedAt < 0 ? [] : plan.slice(stoppedAt + 1);
  return [...failed, ...rest].map(({ cwd, args }) => ({ cwd, args }));
}

/** The worktree add for a plain nested repository, by where its branch comes from. */
export function nestedAddArgs(destination: string, branch: string, source: BranchSource): string[] {
  switch (source) {
    case 'local': return ['worktree', 'add', '--end-of-options', destination, branch];
    case 'detached': return ['worktree', 'add', '--detach', '--end-of-options', destination, branch];
    case 'tracking': return ['worktree', 'add', '--track', '-b', branch, '--end-of-options', destination, `origin/${branch}`];
    case 'new': return ['worktree', 'add', '-b', branch, '--end-of-options', destination, 'HEAD'];
  }
}

function nestedNote(path: string, branch: string, source: BranchSource): Message {
  switch (source) {
    case 'local': return message('{0}, a worktree of the nested repository: its own branch {1}', path, branch);
    case 'detached': return message('{0}, a worktree of the nested repository: its {1} is checked out in its own folder, so detached at that commit', path, branch);
    case 'tracking': return message('{0}, a worktree of the nested repository: origin/{1} exists, so a branch tracking it', path, branch);
    case 'new': return message('{0}, a worktree of the nested repository: no {1} there or on origin, so new from its HEAD', path, branch);
  }
}

/**
 * Every command Create runs, in order. `sources` says, for each plain nested repository kept, where its branch
 * comes from; one missing (not yet read) is drawn as `new`, the page re-reading it before Create.
 */
export function createPlan(form: CreateForm, sources: ReadonlyMap<string, BranchSource> = new Map()): PlannedCommand[] {
  const sparse = form.folders !== null;
  const start = form.from !== undefined ? ['-b', form.branch, '--end-of-options', form.path, form.from] : ['--end-of-options', form.path, form.branch];
  const plan: PlannedCommand[] = [{
    cwd: form.root,
    args: ['worktree', 'add', ...(sparse ? ['--no-checkout'] : []), ...start],
    note: form.from !== undefined
      ? message(sparse ? 'The worktree on a new branch from {0}, nothing checked out yet' : 'The worktree on a new branch from {0}, everything checked out', form.from)
      : message(sparse ? 'The worktree on {0}, nothing checked out yet' : 'The worktree on {0}, everything checked out', form.branch),
  }];
  if (form.folders !== null) {
    const kept = form.nested.some((each) => each.keep && each.kind === 'plain');
    const args = sparseSetArgs(form.folders, form.nested);
    // Cone mode also takes the files directly in every parent of a listed folder.
    const parents = [...new Set(args.slice(args.indexOf('--end-of-options') + 1)
      .flatMap((folder) => folder.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))))];
    const only = parents.length > 0
      ? message('Only the checked folders and the files directly in {0}; top-level files come along', parents)
      : message('Only the checked folders; top-level files come along');
    plan.push({
      cwd: form.path,
      args,
      note: kept ? message('{0}. The nested repositories are listed too, or a later sparse-checkout would delete them', only) : only,
    }, { cwd: form.path, args: ['checkout'], note: message('Now check out what the sparse set keeps') });
  }
  for (const each of form.nested.filter((nested) => nested.keep)) {
    if (each.kind === 'submodule') {
      plan.push({
        cwd: form.path, nested: each.path,
        args: ['submodule', 'update', '--init', '--', each.path],
        note: message('{0}, the submodule: the commit the worktree records, cloned from its URL', each.path),
      });
      continue;
    }
    const source = sources.get(each.path) ?? 'new';
    plan.push({
      cwd: each.root, nested: each.path,
      args: nestedAddArgs(`${form.path}/${each.path}`, form.branch, source),
      note: nestedNote(each.path, form.branch, source),
    });
  }
  return plan;
}

/** The arguments of a step, with the folder that it runs in when that is not the root. */
const argvOf = (command: PlannedCommand, root: string): string[] => [...(command.cwd === root ? [] : ['-C', command.cwd]), ...command.args];

/** The words of `$ git …` as the page shows them, each quoted where the shell would split or expand it. */
export function shownWords(command: PlannedCommand, root: string, platform?: string): string[] {
  return displayWords('git', argvOf(command, root), platform);
}

/** `$ git …` as one line. */
export function shown(command: PlannedCommand, root: string, platform?: string): string {
  return shownWords(command, root, platform).join(' ');
}

/** `$ git …` for the clipboard; not with a hidden secret, because the command would write the `***` into the configuration. */
export function pasted(command: PlannedCommand, root: string): PasteLine {
  const argv = argvOf(command, root);
  const secret = argv.find((word) => redactArgument(word) !== word);
  return secret === undefined ? pasteLine([['git', ...argv]]) : { hidden: redactArgument(secret) };
}

/** The page's default path: beside the main checkout, `<root>-<branch>` with `/` as `-`. */
export function defaultPath(root: string, branch: string): string {
  return `${root}-${branch.replace(/\//g, '-')}`;
}

/** Browse…'s path: the worktree inside the folder chosen, named as the default one is. */
export function browsedPath(parent: string, root: string, branch: string): string {
  const inside = `${withoutEndSlashes(parent)}/${root.split('/').at(-1)}`;
  return branch === '' ? inside : defaultPath(inside, branch);
}

/** A nested repository's result row: what it got, with the commit it is at. */
export function outcomeNote(branch: string, source: BranchSource | 'submodule', head: string): Message {
  switch (source) {
    case 'local': return message('On its own branch {0} ({1})', branch, head);
    case 'detached': return message('Detached at {1}: its {0} is checked out in its own folder', branch, head);
    case 'tracking': return message('Branch {0} created, tracking origin/{0} ({1})', branch, head);
    case 'new': return message('Branch {0} created from its HEAD ({1})', branch, head);
    case 'submodule': return message('Cloned at {0}, the commit the worktree records', head);
  }
}

/** The worktree's own result row. */
export function createdNote(form: CreateForm): Message {
  const on = form.from !== undefined ? message('New branch {0} from {1}', form.branch, form.from) : message('Branch {0}', form.branch);
  const what = form.folders === null
    ? message('everything checked out')
    : message('{0} {0,choice,0#folders|1#folder|2#folders} checked out', form.folders.length);
  return message('{0}; {1}', on, what);
}

/** The toolbar's tally once Create has run. */
export function resultTally(failures: number, made: boolean): Message {
  if (!made) return message('Not created');
  return failures > 0 ? message('Created, with {0} {0,choice,1#failure|2#failures}', failures) : message('Created');
}

/** A row of the page's folder tree: a tracked folder, two levels deep, or a nested repository. */
export interface FolderNode {
  /** From the main checkout's root, `/`-separated (`app/core`, `vendor/sdk`). */
  readonly path: string;
  readonly children: readonly FolderNode[];
  readonly nested?: 'submodule' | 'plain';
}

/**
 * The tree from the tracked folders (`app`, `app/core`, …, two levels) and the nested repositories: each nested
 * one under its top-level folder (made if git tracks nothing there), itself never a folder to check.
 */
export function folderTree(folders: readonly string[], nested: readonly { path: string; kind: 'submodule' | 'plain' }[]): FolderNode[] {
  const repositories = new Map(nested.map((each) => [each.path, each.kind]));
  const tops = new Map<string, { path: string; children: FolderNode[] }>();
  const top = (path: string) => tops.get(path) ?? tops.set(path, { path, children: [] }).get(path)!;
  for (const folder of [...folders].sort()) {
    const [head, ...rest] = folder.split('/');
    if ([...repositories.keys()].some((path) => folder === path || folder.startsWith(`${path}/`))) continue;
    if (rest.length === 0) top(head!);
    else if (rest.length === 1) top(head!).children.push({ path: folder, children: [] });
  }
  const rows: FolderNode[] = [];
  for (const [path, kind] of [...repositories].sort(([a], [b]) => a.localeCompare(b))) {
    const slash = path.indexOf('/');
    if (slash < 0) rows.push({ path, children: [], nested: kind });
    else top(path.slice(0, slash)).children.push({ path, children: [], nested: kind });
  }
  for (const each of tops.values()) each.children.sort((a, b) => a.path.localeCompare(b.path));
  return [...tops.values(), ...rows].sort((a, b) => a.path.localeCompare(b.path));
}

/** A row's checkbox: checked, some below, only on the way to a nested repository kept (mockup (b)), or off. */
export type Box = 'on' | 'part' | 'implied' | 'off';

export function boxOf(node: FolderNode, checked: ReadonlySet<string>, unkept: ReadonlySet<string>): Box {
  if (node.nested !== undefined) return unkept.has(node.path) ? 'off' : 'on';
  const top = node.path.split('/')[0]!;
  if (checked.has(node.path) || checked.has(top)) return 'on';
  if (node.children.some((child) => child.nested === undefined && checked.has(child.path))) return 'part';
  const kept = node.children.filter((child) => child.nested !== undefined && !unkept.has(child.path));
  if (kept.length === 0) return 'off';
  return kept.length === node.children.length ? 'implied' : 'part';
}

/**
 * Space on a folder: off or partial checks it, its whole subtree with it; on unchecks it, and a child of a
 * checked parent leaves its siblings checked (cone mode has no "all but").
 */
export function toggleFolder(tree: readonly FolderNode[], checked: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(checked);
  const top = tree.find((each) => path === each.path || path.startsWith(`${each.path}/`));
  if (!top) return next;
  if (next.has(path)) next.delete(path);
  else if (path !== top.path && next.has(top.path)) {
    next.delete(top.path);
    for (const child of top.children) if (child.nested === undefined && child.path !== path) next.add(child.path);
  } else {
    next.add(path);
    if (path === top.path) for (const child of top.children) next.delete(child.path);
  }
  return next;
}

/** The checked folders as the cone set takes them: a checked parent stands for its children. */
export function coneFolders(checked: ReadonlySet<string>): string[] {
  return [...checked].filter((path) => !path.includes('/') || !checked.has(path.split('/')[0]!)).sort();
}

/** The page's code box: each command under its numbered comment, then the nested repositories left out. */
export function pageCommands(plan: readonly PlannedCommand[], form: CreateForm, platform?: string): { comment: Message; words: string[] }[] {
  const lines: { comment: Message; words: string[] }[] = plan.map((command, index) => ({
    comment: message('{0}. {1}', index + 1, command.note), words: shownWords(command, form.root, platform),
  }));
  for (const each of form.nested.filter((nested) => !nested.keep)) {
    lines.push({ comment: message('{0} is unchecked: not created', each.path), words: [] });
  }
  return lines;
}

/** The toolbar's tally (mockup (b)). */
export function createTally(form: CreateForm): Message {
  const kept = form.nested.filter((each) => each.keep);
  const submodules = kept.filter((each) => each.kind === 'submodule').length;
  const plain = kept.length - submodules;
  // Only the parts there are: "0 submodules" counts nothing.
  const nested = [
    ...(submodules > 0 ? [message('{0} {0,choice,1#submodule|2#submodules}', submodules)] : []),
    ...(plain > 0 ? [message('{0} nested {0,choice,1#repository|2#repositories}', plain)] : []),
  ].reduce<Message | null>((all, part) => (all ? message('{0}, {1}', all, part) : part), null);
  const folders = form.folders === null
    ? message('Full checkout')
    : message('{0} {0,choice,0#folders|1#folder|2#folders}', form.folders.length);
  return nested ? message('{0} · {1}', folders, nested) : folders;
}

/** What the page holds, sent whole on every change; the host builds the form and the commands from it. */
export interface PageState {
  /** An existing branch, or a new one. */
  readonly existing: boolean;
  readonly branch: string;
  readonly newBranch: string;
  readonly from: string;
  readonly path: string;
  /** Only the checked folders (cone mode), or Full checkout. */
  readonly sparse: boolean;
  readonly checked: readonly string[];
  /** Nested repositories unchecked: not created. */
  readonly unkept: readonly string[];
}

export type FromWorktreePage =
  | { readonly kind: 'state'; readonly nonce: string; readonly state: PageState }
  | { readonly kind: 'console'; readonly nonce: string; readonly name: string }
  | { readonly kind: 'create' | 'cancel' | 'copy' | 'remove' | 'open' | 'browse'; readonly nonce: string };

const strings = (value: unknown) => Array.isArray(value) && value.every((each) => typeof each === 'string');

/** The page's messages, checked field by field: a webview is not trusted to send what it should. */
export function isFromWorktreePage(raw: unknown): raw is FromWorktreePage {
  if (typeof raw !== 'object' || raw === null) return false;
  const each = raw as Record<string, unknown>;
  if (typeof each.nonce !== 'string') return false;
  if (each.kind === 'console') return typeof each.name === 'string';
  if (each.kind !== 'state') return ['create', 'cancel', 'copy', 'remove', 'open', 'browse'].includes(each.kind as string);
  const state = each.state as Record<string, unknown> | null;
  return typeof state === 'object' && state !== null
    && typeof state.existing === 'boolean' && typeof state.sparse === 'boolean'
    && ['branch', 'newBranch', 'from', 'path'].every((key) => typeof state[key] === 'string')
    && strings(state.checked) && strings(state.unkept);
}

/** The form from the page's state; folders and nested repositories the tree does not have are dropped. */
export function formOf(state: PageState, root: string, tree: readonly FolderNode[], nested: readonly NestedSource[]): CreateForm {
  const folders = new Set(tree.flatMap((top) => [top, ...top.children]).filter((node) => node.nested === undefined).map((node) => node.path));
  return {
    root,
    branch: (state.existing ? state.branch : state.newBranch).trim(),
    ...(state.existing ? {} : { from: state.from }),
    path: state.path.trim(),
    folders: state.sparse ? coneFolders(new Set(state.checked.filter((path) => folders.has(path)))) : null,
    nested: nested.map((each) => ({ ...each, keep: !state.unkept.includes(each.path) })),
  };
}

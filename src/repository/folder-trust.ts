import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import * as vscode from 'vscode';
import { placementOf, resolveAt, resolveRepository, samePath, type DirectoryEntry, type DiscoveredRepository, type FileSystemPort } from '../core/repository/discovery';
import { unanswered, unansweredText } from '../core/git/invocation';
import { answerFor } from '../core/repository/folder-trust';
import { characterCode } from '../core/l10n/shown';
import { visibleOnOneLine } from '../core/review/view';
import { resolveGitdirPointer } from '../core/repository/gitdir';
import { isWithin, normalisePath } from '../core/workspace/paths';
import { askEither } from '../notify/question';
import { safeWindow } from '../notify/messages';
import { nodeFileSystem } from './filesystem';

/**
 * Where the answers for the repositories outside the workspace are kept, by real path. One without an answer is not there.
 * The state of the extension is one for all machines that the user connects to, so the key names the machine. ponytail: by
 * its host name, as the stable API does not give the remote authority; a container that gets a new name asks again.
 */
const answersKey = (): string => ['gongjubao.repositoryTrust',
  ...(vscode.env.remoteName === undefined ? [] : [vscode.env.remoteName, process.env.WSL_DISTRO_NAME ?? hostname()])].join(':');

/** `path` with its links resolved, or as it is when the disk does not say. */
export const real = (path: string): string => {
  try { return normalisePath(realpathSync.native(path)); } catch { return normalisePath(path); }
};

/**
 * A path in a question about trust. Two names that differ only in a character that is not drawn, also one in an emoji or a
 * word that uses it, or in the kind of a space do not look the same.
 */
const exactly = (path: string): string =>
  visibleOnOneLine(path).replace(/[\p{Default_Ignorable_Code_Point}\u2800]|[^\S ]/gu, (found) => characterCode(found.codePointAt(0)!));

/** The user's answers by real path. A text is a yes for a folder whose `.git` leads to exactly those places (`FolderTrust.placesText`). */
type Answers = Readonly<Record<string, boolean | string>>;

/** What is at `path` itself; a link is not followed. */
const look = (path: string) => { try { return lstatSync(path, { throwIfNoEntry: false }); } catch { return undefined; } };

/** What is at `path`, or at the end of a link there. */
const found = (path: string) => { try { return statSync(path, { throwIfNoEntry: false }); } catch { return undefined; } };

/** Where the link at `path`, in a real directory, leads; undefined for what is there itself, or not there. */
const leadsOut = (path: string): string | undefined => {
  const target = real(path);
  if (!samePath(target, path)) return target;
  // A link to a file that is not there yet: git makes the file at its end.
  try { return look(path)?.isSymbolicLink() ? normalisePath(resolve(dirname(path), readlinkSync(path))) : undefined; } catch { return path; }
};

/** The different places that git writes to through a link in `gitDir` and `commonDir`, both real. One in another is not named. */
export function linkedOut(gitDir: string, commonDir: string): string[] {
  const head = leadsOut(`${gitDir}/HEAD`);
  const paths = new Set([...['refs', 'refs/heads', 'reftable', 'objects', 'packed-refs', 'config', 'logs'].map((name) => `${commonDir}/${name}`), `${gitDir}/index`, `${gitDir}/logs`]);
  // An old git makes HEAD a link to the branch.
  const targets = [...new Set([...(head !== undefined && isWithin(`${commonDir}/refs`, head) ? [] : [head]), ...[...paths].map(leadsOut)])]
    .filter((target) => target !== undefined);
  return targets.filter((target) => !targets.some((other) => other !== target && isWithin(other, target))).sort();
}

/** The folder that the files of a git directory say it was made for: of a worktree, or of a submodule as git writes it. */
function madeForIn(gitDir: string, commonDir: string): string | null {
  if (!samePath(gitDir, commonDir)) {
    const pointer = nodeFileSystem.readFile(`${gitDir}/gitdir`)?.trim();
    return pointer ? real(dirname(resolve(gitDir, pointer))) : null;
  }
  const folder = /^\[core\][^[]*^\tworktree = ([^"\\#;\r\n]+)$/m.exec(nodeFileSystem.readFile(`${gitDir}/config`) ?? '')?.[1];
  return folder ? real(resolve(gitDir, folder)) : null;
}

/** Where the files in a folder say that its repository is, by real paths, and the state of those files. */
export interface PlaceInFiles {
  readonly gitDir: string;
  readonly commonDir: string;
  readonly state: string;
}

/**
 * What on the disk decides where the repository in `root` is: its `.git`, and the files that name another directory or
 * another working tree. The links that git follows from there are `linkedOut`. Null when that cannot be read.
 */
export function placeInFiles(root: string): PlaceInFiles | null {
  /** The file or the directory at `path`. A directory changes with each lock file in it, so only which one it is. */
  const stamp = (path: string, at = found(path)) => {
    return at && [at.dev, at.ino, at.mode, ...(at.isDirectory() ? [] : [at.size, at.mtimeMs, at.ctimeMs])];
  };
  // Not normalised: the system follows a link before a `..`, as git does.
  const from = (folder: string, named: string) => (isAbsolute(named) ? named : `${folder}/${named}`);
  const dotGit = `${root}/.git`;
  if (!look(dotGit)) return null;
  const text = nodeFileSystem.readFile(dotGit);
  const pointer = text === null ? undefined : /^gitdir: ([^\r\n]+)/.exec(text)?.[1];
  if (text !== null && pointer === undefined) return null;
  const named = pointer === undefined ? dotGit : from(root, pointer);
  const common = nodeFileSystem.readFile(`${named}/commondir`);
  if (common === null && look(`${named}/commondir`)) return null;
  const [gitDir, commonDir] = [real(named), real(common === null ? named : from(named, common.replace(/(?<![\r\n])[\r\n]+$/, '')))];
  return { gitDir, commonDir, state: JSON.stringify([real(root), stamp(dotGit, look(dotGit)), text, common, gitDir, commonDir,
    ...[gitDir, commonDir, `${commonDir}/config`, `${gitDir}/config.worktree`, `${gitDir}/gitdir`].map((path) => stamp(path))]) };
}

const openedFolders = (): string[] => (vscode.workspace.workspaceFolders ?? []).filter(({ uri }) => uri.scheme === 'file').map(({ uri }) => uri.fsPath);

/** Where the `.git` of a folder leads, by real paths: `commonDir` holds the branches that a commit in the folder changes. */
export interface LeadsTo {
  readonly gitDir: string;
  readonly commonDir: string;
  /** The other places that a link in them leads to (`linkedOut`). */
  readonly links: readonly string[];
  /** It leads to a repository without a working tree: nothing to show or to ask about, and each walk looks again. */
  readonly bare?: boolean;
}

/** The most repositories, and characters of their names, in one question about several. */
const TOGETHER_MAX = 20;
const TOGETHER_CHARACTERS_MAX = 32 * 1024;

/** Why the views are empty for the repositories at `roots`, which are left alone until the user trusts them. */
export function withheldText(roots: readonly string[]): string {
  const first = exactly(roots[0]!);
  const named = roots.length > 1 ? vscode.l10n.t('{0} and {1} more', first, roots.length - 1) : first;
  return vscode.l10n.t('GongJuBao does not run git in {0}, because it is not trusted. On Windows, git can open paths on other computers that a repository names. Trust the folder to see its history and its changes.', named);
}

/**
 * Which folders git may run in with the configuration of the repository there, and change (REQ-ARC-041).
 *
 * VS Code asks for the trust of the folders that are opened. For another folder its API has no question:
 * `requestResourceTrust` is a proposed API, which only built-in extensions can use. So a folder is read as in Restricted Mode
 * until one of these is true, always by real paths:
 * - its repository is in a workspace folder, or in a folder that the user said yes for;
 * - the git directory of its repository is in one, or belongs to a repository of the window that is in one: a linked
 *   worktree takes its configuration from there.
 *
 * A no of the user for the repository itself comes before the second rule.
 *
 * None of this counts for a repository whose git directory is in another place and does not say that it was made for the
 * folder (`belongs`): its commits can go to the branches of another repository. Only a yes for that very folder does, and
 * only while its `.git` and the links in it lead to the places that the question named: those are kept with the yes.
 */
export class FolderTrust {
  /** The real git directory of each repository that a walk found, by its real root. */
  private readonly stores = new Map<string, string>();
  /** The decision for each folder that git ran in, until something changes. A yes is here only for a repository that is itself in a folder with a yes. */
  private readonly decided = new Map<string, boolean>();
  /** The folders with an answer, workspace folders among them, and the workspace folders and saved answers that it was made of. */
  private answers: ReadonlyMap<string, boolean> | undefined;
  private madeOf = '';
  /** The real roots of the repositories whose git directory does not say that it was made for the folder, and where it is. Null: git did not say. */
  private readonly strangers = new Map<string, LeadsTo | null>();
  private readonly offered = new Set<string>();
  private readonly trusted = new vscode.EventEmitter<void>();
  /** The user said yes for a repository, and what the views hold was read without its configuration. */
  readonly onDidTrust = this.trusted.event;

  /**
   * Whether a repository that is not trusted is left alone: git does not run there, and nothing in it is read. On Windows
   * the open of a path on another computer signs in there with the user's account, and a repository can name such a path in
   * its `.git` file, its configuration, its links and more. A test sets it on another system.
   */
  onlyTrusted = process.platform === 'win32';

  constructor(private readonly state: vscode.Memento) {}

  /** The disk for discovery. With `onlyTrusted`, it gives of an untrusted repository only that it is there. */
  readonly files: FileSystemPort = {
    ...nodeFileSystem,
    withholds: (root, gitEntry) => this.withholds(root, gitEntry),
    readDirectory: (path) => {
      const entries = nodeFileSystem.readDirectory(path);
      // For Windows `.GIT` is the same name, and git takes it.
      return this.onlyTrusted ? entries.map((entry) => (entry.name.toLowerCase() === '.git' ? { ...entry, name: '.git' } : entry)) : entries;
    },
  };

  private withholds(root: string, gitEntry: DirectoryEntry): boolean {
    if (!this.onlyTrusted) return false;
    if (!vscode.workspace.isTrusted) return true;
    const answers = this.current();
    // ponytail: git does not run there any more, so one that is corrected stays withheld until a yes or the next window.
    // One that git said nothing about, or that has no working tree, is looked at again on the next walk.
    if (this.left(real(root))) return true;
    const answer = answerFor(answers, real(root));
    if (answer !== undefined) return !answer;
    // A linked worktree has the trust of the repository that holds its git directory (`decide`). The text of a plain
    // `.git` file is read, which opens no other path, and compared as text: the folder that it names is not opened.
    const pointer = gitEntry.isFile ? resolveGitdirPointer(root, nodeFileSystem.readFile(`${root}/.git`) ?? '') : null;
    if (pointer === null) return true;
    const named = normalisePath(pointer);
    // The answers are by real path. Git can have written the path of a workspace folder as the user opened it, for example
    // with the letter of a network drive. This only lets the worktree be read: `trusts` decides by the real paths after that.
    const spelled = openedFolders().filter((folder) => isWithin(folder, named)).map((folder) => real(folder) + named.slice(normalisePath(folder).length));
    return ![named, ...spelled].some((gitDir) => answerFor(answers, gitDir) === true
      || [...this.stores].some(([owner, store]) => !this.strangers.has(owner) && isWithin(store, gitDir) && answerFor(answers, owner) === true));
  }

  /** The repository in `folder` itself with `onlyTrusted`. The names there are not listed: the user may have no right to. */
  private lookAt(folder: string): DiscoveredRepository | null {
    const found = look(`${folder}/.git`);
    if (found) return resolveRepository(this.files, folder, { name: '.git', isDirectory: found.isDirectory(), isFile: found.isFile(), isSymbolicLink: found.isSymbolicLink() });
    // Git takes a folder with a HEAD for a repository without a working tree. Discovery does not know those.
    if (!look(`${folder}/HEAD`) || (vscode.workspace.isTrusted && answerFor(this.current(), real(folder)) === true)) return null;
    return { root: folder, gitDir: folder, commonDir: folder, kind: 'ordinary', withheld: true };
  }

  /** The repository that git takes in `folder`, a real path; null when there is none that is known. */
  private repositoryOf(folder: string): DiscoveredRepository | null {
    for (let at = folder; ; at = dirname(at)) {
      const repository = this.onlyTrusted ? this.lookAt(at) : resolveAt(nodeFileSystem, at);
      if (repository || dirname(at) === at) return repository;
    }
  }

  /**
   * Whether no git runs in `folder`, which is not trusted: with `onlyTrusted`, when it is in a repository. `asksPlace`: the run
   * only asks where the repository is, after git did not say so before.
   */
  leavesAlone(folder: string, elsewhere: boolean, asksPlace = false): boolean {
    if (!this.onlyTrusted) return false;
    if (asksPlace && !elsewhere) {
      // The user trusts the folder. This opens nothing there before that is known.
      const repository = this.lookAt(real(folder));
      // Its own files lead to no other place.
      if (repository && !repository.withheld && this.leadsAway(folder) === undefined) return false;
    }
    return elsewhere || this.repositoryOf(real(folder)) !== null;
  }

  /**
   * Where the `.git` in `root` leads by its files alone, when that is a place that no answer of the user covers and that does
   * not say that it was made for the folder. Undefined: to no such place. Null: the files cannot be read.
   */
  leadsAway(root: string, files = placeInFiles(root), links = files ? linkedOut(files.gitDir, files.commonDir) : []): LeadsTo | null | undefined {
    if (!files) return null;
    const { gitDir, commonDir } = files;
    const at = real(root);
    const leadsTo = { gitDir, commonDir, links };
    if (this.saved()[at] === this.placesText(at, leadsTo)) return undefined;
    if (links.length === 0 && ([gitDir, commonDir].every((place) => answerFor(this.current(), place))
      || placementOf(at, null, { root: at, gitDir, commonDir, madeFor: madeForIn(gitDir, commonDir) }) === 'inPlace')) return undefined;
    return leadsTo;
  }

  /** The untrusted repository that git would take in `folder`, when it is left alone (`onlyTrusted`). */
  withheldFrom(folder: string): DiscoveredRepository | null {
    if (!this.onlyTrusted) return null;
    for (let at = real(folder); ; at = dirname(at)) {
      const repository = this.repositoryOf(at);
      if (!repository?.withheld) return null;
      at = repository.root;
      // Any file can have the name HEAD. Git wants more in a folder without `.git`, and there is nothing to trust without it.
      const has = (name: string): boolean => look(`${at}/${name}`) !== undefined;
      if (repository.gitDir !== at || (has('objects') && has('refs')) || has('commondir')) return repository;
      if (dirname(at) === at) return null;
    }
  }

  /**
   * Whether git runs in `folder` with the configuration there, and may change it. Asked at each run. `ownOrNew`: the run
   * reads no repository's configuration, or its folder is one that the extension made, so only the workspace counts.
   */
  trusts(folder: string, ownOrNew = false): boolean {
    if (!vscode.workspace.isTrusted) return false;
    if (ownOrNew) return true;
    const answers = this.current();
    const known = this.decided.get(folder);
    if (known !== undefined) return known;
    const at = real(folder);
    const repository = this.repositoryOf(at);
    // Not kept: a repository can be made there.
    if (!repository) return answerFor(answers, at) === true;
    if (repository.withheld || this.stranger(real(repository.root))) return false;
    const yes = this.decide(answers, real(repository.root), real(repository.gitDir), real(repository.commonDir));
    // Another yes comes from a `.git` file or a link, which can name another place at the next run.
    if (!yes || (answerFor(answers, real(repository.root)) && at === normalisePath(folder))) this.decided.set(folder, yes);
    return yes;
  }

  private decide(answers: ReadonlyMap<string, boolean>, root: string, gitDir: string, commonDir: string): boolean {
    const answer = answerFor(answers, root);
    if (answer !== undefined) return answer;
    if (answerFor(answers, gitDir) && answerFor(answers, commonDir)) return true;
    for (const [owner, store] of this.stores) {
      if (!this.strangers.has(owner) && isWithin(store, gitDir) && isWithin(store, commonDir) && answerFor(answers, owner)) return true;
    }
    return false;
  }

  /** The answers of the user and a yes for each workspace folder. */
  private current(): ReadonlyMap<string, boolean> {
    const folders = openedFolders();
    const saved = this.saved();
    const madeOf = JSON.stringify([folders, saved]);
    if (this.answers === undefined || madeOf !== this.madeOf) {
      this.madeOf = madeOf;
      this.answers = new Map([...Object.entries(saved).map(([folder, yes]) => [folder, yes !== false] as const), ...folders.map((folder) => [real(folder), true] as const)]);
      this.decided.clear();
    }
    return this.answers;
  }

  /**
   * Keeps where the `.git` of the repository in `root` leads when nothing there says that it was made for that folder, null
   * when git did not say where it is (`why`: its words), and undefined for the folder's own. Asked on each walk.
   */
  belongs(root: string, leadsTo: LeadsTo | null | undefined, why = ''): void {
    const at = real(root);
    // No answer does not take a place away that the user said nothing about.
    if (leadsTo === null && this.left(at)) return;
    for (const name of [root, at]) if (leadsTo === null) unanswered.set(name, why); else unanswered.delete(name);
    if (JSON.stringify(this.strangers.get(at)) === JSON.stringify(leadsTo)) return;
    if (leadsTo === undefined) this.strangers.delete(at); else this.strangers.set(at, leadsTo);
    this.forget();
  }

  /** The places that a yes for `root`, a real path, is for: exactly those that the question names. */
  private placesText(root: string, { gitDir, commonDir, links }: LeadsTo): string {
    const places = [...new Set([gitDir, commonDir, ...links])].filter((place) => !samePath(place, `${root}/.git`)).sort();
    return places.length === 1 ? places[0]! : JSON.stringify(places);
  }

  /** Whether only a yes for `root` itself, a real path, and for the places that its `.git` leads to counts, and there is none. */
  private stranger(root: string): boolean {
    const leadsTo = this.strangers.get(root);
    return leadsTo !== undefined && (leadsTo === null || this.saved()[root] !== this.placesText(root, leadsTo));
  }

  /** Whether the `.git` in `root`, a real path, leads to a place that the user has not said yes for. */
  private left(root: string): boolean {
    const leadsTo = this.strangers.get(root);
    return Boolean(leadsTo && !leadsTo.bare) && this.stranger(root);
  }

  /** The places that the `.git` in `root` leads to, for a question. */
  private placeText(root: string, { gitDir, commonDir, links }: LeadsTo): string {
    const own = `${real(root)}/.git`;
    const place = samePath(commonDir, own) ? []
      : [samePath(gitDir, commonDir) || samePath(gitDir, own) ? exactly(commonDir) : vscode.l10n.t('{0} of the repository {1}', exactly(gitDir), exactly(commonDir))];
    return [...place, ...links.map(exactly)].join(', ');
  }

  /** What a question says about a git directory that does not say that it was made for the folder. */
  private strangerText(root: string, leadsTo: LeadsTo): string {
    return vscode.l10n.t('Its .git leads to {0}, and nothing there says that it belongs to this folder. A commit here can change the branches of another repository.', this.placeText(root, leadsTo));
  }

  /** Where the `.git` in `root` leads, when the user has not said yes for that place. */
  private openPlace(root: string): LeadsTo | undefined {
    return this.stranger(real(root)) ? this.strangers.get(real(root)) ?? undefined : undefined;
  }

  /** Whether to ask about `root` now: once in a window, and again when its `.git` leads to another place. */
  private asksFirst(root: string): boolean {
    const leadsTo = this.openPlace(root);
    const key = leadsTo ? `${root}\n${this.placesText(real(root), leadsTo)}` : root;
    if (this.offered.has(key)) return false;
    this.offered.add(key);
    return true;
  }

  /** Forgets the decisions: the answers, or the repositories on the disk, changed. */
  private forget(): void {
    this.answers = undefined;
  }

  /** The repositories of the window as a walk found them. The order does not count. */
  found(repositories: readonly DiscoveredRepository[]): void {
    this.stores.clear();
    for (const { root, commonDir } of repositories) this.stores.set(real(root), real(commonDir));
    this.forget();
  }

  /** Before a repository is added by hand: asks when it is not trusted yet. False on Cancel. */
  async askToAdd(repository: DiscoveredRepository): Promise<boolean> {
    this.forget();
    if (!vscode.workspace.isTrusted || this.trusts(repository.root)) return true;
    // It is added, and the question comes when git says where it is.
    if (unanswered.has(repository.root)) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0}.', unansweredText(repository.root)));
      return true;
    }
    const leadsTo = this.openPlace(repository.root);
    const trust = vscode.l10n.t('Trust Repository');
    const readOnly = vscode.l10n.t('Add as Read-Only');
    const picked = await askEither(undefined, {
      repository: null,
      message: vscode.l10n.t('Do you trust the repository {0}?', exactly(repository.root)),
      detail: [
        // One with an earlier no can be in a folder that was opened since.
        ...((vscode.workspace.workspaceFolders ?? []).some(({ uri }) => uri.scheme === 'file' && isWithin(real(uri.fsPath), real(repository.root))) ? [] : [vscode.l10n.t('It is outside the folders of this workspace.')]),
        ...(leadsTo ? [this.strangerText(repository.root, leadsTo)] : []),
        this.onlyTrusted
          ? vscode.l10n.t('Its git configuration and its hooks can start programs on this computer, and on Windows git can open paths on other computers that it names. GongJuBao does not read it until you trust it.')
          : vscode.l10n.t('Its git configuration and its hooks can start programs on this computer. When you do not trust it, GongJuBao shows its history and its changes, starts none of these programs and does not change it.'),
        vscode.l10n.t('The answer is for this folder and everything in it, and GongJuBao remembers it.'),
      ].join('\n\n'),
      buttons: this.onlyTrusted ? [trust] : [trust, readOnly],
    });
    if (picked === undefined) return false;
    await this.answer(repository, picked === trust, leadsTo ?? null);
    return true;
  }

  /** Says once in a window that `repository` is read-only, and offers to trust it. Nothing after an answer. */
  async offer(repository: DiscoveredRepository): Promise<void> {
    // Git said nothing about it, so there is nothing true to ask.
    if (this.strangers.get(real(repository.root)) === null) return;
    if (!vscode.workspace.isTrusted || this.trusts(repository.root) || !this.asksFirst(repository.root)) return;
    const leadsTo = this.openPlace(repository.root);
    if (this.saved()[real(repository.root)] === false) return;
    const trust = vscode.l10n.t('Trust Repository');
    const keep = vscode.l10n.t('Keep Read-Only');
    const picked = await safeWindow.showWarningMessage(leadsTo
      ? `${vscode.l10n.t('GongJuBao shows the repository {0} and does not change it.', exactly(repository.root))} ${this.strangerText(repository.root, leadsTo)}`
      : vscode.l10n.t('GongJuBao shows the repository {0} and does not change it. It is outside the folders of this workspace, and its git configuration and its hooks can start programs on this computer. The answer is for this folder and everything in it, and GongJuBao remembers it.', exactly(repository.root)), trust, keep);
    if (picked !== undefined) await this.answer(repository, picked === trust, leadsTo ?? null);
  }

  /**
   * One question for all of `repositories` whose `.git` leads to another place, when there are several: a tool can make a
   * workspace of many such projects. Returns the others, to ask about one by one.
   */
  offerTogether(repositories: readonly DiscoveredRepository[]): DiscoveredRepository[] {
    const open = vscode.workspace.isTrusted ? repositories.filter(({ root }) => this.openPlace(root) && this.saved()[real(root)] !== false) : [];
    if (open.length < 2) return [...repositories];
    const now = open.filter(({ root }) => this.asksFirst(root)).map(({ root }) => ({ root, leadsTo: this.openPlace(root)! }));
    if (now.length > 0) void this.askTogether(now);
    return repositories.filter((repository) => !open.includes(repository));
  }

  private async askTogether(all: readonly { readonly root: string; readonly leadsTo: LeadsTo }[]): Promise<void> {
    const review = vscode.l10n.t('Trust Repositories…');
    const keep = this.onlyTrusted ? vscode.l10n.t('Cancel') : vscode.l10n.t('Keep Read-Only');
    const picked = await safeWindow.showWarningMessage(this.onlyTrusted
      ? vscode.l10n.t('GongJuBao does not run git in {0} repositories of this workspace. The .git of each leads to another place, and nothing there says that it belongs to the folder.', all.length)
      : vscode.l10n.t('GongJuBao shows {0} repositories of this workspace and does not change them. The .git of each leads to another place, and nothing there says that it belongs to the folder.', all.length), review, keep);
    // On Windows, Cancel is no answer to keep.
    if (picked === keep && !this.onlyTrusted) await this.keep(Object.fromEntries(all.map(({ root }) => [real(root), false])));
    if (picked !== review) return;
    const trust = vscode.l10n.t('Trust Repositories');
    // Each name must be on the screen before its yes, so a very long list is more than one question.
    for (let rest = [...all]; rest.length > 0;) {
      const list: string[] = [];
      let size = 0;
      for (const { root, leadsTo } of rest.slice(0, TOGETHER_MAX)) {
        const line = `${exactly(root)} → ${this.placeText(root, leadsTo)}`;
        if (list.length > 0 && size + line.length > TOGETHER_CHARACTERS_MAX) break;
        list.push(line);
        size += line.length;
      }
      const answer = await askEither(undefined, {
        repository: null,
        message: vscode.l10n.t('Do you trust these {0} repositories?', list.length),
        list,
        detail: vscode.l10n.t('The .git of each leads to the place beside it, and nothing there says that it belongs to the folder. A commit can change the branches of another repository. The git configuration and the hooks there can start programs on this computer. GongJuBao remembers the answer.'),
        buttons: [trust],
      });
      if (answer !== trust) return;
      await this.keep(Object.fromEntries(rest.splice(0, list.length).map(({ root, leadsTo }) => [real(root), this.placesText(real(root), leadsTo)])));
    }
  }

  /**
   * Says once in a window that `repository` is not read (`onlyTrusted`), and offers to trust it. Cancel is no answer to keep.
   * `remove`: for one that the user added, which has no row to remove it from.
   */
  async offerWithheld(repository: DiscoveredRepository, remove?: () => Promise<void>): Promise<void> {
    // One question for the whole workspace while that is not trusted.
    if (!this.asksFirst(vscode.workspace.isTrusted ? repository.root : '')) return;
    const leadsTo = this.openPlace(repository.root);
    const trust = vscode.workspace.isTrusted ? vscode.l10n.t('Trust Repository') : vscode.l10n.t('Manage Workspace Trust');
    const removal = vscode.l10n.t('Remove Repository');
    const picked = await safeWindow.showWarningMessage([withheldText([repository.root]), ...(leadsTo ? [this.strangerText(repository.root, leadsTo)] : [])].join(' '), trust, ...(remove ? [removal] : []), vscode.l10n.t('Cancel'));
    if (picked === removal) await remove?.();
    if (picked !== trust) return;
    // The workspace can have been trusted while the message was open, and that is no answer for a folder outside it.
    if (trust === vscode.l10n.t('Trust Repository')) await this.answer(repository, true, leadsTo ?? null);
    else await vscode.commands.executeCommand('workbench.trust.manage');
  }

  /** Keeps the user's answer for `repository`; a yes with the places that the question named. */
  private answer(repository: DiscoveredRepository, yes: boolean, leadsTo: LeadsTo | null = this.openPlace(repository.root) ?? null): Promise<void> {
    const at = real(repository.root);
    return this.keep({ [at]: yes && (leadsTo ? this.placesText(at, leadsTo) : true) });
  }

  private async keep(answers: Answers): Promise<void> {
    // VS Code can lose a value that is saved beside another one: it sends the state of the other save back.
    for (let tries = 0; tries < 3; tries++) {
      await this.state.update(answersKey(), { ...this.saved(), ...answers });
      if (Object.entries(answers).every(([root, answer]) => this.saved()[root] === answer)) break;
    }
    this.forget();
    if (Object.values(answers).some((answer) => answer !== false)) this.trusted.fire();
  }

  private saved(): Answers {
    return this.state.get<Answers>(answersKey(), {});
  }
}

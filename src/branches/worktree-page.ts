/**
 * REQ-BRN-064's page: Create Worktree, sparse by folder, with the nested repositories.
 *
 * The page holds the form and sends it whole on every change; the host builds the commands from it
 * (`createPlan`, the same plan `runCreate` runs, so what the page shows is what Create runs), checks the
 * branch and the path, and runs Create with one progress row per repository. Nothing is rolled back: the
 * result offers Remove This Worktree… (Delete Worktree's own confirmation) and Open in New Window.
 * Mockup: docs/design/mockups/worktree-create.html, frames (b) and (c).
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { samePath } from '../core/repository/discovery';
import { createNonce, scriptPayload, webviewDocument, inlineScript } from '../core/log/csp';
import {
  browsedPath, createdNote, createPlan, createTally, defaultPath, folderTree, formOf, isFromWorktreePage, outcomeNote, pageCommands, resultTally, shown,
  type BranchSource, type CreateForm, type FolderNode, type NestedSource, type PageState, type PlannedCommand,
} from '../core/branches/worktree-create';
import { localise } from '../l10n';
import type { Repository, RepositoryManager } from '../repository/manager';
import { gitVersionAt, nonCone, readAddresses, readSources, runChange, runCreate, sparseState, workLeaving, type AskAddress, type CreateOutcome } from './worktree-create';
import { added, changePlan, changeTally, unchanged, type ChangeForm } from '../core/branches/sparse-change';
import { coneFolders, pasted, retryCommands, shownWords, sparseUnavailable, withAddresses } from '../core/branches/worktree-create';
import { message, type Message } from '../core/l10n/message';
import { withoutEndSlashes } from '../core/workspace/paths';
import { visibleOnOneLine } from '../core/review/view';
import { copyCommands } from '../notify/copy-command';
import { safeWindow } from '../notify/messages';
import type { Asking } from '../core/question';
import { askEither, changedMeanwhile, onOneLine, PanelQuestions, titled } from '../notify/question';
import { headNow, unchanged as isSame } from '../commit/files-now';
import { pageFile } from '../page-files';

/** One repository's row while Create runs and after it (mockup (c)). */
export interface ProgressRow {
  readonly name: string;
  readonly badge: string;
  readonly state: 'done' | 'run' | 'wait' | 'fail';
  /** The state in words, then what was done or git's reason. */
  readonly words: string;
  readonly text: string;
}

const said = (reason: Message | string = ''): string => (typeof reason === 'string' ? reason : localise(reason));

/** After a failure: the commands to run again, when git ran for them. */
function nextStep(plan: readonly PlannedCommand[], done: readonly CreateOutcome[], root: string): string {
  const again = retryCommands(plan, done).map((each) => shown({ ...each, note: message('') }, root));
  return again.length === 0 ? vscode.l10n.t('Nothing was rolled back.') : vscode.l10n.t('Nothing was rolled back. Fix the cause and run `{0}`.', again.join('`, `'));
}

export interface WorktreePageView {
  readonly tally: string;
  readonly commands: readonly { comment: string; words: readonly string[] }[];
  /** Why Create is off: no branch, a bad name, a path that exists. Empty when it may run. */
  readonly problem: string;
}

export class WorktreePage {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: { warn(text: string): void },
    private readonly repositories: RepositoryManager,
    /** The repositories inside the main checkout, found on disk (`BranchManagement.nestedIn`, deletenest's walk). */
    private readonly nestedIn: (root: string) => Promise<{ path: string; kind: 'submodule' | 'plain' }[]>,
    /** The Git console at a failed command's entry (the row's Show Git Console). */
    private readonly revealFailure: (args: readonly string[]) => void,
    /** Delete Worktree, its question over this page. */
    private readonly remove: (repository: Repository, worktree: { path: string; branch: string | null }, page: Asking) => Promise<void>,
  ) {}

  /** The question before git clones a submodule whose address only the commit names. */
  private asksIn(questions: Asking, root: string): AskAddress {
    return async (path, address) => {
      const clone = vscode.l10n.t('Clone');
      return await askEither(questions, {
        repository: { git: this.repositories.git, root }, sign: 'question', buttons: [clone],
        message: vscode.l10n.t('Clone the submodule {0}?', visibleOnOneLine(path)),
        detail: [vscode.l10n.t('Your git configuration has no address for it. The commit names this address:'), address,
          vscode.l10n.t('Cancel leaves the submodule out. The rest of the worktree is not changed.')].join('\n\n'),
      }) === clone;
    };
  }

  /** The folders two levels deep that HEAD tracks (in `at`, the main checkout by default), and the nested repositories. */
  private async shape(repository: Repository, at = repository.root): Promise<{ tree: FolderNode[]; nested: NestedSource[]; folders: string[] }> {
    const listed = await this.repositories.git.textOrNull(['ls-tree', '-r', '-d', '-z', '--name-only', 'HEAD'], { cwd: at }) ?? '';
    // ponytail: every tree of HEAD is listed and the deeper ones dropped; a repository with very many folders reads
    // them all once per page. `ls-tree` per top-level folder if that ever shows.
    const folders = listed.split('\0').filter((path) => path !== '' && path.split('/').length <= 2);
    const nested = (await this.nestedIn(repository.root)).sort((a, b) => a.path.localeCompare(b.path))
      .map((each) => ({ ...each, root: join(repository.root, each.path), keep: true }));
    return { tree: folderTree(folders, nested), nested, folders };
  }

  /**
   * REQ-BRN-069: Change Sparse Folders… on a linked worktree. The same page, without
   * the branch and path: the folder tree ticked as the worktree's cone set is now (every folder for a full checkout),
   * the nested repositories there already locked on, and Apply running `sparse-checkout add` or `set` and adding the
   * nested repositories checked. Apply is refused, naming the files, while a folder leaving the disk holds work.
   * Resolves when the tab closes; a test seam besides.
   */
  async change(repository: Repository, worktree: { path: string; branch: string | null }): Promise<void> {
    const git = this.repositories.git;
    const t = vscode.l10n.t;
    const path = withoutEndSlashes(worktree.path);
    if (samePath(path, repository.root)) {
      void safeWindow.showInformationMessage(t('The main checkout stays full: Change Sparse Folders… is for a linked worktree.'));
      return;
    }
    if (await nonCone(git, path)) {
      void safeWindow.showInformationMessage(t('This worktree\'s sparse patterns are not in cone mode: Change Sparse Folders… changes cone-mode folders only. Use git sparse-checkout to change them.'));
      return;
    }
    const { sparse, listed } = await sparseState(git, path);
    const off = sparseUnavailable(await gitVersionAt(git, repository.root));
    const { tree, nested, folders: tracked } = await this.shape(repository, path);
    const nestedPaths = new Set(nested.map((each) => each.path));
    const present = nested.filter((each) => existsSync(join(path, each.path, '.git'))).map((each) => each.path);
    const shownFolders = new Set(tracked);
    const before = listed.filter((folder) => !nestedPaths.has(folder));
    // Set by hand deeper than the tree's two levels: kept as they are, never dropped by an Apply.
    const carried = before.filter((folder) => !shownFolders.has(folder));
    const name = path.split('/').at(-1) ?? path;
    let state: PageState = {
      existing: true, branch: worktree.branch ?? '', newBranch: '', from: '', path, sparse: true,
      checked: sparse ? before.filter((folder) => shownFolders.has(folder)) : tree.filter((node) => node.nested === undefined && shownFolders.has(node.path)).map((node) => node.path),
      unkept: nested.filter((each) => !present.includes(each.path)).map((each) => each.path),
    };
    const formOf_ = (): ChangeForm => ({
      root: repository.root, path, branch: worktree.branch ?? '', sparse, before,
      folders: [...new Set([...coneFolders(new Set(state.checked.filter((folder) => shownFolders.has(folder)))), ...carried])].sort(),
      nested: nested.map((each) => ({ ...each, keep: present.includes(each.path) || !state.unkept.includes(each.path) })),
      present,
    });
    const problemOf = async (form: ChangeForm): Promise<string> => {
      if (off) return localise(off);
      if (form.folders.length === 0) return t('Check a folder.');
      if (unchanged(form)) return t('Nothing to change.');
      const work = await workLeaving(git, form);
      if (work.length === 0) return '';
      const named = work.length > 8 ? [...work.slice(0, 8), t('and {0} more', work.length - 8)] : work;
      return t('Apply would take files with work in them off the disk: {0}. Commit, move or delete them, or keep their folders checked.', named.join(', '));
    };
    const addresses = await readAddresses(git, nested, path);
    const commandsOf = (form: ChangeForm, sources: ReadonlyMap<string, BranchSource> = new Map()) => {
      const plan = withAddresses(changePlan(form, sources), addresses);
      return [
        ...plan.map((command, index) => ({ comment: localise(message('{0}. {1}', index + 1, command.note)), words: shownWords(command, repository.root) })),
        ...(carried.length > 0 ? [{ comment: localise(message('Kept in the set as they are, deeper than the tree shows: {0}', carried)), words: [] }] : []),
        ...(form.branch === '' && nested.some((each) => !present.includes(each.path))
          ? [{ comment: t('The worktree is detached: no nested repository is added.'), words: [] }] : []),
        ...(plan.length === 0 ? [{ comment: t('Nothing to change.'), words: [] }] : []),
      ];
    };
    const view = async (): Promise<WorktreePageView> => {
      const form = formOf_();
      return { tally: localise(changeTally(form)), commands: commandsOf(form), problem: await problemOf(form) };
    };
    const labels = {
      title: t('Change the sparse folders of {0}', name),
      lead: off ? localise(off) : sparse
        ? t('The folders checked are in this worktree. Check one to add it, uncheck one to take it off the disk; a nested repository checked is added as Create adds it.')
        : t('This worktree has everything checked out. Apply makes it sparse: only the checked folders and the top-level files stay.'),
      treeLabel: t('Folders in the worktree'),
      treeNote: t('Files at the top level of {0} always stay (git’s cone mode). Checking a folder takes everything under it. Two levels are shown.', name),
      submodule: t('submodule'), nestedRepository: t('nested repository'),
      submoduleWhat: t('added when checked: cloned from its URL'), nestedWhat: t('added when checked: a worktree of its own'),
      present: t('in the worktree; Delete Worktree… removes it'),
      unchecked: t('unchecked: not added'), everything: t('— and everything under it'), neededFor: t('— needed for {0}'),
      legendOn: t('checked: the folder and all below'), legendPart: t('some below'), legendImplied: t('on the way to a checked repository'), legendOff: t('left out'),
      commandsHeading: t('What Apply runs'), commandsNote: t('follows the form; nothing runs before Apply'),
      configNote: sparse ? '' : t('Apply also writes extensions.worktreeConfig to the shared .git/config of {0}, and this worktree’s own core.sparseCheckout; the main checkout stays full.', repository.root.split('/').at(-1) ?? repository.root),
      copy: t('Copy'), cancelTitle: t('Cancel (Escape)'), createTitle: t('Apply (Ctrl+Enter)'), console: t('Show Git Console'),
    };

    await new Promise<void>((resolve) => {
      const scriptNonce = createNonce();
      const nonce = createNonce();
      let phase: 'form' | 'running' | 'done' = 'form';
      let stop = false;
      let asks = 0;
      let finished: readonly CreateOutcome[] = [];
      const panel = vscode.window.createWebviewPanel('gongjubao.sparsePage', labels.title, vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')] });
      panel.onDidDispose(() => {
        stop = true;
        resolve();
      });
      const post = (payload: unknown) => void panel.webview.postMessage(payload);
      const questions = new PanelQuestions(panel, nonce);
      const apply = async () => {
        const form = formOf_();
        if (phase !== 'form' || (await problemOf(form)) !== '') return;
        if (!sparse) {
          const make = t('Make Sparse');
          const asked = await headNow(git, path);
          const answer = await askEither(questions, {
            repository: { git, root: path },
            ...titled(t('Make {0} a sparse checkout?', onOneLine(path)), t('Everything outside the checked folders and the top-level files leaves the disk.')), buttons: [make],
          });
          const moved = answer === make && !isSame(asked, await headNow(git, path));
          if (moved) changedMeanwhile(make);
          // Checked again: the files may have changed while the question was open.
          if (answer !== make || moved || (await problemOf(formOf_())) !== '') {
            post({ kind: 'view', view: await view() });
            return;
          }
        }
        phase = 'running';
        const owners = [{ key: undefined as string | undefined, name, badge: '' },
          ...added(form).map((each) => ({ key: each.path, name: each.path, badge: each.kind === 'submodule' ? labels.submodule : labels.nestedRepository }))];
        const rowsOf = (plan: readonly PlannedCommand[], outcomes: readonly CreateOutcome[], running: number | null): ProgressRow[] => owners.map((owner) => {
          const steps = plan.map((command, index) => ({ command, index })).filter(({ command }) => command.nested === owner.key);
          const failed = steps.map(({ index }) => outcomes[index]).find((outcome) => outcome && !outcome.ok);
          if (failed?.declined) return { ...owner, state: 'wait', words: t('Not cloned'), text: said(failed.reason) };
          if (failed) return { ...owner, state: 'fail', words: t('Failed'), text: said(failed.reason) };
          const last = steps.at(-1);
          if (last && outcomes[last.index]?.ok) return { ...owner, state: 'done', words: t('Done'), text: localise(last.command.note) };
          if (running !== null && steps.some(({ index }) => index === running)) return { ...owner, state: 'run', words: t('Running'), text: localise(last?.command.note ?? message('')) };
          return { ...owner, state: 'wait', words: running === null ? t('Not run') : t('Waiting'), text: '' };
        });
        const heading = t('Changing the sparse folders of {0}', name);
        const outcome = await runChange(git, form, (plan, done, running) => {
          const rows = rowsOf(plan, done, running);
          if (running !== null) {
            post({ kind: 'progress', result: { rows, finished: false, heading, banner: [], made: false, tally: t('Applying… step {0} of {1}', running + 1, plan.length) } });
            return;
          }
          finished = done;
          const failed = done.filter((outcome) => !outcome.ok && !outcome.declined);
          const banner = failed.length > 0
            ? [t('Not every step ran: {0}', said(failed[0]?.reason)), nextStep(plan, done, repository.root)]
            : done.length < plan.length ? [t('Stopped after the running step; what was done is kept.')] : [];
          post({ kind: 'progress', result: { rows, finished: true, heading: t('The sparse folders of {0}', name), banner, made: false, tally: failed.length > 0 ? localise(message('Applied, with {0} {0,choice,1#failure|2#failures}', failed.length)) : t('Applied') } });
        }, () => stop, this.asksIn(questions, repository.root));
        if ('refused' in outcome) {
          // The files changed since the last check: back to the form, which says which.
          phase = 'form';
          post({ kind: 'view', view: await view() });
          return;
        }
        phase = 'done';
        void this.repositories.rescan();
      };

      panel.webview.onDidReceiveMessage(async (raw: unknown) => {
        if (questions.takes(raw)) return;
        if (!isFromWorktreePage(raw) || raw.nonce !== nonce) {
          this.output.warn('Sparse folders page: refused a message this page did not send.');
          return;
        }
        try {
          switch (raw.kind) {
            case 'state': {
              if (phase !== 'form') return;
              state = { ...state, checked: raw.state.checked, unkept: raw.state.unkept };
              const asked = ++asks;
              const next = await view();
              if (asked === asks) post({ kind: 'view', view: next });
              return;
            }
            case 'copy':
              await copyCommands(...withAddresses(changePlan(formOf_()), addresses).map((command) => pasted(command, repository.root)));
              return;
            case 'create':
              await apply();
              return;
            case 'cancel':
              if (phase === 'running') stop = true;
              else panel.dispose();
              return;
            case 'console': {
              const failed = finished.find((outcome) => !outcome.ok && (outcome.nested ?? name) === raw.name);
              if (failed) this.revealFailure(failed.args);
              else await vscode.commands.executeCommand('gongjubao.showConsole');
              return;
            }
            default:
              return;
          }
        } catch (error) {
          this.output.warn(`Sparse folders page: ${String(error)}`);
        }
      });

      void view().then((first) => {
        const file = (page: string) => pageFile(this.context.extensionUri, page);
        panel.webview.html = webviewDocument({ cspSource: panel.webview.cspSource, nonce: scriptNonce, title: labels.title, style: file('worktree-page.css'), viewport: true },
          `<script type="application/json" id="worktree-data">${scriptPayload({ nonce, labels, tree, branches: [], state, view: first, root: repository.root, mode: 'change', locked: present })}</script>
${inlineScript(scriptNonce, file('worktree-page.js'))}`);
      });
    });
  }

  /** Resolves when the tab closes. A test seam besides: tier 3 drives it (E2E-BRN-064). */
  async open(repository: Repository, branch?: string): Promise<void> {
    const git = this.repositories.git;
    const { tree, nested } = await this.shape(repository);
    const branches = ((await git.textOrNull(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { cwd: repository.root })) ?? '')
      .split('\n').filter(Boolean);
    const current = repository.state.branch ?? branches[0] ?? 'HEAD';
    const existing = branch !== undefined && branches.includes(branch);
    const name = repository.root.split('/').at(-1) ?? repository.root;
    let state: PageState = {
      existing, branch: existing ? branch : current, newBranch: existing ? '' : (branch ?? ''), from: current,
      path: existing ? defaultPath(repository.root, branch) : '', sparse: true, checked: [], unkept: [],
    };
    const off = sparseUnavailable(await gitVersionAt(git, repository.root));
    if (off) state = { ...state, sparse: false };
    const t = vscode.l10n.t;
    const labels = {
      title: t('Create a worktree of {0}', name),
      lead: t('A new folder with its own branch. Nested repositories come along in full at the same branch; uncheck one to leave it out.'),
      branch: t('Branch'), existing: t('Existing'), new: t('New'), from: t('from'), newHint: t('nested repositories: their own branch of this name, else origin/<branch>, else new from their HEAD'),
      path: t('Path'), browse: t('Browse…'), browseTitle: t('Choose the folder the worktree goes in'), pathHint: t('Default: beside {0}, named {0}-<branch>. The folder must not exist yet.', name),
      checkout: t('Check out'), sparse: t('Only the folders checked below'), sparseHint: off ? localise(off) : t('(sparse, cone mode)'), sparseOff: off ? 'true' : '',
      full: t('Full checkout'), fullHint: t('— everything; no sparse step. Nested repositories as checked.'),
      treeLabel: t('Folders to check out'),
      treeNote: t('Files at the top level of {0} always come along (git’s cone mode). Checking a folder takes everything under it. Two levels are shown.', name),
      submodule: t('submodule'), nestedRepository: t('nested repository'),
      submoduleWhat: t('always full; cloned from its URL'), nestedWhat: t('always full; a worktree of its own'),
      unchecked: t('unchecked: not created in the new worktree'), everything: t('— and everything under it'), neededFor: t('— needed for {0}'),
      legendOn: t('checked: the folder and all below'), legendPart: t('some below'), legendImplied: t('on the way to a checked repository'), legendOff: t('left out'),
      commandsHeading: t('What Create runs'), commandsNote: t('follows the form; nothing runs before Create'),
      configNote: t('Create also writes to the shared .git/config of {0}: extensions.worktreeConfig for a sparse checkout, and submodule.<name>.active and .url for a submodule its main checkout has not set up, after you accept its address.', name),
      copy: t('Copy'), cancelTitle: t('Cancel (Escape)'), createTitle: t('Create (Ctrl+Enter)'),
      remove: t('Remove This Worktree…'), openNew: t('Open in New Window'), console: t('Show Git Console'),
    };

    const sources = new Map(await readSources(git, formOf(state, repository.root, tree, nested)));
    let sourcesFor = formOf(state, repository.root, tree, nested).branch;
    // Read again only when something that an address depends on changes. A view and a copy at the same time share the read.
    let addresses: { of: string; map: ReturnType<typeof readAddresses> } | undefined;
    const addressesFor = ({ from, branch, path }: CreateForm) => {
      const next = { rev: from ?? branch, branch, path };
      const of = [next.rev, branch, path].join('\n');
      if (addresses?.of !== of) addresses = { of, map: readAddresses(git, nested, repository.root, next) };
      return addresses.map;
    };
    const problemOf = async (form: CreateForm): Promise<string> => {
      if (form.branch === '') return t('Name the branch.');
      if (!state.existing && (await git.textOrNull(['check-ref-format', '--branch', form.branch], { cwd: repository.root })) === null) {
        return t('{0} is not a valid branch name.', form.branch);
      }
      if (!state.existing && branches.includes(form.branch)) return t('A branch {0} exists already: choose Existing.', form.branch);
      if (form.path === '') return t('Give the path.');
      if (existsSync(form.path)) return t('{0} exists already.', form.path);
      if (form.folders !== null && off) return localise(off);
      if (form.folders !== null && form.folders.length === 0) return t('Check a folder, or choose Full checkout.');
      return '';
    };
    const view = async (): Promise<WorktreePageView> => {
      const form = formOf(state, repository.root, tree, nested);
      // The nested repositories' refs are read again only when the branch changes, not on every keystroke elsewhere.
      if (form.branch !== sourcesFor) {
        for (const [path, source] of await readSources(git, form)) sources.set(path, source);
        sourcesFor = form.branch;
      }
      const addresses = await addressesFor(form);
      return {
        tally: localise(createTally(form)),
        commands: pageCommands(withAddresses(createPlan(form, sources), addresses), form).map((line) => ({ comment: localise(line.comment), words: line.words })),
        problem: await problemOf(form),
      };
    };

    await new Promise<void>((resolve) => {
      const scriptNonce = createNonce();
      const nonce = createNonce();
      let phase: 'form' | 'running' | 'done' = 'form';
      let stop = false;
      let asks = 0;
      let turn: Promise<WorktreePageView | undefined> = Promise.resolve(undefined);
      let made: CreateForm | null = null;
      let finished: readonly CreateOutcome[] = [];
      const panel = vscode.window.createWebviewPanel('gongjubao.worktreePage', labels.title, vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')] });
      panel.onDidDispose(() => {
        stop = true;
        resolve();
      });
      const post = (message: unknown) => void panel.webview.postMessage(message);
      const questions = new PanelQuestions(panel, nonce);

      const rowsOf = (form: CreateForm, plan: readonly PlannedCommand[], outcomes: readonly CreateOutcome[], running: number | null): ProgressRow[] => {
        const kept = form.nested.filter((each) => each.keep);
        const owners = [{ key: undefined as string | undefined, name, badge: '' },
          ...kept.map((each) => ({ key: each.path, name: each.path, badge: each.kind === 'submodule' ? labels.submodule : labels.nestedRepository }))];
        return owners.map((owner) => {
          const steps = plan.map((command, index) => ({ command, index })).filter(({ command }) => command.nested === owner.key);
          const failed = steps.map(({ index }) => outcomes[index]).find((outcome) => outcome && !outcome.ok);
          const last = steps.at(-1);
          const note = localise(last?.command.note ?? { message: '', args: [] });
          if (failed?.declined) return { ...owner, state: 'wait', words: t('Not cloned'), text: said(failed.reason) };
          if (failed) return { ...owner, state: 'fail', words: t('Failed'), text: said(failed.reason) };
          const done = last ? outcomes[last.index] : undefined;
          if (done?.ok) {
            // What it got, not what the plan said it would do.
            const submodule = form.nested.find((each) => each.path === owner.key)?.kind === 'submodule';
            const text = owner.key === undefined ? createdNote(form) : outcomeNote(form.branch, submodule ? 'submodule' : done.source ?? 'new', done.head ?? '?');
            return { ...owner, state: 'done', words: t('Done'), text: localise(text) };
          }
          if (running !== null && steps.some(({ index }) => index === running)) return { ...owner, state: 'run', words: t('Running'), text: note };
          return { ...owner, state: 'wait', words: running === null ? t('Not run') : t('Waiting'), text: '' };
        });
      };

      const create = async () => {
        const form = formOf(state, repository.root, tree, nested);
        if (phase !== 'form' || (await problemOf(form)) !== '') return;
        phase = 'running';
        const heading = t('Creating a worktree of {0} at {1}', name, form.path);
        const outcomes = await runCreate(git, form, (plan, done, running) => {
          const rows = rowsOf(form, plan, done, running);
          if (running !== null) {
            post({ kind: 'progress', result: { rows, finished: false, heading, banner: [], made: false, tally: t('Creating… step {0} of {1}', running + 1, plan.length) } });
            return;
          }
          finished = done;
          const failed = done.filter((outcome) => !outcome.ok && !outcome.declined);
          const main = done[0]?.ok === true;
          made = main ? form : null;
          const banner = !main
            ? [t('The worktree was not created: {0}', said(failed[0]?.reason) || t('stopped')), t('Nothing was made.')]
            : failed.length > 0
              ? [t('The worktree is at {0}, but {1} could not be set up.', form.path, failed.map((each) => each.nested ?? name).join(', ')),
                nextStep(plan, done, repository.root)]
              : done.length < plan.length ? [t('Stopped after the running step; what was made is kept.')] : [];
          const tally = localise(resultTally(failed.length, main));
          post({ kind: 'progress', result: { rows, finished: true, heading: main ? t('A worktree of {0} at {1}', name, form.path) : heading, banner, made: main, tally } });
        }, () => stop, this.asksIn(questions, repository.root));
        phase = 'done';
        void outcomes;
        void this.repositories.rescan();
      };

      panel.webview.onDidReceiveMessage(async (raw: unknown) => {
        if (questions.takes(raw)) return;
        if (!isFromWorktreePage(raw) || raw.nonce !== nonce) {
          this.output.warn('Worktree page: refused a message this page did not send.');
          return;
        }
        try {
          switch (raw.kind) {
            case 'state': {
              if (phase !== 'form') return;
              state = raw.state;
              // Each view reads git, and a person types faster than that: one at a time, and only the latest is read and sent.
              const asked = ++asks;
              turn = turn.catch(() => undefined).then(() => (asked === asks ? view() : undefined));
              const next = await turn;
              if (next && asked === asks) post({ kind: 'view', view: next });
              return;
            }
            case 'copy': {
              const form = formOf(state, repository.root, tree, nested);
              await copyCommands(...withAddresses(createPlan(form, sources), await addressesFor(form)).map((command) => pasted(command, repository.root)));
              return;
            }
            case 'create':
              await create();
              return;
            case 'cancel':
              if (phase === 'running') stop = true;
              else panel.dispose();
              return;
            case 'remove':
              if (phase === 'done' && made) {
                await this.remove(repository, { path: made.path, branch: made.branch }, questions);
                if (!existsSync(made.path)) panel.dispose();
              }
              return;
            case 'browse': {
              if (phase !== 'form') return;
              const picked = await vscode.window.showOpenDialog({
                canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title: labels.browseTitle,
                defaultUri: vscode.Uri.file(dirname(formOf(state, repository.root, tree, nested).path || repository.root)),
              });
              if (picked?.[0] && phase === 'form') post({ kind: 'path', base: browsedPath(picked[0].fsPath, repository.root, '') });
              return;
            }
            case 'console': {
              // The row's own failure, not the console's end, where later commands are by now.
              const failed = finished.find((outcome) => !outcome.ok && (outcome.nested ?? name) === raw.name);
              if (failed) this.revealFailure(failed.args);
              else await vscode.commands.executeCommand('gongjubao.showConsole');
              return;
            }
            case 'open':
              if (phase === 'done' && made) await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(made.path), { forceNewWindow: true });
              return;
          }
        } catch (error) {
          this.output.warn(`Worktree page: ${String(error)}`);
        }
      });

      void view().then((first) => {
        const file = (name: string) => pageFile(this.context.extensionUri, name);
        panel.webview.html = webviewDocument({ cspSource: panel.webview.cspSource, nonce: scriptNonce, title: labels.title, style: file('worktree-page.css'), viewport: true },
          `<script type="application/json" id="worktree-data">${scriptPayload({ nonce, labels, tree, branches, state, view: first, root: repository.root })}</script>
${inlineScript(scriptNonce, file('worktree-page.js'))}`);
      });
    });
  }
}

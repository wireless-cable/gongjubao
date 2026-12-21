import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, waitFor } from '../support/harness';

interface Row { label: string; root: string; error?: string; conflicted?: boolean; skipped?: unknown }

/**
 * IT-SYN-014 — Pull All Repositories with rebase as one run.
 *
 * @covers REQ-SYN-014
 *
 * Three repositories, each with a commit of its own and uncommitted work (a staged and an unstaged change to one file,
 * and an untracked file): `app` rebases cleanly, `sdk` and `docs` stop on a conflict in `conflict.txt`. The pulls run
 * side by side (an upload-pack wrapper counts the ones running). Afterwards one warning names every conflicted
 * repository and file; Continue is refused while any conflict is left. Cancel puts every repository back: branch,
 * commit, index, working tree, untracked file and stash list, read with git from outside the extension, and app's
 * rebased tip stays reachable from a kept ref. Resolving every conflict and Continue finishes every rebase.
 */
describe('IT-SYN-014 — Pull All Repositories with rebase as one run', function () {
  this.timeout(90_000);

  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@gongjubao.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@gongjubao.invalid' };
  const NAMES = ['app', 'sdk', 'docs'] as const;
  const settings = () => vscode.workspace.getConfiguration('gongjubao');
  const folder = (name: string): string => {
    const found = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === name);
    assert.ok(found, `the ${name} folder should be open`);
    return found.uri.fsPath;
  };
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV });
  const tryGit = (cwd: string, ...args: string[]): string => { try { return git(cwd, ...args); } catch { return '<failed>'; } };
  const rebasing = (name: string): boolean => existsSync(join(folder(name), '.git', 'rebase-merge')) || existsSync(join(folder(name), '.git', 'rebase-apply'));

  function pushFromElsewhere(name: string, file: string, text: string): void {
    const clone = mkdtempSync(join(tmpdir(), `gongjubao-${name}-`));
    try {
      execFileSync('git', ['clone', '-q', `${folder(name)}-remote.git`, clone], { env: ENV });
      writeFileSync(join(clone, file), text);
      git(clone, 'add', file);
      git(clone, 'commit', '-q', '--no-gpg-sign', '-m', `remote ${file}`);
      git(clone, 'push', '-q', 'origin', 'HEAD:main');
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  }

  /** Everything Cancel must put back, read from outside the extension. */
  const state = (name: string) => {
    const cwd = folder(name);
    return {
      ref: tryGit(cwd, 'symbolic-ref', '-q', 'HEAD').trim(),
      head: git(cwd, 'rev-parse', 'HEAD').trim(),
      staged: git(cwd, 'diff', '--cached'),
      unstaged: git(cwd, 'diff'),
      untracked: readFileSync(join(cwd, 'scratch-211.txt'), 'utf8'),
      stashes: git(cwd, 'stash', 'list', '--format=%H'),
      status: git(cwd, 'status', '--porcelain'),
    };
  };

  let warnings: string[] = [];
  let realWarning: typeof vscode.window.showWarningMessage;
  let dir = '';
  let round = 0;

  beforeEach(async () => {
    round += 1;
    for (const name of NAMES) {
      const cwd = folder(name);
      if (rebasing(name) && tryGit(cwd, 'rebase', '--abort') === '<failed>') rmSync(join(cwd, '.git', 'rebase-merge'), { recursive: true, force: true });
      git(cwd, 'stash', 'clear');
      git(cwd, 'fetch', '-q', 'origin');
      git(cwd, 'reset', '--hard', '-q', 'origin/main');
      git(cwd, 'clean', '-fdq');
      // A commit of its own, so the pull rebases; in sdk and docs it adds conflict.txt, which the remote adds too.
      writeFileSync(join(cwd, 'work-211.txt'), 'base\n');
      if (name !== 'app') writeFileSync(join(cwd, 'conflict.txt'), `${name} local\n`);
      git(cwd, 'add', '--', 'work-211.txt', ...(name !== 'app' ? ['conflict.txt'] : []));
      git(cwd, 'commit', '-q', '--no-gpg-sign', '-m', `local ${name}`);
      pushFromElsewhere(name, name === 'app' ? 'incoming-211.txt' : 'conflict.txt', `${name} remote ${round}\n`);
      // Uncommitted work for --autostash: staged, then changed again, and an untracked file.
      writeFileSync(join(cwd, 'work-211.txt'), 'base\nstaged\n');
      git(cwd, 'add', 'work-211.txt');
      writeFileSync(join(cwd, 'work-211.txt'), 'base\nstaged\nunstaged\n');
      writeFileSync(join(cwd, 'scratch-211.txt'), `${name} untracked\n`);
    }
    const { repositories } = await api();
    await repositories.rescan();
    warnings = [];
    realWarning = vscode.window.showWarningMessage;
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = async (text: string) => { warnings.push(text); return undefined; };
    // Counts the pulls' fetches running at once, as IT-SYN-013 does.
    dir = mkdtempSync(join(tmpdir(), 'gongjubao-211-'));
    mkdirSync(join(dir, 'running'));
    const wrapper = join(dir, 'upload-pack.sh');
    writeFileSync(wrapper, [
      '#!/bin/sh', `dir='${dir}'`, 'touch "$dir/running/$$"', 'n=0',
      'while [ "$(ls "$dir/running" | wc -l)" -lt 3 ] && [ $n -lt 20 ]; do sleep 0.1; n=$((n+1)); done',
      'ls "$dir/running" | wc -l >> "$dir/counts"', 'rm "$dir/running/$$"', 'exec git upload-pack "$@"', '',
    ].join('\n'), { mode: 0o755 });
    for (const name of NAMES) git(folder(name), 'config', 'remote.origin.uploadpack', wrapper);
    await settings().update('parallelSyncJobs', 4, vscode.ConfigurationTarget.Global);
    await settings().update('pullDefault', 'rebaseAutostash', vscode.ConfigurationTarget.Global);
  });

  afterEach(async () => {
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = realWarning;
    await vscode.commands.executeCommand('gongjubao.cancelPullRebase');
    for (const name of NAMES) {
      const cwd = folder(name);
      if (rebasing(name) && tryGit(cwd, 'rebase', '--abort') === '<failed>') rmSync(join(cwd, '.git', 'rebase-merge'), { recursive: true, force: true });
      git(cwd, 'stash', 'clear');
      tryGit(cwd, 'config', '--unset', 'remote.origin.uploadpack');
      git(cwd, 'reset', '--hard', '-q', 'origin/main');
      git(cwd, 'clean', '-fdq');
    }
    await settings().update('parallelSyncJobs', undefined, vscode.ConfigurationTarget.Global);
    await settings().update('pullDefault', undefined, vscode.ConfigurationTarget.Global);
    rmSync(dir, { recursive: true, force: true });
    const { repositories } = await api();
    await repositories.rescan();
  });

  async function pullAll(): Promise<Row[]> {
    const rows = await vscode.commands.executeCommand('gongjubao.pullAll') as Row[];
    const counts = readFileSync(join(dir, 'counts'), 'utf8').trim().split('\n').map(Number);
    assert.equal(counts.length, 3, `one fetch per repository: ${counts.join(',')}`);
    assert.ok(Math.max(...counts) >= 2, `more than one pull at once: ${counts.join(',')}`);
    return rows;
  }

  it('stops sdk and docs on their conflicts, names them together, refuses Continue, and Cancel puts all three back', async () => {
    const before = Object.fromEntries(NAMES.map((name) => [name, state(name)]));
    const rows = await pullAll();

    assert.deepEqual(rows.map((row) => [row.label, row.conflicted === true]), [['app', false], ['sdk', true], ['docs', true]], JSON.stringify(rows));
    assert.equal(rebasing('app'), false, 'app rebased cleanly');
    assert.ok(rebasing('sdk') && rebasing('docs'), 'sdk and docs stopped in their rebase');
    const appAfter = git(folder('app'), 'rev-parse', 'HEAD').trim();
    assert.notEqual(appAfter, before.app?.head, 'app moved');
    const listed = warnings.find((text) => text.includes('sdk: conflict.txt') && text.includes('docs: conflict.txt'));
    assert.ok(listed, `one warning names every conflict: ${JSON.stringify(warnings)}`);

    warnings = [];
    assert.equal(await vscode.commands.executeCommand('gongjubao.continuePullRebase'), 'blocked');
    assert.ok(rebasing('sdk') && rebasing('docs'), 'nothing continued');
    assert.ok(warnings.some((text) => text.includes('sdk: conflict.txt') && text.includes('docs: conflict.txt')), JSON.stringify(warnings));

    const cancelled = await vscode.commands.executeCommand('gongjubao.cancelPullRebase') as { restored: string[]; left: unknown[] };
    assert.deepEqual(cancelled.left, [], JSON.stringify(cancelled));
    for (const name of NAMES) {
      assert.equal(rebasing(name), false, `${name}: no rebase left`);
      assert.deepEqual(state(name), before[name], `${name}: back where it was`);
    }
    const kept = git(folder('app'), 'for-each-ref', '--format=%(objectname)', 'refs/gongjubao/backup/');
    assert.ok(kept.includes(appAfter), `app's rebased tip is kept: ${kept}`);
  });

  it('Update Project in rebase mode runs the same way: it autostashes, stops on the conflicts, and Cancel puts all three back', async () => {
    const before = Object.fromEntries(NAMES.map((name) => [name, state(name)]));
    await settings().update('updateMethod', 'rebase', vscode.ConfigurationTarget.Global);
    try {
      const rows = await vscode.commands.executeCommand('gongjubao.updateProject') as Row[];
      assert.deepEqual(rows.map((row) => [row.label, row.conflicted === true]), [['app', false], ['sdk', true], ['docs', true]], JSON.stringify(rows));
      assert.ok(warnings.some((text) => text.includes('sdk: conflict.txt') && text.includes('docs: conflict.txt')), JSON.stringify(warnings));
      const cancelled = await vscode.commands.executeCommand('gongjubao.cancelPullRebase') as { left: unknown[] };
      assert.deepEqual(cancelled.left, [], JSON.stringify(cancelled));
      for (const name of NAMES) assert.deepEqual(state(name), before[name], `${name}: back where it was`);
    } finally {
      await settings().update('updateMethod', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it('continues every stopped rebase once every conflict is resolved, and not before', async () => {
    await pullAll();
    for (const name of ['sdk', 'docs'] as const) assert.ok(rebasing(name), `${name} stopped`);

    writeFileSync(join(folder('sdk'), 'conflict.txt'), 'sdk resolved\n');
    git(folder('sdk'), 'add', 'conflict.txt');
    const { repositories } = await api();
    await repositories.rescan();
    warnings = [];
    assert.equal(await vscode.commands.executeCommand('gongjubao.continuePullRebase'), 'blocked', 'docs still holds a conflict');
    assert.ok(warnings.some((text) => text.includes('docs: conflict.txt') && !text.includes('sdk:')), JSON.stringify(warnings));
    assert.ok(rebasing('sdk'), 'sdk not continued alone');

    writeFileSync(join(folder('docs'), 'conflict.txt'), 'docs resolved\n');
    git(folder('docs'), 'add', 'conflict.txt');
    await repositories.rescan();
    assert.equal(await vscode.commands.executeCommand('gongjubao.continuePullRebase'), 'done');
    for (const name of NAMES) {
      const cwd = folder(name);
      assert.equal(rebasing(name), false, `${name}: rebase finished`);
      assert.equal(git(cwd, 'merge-base', '--is-ancestor', 'origin/main', 'HEAD'), '', `${name}: on top of its upstream`);
      assert.equal(readFileSync(join(cwd, 'work-211.txt'), 'utf8'), 'base\nstaged\nunstaged\n', `${name}: the work is back`);
      assert.equal(git(cwd, 'stash', 'list'), '', `${name}: no stash left`);
    }
    assert.equal(readFileSync(join(folder('sdk'), 'conflict.txt'), 'utf8'), 'sdk resolved\n');
  });
  // A file staged with its markers still in it is no resolution.
  it('refuses Continue while a staged file still holds conflict markers, and names it', async () => {
    await pullAll();
    git(folder('sdk'), 'add', 'conflict.txt');
    writeFileSync(join(folder('docs'), 'conflict.txt'), 'docs resolved\n');
    git(folder('docs'), 'add', 'conflict.txt');
    const { repositories } = await api();
    await repositories.rescan();
    warnings = [];
    assert.equal(await vscode.commands.executeCommand('gongjubao.continuePullRebase'), 'blocked');
    assert.ok(warnings.some((text) => text.includes('sdk: conflict.txt') && text.includes('marker')), JSON.stringify(warnings));
    assert.ok(rebasing('sdk') && rebasing('docs'), 'nothing continued');
  });

  // M2 (case 4c): git refuses the Continue for a reason other than a conflict; its words are shown, not an empty list.
  it('reports git\'s own words when a Continue fails without a conflict', async () => {
    await pullAll();
    for (const name of ['sdk', 'docs'] as const) {
      writeFileSync(join(folder(name), 'conflict.txt'), `${name} resolved\n`);
      git(folder(name), 'add', 'conflict.txt');
    }
    writeFileSync(join(folder('sdk'), 'src', 'sdk.ts'), 'changed while the rebase was stopped\n');
    const { repositories } = await api();
    await repositories.rescan();
    warnings = [];
    assert.equal(await vscode.commands.executeCommand('gongjubao.continuePullRebase'), 'failed');
    assert.ok(rebasing('sdk'), 'sdk still stopped');
    assert.ok(warnings.some((text) => text.includes('sdk') && text.includes('git add')), JSON.stringify(warnings));
    assert.ok(!warnings.some((text) => text.includes(': .')), `no empty conflict list: ${JSON.stringify(warnings)}`);
  });

  // M3 (case g): a stash entry the user made while the run was open is named as such, not as git's autostash.
  it('names a stash entry added during the run as one, not as git\'s autostash', async () => {
    await pullAll();
    writeFileSync(join(folder('sdk'), 'conflict.txt'), 'sdk resolved\n');
    git(folder('sdk'), 'add', 'conflict.txt');
    writeFileSync(join(folder('sdk'), 'src', 'sdk.ts'), 'stashed by the user\n');
    git(folder('sdk'), 'stash', 'push', '-q', '--', 'src/sdk.ts');
    const cancelled = await vscode.commands.executeCommand('gongjubao.cancelPullRebase') as { left: { label: string; reason: string }[] };
    const sdk = cancelled.left.find((each) => each.label === 'sdk');
    assert.ok(sdk?.reason.includes('a stash entry was added during the pull'), JSON.stringify(cancelled));
  });
});

/**
 * IT-SYN-014: one repository set up as the
 * fixture, the other two in step with their remotes unless a case needs a conflict to keep the run open.
 */
describe('IT-SYN-014 — a pull-with-rebase run never takes what it did not make', function () {
  this.timeout(90_000);

  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@gongjubao.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@gongjubao.invalid' };
  const NAMES = ['app', 'sdk', 'docs'] as const;
  const settings = () => vscode.workspace.getConfiguration('gongjubao');
  const folder = (name: string): string => {
    const found = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === name);
    assert.ok(found, `the ${name} folder should be open`);
    return found.uri.fsPath;
  };
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV });
  const tryGit = (cwd: string, ...args: string[]): string => { try { return git(cwd, ...args); } catch { return '<failed>'; } };
  const rebasing = (name: string): boolean => existsSync(join(folder(name), '.git', 'rebase-merge')) || existsSync(join(folder(name), '.git', 'rebase-apply'));
  const write = (name: string, file: string, text: string): void => writeFileSync(join(folder(name), file), text);
  const read = (name: string, file: string): string => readFileSync(join(folder(name), file), 'utf8');
  let round = 0;
  let warnings: string[] = [];
  let realWarning: typeof vscode.window.showWarningMessage;

  /** A commit made in a clone and pushed, as somebody else's. */
  function elsewhere(name: string, change: (clone: string) => void): void {
    const clone = mkdtempSync(join(tmpdir(), `gongjubao-${name}-`));
    try {
      execFileSync('git', ['clone', '-q', `${folder(name)}-remote.git`, clone], { env: ENV });
      change(clone);
      git(clone, 'commit', '-q', '--no-gpg-sign', '-m', `remote ${round}`);
      git(clone, 'push', '-q', 'origin', 'HEAD:main');
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  }
  /** A commit of one's own, and one pushed from elsewhere: a clean rebase. */
  function cleanRebase(name: string): void {
    write(name, `local-${round}.txt`, 'local\n');
    git(folder(name), 'add', `local-${round}.txt`);
    git(folder(name), 'commit', '-q', '--no-gpg-sign', '-m', `local ${round}`);
    elsewhere(name, (clone) => { writeFileSync(join(clone, `incoming-${round}.txt`), 'incoming\n'); git(clone, 'add', '.'); });
  }
  /** Both sides change `conflict.txt`: the pull stops. */
  function conflict(name: string): void {
    write(name, 'conflict.txt', `${name} local ${round}\n`);
    git(folder(name), 'add', 'conflict.txt');
    git(folder(name), 'commit', '-q', '--no-gpg-sign', '-m', `local ${round}`);
    elsewhere(name, (clone) => { writeFileSync(join(clone, 'conflict.txt'), `${name} remote ${round}\n`); git(clone, 'add', '.'); });
  }
  /** `file` committed and pushed, so both sides start with it. */
  function tracked(name: string, file: string, text: string): void {
    write(name, file, text);
    git(folder(name), 'add', file);
    git(folder(name), 'commit', '-q', '--no-gpg-sign', '-m', `track ${file}`);
    git(folder(name), 'push', '-q', 'origin', 'HEAD:main');
  }
  const cancel = async () => vscode.commands.executeCommand('gongjubao.cancelPullRebase') as Promise<{ restored: string[]; left: { label: string; reason: string }[] }>;
  const rescan = async () => { const { repositories } = await api(); await repositories.rescan(); };

  async function fresh(): Promise<void> {
    for (const name of NAMES) {
      const cwd = folder(name);
      if (rebasing(name) && tryGit(cwd, 'rebase', '--abort') === '<failed>') rmSync(join(cwd, '.git', 'rebase-merge'), { recursive: true, force: true });
      git(cwd, 'checkout', '-q', '-f', 'main');
      tryGit(cwd, 'branch', '-q', '-D', 'topic211');
      git(cwd, 'stash', 'clear');
      git(cwd, 'fetch', '-q', 'origin');
      git(cwd, 'reset', '--hard', '-q', 'origin/main');
      git(cwd, 'clean', '-ffdq');
    }
    await rescan();
  }

  beforeEach(async () => {
    round += 1;
    await fresh();
    warnings = [];
    realWarning = vscode.window.showWarningMessage;
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = async (text: string) => { warnings.push(text); return undefined; };
    await settings().update('pullDefault', 'rebaseAutostash', vscode.ConfigurationTarget.Global);
  });
  afterEach(async () => {
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = realWarning;
    await cancel();
    await settings().update('pullDefault', undefined, vscode.ConfigurationTarget.Global);
    await settings().update('updateMethod', undefined, vscode.ConfigurationTarget.Global);
    await fresh();
  });

  // B1 (case h): Update Project used to record a repository in the user's own rebase, then abort it on Cancel.
  it('leaves a rebase the user started alone: skipped by Update Project, not continued, not aborted', async () => {
    const app = folder('app');
    tracked('app', 'h211.txt', 'base\n');
    git(app, 'checkout', '-q', '-b', 'topic211');
    write('app', 'h211.txt', 'topic\n');
    git(app, 'commit', '-q', '--no-gpg-sign', '-am', 'topic');
    git(app, 'checkout', '-q', 'main');
    write('app', 'h211.txt', 'main\n');
    git(app, 'commit', '-q', '--no-gpg-sign', '-am', 'main');
    git(app, 'checkout', '-q', 'topic211');
    tryGit(app, 'rebase', 'main');
    assert.ok(rebasing('app'), 'the user\'s rebase stopped');
    write('app', 'h211.txt', 'USER RESOLUTION\n');
    await rescan();
    await settings().update('updateMethod', 'rebase', vscode.ConfigurationTarget.Global);

    const rows = await vscode.commands.executeCommand('gongjubao.updateProject') as Row[];
    assert.ok(rows.find((row) => row.label === 'app')?.skipped !== undefined, JSON.stringify(rows));
    await vscode.commands.executeCommand('gongjubao.continuePullRebase');
    await cancel();
    assert.ok(rebasing('app'), 'the user\'s rebase is still there');
    assert.equal(read('app', 'h211.txt'), 'USER RESOLUTION\n');
  });

  // B2 (case b2): `reset --hard` overwrote an untracked file the user made after the pull.
  it('leaves a repository alone, naming the file, when going back would overwrite an untracked file', async () => {
    tracked('app', 'other211.txt', 'tracked\n');
    cleanRebase('app');
    elsewhere('app', (clone) => git(clone, 'rm', '-q', 'other211.txt'));
    conflict('sdk');
    await rescan();
    await vscode.commands.executeCommand('gongjubao.pullAll');
    assert.ok(!existsSync(join(folder('app'), 'other211.txt')), 'the pull deleted it');
    write('app', 'other211.txt', 'USER WORK AFTER PULL\n');

    const cancelled = await cancel();
    assert.ok(cancelled.left.find((each) => each.label === 'app')?.reason.includes('other211.txt'), JSON.stringify(cancelled));
    assert.equal(read('app', 'other211.txt'), 'USER WORK AFTER PULL\n');
  });

  // B3 (case c): with `submodule.recurse=true`, Cancel's reset wiped the uncommitted work inside a submodule.
  it('keeps the uncommitted work inside a submodule with submodule.recurse on', async () => {
    const app = folder('app');
    const sub = mkdtempSync(join(tmpdir(), 'gongjubao-sub211-'));
    try {
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(sub, 'sub.git')], { env: ENV });
      execFileSync('git', ['clone', '-q', join(sub, 'sub.git'), join(sub, 's')], { env: ENV });
      writeFileSync(join(sub, 's', 's'), 's\n');
      git(join(sub, 's'), 'add', 's');
      git(join(sub, 's'), 'commit', '-q', '--no-gpg-sign', '-m', 's');
      git(join(sub, 's'), 'push', '-q', 'origin', 'HEAD:main');
      git(app, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', join(sub, 'sub.git'), 'sm211');
      git(app, 'commit', '-q', '--no-gpg-sign', '-m', 'submodule');
      git(app, 'push', '-q', 'origin', 'HEAD:main');
      git(app, 'config', 'submodule.recurse', 'true');
      git(app, 'config', 'protocol.file.allow', 'always');
      cleanRebase('app');
      conflict('sdk');
      writeFileSync(join(app, 'sm211', 's'), 's\nSUBMODULE WORK\n');
      await rescan();
      await vscode.commands.executeCommand('gongjubao.pullAll');
      const cancelled = await cancel();
      assert.ok(!cancelled.left.some((each) => each.label === 'app'), JSON.stringify(cancelled));
      assert.equal(readFileSync(join(app, 'sm211', 's'), 'utf8'), 's\nSUBMODULE WORK\n', 'the submodule\'s work is kept');
    } finally {
      tryGit(app, 'config', '--unset', 'submodule.recurse');
      tryGit(app, 'reset', '--hard', '-q', '--no-recurse-submodules', 'origin/main');
      tryGit(app, 'rm', '-q', '-f', 'sm211');
      tryGit(app, 'commit', '-q', '--no-gpg-sign', '-m', 'no submodule');
      tryGit(app, 'push', '-q', 'origin', 'HEAD:main');
      rmSync(join(app, '.git', 'modules'), { recursive: true, force: true });
      rmSync(join(app, 'sm211'), { recursive: true, force: true });
      tryGit(app, 'config', '--remove-section', 'submodule.sm211');
      tryGit(app, 'config', '--unset', 'protocol.file.allow');
      rmSync(sub, { recursive: true, force: true });
    }
  });

  // N1 (case 3b): `gc --prune=now` while the run was open took the start snapshot; Cancel then lost the work.
  it('puts the work back after gc --prune=now ran while the run was open', async () => {
    cleanRebase('app');
    conflict('sdk');
    write('app', 'local-' + round + '.txt', 'local\nuncommitted work\n');
    await rescan();
    await vscode.commands.executeCommand('gongjubao.pullAll');
    git(folder('app'), 'gc', '-q', '--prune=now');
    const cancelled = await cancel();
    assert.ok(!cancelled.left.some((each) => each.label === 'app'), JSON.stringify(cancelled));
    assert.equal(read('app', `local-${round}.txt`), 'local\nuncommitted work\n');
    assert.equal(git(folder('app'), 'for-each-ref', 'refs/gongjubao/run/'), '', 'the run\'s ref is let go after Cancel');
  });

  // N2 (case l): a `stash create` that fails (an intent-to-add file) was taken for a clean tree.
  it('skips a repository whose uncommitted work cannot be recorded', async () => {
    cleanRebase('app');
    write('app', 'ita211.txt', 'intent to add\n');
    git(folder('app'), 'add', '-N', 'ita211.txt');
    const head = git(folder('app'), 'rev-parse', 'HEAD');
    await rescan();
    const rows = await vscode.commands.executeCommand('gongjubao.pullAll') as Row[];
    assert.ok(rows.find((row) => row.label === 'app')?.skipped !== undefined, JSON.stringify(rows));
    assert.equal(git(folder('app'), 'rev-parse', 'HEAD'), head, 'not pulled');
  });

  // N2 (case k): Update Project in rebase mode reports git's autostash that could not be applied, as REQ-SYN-022 did.
  it('Update Project in rebase mode reports an autostash git kept in the stash list', async () => {
    tracked('app', 'other211.txt', 'tracked\n');
    cleanRebase('app');
    elsewhere('app', (clone) => { writeFileSync(join(clone, 'other211.txt'), 'upstream\n'); git(clone, 'add', '.'); });
    write('app', 'other211.txt', 'mine\n');
    await rescan();
    await settings().update('updateMethod', 'rebase', vscode.ConfigurationTarget.Global);
    const rows = await vscode.commands.executeCommand('gongjubao.updateProject') as (Row & { strandedStash?: string })[];
    const kept = git(folder('app'), 'stash', 'list', '--format=%H').trim();
    assert.ok(kept !== '', 'git kept its autostash');
    assert.equal(rows.find((row) => row.label === 'app')?.strandedStash, kept, JSON.stringify(rows));
  });

  // Pull All Repositories reports git's stranded autostash as Update Project does.
  it('Pull All Repositories reports an autostash git kept in the stash list', async () => {
    tracked('app', 'other211.txt', 'tracked\n');
    cleanRebase('app');
    elsewhere('app', (clone) => { writeFileSync(join(clone, 'other211.txt'), 'upstream\n'); git(clone, 'add', '.'); });
    write('app', 'other211.txt', 'mine\n');
    await rescan();
    const rows = await vscode.commands.executeCommand('gongjubao.pullAll') as (Row & { strandedStash?: string })[];
    const kept = git(folder('app'), 'stash', 'list', '--format=%H').trim();
    assert.ok(kept !== '', 'git kept its autostash');
    assert.equal(rows.find((row) => row.label === 'app')?.strandedStash, kept, JSON.stringify(rows));
  });

  // M2 (case t1c): git left a half-made rebase whose --abort fails; it is no conflict, and Cancel names the autostash.
  it('reports a rebase git could not start, and where its autostash is, instead of a conflict', async () => {
    tracked('app', 'other211.txt', 'tracked\n');
    cleanRebase('app');
    write('app', 'other211.txt', 'tracked\nu2\n');
    git(folder('app'), 'rm', '-q', '--cached', 'other211.txt');
    await rescan();
    const rows = await vscode.commands.executeCommand('gongjubao.pullAll') as Row[];
    const app = rows.find((row) => row.label === 'app');
    assert.ok(app?.error !== undefined && app.conflicted !== true, JSON.stringify(rows));
    assert.ok(!warnings.some((text) => text.includes(': .')), JSON.stringify(warnings));
    const autostash = readFileSync(join(folder('app'), '.git', 'rebase-merge', 'autostash'), 'utf8').trim();
    const cancelled = await cancel();
    assert.ok(cancelled.left.find((each) => each.label === 'app')?.reason.includes(autostash.slice(0, 12)), JSON.stringify(cancelled));
  });

  it('leaves a finished repository where the pull put it when its tip cannot be kept', async () => {
    cleanRebase('app');
    conflict('sdk');
    await rescan();
    await vscode.commands.executeCommand('gongjubao.pullAll');
    const cwd = folder('app');
    const tip = git(cwd, 'rev-parse', 'HEAD').trim();
    for (const ref of git(cwd, 'for-each-ref', '--format=%(refname)', 'refs/gongjubao/').split('\n').filter(Boolean)) git(cwd, 'update-ref', '-d', ref);
    // A ref with the name of the folder: no ref below it can be written.
    git(cwd, 'update-ref', 'refs/gongjubao', 'HEAD');
    try {
      const cancelled = await cancel();
      assert.match(cancelled.left.find((each) => each.label === 'app')?.reason ?? '', /a kept ref could not be written/, JSON.stringify(cancelled));
      assert.equal(git(cwd, 'rev-parse', 'HEAD').trim(), tip, 'the branch did not move');
    } finally {
      git(cwd, 'update-ref', '-d', 'refs/gongjubao');
    }
  });

  const held = (name: string): string[] => git(folder(name), 'for-each-ref', '--format=%(objectname)', 'refs/gongjubao/backup/').split('\n').filter(Boolean);
  const idOf = (text: string): string => execFileSync('git', ['hash-object', '--stdin'], { input: text, encoding: 'utf8', env: ENV }).trim();
  /** The pull does not wait for its stop message, which reads the conflicts first: wait for it, then forget it. */
  async function stopSaid(): Promise<void> {
    await waitFor(() => warnings.some((text) => text.endsWith('Cancel Pull puts every repository back where it was.')), 'the message that the pull stopped');
    warnings = [];
  }
  /** `sdk` and `docs` stopped, with uncommitted work in `sdk` from before the pull. */
  async function stopBoth(): Promise<void> {
    for (const file of ['early240.txt', 'late240.txt', 'twice240.txt']) tracked('sdk', file, `committed ${round}\n`);
    conflict('sdk');
    conflict('docs');
    write('sdk', 'early240.txt', `before the pull ${round}\n`);
    await rescan();
    await vscode.commands.executeCommand('gongjubao.pullAll');
    assert.ok(rebasing('sdk') && rebasing('docs'), 'the control: both stopped');
    await stopSaid();
  }

  it('Cancel keeps a copy of each edit made at the stop, and says where edits were discarded', async () => {
    await stopBoth();
    write('sdk', 'late240.txt', `at the stop ${round}\n`);
    write('sdk', 'twice240.txt', `staged at the stop ${round}\n`);
    git(folder('sdk'), 'add', 'twice240.txt');
    write('sdk', 'twice240.txt', `on disk at the stop ${round}\n`);
    write('sdk', 'conflict.txt', `half resolved ${round}\n`);
    const docs = held('docs');
    const cancelled = await cancel();
    assert.deepEqual(cancelled.left, []);
    assert.equal(read('sdk', 'late240.txt'), `committed ${round}\n`, 'the control: git discarded the edit');
    assert.equal(read('sdk', 'early240.txt'), `before the pull ${round}\n`, 'the work from before the pull is back');
    for (const text of ['at the stop', 'staged at the stop', 'on disk at the stop', 'half resolved']) assert.ok(held('sdk').includes(idOf(`${text} ${round}\n`)), `a copy of "${text}"`);
    assert.ok(!held('sdk').includes(idOf(`before the pull ${round}\n`)), 'the work from before the pull is not among the lost');
    assert.equal(warnings.length, 1, JSON.stringify(warnings));
    assert.match(warnings[0] ?? '', /Edits made after it stopped were discarded in sdk; the GongJuBao log names/);
    assert.deepEqual(held('docs'), docs, 'docs was as git left it: nothing copied');
  });

  for (const [command, rewrite] of [
    ['stash pop', (cwd: string) => {
      write('sdk', 'late240.txt', `stashed ${round}\n`);
      git(cwd, 'stash', 'push', '-q', '--', 'late240.txt');
      git(cwd, 'stash', 'pop', '-q');
    }],
    ['cherry-pick -n', (cwd: string) => {
      // Another commit on top of HEAD, made without the index or the files: it adds one file.
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: 'picked\n', encoding: 'utf8', env: ENV }).trim();
      const listed = execFileSync('git', ['ls-tree', '-z', 'HEAD'], { cwd, encoding: 'utf8', env: ENV });
      const tree = execFileSync('git', ['mktree', '-z'], { cwd, input: `${listed}100644 blob ${blob}\tpicked240.txt\0`, encoding: 'utf8', env: ENV }).trim();
      git(cwd, 'cherry-pick', '-n', git(cwd, 'commit-tree', tree, '-p', 'HEAD', '-m', 'picked').trim());
    }],
  ] as const) {
    it(`Cancel keeps a copy of the staged edits after a ${command} at the stop`, async () => {
      await stopBoth();
      const cwd = folder('sdk');
      write('sdk', 'conflict.txt', `resolved ${round}\n`);
      write('sdk', 'twice240.txt', `staged ${round}\n`);
      git(cwd, 'add', 'conflict.txt', 'twice240.txt');
      const before = git(cwd, 'rev-parse', 'AUTO_MERGE');
      rewrite(cwd);
      assert.notEqual(git(cwd, 'rev-parse', 'AUTO_MERGE'), before, 'the control: the command wrote AUTO_MERGE again');
      const cancelled = await cancel();
      assert.deepEqual(cancelled.left, []);
      assert.equal(read('sdk', 'twice240.txt'), `committed ${round}\n`, 'the control: git discarded the edit');
      for (const text of ['resolved', 'staged']) assert.ok(held('sdk').includes(idOf(`${text} ${round}\n`)), `a copy of "${text}"`);
      assert.match(warnings[0] ?? '', /Edits made after it stopped were discarded in sdk;/);
    });
  }

  it('an AUTO_MERGE from before the pull is not taken for the one of the stop', async () => {
    const cwd = folder('docs');
    tracked('docs', 'old240.txt', `committed ${round}\n`);
    write('docs', 'old240.txt', `popped ${round}\n`);
    git(cwd, 'stash', 'push', '-q');
    git(cwd, 'stash', 'pop', '-q');
    const old = git(cwd, 'rev-parse', 'AUTO_MERGE');
    git(cwd, 'checkout', '-q', '--', 'old240.txt');
    await stopBoth();
    assert.notEqual(git(cwd, 'rev-parse', 'AUTO_MERGE'), old, 'the control: the stop wrote its own');
    // The text the old tree holds, written again at the stop.
    write('docs', 'old240.txt', `popped ${round}\n`);
    const cancelled = await cancel();
    assert.deepEqual(cancelled.left, []);
    assert.ok(held('docs').includes(idOf(`popped ${round}\n`)), 'a copy of the edit');
    assert.match(warnings[0] ?? '', /Edits made after it stopped were discarded in docs;/);
  });

  it('Cancel keeps a copy of edits staged after a Continue in a terminal, while another repository still pulls', async () => {
    const cwd = folder('sdk');
    for (const file of ['late240.txt', 'second240.txt']) tracked('sdk', file, `committed ${round}\n`);
    conflict('sdk');
    write('sdk', 'second240.txt', `local ${round}\n`);
    git(cwd, 'commit', '-q', '--no-gpg-sign', '-am', `second ${round}`);
    elsewhere('sdk', (clone) => { writeFileSync(join(clone, 'second240.txt'), `remote ${round}\n`); git(clone, 'add', '.'); });
    // One pull at a time: docs fetches only after the pull of sdk has ended for the run, and waits there.
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-240-'));
    const wrapper = join(dir, 'upload-pack.sh');
    writeFileSync(wrapper, ['#!/bin/sh', `dir='${dir}'`, 'touch "$dir/started"', 'n=0',
      'while [ ! -e "$dir/go" ] && [ $n -lt 600 ]; do sleep 0.1; n=$((n+1)); done', 'exec git upload-pack "$@"', ''].join('\n'), { mode: 0o755 });
    git(folder('docs'), 'config', 'remote.origin.uploadpack', wrapper);
    await settings().update('parallelSyncJobs', 1, vscode.ConfigurationTarget.Global);
    try {
      await rescan();
      const pulling = vscode.commands.executeCommand('gongjubao.pullAll');
      try {
        await waitFor(() => existsSync(join(dir, 'started')), 'the pull of docs to start');
        assert.ok(rebasing('sdk'), 'the control: sdk has stopped');
        write('sdk', 'conflict.txt', `first resolved ${round}\n`);
        git(cwd, 'add', 'conflict.txt');
        // The test host's GIT_EDITOR is `false`, and it wins over core.editor.
        try { execFileSync('git', ['-c', 'commit.gpgSign=false', 'rebase', '--continue'], { cwd, env: { ...ENV, GIT_EDITOR: 'true' } }); } catch { /* the second conflict */ }
        assert.match(git(cwd, 'status', '--porcelain'), /^UU second240\.txt$/m, 'the control: stopped at the second commit');
        const stopped = git(cwd, 'rev-parse', 'AUTO_MERGE');
        write('sdk', 'second240.txt', `second resolved ${round}\n`);
        git(cwd, 'add', 'second240.txt');
        write('sdk', 'late240.txt', `stashed ${round}\n`);
        git(cwd, 'stash', 'push', '-q', '--', 'late240.txt');
        git(cwd, 'stash', 'pop', '-q');
        assert.notEqual(git(cwd, 'rev-parse', 'AUTO_MERGE'), stopped, 'the control: AUTO_MERGE was written again');
        assert.ok(!existsSync(join(dir, 'go')), 'the control: docs is still pulling');
      } finally {
        writeFileSync(join(dir, 'go'), '');
        await pulling;
      }
      await stopSaid();
      const cancelled = await cancel();
      assert.deepEqual(cancelled.left, []);
      for (const text of ['second resolved', 'stashed']) assert.ok(held('sdk').includes(idOf(`${text} ${round}\n`)), `a copy of "${text}"`);
      assert.equal(warnings.length, 1, JSON.stringify(warnings));
      assert.match(warnings[0] ?? '', /Edits made after it stopped were discarded in sdk;/);
    } finally {
      tryGit(folder('docs'), 'config', '--unset', 'remote.origin.uploadpack');
      await settings().update('parallelSyncJobs', undefined, vscode.ConfigurationTarget.Global);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Cancel leaves a stopped repository as it is when a copy of an edit cannot be kept', async () => {
    await stopBoth();
    write('sdk', 'late240.txt', `at the stop ${round}\n`);
    const cwd = folder('sdk');
    for (const ref of git(cwd, 'for-each-ref', '--format=%(refname)', 'refs/gongjubao/').split('\n').filter(Boolean)) git(cwd, 'update-ref', '-d', ref);
    git(cwd, 'update-ref', 'refs/gongjubao', 'HEAD');
    try {
      const cancelled = await cancel();
      assert.match(cancelled.left.find((each) => each.label === 'sdk')?.reason ?? '', /a copy of late240\.txt could not be kept/, JSON.stringify(cancelled));
      assert.ok(rebasing('sdk'), 'still stopped');
      assert.equal(read('sdk', 'late240.txt'), `at the stop ${round}\n`, 'the edit is there');
      assert.ok(cancelled.restored.includes('docs'), 'the other one is back');
    } finally {
      git(cwd, 'update-ref', '-d', 'refs/gongjubao');
    }
  });
});

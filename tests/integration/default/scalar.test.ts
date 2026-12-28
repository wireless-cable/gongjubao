import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, root, waitFor, cancellingPages } from '../support/harness';

/**
 * IT-GIT-060, IT-GIT-061 — Scalar from the Repositories view, run against the real `scalar`.
 *
 * @covers REQ-GIT-060, REQ-GIT-061
 *
 * **Isolated, all four layers, before any Scalar call**: `scalar register`
 * writes the global config and, with maintenance, enables systemd user timers in the real session
 * (measured). So HOME and GIT_CONFIG_GLOBAL are throwaways, DBUS_SESSION_BUS_ADDRESS
 * and XDG_RUNTIME_DIR are unset, fake `systemctl`, `crontab` and `launchctl` come first on PATH and
 * log their calls, and GIT_TEST_MAINT_SCHEDULER points git at the fakes. The extension host's own
 * environment is changed, since that is what its children inherit, and restored after. Every
 * fsmonitor daemon the registration starts (`core.fsmonitor=true`) is stopped, and checked stopped.
 *
 * `gongjubao.scalar.backgroundMaintenance` is set off for the suite, so the cases that
 * expect no scheduler call stand as they were; the cases that schedule turn it on with `maintained`.
 */
describe('IT-GIT-060 — Scalar: Register, Unregister, Reconfigure and Run Maintenance', function () {
  this.timeout(120_000);
  const saved: Record<string, string | undefined> = {};
  const isolated = ['HOME', 'GIT_CONFIG_GLOBAL', 'PATH', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'GIT_TEST_MAINT_SCHEDULER', 'XDG_CONFIG_HOME'];
  let dir = '';
  let config = '';
  const calls = () => (existsSync(join(dir, 'calls.log')) ? readFileSync(join(dir, 'calls.log'), 'utf8') : '');
  const globalValues = (key: string) => {
    try {
      return execFileSync('git', ['config', '--global', '--get-all', key], { encoding: 'utf8', env: process.env }).split('\n').filter(Boolean);
    } catch { return []; }
  };
  const row = async () => {
    const { repositories } = await api();
    return repositories.all.find((each) => each.root === root());
  };
  const treeItem = async () => {
    const { repositoriesView } = await api();
    return repositoriesView.getTreeItem(await row());
  };
  const window = vscode.window as unknown as Record<string, unknown>;
  const SETTING = 'scalar.backgroundMaintenance';
  const maintenance = (on: boolean | undefined) => vscode.workspace.getConfiguration('gongjubao').update(SETTING, on, vscode.ConfigurationTarget.Global);
  /** `body` with the setting on; off again after. */
  async function maintained<T>(body: () => Promise<T>): Promise<T> {
    await maintenance(true);
    try { return await body(); } finally { await maintenance(false); }
  }
  async function answering<T>(answers: { warning?: string; information?: string; pick?: string }, body: () => Promise<T>): Promise<{ asked: string[]; details: string[]; result: T }> {
    const keep = { warning: window.showWarningMessage, information: window.showInformationMessage, error: window.showErrorMessage, pick: window.showQuickPick };
    const asked: string[] = [];
    const details: string[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      asked.push(text);
      const options = rest.find((item) => typeof item === 'object' && item !== null) as { detail?: string } | undefined;
      details.push(options?.detail ?? '');
      return answers.warning;
    };
    window.showInformationMessage = async (text: string) => { asked.push(text); return answers.information; };
    window.showErrorMessage = async (text: string) => { asked.push(text); return undefined; };
    window.showQuickPick = async (items: Array<{ label: string }>) => (await items).find((item) => item.label === answers.pick);
    try {
      return { asked, details, result: await body() };
    } finally {
      window.showWarningMessage = keep.warning;
      window.showInformationMessage = keep.information;
      window.showErrorMessage = keep.error;
      window.showQuickPick = keep.pick;
    }
  }

  before(async () => {
    for (const key of isolated) saved[key] = process.env[key];
    config = readFileSync(join(root(), '.git', 'config'), 'utf8');
    dir = mkdtempSync(join(tmpdir(), 'gongjubao-scalar-'));
    mkdirSync(join(dir, 'home'));
    mkdirSync(join(dir, 'bin'));
    for (const tool of ['systemctl', 'crontab', 'launchctl']) {
      writeFileSync(join(dir, 'bin', tool), `#!/bin/sh\necho "${tool} $*" >> '${dir}/calls.log'\nexit 0\n`);
      chmodSync(join(dir, 'bin', tool), 0o755);
    }
    copyFileSync(saved.GIT_CONFIG_GLOBAL as string, join(dir, 'gitconfig'));
    process.env.HOME = join(dir, 'home');
    process.env.GIT_CONFIG_GLOBAL = join(dir, 'gitconfig');
    // git writes the systemd unit files under XDG_CONFIG_HOME when it is set, not under HOME.
    process.env.XDG_CONFIG_HOME = join(dir, 'home', '.config');
    process.env.PATH = `${join(dir, 'bin')}:${saved.PATH ?? ''}`;
    delete process.env.DBUS_SESSION_BUS_ADDRESS;
    delete process.env.XDG_RUNTIME_DIR;
    process.env.GIT_TEST_MAINT_SCHEDULER = ['systemctl', 'crontab', 'launchctl'].map((tool) => `${tool}:${join(dir, 'bin', tool)}`).join(',');
    await (await api()).scalar.detect();
    await maintenance(false);
  });

  // Each case reads only its own scheduler calls (the previous case's `git maintenance stop` stays otherwise).
  beforeEach(() => { if (dir) writeFileSync(join(dir, 'calls.log'), ''); });

  after(async () => {
    await maintenance(undefined);
    // The config first: with core.fsmonitor=true still set, the extension's next status would start
    // the daemon again after the stop.
    writeFileSync(join(root(), '.git', 'config'), config);
    try { execFileSync('git', ['fsmonitor--daemon', 'stop'], { cwd: root(), stdio: 'ignore' }); } catch { /* not running */ }
    for (const key of isolated) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(dir, { recursive: true, force: true });
    await (await api()).scalar.detect();
  });

  it('runs isolated: the throwaway global config, the fake scheduler first on PATH (control before any Scalar call)', () => {
    assert.equal(process.env.GIT_CONFIG_GLOBAL, join(dir, 'gitconfig'));
    assert.equal(execFileSync('sh', ['-c', 'command -v systemctl; command -v crontab'], { encoding: 'utf8', env: process.env }).trim(), `${join(dir, 'bin', 'systemctl')}\n${join(dir, 'bin', 'crontab')}`);
    assert.equal(process.env.DBUS_SESSION_BUS_ADDRESS, undefined);
    assert.equal(process.env.XDG_CONFIG_HOME, join(dir, 'home', '.config'));
    assert.match(process.env.GIT_TEST_MAINT_SCHEDULER ?? '', /^systemctl:.*,crontab:.*,launchctl:/);
    assert.deepEqual(globalValues('scalar.repo'), [], 'nothing registered in the throwaway');
  });

  it('offers the entries by the row\'s context value, and none without scalar', async () => {
    const manifest = (vscode.extensions.getExtension('wireless-cable.gongjubao')?.packageJSON ?? {}) as { contributes: { menus: Record<string, Array<{ command: string; when?: string }>> } };
    const rows = manifest.contributes.menus['view/item/context'] ?? [];
    assert.match(rows.find((each) => each.command === 'gongjubao.scalarRegister')?.when ?? '', /viewItem =~ \/:unscalar\(:\|\$\)\//);
    for (const command of ['gongjubao.scalarUnregister', 'gongjubao.scalarReconfigure', 'gongjubao.scalarRun']) {
      assert.match(rows.find((each) => each.command === command)?.when ?? '', /viewItem =~ \/:scalar\(:\|\$\)\//, command);
    }
    assert.equal(JSON.stringify(manifest).includes('scalarDelete'), false, 'REQ-GIT-062');
    const { scalar } = await api();
    assert.equal(scalar.available, true);
    assert.match((await treeItem()).contextValue ?? '', /:unscalar$/);
    await scalar.detect([join(dir, 'no-such-scalar')]);
    try {
      assert.equal(scalar.available, false, 'the control: no scalar');
      assert.doesNotMatch((await treeItem()).contextValue ?? '', /scalar/);
    } finally {
      await scalar.detect();
    }
  });

  it('declined, Register changes nothing', async () => {
    await answering({}, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row()));
    assert.deepEqual(globalValues('scalar.repo'), []);
    assert.equal(readFileSync(join(root(), '.git', 'config'), 'utf8'), config, 'the repository config untouched');
  });

  it('with backgroundMaintenance off, Register writes scalar.repo and the keys but leaves the scheduler alone, and says why; Unregister removes the global entry', async () => {
    const { scalar } = await api();
    const { asked, details } = await answering({ warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row()));
    assert.match(asked[0] ?? '', /^Register .* with Scalar\?$/);
    // The confirmation names all three effects, the daemon, and the setting that left the scheduler out.
    for (const effect of [/Global git config: adds scalar\.repo\./, /Repository config \(shared by every worktree of this repository\): sets 25 keys: am\.keepcr, .*status\.aheadbehind\./, /OS scheduler: nothing, because the setting Scalar: Background Maintenance is off\. Scalar alone would turn background maintenance on/, /file-system monitor daemon/]) {
      assert.match(details[0] ?? '', effect);
    }
    assert.doesNotMatch(details[0] ?? '', /OS scheduler: enables/, 'only the effects of this registration');
    assert.deepEqual(globalValues('scalar.repo'), [root()]);
    assert.deepEqual(globalValues('maintenance.repo'), [], 'no maintenance');
    assert.equal(calls(), '', 'the scheduler was not called');
    assert.equal(git('config', '--local', 'core.fsmonitor').trim(), 'true');
    assert.equal(scalar.mark(root()), 'registered');
    const item = await treeItem();
    assert.match(item.contextValue ?? '', /:scalar$/);
    assert.match(String(item.description), /Scalar/);
    assert.match((item.tooltip as vscode.MarkdownString).value, /Registered with Scalar/);

    const unregister = await answering({ warning: 'Unregister' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()));
    assert.match(unregister.details[0] ?? '', /repository keys Scalar set stay/);
    assert.deepEqual(globalValues('scalar.repo'), []);
    assert.equal(scalar.mark(root()), 'unregistered');
    assert.equal(calls(), '');
  });

  it('with backgroundMaintenance on, the default, Register enables the scheduler with no second button; Unregister keeps it while another repository is maintained, and offers to stop it when none is', async () => {
    const inspected = vscode.workspace.getConfiguration('gongjubao').inspect<boolean>(SETTING);
    assert.equal(inspected?.defaultValue, true, 'on by default');
    const registered = await maintained(() => answering({ warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row())));
    assert.match(registered.details[0] ?? '', /OS scheduler: enables hourly, daily and weekly .*Scalar: Background Maintenance is on/);
    assert.doesNotMatch(registered.details[0] ?? '', /OS scheduler: nothing/);
    assert.deepEqual(globalValues('maintenance.repo'), [root()]);
    assert.match(calls(), /systemctl --user enable --now git-maintenance@hourly\.timer/);
    // The unit files landed in the throwaway XDG_CONFIG_HOME (the control that the isolation was reached).
    assert.ok(existsSync(join(dir, 'home', '.config', 'systemd', 'user', 'git-maintenance@.service')), 'unit files in the throwaway');

    // Another maintained repository: the timers stay and no stop is offered.
    execFileSync('git', ['config', '--global', '--add', 'maintenance.repo', join(dir, 'other')], { env: process.env });
    await (await api()).scalar.read();
    writeFileSync(join(dir, 'calls.log'), '');
    const kept = await answering({ warning: 'Unregister', information: 'Stop Background Maintenance' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()));
    assert.ok(kept.asked.some((text) => /timers stay: 1 other repository uses them/.test(text)), kept.asked.join(' | '));
    assert.equal(calls(), '', 'nothing stopped while another repository is maintained');
    assert.deepEqual(globalValues('maintenance.repo'), [join(dir, 'other')]);

    // None left: offered, and taken.
    execFileSync('git', ['config', '--global', '--unset-all', 'maintenance.repo'], { env: process.env });
    await maintained(() => answering({ warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row())));
    writeFileSync(join(dir, 'calls.log'), '');
    const stopped = await answering({ warning: 'Unregister', information: 'Stop Background Maintenance' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()));
    assert.ok(stopped.asked.some((text) => /No repository is maintained any more/.test(text)));
    assert.match(calls(), /systemctl --user disable --now git-maintenance@hourly\.timer/);
  });

  it('Stop Background Maintenance, Cancel on its review page: nothing is stopped and no error is said (rvwcancel2)', async () => {
    await maintained(() => answering({ warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row())));
    assert.deepEqual(globalValues('maintenance.repo'), [root()], 'the control: registered with background maintenance');
    writeFileSync(join(dir, 'calls.log'), '');
    let asked: string[] = [];
    const { pages } = await cancellingPages((argv) => argv[0] === 'maintenance' && argv[1] === 'stop', async () => {
      asked = (await answering({ warning: 'Unregister', information: 'Stop Background Maintenance' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()))).asked;
    });
    assert.deepEqual(pages, ['maintenance stop'], 'the page was reached');
    assert.ok(asked.some((text) => /No repository is maintained any more/.test(text)), asked.join(' | '));
    assert.ok(!asked.some((text) => /git exited with/.test(text)), `a cancel is not an error: ${asked.join(' | ')}`);
    assert.doesNotMatch(calls(), /disable/, 'nothing stopped');
  });

  it('Reconfigure and Run Maintenance run scalar on a registered repository', async () => {
    await answering({ warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row()));
    git('config', '--local', 'index.threads', 'false');
    git('config', '--local', '--unset', 'index.version');
    const reconfigure = await answering({ warning: 'Reconfigure' }, async () => vscode.commands.executeCommand('gongjubao.scalarReconfigure', await row()));
    assert.match(reconfigure.details[0] ?? '', /missing again and resets index\.skiphash; values you changed in the others stay/);
    assert.equal(git('config', '--local', 'index.version').trim(), '4', 'a missing key set again');
    assert.equal(git('config', '--local', 'index.threads').trim(), 'false', 'a changed value kept, as the confirmation says');
    const run = await answering({ pick: 'commit-graph' }, async () => vscode.commands.executeCommand('gongjubao.scalarRun', await row()));
    assert.deepEqual(run.asked, [], 'no error');
    assert.ok(existsSync(join(root(), '.git', 'objects', 'info', 'commit-graph')) || existsSync(join(root(), '.git', 'objects', 'info', 'commit-graphs')), 'a commit-graph written');
    await answering({ warning: 'Unregister' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()));
    assert.equal(calls(), '');
  });

  const fakes = (exit: number) => {
    for (const tool of ['systemctl', 'crontab', 'launchctl']) {
      writeFileSync(join(dir, 'bin', tool), `#!/bin/sh\necho "${tool} $*" >> '${dir}/calls.log'\nexit ${exit}\n`);
    }
  };

  it('with backgroundMaintenance off, Run Maintenance config and all ask first, naming the scheduler and the setting: cancelled, nothing is called; confirmed, the scheduler is', async () => {
    await answering({ warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row()));
    for (const task of ['config', 'all']) {
      const cancelled = await answering({ pick: task }, async () => vscode.commands.executeCommand('gongjubao.scalarRun', await row()));
      assert.match(cancelled.asked[0] ?? '', new RegExp(`^Run scalar run ${task} on .+ and turn background maintenance on\\?$`));
      assert.match(cancelled.details[0] ?? '', /maintenance\.repo[\s\S]*recommended Scalar keys again[\s\S]*OS scheduler: enables hourly, daily and weekly[\s\S]*Background Maintenance is off; this schedules maintenance anyway/);
      assert.equal(calls(), '', `${task} cancelled: no scheduler call`);
      assert.deepEqual(globalValues('maintenance.repo'), [], `${task} cancelled: no maintenance.repo`);
    }
    await answering({ pick: 'config', warning: 'Run and Schedule Maintenance' }, async () => vscode.commands.executeCommand('gongjubao.scalarRun', await row()));
    assert.match(calls(), /systemctl --user enable --now git-maintenance@hourly\.timer/, 'config confirmed: the (fake) scheduler called');
    assert.deepEqual(globalValues('maintenance.repo'), [root()]);
    writeFileSync(join(dir, 'calls.log'), '');
    execFileSync('git', ['config', '--global', '--unset-all', 'maintenance.repo'], { env: process.env });
    await (await api()).scalar.read();
    await answering({ pick: 'all', warning: 'Run and Schedule Maintenance' }, async () => vscode.commands.executeCommand('gongjubao.scalarRun', await row()));
    assert.match(calls(), /systemctl --user enable --now git-maintenance@hourly\.timer/, 'all confirmed: the (fake) scheduler called');
    assert.deepEqual(globalValues('maintenance.repo'), [root()]);
    await answering({ warning: 'Unregister' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()));
  });

  it('with backgroundMaintenance on, Run Maintenance config and all run with no confirmation and schedule', async () => {
    await answering({ warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row()));
    assert.equal(calls(), '', 'the control: registered without maintenance, nothing scheduled yet');
    for (const task of ['config', 'all']) {
      writeFileSync(join(dir, 'calls.log'), '');
      try { execFileSync('git', ['config', '--global', '--unset-all', 'maintenance.repo'], { env: process.env }); } catch { /* none yet */ }
      await (await api()).scalar.read();
      // No warning answer: a modal would return undefined and nothing would run.
      const run = await maintained(() => answering({ pick: task }, async () => vscode.commands.executeCommand('gongjubao.scalarRun', await row())));
      assert.deepEqual(run.asked, [], `${task}: no confirmation, no error, no "not scheduled" warning`);
      assert.match(calls(), /systemctl --user enable --now git-maintenance@hourly\.timer/, `${task}: the (fake) scheduler called`);
      assert.deepEqual(globalValues('maintenance.repo'), [root()]);
    }
    await answering({ warning: 'Unregister' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()));
  });

  it('Run Maintenance refuses a repository that is not registered, whatever the row says: config and all would register it and schedule (git-integrity N1)', async () => {
    assert.equal((await api()).scalar.mark(root()), 'unregistered', 'the control: not registered');
    for (const task of ['config', 'all']) {
      const run = await maintained(() => answering({ pick: task, warning: 'Run and Schedule Maintenance' }, async () => vscode.commands.executeCommand('gongjubao.scalarRun', await row())));
      assert.ok(run.asked.some((text) => /^Run Maintenance was not started: .+ is not registered with Scalar\.$/.test(text)), `${task}: ${run.asked.join(' | ')}`);
      assert.equal(calls(), '', `${task}: no scheduler call`);
      assert.deepEqual(globalValues('scalar.repo'), [], `${task}: not registered`);
      assert.deepEqual(globalValues('maintenance.repo'), [], `${task}: no maintenance.repo`);
    }
  });

  it('Run Maintenance on an unregistered repository offers Register, which registers it as Register does', async () => {
    assert.equal((await api()).scalar.mark(root()), 'unregistered', 'the control: not registered');
    // One answer for every warning: "Register" on the refusal, then on Register's own confirmation.
    const { asked } = await answering({ pick: 'all', warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRun', await row()));
    assert.ok(asked.some((text) => /^Register .* with Scalar\?$/.test(text)), asked.join(' | '));
    assert.deepEqual(globalValues('scalar.repo'), [root()], 'registered');
    assert.equal(calls(), '', 'with the setting off, as the suite has it: no scheduler call');
    await answering({ warning: 'Unregister' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()));
  });

  it('backgroundMaintenance is machine-scoped: a workspace .vscode/settings.json cannot switch it, while a window setting in the same file applies (the control)', async () => {
    const settings = () => vscode.workspace.getConfiguration('gongjubao');
    assert.equal(settings().inspect(SETTING)?.globalValue, false, 'the suite\'s user value');
    const folder = join(root(), '.vscode');
    const file = join(folder, 'settings.json');
    const before = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    // Through VS Code's file service, not node:fs. Its write event makes the folder configuration
    // read the file at once; a node:fs write waits for the disk watcher, which after `reset()`'s `git clean -fd`
    // removed `.vscode` missed the new file for 8 to 30 s and more in 12 of 54 tries (Insiders and 1.146 alike;
    // through the file service, 19 of 19 were read in under 230 ms).
    const text = (value: string) => new TextEncoder().encode(value);
    await vscode.workspace.fs.writeFile(vscode.Uri.file(file), text(JSON.stringify({ 'gongjubao.scalar.backgroundMaintenance': true, 'gongjubao.log.dateFormat': 'relative' })));
    try {
      await waitFor(() => settings().get('log.dateFormat') === 'relative', 'the control: the workspace file was read');
      assert.equal(settings().inspect(SETTING)?.workspaceValue, undefined, 'VS Code drops a machine setting from the workspace');
      assert.equal(settings().get(SETTING), false, 'the user value stands');
      const { asked, details } = await answering({ warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row()));
      assert.match(details[0] ?? '', /OS scheduler: nothing/, asked.join(' | '));
      assert.equal(calls(), '', 'the hostile workspace value scheduled nothing');
      assert.deepEqual(globalValues('maintenance.repo'), []);
      await answering({ warning: 'Unregister' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()));
    } finally {
      // The file only, never the folder: see `withWorkspaceSettings` in the harness.
      if (before === undefined) await vscode.workspace.fs.delete(vscode.Uri.file(file));
      else await vscode.workspace.fs.writeFile(vscode.Uri.file(file), text(before));
      await waitFor(() => settings().get('log.dateFormat') !== 'relative', 'the workspace file restored');
    }
  });

  it('with background maintenance and an OS scheduler that refuses, says maintenance was not scheduled', async () => {
    fakes(1);
    try {
      const { asked } = await maintained(() => answering({ warning: 'Register' }, async () => vscode.commands.executeCommand('gongjubao.scalarRegister', await row())));
      assert.match(calls(), /crontab|systemctl/, 'the failing fakes were reached');
      // DESIGN.md §9.2: git's last line after the colon, not a sentence about an OS scheduler.
      assert.ok(asked.some((text) => /^Could not schedule background maintenance for .+: \S/.test(text)), asked.join(' | '));
      assert.deepEqual(globalValues('maintenance.repo'), [], 'git left maintenance.repo out (what the warning reads)');
    } finally {
      fakes(0);
    }
    await answering({ warning: 'Unregister' }, async () => vscode.commands.executeCommand('gongjubao.scalarUnregister', await row()));
  });

  it('refuses a clone URL starting with "-" before anything runs; scalar itself would run the command', async () => {
    const marker = join(dir, 'pwned');
    const hostile = `--upload-pack=touch ${marker}`;
    // The control: scalar alone, with `--`, runs it.
    try { execFileSync('scalar', ['clone', '--no-maintenance', '--', hostile, join(dir, 'control')], { cwd: dir, env: process.env, stdio: 'ignore' }); } catch { /* fails after running it */ }
    assert.ok(existsSync(marker), 'the control: scalar ran the upload-pack command');
    rmSync(marker);
    rmSync(join(dir, 'control'), { recursive: true, force: true });
    const keep = { input: window.showInputBox, open: window.showOpenDialog };
    let dialog = false;
    window.showInputBox = async () => hostile;
    window.showOpenDialog = async () => { dialog = true; return undefined; };
    try {
      const { asked } = await answering({ pick: 'Sparse (top-level files)', warning: 'Clone' }, async () => vscode.commands.executeCommand('gongjubao.scalarClone'));
      assert.ok(asked.some((text) => /cannot start with "-"/.test(text)), asked.join(' | '));
    } finally {
      window.showInputBox = keep.input;
      window.showOpenDialog = keep.open;
    }
    assert.equal(dialog, false, 'refused before the folder was asked for');
    assert.equal(existsSync(marker), false, 'the command did not run');
    assert.equal(calls(), '');
  });

  /** Clone with Scalar from `url` into `parent`, with the dialogs answered; what was said. */
  async function cloneVia(url: string, parent: string, answers: { warning?: string; information?: string; pick?: string }, onInformation?: (text: string) => void, onWarning?: () => void): Promise<string[]> {
    const keep = { input: window.showInputBox, open: window.showOpenDialog };
    window.showInputBox = async () => url;
    window.showOpenDialog = async () => [vscode.Uri.file(parent)];
    try {
      const { asked } = await answering(answers, async () => {
        if (onInformation) {
          const answer = window.showInformationMessage as (text: string) => Promise<unknown>;
          window.showInformationMessage = async (text: string) => { onInformation(text); return answer(text); };
        }
        if (onWarning) {
          const answer = window.showWarningMessage as (...args: unknown[]) => Promise<unknown>;
          window.showWarningMessage = async (...args: unknown[]) => { onWarning(); return answer(...args); };
        }
        return vscode.commands.executeCommand('gongjubao.scalarClone');
      });
      return asked;
    } finally {
      window.showInputBox = keep.input;
      window.showOpenDialog = keep.open;
    }
  }

  it('a failed clone names the folder it left and, created by it, stops its fsmonitor daemon and removes it on request', async () => {
    const parent = join(dir, 'failed');
    mkdirSync(parent);
    const enlistment = join(parent, 'no-such-repository');
    const tree = join(enlistment, 'src');
    const { repositories } = await api();
    const executor = repositories.git as unknown as { run: (args: string[], options: { cwd: string }) => Promise<unknown> };
    const run = executor.run;
    const runs: Array<{ args: string; cwd: string; folder: boolean }> = [];
    executor.run = (args, options) => {
      runs.push({ args: args.join(' '), cwd: options.cwd, folder: existsSync(enlistment) });
      return run.call(executor, args, options);
    };
    let watching = '';
    try {
      const asked = await cloneVia(join(dir, 'no-such-repository'), parent, { pick: 'Sparse (top-level files)', warning: 'Clone', information: 'Remove Folder' }, (text) => {
        if (!text.startsWith('The failed clone left')) return;
        // The failed clone itself left a daemon watching the leftover (measured, git 2.56).
        watching = execFileSync('git', ['fsmonitor--daemon', 'status'], { cwd: tree, env: process.env, encoding: 'utf8' });
      });
      assert.ok(asked.some((text) => /^scalar exited with/.test(text)), asked.join(' | '));
      assert.ok(asked.some((text) => text.includes(`The failed clone left ${enlistment}`)), asked.join(' | '));
    } finally {
      executor.run = run;
    }
    assert.match(watching, / is watching /, 'the control: the failed clone left a daemon running');
    const stop = runs.find((each) => each.args === 'fsmonitor--daemon stop');
    assert.ok(stop, `the daemon was stopped: ${JSON.stringify(runs)}`);
    assert.equal(stop.cwd, tree);
    assert.equal(stop.folder, true, 'stopped before the folder was removed');
    assert.equal(existsSync(enlistment), false, 'removed on request');
  });

  it('a clone into a folder that appears during the questions is refused by scalar; the folder and its file stay, and no removal is offered', async () => {
    const parent = join(dir, 'existing');
    const enlistment = join(parent, 'no-such-repository');
    mkdirSync(parent);
    const mine = () => {
      mkdirSync(enlistment, { recursive: true });
      writeFileSync(join(enlistment, 'mine.txt'), 'mine\n');
    };
    const asked = await cloneVia(join(dir, 'no-such-repository'), parent, { pick: 'Sparse (top-level files)', warning: 'Clone', information: 'Remove Folder' }, undefined, mine);
    assert.ok(asked.some((text) => /^scalar exited with/.test(text)), asked.join(' | '));
    assert.ok(asked.some((text) => text.startsWith(`${enlistment} already exists`)), asked.join(' | '));
    assert.equal(asked.some((text) => text.startsWith('The failed clone left')), false, 'no Remove Folder offered');
    assert.equal(readFileSync(join(enlistment, 'mine.txt'), 'utf8'), 'mine\n');
    assert.equal(existsSync(join(enlistment, 'src')), false, 'nothing written');
    // Now that it is there, the command asks for another name, and without one it starts nothing.
    assert.deepEqual(await cloneVia(join(dir, 'no-such-repository'), parent, { pick: 'Sparse (top-level files)', warning: 'Clone' }), []);
  });

  it('a clone with maintenance into a symlinked parent is found scheduled under its real path', async () => {
    mkdirSync(join(dir, 'real'));
    symlinkSync(join(dir, 'real'), join(dir, 'linked'), 'dir');
    const name = root().split('/').pop() as string;
    const asked = await maintained(() => cloneVia(root(), join(dir, 'linked'), { pick: 'Sparse (top-level files)', warning: 'Clone' }));
    const real = join(dir, 'real', name, 'src');
    try {
      assert.ok(asked.some((text) => text.startsWith('Cloned into')), asked.join(' | '));
      assert.deepEqual(globalValues('maintenance.repo'), [real], 'scalar recorded the real path');
      assert.equal(asked.some((text) => /was not scheduled/.test(text)), false, asked.join(' | '));
    } finally {
      try { execFileSync('scalar', ['unregister', real], { env: process.env, stdio: 'ignore' }); } catch { /* not registered */ }
      try { execFileSync('git', ['-C', real, 'fsmonitor--daemon', 'stop'], { stdio: 'ignore' }); } catch { /* never started */ }
      await (await api()).scalar.read();
    }
  });

  /** @covers REQ-GIT-061 */
  it('IT-GIT-061: Clone with Scalar, backgroundMaintenance off, clones into <enlistment>/src, registered, without maintenance; unregister removes the mark', async () => {
    const parent = join(dir, 'clones');
    mkdirSync(parent);
    const keep = { input: window.showInputBox, open: window.showOpenDialog };
    window.showInputBox = async () => root();
    window.showOpenDialog = async () => [vscode.Uri.file(parent)];
    const name = root().split('/').pop() as string;
    const tree = join(parent, name, 'src');
    try {
      const { asked, details } = await answering({ pick: 'Sparse (top-level files)', warning: 'Clone' }, async () => vscode.commands.executeCommand('gongjubao.scalarClone'));
      assert.match(details[0] ?? '', new RegExp(`working tree will be ${tree.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.match(details[0] ?? '', /OS scheduler: nothing, because the setting Scalar: Background Maintenance is off/);
      assert.ok(asked.some((text) => text.startsWith('Cloned into')), asked.join(' | '));
    } finally {
      window.showInputBox = keep.input;
      window.showOpenDialog = keep.open;
    }
    assert.equal(execFileSync('git', ['-C', tree, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim(), tree);
    assert.equal(execFileSync('git', ['-C', tree, 'config', 'remote.origin.partialclonefilter'], { encoding: 'utf8' }).trim(), 'blob:none');
    assert.deepEqual(globalValues('scalar.repo'), [tree]);
    assert.deepEqual(globalValues('maintenance.repo'), []);
    assert.equal(calls(), '');
    const { scalar } = await api();
    await waitFor(() => scalar.mark(tree) === 'registered', 'the clone marked as registered');
    execFileSync('scalar', ['unregister', tree], { env: process.env });
    await scalar.read();
    assert.equal(scalar.mark(tree), 'unregistered');
    try { execFileSync('git', ['-C', tree, 'fsmonitor--daemon', 'stop'], { stdio: 'ignore' }); } catch { /* never started */ }
  });

  it('leaves no fsmonitor daemon running in the fixtures', () => {
    writeFileSync(join(root(), '.git', 'config'), config);
    try { execFileSync('git', ['fsmonitor--daemon', 'stop'], { cwd: root(), stdio: 'ignore' }); } catch { /* not running */ }
    // `status` prints "is watching" or "is not watching"; its exit code is not the answer (measured).
    const running = (cwd: string) => {
      try { return / is watching /.test(execFileSync('git', ['fsmonitor--daemon', 'status'], { cwd, encoding: 'utf8' })); } catch { return false; }
    };
    assert.equal(running(root()), false);
  });
});

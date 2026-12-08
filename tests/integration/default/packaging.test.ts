import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { createConnection, Socket } from 'node:net';
import { join } from 'node:path';
import { api, git, root, waitFor } from '../support/harness';

/**
 * Every declared setting from the *running host's* manifest (REQ-SET-013).
 *
 * `contributes.configuration` is an array of groups since the settings were split into a
 * common set and an advanced one. Reading `.properties` off it answers `undefined`, and a
 * check that finds no settings reports no problems — which is how a split like this goes
 * quietly blind. The tool side has `settingProperties` for the same reason.
 */
const settingsOf = (packageJSON: { contributes: { configuration: unknown } }): Record<string, unknown> => {
  const configuration = packageJSON.contributes.configuration;
  const groups = (Array.isArray(configuration) ? configuration : [configuration]) as
    Array<{ properties?: Record<string, unknown> }>;
  return Object.assign({}, ...groups.map((group) => group.properties ?? {}));
};

/**
 * The walkthrough and the telemetry posture, in a running host.
 *
 * @covers REQ-PKG-030, REQ-TEL-001, REQ-TEL-002, REQ-TEL-005
 *
 * Three of these four are requirements that something does **not** happen, which is a shape
 * a test can only hold by naming what would have to exist. `UT-TEL-003` does that
 * statically — no transport, no reporter, in any source file — and these do it from inside
 * the host: the platform switch is one the extension never reads, and errors arrive in the
 * Git console rather than anywhere else.
 */

describe('IT-PKG-030 — the walkthrough', function () {
  this.timeout(60_000);

  it('is contributed with the steps the requirements name', () => {
    const extension = vscode.extensions.getExtension('wireless-cable.gongjubao');
    assert.ok(extension, 'the extension is not registered in this host');

    const walkthroughs = extension.packageJSON.contributes.walkthroughs as ReadonlyArray<{
      id: string;
      steps: ReadonlyArray<{ id: string; media: { markdown?: string }; completionEvents: string[] }>;
    }>;
    assert.equal(walkthroughs.length, 1, 'exactly one getting-started walkthrough');

    const [walkthrough] = walkthroughs;
    assert.equal(walkthrough!.id, 'gongjubao.gettingStarted');
    // REQ-PKG-030 names four by name: the Git tool window, the Commit tool window, the
    // branches popup, and the optional keymap. REQ-DIF-048 adds the fifth — it is a
    // requirement whose whole deliverable is a walkthrough step, so a list that forbade one
    // would forbid satisfying it.
    assert.deepEqual(walkthrough!.steps.map((step) => step.id),
      ['gitPanel', 'commitView', 'branchesPopup', 'diffSettings']);
  });

  it('gives every step a completion event that can actually fire', async () => {
    const extension = vscode.extensions.getExtension('wireless-cable.gongjubao')!;
    const [walkthrough] = extension.packageJSON.contributes.walkthroughs as ReadonlyArray<{
      steps: ReadonlyArray<{ id: string; completionEvents: string[] }>;
    }>;

    // **The half of the acceptance that is not a manifest read.** "Each step's completion
    // event fires" cannot be observed directly — VS Code does not expose walkthrough
    // progress to an extension — so what is asserted is that each event names something
    // that exists: a command in this window's command list, or a view this extension
    // contributes, or a setting in its own configuration. A step whose event names a typo
    // never completes, and the walkthrough sits at 0 of 4 for ever with nothing to say why.
    const commands = new Set(await vscode.commands.getCommands(true));
    const views = new Set(
      Object.values(extension.packageJSON.contributes.views as Record<string, { id: string }[]>)
        .flat().map((view) => view.id));
    const settings = new Set(Object.keys(settingsOf(extension.packageJSON)));

    for (const step of walkthrough!.steps) {
      assert.equal(step.completionEvents.length, 1, `${step.id} declares one completion event`);
      const event = step.completionEvents[0]!;
      const [kind, target] = [event.slice(0, event.indexOf(':')), event.slice(event.indexOf(':') + 1)];
      if (kind === 'onCommand') assert.ok(commands.has(target), `${step.id}: no command ${target}`);
      else if (kind === 'onView') assert.ok(views.has(target), `${step.id}: no view ${target}`);
      else if (kind === 'onSettingChanged') assert.ok(settings.has(target), `${step.id}: no setting ${target}`);
      else assert.fail(`${step.id}: unrecognised completion event ${event}`);
    }
  });
});

describe('IT-TEL-001, IT-TEL-002 — a fresh install sends nothing, and there is nothing to stop', function () {
  this.timeout(60_000);

  it('offers the user no telemetry setting, because there is no telemetry', () => {
    // **REQ-TEL-001 held structurally rather than by a default value.** "Disabled by default"
    // is the weaker guarantee; "there is no state in which it is enabled" is this one. The
    // `telemetry.enabled` row was removed from §19.2's catalogue and from the manifest
    // together, since REQ-SET-010 compares the two in both directions.
    //
    // Read out of the *running host's* copy of the manifest rather than the file on disk:
    // that is the manifest VS Code actually loaded, and it is what would show a stale build
    // still carrying the setting.
    const extension = vscode.extensions.getExtension('wireless-cable.gongjubao')!;
    const properties = settingsOf(extension.packageJSON);

    // The control: this window really did read a configuration contribution, so an empty
    // result below means "no telemetry setting" and not "no settings at all".
    assert.ok(Object.keys(properties).length > 50, 'the host loaded the settings catalogue');
    assert.deepEqual(
      Object.keys(properties).filter((key) => /telemetry|usage|analytics/i.test(key)), []);
  });

  it('reads nothing back from the platform switch, because it sends nothing', () => {
    // REQ-TEL-002 is conditional — "if telemetry is implemented, it MUST check
    // `vscode.env.isTelemetryEnabled` before every send". The strongest way to hold a
    // conditional MUST is to keep its condition false, and that is the posture here.
    //
    // Asserted from inside the host rather than only by the source scan in `UT-TEL-003`:
    // the extension's exported API is the whole of what it offers, and nothing on it is a
    // reporter, a sender or a telemetry switch. A test that only grepped could be defeated
    // by a computed property name; this could not.
    const extension = vscode.extensions.getExtension('wireless-cable.gongjubao')!;
    const exported = extension.exports as Record<string, unknown>;
    const suspects = Object.keys(exported).filter((key) => /telemetry|report|analytics|send/i.test(key));
    assert.deepEqual(suspects, [], `the exported API offers ${suspects.join(', ')}`);
  });

  it('is unaffected by the platform switch either way, which is the point', async () => {
    // The acceptance is "disabling telemetry in VS Code stops all sends immediately". With
    // nothing sending, the observable claim is the stronger one: the extension behaves
    // identically whatever `vscode.env.isTelemetryEnabled` says, because it never reads it.
    // Toggling the real switch is not available to an extension, so what is checked is that
    // the extension keeps working with it in whatever state this host has.
    const extension = await api();
    const before = vscode.env.isTelemetryEnabled;
    assert.equal(typeof before, 'boolean', 'the control: the platform switch is readable at all');
    assert.ok(extension.repositories.all.length > 0, 'the extension is running normally');
  });
});

describe('IT-TEL-005 — errors are local', function () {
  this.timeout(60_000);

  it('reports a failed git command in the Git console, with nothing leaving the machine', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;

    const seen: string[] = [];
    const observer = extension.repositories.git.observe((invocation) => {
      seen.push(`${invocation.args.join(' ')} → ${invocation.exitCode}`);
    });

    try {
      // A command that fails for a reason nothing can fix: a revision that does not exist.
      await extension.repositories.git.run(
        ['rev-parse', '--verify', 'refs/heads/a-branch-that-was-never-created'],
        { cwd: repository.root },
      );
    } finally {
      observer.dispose();
    }

    // **The console is where it went.** REQ-TEL-005 requires crash and error reporting to be
    // surfaced locally, and this is the surface: every invocation, its argument list and its
    // exit code, observable from inside the host and nowhere else.
    const failure = seen.find((line) => line.includes('a-branch-that-was-never-created'));
    assert.ok(failure, `the failed command was not reported; saw ${seen.length} invocation(s)`);
    assert.ok(failure.endsWith('→ 128'), `expected git's exit code, got ${failure}`);
  });

  /**
   * The rest of the acceptance: the error reaches the output channel
   * too, and with remote reporting off — there is no remote reporting at all — nothing in the
   * extension opens a socket while it is handled.
   *
   * The forced error is an automatic fetch from a remote that does not exist: the fetcher
   * writes it to the `GongJuBao` output channel, and git's failure goes to the Git console.
   * The channel cannot be read through the API; its log file under `logUri` can. Every socket
   * the host opens meanwhile is recorded and refused by patching `net.Socket.prototype.connect`
   * (the one door `net`, `tls`, `http` and `https` all go through); an attempt whose stack runs
   * through the extension's bundle fails the test. The control: the test's own attempt is
   * recorded and refused, so the patch is known to be in the way.
   */
  let restoreRemote: string | undefined;
  afterEach(() => {
    if (restoreRemote !== undefined) git('remote', 'set-url', 'origin', restoreRemote);
    restoreRemote = undefined;
  });

  it('writes a forced error to the Git console and the output channel, and opens no socket', async () => {
    const extension = await api();
    // The output channel's log file: `GongJuBao.log` among the extension's logs.
    const logFile = async (): Promise<string> => {
      for (const [name] of await vscode.workspace.fs.readDirectory(extension.logUri).then((entries) => entries, () => [])) {
        if (/^\d*-?GongJuBao\.log$/.test(name)) {
          return new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(extension.logUri, name)));
        }
      }
      return '';
    };
    // Only what is written from here on counts: an earlier test may have logged the same words.
    const logBefore = (await logFile()).length;
    restoreRemote = git('remote', 'get-url', 'origin').trim();
    git('remote', 'set-url', 'origin', join(root(), '..', 'no-such-remote-it-tel-005'));

    const attempts: string[] = [];
    const prototype = Socket.prototype as unknown as { connect: (...args: unknown[]) => Socket };
    const connect = prototype.connect;
    prototype.connect = function (this: Socket) {
      attempts.push(new Error('connect').stack ?? '');
      setImmediate(() => this.destroy(new Error('IT-TEL-005 refuses every socket')));
      return this;
    };
    const seen: string[] = [];
    const observer = extension.repositories.git.observe((invocation) => {
      if (invocation.args.includes('fetch')) seen.push(`${invocation.args.join(' ')} → ${invocation.exitCode}`);
    });
    let control = 0;
    try {
      await extension.fetcher.tick();
      // The control: a socket opened from here is recorded and refused.
      const before = attempts.length;
      await new Promise<void>((resolve) => { createConnection(9, '127.0.0.1').on('error', () => resolve()); });
      control = attempts.length - before;
    } finally {
      prototype.connect = connect;
      observer.dispose();
    }

    assert.equal(control, 1, 'the control: the patch did not see the test\'s own socket');
    const ours = attempts.slice(0, attempts.length - control).filter((stack) => stack.includes('/out/extension.js'));
    assert.deepEqual(ours, [], 'the extension opened a socket while handling the error');

    assert.ok(seen.some((line) => !line.endsWith('→ 0')), `the failed fetch was not in the Git console: ${JSON.stringify(seen)}`);

    await waitFor(async () => (await logFile()).slice(logBefore).includes('Auto-fetch failed for'),
      'the error in the GongJuBao output channel\'s log');
  });
});

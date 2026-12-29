#!/usr/bin/env node
/**
 * MV-ARC-043, run by a machine: the checklist's steps in a real VS Code window in a real Dev Container, off
 * screen, then the control with the extension on the host's side of the same window.
 *
 *   tools/with-lock.sh tools/offscreen.sh node docs/checklists/mv-arc-043/run.mjs DIRECTORY [PACKAGE.vsix]
 *
 * It needs Docker and the network: VS Code's server is downloaded into the container. DIRECTORY must not exist; the
 * run makes it, and refuses one that does. Everything the run works with is in DIRECTORY/work, removed at the end.
 * The screenshots, `results.txt` and `build.log` (without PACKAGE.vsix, this checkout is built) stay in DIRECTORY.
 *
 * The window has a user-data folder, an extensions folder and a HOME of its own in DIRECTORY/work, and the
 * environment is built from a short list, so no ssh or gpg agent, session bus, git configuration or Docker login of
 * the user reaches it. The settings below switch off what the Dev Containers extension shares by itself, and its
 * volumes. The containers and the image carry the label `gongjubao-devcont=DIRECTORY/work/decoy`. The run refuses to
 * start while something in Docker has it, so what has it at the end is this run's, and is removed by its ID.
 *
 * The window is read and driven through the DevTools protocol, with the WebSocket of Node.
 */
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { sharedVSCode } from '../../../tools/test-cache.mjs';

/** Pinned: a version is taken only when it is at least 3 days old. */
const DEV_CONTAINERS = 'ms-vscode-remote.remote-containers@0.491.0';
const HERE = import.meta.dirname;
const MESSAGE = 'MV-ARC-043: committed from the container';
const FIXTURE_LOG = readFileSync(join(HERE, 'commits.txt'), 'utf8').trim().split('\n').reverse();
const DECOY_COMMIT = "MV-ARC-043 decoy: the host's repository at the container's path";
const STEP_MS = 60_000;
/** The checklist's steps and the controls: fewer results is a run that stopped. */
const STEPS = 11 + 3;
const START_MS = 300_000;
/** The Ctrl modifier of the DevTools protocol. */
const CTRL = 2;

if (process.env.GONGJUBAO_OFFSCREEN !== '1' || !process.argv[2]) {
  console.error('usage: tools/with-lock.sh tools/offscreen.sh node docs/checklists/mv-arc-043/run.mjs DIRECTORY [PACKAGE.vsix]');
  process.exit(2);
}
const DIR = resolve(process.argv[2]);
const PACKAGE = process.argv[3] ? [resolve(process.argv[3])] : [];
const WORK = join(DIR, 'work');
const FIXTURE = join(WORK, 'fixture');
const DECOY = join(WORK, 'decoy');

const labelled = () => {
  const ids = (...list) => execFileSync('docker', [...list, '-q', '--no-trunc', '--filter', `label=gongjubao-devcont=${DECOY}`], { encoding: 'utf8' }).split('\n').filter(Boolean);
  return { containers: ids('ps', '-a'), images: [...new Set(ids('images'))] };
};
// Before anything is made: what is there already is not this run's, and nothing below may touch it.
try {
  const { containers, images } = labelled();
  if (containers.length + images.length > 0) throw new Error(`Docker still has ${[...containers, ...images].join(', ')} of an earlier run in ${DIR}`);
  mkdirSync(DIR); // Not recursive: it fails when DIRECTORY exists.
} catch (error) {
  console.error(`run: ${error.message}\nrun: nothing was changed; name a new directory`);
  process.exit(2);
}
// Outside DIRECTORY: a socket's path has at most 107 characters.
const RUNTIME = mkdtempSync(join(tmpdir(), 'gongjubao-devcont-'));

const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));
async function until(what, probe, ms = STEP_MS) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      last = await probe();
      if (last) return last;
    } catch (error) { last = error.message; }
    if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s (last: ${JSON.stringify(last)})`);
    await sleep(250);
  }
}
function expect(what, actual, wanted) {
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new Error(`${what}: ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}`);
  }
}

const env = {
  ...Object.fromEntries(['PATH', 'LANG', 'DISPLAY', 'XAUTHORITY'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
  USER: userInfo().username, SHELL: '/bin/sh', HOME: join(WORK, 'home'), TMPDIR: RUNTIME, XDG_RUNTIME_DIR: RUNTIME, GNUPGHOME: join(WORK, 'gnupg'),
  SSH_AUTH_SOCK: '', GPG_AGENT_INFO: '', SSH_ASKPASS: '', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GIT_TERMINAL_PROMPT: '0',
  DBUS_SESSION_BUS_ADDRESS: 'disabled:', ELECTRON_OZONE_PLATFORM_HINT: 'x11', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
};
const SETTINGS = {
  'dev.containers.copyGitConfig': false,
  'dev.containers.gitCredentialHelperConfigLocation': 'none',
  'dev.containers.dockerCredentialHelper': false,
  'dev.containers.mountWaylandSocket': false,
  'dev.containers.cacheVolume': false,
  'dev.containers.stateVolume.enabled': false,
  'dev.containers.gpuAvailability': 'none',
  'dev.containers.optimisticallyLaunchDocker': false,
  'security.workspace.trust.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.autoUpdate': false,
  'extensions.autoCheckUpdates': false,
  'extensions.ignoreRecommendations': true,
  'files.simpleDialog.enable': true,
  'window.titleBarStyle': 'custom',
  'workbench.startupEditor': 'none',
  'chat.disableAIFeatures': true,
};

const run = (command, ...args) => execFileSync(command, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const container = () => labelled().containers[0];
const inContainer = (script) => run('docker', 'exec', '-w', DECOY, container(), 'sh', '-c', script);

/** One DevTools connection to the target that `pick` finds. */
async function connect(port, pick) {
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(pick);
  if (!target) throw new Error('no such target');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((settle, fail) => { socket.onopen = settle; socket.onerror = () => fail(new Error('no connection')); });
  const waiting = new Map();
  let last = 0;
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    waiting.get(id)?.(error ? { error } : result);
    waiting.delete(id);
  };
  // A page that VS Code replaces closes its socket with requests open: they end with an error, never without an answer.
  socket.onclose = () => { for (const settle of waiting.values()) settle({ error: { message: 'the page is gone' } }); waiting.clear(); };
  const send = (method, params = {}) => new Promise((settle) => {
    if (socket.readyState !== WebSocket.OPEN) { settle({ error: { message: 'the page is gone' } }); return; }
    waiting.set(++last, settle);
    socket.send(JSON.stringify({ id: last, method, params }));
  });
  const evaluate = async (expression) => {
    const { result, exceptionDetails, error } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (error || exceptionDetails) throw new Error(error?.message ?? exceptionDetails.exception?.description ?? 'evaluate failed');
    return result.value;
  };
  return { send, evaluate, close: () => socket.close() };
}

const KEYS = { Enter: 13, F1: 112, End: 35, KeyS: 83 };

const IN_CONTAINER = `vscode-remote://dev-container+${Buffer.from(FIXTURE).toString('hex')}${DECOY}`;

/** A VS Code window on the folder `uri`, its profile in `profile`. */
async function openWindow(executable, profile, settings, install, uri = IN_CONTAINER) {
  const isolate = ['--user-data-dir', join(profile, 'data'), '--extensions-dir', join(profile, 'extensions')];
  mkdirSync(join(profile, 'data', 'User'), { recursive: true });
  writeFileSync(join(profile, 'data', 'User', 'settings.json'), JSON.stringify(settings, null, 2));
  for (const each of install) run(join(executable, '..', 'bin', 'code'), ...isolate, '--install-extension', each);

  const port = await new Promise((settle) => {
    const server = createServer().listen(0, '127.0.0.1', () => { const free = server.address().port; server.close(() => settle(free)); });
  });
  const child = spawn(executable, [...isolate, '--force-disable-user-env', '--no-sandbox', '--password-store=basic', '--disable-gpu',
    '--skip-welcome', '--skip-release-notes', `--remote-debugging-port=${port}`, '--folder-uri', uri], { env, stdio: 'ignore' });
  const gone = new Promise((settle) => child.on('exit', settle));
  const page = await until('the window', () => connect(port, (t) => t.type === 'page' && t.url.includes('workbench')));
  // The page counts as focused whether or not the window manager gives the window the focus.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });

  const key = async (code, modifiers = 0) => {
    const base = { key: code === 'KeyS' ? 's' : code, code, windowsVirtualKeyCode: KEYS[code], modifiers };
    await page.send('Input.dispatchKeyEvent', { ...base, type: 'keyDown', ...(code === 'Enter' ? { text: '\r' } : {}) });
    await page.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  };
  const type = (text) => page.send('Input.insertText', { text });
  const click = async ({ x, y }) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const at of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type: at, x, y, button: 'left', clickCount: 1 });
  };
  /** The middle of the element that `expression` finds, once it is drawn. */
  const middle = (what, expression) => until(what, () => page.evaluate(`(() => {
    const box = (${expression})?.getBoundingClientRect();
    return box?.width ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null; })()`));
  /** Run a command from the palette. A page that opens can close the palette, so each look starts from what is there. */
  const row = (title) => `[...document.querySelectorAll('.quick-input-widget .monaco-list-row .label-name')].find((n) => n.textContent === ${JSON.stringify(title)})`;
  const command = async (title) => {
    await until(`"${title}" in the Command Palette`, async () => {
      const wanted = `>${title}`;
      const now = await page.evaluate(`(() => {
        const widget = document.querySelector('.quick-input-widget');
        const field = widget?.checkVisibility() ? widget.querySelector('input[type=text]') : null;
        if (field && field.value !== ${JSON.stringify(wanted)}) { field.focus(); field.select(); }
        return field && { value: field.value, row: !!${row(title)} }; })()`);
      if (!now) await key('F1');
      else if (now.value !== wanted) await type(wanted);
      else return now.row;
      return false;
    });
    await click(await middle(title, row(title)));
  };
  /** Run `body` (`d` is the document) in the first extension webview whose document has `selector`; null when there is none. */
  const inWebview = async (selector, body) => {
    const frames = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === 'iframe');
    for (const frame of frames) {
      const view = await connect(port, (t) => t.id === frame.id);
      try {
        const found = await view.evaluate(`(() => { const d = document.getElementById('active-frame')?.contentDocument;
          if (!d?.querySelector(${JSON.stringify(selector)})) return null; return { value: (() => { ${body} })() }; })()`);
        if (found) return found.value;
      } finally { view.close(); }
    }
    return null;
  };
  const shot = async (name) => {
    const { data } = await page.send('Page.captureScreenshot');
    writeFileSync(join(DIR, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const close = async () => { page.close(); child.kill(); await gone; };
  return { page, key, type, click, middle, command, inWebview, shot, close, profile };
}

const remoteIs = (w) => until('the window in the container', () => w.page.evaluate(
  `document.querySelector('.statusbar-item[id="status.host"]')?.innerText.includes('Dev Container: MV-ARC-043')`), START_MS);
/** The extension's first start opens its settings page and the Git panel, and each can take the focus: nothing is typed before both are drawn. */
const started = (w) => until('the first start of the extension', async () => await w.inWebview('#settings-data', 'return true;')
  && w.inWebview('#scroller[role="grid"]', 'return true;'));
/** The Log's subjects from the top down; the page adds a new row at the end of its DOM. */
const logRows = (w) => w.inWebview('#scroller[role="grid"]',
  `return [...d.querySelectorAll('#scroller [role="row"]')].sort((a, b) => a.getBoundingClientRect().y - b.getBoundingClientRect().y).map((row) => row.innerText.split('\\n')[0].trim());`);

/** Steps 4 and 5, the two that tell the sides apart. The controls read the same places and require the host's answer. */
async function installedUnder(w, title) {
  await w.command('View: Show Extensions');
  const panes = await until('the installed extensions', async () => {
    const found = await w.page.evaluate(`Object.fromEntries([...document.querySelectorAll('.extensions-viewlet .pane')].map((pane) =>
      [pane.querySelector('.pane-header .title')?.textContent, [...pane.querySelectorAll('.extension-list-item .name')].map((n) => n.textContent)]))`);
    return Object.values(found).flat().some((name) => name.startsWith('GongJuBao')) && found;
  });
  expect('GongJuBao is listed under', Object.keys(panes).filter((each) => panes[each].some((name) => name.startsWith('GongJuBao'))), [title]);
  return title;
}
async function logIs(w, wanted) {
  await w.command('GongJuBao: Show Git Panel');
  expect('the Log', await until('rows in the Log', async () => { const rows = await logRows(w); return rows?.length > 0 && rows; }), wanted);
  return wanted.join(' | ');
}
const NO_REPOSITORY = 'No Git repository is open in this workspace.';
/** The extension runs and has no repository: the Changes page says so, and the Log is drawn without a row. */
async function noRepository(w) {
  await w.click(await w.middle('the Commit icon', `[...document.querySelectorAll('.activitybar .action-label')].find((a) => a.getAttribute('aria-label') === 'Commit')`));
  await until(`"${NO_REPOSITORY}" in Changes`, () => w.inWebview('#changes', `return d.body.innerText.includes(${JSON.stringify(NO_REPOSITORY)});`));
  expect('the Log', await until('the Log page', () => logRows(w)), []);
  return `Changes says "${NO_REPOSITORY}", the Log has no row`;
}

const results = [];
async function step(name, body) {
  try {
    results.push([name, 'passed', (await body()) ?? '']);
  } catch (error) {
    results.push([name, 'FAILED', error.message]);
  }
  console.log(results.at(-1).join(' : '));
  return results.at(-1)[1] === 'passed';
}

async function terminal(w, line, output) {
  await w.command('Terminal: Create New Terminal');
  await until('the terminal', () => w.page.evaluate(`document.activeElement?.classList.contains('xterm-helper-textarea')`));
  await w.type(line);
  await w.key('Enter');
  return until(`the output of ${line}`, () => inContainer(`cat ${output}`));
}

async function containerRun(executable) {
  const w = await openWindow(executable, join(WORK, 'profile'), SETTINGS, [DEV_CONTAINERS]);
  const must = async (name, body) => {
    const ok = await step(name, body);
    await w.shot(name.replace(/\W+/g, '-'));
    if (!ok) throw new Error(`stopped at ${name}`);
  };
  try {
    await must('step 2', async () => {
      await remoteIs(w);
      const files = await until('the Explorer', () => w.page.evaluate(
        `(() => { const names = [...document.querySelectorAll('.explorer-folders-view .monaco-list-row .label-name')].map((n) => n.textContent); return names.includes('history.txt') && names; })()`));
      if (!files.includes('gongjubao.vsix') || !files.includes('.devcontainer') || files.includes('decoy.txt')) throw new Error(`the Explorer shows ${files}`);
      const [info] = JSON.parse(run('docker', 'inspect', container()));
      expect('the mounts', info.Mounts.map((m) => [m.Source, m.Destination]), [[FIXTURE, DECOY]]);
      return files.join(', ');
    });
    await must('step 3', async () => {
      await w.command('Extensions: Install from VSIX...');
      const field = '.quick-input-widget input[type=text]';
      const dialog = (value, row) => w.page.evaluate(`document.querySelector('${field}')?.value === ${JSON.stringify(value)}
        && [...document.querySelectorAll('.quick-input-widget .monaco-list-row .label-name')].some((n) => n.textContent === '${row}')`);
      // Typed only after the first folder is listed: that listing writes the field.
      await until('the file dialog', () => dialog('/root/', '..'));
      await w.page.evaluate(`document.querySelector('${field}').select()`);
      await w.type(join(DECOY, 'gongjubao.vsix'));
      await until('the package in the dialog', () => dialog(join(DECOY, 'gongjubao.vsix'), 'gongjubao.vsix'));
      await w.key('Enter');
      const at = await until('the extension in the container', () => inContainer('ls -d /root/.vscode-server/extensions/wireless-cable.gongjubao-*'));
      await started(w);
      return at;
    });
    await must('step 4', async () => {
      const where = await installedUnder(w, 'Dev Container: MV-ARC-043 - Installed');
      const local = readdirSync(join(w.profile, 'extensions')).filter((name) => name.includes('gongjubao'));
      expect('gongjubao in the host\'s extensions folder', local, []);
      return where;
    });
    await must('step 5', () => logIs(w, FIXTURE_LOG));
    await must('step 6', async () => {
      const row = `[...document.querySelectorAll('.explorer-folders-view .monaco-list-row')].find((r) => r.textContent.includes('history.txt'))`;
      await w.command('View: Show Explorer');
      await w.click(await w.middle('history.txt in the Explorer', row));
      await w.click(await w.middle('the text of history.txt', `[...document.querySelectorAll('.editor-instance .view-line')].at(-1)`));
      await w.key('End', CTRL);
      await w.type(`${MESSAGE}\n`);
      await w.key('KeyS', CTRL);
      return until('the line in the container', () => inContainer('tail -n 1 history.txt') === MESSAGE && MESSAGE);
    });
    await must('step 7', async () => {
      await w.command('GongJuBao: Show Commit View');
      const CHANGE = `[...d.querySelectorAll('#changes .row')].find((r) => r.querySelector('.label')?.textContent === 'history.txt')`;
      await until('the + of history.txt', () => w.inWebview('#changes', `const plus = ${CHANGE}?.querySelector('.action[data-command="gongjubao.stage"]'); plus?.click(); return !!plus;`));
      await until('history.txt in the index', () => inContainer('git diff --cached --name-only') === 'history.txt');
      const title = (label) => w.middle(`the button ${label}`, `[...document.querySelectorAll('.pane-header .action-label')].find((a) => a.getAttribute('aria-label')?.startsWith('${label}'))`);
      await w.click(await title('Open Commit Message'));
      await until('the message editor', () => w.page.evaluate(`document.querySelector('.tab.active .label-name')?.textContent === 'COMMIT_EDITMSG' && !!document.activeElement?.closest('.editor-instance')`));
      await w.type(MESSAGE);
      await until('the message in the Message view', async () => (await w.inWebview('.msg textarea', `return d.querySelector('.msg textarea').value;`)) === MESSAGE);
      await w.click(await title('Commit'));
      const refusal = await until('the refusal without an identity', () => w.page.evaluate(
        `[...document.querySelectorAll('.notification-list-item-message, .monaco-dialog-box')].map((n) => n.innerText).find((t) => /identity|user\\.name/i.test(t))`));
      await w.shot('step-7-refusal');
      await terminal(w, `git config --global user.name MV-ARC-043; git config --global user.email mv-arc-043@example.invalid; echo set > /tmp/identity`, '/tmp/identity');
      await w.command('GongJuBao: Show Commit View');
      await w.click(await title('Commit'));
      await until('the commit in the container', () => inContainer('git log -1 --format=%s') === MESSAGE);
      await w.command('GongJuBao: Show Git Panel');
      const rows = await until('a new row in the Log', async () => { const now = await logRows(w); return now?.length > FIXTURE_LOG.length && now; });
      expect('the Log', rows, [MESSAGE, ...FIXTURE_LOG]);
      return `first refused: ${JSON.stringify(refusal)}; then the Log's newest row is the commit`;
    });
    await must('step 8', async () => {
      const said = await terminal(w, 'sh verify-container.sh > /tmp/verify; cat /tmp/verify', '/tmp/verify');
      const wanted = readFileSync(join(HERE, 'expected-container.txt'), 'utf8').trim()
        .replace('<DIRECTORY>', WORK).replace(/<40 hex.*>/, `${inContainer('git rev-parse HEAD')} ${MESSAGE}`)
        .replace('<version>', JSON.parse(inContainer('cat /root/.vscode-server/extensions/wireless-cable.gongjubao-*/package.json')).version);
      expect('verify-container.sh', said, wanted);
      return said;
    });
    await must('step 9', async () => {
      const said = run('sh', join(FIXTURE, 'verify-local.sh'), DECOY);
      expect('verify-local.sh', said.replace(/[0-9a-f]{40}/, '<40 hex digits>'), readFileSync(join(HERE, 'expected-local.txt'), 'utf8').trim().replace('<DIRECTORY>', WORK));
      const mounted = run('git', '-C', FIXTURE, 'log', '-1', '--format=%H %s');
      expect('the fixture on the host', mounted, inContainer("git log -1 --format='%H %s'"));
      return `${said}\n${mounted}`;
    });
    await must('step 10', async () => {
      await w.command('GongJuBao: Show Git Console');
      await until('the console in the Output view', () => w.page.evaluate(`[...document.querySelectorAll('.pane-body .view-line, .output-view .view-line')].some((l) => /git/.test(l.textContent))`));
      const text = inContainer("cat /root/.vscode-server/data/logs/*/exthost*/output_logging_*/*'GongJuBao Git Console.log'");
      for (const verb of ['log', 'status', 'commit']) if (!new RegExp(`git .* ${verb}( |$)`, 'm').test(text)) throw new Error(`the console has no git ${verb}`);
      const bad = text.split('\n').filter((line) => /not a git repository|dubious ownership/.test(line));
      expect('refusals of the repository', bad, []);
      return `${text.split('\n').filter((line) => line.includes('$ git ')).length} git commands, none refused the repository`;
    });
  } finally {
    await w.shot('last');
    await w.close();
  }
}

/** The controls: with the extension on the host, the places that steps 4 and 5 read must give the host's answer, exactly. */
async function controlRun(executable) {
  const installed = [DEV_CONTAINERS, join(WORK, 'gongjubao.vsix')];
  const control = async (w, name, body) => {
    await step(`control, ${name}`, body);
    await w.shot(`control-${name.replace(/\W+/g, '-')}`);
  };

  // The same window in the container, with the extension kept on the host.
  const settings = { ...SETTINGS, 'remote.extensionKind': { 'wireless-cable.gongjubao': ['ui'] } };
  const remote = await openWindow(executable, join(WORK, 'control'), settings, installed);
  try {
    await remoteIs(remote);
    await started(remote);
    await control(remote, 'step 4', () => installedUnder(remote, 'Local - Installed'));
    await control(remote, 'step 5', () => noRepository(remote));
  } finally {
    await remote.shot('last-control');
    await remote.close();
  }
  // The same path opened on the host: the Log must be the decoy's.
  const local = await openWindow(executable, join(WORK, 'control-host'), SETTINGS, installed, `file://${DECOY}`);
  try {
    await started(local);
    await control(local, 'step 5 on the host', () => logIs(local, [DECOY_COMMIT]));
  } finally {
    await local.shot('last-control-host');
    await local.close();
  }
}

const removeContainers = () => { for (const id of labelled().containers) run('docker', 'rm', '-f', id); };

let versions = '';
try {
  if (!await step('step 1', () => run('sh', join(HERE, 'prepare.sh'), WORK, ...PACKAGE))) throw new Error('stopped at step 1');
  // `npm` has made the HOME already when prepare.sh built the package.
  for (const each of ['home', 'gnupg']) mkdirSync(join(WORK, each), { recursive: true, mode: 0o700 });
  const executable = await sharedVSCode('stable');
  versions = [
    `package    : ${PACKAGE[0] ?? 'built from this checkout'}, SHA-256 ${createHash('sha256').update(readFileSync(join(WORK, 'gongjubao.vsix'))).digest('hex')}`,
    `VS Code    : ${JSON.parse(readFileSync(join(dirname(executable), 'resources', 'app', 'package.json'), 'utf8')).version}, ${DEV_CONTAINERS}`,
    `Docker     : ${run('docker', 'version', '--format', 'client {{.Client.Version}}, server {{.Server.Version}}')}`,
  ].join('\n');
  console.log(versions);
  await containerRun(executable);
  removeContainers();
  await controlRun(executable);
} catch (error) {
  console.error(error.message);
} finally {
  await step('step 11', () => {
    removeContainers();
    const { images } = labelled();
    // The container's root wrote into the mounted fixture: give the files back first.
    const { uid, gid } = userInfo();
    if (images.length > 0) run('docker', 'run', '--rm', '--network=none', '--mount', `type=bind,source=${FIXTURE},target=/f`, images[0], 'chown', '-R', `${uid}:${gid}`, '/f');
    for (const id of images) run('docker', 'rmi', id);
    if (existsSync(join(WORK, 'build.log'))) renameSync(join(WORK, 'build.log'), join(DIR, 'build.log'));
    for (const each of [WORK, RUNTIME]) rmSync(each, { recursive: true, force: true });
    return `removed; the screenshots and results.txt stay in ${DIR}`;
  });
  writeFileSync(join(DIR, 'results.txt'), `${[versions, ...results.map((each) => each.join(' : '))].filter(Boolean).join('\n')}\n`);
}
process.exit(results.length === STEPS && results.every(([, result]) => result === 'passed') ? 0 : 1);

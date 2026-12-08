import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, git } from '../support/harness';

/**
 * The message view's Generate, Sign-off and the Commit split button.
 * The view is a webview; as IT-CMT-084, the page's messages go to `receive` and what the page
 * is told is read from `posted`. No chat model ships with VS Code, so the model source is handed in.
 */
type Generate = { offered: boolean; running: boolean; tip: string; error: string | null };
type Posted = { type: string; text?: string; seq?: number; replace?: boolean; signedOff?: boolean; amend?: boolean; generate?: Generate; forceOff?: string | null };
type Part = { value?: unknown };
type Message = { content: readonly Part[] | string };
type Model = {
  id: string; name: string; vendor: string; family: string;
  sendRequest(messages: readonly Message[], options: unknown, token: vscode.CancellationToken): Promise<{ text: AsyncIterable<string>; stream: AsyncIterable<unknown> }>;
};
type Source = { select(): Thenable<readonly Model[]>; onDidChange: vscode.Event<void> };
type View = {
  receive(message: unknown): Promise<void>;
  readModels(): Promise<void>;
  posted: Posted[];
  visible: boolean;
  generator?: {
    models: Source;
    log: (line: string, failed: boolean) => void;
    showLog: () => void;
    generate(model: Model, amend: boolean, part: (text: string) => void, token: vscode.CancellationToken): Promise<{ text: string; outcome: string }>;
  };
};
// Read through a cast, so this file compiles before the parts exist (shown failing first).
const view = async (): Promise<View> => ((await api()) as unknown as { messageView: View }).messageView;
const last = (posted: Posted[]): Posted | undefined => [...posted].reverse().find((each) => each.type === 'state');
/**
 * Gate Q: with the view shown, the page puts a generated message in as its own edit and sends that edit
 * back, later than `receive` returns; an edit a test sends meanwhile was overwritten by it. Waits for it: a state
 * whose `seq` (the page's last edit) is past the one before the last replacing `generated`.
 */
async function settled(message: View): Promise<void> {
  const at = message.posted.map((each) => each.type === 'generated' && each.replace === true).lastIndexOf(true);
  if (!message.visible || at < 0) return;
  const before = Math.max(0, ...message.posted.slice(0, at).filter((each) => each.type === 'state').map((each) => each.seq ?? 0));
  await waitFor(() => message.posted.slice(at).some((each) => each.type === 'state' && (each.seq ?? 0) > before),
    `the page never sent its edit back: ${JSON.stringify(message.posted.slice(at))}`);
}
/** Runs `run` with the generator's log lines kept: [line, failed]. */
async function logging(message: View, run: () => Promise<unknown>): Promise<[string, boolean][]> {
  const logged: [string, boolean][] = [];
  const log = message.generator!.log;
  message.generator!.log = (line, failed) => logged.push([line, failed]);
  try {
    await run();
  } finally {
    message.generator!.log = log;
  }
  return logged;
}
const textOf = (message: Message): string =>
  typeof message.content === 'string' ? message.content : message.content.map((part) => String(part.value ?? '')).join('');

/**
 * A model answering `parts`, then `others` (parts that are not text), then, with `hold`, waiting for Cancel; what
 * it was asked is kept. As VS Code's response: `stream` has every part, `text` only the text parts' values.
 */
function model(parts: readonly string[], hold = false, fail?: Error, others: readonly unknown[] = []): Model & { asked: string[] } {
  const asked: string[] = [];
  return {
    id: 'test-model', name: 'Test Model', vendor: 'test', family: 'test-family', asked,
    async sendRequest(messages, _options, token) {
      asked.push(messages.map(textOf).join('\n'));
      if (fail) throw fail;
      const all = async function* () {
        for (const part of parts) yield new vscode.LanguageModelTextPart(part);
        yield* others;
        if (hold) await new Promise((resolve) => token.onCancellationRequested(resolve));
      };
      return {
        text: (async function* () {
          for await (const part of all()) if (part instanceof vscode.LanguageModelTextPart) yield part.value;
        })(),
        stream: all(),
      };
    },
  };
}

describe('IT-CMT-048 — Generate writes the commit message with a chat model', function () {
  this.timeout(60_000);
  let saved: Source | undefined;
  const offer = async (models: readonly Model[]) => {
    const message = await view();
    assert.ok(message.generator, 'the message view has no generator');
    saved ??= message.generator.models;
    message.generator.models = { select: async () => models, onDidChange: new vscode.EventEmitter<void>().event };
    await message.readModels();
    return message;
  };

  // Gate Q: the page shown for every case, so its own edits always take part (default1 had it shown, others not).
  before(async () => {
    await vscode.commands.executeCommand('gongjubao.message.focus');
    const message = await view();
    await waitFor(() => message.visible, 'the message view is not shown');
  });
  beforeEach(async () => {
    await reset();
    await (await view()).receive({ type: 'edit', text: '' });
  });
  afterEach(async () => {
    const message = await view();
    await settled(message);
    if (saved && message.generator) message.generator.models = saved;
    if (message.generator) await message.readModels();
  });

  it('streams the answer into the field and leaves the whole message, the old text put back as one edit', async () => {
    write('parser.ts', 'export const parse = 1;\n');
    git('add', 'parser.ts');
    await (await api()).repositories.rescan();
    const message = await offer([model(['Add ', 'the parser', '\n\nWhy it moves.'])]);
    await message.receive({ type: 'edit', text: 'old text' });
    message.posted.length = 0;
    await message.receive({ type: 'generate' });
    const parts = message.posted.filter((each) => each.type === 'generating').map((each) => each.text);
    assert.deepEqual(parts, ['Add ', 'Add the parser', 'Add the parser\n\nWhy it moves.'], JSON.stringify(message.posted));
    // The page replaces its text as an edit of its own (Ctrl+Z gives back 'old text').
    const done = message.posted.find((each) => each.type === 'generated');
    assert.deepEqual(done, { type: 'generated', text: 'Add the parser\n\nWhy it moves.', replace: true });
    assert.equal(last(message.posted)?.text, 'Add the parser\n\nWhy it moves.');
    assert.equal(last(message.posted)?.generate?.running, false);
    assert.match(last(message.posted)?.generate?.tip ?? '', /Reads staged changes/);
  });

  it('reads the staged change when something is staged, else every change and the untracked names', async () => {
    write('README.md', 'scratch\n\nunstaged line\n');
    write('fresh.txt', 'new\n');
    await (await api()).repositories.rescan();
    const asking = model(['Update the readme']);
    const message = await offer([asking]);
    assert.match(last(message.posted)?.generate?.tip ?? '', /Reads all changes, nothing is staged/);
    await message.receive({ type: 'generate' });
    assert.match(asking.asked[0] ?? '', /\+unstaged line/, asking.asked[0]);
    assert.match(asking.asked[0] ?? '', /New files, not yet tracked:\n {2}fresh\.txt/);
    // Staged now: only that.
    write('staged.txt', 'only this\n');
    git('add', 'staged.txt');
    await (await api()).repositories.rescan();
    await message.receive({ type: 'generate' });
    assert.match(asking.asked[1] ?? '', /\+only this/);
    assert.doesNotMatch(asking.asked[1] ?? '', /unstaged line|fresh\.txt/);
  });

  it('reads the amended commit\'s own change too with Amend on', async () => {
    write('amended.txt', 'in HEAD\n');
    git('add', 'amended.txt');
    git('commit', '-q', '-m', 'the commit to amend');
    await (await api()).repositories.rescan();
    const asking = model(['Add amended.txt']);
    const message = await offer([asking]);
    await message.receive({ type: 'amend' });
    try {
      await message.receive({ type: 'generate' });
      assert.match(asking.asked[0] ?? '', /\+in HEAD/, asking.asked[0]);
    } finally {
      await message.receive({ type: 'amend' });
    }
  });

  it('stays, off, with a tooltip saying why when no model is offered', async () => {
    const message = await offer([]);
    const state = last(message.posted)?.generate;
    assert.equal(state?.offered, false);
    assert.match(state?.tip ?? '', /no language model is available/);
    await message.receive({ type: 'edit', text: 'kept' });
    await message.receive({ type: 'generate' });
    assert.equal(last(message.posted)?.text, 'kept');
  });

  it('puts the earlier text back on Cancel', async () => {
    const message = await offer([model(['one '], true)]);
    await message.receive({ type: 'edit', text: 'before' });
    message.posted.length = 0;
    const run = message.receive({ type: 'generate' });
    await waitFor(() => message.posted.some((each) => each.type === 'generating'), 'the first part');
    await message.receive({ type: 'cancel' });
    await run;
    assert.deepEqual(message.posted.find((each) => each.type === 'generated'), { type: 'generated', text: 'before', replace: false });
    assert.equal(last(message.posted)?.text, 'before');
    assert.equal(last(message.posted)?.generate?.error, null);
  });

  it('runs from the palette with the model chosen by Select Commit Message Model…, and keeps that choice', async () => {
    const first = { ...model(['From the first']), id: 'first', name: 'First' };
    const second = { ...model(['From the second']), id: 'second', name: 'Second' };
    const message = await offer([first, second]);
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showQuickPick;
    const offered: string[] = [];
    window.showQuickPick = async (items: readonly { label: string }[]) => {
      offered.push(...items.map((each) => each.label));
      return items[1];
    };
    try {
      await vscode.commands.executeCommand('gongjubao.selectCommitMessageModel');
      assert.deepEqual(offered, ['First', 'Second']);
      offered.length = 0;
      await vscode.commands.executeCommand('gongjubao.generateCommitMessage');
      assert.deepEqual(offered, [], 'the kept choice was asked for again');
      assert.equal(last(message.posted)?.text, 'From the second');
    } finally {
      window.showQuickPick = saved;
    }
  });

  it('says a failure under the field and keeps the text', async () => {
    const message = await offer([model([], false, new Error('the model is busy'))]);
    await message.receive({ type: 'edit', text: 'mine' });
    await message.receive({ type: 'generate' });
    assert.match(last(message.posted)?.generate?.error ?? '', /Could not generate the commit message: the model is busy/);
    assert.equal(last(message.posted)?.text, 'mine');
    // An edit clears it.
    await message.receive({ type: 'edit', text: 'mine!' });
    assert.equal(last(message.posted)?.generate?.error, null);
  });

  // "I clicked on ai comment generator and it did nothing". Two ways a run ended with nothing said: an
  // answer that is empty once cleaned replaced the text with nothing, and a failure while choosing the model went to
  // the queue's console.warn. Each now says why under the field and keeps the text.
  it('says so when the model answers nothing, and keeps the text', async () => {
    const message = await offer([model(['  ', '\n', '```\n```'])]);
    await message.receive({ type: 'edit', text: 'mine' });
    await message.receive({ type: 'generate' });
    assert.equal(last(message.posted)?.text, 'mine', 'the empty answer took the text');
    assert.match(last(message.posted)?.generate?.error ?? '', /Test Model gave no message/);
  });

  // "ai commit message doesn't work with any model", "Auto gave no message". The answer had no text
  // part; what it had instead was dropped unseen. Now the Output channel says which parts came and the usage, and a
  // model that only reasoned is told apart.
  it('says a model only reasoned, and logs the parts and usage, when no text comes', async () => {
    const thinking = { value: 'Looking at the change', id: 'think-1', metadata: {} };
    const usage = new vscode.LanguageModelDataPart(new TextEncoder().encode('{"completion_tokens":64,"completion_tokens_details":{"reasoning_tokens":64}}'), 'usage');
    const message = await offer([model([], false, undefined, [thinking, usage])]);
    await message.receive({ type: 'edit', text: 'mine' });
    const logged = await logging(message, () => message.receive({ type: 'generate' }));
    assert.equal(last(message.posted)?.text, 'mine');
    assert.match(last(message.posted)?.generate?.error ?? '', /Test Model only reasoned and gave no message\. Try again, or select another model\. Show Log has the model's reply\./);
    assert.equal(logged.length, 1, JSON.stringify(logged));
    assert.match(logged[0]?.[0] ?? '', /^Generate: Test Model \(vendor test, family test-family, id test-model\); prompt \d+ characters; request sent: yes; parts: reasoning ×1, usage ×1; outcome: reasoned; error: none; \d+ ms; usage \{"completion_tokens":64/);
    assert.equal(logged[0]?.[1], true);
  });

  // A run that ends without a message must say why: every run writes one line, and each way of ending says something
  // different under the field.
  it('logs one line for every run, a message too, and says "sent nothing back" for an answer with no parts', async () => {
    const message = await offer([model(['Add the parser'])]);
    const good = await logging(message, () => message.receive({ type: 'generate' }));
    // Gate Q: the page's own edit of the answer first; 'mine' comes after it, as typing would.
    await settled(message);
    assert.equal(good.length, 1, JSON.stringify(good));
    assert.match(good[0]?.[0] ?? '', /request sent: yes; parts: text ×1; outcome: message; error: none; \d+ ms\.$/);
    assert.equal(good[0]?.[1], false, 'a message is no warning');
    message.generator!.models = { select: async () => [model([])], onDidChange: new vscode.EventEmitter<void>().event };
    await message.receive({ type: 'edit', text: 'mine' });
    const none = await logging(message, () => message.receive({ type: 'generate' }));
    assert.match(last(message.posted)?.generate?.error ?? '', /^Test Model sent nothing back, not even token usage\. Try again, or select another model\. Show Log has the model's reply\.$/);
    assert.match(none[0]?.[0] ?? '', /request sent: yes; parts: none; outcome: nothing; error: none;/);
    assert.equal(last(message.posted)?.text, 'mine');
  });

  it('logs a request that threw at once as not sent, with its error', async () => {
    const message = await offer([model([], false, new Error('the model is busy'))]);
    const logged = await logging(message, () => message.receive({ type: 'generate' }));
    assert.match(last(message.posted)?.generate?.error ?? '', /Could not generate the commit message: the model is busy/);
    assert.equal(logged.length, 1, JSON.stringify(logged));
    assert.match(logged[0]?.[0] ?? '', /request sent: no; parts: none; outcome: failed; error: the model is busy;/);
    assert.equal(logged[0]?.[1], true);
  });

  it('sends nothing with a token already cancelled, and logs it as cancelled, not as the model\'s silence', async () => {
    const asking = model(['Unused']);
    const message = await offer([asking]);
    const cancelled = new vscode.CancellationTokenSource();
    cancelled.cancel();
    let answer: { text: string; outcome: string } | undefined;
    const logged = await logging(message, async () => { answer = await message.generator!.generate(asking, false, () => undefined, cancelled.token); });
    cancelled.dispose();
    assert.deepEqual(answer, { text: '', outcome: 'cancelled' });
    assert.deepEqual(asking.asked, [], 'the request was sent');
    assert.match(logged[0]?.[0] ?? '', /request sent: no; parts: none; outcome: cancelled; error: none;/);
    assert.equal(logged[0]?.[1], false);
  });

  it('Show Log under the field opens the Output channel', async () => {
    const message = await view();
    const shown: number[] = [];
    const saved = message.generator!.showLog;
    message.generator!.showLog = () => shown.push(1);
    try {
      await message.receive({ type: 'showLog' });
    } finally {
      message.generator!.showLog = saved;
    }
    assert.deepEqual(shown, [1]);
  });

  // A log line such as "GPT-5.6 Sol (copilotcli/gpt-5.6-sol) gave no text; it sent nothing": the Copilot CLI
  // agent's models (vendor copilotcli) answer an extension's request with nothing, and its "Auto" shares Copilot's id.
  describe('the agents\' models', () => {
    const window = vscode.window as unknown as Record<string, unknown>;
    let pick: unknown;
    let info: unknown;
    const picked: string[][] = [];
    const said: string[] = [];
    beforeEach(() => {
      pick = window.showQuickPick;
      info = window.showInformationMessage;
      picked.length = 0;
      said.length = 0;
      window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    });
    afterEach(() => {
      window.showQuickPick = pick;
      window.showInformationMessage = info;
    });
    const agent = (id: string, name: string) => ({ ...model([]), id, name, vendor: 'copilotcli' });
    const copilot = (id: string, name: string, answer: string) => ({ ...model([answer]), id, name, vendor: 'copilot' });
    const keep = (message: View, key: string) =>
      (message.generator as unknown as { storage: vscode.Memento }).storage.update('gongjubao.commitMessageModel', key);

    it('uses Copilot\'s Auto, never the agent\'s Auto with the same id, and asks nothing', async () => {
      const cliAuto = agent('auto', 'Auto');
      const message = await offer([cliAuto, copilot('auto', 'Auto', 'From Copilot'), agent('gpt-5.6-sol', 'GPT-5.6 Sol')]);
      await keep(message, 'auto');
      window.showQuickPick = async (items: readonly { label: string }[]) => { picked.push(items.map((each) => each.label)); return undefined; };
      await message.receive({ type: 'generate' });
      assert.equal(last(message.posted)?.text, 'From Copilot');
      assert.deepEqual(cliAuto.asked, [], 'the agent\'s Auto was asked');
      assert.deepEqual(picked, []);
      assert.deepEqual(said, []);
    });

    it('leaves the agent\'s models out of Select Model…', async () => {
      const message = await offer([agent('auto', 'Auto'), copilot('auto', 'Auto', 'x'), agent('gpt-5.6-sol', 'GPT-5.6 Sol'), copilot('gpt-4.1', 'GPT-4.1', 'y')]);
      window.showQuickPick = async (items: readonly { label: string; description?: string }[]) => {
        picked.push(items.map((each) => `${each.label} ${(each.description ?? '').split(',')[0]}`));
        return undefined;
      };
      await message.receive({ type: 'selectModel' });
      assert.deepEqual(picked, [['Auto copilot', 'GPT-4.1 copilot']]);
    });

    it('says a kept agent model cannot write commit messages, asks again and keeps the new choice', async () => {
      const sol = agent('gpt-5.6-sol', 'GPT-5.6 Sol');
      const message = await offer([sol, copilot('gpt-4.1', 'GPT-4.1', 'From GPT-4.1')]);
      await keep(message, 'copilotcli/gpt-5.6-sol');
      window.showQuickPick = async (items: readonly { label: string }[]) => { picked.push(items.map((each) => each.label)); return items[0]; };
      await message.receive({ type: 'generate' });
      assert.deepEqual(said, ['GPT-5.6 Sol (copilotcli) cannot write commit messages: it answers only in its own agent sessions. Select another model.']);
      assert.deepEqual(picked, [['GPT-4.1']]);
      assert.deepEqual(sol.asked, []);
      assert.equal(last(message.posted)?.text, 'From GPT-4.1');
      // Kept: the next run asks nothing.
      await message.receive({ type: 'generate' });
      assert.equal(picked.length, 1);
      assert.equal(said.length, 1);
    });

    it('keeps Generate off when only the agent\'s models are offered', async () => {
      const message = await offer([agent('auto', 'Auto'), agent('gpt-5.6-sol', 'GPT-5.6 Sol')]);
      assert.equal(last(message.posted)?.generate?.offered, false);
      assert.match(last(message.posted)?.generate?.tip ?? '', /no language model is available/);
    });
  });

  it('says so when choosing the model fails, rather than nothing', async () => {
    const message = await offer([model(['Unused'])]);
    message.generator!.models = { select: async () => { throw new Error('the provider is gone'); }, onDidChange: new vscode.EventEmitter<void>().event };
    await message.receive({ type: 'edit', text: 'mine' });
    await message.receive({ type: 'generate' });
    assert.match(last(message.posted)?.generate?.error ?? '', /Could not generate the commit message: the provider is gone/);
    assert.equal(last(message.posted)?.text, 'mine');
  });

  // A menu at Generate's right with Select Model and Default Prompt.
  it('Select Model… offers every model and marks the current one', async () => {
    const first = { ...model(['From the first']), id: 'first', name: 'First' };
    const second = { ...model(['From the second']), id: 'second', name: 'Second' };
    const message = await offer([first, second]);
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showQuickPick;
    let offered: { label: string; description?: string }[] = [];
    window.showQuickPick = async (items: readonly { label: string; description?: string }[]) => {
      offered = [...items];
      return items[1];
    };
    try {
      await message.receive({ type: 'selectModel' });
      await message.receive({ type: 'selectModel' });
      assert.deepEqual(offered.map((each) => [each.label, /current/.test(each.description ?? '')]), [['First', false], ['Second', true]]);
    } finally {
      window.showQuickPick = saved;
    }
  });

  it('Default Prompt… opens its setting, and Generate asks with that instruction', async () => {
    const setting = () => vscode.workspace.getConfiguration('gongjubao');
    const commands = vscode.commands as unknown as Record<string, unknown>;
    const execute = commands.executeCommand as typeof vscode.commands.executeCommand;
    const opened: unknown[][] = [];
    commands.executeCommand = (id: string, ...args: unknown[]) =>
      id === 'workbench.action.openSettings' ? (opened.push(args), Promise.resolve()) : execute(id, ...args);
    try {
      await (await view()).receive({ type: 'defaultPrompt' });
    } finally {
      commands.executeCommand = execute;
    }
    assert.deepEqual(opened, [['@id:gongjubao.commitMessagePrompt']]);
    write('parser.ts', 'export const parse = 2;\n');
    git('add', 'parser.ts');
    await (await api()).repositories.rescan();
    const asking = model(['Ajoute le parseur']);
    const message = await offer([asking]);
    await setting().update('commitMessagePrompt', 'Write it in French.', vscode.ConfigurationTarget.Global);
    try {
      await message.receive({ type: 'generate' });
      assert.match(asking.asked[0] ?? '', /^Write it in French\.\n/);
      assert.doesNotMatch(asking.asked[0] ?? '', /imperative mood/);
      assert.match(asking.asked[0] ?? '', /parse = 2/);
    } finally {
      await setting().update('commitMessagePrompt', undefined, vscode.ConfigurationTarget.Global);
    }
    // Empty again, the built-in instruction.
    await message.receive({ type: 'generate' });
    assert.match(asking.asked[1] ?? '', /^Write a git commit message/);
  });
});

describe('IT-CMT-044 — Sign-off signs the commit, never the message field', function () {
  this.timeout(60_000);
  const config = (section: string) => vscode.workspace.getConfiguration(section);
  let ident = '';
  const signOffs = (text: string) => text.split('\n').filter((line) => line === `Signed-off-by: ${ident}`).length;

  /** Stage `file`, type `subject`, click the box `clicks` times and commit; every text the field showed, and the commit's message. */
  async function commit(file: string, subject: string, clicks = 0): Promise<{ shown: string[]; body: string }> {
    const message = await view();
    write(file, `${file}\n`);
    git('add', file);
    await (await api()).repositories.rescan();
    await message.receive({ type: 'edit', text: subject });
    for (let click = 0; click < clicks; click += 1) await message.receive({ type: 'signOff' });
    const shown = message.posted.filter((each) => each.type === 'state').map((each) => each.text ?? '');
    await vscode.commands.executeCommand('gongjubao.commit');
    return { shown, body: git('log', '-1', '--format=%B').trim() };
  }

  beforeEach(async () => {
    await reset();
    ident = git('var', 'GIT_COMMITTER_IDENT').replace(/ \d+ [+-]\d{4}\s*$/, '');
    const message = await view();
    await message.receive({ type: 'edit', text: '' });
    message.posted.length = 0;
  });
  afterEach(async () => {
    await config('git').update('alwaysSignOff', undefined, vscode.ConfigurationTarget.Workspace);
  });

  it('commits with no trailer and the box unticked with the default settings', async () => {
    const { body } = await commit('plain.txt', 'Add plain.txt');
    assert.equal(body, 'Add plain.txt');
    assert.equal(last((await view()).posted)?.signedOff, false);
  });

  it('ticked, commits with exactly one Signed-off-by that the field never showed; unticked again, none', async () => {
    const message = await view();
    const signed = await commit('signed.txt', 'Add signed.txt', 1);
    assert.equal(signed.body, `Add signed.txt\n\nSigned-off-by: ${ident}`);
    assert.ok(signed.shown.length > 0 && signed.shown.every((text) => !text.includes('Signed-off-by:')), JSON.stringify(signed.shown));
    message.posted.length = 0;
    const unsigned = await commit('unsigned.txt', 'Add unsigned.txt', 2);
    assert.equal(unsigned.body, 'Add unsigned.txt');
  });

  it('starts ticked with gongjubao.signOffCommits, the field clean', async () => {
    await config('gongjubao').update('signOffCommits', true, vscode.ConfigurationTarget.Workspace);
    const message = await view();
    await message.receive({ type: 'edit', text: 'x' });
    await waitFor(() => last(message.posted)?.signedOff === true, `signOffCommits ticks the box: ${JSON.stringify(last(message.posted))}`);
    const { shown, body } = await commit('setting.txt', 'Add setting.txt');
    assert.equal(body, `Add setting.txt\n\nSigned-off-by: ${ident}`);
    assert.ok(shown.every((text) => !text.includes('Signed-off-by:')), JSON.stringify(shown));
  });

  it('does not tick the box for VS Code\'s git.alwaysSignOff: only signOffCommits counts', async () => {
    await config('git').update('alwaysSignOff', true, vscode.ConfigurationTarget.Workspace);
    const message = await view();
    await message.receive({ type: 'edit', text: 'x' });
    assert.equal(last(message.posted)?.signedOff, false, 'the box is not ticked');
    const { body } = await commit('always.txt', 'Add always.txt');
    assert.equal(body, 'Add always.txt');
  });

  it('amends a signed-off commit with the setting off: the box off, the trailer gone', async () => {
    const message = await view();
    await commit('amended.txt', 'Add amended.txt', 1);
    assert.equal(signOffs(git('log', '-1', '--format=%B')), 1, 'the control: HEAD is signed off');
    message.posted.length = 0;
    await message.receive({ type: 'amend' });
    await waitFor(() => last(message.posted)?.amend === true, 'Amend on');
    assert.equal(last(message.posted)?.text, 'Add amended.txt', 'the field without the trailer');
    assert.equal(last(message.posted)?.signedOff, false, 'the box follows the setting');
    await message.receive({ type: 'edit', text: 'Add amended.txt, amended' });
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('log', '-1', '--format=%B').trim(), 'Add amended.txt, amended');
  });

  it('amends a signed-off commit with the setting on: the box ticked, exactly one trailer', async () => {
    const message = await view();
    await commit('kept.txt', 'Add kept.txt', 1);
    await config('gongjubao').update('signOffCommits', true, vscode.ConfigurationTarget.Workspace);
    message.posted.length = 0;
    await message.receive({ type: 'amend' });
    await waitFor(() => last(message.posted)?.amend === true, 'Amend on');
    assert.equal(last(message.posted)?.text, 'Add kept.txt', 'the field without the trailer');
    assert.equal(last(message.posted)?.signedOff, true, 'the box follows the setting');
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('log', '-1', '--format=%B').trim(), `Add kept.txt\n\nSigned-off-by: ${ident}`);
  });

  it('a message from Up and Down comes in without the user\'s own trailer; the box stays off', async () => {
    const message = await view();
    // A message typed with the trailer and committed with the box off: kept for Up and Down as it was typed.
    await commit('typed.txt', `Add typed.txt\n\nSigned-off-by: ${ident}`);
    write('next.txt', 'next\n');
    git('add', 'next.txt');
    await (await api()).repositories.rescan();
    await message.receive({ type: 'edit', text: '' });
    message.posted.length = 0;
    await message.receive({ type: 'history', step: 'older' });
    await waitFor(() => last(message.posted)?.text?.startsWith('Add typed.txt') === true, 'the remembered message');
    assert.equal(last(message.posted)?.text, 'Add typed.txt', 'the field without the trailer');
    assert.equal(last(message.posted)?.signedOff, false, 'the box is off');
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('log', '-1', '--format=%B').trim(), 'Add typed.txt');
  });

  it('Insert from History drops a trailer of another name; it is not committed as text', async () => {
    write('other.txt', 'other\n');
    git('add', 'other.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'Add other.txt', '-m', 'Signed-off-by: Robert Meier <robert@example.com>');
    write('again.txt', 'again\n');
    git('add', 'again.txt');
    await (await api()).repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: readonly unknown[]) => items[0];
    try {
      await vscode.commands.executeCommand('gongjubao.insertMessageFromHistory');
    } finally {
      window.showQuickPick = pick;
    }
    const message = await view();
    await message.receive({ type: 'ready' });
    assert.equal(last(message.posted)?.text, 'Add other.txt', 'the field without the trailer');
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('log', '-1', '--format=%B').trim(), 'Add other.txt');
  });

  it('a draft that comes into the tab loses its Signed-off-by lines, any name', async () => {
    const message = await view();
    write('draft.txt', 'draft\n');
    git('add', 'draft.txt');
    await (await api()).repositories.rescan();
    await message.receive({ type: 'edit', text: `Add draft.txt\n\nSigned-off-by: Robert Meier <robert@example.com>\nSigned-off-by: ${ident}` });
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const tab = vscode.window.activeTextEditor?.document;
    assert.equal(tab?.getText().trimEnd(), 'Add draft.txt', 'the tab without the trailers');
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('log', '-1', '--format=%B').trim(), 'Add draft.txt');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });
});

describe('IT-CMT-050 — the message view\'s Commit split button', function () {
  this.timeout(60_000);
  const commands = vscode.commands as unknown as Record<string, unknown>;
  const saved = commands.executeCommand;
  const ran: string[] = [];

  beforeEach(async () => {
    await reset();
    ran.length = 0;
    commands.executeCommand = async (id: string, ...rest: unknown[]) => {
      if (id.startsWith('gongjubao.commit')) {
        ran.push(id);
        return undefined;
      }
      return (saved as typeof vscode.commands.executeCommand)(id, ...rest);
    };
  });
  afterEach(() => {
    commands.executeCommand = saved;
  });

  it('runs plain Commit from its main part and the push ones only from its menu', async () => {
    const message = await view();
    await message.receive({ type: 'commit' });
    await message.receive({ type: 'commit', then: 'push' });
    await message.receive({ type: 'commit', then: 'forcePush' });
    assert.deepEqual(ran, ['gongjubao.commit', 'gongjubao.commitAndPush', 'gongjubao.commitAndForcePush']);
  });

  it('turns Commit and Force Push off on a protected branch, saying why, and on elsewhere', async () => {
    const message = await view();
    await message.receive({ type: 'ready' });
    assert.match(last(message.posted)?.forceOff ?? '', /^main is a protected branch/);
    git('checkout', '-q', '-b', 'it-050-topic');
    try {
      await (await api()).repositories.rescan();
      await message.receive({ type: 'ready' });
      assert.equal(last(message.posted)?.forceOff, null);
    } finally {
      git('checkout', '-q', 'main');
      git('branch', '-q', '-D', 'it-050-topic');
    }
  });
});

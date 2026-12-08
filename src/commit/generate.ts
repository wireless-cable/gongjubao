import * as vscode from 'vscode';
import type { RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';
import { answersPlainRequests, cleanGenerated, emptyTreeArgs, generateDiffArgs, generateOutcome, generatePrompt, keptModel, modelKey, type GenerateOutcome, type GenerateScope } from '../core/commit/generate';

/** The parts of a chat model this uses; tier 2 hands in its own (no provider ships with VS Code). */
export type ChatModel = Pick<vscode.LanguageModelChat, 'id' | 'name' | 'vendor' | 'family' | 'sendRequest'>;

export interface ModelSource {
  select(): Thenable<readonly ChatModel[]>;
  readonly onDidChange: vscode.Event<void>;
}

const MODEL_KEY = 'gongjubao.commitMessageModel';

const plain = (models: readonly ChatModel[]): ChatModel[] => models.filter((each) => answersPlainRequests(each.vendor));

/** What `generate` answers: the message, and how the run ended. */
export interface Generated { text: string; outcome: GenerateOutcome }

/** A response part by kind, for the log: VS Code's thinking part is a proposal, so it is known by its shape. */
function kindOf(part: unknown): string {
  if (part instanceof vscode.LanguageModelToolCallPart) return 'tool call';
  if (part instanceof vscode.LanguageModelDataPart) return part.mimeType;
  return typeof part === 'object' && part !== null && 'value' in part && 'id' in part ? 'reasoning' : 'unknown';
}

/**
 * REQ-CMT-048: the commit message written by a chat model VS Code offers, chosen once.
 * What it reads is what Commit would commit: the staged change, or every tracked
 * change and the untracked names when nothing is staged; with Amend, against HEAD's parent.
 */
export class CommitMessageGenerator {
  models: ModelSource = { select: () => vscode.lm.selectChatModels(), onDidChange: vscode.lm.onDidChangeChatModels };
  /** One line per Generate, to the GongJuBao Output channel (`failed`: as a warning); tier 2 reads it. */
  log: (line: string, failed: boolean) => void = () => undefined;
  /** Shows that channel: the error box's Show Log. */
  showLog: () => void = () => undefined;

  constructor(private readonly repositories: RepositoryManager, private readonly storage: vscode.Memento) {}

  /** What the model would read now: by the first repository's staged entries, as the message editor's one. */
  scope(): GenerateScope {
    const entries = this.repositories.all[0]?.state.status.entries ?? [];
    return entries.some((entry) => entry.staged !== 'unmodified' && entry.staged !== 'untracked') ? 'staged' : 'all';
  }

  /** The models offered that answer a plain request (not the agents' own, which answer nothing or throw). */
  async usable(): Promise<readonly ChatModel[]> {
    return plain(await this.models.select());
  }

  /** The kept model when it is still offered, the only one, or the one picked now (and kept); the kept one marked current. */
  async model(choose = false): Promise<ChatModel | undefined> {
    const offered = await this.models.select();
    const models = plain(offered);
    if (models.length === 0) {
      // Select Model with nothing to pick says so rather than nothing.
      if (choose) void safeWindow.showInformationMessage(vscode.l10n.t('No language model is available. Install an extension that provides one, such as GitHub Copilot.'));
      return undefined;
    }
    const stored = this.storage.get<string>(MODEL_KEY);
    const kept = keptModel(models, stored);
    if (kept && !choose) return kept;
    // A choice kept from an agent's models (Copilot CLI's) is said, then asked again.
    const lost = kept ? undefined : keptModel(offered, stored);
    if (lost && !choose) {
      void safeWindow.showInformationMessage(vscode.l10n.t('{0} ({1}) cannot write commit messages: it answers only in its own agent sessions. Select another model.', lost.name, lost.vendor));
    }
    if (models.length === 1 && !choose && !lost) return models[0];
    const picked = await vscode.window.showQuickPick(
      models.map((each) => ({ label: each.name, description: each === kept ? vscode.l10n.t('{0}, current', each.vendor) : each.vendor, model: each })),
      { title: vscode.l10n.t('Select Commit Message Model'), placeHolder: vscode.l10n.t('Select the model that writes commit messages') });
    if (!picked) return undefined;
    await this.storage.update(MODEL_KEY, modelKey(picked.model));
    return picked.model;
  }

  /** The request's text: the instruction and the change. */
  async prompt(amend: boolean): Promise<string> {
    const repository = this.repositories.all[0];
    if (!repository) throw new Error(vscode.l10n.t('There is no repository to commit to.'));
    const git = this.repositories.git;
    const cwd = repository.root;
    const verify = async (rev: string) => (await git.textOrNull(['rev-parse', '--verify', '-q', rev], { cwd }))?.trim() || null;
    const base = (amend ? await verify('HEAD~1') : await verify('HEAD')) ?? (await git.text(emptyTreeArgs(), { cwd })).trim();
    const scope = this.scope();
    const diff = await git.text(generateDiffArgs(scope, base), { cwd });
    const untracked = scope === 'all'
      ? repository.state.status.entries.filter((entry) => entry.unstaged === 'untracked').map((entry) => entry.path)
      : [];
    return generatePrompt(diff, untracked, undefined, vscode.workspace.getConfiguration('gongjubao').get<string>('commitMessagePrompt', ''));
  }

  /**
   * Streams the message to `part` (the text so far) and answers the whole of it, cleaned, and how the run ended.
   * Every run writes one line to the log, whatever the outcome: the model, whether the request was sent,
   * the parts by kind, the error, the time, so "gave no message" can be told apart on the user's machine.
   */
  async generate(model: ChatModel, amend: boolean, part: (text: string) => void, token: vscode.CancellationToken): Promise<Generated> {
    const started = Date.now();
    const parts = new Map<string, number>();
    let text = '';
    let usage = '';
    let error: string | undefined;
    let sent = false;
    let asked = 0;
    let outcome: GenerateOutcome;
    try {
      const prompt = await this.prompt(amend);
      asked = prompt.length;
      // A run cancelled before the request (Cancel while git was read) sends nothing.
      if (!token.isCancellationRequested) {
        const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)],
          { justification: vscode.l10n.t('To write the commit message from the change being committed.') }, token);
        sent = true;
        for await (const each of response.stream) {
          if (token.isCancellationRequested) break;
          const kind = each instanceof vscode.LanguageModelTextPart ? 'text' : kindOf(each);
          parts.set(kind, (parts.get(kind) ?? 0) + 1);
          if (each instanceof vscode.LanguageModelTextPart) {
            text += each.value;
            part(text);
          } else if (kind === 'usage') usage = new TextDecoder().decode((each as vscode.LanguageModelDataPart).data);
        }
      }
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.message : String(thrown);
      throw thrown;
    } finally {
      outcome = generateOutcome({ text, parts, usage, error, cancelled: token.isCancellationRequested });
      const counted = [...parts].map(([kind, count]) => `${kind} ×${count}`).join(', ') || 'none';
      this.log(`Generate: ${model.name} (vendor ${model.vendor}, family ${model.family}, id ${model.id}); prompt ${asked} characters; `
        + `request sent: ${sent ? 'yes' : 'no'}; parts: ${counted}; outcome: ${outcome}; error: ${error ?? 'none'}; ${Date.now() - started} ms`
        + `${usage ? `; usage ${usage}` : ''}.`, outcome !== 'message' && outcome !== 'cancelled');
    }
    return { text: cleanGenerated(text), outcome };
  }
}

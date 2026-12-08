/**
 * REQ-CMT-048: what the language model reads to write the commit message, and what is kept of
 * its answer. Pure: the adapter runs the git commands and the model.
 */

/** What the model reads: what is staged, else every tracked change; with Amend, against HEAD's parent. */
export type GenerateScope = 'staged' | 'all';

/**
 * The `git diff` that shows what the model reads. `base` is HEAD, or for an amend HEAD's parent; with neither
 * (no commit yet, or amending a root commit) the repository's empty tree, from `emptyTreeArgs`.
 */
export function generateDiffArgs(scope: GenerateScope, base: string): string[] {
  return ['diff', ...(scope === 'staged' ? ['--cached'] : []), '--no-color', '--no-ext-diff', '--end-of-options', base];
}

/** The empty tree's id in the repository's own object format (REQ-GIT-050: never a SHA-1 constant). */
export function emptyTreeArgs(): string[] {
  return ['hash-object', '-t', 'tree', '/dev/null'];
}

/** ponytail: a fixed character cap, not the model's token count; `countTokens` per model if answers come back cut. */
export const DIFF_LIMIT = 60_000;

/** The built-in instruction, used while `gongjubao.commitMessagePrompt` is empty. */
export const DEFAULT_INSTRUCTION = [
  'Write a git commit message for the change below.',
  'The first line is a summary of at most 72 characters in the imperative mood ("Add", "Fix", not "Added").',
  'Add a blank line and a short body only when the summary cannot say why. Answer with the message alone: no quotes, no code fences, no comments.',
].join('\n');

/** The request: the instruction (the built-in one when blank), then the change, cut at `limit` characters and saying so. */
export function generatePrompt(diff: string, untracked: readonly string[], limit = DIFF_LIMIT, instruction = ''): string {
  const cut = diff.length > limit;
  return [
    instruction.trim() || DEFAULT_INSTRUCTION,
    '',
    ...(untracked.length > 0 ? ['New files, not yet tracked:', ...untracked.map((path) => `  ${path}`), ''] : []),
    cut ? `${diff.slice(0, limit)}\n[the rest of the change is left out: ${diff.length - limit} more characters]` : diff,
  ].join('\n');
}

/** The model's answer as a message: a code fence around it taken off, the ends trimmed. */
export function cleanGenerated(text: string): string {
  const fenced = /^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(text);
  return (fenced ? fenced[1] as string : text).trim();
}

/**
 * How a Generate run ended, each said differently under the field: the message; Cancel, or a token
 * already cancelled so that nothing was sent; an error; or no text, told apart by what came instead.
 */
export type GenerateOutcome = 'message' | 'cancelled' | 'failed' | 'reasoned' | 'nothing' | 'other';

/** What a run saw: the text, every part counted by kind (`text` included), the usage data, an error. */
export interface GenerateRun {
  readonly text: string;
  readonly parts: ReadonlyMap<string, number>;
  readonly usage: string;
  readonly error?: string | undefined;
  readonly cancelled: boolean;
}

export function generateOutcome(run: GenerateRun): GenerateOutcome {
  if (run.error !== undefined) return 'failed';
  if (run.cancelled) return 'cancelled';
  if (cleanGenerated(run.text) !== '') return 'message';
  // ponytail: Copilot's usage JSON (`completion_tokens_details.reasoning_tokens`) read by pattern; other providers' usage only logged.
  if (run.parts.has('reasoning') || /"reasoning_tokens":\s*[1-9]/.test(run.usage)) return 'reasoned';
  return run.parts.size === 0 ? 'nothing' : 'other';
}

/** A chat model as far as choosing one goes. */
export interface ModelRef { readonly id: string; readonly vendor: string }

/**
 * Whether a vendor's models answer an extension's plain request. Read in VS Code 1.146.0's bundle: Copilot
 * Chat's `copilotcli` provider (the Copilot CLI agent's models, "GPT-5.6 Sol", its own "Auto") answers every request
 * with an empty stream, and the agent hosts' (`agent-host-<agent>`, `remote-<authority>-<agent>`) throw "Agent-host
 * models do not support direct chat requests". They only work inside their own chat sessions.
 * ponytail: vendor names as VS Code 1.146 makes them; a new agent vendor needs adding here.
 */
export function answersPlainRequests(vendor: string): boolean {
  return vendor !== 'copilotcli' && !vendor.startsWith('agent-host-') && !vendor.startsWith('remote-');
}

/** The kept choice: vendor and id, since two vendors offer the same id (Copilot's "auto" and the CLI agent's). */
export function modelKey(model: ModelRef): string {
  return `${model.vendor}/${model.id}`;
}

/**
 * The kept model among `models`: by `modelKey`, or a choice kept as a bare id by 0.11.14 and earlier, then the first with that
 * id, Copilot's own first.
 */
export function keptModel<T extends ModelRef>(models: readonly T[], kept: string | undefined): T | undefined {
  if (!kept) return undefined;
  return models.find((each) => modelKey(each) === kept)
    ?? [...models].sort((a, b) => Number(b.vendor === 'copilot') - Number(a.vendor === 'copilot')).find((each) => each.id === kept);
}

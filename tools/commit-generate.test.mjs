/**
 * REQ-CMT-048: what the language model reads to write the commit message — UT-CMT-048.
 */
import { describe, it, expect } from 'vitest';
import { generateDiffArgs, generatePrompt, cleanGenerated, emptyTreeArgs, generateOutcome, answersPlainRequests, modelKey, keptModel } from '../src/core/commit/generate.ts';

/** @covers REQ-CMT-048, REQ-CMT-094 */
describe('UT-CMT-048 — what the model reads, and what is kept of its answer', () => {
  it('reads the staged diff, or every tracked change, against HEAD or for an amend its parent', () => {
    expect(generateDiffArgs('staged', 'HEAD')).toEqual(['diff', '--cached', '--no-color', '--no-ext-diff', '--end-of-options', 'HEAD']);
    expect(generateDiffArgs('all', 'HEAD~1')).toEqual(['diff', '--no-color', '--no-ext-diff', '--end-of-options', 'HEAD~1']);
    // No commit yet, or amending the root commit: against the empty tree, asked of git in the repository's format.
    expect(emptyTreeArgs()).toEqual(['hash-object', '-t', 'tree', '/dev/null']);
  });

  it('asks for a message alone, names the untracked files, and says when the change was cut', () => {
    const prompt = generatePrompt('diff --git a/x b/x\n+one\n', ['new.txt']);
    expect(prompt).toMatch(/^Write a git commit message/);
    expect(prompt).toContain('New files, not yet tracked:\n  new.txt');
    expect(prompt.endsWith('diff --git a/x b/x\n+one\n')).toBe(true);
    const cut = generatePrompt('x'.repeat(30), [], 10);
    expect(cut).toContain(`${'x'.repeat(10)}\n[the rest of the change is left out: 20 more characters]`);
    expect(cut).not.toContain('x'.repeat(11));
  });

  it('asks with the user\'s instruction in place of the built-in one, and the built-in one when blank', () => {
    const own = generatePrompt('+one\n', [], undefined, 'Write it in French.');
    expect(own.startsWith('Write it in French.\n\n+one')).toBe(true);
    expect(own).not.toContain('imperative mood');
    expect(generatePrompt('+one\n', [], undefined, '  \n')).toMatch(/^Write a git commit message/);
  });

  it('takes a code fence off the answer and trims it, and leaves a plain one as it is', () => {
    expect(cleanGenerated('```\nFix the parser\n\nWhy.\n```\n')).toBe('Fix the parser\n\nWhy.');
    expect(cleanGenerated('```text\nAdd x\n```')).toBe('Add x');
    expect(cleanGenerated('  Add x\n\nBody ```code``` here\n')).toBe('Add x\n\nBody ```code``` here');
  });

  // "gave no message" with every model. Each way a run can end says something different.
  it('tells how a run ended: message, cancelled, failed, only reasoning, nothing at all, or other parts', () => {
    const run = (over) => generateOutcome({ text: '', parts: new Map(), usage: '', cancelled: false, ...over });
    expect(run({ text: 'Add x', parts: new Map([['text', 1]]) })).toBe('message');
    // No parts at all, not even usage.
    expect(run({})).toBe('nothing');
    // Only a thinking part, or usage that counts reasoning tokens.
    expect(run({ parts: new Map([['reasoning', 2]]) })).toBe('reasoned');
    expect(run({ parts: new Map([['usage', 1]]), usage: '{"completion_tokens_details":{"reasoning_tokens":64}}' })).toBe('reasoned');
    expect(run({ parts: new Map([['usage', 1]]), usage: '{"completion_tokens_details":{"reasoning_tokens":0}}' })).toBe('other');
    // Blank text, or a tool call.
    expect(run({ text: ' \n', parts: new Map([['text', 1]]) })).toBe('other');
    expect(run({ parts: new Map([['tool call', 1]]) })).toBe('other');
    // An immediate throw, before any part.
    expect(run({ error: 'the model is busy' })).toBe('failed');
    // A token already cancelled: nothing sent, and that is not a model's silence.
    expect(run({ cancelled: true })).toBe('cancelled');
    expect(run({ cancelled: true, error: 'Canceled' })).toBe('failed');
  });

  // "GPT-5.6 Sol (copilotcli/gpt-5.6-sol) gave no text; it sent nothing": the Copilot CLI
  // agent's models answer an extension's request with an empty stream (Copilot Chat 0.74.0, VS Code 1.146.0).
  it('leaves out the agents\' models and keeps a choice by vendor and id', () => {
    expect(['copilot', 'anthropic', 'openrouter', 'test'].every(answersPlainRequests)).toBe(true);
    expect(['copilotcli', 'agent-host-copilotcli', 'agent-host-claude', 'remote-localhost__8080-copilotcli'].some(answersPlainRequests)).toBe(false);
    const cli = { id: 'auto', vendor: 'copilotcli', name: 'Auto' };
    const copilot = { id: 'auto', vendor: 'copilot', name: 'Auto' };
    const sol = { id: 'gpt-5.6-sol', vendor: 'copilotcli' };
    expect(modelKey(copilot)).toBe('copilot/auto');
    expect(keptModel([cli, copilot], 'copilotcli/auto')).toBe(cli);
    expect(keptModel([cli, copilot], 'copilot/auto')).toBe(copilot);
    // A bare id kept before: Copilot's own first, whatever the order offered.
    expect(keptModel([cli, copilot], 'auto')).toBe(copilot);
    expect(keptModel([sol], 'gpt-5.6-sol')).toBe(sol);
    expect(keptModel([cli, copilot], undefined)).toBeUndefined();
    expect(keptModel([copilot], 'copilotcli/gpt-5.6-sol')).toBeUndefined();
  });
});

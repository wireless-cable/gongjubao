/**
 * Review mode: the page's view of a plan, built by the host. Text only: command lines
 * quoted and redacted word by word, messages localised by `render`, links by label (the host keeps
 * the targets), argv copied, never passed through.
 */

import type { Message } from '../l10n/message';
import { dryRunAllowed, type Plan, type PlanStep } from './plan';
import { STDIN_SHOWN, type PlanView, type StepView } from './protocol';
import { displayWords } from './quote';
import { redact } from '../git/redact';

/** A display-only step's stand-in for a value known only later: `<the stash step 1 makes>`. */
const PLACEHOLDER = /^<[^<>]+>$/;

/** Cc, Cf, Zl and Zp: control, format (bidi overrides and isolates among them) and line separators. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * Text as the page may draw it: every Cc/Cf/Zl/Zp character but a newline and a tab replaced by a
 * visible `⟨U+202E⟩`, so a bidi override in a rebase todo, a commit message, a path or an
 * environment value cannot make it read as something else.
 * The page draws each escape in the editor font.
 */
export function visible(text: string): string {
  return text.replace(INVISIBLE, (char) => (char === '\n' || char === '\t'
    ? char
    : `⟨U+${(char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}⟩`));
}

/** `visible`, with a newline and a tab escaped too: git data inside a sentence that stays on one line. */
export function visibleOnOneLine(text: string): string {
  return visible(text).replace(/[\n\t]/g, (char) => (char === '\n' ? '⟨U+000A⟩' : '⟨U+0009⟩'));
}

export function planView(plan: Plan, nonce: string, render: (m: Message) => string, options: {
  readonly executableFor: (step: PlanStep) => string;
  readonly batch: (index: number, of: number) => Message;
  readonly followup: (when: string, then: 'asks' | 'stops') => Message;
  readonly links: readonly string[];
  /** Whether the sandbox is there at all; `dryRunAllowed` decides for this plan. */
  readonly dryRun: boolean;
}): PlanView {
  const step = (each: PlanStep): StepView => ({
    title: each.title ? visible(render(each.title)) : plan.steps.length === 1 ? visible(render(plan.description.title)) : null,
    words: displayWords(options.executableFor(each), [...each.argv])
      .map((word, index) => (each.displayOnly === true && index > 0 && PLACEHOLDER.test(each.argv[index - 1] ?? '') ? visible(each.argv[index - 1] as string) : word)),
    ...(each.displayOnly === true ? {
      displayOnly: true,
      placeholders: each.argv.flatMap((arg, index) => (PLACEHOLDER.test(arg) ? [index + 1] : [])),
    } : {}),
    network: each.network,
    ...(each.stdin ? {
      stdin: {
        kind: each.stdin.kind,
        bytes: each.stdin.bytes,
        sha256: each.stdin.sha256,
        text: visible(each.stdin.text.slice(0, STDIN_SHOWN)),
        truncated: each.stdin.text.length > STDIN_SHOWN,
      },
    } : {}),
    env: Object.entries(each.env ?? {}).map(([key, value]) => visible(redact(`${key}=${value}`))),
    followups: [
      ...(each.note ? [visible(render(each.note))] : []),
      ...(each.mayBeFollowedBy ?? []).map((f) => visible(render(options.followup(render(f.when), f.then)))),
    ],
    tolerateFailure: each.tolerateFailure === true,
  });
  return {
    planId: plan.id,
    nonce,
    // Redacted too (REQ-GIT-023): a description can name a command's words, a push URL among them.
    title: visible(redact(render(plan.description.title))),
    what: visible(redact(render(plan.description.what))),
    how: plan.description.how ? visible(redact(render(plan.description.how))) : null,
    result: plan.description.result ? visible(redact(render(plan.description.result))) : null,
    generic: plan.description.generic,
    repository: visible(`${plan.repository.label} (${plan.repository.root})`),
    batch: plan.batch ? render(options.batch(plan.batch.index, plan.batch.of)) : null,
    steps: plan.steps.map(step),
    recovery: (plan.recovery ?? []).map(step),
    files: plan.touches.files.map((file) => visible(redact(file))),
    moreFiles: plan.touches.more,
    refs: plan.touches.refs.map(visible),
    // "origin · <url>"; the name alone when the URL could not be read.
    remote: plan.touches.remote ? visible(redact(plan.touches.remote.url ? `${plan.touches.remote.name} · ${plan.touches.remote.url}` : plan.touches.remote.name)) : null,
    outside: (plan.touches.outside ?? []).map(visible),
    hooks: plan.touches.hooks.map(visible),
    links: options.links.map(visible),
    notes: [],
    dryRun: dryRunAllowed(plan, options.dryRun),
    // REQ-CMT-095: the hooks Resume runs, by name (`git hook run --ignore-missing <name>`), before any has run.
    gate: plan.hookGate
      ? { state: 'pending', names: plan.steps.slice(0, plan.hookGate.count).map((each) => visible(each.argv[3] ?? '')), hooks: [], changed: [], message: null }
      : null,
  };
}

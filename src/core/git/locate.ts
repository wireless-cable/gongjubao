/**
 * Where the `git` executable comes from (REQ-ARC-022).
 *
 * The order is fixed: this extension's own override, then the built-in Git extension's
 * `git.path`, then `PATH`. Deciding is pure so it can be tested without a filesystem;
 * the caller supplies the candidates and an existence predicate.
 */

import { message, type Message } from '../l10n/message';

type GitPathSource = 'gongjubao.git.path' | 'git.path' | 'PATH';

interface LocateInput {
  /** `gongjubao.git.path`, the machine-scoped override. */
  override?: string | null | undefined;
  /** `git.path` from the built-in Git extension; VS Code allows a string or a list. */
  builtIn?: string | string[] | null | undefined;
  /** Candidates discovered on `PATH`, in order. */
  onPath?: readonly string[];
  /** Whether a candidate is an executable file. */
  exists: (path: string) => boolean;
}

export type LocateResult =
  | { found: true; path: string; source: GitPathSource }
  /** `message` is a pattern the adapter localises (REQ-A11Y-020). */
  | { found: false; tried: readonly string[]; message: Message };

const asList = (value: string | string[] | null | undefined): string[] => {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).filter((v) => typeof v === 'string' && v.length > 0);
};

export function locateGit(input: LocateInput): LocateResult {
  const tried: string[] = [];

  const candidates: Array<{ path: string; source: GitPathSource }> = [
    ...asList(input.override).map((path) => ({ path, source: 'gongjubao.git.path' as const })),
    ...asList(input.builtIn).map((path) => ({ path, source: 'git.path' as const })),
    ...(input.onPath ?? []).map((path) => ({ path, source: 'PATH' as const })),
  ];

  for (const candidate of candidates) {
    tried.push(candidate.path);
    if (input.exists(candidate.path)) return { found: true, ...candidate };
  }

  return { found: false, tried, message: failureMessage(input, tried) };
}

/**
 * The message names the setting to change, because "git not found" leaves the user
 * guessing which of three places is wrong (REQ-ARC-022 wants it actionable).
 */
function failureMessage(input: LocateInput, tried: readonly string[]): Message {
  // The setting keys are not translated (REQ-A11Y-022): `gongjubao.git.path` is what the
  // user types into their settings file, and a translated one would not be findable.
  const override = asList(input.override);
  if (override.length > 0) {
    return message('The git executable set in "{0}" does not exist: {1}',
      'gongjubao.git.path', override[0] as string);
  }
  const builtIn = asList(input.builtIn);
  if (builtIn.length > 0) {
    return message('The git executable set in "{0}" does not exist: {1}', 'git.path', builtIn[0] as string);
  }
  if (tried.length === 0) {
    return message('No git executable was found on PATH. Set "{0}" to its location.',
      'gongjubao.git.path');
  }
  // The paths tried are a list the adapter renders; each is a filesystem path and is not
  // translated.
  return message('No git executable was found. Tried: {0}. Set "{1}" to its location.',
    tried, 'gongjubao.git.path');
}

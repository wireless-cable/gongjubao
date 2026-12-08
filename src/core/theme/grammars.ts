/**
 * The grammars the installed extensions contribute, indexed (REQ-DIF-058).
 *
 * The editor colours a file with the TextMate grammar its language's extension contributed;
 * the views read the same contributions, never a bundled copy. Pure: the host passes each
 * extension's directory and `contributes`, and reads the files this points at.
 */

/**
 * Where a grammar's file is read: `companion`, asked of the WSL companion by scope (the UI host's
 * extensions); `local`, from the extension directory on this side.
 */
export type GrammarOrigin = 'companion' | 'local';

/** One `contributes.grammars` entry, with the extension it came from. */
export interface GrammarContribution {
  readonly origin: GrammarOrigin;
  readonly extensionPath: string;
  readonly scopeName: string;
  readonly path: string;
  readonly language?: string;
  /** Scope name → language id, for the languages the grammar embeds (a `<style>` in HTML). */
  readonly embeddedLanguages: Readonly<Record<string, string>>;
  /** Scope names this grammar injects itself into (`injectTo`). */
  readonly injectTo: readonly string[];
}

export interface GrammarIndex {
  /** The grammar's scope for a language id, or null for a language no extension colours. */
  scopeFor(language: string): string | null;
  grammar(scopeName: string): GrammarContribution | null;
  /** The scopes injected into this one, in contribution order. */
  injectionsInto(scopeName: string): string[];
  /** A small integer per language id, as vscode-textmate's embedded-language map wants. */
  languageNumber(language: string): number;
}

/** A manifest's `contributes`, as `vscode.extensions.all[*].packageJSON` gives it. */
export interface ExtensionContributions {
  readonly extensionPath: string;
  readonly contributes: unknown;
  /** `local` when absent. */
  readonly origin?: GrammarOrigin;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : [];

export function indexGrammars(extensions: readonly ExtensionContributions[]): GrammarIndex {
  const byScope = new Map<string, GrammarContribution>();
  const byLanguage = new Map<string, string>();
  const injections = new Map<string, string[]>();
  const numbers = new Map<string, number>();

  for (const { extensionPath, contributes, origin = 'local' } of extensions) {
    const grammars = (contributes as { grammars?: unknown } | undefined)?.grammars;
    if (!Array.isArray(grammars)) continue;
    for (const raw of grammars as Record<string, unknown>[]) {
      if (typeof raw?.scopeName !== 'string' || typeof raw.path !== 'string') continue;
      const embedded: Record<string, string> = {};
      if (typeof raw.embeddedLanguages === 'object' && raw.embeddedLanguages !== null) {
        for (const [scope, language] of Object.entries(raw.embeddedLanguages as Record<string, unknown>)) {
          if (typeof language === 'string') embedded[scope] = language;
        }
      }
      const grammar: GrammarContribution = {
        origin,
        extensionPath,
        scopeName: raw.scopeName,
        path: raw.path,
        ...(typeof raw.language === 'string' ? { language: raw.language } : {}),
        embeddedLanguages: embedded,
        injectTo: strings(raw.injectTo),
      };
      // The first contribution of a scope wins, as the workbench's registry keeps the first.
      if (!byScope.has(grammar.scopeName)) byScope.set(grammar.scopeName, grammar);
      if (grammar.language && !byLanguage.has(grammar.language)) byLanguage.set(grammar.language, grammar.scopeName);
      for (const target of grammar.injectTo) {
        const into = injections.get(target) ?? [];
        // Both sides of a remote session may contribute the same injection: once.
        if (!into.includes(grammar.scopeName)) injections.set(target, [...into, grammar.scopeName]);
      }
    }
  }

  return {
    scopeFor: (language) => byLanguage.get(language) ?? null,
    grammar: (scopeName) => byScope.get(scopeName) ?? null,
    injectionsInto: (scopeName) => [...(injections.get(scopeName) ?? [])],
    languageNumber: (language) => {
      if (!numbers.has(language)) numbers.set(language, numbers.size + 1);
      return numbers.get(language)!;
    },
  };
}

/** A grammar the companion lists: no file path, its file is asked for by scope. */
export interface CompanionGrammarListing {
  readonly scopeName: string;
  readonly language?: string;
  readonly embeddedLanguages: Readonly<Record<string, string>>;
  readonly injectTo: readonly string[];
}

/**
 * A remote session's grammars, the companion's (the UI host's, what the editor colours with) first and
 * then this side's extensions for the scopes and languages the companion lacks; injections and embedded languages
 * across both. Each grammar keeps its origin, which says where its file is read.
 */
export function indexGrammarSources(companion: readonly CompanionGrammarListing[], local: readonly ExtensionContributions[]): GrammarIndex {
  return indexGrammars([
    // `path` is never read for a companion grammar; the scope stands in for it.
    { extensionPath: '', origin: 'companion', contributes: { grammars: companion.map((entry) => ({ ...entry, path: entry.scopeName })) } },
    ...local.map((each) => ({ ...each, origin: 'local' as const })),
  ]);
}

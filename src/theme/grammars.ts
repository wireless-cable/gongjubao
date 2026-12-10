import type { CompanionClient } from './companion-client';
import * as vscode from 'vscode';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Registry, parseRawGrammar, type IGrammar, type IOnigLib, type IRawTheme } from 'vscode-textmate';
import { loadWASM, OnigScanner, OnigString } from 'vscode-oniguruma';
import { indexGrammars, indexGrammarSources, type ExtensionContributions, type GrammarIndex } from '../core/theme/grammars';
import { readExtensionFile, readGrammarFile } from './extension-files';
import { colouredPairs, type BracketPair } from '../core/theme/brackets';
import { uncolouredNotice } from '../core/theme/token-theme';
import { localise } from '../l10n';

/**
 * Oniguruma, loaded once per process: `loadWASM` refuses a second call. From `out/onig.wasm`,
 * which the build copies there.
 */
let onig: Promise<IOnigLib> | undefined;
function onigLib(extensionPath: string): Promise<IOnigLib> {
  onig ??= (async () => {
    const wasm = readFileSync(join(extensionPath, 'out', 'onig.wasm'));
    await loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer);
    return {
      createOnigScanner: (sources: string[]) => new OnigScanner(sources),
      createOnigString: (text: string) => new OnigString(text),
    };
  })();
  return onig;
}

/**
 * The installed extensions' TextMate grammars (REQ-DIF-058): the grammar for a language
 * id, with the languages it embeds and the grammars injected into it, from the same
 * contributions the editor uses. A language no extension colours has no grammar — plain text.
 * Grammar files are read like theme files: only under their extension, size-capped.
 */
export class GrammarRegistry implements vscode.Disposable {
  private index: GrammarIndex | undefined;
  /** The index being built, so concurrent requests ask the companion once (REQ-ARC-045). */
  private indexing: Promise<GrammarIndex> | undefined;
  /** Whether the index has the WSL companion's grammars (with this side's for what it lacks). */
  private withCompanion = false;
  private registry: Registry | undefined;
  private readonly grammars = new Map<string, Promise<IGrammar | null>>();
  private readonly subscription: vscode.Disposable;

  constructor(private readonly extensionPath: string, private readonly output: vscode.LogOutputChannel, private readonly client?: CompanionClient) {
    this.subscription = vscode.Disposable.from(
      vscode.extensions.onDidChange(() => this.forget()),
      ...(client ? [client.onDidInstall(() => this.forget())] : []),
    );
  }

  /** The grammar a document of this language is coloured with, or null for none. */
  async grammarFor(language: string): Promise<IGrammar | null> {
    const index = await this.indexedNow();
    const scope = index.scopeFor(language);
    if (!scope) {
      this.ungrammared(language);
      return Promise.resolve(null);
    }
    let grammar = this.grammars.get(scope);
    if (!grammar) {
      const embedded: Record<string, number> = {};
      for (const [embeddedScope, embeddedLanguage] of Object.entries(index.grammar(scope)?.embeddedLanguages ?? {})) {
        embedded[embeddedScope] = index.languageNumber(embeddedLanguage);
      }
      grammar = this.registryFor().loadGrammarWithEmbeddedLanguages(scope, index.languageNumber(language), embedded)
        .catch((error: unknown) => {
          this.output.warn(`Syntax colours: the grammar ${scope} could not be loaded: ${String(error)}`);
          return null;
        })
        .then((loaded) => {
          if (!loaded) this.ungrammared(language);
          return loaded;
        });
      this.grammars.set(scope, grammar);
    }
    return grammar;
  }

  /** Languages already reported this session. */
  private readonly reported = new Set<string>();

  /**
   * In a remote session the server ships no grammar extension, so a language the
   * editor colours on the client may have none here. Said once per language; locally a language
   * without a grammar is plain text by design and nothing is said.
   */
  private ungrammared(language: string): void {
    if (language === 'plaintext' || this.reported.has(language)) return;
    this.reported.add(language);
    const notice = uncolouredNotice(this.withCompanion ? 'grammar-both' : 'grammar', language, this.client?.remote ?? vscode.env.remoteName);
    if (notice) this.output.info(localise(notice));
  }

  private pairs: Map<string, BracketPair[]> | undefined;

  /**
   * REQ-DIF-123: the bracket pairs a language colours, from the `configuration` file its extension contributes for it
   * (read like a grammar file: inside the extension, size-capped); none for a language without one.
   * ponytail: this side's extensions only, and the document's language only (an embedded language's brackets are
   * the host language's); a remote session whose configuration files are on the client colours no bracket.
   */
  bracketsFor(language: string): readonly BracketPair[] {
    this.pairs ??= new Map();
    let pairs = this.pairs.get(language);
    if (!pairs) {
      pairs = [];
      for (const { extensionPath, contributes } of GrammarRegistry.localContributions()) {
        const languages = (contributes as { languages?: unknown } | undefined)?.languages;
        if (!Array.isArray(languages)) continue;
        for (const entry of languages as { id?: unknown; configuration?: unknown }[]) {
          if (entry?.id !== language || typeof entry.configuration !== 'string') continue;
          const text = readExtensionFile(extensionPath, join(extensionPath, entry.configuration));
          if (text !== null) pairs = colouredPairs(text);
        }
      }
      this.pairs.set(language, pairs);
    }
    return pairs;
  }

  /** The theme the registry colours with; its colour map is what a token's colour id indexes. */
  setTheme(theme: IRawTheme): string[] {
    const registry = this.registryFor();
    registry.setTheme(theme);
    return registry.getColorMap();
  }

  /** This side's extensions' contributions. */
  private static localContributions(): ExtensionContributions[] {
    return vscode.extensions.all.map((extension) => ({
      extensionPath: extension.extensionPath,
      contributes: (extension.packageJSON as { contributes?: unknown })?.contributes,
    }));
  }

  private indexed(): GrammarIndex {
    this.index ??= indexGrammars(GrammarRegistry.localContributions());
    return this.index;
  }

  /**
   * The index. In a remote session whose WSL companion answers: the companion's grammars (the UI host's, asked
   * for by scope), then this side's extensions for the scopes and languages it lacks (so a grammar
   * installed only in WSL is used). Otherwise this side's extensions alone.
   */
  private indexedNow(): Promise<GrammarIndex> {
    if (this.index) return Promise.resolve(this.index);
    this.indexing ??= (async () => {
      const list = this.client?.asking ? await this.client.grammars() : null;
      if (list) {
        this.withCompanion = true;
        this.index = indexGrammarSources(list, GrammarRegistry.localContributions());
        return this.index;
      }
      return this.indexed();
    })().finally(() => { this.indexing = undefined; });
    return this.indexing;
  }

  private registryFor(): Registry {
    this.registry ??= new Registry({
      onigLib: onigLib(this.extensionPath),
      loadGrammar: async (scopeName) => {
        const grammar = (await this.indexedNow()).grammar(scopeName);
        if (!grammar) return null;
        if (grammar.origin === 'companion') {
          const answer = await this.client?.grammar(scopeName);
          // vscode-textmate decides the format by the name: JSON for `.json`, plist otherwise.
          return answer ? parseRawGrammar(answer.text, answer.format === 'json' ? `${scopeName}.json` : `${scopeName}.tmLanguage`) : null;
        }
        const file = readGrammarFile(grammar);
        return file === null ? null : parseRawGrammar(file.text, file.path);
      },
      getInjections: (scopeName) => this.index?.injectionsInto(scopeName) ?? [],
    });
    return this.registry;
  }

  private forget(): void {
    this.pairs = undefined;
    this.index = undefined;
    this.indexing = undefined;
    this.withCompanion = false;
    this.registry?.dispose();
    this.registry = undefined;
    this.grammars.clear();
  }

  dispose(): void {
    this.subscription.dispose();
    this.forget();
  }
}

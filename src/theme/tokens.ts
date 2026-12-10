import * as vscode from 'vscode';
import { join } from 'node:path';
import { INITIAL, type IRawTheme, type StateStack } from 'vscode-textmate';
import { clampRange, invalidateFrom, tokenizeRange, type TokenCache } from '../core/theme/spans';
import type { BracketPair } from '../core/theme/brackets';
import { validColour } from '../core/theme/token-theme';
import { SCHEME, decodeQuery } from '../core/diff/revision';
import type { ActiveThemeService } from './active-theme';
import type { GrammarRegistry } from './grammars';

/** What a view gets for a range of a document (REQ-DIF-058). */
export interface TokenAnswer {
  /** The theme the colours belong to; a new id means re-ask. */
  readonly theme: string;
  /** Colour id → `#rrggbb(aa)`; index 0 is unused, as in vscode-textmate. */
  readonly colorMap: readonly string[];
  /** The lines this answer covers; any line in it but absent below is the editor's colour. */
  readonly from: number;
  readonly to: number;
  /** The budget ran out before `to` the caller asked for: ask again for the rest. */
  readonly partial: boolean;
  /** Each line's coloured spans, and its brackets as `[offset, length, level]` triples (REQ-DIF-123). */
  readonly lines: readonly { readonly line: number; readonly spans: readonly number[]; readonly brackets?: readonly number[] }[];
}

/** No request spans more lines than this. */
export const MAX_REQUEST_LINES = 2_000;
const LINE_TIME_MS = 50;
const MAX_LINE_LENGTH = 10_000;
const BUDGET_MS = 500;
const DOCUMENTS = 32;

interface Entry extends TokenCache<StateStack> {
  version: number;
  /** The theme its spans were made in; another theme starts the entry again. */
  theme: string;
  /** The language its spans were made in; another language starts the entry again. */
  language: string;
  /** The bracket settings its brackets were found with (REQ-DIF-123); other settings start the entry again. */
  bracketMode: string;
}

/**
 * The language VS Code gave the document, which already applies `files.associations`, the
 * grammars' first-line patterns (a shebang) and, for a file shown in an editor, its "(auto detected)" guess.
 * A git revision of a file takes the language of the file's own document when that is not plain text: a
 * language the user set on the file, one VS Code found from the file's first line, or its guess, colours
 * every side of it. `own(file, open)` answers the file document's language; `open` is true only when the
 * revision itself is plain text, and then the file's document is opened to ask (a revision has no editor,
 * so VS Code never guesses one).
 */
async function tokenLanguage(document: vscode.TextDocument, own: (file: string, open: boolean) => Promise<string | undefined>): Promise<string> {
  const file = fileOf(document);
  if (document.uri.scheme !== SCHEME || file === undefined) return document.languageId;
  const language = await own(file, document.languageId === 'plaintext');
  return language && language !== 'plaintext' ? language : document.languageId;
}

/** The file a document shows: its own URI, or for a git revision the file at its path; undefined for anything else. */
function fileOf(document: vscode.TextDocument): string | undefined {
  if (document.uri.scheme === 'file') return document.uri.toString();
  if (document.uri.scheme !== SCHEME) return undefined;
  const { repositoryRoot, path } = decodeQuery(document.uri.path, document.uri.query);
  return repositoryRoot === '' || path === '' ? undefined : vscode.Uri.file(join(repositoryRoot, path)).toString();
}

/** The documents of a view's other columns, for `TokenService.tokens`'s `siblings`; one that cannot be opened is left out. */
export async function siblingDocuments(uris: readonly vscode.Uri[]): Promise<vscode.TextDocument[]> {
  const opened = await Promise.all(uris.map((uri) => vscode.workspace.openTextDocument(uri).then((document) => document, () => undefined)));
  return opened.filter((document): document is vscode.TextDocument => document !== undefined);
}

/**
 * The tokeniser: a document's lines, coloured by its language's grammar in the active
 * theme, a range at a time. Rule states are kept per line, so a later range starts where an
 * earlier one stopped; the cache is per document version and theme, and an edit drops only the
 * lines from its first changed line on.
 */
export class TokenService implements vscode.Disposable {
  private readonly cache = new Map<string, Entry>();
  /**
   * File URI → its document's language, for `tokenLanguage`: undefined when no document is loaded, `''` when
   * it could not be opened. Dropped on any open or close (VS Code changes a language by closing and opening
   * the document), so a token request does not scan `workspace.textDocuments`.
   */
  private readonly languages = new Map<string, string | undefined>();
  private applied: { theme: string; colorMap: string[]; defaultForeground: number } | undefined;
  private readonly subscriptions: vscode.Disposable[];
  private readonly themeChanged = new vscode.EventEmitter<void>();
  /**
   * The colours now follow another theme. Fired after the cache is dropped, so a view that asks
   * again on this event is answered in the new theme — VS Code's own theme event can come first,
   * and a view that re-asks on it is answered in the old one (E2E-DIF-058).
   */
  readonly onDidChangeTheme = this.themeChanged.event;

  constructor(private readonly themes: ActiveThemeService, private readonly grammars: GrammarRegistry) {
    this.subscriptions = [
      themes.onDidChange(() => {
        this.cache.clear();
        this.applied = undefined;
        this.themeChanged.fire();
      }),
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        const entry = this.cache.get(document.uri.toString());
        if (!entry || contentChanges.length === 0) return;
        invalidateFrom(entry, Math.min(...contentChanges.map((change) => change.range.start.line)));
        entry.version = document.version;
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        this.cache.delete(document.uri.toString());
        this.languages.clear();
      }),
      vscode.workspace.onDidOpenTextDocument(() => this.languages.clear()),
      // REQ-DIF-123: the views ask again, as on a new theme, so a bracket setting shows without a reload.
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('editor.bracketPairColorization')) this.themeChanged.fire();
      }),
    ];
  }

  /**
   * Lines `[from, to)` of `document`, or null when `version` is not the document's: a page
   * asking about text it no longer holds gets nothing rather than colours for other text.
   */
  async tokens(document: vscode.TextDocument, version: number, from: unknown, to: unknown,
    siblings: readonly vscode.TextDocument[] = []): Promise<TokenAnswer | null> {
    if (version !== document.version) return null;
    return this.answer(document.uri.toString(), await this.language(document, siblings), () => document.version, version,
      document.lineCount, (index) => document.lineAt(index).text, from, to);
  }

  /**
   * The same for text no document holds — the merge view's Result, which the session builds
   * (REQ-CNF-044). The language is `languageFrom`'s, a document VS Code opened for the file,
   * never a name the caller chose; `key` and `version` are the caller's, and a new version
   * drops the cached lines as an edit to a document does.
   */
  async tokensOfText(languageFrom: vscode.TextDocument, key: string, version: number, text: string,
    from: unknown, to: unknown, siblings: readonly vscode.TextDocument[] = []): Promise<TokenAnswer | null> {
    const lines = text.split(/\r?\n/);
    return this.answer(`text:${key}`, await this.language(languageFrom, siblings), () => version, version,
      lines.length, (index) => lines[index] ?? '', from, to);
  }

  /**
   * A column's language (`tokenLanguage`), or, when that is plain text, the first other column
   * of the same view that shows the same file and has a language: the side of a commit diff whose revision
   * has no shebang takes the language of the side that has one. A column of another file (a rename, two
   * unrelated documents) keeps its own.
   */
  private async language(document: vscode.TextDocument, siblings: readonly vscode.TextDocument[]): Promise<string> {
    const own = (file: string, open: boolean) => this.fileLanguage(file, open);
    const language = await tokenLanguage(document, own);
    const file = fileOf(document);
    if (language !== 'plaintext' || file === undefined) return language;
    for (const sibling of siblings) {
      if (sibling === document || fileOf(sibling) !== file) continue;
      const theirs = await tokenLanguage(sibling, own);
      if (theirs !== 'plaintext') return theirs;
    }
    return language;
  }

  private async fileLanguage(file: string, open: boolean): Promise<string | undefined> {
    if (!this.languages.has(file)) this.languages.set(file, vscode.workspace.textDocuments.find((loaded) => loaded.uri.toString() === file)?.languageId);
    const known = this.languages.get(file);
    if (known !== undefined || !open) return known || undefined;
    const opened = await vscode.workspace.openTextDocument(vscode.Uri.parse(file)).then((document) => document.languageId, () => '');
    this.languages.set(file, opened);
    return opened || undefined;
  }

  private async answer(key: string, languageId: string, current: () => number, version: number,
    lineCount: number, lineAt: (index: number) => string, from: unknown, to: unknown): Promise<TokenAnswer | null> {
    const range = clampRange(from, to, lineCount, MAX_REQUEST_LINES);
    if (!range) return null;
    const grammar = await this.grammars.grammarFor(languageId);
    // The theme after the grammar's await, with none left before the entry is written. Read
    // before it, a theme that arrives meanwhile (the companion's, after `companion:pending`) leaves
    // this request tokenising in the old one into a fresh entry the re-ask then takes as done.
    const theme = this.theme();
    if (!grammar || version !== current()) {
      return { theme: theme.theme, colorMap: [], from: range.from, to: range.to, partial: false, lines: [] };
    }

    const brackets = this.bracketSettings(languageId);
    const mode = brackets ? `${brackets.independent}` : 'off';
    let entry = this.cache.get(key);
    if (!entry || entry.version !== version || entry.theme !== theme.theme || entry.language !== languageId || entry.bracketMode !== mode) {
      entry = { version, theme: theme.theme, language: languageId, bracketMode: mode, states: [INITIAL], spans: [], ...(brackets ? { open: [null], brackets: [] } : {}) };
    }
    // Least recently used out, most recently used last.
    this.cache.delete(key);
    this.cache.set(key, entry);
    if (this.cache.size > DOCUMENTS) this.cache.delete(this.cache.keys().next().value!);

    const covered = tokenizeRange(grammar, lineAt, entry, range.from, range.to, {
      lineTimeMs: LINE_TIME_MS, maxLineLength: MAX_LINE_LENGTH, budgetMs: BUDGET_MS,
      defaultForeground: theme.defaultForeground, now: () => performance.now(), ...(brackets ? { brackets } : {}),
    });
    const lines: { line: number; spans: number[]; brackets?: number[] }[] = [];
    for (let line = covered.from; line < covered.to; line++) {
      const spans = entry.spans[line] ?? [];
      const found = entry.brackets?.[line] ?? [];
      if (spans.length > 0 || found.length > 0) lines.push({ line, spans, ...(found.length > 0 ? { brackets: found } : {}) });
    }
    return { theme: theme.theme, colorMap: theme.colorMap, ...covered, lines };
  }

  /**
   * REQ-DIF-123: the language's bracket pairs and `independentColorPoolPerBracketType`, as the editor's settings for
   * the language say; undefined when `editor.bracketPairColorization.enabled` is off or the language has no pairs.
   */
  private bracketSettings(languageId: string): { pairs: readonly BracketPair[]; independent: boolean } | undefined {
    const editor = vscode.workspace.getConfiguration('editor', { languageId });
    if (editor.get<boolean>('bracketPairColorization.enabled') === false) return undefined;
    const pairs = this.grammars.bracketsFor(languageId);
    return pairs.length > 0 ? { pairs, independent: editor.get<boolean>('bracketPairColorization.independentColorPoolPerBracketType') === true } : undefined;
  }

  /** The active theme in the registry, and its colour map with every entry validated. */
  private theme(): { theme: string; colorMap: string[]; defaultForeground: number } {
    const active = this.themes.theme;
    if (this.applied?.theme === active.id) return this.applied;
    const raw: IRawTheme = {
      name: active.id,
      settings: [
        ...(active.foreground ? [{ settings: { foreground: active.foreground } }] : []),
        ...active.rules.map((rule) => ({
          ...(rule.scope !== undefined ? { scope: typeof rule.scope === 'string' ? rule.scope : [...rule.scope] } : {}),
          settings: { ...rule.settings },
        })),
      ],
    };
    const map = this.grammars.setTheme(raw);
    const fallback = validColour(active.foreground) ?? '#000000';
    const colorMap = map.map((colour) => validColour(colour) ?? fallback);
    const defaultForeground = Math.max(1, active.foreground ? colorMap.indexOf(validColour(active.foreground)!) : 1);
    this.applied = { theme: active.id, colorMap, defaultForeground };
    return this.applied;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.themeChanged.dispose();
    this.cache.clear();
  }
}

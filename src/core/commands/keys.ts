/**
 * Keys this extension binds, as a person sees them, and where another binding takes the same
 * key (REQ-DIF-055).
 *
 * Pure: the host reads the manifest, the user's `keybindings.json` and VS Code's default
 * keybindings (`vscode://defaultsettings/keybindings.json`, which also carries every installed
 * extension's contributions) and hands the parsed lists here. The tooltip a view shows is
 * `labelFor` of the command's effective key, so a key the user rebinds is the key the tooltip
 * names, and a key the tooltip names is one that is bound.
 */

import { parse } from 'jsonc-parser';

export interface Binding {
  readonly key: string;
  readonly command: string;
  readonly when?: string;
}

/** A keybindings file (JSON with comments), as bindings; anything else is no bindings. */
export function parseBindings(text: string): Binding[] {
  const value: unknown = parse(text, [], { allowTrailingComma: true });
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): Binding[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { key, command, when } = entry as Record<string, unknown>;
    if (typeof key !== 'string' || typeof command !== 'string') return [];
    return [{ key, command, ...(typeof when === 'string' ? { when } : {}) }];
  });
}

const MODIFIERS = ['ctrl', 'shift', 'alt', 'meta', 'cmd', 'win'] as const;

/** `Alt+Down` and `alt+down` are one key; so are `shift+alt+x` and `alt+shift+x`. */
export function normaliseKey(key: string): string {
  return key.trim().toLowerCase().split(/\s+/).map((chord) => {
    const parts = chord.split('+');
    const base = parts.pop() ?? '';
    const mods = MODIFIERS.filter((mod) => parts.includes(mod));
    return [...mods, base].join('+');
  }).join(' ');
}

const NAMES: Record<string, string> = {
  ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', meta: 'Meta', cmd: 'Cmd', win: 'Win',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right', escape: 'Escape', enter: 'Enter',
  pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End', tab: 'Tab', space: 'Space',
};

/** `alt+shift+right` → `Alt+Shift+Right`; a chord keeps its space. */
export function labelFor(key: string): string {
  return normaliseKey(key).split(' ').map((chord) =>
    chord.split('+').map((part) => NAMES[part] ?? part.toUpperCase()).join('+'),
  ).join(' ');
}

/**
 * The keys a command is bound to once the user's file is applied over the defaults: a user
 * entry adds its key, and a `-command` entry removes that default (every one when it names no
 * key it matches).
 */
export function effectiveKeys(command: string, defaults: readonly Binding[], user: readonly Binding[]): string[] {
  let keys = defaults.filter((binding) => binding.command === command).map((binding) => normaliseKey(binding.key));
  for (const binding of user) {
    if (binding.command === `-${command}`) {
      const removed = normaliseKey(binding.key);
      keys = keys.filter((key) => key !== removed);
    } else if (binding.command === command) {
      const added = normaliseKey(binding.key);
      if (!keys.includes(added)) keys.push(added);
    }
  }
  return keys;
}

// --- `when` clauses ------------------------------------------------------------------------

type Context = Readonly<Record<string, string | boolean>>;

/**
 * The context a binding of ours is active in, read from its own `when`: each `key == value`
 * and each bare `key` it requires. Every other context key is taken as unset, which is what it
 * is while focus is in one of this extension's views (no text editor, no terminal, no input box).
 * The sides of an `||` are the same view by two keys (`focusedView`, `gongjubao.focusedPage`), so both are set.
 */
export function contextOf(when: string | undefined): Context {
  const context: Record<string, string | boolean> = {};
  for (const term of (when ?? '').split(/&&|\|\|/).map((each) => each.trim())) {
    const equal = /^([\w.]+)\s*==\s*'?([^']*?)'?$/.exec(term);
    if (equal) context[equal[1]!] = equal[2]!;
    else if (/^[\w.]+$/.test(term)) context[term] = true;
  }
  return context;
}

/**
 * Context keys that describe where focus is or what is showing. While focus is in one of this
 * extension's views none of them holds, unless the binding's own clause sets it. Every other
 * key a clause names is state of the window (`debuggersAvailable`, `isWorkspaceTrusted`) and is
 * taken to hold: measured on VS Code's defaults, Ctrl+F5 is Debug: Start Without Debugging under
 * `debuggersAvailable`, which a false default would have hidden.
 */
const WHERE = /focus|Focus|^in[A-Z]|Visible$|Active$|^active|^editor|^terminal|^notebook|^list|^tree|^chat|^breadcrumbs|^suggest|^findWidget|^browser|^accessib|^scm/;

/**
 * Whether a `when` clause holds in a context. Supports what keybinding clauses use: `||`,
 * `&&`, `!`, parentheses, `==`, `!=`, `=~ /re/`, and bare keys. A clause it cannot read is
 * taken as false — a missed conflict is a notice not shown; an invented one would be noise.
 */
export function holds(when: string | undefined, context: Context): boolean {
  if (when === undefined || when.trim() === '') return true;
  try {
    const tokens = when.match(/\|\||&&|!=|==|=~|!|\(|\)|\/(?:\\.|[^/])+\/[a-z]*|'[^']*'|[^\s()!&|=]+/g) ?? [];
    let at = 0;
    const peek = (): string | undefined => tokens[at];
    const value = (word: string): string | boolean | undefined => {
      if (word === 'true') return true;
      if (word === 'false') return false;
      if (word in context) return context[word];
      return WHERE.test(word) || word.startsWith('config.') ? undefined : true;
    };
    const literal = (word: string): string => word.replace(/^'|'$/g, '');
    const primary = (): boolean => {
      const token = tokens[at++];
      if (token === undefined) throw new Error('end');
      if (token === '!') return !primary();
      if (token === '(') {
        const inner = or();
        if (tokens[at++] !== ')') throw new Error('paren');
        return inner;
      }
      const left = value(token);
      const operator = peek();
      if (operator === '==' || operator === '!=') {
        at++;
        const right = literal(tokens[at++] ?? '');
        // A state key compared with a value is not known to hold that value.
        const known = token in context ? left : undefined;
        const equal = String(known ?? '') === right || (right === 'true' && known === true);
        return operator === '==' ? equal : !equal;
      }
      if (operator === '=~') {
        at++;
        const source = tokens[at++] ?? '';
        const match = /^\/(.*)\/([a-z]*)$/.exec(source);
        if (!match) throw new Error('regex');
        return new RegExp(match[1]!, match[2]).test(String(left ?? ''));
      }
      return Boolean(left);
    };
    const and = (): boolean => {
      let result = primary();
      while (peek() === '&&') { at++; result = primary() && result; }
      return result;
    };
    const or = (): boolean => {
      let result = and();
      while (peek() === '||') { at++; result = or() || result; }
      return result;
    };
    const result = or();
    return at === tokens.length ? result : false;
  } catch {
    return false;
  }
}

export interface Conflict {
  /** Our binding, as declared. */
  readonly ours: Binding;
  /** The other binding taking the same key where ours is active. */
  readonly other: Binding;
}

/** An extension as `contributedBindings` reads it: its id, whether VS Code ships it, and its manifest's `contributes`. */
export interface ContributingExtension {
  readonly id: string;
  readonly isBuiltin: boolean;
  readonly contributes: unknown;
}

const PLATFORM_KEY: Readonly<Record<string, 'linux' | 'mac' | 'win'>> = { linux: 'linux', darwin: 'mac', win32: 'win' };

/**
 * The bindings that can take one of our keys from us, besides the user's file (REQ-DIF-055): the other extensions'
 * `contributes.keybindings`, each in the platform's key as VS Code reads it (`linux`/`mac`/`win`, else `key`). VS Code
 * ranks every extension's binding above its own and its built-in extensions' (keybindingsRegistry.ts: core 0–250,
 * built-in 300 and up, an extension 400 and up; the resolver takes the last that holds), so a built-in binding on one
 * of our keys never runs where ours is active and is no conflict; ours are left out by `own`.
 */
export function contributedBindings(extensions: readonly ContributingExtension[], own: string, platform: string): Binding[] {
  const field = PLATFORM_KEY[platform];
  return extensions.filter((extension) => !extension.isBuiltin && extension.id !== own).flatMap((extension) => {
    const declared = (extension.contributes as { keybindings?: unknown } | undefined)?.keybindings;
    const entries: unknown[] = Array.isArray(declared) ? declared : declared === undefined ? [] : [declared];
    return entries.flatMap((entry): Binding[] => {
      if (typeof entry !== 'object' || entry === null) return [];
      const fields = entry as Record<string, unknown>;
      const key = (field ? fields[field] : undefined) ?? fields.key;
      if (typeof key !== 'string' || typeof fields.command !== 'string') return [];
      return [{ key, command: fields.command, ...(typeof fields.when === 'string' ? { when: fields.when } : {}) }];
    });
  });
}

/**
 * Every binding in `others` that takes one of our keys where ours is active. Our own entries in it, removals
 * (`-command`) and bindings that only remove ours are not conflicts. Which bindings to pass is the caller's: the
 * user's file and `contributedBindings` for what the user is told (REQ-DIF-055).
 */
export function findConflicts(ours: readonly Binding[], others: readonly Binding[]): Conflict[] {
  const own = new Set(ours.map((binding) => binding.command));
  const conflicts: Conflict[] = [];
  for (const binding of ours) {
    const key = normaliseKey(binding.key);
    const context = contextOf(binding.when);
    for (const other of others) {
      if (own.has(other.command) || other.command.startsWith('-')) continue;
      if (normaliseKey(other.key) !== key) continue;
      if (holds(other.when, context)) conflicts.push({ ours: binding, other });
    }
  }
  return conflicts;
}

// --- The user's editor keys in the diff and merge columns (REQ-DIF-113) ---------

/**
 * VS Code's editor commands that the diff and merge columns run, and the CodeMirror command each one is. The page holds the CodeMirror commands by these names (`src/webview/editor-keys.ts`).
 */
export const EDITOR_COMMANDS: Readonly<Record<string, string>> = {
  'editor.action.selectAll': 'selectAll',
  undo: 'undo',
  redo: 'redo',
  cursorTop: 'cursorDocStart',
  cursorBottom: 'cursorDocEnd',
  cursorTopSelect: 'selectDocStart',
  cursorBottomSelect: 'selectDocEnd',
  'editor.action.deleteLines': 'deleteLine',
  'editor.action.addSelectionToNextFindMatch': 'selectNextOccurrence',
  'editor.action.copyLinesUpAction': 'copyLineUp',
  'editor.action.copyLinesDownAction': 'copyLineDown',
  'editor.action.moveLinesUpAction': 'moveLineUp',
  'editor.action.moveLinesDownAction': 'moveLineDown',
  'editor.action.insertLineAfter': 'insertLineAfter',
  'editor.action.insertLineBefore': 'insertLineBefore',
  'editor.action.indentLines': 'indentMore',
  'editor.action.outdentLines': 'indentLess',
  'editor.action.commentLine': 'toggleComment',
};

const CM_MODIFIERS: Readonly<Record<string, string>> = { ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', meta: 'Meta', cmd: 'Meta', win: 'Meta' };
const CM_NAMES: Readonly<Record<string, string>> = {
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', pageup: 'PageUp', pagedown: 'PageDown',
  home: 'Home', end: 'End', enter: 'Enter', escape: 'Escape', tab: 'Tab', space: 'Space', backspace: 'Backspace',
  delete: 'Delete', insert: 'Insert',
};

/**
 * A VS Code key as CodeMirror names it: `ctrl+shift+k` → `Ctrl-Shift-k`, `alt+up` → `Alt-ArrowUp`, `cmd+/` → `Meta-/`.
 * Null for what CodeMirror cannot be given one-for-one: a scan code (`[KeyA]`), a numpad key, and a chord.
 *
 * ponytail: chords are left to VS Code. A chord's first stroke (Ctrl+K) is VS Code's prefix for dozens of commands,
 * and the page cannot know which of them the user means to keep. Upgrade path: CodeMirror's multi-stroke keys, given
 * only chords whose first stroke no other binding uses.
 */
export function codeMirrorKey(key: string): string | null {
  const normal = normaliseKey(key);
  if (normal.includes(' ')) return null;
  const parts = normal.split('+');
  const base = parts.pop() ?? '';
  const name = CM_NAMES[base] ?? (/^f\d{1,2}$/.test(base) ? base.toUpperCase() : base.length === 1 ? base : null);
  return name === null ? null : [...parts.map((part) => CM_MODIFIERS[part]!), name].join('-');
}

/**
 * The columns' keymap, CodeMirror key → CodeMirror command: each command in `EDITOR_COMMANDS` on the keys the user's
 * Keyboard Shortcuts hold for its VS Code command (`effectiveKeys`, VS Code's defaults then the user's file; a
 * `when` is not applied). Where two of them share a key, a binding from the user's file wins over a default, and a
 * later one in the file over an earlier one, as in VS Code. A key one of this extension's own commands holds there
 * (`ours`: Alt+Up/Down for Previous/Next Change against Move Line; only ours with no `when` or one naming the tab,
 * `activeWebviewPanelId`) stays ours, unless the user's file took it away
 * from ours; a key the user's file gives, with no `when`, to any other command is left to that command.
 */
export function editorKeymap(defaults: readonly Binding[], user: readonly Binding[], ours: readonly Binding[]): Record<string, string> {
  // Only ours that can be active in a webview tab: Show Diff's Ctrl+D holds only in the Changes view.
  // ponytail: read from the `when` text, not evaluated; a `when` naming the tab is the only kind our webview keys use.
  ours = ours.filter((binding) => binding.when === undefined || binding.when.includes('activeWebviewPanelId'));
  const own = new Set(ours.map((binding) => binding.command));
  const taken = new Set([...own].flatMap((command) => effectiveKeys(command, ours, user)));
  for (const binding of user) {
    if (binding.when === undefined && !binding.command.startsWith('-') && !(binding.command in EDITOR_COMMANDS) && !own.has(binding.command)) {
      taken.add(normaliseKey(binding.key));
    }
  }
  const order = (command: string, key: string) => user.findIndex((binding) => binding.command === command && normaliseKey(binding.key) === key);
  const entries = Object.entries(EDITOR_COMMANDS).flatMap(([command, run]) =>
    effectiveKeys(command, defaults, user).map((key) => ({ key, run, rank: order(command, key) })));
  entries.sort((a, b) => a.rank - b.rank);
  const keymap: Record<string, string> = {};
  for (const { key, run } of entries) {
    const name = taken.has(key) ? null : codeMirrorKey(key);
    if (name !== null) keymap[name] = run;
  }
  return keymap;
}

/** A language's comment tokens, as CodeMirror's `commentTokens` language data. */
export interface CommentTokens {
  readonly line?: string;
  readonly block?: { readonly open: string; readonly close: string };
}

const C_STYLE: CommentTokens = { line: '//', block: { open: '/*', close: '*/' } };
const HASH: CommentTokens = { line: '#' };
const DASHES: CommentTokens = { line: '--' };
const MARKUP: CommentTokens = { block: { open: '<!--', close: '-->' } };
const COMMENTS: Readonly<Record<string, CommentTokens>> = {
  ...Object.fromEntries(['c', 'cpp', 'csharp', 'java', 'javascript', 'javascriptreact', 'typescript', 'typescriptreact', 'go', 'rust', 'swift',
    'kotlin', 'scala', 'php', 'dart', 'jsonc', 'json', 'less', 'scss', 'groovy', 'objective-c', 'objective-cpp', 'fsharp', 'zig', 'proto3', 'hlsl', 'glsl']
    .map((id) => [id, C_STYLE])),
  ...Object.fromEntries(['python', 'shellscript', 'ruby', 'perl', 'yaml', 'toml', 'makefile', 'dockerfile', 'r', 'powershell', 'coffeescript',
    'elixir', 'properties', 'julia', 'nim', 'cmake', 'git-commit', 'ignore', 'nix', 'tcl', 'awk']
    .map((id) => [id, HASH])),
  ...Object.fromEntries(['sql', 'lua', 'haskell', 'elm', 'ada', 'vhdl'].map((id) => [id, DASHES])),
  ...Object.fromEntries(['html', 'xml', 'markdown', 'svg', 'vue', 'xsl'].map((id) => [id, MARKUP])),
  css: { block: { open: '/*', close: '*/' } },
  ini: { line: ';' },
  clojure: { line: ';' },
  lisp: { line: ';' },
  latex: { line: '%' },
  tex: { line: '%' },
  matlab: { line: '%' },
  erlang: { line: '%' },
  vb: { line: "'" },
  bat: { line: 'REM ' },
};

/**
 * The comment tokens for a VS Code language id; none for a language not listed (Toggle Line Comment then does nothing).
 *
 * ponytail: a table, because VS Code exposes no language's comment configuration to an extension. Upgrade path: an
 * API for `LanguageConfiguration`, should VS Code add one; until then a language missing here is one line to add.
 */
export function commentTokens(languageId: string | undefined): CommentTokens | undefined {
  return languageId === undefined ? undefined : COMMENTS[languageId];
}

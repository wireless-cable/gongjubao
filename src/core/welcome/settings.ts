/**
 * The settings page's model (REQ-SET-043): every `contributes.configuration` entry as a row, built
 * from the manifest the extension runs with, so a setting added to `package.json` is on the page without an edit
 * here. Pure: the host (`src/views/first-run.ts`) gives it the manifest's groups and a resolver for `%key%` text.
 */

/** A declared setting, as `contributes.configuration` holds it. */
export interface Declared {
  readonly type?: string | readonly string[];
  readonly enum?: readonly string[];
  readonly enumDescriptions?: readonly string[];
  readonly items?: { readonly type?: string; readonly enum?: readonly string[] };
  readonly default?: unknown;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly scope?: string;
  readonly markdownDescription?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
}

export interface ConfigurationGroup {
  readonly title?: string;
  readonly properties?: Readonly<Record<string, Declared>>;
}

/**
 * How a row is edited. `json`: a value only settings.json can hold (an array of objects); the page opens the
 * file at the setting instead of a control.
 */
export type Kind = 'boolean' | 'enum' | 'string' | 'number' | 'stringList' | 'enumList' | 'json';

export interface Row {
  /** Without the `gongjubao.` prefix, as `getConfiguration('gongjubao')` takes it. */
  readonly key: string;
  readonly group: string;
  /** VS Code's Settings editor title: `Log › Indexing: Max Commits`, `Warn About Crlf`. */
  readonly title: string;
  readonly description: string;
  readonly kind: Kind;
  /** `null` is a value of its own (`["number", "null"]`): the page offers it beside the field. */
  readonly nullable: boolean;
  readonly choices: readonly { readonly value: string; readonly label: string }[] | null;
  readonly scope: string;
  readonly default: unknown;
  /** A number's declared range; `null` where none is declared. */
  readonly minimum: number | null;
  readonly maximum: number | null;
}

const PREFIX = 'gongjubao.';

const words = (part: string): string => part
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .replace(/^./, (first) => first.toUpperCase());

/** VS Code's own rule for a setting's title: the last part in words, the parts before it as the category. */
export function titleOf(key: string): string {
  const parts = key.split('.').map(words);
  const name = parts.pop()!;
  return parts.length === 0 ? name : `${parts.join(' › ')}: ${name}`;
}

/** A piece of a description as the page draws it. */
export interface Span { readonly kind: 'text' | 'code' | 'bold'; readonly text: string }

/**
 * A description's Markdown as the pieces to draw: `code`, **bold**, a link as its words. VS Code's reference to another
 * setting is the key between hash signs and in backticks, and the backticks are a part of it: the whole is that
 * setting's title, in code.
 */
export function spansOf(markdown: string): Span[] {
  return markdown
    .replace(/`#gongjubao\.([\w.]+)#`/g, (_, key: string) => `\`${titleOf(key)}\``)
    .split(/(`[^`]+`|\*\*[^*]+\*\*)/)
    .filter((part) => part !== '')
    .map((part): Span => /^`[^`]+`$/.test(part) ? { kind: 'code', text: part.slice(1, -1) }
      : /^\*\*[^*]+\*\*$/.test(part) ? { kind: 'bold', text: part.slice(2, -2) }
        : { kind: 'text', text: part.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') });
}

function kindOf(declared: Declared): { kind: Kind; nullable: boolean } {
  const types = declared.type === undefined ? [] : typeof declared.type === 'string' ? [declared.type] : [...declared.type];
  const nullable = types.includes('null');
  const type = types.find((each) => each !== 'null');
  if (type === 'boolean') return { kind: 'boolean', nullable };
  if (type === 'string') return { kind: declared.enum ? 'enum' : 'string', nullable };
  if (type === 'number' || type === 'integer') return { kind: 'number', nullable };
  if (type === 'array' && declared.items?.type === 'string') return { kind: declared.items.enum ? 'enumList' : 'stringList', nullable };
  return { kind: 'json', nullable };
}

/**
 * Every declared setting as a row, in the manifest's group order and, within a group, its declaration order. One
 * tagged `advanced` is left out, as the Settings editor leaves it out (settings that work in settings.json only).
 */
export function rowsOf(groups: readonly ConfigurationGroup[], text: (raw: string) => string): Row[] {
  return groups.flatMap((group) => Object.entries(group.properties ?? {})
    .filter(([key, declared]) => key.startsWith(PREFIX) && !declared.tags?.includes('advanced'))
    .map(([full, declared]) => {
      const key = full.slice(PREFIX.length);
      const { kind, nullable } = kindOf(declared);
      const values = declared.enum ?? declared.items?.enum;
      return {
        key,
        group: text(group.title ?? ''),
        title: titleOf(key),
        description: text(declared.markdownDescription ?? declared.description ?? ''),
        kind,
        nullable,
        choices: values?.map((value, index) => ({ value, label: declared.enumDescriptions?.[index] !== undefined ? text(declared.enumDescriptions[index]!) : '' })) ?? null,
        scope: declared.scope ?? 'window',
        default: declared.default,
        minimum: declared.minimum ?? null,
        maximum: declared.maximum ?? null,
      };
    }));
}

/**
 * Whether the page may write `value` to `row` (REQ-ARC-030: the page is not trusted; a message is checked against
 * the declared type before anything is written). A `json` row is never written from the page.
 */
export function accepts(row: Row, value: unknown): boolean {
  if (value === null) return row.nullable;
  switch (row.kind) {
    case 'boolean': return typeof value === 'boolean';
    case 'enum': return typeof value === 'string' && row.choices!.some((choice) => choice.value === value);
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value) && inRange(row, value);
    case 'stringList': return Array.isArray(value) && value.every((item) => typeof item === 'string');
    case 'enumList': return Array.isArray(value) && new Set(value).size === value.length
      && value.every((item) => row.choices!.some((choice) => choice.value === item));
    case 'json': return false;
  }
}

/** Whether `value` lies in the row's declared range, which VS Code's Settings editor flags too. */
export function inRange(row: Row, value: number): boolean {
  return (row.minimum === null || value >= row.minimum) && (row.maximum === null || value <= row.maximum);
}

/** Search: every word of the query in the title, the id or the description, in any case (the mockup's frame 5). */
export function matches(row: Row, query: string): boolean {
  const haystack = `${row.title}\n${PREFIX}${row.key}\n${row.description}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}

/** What changed in the settings since the version the page last recorded (the "New in" and "Default changed" marks). */
export interface Marks {
  readonly from: string;
  readonly to: string;
  readonly added: readonly string[];
  readonly changed: Readonly<Record<string, readonly [unknown, unknown]>>;
}

export const defaultsOf = (rows: readonly Row[]): Record<string, unknown> =>
  Object.fromEntries(rows.map((row) => [row.key, row.default]));

/** The marks between two recorded versions' defaults; nothing recorded before gives no marks (an install). */
export function marksBetween(from: string, before: Readonly<Record<string, unknown>> | undefined, to: string, rows: readonly Row[]): Marks | undefined {
  if (before === undefined) return undefined;
  const added = rows.filter((row) => !(row.key in before)).map((row) => row.key);
  const changed = Object.fromEntries(rows
    .filter((row) => row.key in before && JSON.stringify(before[row.key]) !== JSON.stringify(row.default))
    .map((row) => [row.key, [before[row.key], row.default] as const]));
  return { from, to, added, changed };
}

/** The page's storage tabs, as VS Code's Settings editor has them; Remote only in a remote window. */
export type Tab = 'user' | 'remote' | 'workspace';

/**
 * `WorkspaceConfiguration.inspect`'s answer, the layers the page reads. `globalValue` is User and Remote merged, and
 * drops a `null` (measured on VS Code 1.145: `update(key, null, Global)` wrote `null` to settings.json and inspect
 * gave `globalLocalValue: null` and no `globalValue`), so the two halves are read where VS Code gives them.
 */
export interface Inspected {
  readonly defaultValue?: unknown;
  readonly globalValue?: unknown;
  readonly globalLocalValue?: unknown;
  readonly globalRemoteValue?: unknown;
  readonly workspaceValue?: unknown;
}

/** One row on one tab: what the control shows, whether it can be changed there, and where the value in effect is from. */
export interface Place {
  /** The tab's own value, or what it inherits from the layers under it. */
  readonly value: unknown;
  /** Set on this tab (the modified bar, and Reset). */
  readonly modified: boolean;
  /** Why it cannot be changed here: a machine setting on the Workspace tab, or on User in a remote window. */
  readonly blocked: 'machine' | 'remote' | null;
  /** The value in effect in this window, and its layer, when it is not the one shown. */
  readonly effective: { readonly value: unknown; readonly from: Tab | 'default' } | null;
  /** The other tabs that set it. */
  readonly alsoSet: readonly Tab[];
}

/**
 * Where a row's value is on `tab`, and which layer wins. VS Code's order, lowest first: User, Remote, Workspace. A
 * machine setting is never read from a workspace, and in a remote window not from the local User settings either:
 * `ConfigurationTarget.Global` writes it to the remote's settings, so the page sets it on the Remote tab only (the
 * mockup's frames 2 and 3). Not verified on WSL: `globalRemoteValue` and that write.
 */
export function placeOf(row: Row, inspected: Inspected, tab: Tab, remote: boolean): Place {
  const machine = row.scope === 'machine';
  const own: Record<Tab, unknown> = {
    user: 'globalLocalValue' in inspected ? inspected.globalLocalValue : inspected.globalValue,
    remote: remote ? inspected.globalRemoteValue : undefined,
    workspace: inspected.workspaceValue,
  };
  const chain: Tab[] = machine ? (remote ? ['remote'] : ['user']) : ['user', 'remote', 'workspace'];
  const set = (where: Tab) => own[where] !== undefined;
  const fallback = inspected.defaultValue !== undefined ? inspected.defaultValue : row.default;
  const blocked = machine && tab === 'workspace' ? 'machine' : machine && remote && tab === 'user' ? 'remote' : null;
  const below = chain.slice(0, Math.max(0, chain.indexOf(tab))).filter(set).pop();
  const shownFrom: Tab | 'default' = set(tab) ? tab : blocked === null && below !== undefined ? below : 'default';
  const top: Tab | 'default' = chain.filter(set).pop() ?? 'default';
  return {
    value: shownFrom === 'default' ? fallback : own[shownFrom],
    modified: set(tab),
    blocked,
    effective: top !== shownFrom ? { value: top === 'default' ? fallback : own[top], from: top } : null,
    alsoSet: (['user', 'remote', 'workspace'] as Tab[]).filter((where) => where !== tab && set(where)),
  };
}

/** The rows a tab lists: in a remote window the Remote tab holds the machine settings, which are only set there. */
export const onTab = (row: Row, tab: Tab): boolean => tab !== 'remote' || row.scope === 'machine';

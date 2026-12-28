/**
 * The commits pane's columns (REQ-LOG-020, REQ-LOG-021, REQ-LOG-022, REQ-LOG-023).
 */

export const COLUMNS = ['subject', 'author', 'date', 'hash'] as const;
export type ColumnId = (typeof COLUMNS)[number];

/**
 * Subject is not hideable (REQ-LOG-020).
 *
 * The requirement lists Author, Date and Hash as independently hideable and Subject as
 * not — which is right: a row with no subject is a row with nothing to read, and the
 * user would have no way to tell one commit from another.
 */
export const ALWAYS_VISIBLE: ColumnId = 'subject';

export function visibleColumns(hidden: readonly string[]): ColumnId[] {
  const off = new Set(hidden);
  return COLUMNS.filter((column) => column === ALWAYS_VISIBLE || !off.has(column));
}

/**
 * What `log.hiddenColumns` can hold: REQ-LOG-140's Repository (drawn only with more than one repository, first after
 * the lanes, outside the column layout) and the three after Subject.
 */
export const HIDEABLE_COLUMNS = ['repository', 'author', 'date', 'hash'] as const;
export type HideableColumn = (typeof HIDEABLE_COLUMNS)[number];

/** Toggling Subject is a no-op rather than an error — the menu simply never offers it. */
export function toggleColumn(hidden: readonly string[], column: HideableColumn | 'subject'): HideableColumn[] {
  const off = new Set(hidden.filter(isHideable));
  if (column === 'subject') return HIDEABLE_COLUMNS.filter((candidate) => off.has(candidate));
  if (off.has(column)) off.delete(column);
  else off.add(column);
  return HIDEABLE_COLUMNS.filter((candidate) => off.has(candidate));
}

const isColumn = (value: string): value is ColumnId => (COLUMNS as readonly string[]).includes(value);
export const isHideable = (value: unknown): value is HideableColumn =>
  typeof value === 'string' && (HIDEABLE_COLUMNS as readonly string[]).includes(value);

/**
 * The column header's right-click menu is VS Code's own (`webview/context` over the header's
 * `data-vscode-context`, `columnContext`). VS Code gives an extension's menu item no check mark (1.143: the
 * `commands` contribution takes no `toggled`), so each column is a Show or a Hide item, whichever applies, in the
 * column's place: the state the drawn menu's tick showed is in the word. A header cell's click keeps the drawn
 * menu (a button's drop-down, DESIGN §7.4). UT-LOG-020 holds the manifest to this table.
 */
export const COLUMN_SECTION = 'logColumns';

const KEY = { repository: 'logColumnRepository', author: 'logColumnAuthor', date: 'logColumnDate', hash: 'logColumnHash' } as const;

export const COLUMN_MENU: readonly { readonly command: string; readonly group: string; readonly when?: string;
  readonly column?: HideableColumn; readonly show?: boolean }[] = [
  // REQ-LOG-140: only with more than one repository (`logRepositories`), where there is a Repository column.
  { command: 'gongjubao.logShowRepositoryColumn', group: '1_columns', when: 'logRepositories && !logColumnRepository', column: 'repository', show: true },
  { command: 'gongjubao.logHideRepositoryColumn', group: '1_columns', when: 'logRepositories && logColumnRepository', column: 'repository', show: false },
  { command: 'gongjubao.logShowAuthorColumn', group: '1_columns', when: '!logColumnAuthor', column: 'author', show: true },
  { command: 'gongjubao.logHideAuthorColumn', group: '1_columns', when: 'logColumnAuthor', column: 'author', show: false },
  { command: 'gongjubao.logShowDateColumn', group: '1_columns', when: '!logColumnDate', column: 'date', show: true },
  { command: 'gongjubao.logHideDateColumn', group: '1_columns', when: 'logColumnDate', column: 'date', show: false },
  { command: 'gongjubao.logShowHashColumn', group: '1_columns', when: '!logColumnHash', column: 'hash', show: true },
  { command: 'gongjubao.logHideHashColumn', group: '1_columns', when: 'logColumnHash', column: 'hash', show: false },
  { command: 'gongjubao.logResetColumns', group: '2_layout' },
];

/** What the header hands VS Code's menu: which columns show, for the `when` clauses; Repository only with several. */
export function columnContext(hidden: readonly string[], repositories = false): Record<string, unknown> {
  return {
    webviewSection: COLUMN_SECTION, preventDefaultContextMenuItems: true,
    ...(repositories ? { logRepositories: true } : {}),
    ...Object.fromEntries(HIDEABLE_COLUMNS.filter((column) => repositories || column !== 'repository')
      .map((column) => [KEY[column], !hidden.includes(column)])),
  };
}

/**
 * The page message a clicked entry stands for, or null: a context that is not the header's, a command not in the
 * table, or a Show of a column the context says is shown (a Hide of a hidden one), which would toggle it the wrong way.
 */
export function columnMenuMessage(command: string, context: unknown):
  | { kind: 'toggleColumn'; column: HideableColumn } | { kind: 'setColumnLayout'; layout: Record<string, never> } | null {
  if (typeof context !== 'object' || context === null) return null;
  const values = context as Record<string, unknown>;
  const entry = COLUMN_MENU.find((each) => each.command === command);
  if (values.webviewSection !== COLUMN_SECTION || !entry) return null;
  if (!entry.column) return { kind: 'setColumnLayout', layout: {} };
  const shown = values[KEY[entry.column]];
  return typeof shown === 'boolean' && shown !== entry.show ? { kind: 'toggleColumn', column: entry.column } : null;
}

/** REQ-LOG-021: widths and order, persisted per workspace. */
export interface ColumnLayout {
  readonly order: readonly ColumnId[];
  readonly widths: Readonly<Partial<Record<ColumnId, number>>>;
}

const MIN_WIDTH = 40;

/**
 * Normalise a persisted layout.
 *
 * Persisted state outlives the build that wrote it: a column added later is missing from
 * a stored order, and one removed later is still in it. Reconciling here rather than
 * trusting storage is what stops a stale workspace from hiding a column that exists or
 * rendering one that does not.
 */
export function normaliseLayout(stored: Partial<ColumnLayout> | undefined): ColumnLayout {
  const known = (stored?.order ?? []).filter(isColumn);
  const order = [...new Set([...known, ...COLUMNS])];
  const widths: Partial<Record<ColumnId, number>> = {};
  for (const [column, width] of Object.entries(stored?.widths ?? {})) {
    if (isColumn(column) && typeof width === 'number' && Number.isFinite(width)) {
      widths[column] = Math.max(MIN_WIDTH, Math.round(width));
    }
  }
  return { order, widths };
}

/**
 * REQ-LOG-022: mark a commit whose author and committer differ.
 *
 * The specification flags it with an asterisk. The case it exists for is a rebase or a
 * cherry-pick, where the person who wrote the change and the person who applied it are
 * not the same — and reading only the author there tells you something untrue about who
 * put it on this branch.
 *
 * Compared by **email**, not display name. A person who changes how their name is
 * capitalised has not become somebody else, and marking every one of their commits would
 * make the marker mean nothing.
 */
export interface Identity {
  readonly name: string;
  readonly email: string;
}

export const AUTHOR_MARKER = '*';

export function authorDiffers(author: Identity, committer: Identity): boolean {
  return author.email.trim().toLowerCase() !== committer.email.trim().toLowerCase();
}

export function authorTooltip(author: Identity, committer: Identity): string {
  return authorDiffers(author, committer)
    ? `Authored by ${author.name} <${author.email}>\nCommitted by ${committer.name} <${committer.email}>`
    : `${author.name} <${author.email}>`;
}

/** REQ-LOG-023: absolute or relative, with the full timestamp always in the tooltip. */
export const DATE_FORMATS = ['absolute', 'relative'] as const;
type DateFormat = (typeof DATE_FORMATS)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Render a commit date.
 *
 * `iso` is what git gave us with `%aI`/`%cI`, so it carries the original offset. An
 * unparseable value is returned unchanged rather than turned into "Invalid Date" or, worse,
 * a plausible wrong date — `new Date('0')` is 1 January 2000, not an error, which has
 * already produced one confident wrong timestamp in this project.
 */
export function formatDate(iso: string, format: DateFormat, now: number = Date.now()): string {
  // The shape is checked *before* parsing, and a `Number.isNaN` guard alone is not enough:
  // `Date.parse('0')` succeeds and yields 1 January 2000. The first version of this
  // rendered the string `'0'` as "26 years ago" — a confident wrong answer of exactly the
  // kind this project has already shipped once from an ordinal selector.
  if (!ISO_DATE.test(iso)) return iso;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  if (format === 'absolute') return iso.slice(0, 16).replace('T', ' ');

  const elapsed = now - at;
  if (elapsed < 0) return 'just now';
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return plural(Math.floor(elapsed / MINUTE), 'minute');
  if (elapsed < DAY) return plural(Math.floor(elapsed / HOUR), 'hour');
  if (elapsed < 30 * DAY) return plural(Math.floor(elapsed / DAY), 'day');
  if (elapsed < 365 * DAY) return plural(Math.floor(elapsed / (30 * DAY)), 'month');
  return plural(Math.floor(elapsed / (365 * DAY)), 'year');
}

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/** The tooltip is always the full ISO-8601 value, whatever the cell shows. */
export function dateTooltip(iso: string): string {
  return iso;
}

/**
 * Whether a row is a merge (REQ-LOG-001).
 *
 * Read off the layout's own edges rather than a new protocol field: a departure with a
 * `parentIndex` of 1 or more *is* a second parent, so the graph and the row text cannot
 * disagree about which commits are merges. `-1` is a line merely passing the row.
 * A row with parents that are not drawn is one too.
 */
export function isMergeCommit(row: { readonly edges: readonly { readonly parentIndex: number }[]; readonly undrawnLabel?: string }): boolean {
  return row.undrawnLabel !== undefined || row.edges.some((edge) => edge.parentIndex >= 1);
}

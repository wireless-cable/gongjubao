/**
 * Which rows the log actually builds (REQ-PERF-002).
 *
 * "DOM node count stays proportional to the viewport, not to history length", with the
 * acceptance stated as a measurement: the node count at 250 000 commits is within 2× the
 * count at 500. That is a property of this arithmetic alone, so it belongs where a test can
 * reach it — it lived inline in the webview's `render`, where nothing below tier 3 could
 * see it, and tier 3 cannot load 250 000 commits.
 *
 * `overscan` rows are built above and below the viewport so a scroll of one row does not
 * expose an unpainted band. It is a constant, so it moves the window's size by a constant
 * and not with `rowCount` — which is the property the requirement is about.
 */
export interface Viewport {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly rowHeight: number;
  readonly rowCount: number;
  readonly overscan: number;
}

/** The half-open-at-neither-end range of row indices to build: both ends are inclusive. */
export interface Window {
  readonly first: number;
  readonly last: number;
  /** How many rows that is — the number of nodes the list holds. */
  readonly count: number;
}

export function visibleWindow(viewport: Viewport): Window {
  const { scrollTop, viewportHeight, rowHeight, rowCount, overscan } = viewport;
  if (rowCount <= 0 || rowHeight <= 0) return { first: 0, last: -1, count: 0 };

  // Clamped to the end of the list rather than to zero: scrolling, then filtering down to
  // fewer rows than the scroll offset covers, otherwise leaves `first` past `last` and the
  // list renders empty until the next scroll event.
  const firstVisible = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const first = Math.min(Math.max(0, firstVisible - overscan), Math.max(0, rowCount - 1));
  const span = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + overscan * 2;
  const last = Math.min(rowCount - 1, first + span);
  return { first, last, count: last - first + 1 };
}

/**
 * Append a page to the rows already loaded, in place.
 *
 * `[...rows, ...page]` copied everything loaded so far for every page: 250 000 commits in pages
 * of 500 measured **1 196 ms** that way against **36 ms** appended. Not `push(...page)`,
 * whose argument count has an engine limit a large page can exceed. In place is safe because
 * every reader runs on the same thread, between messages, and takes the list synchronously.
 */
export function appendPage<T>(rows: T[], page: readonly T[]): T[] {
  for (const row of page) rows.push(row);
  return rows;
}

/** The person fields of a Log row, which repeat across a history: a few dozen people, 250 000 rows. */
interface PeopleFields {
  author: string;
  authorEmail: string;
  committer: string;
  committerEmail: string;
}

/**
 * Each row's author and committer names and emails, swapped for one shared string per value.
 * The rows come out of `JSON.parse`, so every row held its own copies: measured at
 * 172 MB for 250 000 rows, 141 MB pooled. `pool` lives as long as the drawing and is cleared on
 * a reload, so it is bounded by the people in the history on screen. In place, as `appendPage` is.
 */
export function internPeople(rows: readonly PeopleFields[], pool: Map<string, string>): void {
  const shared = (value: string): string => {
    const known = pool.get(value);
    if (known !== undefined) return known;
    pool.set(value, value);
    return value;
  };
  for (const row of rows) {
    row.author = shared(row.author);
    row.authorEmail = shared(row.authorEmail);
    row.committer = shared(row.committer);
    row.committerEmail = shared(row.committerEmail);
  }
}

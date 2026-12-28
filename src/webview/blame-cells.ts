import { visibleText } from '../core/l10n/shown';
import type { BlameColumn, BlameRow } from '../core/blame/columns';
import { BLAME_TEXT_ID, blameText } from '../core/blame/toggle';

/** The toggle's words as the host localised them (English when the page has none). */
export const BLAME_TEXT = blameText(document.getElementById(BLAME_TEXT_ID)?.textContent);

/** Blame cells and the toggle's tooltip (REQ-BLM-030/031), shared by the CodeMirror columns and the three-pane rows. */

/** A theme colour id (`gongjubao.blameAuthor1`) as the webview's CSS variable. */
export const cssColour = (id: string): string => `var(--vscode-${id.replace('.', '-')})`;

/** A row's cell: the author's hue and band, the age tint (theme colour, mixed), or nothing for a line with no blame. */
export function paintCell(cell: HTMLElement, row: BlameRow | undefined, width: number): void {
  cell.className = 'blame-cell';
  cell.textContent = row?.t ?? '';
  cell.style.width = `${width}ch`;
  cell.title = row?.h ?? '';
  if (row?.k) cell.dataset['commit'] = row.k;
  if (!row || row.s < 0) return;
  if (row.c) {
    cell.style.color = cssColour(row.c);
    cell.style.background = cssColour(row.c.replace('blameAuthor', 'blameBand'));
  } else {
    cell.style.background = `color-mix(in srgb, var(--vscode-foreground) ${Math.round(25 * (1 - row.s))}%, transparent)`;
  }
}

/** The toggle's tooltip: what pressing it does, and each column that has no blame (or only some), and why. */
export function whyTooltip(show: boolean, panes: readonly (BlameColumn | undefined)[] | null, names: readonly string[]): string {
  const why = (panes ?? []).flatMap((pane, index) => {
    const reason = pane && ('why' in pane ? pane.why : pane.note);
    return reason ? [`${visibleText(names[index] ?? '')}: ${reason}`] : [];
  });
  return [show ? BLAME_TEXT.hide : BLAME_TEXT.show, ...why].join('\n');
}

/** " · no blame" after the heading of each column that has none while blame is shown, so it reads without hovering. */
export function markNoBlame(headings: readonly (Element | null | undefined)[], show: boolean, panes: readonly (BlameColumn | undefined)[] | null): void {
  headings.forEach((heading, index) => {
    heading?.querySelector(':scope > .blame-none')?.remove();
    const pane = panes?.[index];
    if (!heading || !show || !pane || !('why' in pane)) return;
    const note = document.createElement('span');
    note.className = 'blame-none';
    note.textContent = ` · ${BLAME_TEXT.none}`;
    heading.append(note);
  });
}

/** A column's rows with the author only (the date stays in the hover): the narrow cell the three-pane rows use. */
export function namesOnly(column: BlameColumn): BlameColumn {
  if ('why' in column) return column;
  const rows = column.rows.map((row) => ({ ...row, t: row.t.split('\u00a0')[0]?.trimEnd() ?? '' }));
  return { ...column, rows, width: Math.min(16, Math.max(1, ...rows.map((row) => [...row.t].length))) };
}

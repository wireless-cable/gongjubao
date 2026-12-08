/**
 * Conflict markers, as git writes them (REQ-CNF-020, and the chunk model behind the merge
 * view).
 *
 * Measured on git 2.55, merging two edits to one line:
 *
 * ```
 * <<<<<<< HEAD          ours starts
 * MINE
 * ||||||| 966cad0       base — ONLY in diff3 / zdiff3 style
 * two
 * =======               theirs starts
 * OTHER
 * >>>>>>> other         ends
 * ```
 *
 * **The base section is absent by default.** git's default `merge.conflictStyle` is `merge`,
 * which writes no `|||||||` line at all; only `diff3` and `zdiff3` include one. So the merge
 * view's *Base version* pane cannot be recovered from the file — it is read from the index,
 * where git keeps all three sides as stages 1, 2 and 3 regardless of marker style.
 */

export interface ConflictChunk {
  /** Line index of the `<<<<<<<` line, zero-based. */
  readonly start: number;
  /** Line index of the `>>>>>>>` line, zero-based. */
  readonly end: number;
  /** The label after `<<<<<<<`, usually `HEAD`. */
  readonly oursLabel: string;
  /** The label after `>>>>>>>`, usually the incoming ref. */
  readonly theirsLabel: string;
  readonly ours: readonly string[];
  readonly theirs: readonly string[];
  /** Present only under `diff3`/`zdiff3`; `null` under the default style. */
  readonly base: readonly string[] | null;
}


/**
 * Whether a line is this marker as git writes it: the seven characters, then a space, a line
 * break or the end — `markerShape`'s test. By prefix alone, an RST heading underline
 * `==========` inside a side would be the separator, and Accept Yours would drop half the side.
 */
const isMarker = (line: string, marker: string): boolean => line.startsWith(marker) && /^(\s|$)/.test(line.slice(marker.length));

/**
 * Find every conflict block in a file's text.
 *
 * A malformed block — one that starts and never ends — is skipped rather than guessed at.
 * The alternative is offering to "resolve" a region whose extent we invented, which would
 * write the wrong bytes into somebody's source file.
 */
export function parseConflicts(text: string, size = 7): ConflictChunk[] {
  // At the file's `conflict-marker-size`, the only size git writes and reads its markers at.
  const [OURS, BASE, THEIRS, ENDS] = ['<', '|', '=', '>'].map((mark) => mark.repeat(size)) as [string, string, string, string];
  const lines = text.split('\n');
  const chunks: ConflictChunk[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string;
    if (!isMarker(line, OURS)) continue;

    const ours: string[] = [];
    const base: string[] = [];
    const theirs: string[] = [];
    let section: 'ours' | 'base' | 'theirs' = 'ours';
    let sawBase = false;
    let end = -1;
    let theirsLabel = '';

    for (let scan = index + 1; scan < lines.length; scan += 1) {
      const current = lines[scan] as string;
      if (isMarker(current, OURS)) break; // A new block began; this one never closed.
      if (isMarker(current, BASE)) {
        section = 'base';
        sawBase = true;
        continue;
      }
      if (isMarker(current, THEIRS)) {
        section = 'theirs';
        continue;
      }
      if (isMarker(current, ENDS)) {
        end = scan;
        theirsLabel = current.slice(ENDS.length).trim();
        break;
      }
      (section === 'ours' ? ours : section === 'base' ? base : theirs).push(current);
    }

    if (end === -1) continue;
    chunks.push({
      start: index,
      end,
      oursLabel: line.slice(OURS.length).trim(),
      theirsLabel,
      ours,
      theirs,
      base: sawBase ? base : null,
    });
    index = end;
  }

  return chunks;
}

/**
 * For a half-edited block: the 1-based numbers of the lines of `text` that start like a conflict marker of
 * exactly `size` characters (`conflict-marker-size`, 7 unless the file's attributes say otherwise; git matches that size
 * only), then whitespace or the line's end, as git's markers and `git diff --check` read them, and are not content.
 * Content is counted, not matched: a marker-like line may appear as often as the merge can bring it, its base count plus
 * what each side added (`base + max(0, ours - base) + max(0, theirs - base)`), so a Markdown `=======` underline the
 * file had, or one each side added, is the file's own; a copy beyond that is stray, and so is every line of a block
 * whose `<<<<<<<` was deleted. ponytail: a stray copy within that count passes; the stages cannot tell them apart.
 */
export function strayMarkerLines(text: string, stages: { base: string; ours: string; theirs: string }, size = 7): number[] {
  const marker = new RegExp(`^(?:<{${size}}|\\|{${size}}|={${size}}|>{${size}})(?:\\s|$)`);
  const counts = (source: string) => {
    const found = new Map<string, number>();
    for (const line of source.split(/\r?\n/)) if (marker.test(line)) found.set(line, (found.get(line) ?? 0) + 1);
    return found;
  };
  const [base, ours, theirs] = [counts(stages.base), counts(stages.ours), counts(stages.theirs)];
  const allowed = (line: string) => {
    const b = base.get(line) ?? 0;
    return b + Math.max(0, (ours.get(line) ?? 0) - b) + Math.max(0, (theirs.get(line) ?? 0) - b);
  };
  const seen = new Map<string, number>();
  const stray: number[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!marker.test(line)) return;
    const n = (seen.get(line) ?? 0) + 1;
    seen.set(line, n);
    if (n > allowed(line)) stray.push(index + 1);
  });
  return stray;
}

/**
 * The widest marker a single-size reader reads. A legal size up to 2^31-1 made `'<'.repeat(size)` throw
 * (V8 stops near 2^29); the merge view refuses a file whose size is at this cap or above.
 */
export const WIDEST_MARKER = 1 << 16;

/**
 * `git check-attr -z conflict-marker-size -- <path>…`'s output (path, attribute, value, each NUL-ended): each path's
 * size as git 2.49 and later read it (probed on 2.49; 2.52; 2.56): a decimal from 1 to 2^31-1, else 7, at most
 * `WIDEST_MARKER`. git 2.47 and earlier read with `atoi` (`1e1` is 1 there), and merge-ort writes the size from before
 * the merge, so a guard reads the widths from the file instead (`conflictBlocksIn`). A path git did not list is not in
 * the map; read it as 7.
 */
export function markerSizesOf(checkAttr: string | null): Map<string, number> {
  const fields = (checkAttr ?? '').split('\0');
  const sizes = new Map<string, number>();
  for (let at = 0; at + 2 < fields.length; at += 3) {
    const value = fields[at + 2] as string;
    const size = /^\+?\d+$/.test(value) ? Number(value) : 0;
    sizes.set(fields[at] as string, size >= 1 && size <= 2 ** 31 - 1 ? Math.min(size, WIDEST_MARKER) : 7);
  }
  return sizes;
}

/**
 * The conflict blocks in `text`, at the widths written in it, the most at any one. The
 * attribute does not say which width git wrote (git 2.24's `atoi`, merge-ort's size from before the merge, a size past
 * `WIDEST_MARKER`); every distinct run of `<`s that opens a line, then whitespace or the end, is tried.
 */
export function conflictBlocksIn(text: string): number {
  const widths = new Set([...text.matchAll(/^(<+)(?=\s|$)/gm)].map((match) => (match[1] as string).length));
  return Math.max(0, ...[...widths].map((width) => parseConflicts(text, width).length));
}

/** A line that could open a conflict block at any `conflict-marker-size` (`<`s, then whitespace or the end): only then
 * is the file's size worth a `git check-attr`. */
export function mayHaveMarkers(text: string): boolean {
  return /^<+(?:\s|$)/m.test(text);
}

/**
 * A stage the merge view must not round-trip as text. A NUL byte,
 * or U+FFFD where the executor's UTF-8 decoding met bytes that are not UTF-8.
 * ponytail: a text file that really contains U+FFFD is refused too; it is offered the conflicts
 * list's take-one-side, which copies bytes.
 */
export function looksBinary(text: string): boolean {
  return text.includes('\0') || text.includes('\uFFFD');
}

/**
 * A conflicted file's text with each marker line cut to its marker and every line break to
 * `\n`, so the file git wrote and the same merge redone by `git merge-file` compare equal whatever
 * the labels (`HEAD`, a branch, a hash) and the checkout's line endings.
 */
export function markerShape(text: string, size = 7): string {
  // At the file's `conflict-marker-size`, the only size git writes and reads its markers at.
  const marker = new RegExp(`^(<{${size}}|\\|{${size}}|={${size}}|>{${size}})(?=\\s|$)`);
  return text.split(/\r?\n/).map((line) => marker.exec(line)?.[1] ?? line).join('\n');
}

/**
 * `git merge-file -p` over the three stages' files as the merge view redoes git's merge, in the repository's
 * `merge.conflictStyle` and at the file's `conflict-marker-size` (without it merge-file writes 7 characters
 * where git wrote the configured size). The size is passed only when it is not git's default 7.
 */
export function redoArgs(style: string | undefined, size: number, files: readonly string[]): string[] {
  return ['merge-file', '-p', ...(style === 'diff3' ? ['--diff3'] : style === 'zdiff3' ? ['--zdiff3'] : []), ...markerSizeArgs(size), '--', ...files];
}

/** `merge-file`'s `--marker-size=<n>` (git 2.25 has it), only when the size is not git's default 7. */
export function markerSizeArgs(size: number): string[] {
  return size === 7 ? [] : [`--marker-size=${size}`];
}

export type Resolution = 'ours' | 'theirs' | 'both-ours-first' | 'both-theirs-first' | 'base';

/** The five, as values, so a message from a webview can be checked against them. */
export const RESOLUTIONS: readonly Resolution[] = [
  'ours', 'theirs', 'both-ours-first', 'both-theirs-first', 'base',
];

/**
 * Whether a string names a resolution.
 *
 * A cast — `event.action as Resolution` — on a value that arrives from a webview is not
 * enough. `resolvedLines` is an exhaustive switch with no default, so an unknown value
 * returns `undefined` and the spread in `result()` throws: it fails closed, but as an
 * unhandled rejection nobody can read. Asking first is the same safety, legibly.
 */
export function isResolution(value: unknown): value is Resolution {
  return typeof value === 'string' && (RESOLUTIONS as readonly string[]).includes(value);
}

/** The lines a chunk becomes once resolved one way. */
export function resolvedLines(chunk: ConflictChunk, resolution: Resolution): string[] {
  switch (resolution) {
    case 'ours': return [...chunk.ours];
    case 'theirs': return [...chunk.theirs];
    case 'both-ours-first': return [...chunk.ours, ...chunk.theirs];
    case 'both-theirs-first': return [...chunk.theirs, ...chunk.ours];
    case 'base': return [...(chunk.base ?? [])];
  }
}

/** Where the three sides live in the index, whatever marker style is configured. */
export function stageArgs(stage: 1 | 2 | 3, path: string): string[] {
  return ['show', `:${stage}:${path}`];
}

/**
 * Whether this extension should contribute conflict CodeLens at all (REQ-CNF-021).
 *
 * *"Where the built-in `merge-conflict` extension is active, the extension MUST NOT
 * contribute a second set of identical CodeLens actions on the same ranges."*
 *
 * **The decision is made from a setting, never from which extensions are installed.**
 * REQ-ARC-003 forbids behaviour that changes with the extensions present — and the build gate
 * enforces it by rejecting `getExtension` outright — while REQ-CNF-021 asks us not to double
 * up with the built-in. Both hold at once because `merge-conflict` is not a third-party
 * extension a user might or might not have: it **ships inside VS Code**, verified in
 * `resources/app/extensions/merge-conflict`, so its presence is not a variable. What varies
 * is `merge-conflict.codeLens.enabled`, which defaults to `true` — so standing down is the
 * normal case, and contributing is what happens for a user who has turned the built-in's
 * lenses off.
 *
 * The residual case is a user who disables the whole built-in extension without touching its
 * setting: we stand down and they see no lenses from either side. Reading the setting is
 * still the right trade, because the alternative is the behaviour REQ-ARC-003 exists to
 * prevent — and that user can turn the setting off to get ours.
 *
 * Pure, because "are we allowed to draw these" is a rule, and rules belong where they can be
 * tested without a window.
 */
export function shouldContributeLenses(builtIn: { codeLensEnabled: boolean }): boolean {
  return !builtIn.codeLensEnabled;
}

export const BUILT_IN_CODE_LENS_SETTING = 'merge-conflict.codeLens.enabled';

/**
 * REQ-CNF-020's actions, in the order the built-in lists its own, in our words: the built-in's
 * *Current* / *Incoming* are Yours / Theirs here (DESIGN.md).
 */
export const LENS_ACTIONS = [
  { id: 'ours', title: 'Accept Yours' },
  { id: 'theirs', title: 'Accept Theirs' },
  { id: 'both-ours-first', title: 'Accept Both' },
  { id: 'merge', title: 'Open in Merge View' },
] as const;

/**
 * Repository identity as a decoration, never a tree level (REQ-GIT-033).
 *
 * The user must never expand a repository node to reach a file, so identity is a badge
 * on the row: a short label and a stable colour. The mockups render it as a coloured
 * chip on the changes tree and a 3px stripe at the left edge of a log row.
 */

import { normalisePath } from './paths';

/**
 * A slot's colour: a VS Code `charts.*` theme token, the one source for the Repositories view's icon and the Log's
 * Repository bar, so a repository has one hue in both (REQ-TW-005, REQ-TW-034).
 */
export const SLOT_COLOURS = ['charts.blue', 'charts.green', 'charts.purple', 'charts.orange', 'charts.yellow'] as const;

export const BADGE_SLOTS = SLOT_COLOURS.length;

export interface RepositoryIdentity {
  root: string;
  /** The short name shown on the badge — the last segment of the root. */
  label: string;
  /** 0…BADGE_SLOTS-1, stable for a given set of roots. */
  slot: number;
}

/**
 * Derive a label per repository, lengthening it only as far as needed to disambiguate.
 *
 * `app` and `app/vendor/sdk` become `app` and `sdk`; two repositories both ending in
 * `sdk` become `vendor/sdk` and `tools/sdk`, because a badge that reads the same on two
 * rows tells the user nothing.
 */
export function deriveIdentities(roots: readonly string[]): RepositoryIdentity[] {
  const normalised = roots.map(normalisePath);
  const segments = new Map(normalised.map((root) => [root, root === '' ? [] : root.split('/')]));

  const labels = new Map<string, string>();
  for (const root of normalised) {
    const parts = segments.get(root) as string[];
    if (parts.length === 0) {
      labels.set(root, 'workspace');
      continue;
    }
    let take = 1;
    let label = parts.slice(-take).join('/');
    // Lengthen while another root would produce the same label.
    while (take < parts.length) {
      const clashes = normalised.some((other) => {
        if (other === root) return false;
        const otherParts = segments.get(other) as string[];
        return otherParts.slice(-take).join('/') === label;
      });
      if (!clashes) break;
      take += 1;
      label = parts.slice(-take).join('/');
    }
    labels.set(root, label);
  }

  return normalised.map((root) => ({
    root,
    label: labels.get(root) as string,
    slot: assignSlots(normalised).get(root) as number,
  }));
}

/**
 * FNV-1a, 32-bit. Small, dependency-free and stable — the same string gives the same
 * number in every process, which is what REQ-TW-005 means by "so two windows agree".
 */
export function hashPath(path: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) {
    hash ^= path.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * A colour slot per repository (REQ-TW-005).
 *
 * The slot is derived from the path, not from position in the list, so it survives a
 * reload and matches in a second window on the same workspace. Where two paths hash to
 * the same slot the later one probes forward, because the acceptance criterion also
 * requires two repositories to have two *distinct* colours — and with a fixed palette
 * those two demands can only both hold if collisions are resolved somehow. Probing in
 * sorted-path order keeps the resolution deterministic too.
 */
export function assignSlots(roots: readonly string[]): Map<string, number> {
  const assigned = new Map<string, number>();
  const taken = new Set<number>();

  for (const root of [...roots].sort((a, b) => a.localeCompare(b))) {
    const preferred = hashPath(root) % BADGE_SLOTS;
    let slot = preferred;
    // More repositories than colours: reuse rather than refuse.
    for (let probe = 0; probe < BADGE_SLOTS && taken.has(slot); probe++) {
      slot = (preferred + probe + 1) % BADGE_SLOTS;
    }
    assigned.set(root, slot);
    taken.add(slot);
  }

  return assigned;
}

/**
 * Whether identity needs showing at all.
 *
 * With one repository the badge is noise on every row; the mockups show it only once
 * more than one repository is in play.
 */
export function shouldShowIdentity(roots: readonly string[]): boolean {
  return roots.length > 1;
}

/** REQ-TW-034: whether row `index` is in the same repository as the row above it, so it does not repeat the name. */
export function continuesRun(rootAt: (index: number) => unknown, index: number): boolean {
  return index > 0 && rootAt(index) !== undefined && rootAt(index) === rootAt(index - 1);
}

/**
 * REQ-TW-034: the repository name pinned at the top of a scrolled list, or `undefined` when the top row's run shows
 * its own name (its first row starts at the top or below it). `index` is the top row; `offset` (0 or negative) moves
 * the name up with the run's last row, so the next run's first row takes the top without two names overlapping.
 */
export function repositoryPin(rootAt: (index: number) => unknown, scrollTop: number, rowHeight: number,
  rowCount: number): { index: number; offset: number } | undefined {
  if (rowCount <= 0 || rowHeight <= 0) return undefined;
  const top = Math.min(Math.floor(Math.max(0, scrollTop) / rowHeight), rowCount - 1);
  const root = rootAt(top);
  if (root === undefined) return undefined;
  if (!continuesRun(rootAt, top) && scrollTop <= top * rowHeight) return undefined;
  return { index: top, offset: rootAt(top + 1) === root ? 0 : top * rowHeight - scrollTop };
}

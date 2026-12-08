/**
 * The refs this extension keeps so that gc cannot take what it saved: a file's copy
 * before a side is taken or an operation aborted (`backup`), and a commit only a pruned or deleted
 * worktree had (`pruned`, `removed`), and a root commit Undo Commit took off its branch (`undo`), a deleted tag's object (`tag`) and the tip an overwritten branch had (`branch`). Each name carries the time it was made, in milliseconds:
 * `refs/gongjubao/<kind>/<ms>-<id>`, so they can be let go after `KEPT_MAX_AGE_MS`. Worktree refs
 * named `refs/gongjubao/<kind>/<sha>`, with no time, are kept.
 */

export const KEPT_KINDS = ['backup', 'pruned', 'removed', 'undo', 'tag', 'branch'] as const;
export type KeptKind = (typeof KEPT_KINDS)[number];

/** 30 days. */
export const KEPT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** The ref for `id` (a blob, or `<n>` for a backup; a commit for a worktree), made at `now`. */
export function keptRef(kind: KeptKind, now: number, id: string): string {
  return `refs/gongjubao/${kind}/${Math.trunc(now)}-${id}`;
}

/**
 * Every kept ref: name, object id and symref target, NUL-separated, one per line. A symref named like a kept ref (`refs/gongjubao/backup/<ms>-77 -> refs/heads/x`)
 * was deleted through, taking the branch and its reflog; its target is listed so it is skipped.
 */
export function listKeptArgs(): string[] {
  return ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', ...KEPT_KINDS.map((kind) => `refs/gongjubao/${kind}/`)];
}

export interface KeptRef { readonly ref: string; readonly oid: string }

/**
 * Which of `listed` (the output of `listKeptArgs`) are older than `maxAge` at `now`, which carry
 * no time, and which are symrefs (never dropped: deleting one through could take what it names).
 */
export function keptToDrop(listed: string, now: number, maxAge = KEPT_MAX_AGE_MS): { drop: KeptRef[]; undated: string[]; symrefs: string[] } {
  const drop: KeptRef[] = [];
  const undated: string[] = [];
  const symrefs: string[] = [];
  for (const line of listed.split('\n').filter((each) => each.trim() !== '')) {
    const [ref = '', oid = '', symref = ''] = line.split('\0');
    if (symref.trim() !== '') {
      symrefs.push(ref);
      continue;
    }
    if (!/^[0-9a-f]{40,64}$/.test(oid)) continue;
    const match = /^refs\/gongjubao\/(?:backup|pruned|removed|undo)\/(\d{13})-[0-9a-z]+$/.exec(ref);
    if (!match) {
      if (/^refs\/gongjubao\/(?:backup|pruned|removed|undo)\//.test(ref)) undated.push(ref);
      continue;
    }
    if (now - Number(match[1]) > maxAge) drop.push({ ref, oid });
  }
  return { drop, undated, symrefs };
}

/** The argv that drops kept refs: never through a symref, all or none (`delete <ref> <oid>`). */
export const DROP_ARGS = ['update-ref', '--no-deref', '--stdin'] as const;

/**
 * `git update-ref --no-deref --stdin` input that deletes `refs`, each only if it still names the
 * object listed (a ref repointed between the listing and the delete was deleted
 * anyway; now git refuses the whole transaction).
 */
export function dropStdin(refs: readonly KeptRef[]): string {
  return refs.map(({ ref, oid }) => `delete ${ref} ${oid}\n`).join('');
}

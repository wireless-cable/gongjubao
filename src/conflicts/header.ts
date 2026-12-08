import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { counter, type HeaderInfo } from '../core/conflicts/header';
import type { GitExecutor } from '../git/executor';
import type { Repository } from '../repository/manager';
import type { RewriteMarks } from '../rewrite/marks';

/**
 * What the operation header of Changes shows (REQ-CNF-035), read from the git directory: the state files git keeps
 * for the operation, and one `git log` for the commit's subject. Null while no merge, rebase, cherry-pick or revert is
 * in progress.
 */
export async function readHeader(git: GitExecutor, repository: Repository, marks?: RewriteMarks): Promise<HeaderInfo | null> {
  const { operation } = repository.state;
  if (operation === 'none' || operation === 'bisect') return null;
  const cwd = repository.root;
  const file = (relative: string): string | null => {
    const path = join(repository.gitDir, relative);
    try {
      return existsSync(path) ? readFileSync(path, 'utf8').trim() : null;
    } catch {
      return null;
    }
  };
  // REQ-GIT-050: through git, since a reftable repository keeps all but MERGE_HEAD as refs.
  const resolve = async (name: string) => (await git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', name], { cwd }))?.trim() || null;
  /** A branch (local or remote) pointing exactly at `sha`, else the hash abbreviated. */
  const named = async (sha: string) => {
    const refs = await git.textOrNull(['for-each-ref', '--format=%(refname:short)', `--points-at=${sha}`, 'refs/heads', 'refs/remotes'], { cwd });
    return refs?.split('\n').map((line) => line.trim()).find(Boolean) ?? sha.slice(0, 8);
  };
  const subjectOf = async (sha: string) => (await git.textOrNull(['log', '-1', '--format=%s', '--end-of-options', sha], { cwd }))?.trim() ?? null;

  let branch = repository.state.branch;
  let other: string | null = null;
  let commit: string | null = null;
  let progress: HeaderInfo['progress'] = null;
  if (operation === 'rebase') {
    const dir = existsSync(join(repository.gitDir, 'rebase-merge')) ? 'rebase-merge' : 'rebase-apply';
    const head = file(`${dir}/head-name`);
    if (head !== null && head.startsWith('refs/heads/')) branch = head.slice('refs/heads/'.length);
    const onto = file(`${dir}/onto`);
    if (onto !== null) other = await named(onto);
    const done = counter(file(dir === 'rebase-merge' ? 'rebase-merge/msgnum' : 'rebase-apply/next'));
    const total = counter(file(dir === 'rebase-merge' ? 'rebase-merge/end' : 'rebase-apply/last'));
    if (done !== null && total !== null) progress = { done, total };
    commit = file('rebase-merge/stopped-sha') ?? await resolve('REBASE_HEAD');
  } else if (operation === 'merge') {
    commit = await resolve('MERGE_HEAD');
    if (commit !== null) other = await named(commit);
  } else {
    commit = await resolve(operation === 'cherry-pick' ? 'CHERRY_PICK_HEAD' : 'REVERT_HEAD');
  }
  const mark = operation === 'rebase' ? marks?.get(repository.root, repository.gitDir) : undefined;
  const head = await resolve('HEAD');
  return {
    operation, branch, other, head: head === null ? null : head.slice(0, 8),
    commit: commit === null ? null : commit.slice(0, 8),
    subject: commit === null ? null : await subjectOf(commit),
    progress,
    rewrite: mark ? { kind: mark.kind, commit: mark.commit.slice(0, 8), subject: mark.subject, later: mark.later } : null,
  };
}

import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { unpushedArgs } from '../core/branches/manage';
import { message, type Message } from '../core/l10n/message';
import { contentsOf, onDisk } from '../commit/files-now';
import type { GitExecutor } from '../git/executor';

/** What goes when git removes the folder of a submodule: it asks nothing and keeps no copy of the files. */
export interface SubmoduleWork {
  /** Changed and untracked files, those of the submodules in it too. */
  readonly changes: number;
  /** Files that its `.gitignore` names, such as a local configuration; a folder counts once. */
  readonly ignored: number;
  /** Commits on no remote, and stashes. */
  readonly unpushed: number;
  readonly stashes: number;
  /** The repository is in the folder itself (an old submodule, or a clone), and not in the outer one's `modules`. */
  readonly own: boolean;
  /** What git said and the time and size of each file in the folder, for a comparison after a question. */
  readonly seen: string;
}

/**
 * The work in the submodule at `path` of the repository at `root`, or null when it could not be read: unknown, never "nothing".
 * `repository`: another repository in it, which would go with its commits: git counts it as one file.
 */
export async function submoduleWork(git: Pick<GitExecutor, 'textOrNull'>, root: string, path: string): Promise<SubmoduleWork | { repository: string } | null> {
  const at = join(root, path);
  let names: string[];
  try {
    if (!lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) return { changes: 0, ignored: 0, unpushed: 0, stashes: 0, own: false, seen: '' };
    names = readdirSync(at);
  } catch {
    return null;
  }
  const contents = contentsOf(at, true);
  if (contents.repository !== undefined) return { repository: `${path}${contents.repository}` };
  // Not checked out: each file in the folder is one that git does not know. git run there would answer for the outer repository.
  if (!names.includes('.git')) return { changes: contents.files, ignored: 0, unpushed: 0, stashes: 0, own: false, seen: contents.is };
  const [status, unpushed, stashes] = await Promise.all([
    ['status', '--porcelain', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none'], [...unpushedArgs], ['stash', 'list'],
  ].map((args) => git.textOrNull(args, { cwd: at })));
  if (status == null || stashes == null || !/^\d+$/.test(unpushed?.trim() ?? '')) return null;
  const listed: string[] = [];
  const records = status.split('\0').filter((record) => record !== '');
  // A renamed file has its old name as a record of its own.
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] as string;
    listed.push(record);
    if (/^(?:[RC].|.[RC]) /.test(record)) index += 1;
  }
  const ignored = listed.filter((record) => record.startsWith('!! ')).length;
  return {
    changes: listed.length - ignored, ignored, unpushed: Number(unpushed), stashes: stashes.split('\n').filter((line) => line !== '').length,
    own: onDisk(join(at, '.git')) === 'folder',
    seen: [status, unpushed, stashes, contents.is].join('\n'),
  };
}

export const hasWork = (work: SubmoduleWork): boolean => work.changes + work.ignored + work.unpushed + work.stashes > 0;

export const workLine = (path: string, work: SubmoduleWork): Message =>
  message('{0}: {1,choice,0#no changed files|1#1 changed file|2#{1} changed files}, {2,choice,0#no ignored files|1#1 ignored file|2#{2} ignored files}, {3,choice,0#no commits|1#1 commit|2#{3} commits} on no remote, {4,choice,0#no stashes|1#1 stash|2#{4} stashes}',
    path, work.changes, work.ignored, work.unpushed, work.stashes);

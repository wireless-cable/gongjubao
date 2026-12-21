import { existsSync } from 'node:fs';
import { WORKING, type CommitRevision, type Revision } from '../core/diff/revision';
import { stashTitle, type StashContent, type StashFile } from '../core/stash/files';
import type { StashEntry } from '../core/stash/stash';

/** A file of a stash, as its row on the Stashes tab holds it. */
export interface StashedFile { readonly repository: { readonly root: string }; readonly entry: StashEntry; readonly content: StashContent; readonly file: StashFile }

/** The commit that holds a file as it was stashed: an unversioned file is in the stash's third parent. */
const commitOf = ({ entry, content, file }: StashedFile): string => (file.untracked && content.untracked !== null ? content.untracked : entry.sha);

/**
 * REQ-SHV-010: the stashed version, read-only, against the local file. A file the stash renamed is compared with the local
 * file under its old name while only that one is there (`openDiff` finds the new name in the stash).
 */
export function stashedWithLocal(node: StashedFile): { repositoryRoot: string; path: string; left: CommitRevision; right: Revision } {
  const { repository, file, entry } = node;
  const here = (path: string) => existsSync(`${repository.root}/${path}`);
  const path = file.originalPath !== undefined && !here(file.path) && here(file.originalPath) ? file.originalPath : file.path;
  return { repositoryRoot: repository.root, path, left: { kind: 'commit', rev: commitOf(node), label: stashTitle(entry.message) }, right: WORKING };
}

/** What the stash did to the file: the commit it was made on against the stashed version. */
export function stashedChange(node: StashedFile): { repositoryRoot: string; path: string; left: CommitRevision; right: CommitRevision } {
  return {
    repositoryRoot: node.repository.root, path: node.file.path, left: { kind: 'commit', rev: node.content.base },
    right: { kind: 'commit', rev: commitOf(node), label: stashTitle(node.entry.message) },
  };
}

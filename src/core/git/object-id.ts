/**
 * Object ids whatever the repository's object format (REQ-GIT-050).
 *
 * A repository is `sha1` (40 hex digits) or `sha256` (64), and its refs are `files` or `reftable`.
 * Both are read from the repository (`formatArgs`) and kept with it; nothing here assumes one.
 * A pattern that has to recognise an id without knowing the repository accepts either width.
 */

export type ObjectFormat = 'sha1' | 'sha256';

export interface RepositoryFormats {
  readonly object: ObjectFormat;
  /** `files` or `reftable`, or whatever a later git reports (REQ-GIT-052: passed through). */
  readonly ref: string;
}

/** What a repository that cannot say is: git before `--show-object-format` only had SHA-1. */
export const DEFAULT_FORMATS: RepositoryFormats = { object: 'sha1', ref: 'files' };

/**
 * `--show-object-format` arrived in git 2.29 and `--show-ref-format` in 2.45. An older git
 * echoes an option it does not know back as a line of its own, which `parseFormats` reads as
 * "not said", so one call serves every version.
 */
export function formatArgs(): string[] {
  return ['rev-parse', '--show-object-format', '--show-ref-format'];
}

export function parseFormats(stdout: string): RepositoryFormats {
  const [object = '', ref = ''] = stdout.split('\n').map((line) => line.trim());
  return {
    object: object === 'sha256' ? 'sha256' : 'sha1',
    ref: ref === '' || ref.startsWith('--') ? 'files' : ref,
  };
}

/** Hex digits in a full id of this format. */
export function oidLength(format: ObjectFormat): number {
  return format === 'sha256' ? 64 : 40;
}

/** The all-zero id git uses for "no object", e.g. the old value of a ref being created. */
export function zeroOid(format: ObjectFormat): string {
  return '0'.repeat(oidLength(format));
}

/**
 * The empty tree, `git hash-object -t tree /dev/null`, which every repository has. Verified on
 * git 2.56 in a SHA-1 and in a sha256 repository.
 */
export function emptyTree(format: ObjectFormat): string {
  return format === 'sha256'
    ? '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321'
    : '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
}

/** The empty blob, `git hash-object -t blob /dev/null`. Verified on git 2.56 in both formats. */
export function emptyBlob(format: ObjectFormat): string {
  return format === 'sha256'
    ? '473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813'
    : 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';
}

/**
 * A full object id, in either format. Written without two alternatives, which read a sha1 id twice: the Log and the
 * index test each commit of a history.
 */
export const FULL_OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Source text of a full id, to build a larger pattern from. */
export const OID_SOURCE = '(?:[0-9a-f]{64}|[0-9a-f]{40})';

/** An id as the Log, history and messages show it: abbreviated (7 or more) up to a full sha256 id. */
export const HASH_LIKE = /^[0-9a-f]{7,64}$/i;

export function isFullOid(text: string): boolean {
  return FULL_OID.test(text);
}

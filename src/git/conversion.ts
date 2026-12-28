import type { GitExecutor } from './executor';

/** What git changes in a file between the working tree and its own store, beyond line ends (`.gitattributes`). */
interface Conversion {
  /** A `filter` driver, such as one that encrypts the file or keeps a pointer to it: the lines on the two sides need not match. */
  readonly filter: boolean;
  /** A `working-tree-encoding`: git's store has UTF-8, the disk has not. */
  readonly encoding: boolean;
  /** `ident`: the text after `$Id` is only on the disk. */
  readonly ident: boolean;
  /** What git said, to see later that it is still the same. */
  readonly said: string;
}

/** The conversions of `path` (relative to `root`), or null when git could not say. */
export async function conversionOf(git: Pick<GitExecutor, 'textOrNull'>, root: string, path: string): Promise<Conversion | null> {
  const listed = await git.textOrNull(['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', path], { cwd: root });
  // `<path>\0<attribute>\0<value>\0` for each attribute, in the order asked.
  const values = listed?.split('\0') ?? [];
  if (values.length !== 10) return null;
  const named = (value: string | undefined) => !['unspecified', 'unset', 'set', ''].includes(value ?? '');
  return { filter: named(values[2]), encoding: named(values[5]), ident: values[8] === 'set', said: listed as string };
}

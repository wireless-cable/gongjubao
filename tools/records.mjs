/** Builders for `git log -z` output in the form `RecordSplitter` reads (`src/core/git/delimited.ts`), for tests. */

/** A full object id from a short name: its bytes in hex, padded. */
export const oid = (name) => Buffer.from(name).toString('hex').padEnd(40, '0');

/** One commit as git prints it: NUL before each value, NUL at the end, then the names, a newline before the first. */
export const gitRecord = (values, names = []) =>
  `${values.map((value) => `\0${value}`).join('')}\0${names.map((name, index) => `${index === 0 ? '\n' : ''}${name}\0`).join('')}`;

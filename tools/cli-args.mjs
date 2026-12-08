/**
 * A tool that rewrites tracked files when run refuses an argument it does not know (UT-TST-061c):
 * `delivery-fold.mjs --help` was taken for a run and folded every fragment.
 *
 * True when it refused: the caller stops before writing anything. Exit 2, a usage line on stderr.
 */
export function refuseUnknown(tool, argv, known, usage) {
  const unknown = argv.filter((arg) => !known.includes(arg));
  if (unknown.length === 0) return false;
  process.stderr.write(`${tool}: unknown argument ${unknown.join(' ')}; nothing was changed\nusage: ${usage}\n`);
  process.exitCode = 2;
  return true;
}

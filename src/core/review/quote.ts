/**
 * Review mode: a command line as the review page shows it.
 *
 * Display only. Nothing built here is ever run: the plan the executor checks is the argv the
 * feature built, and the page receives this text and nothing else, so a quoting bug can make
 * the page wrong but never change what runs. The text is for a person to read and to paste into
 * a POSIX shell: plain arguments as they are, the rest in single quotes (`shellQuote`), and an
 * argument with a control, format or line-separator character in ANSI-C quotes (`$'…'`) so that
 * a newline, a carriage return or a bidirectional override cannot make the line read as something
 * it is not.
 *
 * Every argument is redacted first (REQ-GIT-023): a push URL with a token in it must not reach
 * the page, which a user may screenshot.
 *
 * Every argument the feature passed is shown, its own leading `-c key=value` pairs included;
 * the executor's base settings are not part of a step's argv and are not shown here.
 */

import { redact } from '../git/redact';
import { shellQuote } from '../rewrite/sequencer-env';

/** Arguments that read the same in every shell and need no quotes. */
const PLAIN = /^[A-Za-z0-9_./:@=+,%-]+$/;

/** Characters that must never reach the page raw (Cc, Cf, Zl, Zp). */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** A flag whose *next* argument is a secret, which `redact` cannot see across two arguments. */
const SECRET_FLAG = /^--(?:password|token|access-token)$/i;

/** `$'…'`: bash's ANSI-C quoting, each invisible or non-printing character as its escape. */
function ansiQuote(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (char === '\\') out += '\\\\';
    else if (char === "'") out += "\\'";
    else if (char === '\n') out += '\\n';
    else if (char === '\r') out += '\\r';
    else if (char === '\t') out += '\\t';
    else if (!INVISIBLE.test(char)) out += char;
    else if (code < 0x100) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else if (code < 0x10000) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += `\\U${code.toString(16).padStart(8, '0')}`;
  }
  return `$'${out}'`;
}

/** One argument as shown: redacted, then as it is, single-quoted, or ANSI-C quoted. */
export function displayArgument(arg: string): string {
  const shown = redact(arg);
  if (INVISIBLE.test(shown)) return ansiQuote(shown);
  return PLAIN.test(shown) ? shown : shellQuote(shown);
}

/** The basename of an executable path, on either separator. */
export function executableName(executable: string): string {
  return executable.split(/[\\/]/).pop() || executable;
}

/** Each word of the command line, quoted; the page puts each in its own isolated span. */
export function displayWords(executable: string, argv: readonly string[]): string[] {
  const shown = argv.map((arg, index) =>
    (index > 0 && SECRET_FLAG.test(argv[index - 1] as string) ? displayArgument('***') : displayArgument(arg)));
  return [displayArgument(executableName(executable)), ...shown];
}

export function displayCommandLine(executable: string, argv: readonly string[]): string {
  return displayWords(executable, argv).join(' ');
}

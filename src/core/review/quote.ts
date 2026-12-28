/**
 * A command line as the pages, the messages and the clipboard give it.
 *
 * Nothing built here is ever run by the extension: git gets the argv itself. The text is for a person, who
 * reads it and pastes it into a shell, so each word is quoted for the shells of the computer that git runs on:
 *
 * - Linux and macOS: sh, bash, zsh and fish. Plain words as they are, the rest in single quotes, and a word with a
 *   control, format or line-separator character in ANSI-C quotes (`$'…'`), so that a newline, a carriage return or
 *   a bidirectional override cannot make the line read as something it is not.
 * - Windows: PowerShell, cmd and Git Bash, since the extension cannot know which one is open. The only quote that
 *   all three read is `"`, and it does not make every character literal. A word with a character that one of them
 *   still reads as its own has no safe form (`WINDOWS_UNSAFE`): it is shown as PowerShell, the usual one, takes it, and
 *   `pasteLine` refuses it.
 *
 * Every argument is redacted first (REQ-GIT-023): a push URL with a token in it must not reach
 * the page, which a user may screenshot.
 *
 * Git Bash changes a word that starts with `/` into a path of Windows for a program that is not its own. No quote stops that.
 *
 * Every argument the feature passed is shown, its own leading `-c key=value` pairs included;
 * the executor's base settings are not part of a step's argv and are not shown here.
 */

import { redactArgument } from '../git/redact';

/** The system that git runs on. Core has no Node types, and a page, which has no `process`, quotes nothing. */
export const HOST_PLATFORM = (globalThis as { process?: { platform?: string } }).process?.platform ?? 'linux';

/** Words that need no quotes in a POSIX shell or fish. zsh reads a leading `=` as a command to look up, fish a leading `%` as a job. */
const PLAIN = /^[A-Za-z0-9_./:@+,-][A-Za-z0-9_./:@=+,%-]*$/;

/**
 * Words that need no quotes in PowerShell, cmd and Git Bash. PowerShell reads `,` as a list, a leading `@` as a
 * variable, and cuts an option at its first `.` or `:`, so these are quoted.
 */
const WINDOWS_PLAIN = /^(?:-{0,2}[A-Za-z0-9][A-Za-z0-9_/=+-]*|[A-Za-z0-9][A-Za-z0-9_./=+-]*|--?)$/;

/**
 * What double quotes do not make literal in one of the shells of Windows:
 * - PowerShell expands `$` and the backtick, and takes the typographic double quotes for `"` (about_Quoting_Rules).
 *   Windows PowerShell gives an empty word to no program.
 * - cmd expands `%name%` inside quotes too, and the value can have a quote in it. A `%` before a digit stays: it starts
 *   no name of a variable, and an address has it (`%20`).
 * - bash expands `$`, the backtick and, at the prompt, `!`, and reads `\\` as one `\`.
 * - a `\` at the end takes the closing quote with it, in bash and in the program's own reading of its command line.
 * - a line break ends the command in cmd.
 */
const WINDOWS_UNSAFE = /^$|["\u201c-\u201e$`!]|\\\\|\\$|%(?![0-9])|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Characters that must never reach the page raw (Cc, Cf, Zl, Zp). */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** A flag whose *next* argument is a secret, which `redact` cannot see across two arguments. */
const SECRET_FLAG = /^--(?:password|token|access-token)$/i;

/**
 * `$'…'`: ANSI-C quoting, each invisible or non-printing character as its escape. A `'` is an escape by number, so
 * that a shell without this quoting (dash) still ends the string where it ends here.
 */
function ansiQuote(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (char === '\\') out += '\\\\';
    else if (char === "'") out += '\\x27';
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

/** Whether `word` has a form that each shell of `platform` reads as the word itself. */
const hasSafeForm = (word: string, platform: string): boolean => platform !== 'win32' || !WINDOWS_UNSAFE.test(word);

/** One argument as shown: redacted, then as it is or quoted for the shells of `platform`. */
export function displayArgument(arg: string, platform: string = HOST_PLATFORM): string {
  const shown = redactArgument(arg);
  if (platform === 'win32' && hasSafeForm(shown, platform)) return WINDOWS_PLAIN.test(shown) ? shown : `"${shown}"`;
  if (INVISIBLE.test(shown)) return ansiQuote(shown);
  // To read, not to paste in every shell: the literal string of PowerShell, which also ends it at a typographic `'`.
  if (platform === 'win32') return `'${shown.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
  // A `\` outside the quotes, like the `'`: fish reads it as an escape inside them, the other shells do not.
  return PLAIN.test(shown) ? shown : `'${shown.replace(/['\\]/g, (char) => `'\\${char}'`)}'`;
}

/** Stands for an argument that has no safe form, in a text for the clipboard. A plain word, as a shell reads `<…>` as a file. */
export const NOT_COPIED = 'ARGUMENT_NOT_COPIED';

/** `displayArgument` for a text that is copied whole: an argument with no form that is safe in each shell is left out by name. */
export const copiedArgument = (arg: string, platform: string = HOST_PLATFORM): string =>
  (hasSafeForm(redactArgument(arg), platform) ? displayArgument(arg, platform) : NOT_COPIED);

/** The basename of an executable path, on either separator. */
export function executableName(executable: string): string {
  return executable.split(/[\\/]/).pop() || executable;
}

/** The words of the command line: the program by its basename, and `***` for the argument after a secret flag. */
const wordsOf = (executable: string, argv: readonly string[]): string[] => [executableName(executable),
  ...argv.map((arg, index) => (index > 0 && SECRET_FLAG.test(argv[index - 1] as string) ? '***' : arg))];

/** Each word of the command line, quoted; the page puts each in its own isolated span. */
export function displayWords(executable: string, argv: readonly string[], platform: string = HOST_PLATFORM): string[] {
  return wordsOf(executable, argv).map((word) => displayArgument(word, platform));
}

export function displayCommandLine(executable: string, argv: readonly string[], platform: string = HOST_PLATFORM): string {
  return displayWords(executable, argv, platform).join(' ');
}

/**
 * A command line for the clipboard, or the word of it that has no form that is safe in each shell, or the word, as it is
 * shown, with a secret that the redaction hides.
 */
export type PasteLine = { readonly line: string } | { readonly unsafe: string } | { readonly hidden: string };

/** `displayCommandLine` for the clipboard. Several commands, each the input of the next, make a pipe. */
export function pasteLine(commands: readonly (readonly [executable: string, ...argv: string[]])[], platform: string = HOST_PLATFORM): PasteLine {
  for (const [executable, ...argv] of commands) {
    const unsafe = wordsOf(executable, argv).map(redactArgument).find((word) => !hasSafeForm(word, platform));
    if (unsafe !== undefined) return { unsafe };
  }
  return { line: commands.map(([executable, ...argv]) => displayCommandLine(executable, argv, platform)).join(' | ') };
}

/** What is shown in the place of a character that cannot be seen: `⟨U+202E⟩`. */
export const codeOf = (char: string): string => `⟨U+${(char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}⟩`;

/** The characters that are drawn as nothing, and the keycap, which is drawn over the character before it. */
const NOT_DRAWN_CLASS = String.raw`[\p{Default_Ignorable_Code_Point}\u20e3]`;

/** For a name of a ref, a path or a remote: each of them shows, as two names must not look the same. */
export const NOT_DRAWN = new RegExp(NOT_DRAWN_CLASS, 'gu');

/** A letter, or a mark on one, of a script that joins its letters: the (non-)joiner between two of them is spelling. */
const JOINING = String.raw`(?=[\p{L}\p{M}])[${['Arabic', 'Syriac', 'Mongolian', 'Nko', 'Mandaic', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya',
  'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Khmer', 'Myanmar', 'Tibetan'].map((script) => `\\p{scx=${script}}`).join('')}]`;

/** The places where such a character is part of ordinary text: between joining letters, and in an emoji. */
const ORDINARY = [
  String.raw`(?<=${JOINING})[\u200c\u200d](?=${JOINING})`,
  String.raw`(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\ufe0f?)\u200d(?=\p{Extended_Pictographic})`,
  String.raw`(?<=\p{Extended_Pictographic})[\ufe0e\ufe0f]`,
  String.raw`(?<=[0-9#*])\ufe0f(?=\u20e3)`,
  String.raw`(?<=[0-9#*]\ufe0f?)\u20e3`,
].join('|');

/** `NOT_DRAWN` for ordinary text, such as a line of git or a subject: only where the character is no part of the text. */
export const NOT_DRAWN_IN_TEXT = new RegExp(`(?!${ORDINARY})${NOT_DRAWN_CLASS}`, 'gu');

/** Cc, Cf, Zl and Zp: control, format (bidi overrides and isolates among them) and line separators. */
const EACH_INVISIBLE = new RegExp(INVISIBLE, 'gu');

/**
 * Text as the page may draw it: every Cc/Cf/Zl/Zp character but a newline and a tab replaced by a
 * visible `⟨U+202E⟩`, so a bidi override in a rebase todo, a commit message, a path or an
 * environment value cannot make it read as something else.
 * The page draws each escape in the editor font.
 */
export function visible(text: string): string {
  return text.replace(EACH_INVISIBLE, (char) => (char === '\n' || char === '\t'
    ? char
    : codeOf(char)));
}

/** `visible`, with a newline and a tab escaped too: git data inside a sentence that stays on one line. */
export function visibleOnOneLine(text: string): string {
  return visible(text).replace(/[\n\t]/g, codeOf).replace(NOT_DRAWN, codeOf);
}

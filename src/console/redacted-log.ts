import type { LogOutputChannel } from 'vscode';
import { printable } from '../core/git/delimited';
import { redact } from '../core/git/redact';

/**
 * One entry of the log. A file name, a commit or a server can bring a line break into the text, and a line at the left
 * edge would look like an entry of its own: so each line after the first one is indented. A tab stays, because git lists
 * files with it. The other control characters are shown as codes.
 */
const entryOf = (text: string): string => redact(text).trimEnd().split(/\r\n|\r|\n/)
  .map((line) => line.split('\t').map(printable).join('\t')).join('\n    ');

/** `channel`, with the secrets masked in each line (REQ-GIT-023), as VS Code keeps a log in a file, and each text in one entry. */
export function redactedLog(channel: LogOutputChannel): LogOutputChannel {
  const line = (level: 'trace' | 'debug' | 'info' | 'warn' | 'error') => ({
    value: (text: string | Error) => channel[level](entryOf(typeof text === 'string' ? text : text.stack ?? text.message)),
  });
  // On top of the channel and not in it, as VS Code may freeze what it gives.
  return Object.create(channel, {
    trace: line('trace'), debug: line('debug'), info: line('info'), warn: line('warn'), error: line('error'),
  }) as LogOutputChannel;
}

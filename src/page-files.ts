import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as vscode from 'vscode';

/**
 * A built page file, `out/<name>`, as text: the script or stylesheet a webview page carries inline
 * (`inlineScript` in `src/core/log/csp.ts`). Read once per extension host; the files change only
 * with a new build, which is a new host.
 */
const read = new Map<string, string>();

export function pageFile(extensionUri: vscode.Uri, name: string): string {
  const path = join(extensionUri.fsPath, 'out', name);
  let text = read.get(path);
  if (text === undefined) {
    text = readFileSync(path, 'utf8');
    read.set(path, text);
  }
  return text;
}

/**
 * "GongJuBao: Dump Diagnostics" — what every part of the extension is waiting on,
 * written to an output channel, so a window that has stopped refreshing can be captured as it is.
 *
 * Each part registers a function that reports its own state; the command calls them all. A
 * report that throws is written as its error, so one broken part cannot hide the others. Ages
 * are milliseconds since the thing started, which is what tells a slow wait from a stuck one.
 */
import * as vscode from 'vscode';

const reporters = new Map<string, () => unknown>();

/** Register `name`'s report; the returned disposable removes it. */
export function reportState(name: string, report: () => unknown): vscode.Disposable {
  reporters.set(name, report);
  return new vscode.Disposable(() => {
    if (reporters.get(name) === report) reporters.delete(name);
  });
}

/** Every report, now. */
export function diagnostics(): Record<string, unknown> {
  const out: Record<string, unknown> = { at: new Date().toISOString() };
  for (const [name, report] of reporters) {
    try {
      out[name] = report();
    } catch (error) {
      out[name] = { reportFailed: String(error) };
    }
  }
  return out;
}

/** The last message each way between the host and one webview, with its age. */
export class MessageLog {
  private lastIn: { kind: string; at: number } | undefined;
  private lastOut: { kind: string; at: number } | undefined;

  received(message: unknown): void {
    this.lastIn = { kind: kindOf(message), at: Date.now() };
  }

  sent(message: unknown): void {
    this.lastOut = { kind: kindOf(message), at: Date.now() };
  }

  report(): unknown {
    const now = Date.now();
    return {
      lastIn: this.lastIn ? { kind: this.lastIn.kind, ageMs: now - this.lastIn.at } : null,
      lastOut: this.lastOut ? { kind: this.lastOut.kind, ageMs: now - this.lastOut.at } : null,
    };
  }
}

function kindOf(message: unknown): string {
  if (typeof message !== 'object' || message === null) return typeof message;
  const record = message as Record<string, unknown>;
  return String(record.kind ?? record.type ?? '?');
}

export function registerDiagnostics(): vscode.Disposable[] {
  let channel: vscode.OutputChannel | undefined;
  return [
    vscode.commands.registerCommand('gongjubao.dumpDiagnostics', () => {
      channel ??= vscode.window.createOutputChannel(vscode.l10n.t('GongJuBao Diagnostics'));
      channel.appendLine(JSON.stringify(diagnostics(), null, 2));
      channel.show(true);
    }),
    new vscode.Disposable(() => channel?.dispose()),
  ];
}

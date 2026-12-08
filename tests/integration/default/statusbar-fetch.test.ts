import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, waitFor } from '../support/harness';

/**
 * IT-EDT-011 — the branch widget's "Last fetch" follows a fetch.
 *
 * @covers REQ-EDT-011
 *
 * Without a call to the status bar's `noteFetch`, after
 * a successful fetch the tooltip would still read "Last fetch: never this session". No VS Code API
 * reads a status bar item back, so the tooltip setter on the item prototype is wrapped for
 * the duration and every tooltip written is recorded.
 */
describe('IT-EDT-011 — the branch widget\'s "Last fetch" follows a fetch', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());

  it('stops saying "never" once a fetch has succeeded', async () => {
    const probe = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
    const prototype = Object.getPrototypeOf(probe) as object;
    probe.dispose();
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'tooltip');
    assert.ok(descriptor?.set && descriptor.get, 'the control: StatusBarItem has a tooltip accessor to wrap');
    const written: string[] = [];
    Object.defineProperty(prototype, 'tooltip', {
      configurable: true,
      get: descriptor.get,
      set(value: unknown) {
        const text = typeof value === 'string' ? value : (value as { value?: string } | undefined)?.value ?? '';
        if (/Last fetch/.test(text)) written.push(text.split('\n').find((line) => /Last fetch/.test(line)) ?? '');
        descriptor.set?.call(this, value);
      },
    });
    try {
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.fetch');
      await waitFor(() => written.some((line) => !/never/.test(line)), '"Last fetch" to name a time');
    } finally {
      Object.defineProperty(prototype, 'tooltip', descriptor);
    }
  });
});

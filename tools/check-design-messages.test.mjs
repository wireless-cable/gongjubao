/**
 * DESIGN.md §12 E9 and E14: the checker can fail, and its baseline only shrinks.
 */
import { describe, it, expect } from 'vitest';
import { findings, compare, scan } from './check-design-messages.mjs';

describe('check:design-messages — E9 and E14', () => {
  it('flags a notification without a closing period and a placeholder that neither selects nor asks', () => {
    const source = `
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not push: {0}', reason));
      void safeWindow.showWarningMessage(vscode.l10n.t('Could not pull: {0}.', reason));
      void safeWindow.showInformationMessage(vscode.l10n.t('Delete {0}?', name));
      vscode.window.showQuickPick(items, { placeHolder: vscode.l10n.t('Pick a tag') });
      vscode.window.showQuickPick(items, { placeHolder: vscode.l10n.t('Select a tag') });
      vscode.window.showQuickPick(items, { placeHolder: vscode.l10n.t('Which repository should be unshallowed?') });`;
    expect(findings(source)).toEqual([
      { rule: 'E9', pattern: 'Could not push: {0}' },
      { rule: 'E14', pattern: 'Pick a tag' },
    ]);
  });

  it('reads a pattern joined with + whole, and leaves an input box placeholder alone', () => {
    const source = `
      void safeWindow.showWarningMessage(vscode.l10n.t(
        'Stopped looking after {0} directories, so some '
        + 'may be missing.', count));
      void safeWindow.showWarningMessage(vscode.l10n.t('One ' + 'two', x));
      await vscode.window.showInputBox({ placeHolder: vscode.l10n.t('Leave empty for a lightweight tag') });
      await vscode.window.showQuickPick(items, { placeHolder: vscode.l10n.t('Remote') });`;
    expect(findings(source)).toEqual([{ rule: 'E9', pattern: 'One two' }, { rule: 'E14', pattern: 'Remote' }]);
  });

  it('fails a new site and a baseline line that no longer matches', () => {
    expect(compare(['E9 a.ts|x', 'E9 b.ts|y'], ['E9 a.ts|x', 'E9 c.ts|z'])).toEqual({ added: ['E9 b.ts|y'], stale: ['E9 c.ts|z'] });
  });

  it('reads this repository (the positive control: it finds the baselined sites)', () => {
    expect(scan().length).toBeGreaterThan(0);
  });
});

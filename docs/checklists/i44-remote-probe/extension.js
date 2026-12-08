// I44: run in the extension host this extension is installed in (["workspace"], so the
// remote one in WSL/SSH/Dev Container), and report what GongJuBao would see there.
const vscode = require('vscode');
const { homedir } = require('node:os');
const { join } = require('node:path');

exports.activate = (context) => {
  context.subscriptions.push(vscode.commands.registerCommand('i44probe.report', async () => {
    const lines = [
      `remoteName=${vscode.env.remoteName ?? '(local)'} uiKind=${vscode.env.uiKind} appHost=${vscode.env.appHost} version=${vscode.version}`,
      `workbench.colorTheme=${vscode.workspace.getConfiguration('workbench').get('colorTheme')} activeColorTheme.kind=${vscode.window.activeColorTheme.kind}`,
      `extensions.all: ${vscode.extensions.all.length}`,
    ];
    for (const extension of vscode.extensions.all) {
      const contributes = extension.packageJSON?.contributes ?? {};
      const themes = Array.isArray(contributes.themes) ? contributes.themes : [];
      const grammars = (Array.isArray(contributes.grammars) ? contributes.grammars : []).filter((g) => typeof g.path === 'string');
      if (themes.length === 0 && grammars.length === 0) continue;
      const kind = extension.extensionKind === vscode.ExtensionKind.UI ? 'UI' : 'Workspace';
      const file = themes[0]?.path ?? grammars[0].path;
      let read;
      try {
        const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(extension.extensionUri, file));
        read = `${bytes.byteLength} bytes`;
      } catch (error) {
        read = `error: ${error?.message ?? error}`;
      }
      lines.push(`${extension.id} kind=${kind} uri=${extension.extensionUri.toString()} themes=${themes.length} grammars=${grammars.length} file=${file} fs.readFile=${read}`);
    }
    const report = join(homedir(), 'i44-probe-report.txt');
    await vscode.workspace.fs.writeFile(vscode.Uri.file(report), Buffer.from(lines.join('\n') + '\n'));
    await vscode.window.showTextDocument(vscode.Uri.file(report));
  }));
};

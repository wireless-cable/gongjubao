import { describe, it, expect } from 'vitest';
import { ESLint } from 'eslint';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const eslint = new ESLint({ cwd: ROOT });

/** The layer messages ESLint reports for `code` as if it were the file `path` (virtual, never written). */
async function layers(path, code) {
  const [result] = await eslint.lintText(code, { filePath: join(ROOT, path) });
  return result.messages.map((each) => each.ruleId === 'layers/imports' ? each.message : `${each.ruleId}: ${each.message}`);
}

/**
 * @covers REQ-ARC-020
 *
 * The layer imports of docs/ARCHITECTURE.md §1, through ESLint (`npm run check:lint`).
 * Each rule is shown failing on one scratch import and passing on the import the
 * layer is allowed; the real tree passing is `check:lint` itself.
 */
describe('UT-ARC-020 — layer imports, through ESLint', () => {
  it('keeps src/core to src/core and its few packages', async () => {
    expect(await layers('src/core/x.ts', "import * as vscode from 'vscode';\nexport const v = vscode;\n")).toEqual([
      expect.stringContaining('src/core imports no package'),
    ]);
    expect(await layers('src/core/a/x.ts', "import { y } from '../../git/executor';\nexport const v = y;\n")).toEqual([
      expect.stringContaining('src/core imports only src/core'),
    ]);
    expect(await layers('src/core/x.ts', "import type { T } from 'node:path';\nexport type U = T;\n")).toHaveLength(1);
    // Allowed: core, node:crypto, and a re-export from core.
    expect(await layers('src/core/a/x.ts', "import { y } from '../b/y';\nimport { createHash } from 'node:crypto';\nexport * from '../c';\nexport const v = [y, createHash];\n")).toEqual([]);
  });

  it('keeps src/webview to ./, ../core and @codemirror/*', async () => {
    expect(await layers('src/webview/x.ts', "import { y } from '../views/changes';\nexport const v = y;\n")).toEqual([
      expect.stringContaining('src/webview imports only'),
    ]);
    expect(await layers('src/webview/x.ts', "const vscode = require('vscode');\nexport const v = vscode;\n")).toEqual([
      expect.stringContaining('src/webview imports no package'),
    ]);
    expect(await layers('src/webview/x.ts', "import { html } from 'lit';\nexport const v = html;\n")).toEqual([
      expect.stringContaining('src/webview imports no package'),
    ]);
    expect(await layers('src/webview/x.ts', "import { EditorView } from '@codemirror/view';\nimport { a } from './icons';\nimport { b } from '../core/log/protocol';\nexport const v = [EditorView, a, b];\n")).toEqual([]);
  });

  it('lets nothing but src/extension.ts import src/extension.ts', async () => {
    expect(await layers('src/views/x.ts', "import type { GongJuBaoApi } from '../extension';\nexport type A = GongJuBaoApi;\n")).toEqual([
      expect.stringContaining('nothing imports src/extension.ts'),
    ]);
  });

  it('keeps the host out of src/webview', async () => {
    expect(await layers('src/diff/x.ts', "export const page = import('../webview/side-by-side');\n")).toEqual([
      expect.stringContaining('the host does not import src/webview'),
    ]);
  });

  it('spawns processes only from the executor and the external tools', async () => {
    expect(await layers('src/log/x.ts', "import { spawn } from 'node:child_process';\nexport const v = spawn;\n")).toEqual([
      expect.stringContaining('child_process is imported only by'),
    ]);
    expect(await layers('src/git/executor.ts', "import { spawn } from 'node:child_process';\nexport const v = spawn;\n")).toEqual([]);
    expect(await layers('src/diff/external-tools.ts', "import { spawn } from 'child_process';\nexport const v = spawn;\n")).toEqual([]);
  });
});

/**
 * ESLint, for the layer imports of docs/ARCHITECTURE.md §1 and nothing else (no style rules).
 *
 * One local rule, `layers/imports`, resolves every import specifier against the importing file and
 * checks the table of §1. ESLint's own `no-restricted-imports` matches specifier text, not resolved
 * paths, so it cannot say "this `../..` leaves src/core" at every depth; `eslint-plugin-import`
 * could, at several dozen more packages. `npm run check:lint` (UT-ARC-020's second block).
 */
import { dirname, relative, resolve } from 'node:path';
import parser from '@typescript-eslint/parser';

const ROOT = import.meta.dirname;
const inside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
const CORE = resolve(ROOT, 'src/core');
const WEBVIEW = resolve(ROOT, 'src/webview');
const EXTENSION = resolve(ROOT, 'src/extension');
/**
 * The packages src/core may import. `jsonc-parser` is pure JavaScript (no vscode, no DOM) and is
 * imported by `core/commands/keys.ts` and `core/theme/token-theme.ts`; §1's table omits it
 * (found by this rule on its first run, 2026-10-17).
 */
const CORE_PACKAGES = new Set(['node:crypto', 'node:util', 'jsonc-parser']);
/** The only files that may spawn a process (§1, §7.2 candidate 2). */
const SPAWNERS = new Set(['src/git/executor.ts', 'src/diff/external-tools.ts', 'src/log/signature-trust.ts']);

/** Why `specifier`, imported from `file` (absolute), breaks a layer rule; null when it does not. */
function layerViolation(file, specifier) {
  const from = relative(ROOT, file);
  const target = specifier.startsWith('.') ? resolve(dirname(file), specifier).replace(/\.(ts|js|mjs)$/, '') : null;
  if (/^(node:)?child_process$/.test(specifier) && !SPAWNERS.has(from)) {
    return 'child_process is imported only by src/git/executor.ts, src/diff/external-tools.ts and src/log/signature-trust.ts';
  }
  if (target === EXTENSION && from !== 'src/extension.ts') return 'nothing imports src/extension.ts';
  if (inside(file, CORE)) {
    if (target) return inside(target, CORE) ? null : 'src/core imports only src/core';
    return CORE_PACKAGES.has(specifier) ? null : `src/core imports no package but ${[...CORE_PACKAGES].join(', ')}, not ${specifier}`;
  }
  if (inside(file, WEBVIEW)) {
    if (target) return inside(target, WEBVIEW) || inside(target, CORE) ? null : 'src/webview imports only ./ and ../core';
    return /^@codemirror\/.+$/.test(specifier) ? null : `src/webview imports no package but @codemirror/*, not ${specifier}`;
  }
  if (target && inside(target, WEBVIEW)) return 'the host does not import src/webview';
  return null;
}

const imports = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const check = (node, source) => {
      if (typeof source?.value !== 'string') return;
      const reason = layerViolation(context.filename, source.value);
      if (reason) context.report({ node: source, message: `${reason} (docs/ARCHITECTURE.md §1)` });
    };
    return {
      ImportDeclaration: (node) => check(node, node.source),
      ExportNamedDeclaration: (node) => check(node, node.source),
      ExportAllDeclaration: (node) => check(node, node.source),
      ImportExpression: (node) => check(node, node.source),
      TSImportEqualsDeclaration: (node) => check(node, node.moduleReference?.expression),
      TSImportType: (node) => check(node, node.argument?.literal ?? node.argument),
      CallExpression: (node) => {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') check(node, node.arguments[0]);
      },
    };
  },
};

export default [
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser },
    plugins: { layers: { rules: { imports } } },
    rules: { 'layers/imports': 'error' },
  },
];

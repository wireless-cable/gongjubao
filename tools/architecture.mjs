/**
 * The architectural rules of REQ-ARC-011, 012, 013 and 020.
 *
 * These are AST queries rather than text searches. `textDecoration` containing a
 * semicolon and `executeCommand('_…')` both need to distinguish a real call or property
 * from the same words inside a comment or a string, and a regex cannot. `typescript` is
 * already a dependency for the typecheck, so the parser is free.
 */

import ts from 'typescript';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Proposed APIs that are unpublishable to the Marketplace (REQ-ARC-011). */
const PROPOSED_IDENTIFIERS = new Set(['SourceControlHistoryProvider', 'TabInputTextMerge']);

/**
 * Proposed APIs reached as a property. Restricted to property *access* so that a
 * legitimate `showInputBox({ validateInput })` — an object-literal property, and a
 * documented stable API — is not mistaken for `SourceControlInputBox.validateInput`.
 */
const PROPOSED_MEMBERS = new Set(['actionButton', 'validateInput', 'registerTimelineProvider']);

const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', '.vscode-test', 'coverage']);

export function collectSources(dir, found = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) collectSources(path, found);
    else if (/\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) found.push(path);
  }
  return found;
}

/**
 * @param {{ root: string, files: string[], manifest?: object }} input
 * @returns {Array<{rule: string, file: string, line: number, message: string}>}
 */
export function checkArchitecture({ root, files, manifest }) {
  const violations = [];
  const add = (rule, file, node, source, message) => {
    const { line } = source
      ? source.getLineAndCharacterOfPosition(node.getStart(source))
      : { line: 0 };
    violations.push({ rule, file: relative(root, file), line: line + 1, message });
  };

  // --- REQ-ARC-003: self-contained, with no dependency on another Git extension ----
  for (const dependency of manifest?.extensionDependencies ?? []) {
    violations.push({
      rule: 'REQ-ARC-003',
      file: 'package.json',
      line: 0,
      message: `extensionDependencies names "${dependency}"; this extension must deliver its full feature set alone`,
    });
  }

  // --- REQ-ARC-011: the manifest may not opt into proposed APIs --------------------
  if (manifest && Object.hasOwn(manifest, 'enabledApiProposals')) {
    violations.push({
      rule: 'REQ-ARC-011',
      file: 'package.json',
      line: 0,
      message: '`enabledApiProposals` is present; proposed APIs cannot be published to the Marketplace',
    });
  }

  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);

    const visit = (node) => {
      // --- REQ-ARC-011: proposed APIs referenced in source ------------------------
      if (ts.isIdentifier(node) && PROPOSED_IDENTIFIERS.has(node.text)) {
        add('REQ-ARC-011', file, node, source, `references the proposed API \`${node.text}\``);
      }
      if (ts.isPropertyAccessExpression(node) && PROPOSED_MEMBERS.has(node.name.text)) {
        add('REQ-ARC-011', file, node, source, `references the proposed API \`${node.getText(source)}\``);
      }

      // --- REQ-ARC-001: do not duplicate the built-in provider's resource groups --
      //
      // The rule is about resource *groups*, not about `SourceControl` itself. The
      // requirement's words are "MUST NOT register a SourceControl whose resource groups
      // duplicate the built-in provider's Changes/Staged groups", and `QuickDiffProvider`
      // — which REQ-EDT-001 requires — is only reachable through a `SourceControl` in the
      // stable API. Forbidding the constructor outright would make one requirement
      // unimplementable in the name of another.
      if (ts.isCallExpression(node) && /(^|\.)createResourceGroup$/.test(node.expression.getText(source))) {
        add('REQ-ARC-001', file, node, source,
          'creates a SourceControl resource group; the built-in Git extension already shows Changes and Staged, and a second set shows the user two of everything');
      }

      // --- REQ-ARC-003: behaviour must not depend on which extensions are present -
      if (ts.isCallExpression(node) && /(^|\.)getExtension$/.test(node.expression.getText(source))) {
        add('REQ-ARC-003', file, node, source,
          'inspects another installed extension; behaviour must not change based on which Git extensions are present');
      }

      // --- REQ-ARC-012: no undocumented, underscore-prefixed commands -------------
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source);
        if (/(^|\.)executeCommand$/.test(callee)) {
          const [first] = node.arguments;
          if (first && ts.isStringLiteralLike(first) && first.text.startsWith('_')) {
            add('REQ-ARC-012', file, node, source, `calls the undocumented command \`${first.text}\``);
          }
        }
      }

      /**
       * --- REQ-GIT-031: an `fsPath` may not be handed to the path resolver --------
       *
       * `PathResolver`'s path space is the workspace-relative one of REQ-GIT-030, and an
       * absolute path matches no relative root except `''` — which contains everything. So in
       * a workspace whose folder is itself a repository, every file in every nested repository
       * resolves to the **outer** one, silently and plausibly.
       *
       * `RepositoryManager.locate` exists for this error, and `QuickDiffProvider` made it too: a
       * repository in src/1234-build/.git was looked up as src/.git.
       *
       * The rule is the *category error*, not the call: passing something whose name says it
       * is a filesystem path into a function whose argument is a workspace path. `manager.ts`
       * is exempt because converting between the two is precisely its job.
       */
      if (
        ts.isCallExpression(node)
        && /(^|\.)resolve$/.test(node.expression.getText(source))
        && !relative(root, file).endsWith(join('repository', 'manager.ts'))
      ) {
        const [first] = node.arguments;
        if (first && /fsPath/.test(first.getText(source))) {
          add('REQ-GIT-031', file, node, source,
            'hands an `fsPath` to the path resolver, whose paths are workspace-relative'
            + ' — use `RepositoryManager.locate`');
        }
      }

      // --- REQ-ARC-013: no CSS smuggled through `textDecoration` ------------------
      if (
        (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) &&
        node.name &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'textDecoration' &&
        node.initializer
      ) {
        const value = ts.isStringLiteralLike(node.initializer)
          ? node.initializer.text
          : ts.isTemplateExpression(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer)
            ? node.initializer.getText(source)
            : null;
        if (value !== null && value.includes(';')) {
          add('REQ-ARC-013', file, node, source, '`textDecoration` smuggles extra CSS declarations (contains `;`)');
        }
      }

      ts.forEachChild(node, visit);
    };

    ts.forEachChild(source, visit);
  }

  return violations;
}

/**
 * Review mode: every use of an exemption (`EXEMPT.<name>`) in the sources, as
 * `<file>|<name>` once per use, and every `exempt:` written outside `src/core/review/scope.ts`,
 * where `EXEMPT` is the only place one may be made. A command declared exempt runs without a page,
 * so each use is listed in `tests/review-exemptions.baseline` and a new one fails the check.
 */
export function reviewExemptions({ root, files }) {
  const found = [];
  const forged = [];
  for (const file of files) {
    const path = relative(root, file).split('\\').join('/');
    const text = readFileSync(file, 'utf8');
    if (path === 'src/core/review/scope.ts') continue;
    for (const match of text.matchAll(/\bEXEMPT\.(\w+)/g)) found.push(`${path}|${match[1]}`);
    // Any value, literal or computed; only the type (`exempt: Exemption`, the executor's option) is not one.
    if (/\bexempt\s*:\s*(?!Exemption\b)\S/.test(text)) forged.push(path);
  }
  return { found, forged };
}

/**
 * What a listener actually reaches, rather than what its own few lines happen to say.
 *
 * Written for REQ-ARC-034, whose assertion was a text slice between two anchor strings:
 *
 *     const scrollHandler = source.slice(
 *       source.indexOf("scroller.addEventListener('scroll'"),
 *       source.indexOf("window.addEventListener('resize'"),
 *     );
 *     expect(scrollHandler).not.toContain('html`');
 *
 * Both failure directions were measured during the P3 test audit, and both are bad:
 *
 *   - Renaming `buildRow` to `makeRow` — a pure rename, behaviour identical — turned the
 *     companion assertion **red**. The test failed on a refactor that was correct.
 *   - Adding `litRender(html`…`, host)` to `render()`, which the scroll handler calls on
 *     every animation frame, left the whole 1679-test tier-1 suite **green**. The exact
 *     thing the requirement forbids, one call away from the slice, and nothing noticed.
 *
 * A text window cannot do better than that, because the property is about the *call
 * graph* and a window is about adjacency in a file. So this walks the graph. It is still
 * a source-level check — `src/webview/main.ts` is a browser bundle that tier 1 cannot
 * import — but it asserts the shape the requirement is about instead of a nearby string.
 *
 * Scope, stated rather than implied: resolution is by name, within one module. A call
 * through a variable, a method on an object, or an imported helper is not followed. That
 * is enough for a self-contained webview entry point and would not be enough for the
 * extension host; anything wider wants a type checker, not this.
 */

import ts from 'typescript';

export function parse(text, name = 'source.ts') {
  return ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true);
}

/**
 * Every named function in the module, however it is spelled: a declaration, or a
 * `const f = () => …` / `const f = function () {}` binding.
 */
export function functionsByName(source) {
  const found = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      found.set(node.name.text, node);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
               (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      found.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

/** The names this subtree calls directly, by identifier. */
export function callsIn(node) {
  const names = new Set();
  const visit = (child) => {
    if (ts.isCallExpression(child) && ts.isIdentifier(child.expression)) {
      names.add(child.expression.text);
    }
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return names;
}

/** Method calls in this subtree, as `receiver.method` — e.g. `document.createElement`. */
export function methodCallsIn(node) {
  const names = new Set();
  const visit = (child) => {
    if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression) &&
        ts.isIdentifier(child.expression.expression)) {
      names.add(`${child.expression.expression.text}.${child.expression.name.text}`);
    }
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return names;
}

/**
 * The handler passed to `<target>.addEventListener('<event>', …)`.
 *
 * Returns the callback node, or `null` where there is no such registration — and the
 * caller must treat `null` as a failure rather than as an empty result. A check that
 * quietly passes when it cannot find its subject is the shape this file exists to
 * replace.
 */
export function listenerFor(source, target, event) {
  let found = null;
  const visit = (node) => {
    if (ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'addEventListener' &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === target) {
      const [first, second] = node.arguments;
      if (first && ts.isStringLiteralLike(first) && first.text === event && second) found ??= second;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

/**
 * Every local function transitively reachable from `entry`, plus `entry` itself.
 *
 * Returned as `[name, node]` pairs so a failure can name the function that carries the
 * offending call rather than only saying that one exists. The entry appears as `<entry>`.
 */
export function reachable(source, entry) {
  const functions = functionsByName(source);
  const seen = new Map([['<entry>', entry]]);
  const queue = [entry];
  while (queue.length) {
    const node = queue.pop();
    for (const name of callsIn(node)) {
      if (seen.has(name)) continue;
      const target = functions.get(name);
      if (!target) continue;
      seen.set(name, target);
      queue.push(target);
    }
  }
  return [...seen];
}

/**
 * Where Lit is used inside a subtree: a tagged template (`html`…``, `svg`…``) or a direct
 * call to Lit's `render`, under whatever local name it was imported as.
 *
 * `renderAliases` defaults to **empty**, not to `['render']`: this module's own subject
 * has a plain `function render()` doing the virtualisation, and a default that assumed
 * `render` meant Lit's would fail the correct implementation. The aliases come from the
 * import statement — see `litRenderAliases` — so an alias cannot hide a Lit render and a
 * same-named local function is not mistaken for one.
 */
export function litUsesIn(node, renderAliases = []) {
  const uses = [];
  const line = (child) =>
    node.getSourceFile().getLineAndCharacterOfPosition(child.getStart()).line + 1;
  const visit = (child) => {
    if (ts.isTaggedTemplateExpression(child) && ts.isIdentifier(child.tag) &&
        (child.tag.text === 'html' || child.tag.text === 'svg')) {
      uses.push({ kind: `${child.tag.text}\` template`, line: line(child) });
    }
    if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) &&
        renderAliases.includes(child.expression.text)) {
      uses.push({ kind: `${child.expression.text}() call`, line: line(child) });
    }
    if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression) &&
        child.expression.name.text === 'requestUpdate') {
      uses.push({ kind: 'requestUpdate()', line: line(child) });
    }
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return uses;
}

/** The local names `lit`'s `render` was imported under, so an alias cannot hide it. */
export function litRenderAliases(source) {
  const names = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier) &&
        node.moduleSpecifier.text === 'lit' &&
        node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
      for (const element of node.importClause.namedBindings.elements) {
        if ((element.propertyName ?? element.name).text === 'render') names.push(element.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return names;
}

/**
 * Everything Lit-shaped on the path from `entry`, as `{ function, kind, line }` rows.
 *
 * An empty array is the passing answer, so callers must separately establish that the
 * entry was found at all — see `listenerFor`.
 */
export function litOnPath(source, entry) {
  const aliases = litRenderAliases(source);
  const problems = [];
  for (const [name, node] of reachable(source, entry)) {
    for (const use of litUsesIn(node, aliases)) problems.push({ function: name, ...use });
  }
  return problems;
}

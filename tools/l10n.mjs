/**
 * Localisation rules — REQ-A11Y-020, REQ-A11Y-021, REQ-A11Y-022.
 *
 * REQ-A11Y-020's acceptance *is* a lint rule: "a lint rule rejects string literals passed
 * to notification and UI APIs outside `l10n.t`". So this is the requirement rather than a
 * check on it, and it is written here as a pure function over parsed sources so tier 1 can
 * drive both directions of every rule.
 *
 * Three rules, and they pull in different directions on purpose:
 *
 *  - **020** — a user-visible string reaching a VS Code UI API must come from `l10n.t`.
 *    Anything else cannot be translated, however it is spelled.
 *  - **021** — a counted message must use the parameterised form the reference implementation uses,
 *    `{0,choice,1#commit|2#commits}`, not `commit(s)`. "(s)" is not a plural in most
 *    languages and is not one in English either.
 *  - **022** — git's own vocabulary must *not* be translated. Ref names, hashes,
 *    subcommands and flags are protocol, and a translated `--force` is a bug report
 *    nobody can act on.
 *
 * The scan is deliberately narrow: only arguments in positions VS Code renders to the
 * user. Widening it to every literal would flag log lines, command ids and git arguments,
 * and a rule that cries constantly gets suppressed rather than obeyed.
 */

import ts from 'typescript';

/**
 * The APIs whose arguments a user reads, and which of those arguments they read.
 *
 * A number is a positional argument; a string is a property of an options object in that
 * position. Both forms occur — `showInformationMessage(message, ...)` takes its text
 * first, while `withProgress({ title }, ...)` carries it in an object.
 */
const UI_APIS = new Map([
  ['showInformationMessage', [0]],
  ['showWarningMessage', [0]],
  ['showErrorMessage', [0]],
  ['setStatusBarMessage', [0]],
  ['showQuickPick', ['title', 'placeHolder']],
  ['showInputBox', ['title', 'prompt', 'placeHolder']],
  ['withProgress', ['title']],
  ['showSaveDialog', ['title', 'saveLabel']],
  ['showOpenDialog', ['title', 'openLabel']],
]);

/**
 * Where the options object sits, when it is not the first argument.
 *
 * `showQuickPick(items, options)` is the only one of these that takes its items first, and
 * reading argument 0 for it means the `title` and `placeHolder` rules never fire on a
 * quick pick at all — measured: 46 literals such a gate cannot see, two of them pluralising
 * with a ternary, which is the shape REQ-A11Y-021 exists to forbid.
 */
const OPTIONS_POSITION = new Map([['showQuickPick', 1]]);

/** Git's own vocabulary, which REQ-A11Y-022 forbids translating. */
const GIT_VOCABULARY =
  /^(--?[a-z][\w-]*|HEAD|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD|[0-9a-f]{7,40}|refs\/.*)$/;

const isLiteral = (node) =>
  ts.isStringLiteral(node)
  || ts.isNoSubstitutionTemplateLiteral(node)
  || ts.isTemplateExpression(node);

/** `l10n.t(...)` in any spelling that reaches VS Code's own helper. */
const isLocalised = (node) =>
  ts.isCallExpression(node) && /(^|\.)l10n\.t$/.test(node.expression.getText());

/** The text of a literal, with `${…}` holes left as markers rather than dropped. */
function textOf(node, source) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return node.getText(source);
}

/**
 * @param {{file: string, text: string}} input
 * @returns {Array<{rule: string, file: string, line: number, message: string}>}
 */
export function checkL10n({ file, text }) {
  const problems = [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const at = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const add = (rule, node, message) => problems.push({ rule, file, line: at(node), message });

  /** REQ-A11Y-021 and 022 apply to anything that *is* localised, wherever it is. */
  const checkLocalised = (call) => {
    const [first, ...args] = call.arguments;
    // REQ-A11Y-020: a word chosen by a ternary of literals is a fragment the translator never sees whole.
    for (const arg of args) {
      if (ts.isConditionalExpression(arg) && (isLiteral(arg.whenTrue) || isLiteral(arg.whenFalse))) {
        add('REQ-A11Y-020', arg,
          `l10n.t() is given a word picked by a ternary (${arg.getText(source).slice(0, 40)}): one sentence per case, or {n,choice,…}`);
      }
    }
    if (!first || !isLiteral(first)) return;
    const value = textOf(first, source);
    if (/\(s\)/i.test(value)) {
      add('REQ-A11Y-021', first,
        `"${value}" pluralises with "(s)" — use the parameterised form, {0,choice,1#commit|2#commits}`);
    }
    if (GIT_VOCABULARY.test(value.trim())) {
      add('REQ-A11Y-022', first,
        `"${value}" is git's own vocabulary and must not be translated`);
    }
  };

  /**
   * REQ-A11Y-021: `expandChoices(l10n.t(pattern, ...args), [...])` selects `{n,choice,…}` on
   * the array's element n, so that element has to be the same value `l10n.t` substitutes for
   * `{n}`. Passing `[count]` for a `{1,choice,…}` left the form unexpanded on screen.
   */
  const checkChoices = (call) => {
    const [localised, counts] = call.arguments;
    if (!localised || !isLocalised(localised) || !counts || !ts.isArrayLiteralExpression(counts)) return;
    const [pattern, ...args] = localised.arguments;
    if (!pattern || !isLiteral(pattern)) return;
    for (const [, index] of textOf(pattern, source).matchAll(/\{(\d+),choice,/g)) {
      const given = counts.elements[Number(index)]?.getText(source);
      const substituted = args[Number(index)]?.getText(source);
      if (given === undefined || given !== substituted) {
        add('REQ-A11Y-021', counts,
          `{${index},choice,…} selects on element ${index} of the expandChoices array, `
          + `which is ${given ?? 'missing'}, but l10n.t substitutes ${substituted ?? 'nothing'} for {${index}}`);
      }
    }
  };

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      if (isLocalised(node)) checkLocalised(node);
      if (/(^|\.)expandChoices$/.test(node.expression.getText(source))) checkChoices(node);

      const callee = node.expression.getText(source).split('.').at(-1) ?? '';
      const positions = UI_APIS.get(callee);
      if (positions) {
        for (const position of positions) {
          if (typeof position === 'number') {
            const argument = node.arguments[position];
            if (argument && isLiteral(argument)) {
              add('REQ-A11Y-020', argument,
                `${callee}() is given a literal; user-visible text goes through l10n.t`);
            }
            continue;
          }
          // A property of the options object, wherever this API takes it.
          const options = node.arguments[OPTIONS_POSITION.get(callee) ?? 0];
          if (!options || !ts.isObjectLiteralExpression(options)) continue;
          for (const property of options.properties) {
            if (!ts.isPropertyAssignment(property)) continue;
            if (property.name.getText(source) !== position) continue;
            if (isLiteral(property.initializer)) {
              add('REQ-A11Y-020', property.initializer,
                `${callee}({ ${position} }) is a literal; user-visible text goes through l10n.t`);
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return problems;
}

/**
 * The manifest half of REQ-A11Y-020: "manifest strings MUST use `%key%` with
 * `package.nls.json`".
 *
 * VS Code resolves `%key%` in `package.json` against the bundle, and it does so silently:
 * a key with no entry renders as the literal `%key%` in the command palette, and a string
 * left un-keyed simply never translates. Neither fails a build, and neither is visible in
 * English — which is why this is a gate.
 *
 * Orphans are rejected in both directions. A key nobody references is dead weight a
 * translator still pays for, and it is usually the trace of a command that was renamed.
 *
 * @param {{manifest: object, nls: object}} input
 * @returns {string[]}
 */
export function checkManifestL10n({ manifest, nls }) {
  const problems = [];
  const referenced = new Set();

  /** Every field VS Code renders to a user, with the place it lives. */
  const fields = [];
  const add = (where, container, field) => {
    if (typeof container?.[field] === 'string') fields.push({ where, value: container[field] });
  };

  add('displayName', manifest, 'displayName');
  add('description', manifest, 'description');

  const contributes = manifest.contributes ?? {};
  for (const command of contributes.commands ?? []) {
    for (const field of ['title', 'category', 'shortTitle']) {
      add(`commands[${command.command}].${field}`, command, field);
    }
  }

  // An array of groups or a single one — see `settingProperties`. Every group's title is
  // user-visible and each needs its own key.
  const groups = Array.isArray(contributes.configuration)
    ? contributes.configuration
    : [contributes.configuration ?? {}];
  for (const group of groups) add('configuration.title', group, 'title');
  const properties = Object.assign({}, ...groups.map((group) => group?.properties ?? {}));
  for (const [key, schema] of Object.entries(properties)) {
    for (const field of ['description', 'markdownDescription']) {
      add(`configuration.${key}.${field}`, schema, field);
    }
    for (const name of ['enumDescriptions', 'markdownEnumDescriptions']) {
      (schema[name] ?? []).forEach((value, index) => {
        if (typeof value === 'string') fields.push({ where: `configuration.${key}.${name}[${index}]`, value });
      });
    }
  }

  // Every home, not just the activity bar. REQ-TW-018 moved the Git container into the
  // panel and this loop stopped seeing it — the title was still localised and the checker
  // reported its bundle key as unreferenced, which is a checker that had narrowed without
  // anyone noticing rather than a manifest that had gone wrong.
  for (const container of Object.values(contributes.viewsContainers ?? {}).flat()) {
    add(`viewsContainers[${container.id}].title`, container, 'title');
  }
  for (const views of Object.values(contributes.views ?? {})) {
    for (const view of views) add(`views[${view.id}].name`, view, 'name');
  }
  for (const colour of contributes.colors ?? []) {
    add(`colors[${colour.id}].description`, colour, 'description');
  }

  // The walkthrough, and the same lesson a second time: this collector names contribution
  // points one at a time, so a new one is invisible to it until somebody adds a loop. The
  // `viewsContainers` note above is the first occurrence; REQ-PKG-030's walkthrough was the
  // second, and it arrived with thirteen bundle keys the checker reported as unreferenced.
  //
  // `media.altText` is included because a screen reader reads it, which is the whole test
  // for whether REQ-A11Y-020 applies to a string.
  for (const walkthrough of contributes.walkthroughs ?? []) {
    for (const field of ['title', 'description']) {
      add(`walkthroughs[${walkthrough.id}].${field}`, walkthrough, field);
    }
    for (const step of walkthrough.steps ?? []) {
      for (const field of ['title', 'description']) {
        add(`walkthroughs[${walkthrough.id}].steps[${step.id}].${field}`, step, field);
      }
      add(`walkthroughs[${walkthrough.id}].steps[${step.id}].media.altText`, step.media, 'altText');
    }
  }

  // The third time: `viewsWelcome` was not collected, so the Changes view's empty text
  // stayed an English literal and its first bundle keys were reported as unreferenced.
  (contributes.viewsWelcome ?? []).forEach((welcome, index) => add(`viewsWelcome[${index}:${welcome.view}].contents`, welcome, 'contents'));

  for (const { where, value } of fields) {
    const key = /^%([^%]+)%$/.exec(value)?.[1];
    if (!key) {
      problems.push(`REQ-A11Y-020  ${where} is a literal; manifest strings use %key% with package.nls.json`);
      continue;
    }
    referenced.add(key);
    if (!Object.hasOwn(nls, key)) {
      problems.push(`REQ-A11Y-020  ${where} references %${key}%, which package.nls.json does not define`);
    } else if (typeof nls[key] !== 'string' || nls[key].trim() === '') {
      problems.push(`REQ-A11Y-020  package.nls.json defines ${key} as empty, which renders as nothing`);
    }
  }

  // The control: a manifest this found no fields in would pass every rule above.
  if (fields.length === 0) {
    problems.push('REQ-A11Y-020  no user-visible manifest fields were found, so nothing was checked');
  }

  for (const key of Object.keys(nls)) {
    if (!referenced.has(key)) {
      problems.push(`REQ-A11Y-020  package.nls.json defines ${key}, which the manifest never references`);
    }
  }

  return problems;
}

/**
 * Prose assembled from fragments in the pure layer (REQ-A11Y-020).
 *
 * "No user-visible literal may be concatenated from fragments, because that cannot be
 * translated." `src/core/**` cannot call `l10n.t` — REQ-ARC-020 forbids it importing
 * `vscode` — so the seam is `Message`: a pattern and its arguments, translated by
 * `src/l10n.ts`. This rule is what stops the old shape coming back.
 *
 * It looks for a template literal whose *literal* chunks read as English: two or more words
 * of three letters or more. That heuristic is the whole design decision here, and it is
 * deliberately loose in one direction and tight in the other — it will not catch prose
 * spelled as `a + b`, and it must not fire on git data.
 *
 * **Git data is exempted by name, with a reason.** Ref names, argument lists and
 * commit-message trailers are built by interpolation too, and REQ-A11Y-022 forbids
 * translating them: `refs/heads/${branch}` is protocol, not text. An exemption is a line in
 * the map with a sentence saying which of those it is — never a blanket skip, because the
 * next literal added to an exempted file would inherit the exemption silently.
 */
const PROSE_WORDS = /[A-Za-z]{3,}[^\S\n]+[A-Za-z]{3,}/;

/**
 * @param {{file: string, text: string, exempt?: (file: string, line: number) => string | undefined}} input
 * @returns {Array<{rule: string, file: string, line: number, message: string}>}
 */
export function checkCoreProse({ file, text, exempt = () => undefined }) {
  const problems = [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);

  const visit = (node) => {
    if (ts.isTemplateExpression(node)) {
      const chunks = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
      const words = chunks.join(' ');
      if (PROSE_WORDS.test(words)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        if (exempt(file, line) === undefined) {
          problems.push({
            rule: 'REQ-A11Y-020',
            file,
            line,
            message: `prose built from fragments: ${node.getText(source).replace(/\s+/g, ' ').slice(0, 60)}`
              + ' — return a Message (pattern + args) and localise it in the adapter',
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return problems;
}

# Architecture

> **Status: approved.** The import and layer rules are enforced by `checkLayers` in `tools/architecture.mjs`, with the
> TypeScript parser that the typecheck already needs, and not by a linter dependency. Figures measured on `main` at
> 99434a9 with `git grep`, `wc -l` and an AST walk over `src/`; they drift, and the checks of section 7 are
> what keep them honest.

How this code base stays maintainable by agents and by humans. It describes the code as it is on `main`;
where the code falls short of a rule, the rule names the files. A rule a script can check belongs in
`npm run check:architecture`; an architecture review judges only what no script can.

## Contents

<!-- TOC -->
- [1. Layers and dependency direction](#1-layers-and-dependency-direction)
  - [1.1 Current violations and soft spots](#11-current-violations-and-soft-spots)
- [2. Where things go](#2-where-things-go)
- [3. Module boundaries](#3-module-boundaries)
- [4. Size and shape](#4-size-and-shape)
- [5. Conventions](#5-conventions)
  - [5.1 Errors and user notification](#51-errors-and-user-notification)
  - [5.2 Logging](#52-logging)
  - [5.3 l10n](#53-l10n)
  - [5.4 Settings](#54-settings)
  - [5.5 Disposal](#55-disposal)
  - [5.6 Naming](#56-naming)
- [6. Git safety rules](#6-git-safety-rules)
- [7. Enforcement](#7-enforcement)
  - [7.1 Already enforced](#71-already-enforced)
  - [7.2 Candidate additions to `check:architecture`](#72-candidate-additions-to-checkarchitecture)
<!-- /TOC -->

## 1. Layers and dependency direction

```mermaid
flowchart TB
  E["src/extension.ts: wiring (activate constructs, registers, pushes to context.subscriptions)"]
  F["Features: src/apply blame branches commit conflicts diff gutter history ignore log patch rewrite sequencer stash statusbar sync views"]
  S["Shared host services: src/git src/repository src/console src/notify src/workspace src/theme, settings.ts l10n.ts context-keys.ts keys.ts layout.ts diagnostics.ts"]
  W["Webview pages: src/webview/*.ts + *.css (bundles: main, history, three-way, sideBySide, merge)"]
  C["src/core/**: pure domain, no vscode, no DOM, no git spawn"]
  E --> F --> S --> C
  E --> S
  W --> C
  F -. "postMessage, typed protocol only" .- W
```

| Layer | May import | Measured on `main` |
|---|---|---|
| `src/core/**` | `src/core/**` only, plus the Node built-ins `node:crypto` (`core/log/csp.ts`) and `node:util` (`core/repository/state.ts`), and the pure-JavaScript `jsonc-parser` (`core/commands/keys.ts`, `core/theme/token-theme.ts`) | 0 files import `vscode` (enforced, REQ-ARC-020); 0 import `lit`/`@codemirror`; 0 import outside `src/core` |
| `src/webview/*.ts` | `./`, `../core/**`, `@codemirror/*` | 0 import `vscode`; 0 import a feature or shared folder; separate bundles from `tools/build.mjs` under `tsconfig.webview.json` (`lib: DOM`, no `vscode` types) |
| Shared host services | `vscode`, `src/core`, each other | `src/git/executor.ts` is the only `git` spawn; `repository` and `git` import each other only as types |
| Features | `vscode`, `src/core`, shared services, and another feature only for a public class or type (section *Module boundaries*) | 57 host files import `vscode`; feature-to-feature edges: `conflicts→diff,theme`, `diff→views,theme`, `gutter→diff`, `history→diff`, `log→diff,branches`, `sync→diff` |
| `src/extension.ts` | everything above | imports 27 of 28 `src/` folders; nothing imports it back |
| `src/sequencer/helper.ts` | Node built-ins only (today `node:fs` and `node:path`; not enforced by `check:architecture`) | its own bundle, the program git runs as `GIT_SEQUENCE_EDITOR`; `src/sequencer/sequencer.ts` is the host side |
| `companion/src/**` (the WSL companion, REQ-ARC-045) | `vscode`, Node built-ins, `src/core/theme/**`, `src/core/log/signature-trust.ts` (the key settings' parser, REQ-LOG-137), `src/theme/extension-files.ts`, `src/theme/icon-files.ts` and `src/theme/key-file.ts` (containment and the file readers); nothing else of GongJuBao | one file, `companion/src/extension.ts`; its own bundle and package; `check:architecture` and `check:orphans` scan it |

Direction is downward only. Nothing in `src/` imports `src/webview`, and nothing in `src/core` or
`src/webview` imports `vscode`, so the picture is true today.

### 1.1 Current violations and soft spots

- No import-direction violation exists on `main`.
- `src/diff` is imported by five other features (`conflicts`, `gutter`, `history`, `log`, `sync`) for
  `DiffProvider`, `SideBySideDiff` and `ThreeWayView`: a feature acting as a shared service. Either it is
  declared one or the dependents go through commands.
- REQ-ARC-031 (one compile-time message union shared by both sides) holds for the Log and History
  (`src/core/log/protocol.ts`, `src/core/history/protocol.ts`), not for the side-by-side, three-way and merge pages:
  their unions live in host files (`src/diff/side-by-side.ts:22`, `src/diff/three-way.ts`,
  `src/conflicts/merge-editor.ts`) that `src/webview/*.ts` may not import, so the page side posts untyped
  literals (`src/webview/side-by-side.ts:163,309,354,364`).
- `node:child_process` outside the executor: `src/diff/external-tools.ts:2` launches the user's external
  diff or merge tool (argv array, not git), and `src/log/signature-trust.ts` runs `gpg` (argv array, not
  git) to import the public keys of REQ-LOG-137 into the extension's own keyring. Allowed, and listed so
  the allowlist is explicit.

## 2. Where things go

The named file is the pattern to copy.

- **Command**: declare in `package.json` `contributes.commands` with `%key%` text in `package.nls.json`,
  `when` on a context key from `src/context-keys.ts`; register in a feature's `register*(context)` returning
  `vscode.Disposable[]`, as `registerComparisons` in `src/diff/comparisons.ts:146` does (today most of the 183
  commands are registered inline in `activate`); add the quick-reference row in
  `docs/functions/_parts/<slug>.quickref.json`; `check:reachable` requires a test that invokes it.
- **Setting**: `contributes.configuration` under `gongjubao.<area>.<name>` with a default (REQ-SET-001);
  read with `read<T>('area.name', scope)` from `src/settings.ts`, react with `onDidChange`; `check:manifest`
  fails a setting nothing reads. Never a setting git owns (`src/core/git-owned-settings.ts`).
- **Git operation**: the argv builder is a pure function in `src/core/<area>/` (`pushArgs` in
  `src/core/sync/push.ts`); the feature calls `manager.git.run(args, { cwd, intent: 'mutate' })`, or
  `.text()`/`.records()` for reads (`src/commit/execute.ts:335`); an operation two surfaces need goes in
  `src/git/operations.ts`. Never `child_process`.
- **Webview message type**: add the member to `ToWebview`/`FromWebview` in `src/core/<view>/protocol.ts`
  (`src/core/log/protocol.ts:129`), handle it in the host's `receive` with the unknown-kind fallthrough
  (`src/log/view.ts:319` warns and discards) and in the page's listener.
- **Webview page**: an entry in `tools/build.mjs` (one JS and one CSS bundle per page), HTML and nonce from
  `src/core/log/csp.ts`, colours only `--vscode-*` (`check:theme`).
- **l10n string**: in host code `vscode.l10n.t('Could not apply this hunk: {0}', detail)` at the UI call; in
  `src/core` return `message('pattern {0}', arg)` from `src/core/l10n/message.ts` and let the host `localise()`
  it (`src/l10n.ts`); git vocabulary (flags, refs, hashes) is never translated (REQ-A11Y-022). Manifest text:
  `%key%` in `package.nls.json`.
- **Notification**: build it in core with `failureNotification`/`aggregate`
  (`src/core/notify/notification.ts`), show it with `present()` (`src/notify/present.ts`), which wires the Git
  console action.
- **Test, tier 1** (`UT-<PREFIX>-<nnn>`): `tools/<area>.test.mjs`, importing `../src/core/<…>.ts` directly, as
  `tools/git-core.test.mjs` does; no `vscode`, no git, temp directories only (`check:tiers`).
- **Test, tier 2** (`IT-`): `tests/integration/<label>/<slug>.test.ts` with
  `tests/integration/support/harness.ts` (`api`, `reset`, `git`, `waitFor`); asserts repository state with
  `git`, never the extension's model (`tests/integration/default/commit.test.ts`).
- **Test, tier 3** (`E2E-`): `tests/ui/<flow>.test.js`, or `tests/ui/fresh/` for a default-settings window,
  with `tests/ui/support/chrome.js`; owed flows are counted down in `tests/ui/pending.baseline`.
- **Every test**: an entry in `docs/functions/tests/<slug>.md` and the ID on the requirement's **Tests:**
  line; `npm run docs` in the same commit (`docs/functions/_parts/README.md`).

## 3. Module boundaries

There is no `index.ts` in `src/`: a folder's public surface is the set of exports its files declare, and
`docs/map/src-<folder>.md` lists them. A feature folder exports:

- one or a few classes constructed once in `activate` (`StashOperations`, `BranchesPopup`, `HistoryView`;
  54 `new X(` sites in `src/extension.ts`), each taking its dependencies as constructor arguments and owning
  a `dispose()`;
- or a `register*(context)` function returning `vscode.Disposable[]` (`src/blame/annotations.ts:1033`,
  `src/diff/comparisons.ts:146`);
- the key constants its tooltips and keybindings share (`SIDE_BY_SIDE_KEYS` in `src/diff/side-by-side.ts`).

Features talk to each other, in order of preference:

1. Through the shared services they are both handed: `RepositoryManager` (`onDidChange`,
   `onDidChangeRefs`, `locate`, `all`, `rescan`), `GitExecutor`, `GitConsole`, `ContextKeyPublisher`.
2. Through a contributed command, `vscode.commands.executeCommand('gongjubao.…')`, when the action is
   user-reachable anyway.
3. By importing the other feature's public class as a constructor-injected type (`diff`'s `DiffProvider`),
   never a helper inside it.

A feature never reaches into another's private state, never constructs another feature's class itself
(that is `activate`'s job), and never imports `src/extension.ts`.

## 4. Size and shape

Measured: 43 926 lines of `.ts` under `src/`, median file 138 lines; 35 files over 300 lines, 20 over 400,
11 over 500. 3 172 function bodies; 74 longer than 50 lines, 58 longer than 60, 22 longer than 100.

Proposed limits: **a file at most 500 lines, a function body at most 60 lines**, enforced as a countdown
baseline (section *Enforcement*): the gate fails on a new outlier or on an old one that grows, while the
existing ones shrink.

Why a limit: an agent reads a file whole, so a 2 000-line file costs an agent its context on every touch
and makes two parallel edits collide in one file; a 300-line function cannot have a tier-1 test named after
it, because there is no seam to call. The outliers are also where the defects found in use were (`log/view.ts`,
`extension.ts`, `blame/annotations.ts`).

Files over 500 lines: `src/extension.ts` 2 377, `src/log/view.ts` 2 221, `src/webview/main.ts` 1 683,
`src/blame/annotations.ts` 1 155, `src/history/view.ts` 888, `src/repository/manager.ts` 784,
`src/rewrite/operations.ts` 751, `src/git/executor.ts` 682, `src/core/branches/popup.ts` 509,
`src/conflicts/merge-editor.ts` 509, `src/webview/side-by-side.ts` 501.

Functions over 100 lines: `activate` 1 780 (`src/extension.ts:442`), `receive` 342 and `loadPage` 267
(`src/log/view.ts:598, 1954`), `render` 226 (`src/blame/annotations.ts:500`), `registerComparisons` 221
(`src/diff/comparisons.ts:146`), `spawnNow` 167 (`src/git/executor.ts:515`), `render` 149
(`src/views/first-run.ts:139`), `buildRow` 146, `renderDetails` 133 and `paint` 104
(`src/webview/main.ts:380, 1214, 216`), `walk` 137 (`src/repository/manager.ts:223`), `handle` 125 (`src/conflicts/merge-editor.ts:256`), `run` 122
(`src/branches/popup.ts:305`), `render` 122 (`src/webview/history.ts:231`), `add` 115
(`src/ignore/ignore-file.ts:62`), `discovery` 114 (`src/core/repository/discovery.ts:102`), `show` 110
(`src/diff/three-way.ts:86`), `registerBlame` 106 (`src/blame/annotations.ts:1033`), `commit` 101
(`src/commit/execute.ts:177`).

The one structural target: `activate` shrinks by moving each feature's registrations into that feature's
`register*(context, deps)`, the shape `src/diff/comparisons.ts` already has.

## 5. Conventions

### 5.1 Errors and user notification

- Core never throws for a git outcome; it returns values (`RunResult`, `{ kind: 'git-failed' }`) and
  `Message`s. A thrown error is a programming mistake (`read()` throws on an undeclared setting key, on
  purpose).
- A git failure reaches the user in git's own words: `lastLine`/`failureReason`
  (`src/core/git/delimited.ts`, REQ-GIT-025). The preferred shape is `failureNotification` + `present()`
  (operation, repository, stderr, a link to the console). Today 4 files call `present()` and 231
  `show*Message` calls are spread over 36 files; each goes through `vscode.l10n.t`, which `check:l10n`
  enforces.
- Fire-and-forget promises are written `void …`, never left floating.

### 5.2 Logging

Three channels, each with one job: `GongJuBao` (a `LogOutputChannel` created in `activate`) for the
extension's own events; `GongJuBao Git Console` (`src/console/git-console.ts`) for every git invocation,
redacted (REQ-TW-010, REQ-GIT-023); `GongJuBao Diagnostics` for *Dump Diagnostics* (`src/diagnostics.ts`).
`console.*` is not a log: 8 host sites remain (`src/log/view.ts` ×7, `src/history/view.ts:490`), a countdown.

### 5.3 l10n

The rule of section *Where things go*, enforced by `check:l10n`: UI-API literals outside `l10n.t` fail;
concatenated prose in core fails outside `tests/core-prose.baseline` (a countdown). There is no translation
bundle yet, so `l10n.t` is identity at run time; the discipline is what makes a bundle possible later.

### 5.4 Settings

`read()` from `src/settings.ts` for every `gongjubao.*` read, so a change takes effect without a reload
(REQ-SET-011). Direct `getConfiguration` is for foreign sections only (`git.path` in `src/git/locator.ts:45`,
`diffEditor.maxFileSize` in `src/diff/side-by-side.ts:235`, `workbench.colorTheme` and
`editor.tokenColorCustomizations` in `src/theme/active-theme.ts:127,144`, the built-in CodeLens flag in
`src/conflicts/lenses.ts:65`). Direct `gongjubao.*` reads today: `src/log/view.ts:799,815`,
`src/views/first-run.ts:91,158`. Writes have no helper: `src/log/view.ts:1429,1771`,
`src/repository/manager.ts:401`, `src/views/first-run.ts:123`.

### 5.5 Disposal

Everything created in `activate` is pushed to `context.subscriptions`; a class that owns watchers, panels or
children has a `dispose()` that releases them, and `GitExecutor.dispose` sends SIGTERM to every running git.
A `register*` returns its disposables rather than pushing them. Tier 2 tests reach the API through
`activate`'s return (`GongJuBaoApi`), never a module-level singleton.

### 5.6 Naming

Files kebab-case `.ts` and Windows-safe (`check:filenames`). A core file is named for what it models
(`invocation.ts`, `queue.ts`), a host file for the surface (`popup.ts`, `view.ts`); argv builders end in
`Args` (`pushArgs`, `rebaseRollbackArgs`). Commands `gongjubao.<camelVerb>`, settings
`gongjubao.<area>.<name>`, views `gongjubao.<name>`. Test IDs `UT-`/`IT-`/`E2E-`/`CI-`/`MV-` plus the
requirement's prefix and number, the ID first in the `describe` title; the requirement names the ID on its
**Tests:** line.

## 6. Git safety rules

Every git access follows these, without exception. A git-integrity review proves
each new or altered operation obeys them against real repositories; this section is what the code must look
like for that review to pass.

1. **One spawn point, argv arrays.** Git runs only through `GitExecutor.run/text/textOrNull/records`
   (`src/git/executor.ts`), always a `string[]`; never a shell, never a command string, never `child_process`
   elsewhere (allowlist: `src/diff/external-tools.ts` and `src/log/signature-trust.ts`, which are not git).
2. **`--end-of-options` before a revision, `--` before a path.** `END_OF_OPTIONS` is exported from
   `src/core/diff/revision.ts`. Nothing the user or the repository supplied (a ref, a path, a message) ever
   sits where git could read it as an option.
3. **Intent is declared, and the executor enforces trust.** Every write passes `intent: 'mutate'`. The
   executor asks for the folder of each run (`FolderTrust`, `src/repository/folder-trust.ts`): it is trusted only when the
   workspace is, and the folder's repository is in a workspace folder, in a folder that the user trusts, or a linked
   worktree of such a repository. A folder that nothing vouches for is not trusted, and a repository whose git
   directory is in another place and does not say that it was made for the folder (`placementOf`) needs a yes for that
   very folder. Only a run that reads no repository
   (`init`, `clone`, the version) and a folder that the extension made (`ownFolder`, the sandboxes) need no more than the
   trust of the workspace. In an untrusted folder the executor refuses a mutate (REQ-ARC-041) and runs reads with every
   attribute driver and configured hook disarmed. It lists them before each read, and refuses the read when it
   cannot list them or cannot disarm one, with a message (`src/notify/refused-reads.ts`). On Windows it runs no git at
   all in an untrusted repository (`FolderTrust.onlyTrusted`). Such a repository is not in `RepositoryManager.all` but in
   `withheld`, so no surface reads a file of it, and discovery finds only that it is there. A repository in a trusted folder
   that git does not say the place of (`unanswered`) keeps its row with git's words: only the question where it is
   (`PLACE_QUESTIONS`) runs there, and only while its own files lead to no other place (`FolderTrust.leadsAway`). A non-git write (`.gitignore`, a file restore) calls `refuseWhenUntrusted`
   (`src/git/operations.ts`) with the repository that it is for. Paths are workspace-relative and resolved by `RepositoryManager.locate`, which
   applies the containing repository's offset; an `fsPath` into the resolver is a build failure
   (REQ-GIT-031).
4. **Serialised per repository, locks respected.** Mutates run through `RepositoryQueue` keyed by `cwd`
   (REQ-GIT-024); reads carry `GIT_OPTIONAL_LOCKS=0` and are never queued. Another program's `index.lock` is
   retried in the executor, never at a call site, and only when git exited 128 with that error. `--continue` of a
   merge, a cherry-pick or a revert is retried only while HEAD and the operation's files are as before the first
   try; `rebase --continue` is never retried (`src/core/git/lock-retry.ts`). After a cancel, locks that appeared during the run are offered for removal and removed
   only on the user's word (`offerToRemoveLeftLocks`).
5. **Never `--force` on a push; nothing destructive unconfirmed.** Push force means `--force-with-lease --force-if-includes`
   (`src/core/sync/push.ts:57`), and no push the user did not start (REQ-SYN-034). The other `--force` sites
   are each named by a requirement and behind a confirmation: `branch --force`
   (`core/branches/create.ts:142`, `checkout.ts:29`, `branches/checkout.ts:105`), `checkout --force` back to the
   branch after a rewrite (`core/rewrite/partial.ts:76,101`, `reword.ts:130`, `squash.ts:113`),
   `worktree remove --force` (`core/branches/manage.ts:323`). A new `--force`, `reset --hard`, `clean`,
   `branch -D` or stash drop needs the requirement that names it, a confirmation that names what is lost, and
   the lost state reachable (reflog, stash or backup ref).
6. **Deterministic environment, redacted transcript.** `baseArgs`/`buildEnvironment`
   (`src/core/git/invocation.ts`): `LC_ALL=C`, `GIT_TERMINAL_PROMPT=0`, `core.quotepath=false`,
   repository-location variables dropped, pathspec magic off except through `PATHSPEC_MAGIC_ENV`; every
   command line passes `redactCommandLine` before the console or diagnostics see it.
7. **Stream and cancel.** `log`, `blame` and `diff` consume `onStdout` chunks (REQ-ARC-023); a
   `CancellationToken` becomes an `AbortSignal` through `abortOn` and kills the process group (REQ-ARC-025).
8. **Failure leaves what git left, and says so.** Exit code and stderr go to the user verbatim and to the
   console; a later step's failure never undoes an earlier success (`src/commit/execute.ts:367`,
   REQ-CMT-075).

## 7. Enforcement

### 7.1 Already enforced

| Rule | Check |
|---|---|
| `src/core/**` imports no `vscode` (REQ-ARC-020); no proposed API, no `_command`, no CSS in `textDecoration`, no resource groups, no `getExtension` (REQ-ARC-001/003/011/012/013); no `fsPath` into the path resolver (REQ-GIT-031) | `check:architecture` (`tools/architecture.mjs`) |
| `src/core` and `src/webview` import only what the layer table of section 1 allows; no file imports `src/extension.ts`; the host does not import `src/webview`; `child_process` only in the three files of candidate 2 (REQ-ARC-020) | `check:architecture` (`checkLayers` in `tools/architecture.mjs`) |
| Tier 1 imports no `vscode`/`child_process`, writes only under a temp directory, no fixed sleeps; every test file is in a tier | `check:tiers` |
| Every setting declared with a default and read somewhere; the command surface and `when` clauses | `check:manifest` |
| UI literals through `l10n.t`; core prose as `Message`; manifest `%key%` (REQ-A11Y-020…022) | `check:l10n` |
| Webview CSS colours only `--vscode-*` (REQ-ARC-032) | `check:theme` |
| Coverage floors on `src/core` | `check:coverage` |
| Every reachable command exercised by a test (REQ-TST-054) | `check:reachable` |
| No export production never calls | `check:orphans` |
| Windows-safe filenames; no control bytes; docs, map and traceability current; the packaged file list | `check:filenames`, `check:encoding`, `check:docs`, `check:map`, `traceability`, `check:package` |

### 7.2 Candidate additions to `check:architecture`

Candidates 1 and 2 are enforced: `checkLayers` in `tools/architecture.mjs`. The others fit the
AST walk in the same file. Each has a countdown baseline where
today's count is not zero.

1. **Layer imports**: each import resolved against the importing file's layer (the table of section
   *Layers*). No baseline needed.
2. **Single spawn point**: `child_process` imported outside `src/git/executor.ts`,
   `src/diff/external-tools.ts` and `src/log/signature-trust.ts`. No baseline.
3. **`--force` literal**: `'--force'` in `src/` outside the files of rule 5 of *Git safety rules*; in an array
   whose first literal is `'push'` it always fails.
4. **Settings through `read()`**: `getConfiguration` of an `gongjubao` section outside `src/settings.ts`.
5. **No `console.*` in the host**: outside `src/webview`; baseline of 8 sites.
6. **Size**: a file over 500 lines, a function body over 60; baseline of the outliers in *Size and shape*.
7. **Message unions in core**: a host file that handles webview messages and declares its own message
   union; baseline `diff/side-by-side.ts`, `diff/three-way.ts`, `conflicts/merge-editor.ts`.
8. **Mutating argv declares intent**: a `.run([...])` whose first literal is a mutating subcommand and whose
   options have no `intent: 'mutate'`. Sees only array-literal argv and `*Args` builders whose array starts
   with such a literal.
9. **`--` before a path**: an argv literal for a path-taking subcommand with a non-literal element and no
   `'--'` or `END_OF_OPTIONS` before it. Heuristic: a baseline and a stated limit.
10. **CSP builder**: a file that creates a webview panel or view without importing `src/core/log/csp.ts`.

What stays with the reviewer: whether a new feature-to-feature import is a public class or an internal;
whether a confirmation names what is lost; whether a `--force` site's requirement really exists; whether a
`register*` function's disposables all reach `context.subscriptions`.

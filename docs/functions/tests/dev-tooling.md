# Developer tooling: build, checks, tests and packaging — tests

Back to [the reference](../REFERENCE.md#developer-tooling-build-checks-tests-and-packaging).

How to read the entries: an entry is the specification's test ID as it appears in a test title. Where a specified ID has no test block (a gate, a workflow, or a comment only) the entry says so; where a specification ID was never used as a title, see *Planned tests, not implemented*. A title that names several IDs (`UT-PKG-001 / UT-PKG-002 / UT-PKG-004 — …`) is one block, described by one entry per ID.

## Architecture rules and build variants

<a id="ut-arc-001"></a>
## UT-ARC-001 — coexist with the built-in Git extension

**Where:** `tools/toolwindow.test.mjs:46` (one block, titled for both `UT-ARC-001` and `UT-ARC-003`) · **Covers:** REQ-ARC-001

The extension must not duplicate the built-in Git extension's source-control provider. The block proves it two ways: `checkArchitecture` run over the real manifest (no source files are scanned in this case) returns no problem, and the manifest contributes `gongjubao.disableBuiltInGit`, the command that offers to stand the built-in extension down (REQ-ARC-002, a SHOULD, checked here only for existence). The requirement's own acceptance, that both run side by side in a real host, is the unimplemented `IT-ARC-001`.

<a id="ut-arc-003"></a>
## UT-ARC-003 — the extension depends on no other extension

**Where:** `tools/toolwindow.test.mjs:46` (the same block as `UT-ARC-001`) · **Covers:** REQ-ARC-003

The manifest declares no `extensionDependencies`, and the architecture rule rejects a manifest that depends on another Git extension (`vscode.git`), reporting it under `REQ-ARC-003`.

<a id="ut-arc-011"></a>
## UT-ARC-011 — no proposed APIs

**Where:** `tools/architecture.test.mjs:43` · **Covers:** REQ-ARC-011, REQ-PKG-026

Proves the lint rule behind `npm run check:architecture` rejects an `enabledApiProposals` key in the manifest and the forbidden proposed-API identifiers in source, and accepts what is legal (`showInputBox({ validateInput })` is a stable API; a manifest with no proposal key passes). Fixtures are written to a temp directory. Each rule is shown to fail on a bad fixture and pass on a good one.

```mermaid
flowchart LR
  F1["Fixture manifest with enabledApiProposals"] --> R["Rule scan"]
  F2["Fixture source using showInputBox validateInput"] --> R
  F3["Fixture manifest without the key"] --> R
  R -->|"first fixture"| X["Rejected"]
  R -->|"second and third"| OK["Accepted"]
```

<a id="ut-arc-012"></a>
## UT-ARC-012 — no undocumented commands

**Where:** `tools/architecture.test.mjs:75` · **Covers:** REQ-ARC-012

The lint rule rejects an `executeCommand` call whose first argument is a string literal starting with `_` (VS Code's internal commands). It accepts a documented command and does not flag an underscore-prefixed string that is not a command argument.

<a id="ut-arc-013"></a>
## UT-ARC-013 — no CSS injected through textDecoration

**Where:** `tools/architecture.test.mjs:93` · **Covers:** REQ-ARC-013

The rule rejects a `textDecoration` value that smuggles extra CSS declarations, accepts a plain value, and ignores the word in a comment or an unrelated string.

<a id="ci-arc-014"></a>
## CI-ARC-014 — retired with the proposed variant

**Where:** none — retired 2026-10-09 with REQ-ARC-014 · **Covers:** REQ-ARC-014 (withdrawn)

Not a test and no longer a gate. It once meant the packaging gate building the proposed-API variant, reading its manifest back out of the archive and asserting the committed manifest unchanged afterwards. That variant was retired with REQ-DIF-076, so `tools/check-package.mjs` packages one artifact and nothing builds the other. What survives of the idea is [CI-PKG-028](#ci-pkg-028), which reads the one manifest back out of its archive and refuses a proposed API.

<a id="ut-arc-020"></a>
## UT-ARC-020 — layer imports

**Where:** `tools/architecture.test.mjs:313` · **Covers:** REQ-ARC-020

Each case writes one file under a temporary root and runs `checkLayers` of `tools/architecture.mjs` on it. The first group has each form of an import: value, side-effect, type-only, re-export, dynamic, deferred, `require`, import-equals and import type. The second group has what the check does not read as an import: a variable or a template as the name, `require.resolve`, `module.require`, the name of a declared module, a comment, a string. The third group has the files: `.d.ts` files and a folder with the name `out` are checked; `.tsx`, `.mts`, `.js`, `node_modules` and files outside `src` are not. The last groups have the rules for `src/core`, `src/webview`, `src/extension.ts`, the host and `child_process`, each with a refused import and an allowed import. One more case checks the line number, and one checks that a root with no `.ts` file under `src` is a violation. The last two run `tools/check-architecture.mjs` on a small root: a refused import gives exit code 1 and an allowed import passes. `npm run check:architecture` checks the real tree.

<a id="ut-arc-023"></a>
## UT-ARC-023 — the executor collects output

**Where:** `tools/git-core.test.mjs:1758`, `tools/git-core.test.mjs:1955` · **Covers:** REQ-ARC-023 (the block's `@covers`, with REQ-ARC-023's own Tests line). Until 2026-10-08 the block was titled UT-GIT-021 and shared that ID with the NUL-splitting block, which stays [UT-GIT-021](repositories.md#ut-git-021)

The four collecting helpers of `GitExecutor` (`text`, `records`, `configValue`, `remoteNames`), run against a fake child process that emits given stdout and stderr chunks and then closes with a chosen exit code. `text` joins stdout chunks in order without losing a boundary and returns the empty string when there was none. It deliberately does **not** throw on a non-zero exit (a failed probe is an answer, which every caller now relies on) and it reports stdout even when git also wrote to stderr. `records` rejoins NUL-delimited records split across chunks, keeps a final record that arrived without its terminator, and returns the exit code beside the records, so a command that matched nothing (exit 0) and one that failed (exit 128) are told apart. `configValue` reads a set key, reads an unset key (exit 1, empty output) as `null` rather than the empty string, and asks git for `config --get <key>`, not the whole config. `remoteNames` returns git's own order, `[]` for no remotes, and does not invent a remote from trailing whitespace. A second block: a promise returned from `onStdout` pauses the stream until it settles and resumes it after; a run whose process exits while the last chunk is still being consumed resolves only once that promise has settled; and any other return value — `(chunk) => (out += chunk)` — never pauses. Since then three more cases: a chunk that still arrives while one is pending — Node can emit one already decoded after `pause` — is queued and delivered in order, never concurrently; a consumer whose promise rejects has git killed and the run rejects with its error; and a cancel while paused on a promise that never settles still finishes the run. And with M3: a parkable run leaves the foreground count while it is parked, so a background run waiting behind it starts then and not before. When the consumer throws, git stops and the run is rejected. Red first: the error had no catcher in the event of the stream.

<a id="it-arc-023"></a>
## IT-ARC-023 — backpressure keeps git output in the pipe

**Where:** `tests/integration/large/budgets.test.ts:530` · **Covers:** REQ-ARC-023

On the `large` label, the same `git log` of 60 000 commits with names (`--name-only -z`) is read twice by a consumer that spends twenty event-loop turns per chunk. Once it returns that wait as a promise: a paused stream emits no data, so the consumer must never be handed another chunk while it is busy. Once (the control) it spends the same turns without returning it, as every consumer did before M4, and is handed chunk after chunk while busy — that output is in the host, not the pipe. Measured 2026-10-11: held 0 of ~34 000 chunks overlapping, control ~59 400 of ~59 400; the control must overlap more than ten times for the check to mean anything. A first version compared heap growth instead; run after other tests it inverted (garbage from consumed chunks outweighed what the control retained), so it is logged, not asserted.

<a id="ut-arc-024"></a>
## UT-ARC-024 — no Local History clone

**Where:** `tools/architecture.test.mjs:118` · **Covers:** REQ-ARC-024

A spec-level assertion, not an AST rule: it parses `REQUIREMENTS.md` and requires that REQ-ARC-024 is the only requirement whose body mentions "local history" or "change journal". It guards against a future requirement quietly reintroducing a second change journal.

<a id="ut-arc-025"></a>
## UT-ARC-025 — every invocation is observed, and nothing an observer does breaks it

**Where:** `tools/git-core.test.mjs:2074` · **Covers:** REQ-ARC-025 (REQ-ARC-025's Tests line; the block's `@covers` is REQ-TW-010 and REQ-ARC-025). Until 2026-10-08 the block was titled UT-GIT-024, which it shared with the per-repository queue block (now the only [UT-GIT-024](repositories.md#ut-git-024)), and it was listed under no requirement

The observer surface of the executor, which is the Git console's hook, and the failure modes of the process it watches. Every run is reported to each registered observer with its working directory, redacted argv (the secret in a push URL appears as `***`) and exit code. A disposed observer stops receiving events while the others keep receiving them, and an observer that throws neither breaks the command nor stops the other observers. When git cannot be spawned at all, `run` rejects, both when `spawn` throws synchronously and when the child emits `error`. Cancelling through an `AbortSignal` signals the whole process group (a negative pid, so a helper such as `git-remote-https` that holds the stdout pipe is stopped too) and does not also kill the child; on Windows, which has no process group, it kills the child instead, and the test asserts whichever branch the platform takes. When the group cannot be signalled, it falls back to killing the child.

A second block runs a real child that is not git (tier 1 spawns no git): a shell script that writes git's last line, leaves `sleep 20 &` holding its stdout and stderr, and exits 0, as git does after a push whose pre-push hook did that. The run must end with exit 0, not cancelled, after the 1 s grace (`OUTPUT_HELD_MS`) and in under 3 s, with git's line in its stderr and `heldOpen` told to the observers; the control is that the sleep still runs. A cancel 100 ms after the script exited must leave the result exit 0, not cancelled. Red on bacf9ca6: the first timed out at 5 s, the second came back cancelled.

A third block (fake children) has 14 cases. The probe: stdout data with a consumer that never settles, then `exit`, then the abort, then `close`; the run must end at once with exit 0, as cancelled. A read gets no grace: it ends at `close`, however long after `exit`. A cancelled read does: its output is let go 1 s after `exit`, as nobody takes the rest. A mutation's output is let go only after a grace with no data, and the result says `heldOpen`. A cancelled commit gets SIGINT, then SIGKILL after 10 s and not sooner, and the result then says `hooksKilled`; a commit that SIGINT stopped does not, and any other command still gets SIGTERM. `onStart` runs in the queue slot after the job ahead, and never for a run cancelled while it waited. A finished job is never "ahead". What a run waits for is redacted as one string (`--token ***`). Stderr is redacted by the line, so a URL split across two reads is still hidden in `onStderr`, the result and the watcher's events. Runs are numbered across executors. A spawn error and a cancel while waiting are told to the watcher (`failed`, `declined`). 11 of them failed on c3ea12aa; the two controls (a commit stopped by SIGINT, a push cancelled with SIGTERM) passed.

A fourth block, 5 cases. A Cancel while `onStart` never ends must end the run as cancelled and start the next command of the queue, and no push may start when `onStart` ends later (red on c8dc8284: the run never ended). The other 4 each failed on f0f343f9: the review page's gated commit (`-c core.hooksPath=… -c hook.pre-commit.enabled=false commit …`) gets SIGINT, as a plain commit does; a Cancel while `onStart` runs starts no git and comes back cancelled; a line with no end is handed on, redacted as one line (a URL split across two reads included), 1 s after the last output and not before; output that keeps coming after git's exit holds the run at most 5 s after the exit, and the run then says `heldOpen`.

```mermaid
sequenceDiagram
  participant T as Test
  participant E as Executor
  participant O1 as Observer 1
  participant O2 as Observer 2
  T->>E: run push with a secret in the URL
  E->>O1: argv redacted, cwd, exit code
  E->>O2: same record
  O1-->>E: throws an error
  E-->>T: command still resolves
```

## Delivery rules

<a id="ut-tst-010"></a>
## UT-TST-010 — parsers are tested against fixtures captured from real git

**Where:** `tools/fixtures.test.mjs:60`, `:91`, `:117`, `:148`, `:170` (five blocks with this ID) · **Covers:** REQ-TST-010 (the submodule block also `@covers` REQ-GIT-032)

The parsers for `git status`, `ls-files`, `diff` and `log` are run on files under `tests/fixtures/` that `npm run fixtures` captured from real git, not on hand-written approximations. A hand-written fixture encodes what its author believed git prints; three earlier defects passed such fixtures and failed real output. Each block takes one hazard:

| Block | Asserts |
|---|---|
| Awkward paths (`:58`) | Eight paths parse: plain, space, double quote, apostrophe, newline, non-ASCII, CJK, emoji. Exactly eight entries come back (a newline inside a path must not split into two phantom entries); non-ASCII is literal, not `\303`-escaped; an unborn branch has no oid. |
| Renames (`:91`) | An identical rename is `R100` with its original path; a partial rename carries its real score (between 0 and 100); the original path is never an entry of its own. |
| Submodule (`:117`) | The gitlink entry parses as a submodule with a changed commit, every spelling of git's submodule field is read, and `ls-files` carries the gitlink mode. |
| Binary and CRLF (`:148`) | A modified binary appears in status; the binary diff is git's "Binary files … differ" marker with no hunk; CRLF diff content keeps its carriage returns; numstat scores a binary as dashes. |
| Merges and empties (`:170`) | A merge commit has two parents and names itself; an empty diff and an empty range are genuinely empty; a clean status has no entries but still reports its branch. |

The first `describe` in the file (`the fixtures are real captures, not hand-written`) carries no ID.

<a id="ut-tst-058"></a>
## UT-TST-058 — test output read as failures and a summary

**Where:** `tools/test-filter.test.mjs:17`, `tools/test-filter.test.mjs:85` · **Covers:** REQ-TST-058

The filter (first block): a vitest run keeps the failing case, its `FAIL` line, the `AssertionError` with both values and the summary, and drops the passing cases; a mocha run is kept from `N failing` on, where each failure is printed in full; a gate run keeps each `… passed —` verdict and a `FAILURE` line. Over a fake child process (tier 1 spawns nothing) that prints noise on both streams and a `1 failed` summary and exits 3, the filter returns 3, prints the summary without the noise, and the file it names holds both streams; a gate's `FAILURES:` list is kept whole. The control: a failed run with no line the filter knows gives a notice and the last 40 lines, and a passing one gives nothing. The hook (second block) wraps `npm run check`, `npm run check:docs`, a quoted `vscode-test` grep and a `cd … && npm test`, single-quoting the command; it leaves alone a redirect, a pipe, `;`, a further `&&`, `npm run build`, `echo npm run check`, a command substitution and `npm run checkout`; `--raw` is removed and the command runs unfiltered. The two live controls — a real vitest run and a real tier-2 run, each with one failing case, through the filter — were watched by hand; a test cannot run tier 2.

<a id="ut-tst-060"></a>
## UT-TST-060 — the code map says which file holds which export

**Where:** `tools/map.test.mjs:31` · **Covers:** REQ-TST-060

`describeFile`, `renderMap` and `mapProblems` of `tools/map.mjs` over two invented files. A file's entry carries the first sentence of its header block (the first doc block in the file, so an adapter whose imports come first still has one), every exported function with its parameter list and return type, exported values with their type annotation, interfaces, type aliases and classes with their public methods, each with the first line of its JSDoc; a non-exported function is absent; the settings keys read through `read<…>('key')` or `getConfiguration('ns')` and the requirement ids named in the text are listed. Rendering gives one index line per directory and one section per file, identical whatever the input order. Against a temporary directory: a missing map is reported file by file; a current map has no problems; an edited file is stale and a file for a directory that is gone is extra, each named with "run npm run map".

<a id="ut-tst-062"></a>
## UT-TST-062 — the test report: results read, counted by tier, area and part, and written for a release

**Where:** `tools/test-report.test.mjs:51` · **Covers:** REQ-TST-062

Invented results (a vitest file with a pass, a failure and a skip, a tier 2 label and a tier 3 window) and two invented area docs. Test IDs map to their area by the docs' anchors; counts per tier and per gate part, tier 1 timed from its first file's start to its last file's end; IDs and cases per area by tier, cases with no documented ID as *unmapped*; the slowest cases (no pending one) and suites; every failure by part; every pending case by part with its skip's reason, and *no reason given* without one, after the failures in the Markdown and the page; tier 1's coverage for `src/` and for `src/core/` apart, and none when there is no summary; with the merge's summary, its figures beside it, labelled *tiers 1 and 2* (and the note that tier 3 measured none) when no tier 3 window was merged, as in the release, and *tiers 1 to 3* with the note naming the tier 3 windows when one was. The Markdown: the tables, the two mermaid pies, the sentence that tiers 2 and 3 measure no coverage, the failures, a `|` in a title escaped. The page: no `<script>`, `<link>`, `@import` or `url(`, a title holding markup escaped, a dark scheme. A results directory gives its parts in order and skips the tier 3 `.mocharc.json` files. `tools/mocha-results.cjs` run by mocha over a passing, a failing and a skipped case prints the spec reporter's `1 passing` and `1 failing`, and the failure's error before that summary (red on c1ca5dd2: only in the summary, which a run stopped by a stall guard never prints), and writes the three states, the failure's message and the top suite, and each pending case's reason: none for a bare `it.skip`, the case's own, and for a `before` hook's skip its suite's. `uiWindowSteps` puts `-m <config>` before the suites; `releaseNotesText` ends with the summary and the line about the attached page, and without one is as before; `reportFiles` names both files by the commit's first 12 characters.

<a id="ut-tst-003"></a>
## UT-TST-003 — tiers 1 and 2's coverage of src/ together

**Where:** `tools/coverage-merge.test.mjs:43` · **Covers:** REQ-TST-003

. `tools/coverage-merge.mjs` takes tier 1's statements and functions (vitest, AST-based) as the denominator and marks one covered when tier 2 (c8 in the extension host, one statement per source line through the bundle's source map) ran its line: a statement by its first line, a function by a tier 2 function declared on its line that was called or by a statement of its body below its declaration. With no tier 2 run the figures are tier 1's own; a tier 2 run adds only the lines it ran; files tier 2 alone knows are not counted, and branches stay tier 1's. The floor: `HOST_FLOOR` is lines 80 % and functions 55 %; `belowFloor` names each measure of the host's code under it, with its figure and count, and none at or over it; the control is a floor above the measured value (`parseFloor('lines=60,functions=100.5')` on functions at 100 %), which fails; `parseFloor` refuses another measure or a value that is not a number. `unmappedBundles` names a tier 2 run's files of `out/` (`out/extension.js`, `out/rebase-helper.js`: the bundles c8 could not map, as on v0.11.14's production build) and a tier 3 window's of `.vscode-test/` (the installed extension), and none for a run of `src/` and `node_modules/` alone. Tier 3: `tierFiles` reads `coverage-tier3/<window>/coverage-final.json` after tier 2's labels and skips the V8 scratch folder `.v8`; and the real path in small — a two-file `src/` bundled with `coverageBuildMaps` into `out/`, copied elsewhere as an install does, V8 coverage of it and of another script in the shape `NODE_V8_COVERAGE` writes, written by hand (tier 1 spawns nothing) with node's source map cache, whose sources are `sourceRoot` + source made absolute from the script's URL, then c8 with `tier3ReportOptions` — gives exactly the two `src/` files (nothing of the other script, no unmapped bundle) and the called function called once, the uncalled one not. The control: without the slash on `sourceRoot` the files come out as `out../src/…` and the case fails.

<a id="ut-tst-062b"></a>
## UT-TST-062b — every skip names its reason

**Where:** `tools/skip-reasons.test.mjs:33` · **Covers:** REQ-TST-062

a pending case proves nothing, so the report lists it with the reason its skip gave. `checkSkipReasons` (`tools/tiers.mjs`, run by `check:tiers`) rejects, by file and line, mocha's `this.skip`, vitest's `ctx.skip`, `skipIf`, `runIf`, `it.skip` and `describe.skip`, and accepts `skipBecause(this, reason)` and a skip with `skipReason` on its line or the line above (tier 1's `ctx.task.meta.skipReason`, or a fixture's marked on purpose). The samples spell the skips with a placeholder so this file does not trip the check it tests. This checkout has none. The local release installs the dev environment before `npm run check`, so UT-TST-027's three cases run there (v0.11.13 skipped them).

<a id="ut-tst-063"></a>
## UT-TST-063 — one copy of the tests' VS Code builds for every checkout

**Where:** `tools/test-cache.test.mjs:48` · **Covers:** REQ-TST-063

The cache is `~/.cache/gongjubao-test` unless `GONGJUBAO_TEST_CACHE` names another folder or is `off`. Two holders of one lock run one after the other and leave no lock behind; a lock whose holder is gone is taken, and one whose holder lives is waited for until its lock goes (three waits). Two threads starting at once on one lock (threads, as tier 1 spawns no process): both are seen trying while one holds it, the other enters only after it is let go, in that order, and no lock is left. A lock left with a pid no process can have (above any pid_max, as a killed holder's) is taken over by the real liveness check without a wait, and one with this process's own pid is waited for. Of extest's storage only the VS Code, ChromeDriver and their archives are shared, never `settings`, `crashes`, `gitenv` or the logs. A stand-in for `extest get-vscode` and `get-chromedriver`, run for two storages on one cache, runs each step once; both storages get links to the build and ChromeDriver, and a storage's own `settings` stays a folder; with `off` nothing is downloaded or linked.

<a id="ut-tst-064"></a>
## UT-TST-064 — the dependency report sorts updates, majors, holds, a stale node_modules, audit findings, action pins, the companion and the dev environment

**Where:** `tools/deps.test.mjs:11` · **Covers:** REQ-TST-064

Over fixtures of `npm outdated --json`, `npm audit --json` and workflow text; no npm, `gh` or network. An in-range update and a major update are listed apart, and one package can be in both; a package that is not installed is in neither. `@types/vscode` above the major.minor of `engines.vscode` (`^1.145.3`: 1.146.0, 2.0.0) is held with its reason and is in neither list; at or below it (1.144.0 to 1.145.0) it is a normal update. With `engines.node` `>=22.12`, `@types/node` 26.6.11 is held with its reason and 22.20.7 is an update; from 20.1.0, 22.20.7 is a normal major update. With the peer ranges of `some-parser` 8.75.0 (`typescript >=4.8.4 <6.1.0`), typescript 7.0.2 is held with `some-parser 8.75.0 accepts typescript >=4.8.4 <6.1.0`, 6.0.3 is an update; `vitest` and `@vitest/coverage-v8` 4.1.12, which pin each other, both move to 5.1.2 as major updates. A `node_modules` record equal to the lockfile gives no stale package, a missing optional package included; another installed version, an installed package that is not locked, a locked one not installed and no record at all are listed by name. Audit counts by severity, and only high and critical packages with their fix (`npm audit fix`, `<name>@<version> (major)`, or none). An action release of exactly 3 days is taken, one a second younger or without a date gets a note, and both `.npmrc` files hold the same 3 days. A `uses:` line pinned to a 40-character SHA with a `# vX.Y.Z` comment is read, a sub-path action under its repository; a tag-only pin and a SHA pin with no tag comment are not. The companion: with no dependencies the report says `Companion: no dependencies` and, with equal engines, has no engines finding; with dependencies and no lockfile it is a finding and npm is not run, with a lockfile its outdated lines are indented under the `Companion:` line. With `engines.vscode` `^1.145.3` in `package.json` and `^1.140.0` in the companion, the hold is at 1.140 with `of companion/package.json` in its reason, and a `Finding: engines.vscode differs` line names both. The dev environment: one high and two moderate findings stand under `Dev environment (tools/dev-env):`, with the high package and its fix, and the root's `Audit:` line stays at 0. With npm's error JSON in place of a result, the root, the companion and the dev environment each say `Audit: did not run: <reason>`, and the outdated lines say `Updates: not checked: <reason>`, never 0. The same for an npm that crashed, was stopped by a signal, did not start, printed `{}` with exit 1 or printed no JSON: the reason is its last line on stderr, the signal or the status. `{}` with exit 0 is a real empty result. The controls: with the error check taken out, that case fails; without the dev environment lines in the report, that case fails; with the `@types/vscode` rule taken out, the hold case fails; with the `@types/node` rule, the peer range test, or the exception for a pair that moves together taken out, its case fails; with the version comparison or the optional exception taken out of the stale check, the stale case fails; with the highest engine taken instead of the lowest, the companion-engine case fails.

<a id="ut-tst-065"></a>
## UT-TST-065 — the upcoming git: which commit, built once, and the git of the system when there is none

**Where:** `tools/git-next.test.mjs:25` · **Covers:** REQ-TST-065

With stand-ins for the network and the build. Of the output of `git ls-remote`, only the line of `refs/heads/next` is taken, and only a full commit (it becomes a folder name): no line, another branch and `../../x` are refused. Two runs on one commit build it once and give the same `prefix`, `bin`, version, commit and date; a new commit is built again. No network and a failed build each give no upcoming git and one line with the reason (the first line only), leave no marker and no lock, and the next run builds. `GONGJUBAO_GIT_NEXT` with the folder of a build gives that build, and `system` gives the git of the system, both with no network and no build. The environment of the label has the folder first in PATH and names no default format of git; without an upcoming git it is empty. That a real run uses this git in the extension and in the tests is checked by `mustUseUpcomingGit` (`tests/integration/support/upcoming-git.ts`, called by the harness): it throws `extension must run the upcoming git in …, not /usr/bin/git`, or the same for the tests, and accepts any git with `system`. The steps of the download and the build get a list of variables and a home directory of their own: no token, no ssh agent, no askpass, and a proxy only for the download.

<a id="ci-tst-060"></a>
## CI-TST-060 — the code map is current in every check

**Where:** `tools/map.mjs --check` (gate, `npm run check:map` in `npm run check`) · **Covers:** REQ-TST-060

Not a test block. The gate regenerates the map in memory from `src/` and compares it with `docs/map/` byte for byte, failing with "run npm run map" on a stale, missing or extra file. Its evidence is the step passing in `npm run check`; the control is a new exported function in `src/` without a regenerated map.

<a id="ut-tst-057"></a>
## UT-TST-057 — the docs check can see what it is meant to check

**Where:** `tools/docs.test.mjs:13`, `tools/docs.test.mjs:37`, `tools/docs.test.mjs:44`, `tools/docs.test.mjs:61`, `tools/docs.test.mjs:82`, `tools/docs.test.mjs:97`, `tools/docs.test.mjs:133` (seven blocks with this ID) · **Covers:** REQ-TST-057

Tests the two parsers `tools/docs.mjs` (`npm run check:docs`) stands on: a test ID the check cannot read is a test the documentation is never asked to describe, and an anchor computed differently from GitHub's is a link that passes the check and is dead on the site. `testTitleIds` reads one ID at the head of a title, every ID of a title that names several (`UT-EDT-020 / UT-EDT-021 / UT-EDT-022 — …`), titles in single, double and backtick quotes (also past an apostrophe later in the title), and ignores an ID only mentioned in a comment or later in a title. `anchor` lower-cases, drops punctuation and turns spaces into hyphens, so the reference's own headings resolve. Two blocks added with X5: `fenceProblems` accepts an info string on an opening fence and a bare closing one, and reports b15a0df's shape — a sentence on the closing fence — and a fence never closed; `whereDrift` accepts the title's own line and not the one above it (before, any line within five of the ID), a line naming the ID where no title carries it, reports one that has drifted and a file that is gone, and takes a quoted block as the anchor when the ID is only in a header. A block added with X6: `refreshWhere` moves a drifted citation to its test's title (also when the ID is the second of a `UT-… / UT-…` title) or, for a quoted citation, to the quoted words; leaves a current one alone, and moves one two lines off, which passed before 2026-11-10; and reports one it cannot place without changing it. An aside that cites line numbers in backticks (`case one at `:128``) is not taken for the words to find, so the entry still moves to its title; the case fails on the old code with the citation left unplaced. A title naming its IDs with commas (`UT-A, UT-B — …`, as UT-TEL-002/003's describe does) is read as `UT-A / UT-B — …` is, so the entry of the second ID is placed on it; the case fails on the old code with that citation unplaced.

The third and fourth blocks (X3 from the requirements review) cover two more checks `check:docs` runs: `prefixProblems` requires the requirement prefixes REQUIREMENTS.md uses and the `prefixes` lists in `areas.json` to agree both ways (`XXX`, the §1.1 template, is exempt on both sides), naming a prefix no section owns and a listed prefix no requirement uses; `longFences` reports a code fence in REQUIREMENTS.md that spans more than 100 lines or is never closed (R1 was a 550-line one that swallowed every heading after it), with backticks closing backticks and tildes closing tildes. The link check now runs over REQUIREMENTS.md as well. On the real tree the first run found `XXX` listed and one link from REQUIREMENTS.md climbing out of the repository (`../tools/check-vsix.mjs`), corrected at HEAD by the time the check landed.

<a id="ut-tst-001"></a>
## UT-TST-001 — the tier-1 rules reject what they exist to reject

**Where:** `tools/runners.test.mjs:286` · **Covers:** REQ-TST-001

Fixture test files are placed in a temp directory and run through the tier rules of `tools/tiers.mjs`. The rules reject a test that imports `vscode` (however spelled), one that spawns git (under either module name), and one that writes to the filesystem without a temp directory; they allow a write rooted in one. A test file belonging to no tier is reported, and the tier-1 rules still apply to it. Finally the real suite must produce no complaint: `npm run check:tiers` (`tools/check-tiers.mjs`) runs these rules over every test file and fails on any, before `npm test` in `npm run check`, and this test asserts that wiring rather than parsing the suite again under vitest's timeout.

```mermaid
flowchart LR
  FX["Fixture test file"] --> CL["Classify into a tier"]
  CL --> RULES["Tier-1 rules"]
  RULES -->|"imports vscode / spawns git / unrooted write"| BAD["Problem reported"]
  RULES -->|"temp-rooted write"| GOOD["No problem"]
  REAL["Real tier-1 suite"] --> RULES
```

<a id="ut-tst-044"></a>
## UT-TST-044 — the suite runs with networking disabled, and the step proves it is

**Where:** `tools/check-offline.test.mjs:11` · **Covers:** REQ-TST-044

The decisions of `tools/check-offline.mjs`, the step CI-TST-044 (`npm run check:offline`). Everything runs through `unshare -rn`. The namespace is unavailable, with a reason, on a platform other than Linux, when `unshare` cannot be run (`ENOENT`) and when it refuses (its last stderr line); with exit 0 on Linux it is available. The namespace holds only when the probe's connection fails (`ENETUNREACH`, or a timeout); a probe that connected is the control, refused. The probe dials an address, so no name lookup can stand in for the network. The step itself, run on this machine: inside the namespace the probe got `ENETUNREACH` and tier 1 passed; outside it the same probe connected, which the step would fail on.

<a id="ut-tst-002"></a>
## UT-TST-002 — the traceability rules that run from tests and exports back to requirements

**Where:** `tools/coverage.test.mjs:189` (a planned test ID is listed under its requirement, never read as proof), `tools/coverage.test.mjs:217` (CI- and MV- evidence counts only as §1.1 defines it), `tools/coverage.test.mjs:264` (a test ID is on its requirement's Tests line, and its `@covers` agrees), `tools/coverage.test.mjs:294` (exported code nothing in `src/` calls is counted, and the count only falls) · **Covers:** REQ-TST-002 (removed from `tests/uncovered.baseline` in the same change). Four blocks carry this ID; the orphan gate's was added later, the evidence block with R14, the planned block with R7

**The planned block.** Tests `parseRequirements` of `tools/spec.mjs` and `provingIds` of `tools/traceability-rules.mjs`. A Tests line naming `UT-AAA-001`, (planned) `IT-AAA-001` and (planned) `CI-AAA-001` keeps all three as the requirement's tests and the last two as planned; only `UT-AAA-001` may prove it. The control: the same line without the markers has nothing planned.

**The evidence block.** Tests `ciEvidence` and `mvEvidence` of `tools/traceability-rules.mjs`. A `check` script chained through `npm run check:coverage` to `node tools/check-coverage.mjs`, whose text names `CI-TST-003`, gives that ID with `npm run check: tools/check-coverage.mjs` as its evidence; a workflow step with a `run:` and a comment naming `CI-TST-022` just above it gives `ci.yml: Mutation testing`. The controls: `CI-FOO-999` in a file only an unchained script runs, and `CI-BAR-001` above a step that runs nothing (`uses:`), are not evidence. A checklist naming `MV-ARC-043` counts only with both a `Date: YYYY-MM-DD` line and a `Run by:` line; with the steps alone, or a date alone, it does not.

**First block.** Tests `testBlocks` and `testIdProblems` of `tools/traceability-rules.mjs`, the test-ID rule described under *The gates* in the developer-tooling section. A fixture file is built from lines of text, with the word `describe` assembled from two strings so that the docs tool, which reads test titles anywhere in a file, does not take the fixtures for tests of this repository. Its IDs (`UT-A-001` to `UT-A-005`) are fixtures, not tests.

- **Reading.** Only describe statements at the start of a line are blocks: a describe written inside a string (`UT-A-005`) is not. A title naming two IDs (`UT-A-002 / UT-A-003`) gives both. Each block gets the `@covers` of the doc comment directly above it, none when there is none, and its `file:line` (`f.test.mjs:5` for the block on the fifth line).
- **Failing.** With `UT-A-001` listed under the requirement it claims, `UT-A-002` listed under `REQ-A-002` and `UT-A-004` listed under `REQ-A-004` while its block claims `REQ-B-001`, exactly two problems come back: `UT-A-003` is on no requirement's Tests line, and `UT-A-004` covers `REQ-B-001` but is listed under `REQ-A-004`. A block with no `@covers` (`UT-A-002 / UT-A-003`) is held only to the first rule.

A Tests line may name a second ID for the same requirement, a letter after the number (`UT-LOG-130b`), as the test blocks and the docs already read it; before 2026-11-02 the Tests-line parser dropped the letter's ID, so the block was reported as on no Tests line.

```mermaid
flowchart TD
  F["describe statement with test IDs"] --> L{"ID on some requirement's Tests line?"}
  L -->|"no"| X1["Fail: on no Tests line"]
  L -->|"yes"| C{"Doc comment above has @covers?"}
  C -->|"no"| OK["Pass"]
  C -->|"yes"| N{"A named requirement lists the ID?"}
  N -->|"yes"| OK
  N -->|"no"| X2["Fail: covers X, listed under Y"]
```

**Second block.** Tests `orphanedExports` and `orphanProblems` of `tools/check-orphans.mjs` (`npm run check:orphans`), on an invented `src/` of three files. With `src/a.ts` exporting `used` (named by `src/b.ts`), `lonely` (named by nothing), and `selfCalled` (called again in its own file), `src/b.ts` also exporting a type, and an exported `deactivate` in `src/extension.ts`, the orphans found are `src/a.ts lonely` and `src/b.ts OnlyAType`: a value used elsewhere, a value used in its own file and the entry point are not orphans, and since D15 an exported type nobody names is one. A third case builds the same shape with `export interface Lonely`, `export type Used` imported by `src/b.ts` and `export const value`: `Lonely` is listed, `Used` and `value` are not.ts lonely`: a value used elsewhere, a value used in its own file, a type and the entry point are all left alone. Two cases then check the countdown: the list as it stands passes; an orphan the baseline does not list is one problem; a baseline entry that is no longer an orphan is a problem that says to remove it from `tests/orphans.baseline`.

```mermaid
flowchart TD
  E["Exported value in src/"] --> X{"src/extension.ts?"}
  X -->|"yes"| S["Skipped: VS Code calls it"]
  X -->|"no"| O{"Named in another src/ file, or again in its own?"}
  O -->|"yes"| U["Used"]
  O -->|"no"| B{"In tests/orphans.baseline?"}
  B -->|"yes"| P["Pass: counted"]
  B -->|"no"| F["Fail: new orphan"]
```

The orphan block's third case pins the two holes the parser-based scan closed: a declaration named only in a comment or a string still counts as unused, and a public class method nothing calls is reported as `File Class.method`, while a `provide…` method (a platform callback) is not.

<a id="ut-tst-014"></a>

## UT-TST-014 — the vscode-mock gate can fail

**Where:** `tools/runners.test.mjs:515` · **Covers:** REQ-TST-014

The gate that forbids a `vscode` mock finds one in each of three spellings and nested anywhere in the tree, leaves an unrelated `__mocks__` directory and a file merely named `vscode.ts` alone, and passes this repository (the positive control).

<a id="ut-tst-020"></a>
## UT-TST-020 — every labelled configuration is declared, and an empty suite fails

**Where:** `tools/runners.test.mjs:57`, `:337`, `:476` (three blocks with this ID) · **Covers:** REQ-TST-020 (REQUIREMENTS.md also names `CI-TST-020` on REQ-TST-020 and REQ-PKG-003; no block carries that ID)

Three things. The runner declares every labelled configuration (`:39`): `.vscode-test.mjs` is imported, with every workspace builder of `tools/test-workspaces.mjs` replaced by a spy that must not be called (the import used to rebuild `tests/workspaces/scratch` under a running tier 2), and must declare twenty-one configurations (the six the specification names plus fifteen the work needed; relspeed added `sha256Reftable1/2`, `insiders1/2` and `minimum1/2`, the latest `default1` and `default2`, the two halves of `default`), every label the specification names, a separate user-data directory for `untrusted`, the two halves of `default` holding each of its files exactly once (their union is the `default` suite's file list, they share none, every `SECOND_HALF` name has a file) with their own workspace folders, user-data and extensions directories; every `SPLIT_LABELS` label (`default`, `insiders`, `minimum`, `sha256Reftable`) having `<label>1` and `<label>2` with the whole label's VS Code version and git defaults (`GIT_DEFAULT_HASH` sha256 for `sha256Reftable`'s) and `default`'s two file lists, no two halves of any label sharing a workspace folder, user-data or extensions directory, and `halfLabels` refusing a label that has none (relspeed); workspace fixtures for the multi-root and nested configurations, and the right VS Code version per label. Every configuration sets `failZero` (`:476`), so an empty suite fails in all sixteen, not only the one usually run. And the empty-suite check itself can fail (`:337`).

That check passes a configuration whose every suite has sources, and rejects: a suite with no sources (the exact failure it was written for), a label naming no suite of its own, a literal glob it cannot verify, a tree with no tier-2 sources, and a missing runner configuration. It passes this repository (the positive control).

<a id="ut-tst-021"></a>
## UT-TST-021 — `--disable-extensions` and an isolated git everywhere

**Where:** `tools/runners.test.mjs:160` · **Covers:** REQ-TST-021

Every imported configuration passes `--disable-extensions` and `--force-disable-user-env` (without it VS Code laid the developer's login-shell environment over the runner's: IT-TST-021 failed on the developer's `SSH_AUTH_SOCK`), and none requires a third-party extension because the extension is self-contained. Every configuration also gives the extension's git its own copy of `tests/fixtures/gitconfig` as `GIT_CONFIG_GLOBAL` (`.vscode-test/gitenv/<label>/gitconfig`, equal to the fixture), `GIT_CONFIG_NOSYSTEM=1`, `XDG_CONFIG_HOME` under the same folder, every maintenance scheduler answered by `true` and an empty `SSH_AUTH_SOCK`, empty `SSH_ASKPASS` and `GIT_ASKPASS` with `SSH_ASKPASS_REQUIRE=never` (isoconf, testiso, `tools/test-env.mjs`), takes no editor from the caller's shell, and the fixture sets nothing in `[pull]`, `[rebase]` or `[merge]`. `isolatedEnv` rewrites a copy a run changed back to the fixture. The behaviour it stands for: IT-SYN-011 without its old per-test `pull.rebase` / `rebase.autoStash` overrides failed 5 of 5 on a developer machine with no isolation and passes 5 of 5 with it.

<a id="ut-tst-022"></a>
## UT-TST-022 — assert against git, not against ourselves (documentation half only)

**Where:** `tools/runners.test.mjs:397` · **Covers:** REQ-TST-022 (its Tests line also names the mutation-testing check `CI-TST-022`, which no block carries)

Only the documentation half exists: `DEVELOPING.md` states the rule with the reason (a test must verify the outcome by invoking git, and the example failure is code that "never ran git at all") and names the commands a tier-2 test should verify with (`rev-parse`, `status --porcelain=v2 -z`, `cat-file`, `for-each-ref`). The block's comment says it deliberately claims no coverage. The specification's acceptance (a deliberately broken implementation that updates its model without running git fails the suite, via mutation testing) is not what this checks.

<a id="ut-tst-023"></a>
## UT-TST-023 — deterministic waiting

**Where:** `tools/runners.test.mjs:238` · **Covers:** REQ-TST-023

The no-sleep rule rejects a fixed `setTimeout` sleep and a polling interval, allows yielding to the event loop, and the contributing guide documents the rule as forbidden. That the real suite is clean is the gate's job: `npm run check:tiers` runs the rule over every tier with no timeout and exits 1 on a sleep, before `npm test` in `npm run check`; the test asserts that wiring. Parsing the suite inside the test was CPU work whose wall time followed the machine's load, and it timed out three times.

<a id="ut-tst-024"></a>
## UT-TST-024 — the known runner limitation is documented

**Where:** `tools/runners.test.mjs:380` · **Covers:** REQ-TST-024

`DEVELOPING.md` must say CLI tests cannot run alongside another instance of the same VS Code channel, and must prescribe the workaround.

<a id="ut-tst-025"></a>
## UT-TST-025 — the traceability gate fails, scoped to finished packages

**Where:** `tools/coverage.test.mjs:148` · **Covers:** REQ-TST-025

Tests the pure rules in `tools/traceability-rules.mjs` with invented rows. A gap in a finished package counts and one in an unbuilt package does not; a requirement that names no test is left to REQ-TST-002; a gap the baseline does not list fails; a baselined gap passes so the debt is visible rather than red; a baseline entry that no longer has a gap fails, so the list can only shrink.

```mermaid
flowchart TD
  G["Requirement row with a test id and no claiming source"] --> D{"Package done?"}
  D -->|"no"| REP["Reported separately, no failure"]
  D -->|"yes"| B{"In tests/uncovered.baseline?"}
  B -->|"no"| F["Fail"]
  B -->|"yes"| P["Pass, debt visible"]
  S["Baseline entry with no gap"] --> F2["Fail: list can only shrink"]
```

<a id="ut-tst-026"></a>
## UT-TST-026 — coverage is measured over functional code

**Where:** `tools/coverage.test.mjs:32`, `tools/coverage.test.mjs:93` · **Covers:** REQ-TST-026

Tests `tools/coverage.mjs` against invented summaries. It splits the domain layer from the adapters, reports the whole-product figure and not just the layer the floor applies to, ignores istanbul's own total row, holds the floor (90 lines, 85 branches) against the domain layer only, and does not fail an adapter for being unreachable by tier 1. An empty denominator counts as 100 rather than NaN, but the second block shows that is a broken measurement: it fails when the domain layer contributed no lines or only a fraction of its files, counts files by layer, and holds against this repository's own `coverage/coverage-summary.json` when one exists.

<a id="ut-tst-027"></a>
## UT-TST-027 — the tier-3 runner still forces workspace trust

**Where:** `tools/runners.test.mjs:732` · **Covers:** REQ-TST-027

A canary. It reads the file where `vscode-extension-tester` builds its launch arguments, and asserts the file is the right one, that it still hardcodes `--disable-workspace-trust`, and that no caller option reaches that argument list: a config field for arguments may stand only in the `runner` section, which `extest` does not read, and no code of the tester reads that field or that section. The controls: a field `launchArgs` planted in the `run` section, also as `readonly`, quoted, nested or in a `Pick`, and a planted `runner` field that the code reads, are both found. The day the runner stops forcing trust these fail, which is the signal to write the real REQ-ARC-041 test. It does not claim coverage of REQ-ARC-041. The driver lives in `tools/dev-env` (`npm run install:dev`), so on a checkout without it the block skips itself with that reason instead of failing; CI's tier-3 job runs this file after installing the driver, which UT-CI-008 asserts.

<a id="it-tst-020"></a>
## IT-TST-020 — the untrusted configuration

**Where:** `tests/integration/untrusted/untrusted.test.ts:34` · **Covers:** REQ-TST-027

The tier-2 canary. It asserts the host is trusted anyway (`@vscode/test-electron` appends `--disable-workspace-trust`), naming that as the limitation, and exercises the second single-folder workspace shape: the extension activates and discovers it. It carries no coverage claim for REQ-ARC-041.

<a id="ut-git-053"></a>
## UT-GIT-053 — no tier-2 assertion takes an object name to be SHA-1 only

**Where:** `tools/runners.test.mjs:885` · **Covers:** REQ-GIT-053

Reads every file of the tier-2 suite (`tests/integration/`) and fails on a line with the 40-digit pattern `[0-9a-f]{40}` that does not also take the 64-digit length (`{64}`, or `{24}` as an extension of 40). Added after `sha256Reftable` failed the 0.11.6 release on three such controls (an IT-SYN-022 case, IT-CNF-052's two kept-entry checks), whose stash entries had 64-digit names.

<a id="ut-tst-030"></a>
## UT-TST-030 — the tier-3 gate can fail

**Where:** `tools/runners.test.mjs:590`, `tools/runners.test.mjs:675` (the second block asserts the real flow table and baseline) · **Covers:** REQ-TST-030 (by `@covers`; REQ-TST-030's Tests line names `E2E-TST-030` and `UT-TST-030`)

Two tests cover the runner's options: `uiCodeVersion` takes `--vscode <version>` (or `--vscode=<version>`) over the floor, and refuses a bare `--vscode`; `uiSuites` keeps every suite without `--suite`, picks the named ones by path from the root, file name or absolute path, returns the names that match nothing, refuses a bare `--suite`, and the runner calls it on `process.argv`. `uiWindowSteps` gives a window `setup-and-run` (this tree packaged) without `--vsix`, and with `--vsix <file>` `get-vscode`, `get-chromedriver`, `install-vsix` of that file and `run-tests` with the same suites and settings, `-c` in each; the runner reads `--vsix`, refuses a file that does not exist and prints the build's version from its `extension/package.json`. Before `--vsix` these three cases failed (no `uiWindowSteps`). A block added for tests `runWindows`: after a window that fails, the next ones still run, each gets a line, and only the failed one is named; a window ended by a signal or one that could not start counts as failed, with its reason. The rest tests `checkUiFlows`. A done surface whose suite was never written fails the build; a done surface with its suite passes; a surface not built yet is not asked for a suite; a baselined flow passes; a baseline entry whose suite now exists fails (the list only shrinks); a baseline entry naming an unlisted flow fails; a flow table naming a package the delivery record lacks fails. The second block checks the real table: all seven required flows are listed, each maps to a real package, at least one suite exists, and the real baseline has nothing to complain about. `uiWindowSteps` installs extra extensions (`extras`) after this one and before the suites, with or without `--vsix`, and the runner passes it the fixture grammar it packages from `tests/ui/fixtures/grammar-extension` (E2E-DIF-106).

<a id="e2e-tst-030"></a>
## E2E-TST-030 — opening both tool windows

**Where:** `tests/ui/tool-windows.test.js:72` · **Covers:** REQ-TST-030

The first tier-3 suite, driving the real rendered chrome through `vscode-extension-tester`. It reads the expected containers and views out of `package.json` (leaving out a view with `when: false`) and asserts: exactly the three tool windows the requirements name are contributed in their homes; the Commit tool window renders every manifest view with History below the commit view; the Git tool window is a panel tab (not an activity-bar control), renders its views in manifest order left to right, gives Repositories the smaller share, and lays them out as columns. A related block in the same file, `E2E-TW-020`, covers the pair opening and closing together. The activity-bar control's own title is checked before any view is read, because a prefix match can resolve to another extension's container.

<a id="ut-tst-033"></a>
## UT-TST-033 — headless Linux

**Where:** `tools/ci.test.mjs:83`, `tools/offscreen.test.mjs:29` (two blocks with this ID) · **Covers:** REQ-TST-033 (its Tests line also names `CI-TST-033`, which no block carries)

Parses `ci.yml` as YAML and asserts the tier-3 job's run steps contain `xvfb-run -a`, and so do the tier-2 job's, so the VS Code windows have a display on a headless Linux runner.

The second block (relscreen): `offscreenPlan` wraps a Linux shell in `tools/offscreen.sh` unless it is already inside one (`GONGJUBAO_OFFSCREEN=1`) or on CI, so a desktop shell (`DISPLAY=:0`, `WAYLAND_DISPLAY`) is wrapped, and macOS runs as it is. And `runStep`, the release's step runner, stops a command that printed *Found existing install* and then nothing for the stall time (1 s in the test), while the same silence before VS Code started is not a stall (the control). A process that the step started in a process group of its own, as ChromeDriver starts VS Code, is stopped too and is gone when `runStep` returns. Red on the step runner that signalled only the step's group: the process was still running. A process that ignores SIGTERM, holds the step's output and prints after the first stop (so the stall guard stops the step two times) is killed after 10 s, and the step ends. Red on the runner that waited in `close`: the step did not end; red with the list of stopped processes made again at each stop: the same. A second process ignores SIGTERM, does not hold the output and has 512 MB of memory, so it ends later than the output. `runStep` returns only when both have ended. Red on the runner that did not wait after SIGKILL. A process has ended when its PID is gone or is a zombie with no other thread: such a zombie holds nothing and waits only for its parent, but `process.kill(pid, 0)` still finds it. Without `/proc` (off Linux) the two cases that look for ended processes are skipped with a reason. `signalStarted` signals a PID only while its start time (`/proc/<pid>/stat` field 22) is the one recorded. Red without that check.

<a id="ut-tst-040"></a>
## UT-TST-040 — fixtures are built, not committed

**Where:** `tools/testing.test.mjs:77` (the same block as `UT-TST-041`) · **Covers:** REQ-TST-040

Source assertions over the fixture builder: repositories are created in `os.tmpdir()` via `mkdtemp` and removed at teardown (`rmSync`, `dispose()`). The third case, "commits no prebuilt `.git` directory", only checks that `.gitignore` is non-empty and the catalogue has entries; it cannot fail on a committed `.git` directory. The REQ-TST-041 half of the block is described under `UT-TST-041`.

<a id="ut-tst-041"></a>
## UT-TST-041 — fixtures are built identically everywhere (the pinned inputs)

**Where:** `tools/testing.test.mjs:77` (the same block as `UT-TST-040`) · **Covers:** REQ-TST-041

Asserts the inputs that make fixture commit hashes identical on every machine: author and committer name, email and date are set and both dates equal `FIXED_DATE`; the developer's own git configuration is shut out (`GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` are `/dev/null`); and the pinned `-c` configuration carries `core.autocrlf=false`, `core.fileMode=false`, `commit.gpgsign=false` and `init.defaultBranch=main`. A related case in `UT-TST-042` pins fixture timestamps to `FIXED_DATE`. The hash comparison itself (`IT-TST-041`) and the cross-platform matrix (`CI-TST-041`) are not implemented; see the planned tests.

<a id="ut-tst-042"></a>
## UT-TST-042 — the fixture catalogue is complete

**Where:** `tools/testing.test.mjs:32`; id also in a comment at `tools/fixtures/catalogue.mjs:483` · **Covers:** REQ-TST-042

Reads the fixture table from the specification (28 fixtures, including shared-stem rows) and asserts a builder exists for each and no builder exists that the specification does not name, that the reference repositories have the specified sizes, that timestamps are pinned to `FIXED_DATE`, and that expensive fixtures are flagged so an ordinary run does not build 250 000 commits.

<a id="ut-tst-050"></a>
## UT-TST-050 — every injected fault is clear and its aftermath documented

**Where:** `tools/testing.test.mjs:124` · **Covers:** REQ-TST-050 (its Tests line also names the tier-2 `IT-TST-050`, not implemented)

Drives the real `GitExecutor` with a fake process that fails in one of six ways (`FAULTS`: `nonZeroExit`, `killedProcess`, `truncatedStdout`, `indexLockHeld`, `diskFull`, `hungProcess`) and asserts each is reported as git states it, never as success. Each fault must document what it simulates and what it leaves behind. A non-zero exit carries git's message and code 128; a killed process is not reported as a clean exit; a truncated record stays pending in the NUL splitter and surfaces as truncated; an `index.lock` and a full disk surface git's own wording; a hung process ends only when cancelled. It runs at tier 1, so the faults are simulated, not produced in a real repository.

<a id="ut-tst-051"></a>
## UT-TST-051 — serialisation is what avoids lock contention

**Where:** `tools/testing.test.mjs:196` · **Covers:** REQ-TST-051 (its Tests line also names `IT-GIT-024`, not implemented)

With a fake process that counts how many run at once: three mutating commands issued together (two `add`, one `commit`) never overlap (peak concurrency 1), so the second never meets the first's lock; three read-only commands (`status`, `log`, `diff`) do overlap (peak above 1), since reads take no index lock.

<a id="ut-tst-053"></a>
## UT-TST-053 — the generator builds what the specification describes

**Where:** `tools/testprojects.test.mjs:35` and `tools/testprojects.test.mjs:109` (the enclosed project block) · **Covers:** REQ-TST-053 (the requirement's own `tests` field is "—")

Holds the manual test-project catalogue to §29.3: three project names, the stated counts read out of the specification, the reporter's ref patterns, the chosen clone source, a braided history with all three branch shapes, a swarm repository with merges and tags, bounded files at HEAD. The enclosed project has more directories than the walk ceiling that once hid nested repositories, inner repositories two levels down and spread out, and a single-commit host tree. It does not check the three workspaces a person drives by hand.

<a id="ut-tst-054"></a>
## UT-TST-054 — the reachable-commands gate

**Where:** `tools/reachable.test.mjs:38`, `:65`, `:83`, `:103` · **Covers:** REQ-TST-054

Four blocks over `tools/reachable.mjs`. Reachable: a command in any menu counts and the surfaces are recorded; the palette counts; a command in no menu is ignored; a submenu entry is not a command. Exercised: a command named anywhere in a test counts, and a longer id that only starts the same way does not. Gate: unchanged set passes; a shrunk set passes and reports what became exercised; a command added to a menu without a test fails. Against the repository: more than 140 commands contributed, more than 90 reachable, fewer reachable than contributed; the baseline file is committed and names the requirement; the gate excludes its own test file; and the gate is part of `npm run check`.

```mermaid
flowchart LR
  M["package.json menus and palette"] --> R["Reachable commands"]
  T["tools/*.test.mjs and tests/**"] --> E["Names of exercised commands"]
  R --> U["Unexercised set"]
  E --> U
  U --> C{"Compare with tests/unexercised.baseline"}
  C -->|"grew"| F["Fail"]
  C -->|"same or shrank"| P["Pass, print newly exercised"]
```

<a id="ci-tst-054"></a>
## CI-TST-054 — the reachable gate in `npm run check`

**Where:** `tools/check-reachable.mjs` (gate); id appears nowhere in code · **Covers:** REQ-TST-054

Not a test block. `npm run check:reachable` prints "reachable commands: N of M contributed; K named by no test" and exits non-zero when the unexercised set grew compared with `tests/unexercised.baseline`. `--update` records a reduction. The baseline has been empty since 94e6214, so a contributed command no test names now fails outright. A command counts as exercised when its id appears in a test file, which is weaker than the requirement's "invokes it and asserts an observable effect".

<a id="it-tst-055"></a>
## IT-TST-055 — a stress pass over 91 573 directories

**Where:** `tests/integration/stress/pass.test.ts:54` · **Covers:** REQ-PERF-013, REQ-TST-055 (traceability lists IT-TST-055 under both; the file's `@covers` says REQ-TST-055)

Its own runner label and workspace: 91 573 directories, 61 repositories, plus 200 incompressible 2 MB blobs across ten commits so git calls are slow. Nothing mutates the workspace. Cases: the workspace has its stated size, and carries the binary; discovery at scale does not block the host and reports what it left out; every surface answers while all are driven at once; the main thread keeps turning while the log pages; a blame of a 2 MB binary answers during the rest; a file's history shows while every repository refreshes; no git process is left behind. Measurements are printed as well as asserted and the assertions are loose where the requirement is loose.

<a id="ci-tst-056"></a>
## CI-TST-056 — both variants run in tier 2

**Where:** `tools/run-proposed-tests.mjs` (runner), `package.json` scripts `test:proposed`, `test:variants` · **Covers:** REQ-TST-056

Not a test block. The runner writes the proposed manifest, runs `vscode-test --label proposed`, restores the manifest in a `finally`, fails if the committed bytes differ afterwards, and exits with the runner's own code. The `proposed` label in `.vscode-test.mjs:178-181` adds `--enable-proposed-api wireless-cable.gongjubao` to the shared launch arguments.

## Continuous integration

<a id="ut-ci-001"></a>
## UT-CI-001 — the platform matrix

**Where:** `tools/ci.test.mjs:53` · **Covers:** REQ-CI-001 (its Tests line also names `CI-TST-001`, which no block carries)

Parses `ci.yml` as YAML. Tier 1 runs on Linux, macOS and Windows; tier 2 runs on all three; tier 3 runs on Linux only; and the unit and integration matrices plus the UI job add up to at least the nine checks the acceptance describes.

<a id="ut-ci-002"></a>
## UT-CI-002 — the VS Code version matrix

**Where:** `tools/ci.test.mjs:94` · **Covers:** REQ-CI-002 (its Tests line also names `CI-TST-002`, which no block carries)

The tier-2 matrix covers stable, insiders and the `engines.vscode` floor; insiders is marked as a signal (`experimental`, consumed by the job's `continue-on-error`) and no other configuration may continue on error.

<a id="ut-ci-003"></a>
## UT-CI-003 — the git version matrix

**Where:** `tools/ci.test.mjs:119` · **Covers:** REQ-CI-003 (its Tests line also names `CI-TST-003` and `IT-GIT-030`, which no block carries)

Tier 2 also runs against an `oldest` git; the oldest version is pinned in the workflow environment (`OLDEST_GIT`), the README states that floor, and the README names the flags whose version floors are the reason (`--pathspec-from-file`, `--ignore-revs-file`, `--update-refs`). No argv of `checkout`, `reset`, `blame` or `remote rename|remove` in `src` carries `--end-of-options`: git 2.25 to 2.29 read it as an operand there (measured; every replay plan stopped at its first checkout, exit 128), so those builders put their operands straight after the options and `notOptions` refuses one that begins with `-`; the builders' argv is asserted (`checkoutArgs` and `blameArgs` too, which build with `push`), a leading dash included, as are the bare `--` after every checkout and reset revision (GI B1 and N1 of piv) and the step titles of those forms, a partial plan's restore steps (`checkout <commit> -- <paths>`, `reset --no-quiet <commit> --`, `clean -f -q`) titled apart from the plan's own. `REQ-TST-003` also names `CI-TST-003`, an ID collision: its subject, the coverage floor, is enforced by `check:coverage` and `npm test`, and no test block carries that ID.

<a id="ut-ci-004"></a>
## UT-CI-004 — the quality gates

**Where:** `tools/ci.test.mjs:198` · **Covers:** REQ-CI-004 (its Tests line also names `CI-TST-004`, which no block carries)

The `gates` job runs typecheck, architecture, manifest, tiers, traceability and package; all three tiers are gated; every label the tier-2 matrix requests is defined in `.vscode-test.mjs` (a regression where a VS Code version was passed as a label killed every stable tier-2 job); and `npm test` includes `--coverage`.

<a id="ut-ci-005"></a>
## UT-CI-005 — release is tag-driven, one artifact

**Where:** `tools/ci.test.mjs:285` · **Covers:** REQ-CI-005 (its Tests line also names `CI-PKG-005`, which no block carries); the nested baseline-workflow block is tagged `@covers REQ-CI-006`

Every job of the three workflows that has no `needs:` carries `if: github.repository == 'wireless-cable/gongjubao'`, so no job runs in another repository. Release workflow: starts only on a pushed `v*` tag, and the CI workflow only when dispatched (in the public tree, which holds only the release workflow, the cases that read `ci.yml` or `perf-baseline.yml` skip); builds GongJuBao and the companion together, validates both (the companion against its own snapshot) and installs both; checks the tag against the version, writes `SHA256SUMS` and attests every attached file (`actions/attest-build-provenance`, `subject-path: in/dist/*`); the workflow default is `contents: read`, only `release` writes and mints an OIDC token (for the attestations), `build` and `validate` have no permissions of their own, and `build` runs only in `wireless-cable/gongjubao`; `gh release create` attaches every file of `in/dist/`; builds each `.vsix` exactly once (one `vsce package` step, two packagings); `validate` and `release` download the artifact rather than rebuilding it, and each checks it with `sha256sum -c SHA256SUMS` ("checksum mismatch"). A nested block checks the performance baseline workflow: same runner and Node as the gate that reads it, dispatch-only, read-only permissions, commits and pushes nothing. A case asserts the workflow has only the `build`, `validate` and `release` jobs and runs no `vsce publish` or `ovsx`. And every non-local `uses:` in the three workflows is `owner/repo@<40-hex commit>` followed by a `# vN.N.N` comment in the file text, and `.github/dependabot.yml` does not exist (GitHub runs only the release workflow); the case fails with one action left on a mutable tag.

Two blocks for relspeed: `tierTwoSteps(CI_LABELS)` names every CI label once, runs `default`, `insiders`, `minimum` and `sha256Reftable` as `node tools/test-halves.mjs <label>`, the others as `npx vscode-test --label <label>`, keeps `insiders` not gating and `minimum` gating, and never puts an experimental label in a step with a gating one. `releaseRecord` records a run only when it built, validated and installed both files, every gate passed and no step was left out, with the version and every step's result; `PUBLISH_REFUSED`, what `--publish` prints before it exits 1, names `.github/workflows/release.yml` and the pushed `v<version>` tag. Three more for the run that goes on after a failure: `failingTests` reads the failing IDs out of mocha (a half's prefixed lines too) and vitest, once each, and none out of passing lines or a title without an ID; a nested mocha case's ID is read from the title lines after the numbered one (the 0.11.6 release's tier 3 said "no test ID in its output" for E2E-RVW-021, 022 and 024), and not from the error under the title; only the block after a half's own `N failing` is read, each half's lines on their own (the release on b35bd461 also named IT-LOG-121, the describe after IT-PERF-013's progress line `1) spreads a burst…`); `releaseSummary` lists failed steps with their tests, then the non-gating ones, then those left out, and says whether a gate failed; `stepFilter` runs everything with no option, the matching steps with `--only`, the first match and all after it with `--from`, and refuses either without a value. One for the update case: `previousTag` picks the newest `v<x.y.z>` below the version (at a released version, the one before it; none below the oldest; other tags ignored), and `updateStep` runs `tests/ui/worktrees-update.test.js` on that release's `.vsix` with `--part update` and this run's package as `E2E_UPDATE_VSIX`.

The previous release for E2E-TW-031 (`tools/previous-release.mjs`, gh stubbed): in a temporary root whose package.json is at 1.0.2 and names `wireless-cable/gongjubao`, `previousRelease` takes `v1.0.1` from that repository's release list (`v1.0.2`, `v1.0.1`, `v0.11.23`), with its file in `<test cache>/releases/`; `fetchPrevious` downloads it there; both gh calls carry `-R wireless-cable/gongjubao`. With gh failing, the cached `.vsix` is the previous release, and with an empty cache there is none. Red on 7b0a8d11: `previousRelease` read the clone's own git tags (`git tag --list v*` failed in the temporary root, and in the private clone gave `v0.11.23`, with `gh release download` in that clone's repository).

<a id="ut-ci-008"></a>
## UT-CI-008 — reproducible dependency install

**Where:** `tools/ci.test.mjs:247` · **Covers:** REQ-CI-008 (its Tests line also names `CI-TST-008`, which no block carries)

Every workflow job that uses npm runs `npm ci` and none runs `npm install`; `package-lock.json` exists and is not git-ignored. And (L3/L4) `vscode-extension-tester` and the two Stryker packages are absent from the root manifest and present in `tools/dev-env/package.json`, whose lockfile is committed; `install:dev` is `npm --prefix tools/dev-env ci`; the tier-3 job runs it between `npm ci` and `npm run test:ui`, the gates job runs it, and the unit and integration jobs do not.


<a id="ci-perf-006"></a>
## CI-PERF-006 — a regression past the allowance fails the build

**Where:** `tools/perf.test.mjs:289` · **Covers:** REQ-CI-006

Tests the comparison in `tools/perf-gate.mjs`: a measurement inside the allowance passes and one past it fails; a benchmark the baseline does not name fails (a new one cannot watch nothing); a baseline entry nothing measured fails (a rename cannot lose one); an artificially slowed graph layout fails (the requirement's own acceptance), the fast and fivefold layouts timed alternately, sample by sample, so a change of load between them cannot hide the regression; the committed baseline names every benchmark at the stated workload; and the generated history has lanes that open and close. Since M1 the gate also measures the path resolver and the Changes mapping, and since P2 the status parser, the commit index, the visible window and the line alignment; the baseline must name a workload for every benchmark it holds; the slowed-layout acceptance compares the layout alone, so jitter on a millisecond-sized benchmark cannot be a second regression it did not cause.

<a id="ci-tst-007"></a>
## CI-TST-007 — mutation testing on the three modules that must not be quietly wrong

**Where:** `tools/ci.test.mjs:725` · **Covers:** REQ-CI-007

Asserts `stryker.config.json` mutates the rewrite-safety guard, the patch builder and the graph layout; that the build breaks below the documented minimum; that mutation testing is a job in the workflow, that `check:mutation` runs Stryker's binary from `tools/dev-env` and that the gates job installs that environment first; and that its mutants run against the tests reaching those three modules.

## Packaging and distribution

<a id="ut-pkg-001"></a>
## UT-PKG-001 — the manifest declares what the Marketplace needs

**Where:** `tools/ci.test.mjs:614` (one block, titled for `UT-PKG-001`, `UT-PKG-002` and `UT-PKG-004`; this entry covers its first five cases, `:257-280`) · **Covers:** REQ-PKG-001 (its Tests line also names `CI-PKG-001`, which no block carries)

Manifest checks on the real `package.json`: fifteen required fields are defined (name, displayName, description, version, publisher, main, categories, icon, repository, license, keywords, activationEvents, contributes, capabilities, extensionKind); `engines.vscode` is a caret version; the version is valid semver and the publisher matches the required pattern; the SCM Providers category is present; at most thirty keywords. The gate that runs `vsce` is `tools/check-package.mjs`.

<a id="ut-pkg-002"></a>
## UT-PKG-002 — no SVG assets

**Where:** `tools/ci.test.mjs:614` (the `UT-PKG-001 / UT-PKG-002 / UT-PKG-004` block) · **Covers:** REQ-PKG-002 (its Tests line also names `CI-PKG-002`, which no block carries)

The icon is a PNG (checked by its signature bytes, and at least 128 pixels each way), and neither `README.md` nor `CHANGELOG.md` references an SVG.

<a id="ut-pkg-004"></a>
## UT-PKG-004 — LICENSE, README and CHANGELOG ship

**Where:** `tools/ci.test.mjs:614`, `:323` (inside the `UT-PKG-001` block) · **Covers:** REQ-PKG-004 (its Tests line also names `CI-PKG-004`, which no block carries)

The file-list snapshot (`tests/vsix-files.snapshot`) contains LICENSE, README and CHANGELOG, the bundle (`out/extension.js`) and the icon, and nothing from `src/` or `tools/`.

The notices writer (`tools/notices.mjs`) adds the licence of every third-party file the build copies instead of bundles: with `onig.wasm` in the output folder, `THIRD-PARTY-NOTICES.txt` holds `tools/notices/oniguruma.txt` (Oniguruma 6.9.8, BSD-2-Clause) and `tools/notices/emscripten.txt` (the Emscripten 3.1.45 runtime and musl libc, MIT); without it, the notices do not name Oniguruma. Both notice files name the vscode-oniguruma version they were read from, and the case fails when `package-lock.json` holds another version. `tools/build.mjs` makes exactly one `copyFileSync` call, the loop over `COPIED`, so no copy can skip its notice.

<a id="ut-pkg-005"></a>
## UT-PKG-005 — no star activation

**Where:** `tools/ci.test.mjs:705` · **Covers:** REQ-PKG-005, REQ-ARC-040 (REQ-PKG-005's Tests line also names `CI-PKG-005`, which no block carries)

The manifest declares no `"*"` activation event, the `gates` job packages through `npm run check:package`, and no workflow passes `--allow-star-activation`. This is the only unit-level assertion for REQ-ARC-040 (lazy activation); the host-level `IT-ARC-040` is not implemented.


<a id="ut-pkg-003"></a>
## UT-PKG-003 — the engines floor is a version that is actually tested

**Where:** `tools/runners.test.mjs:221` · **Covers:** REQ-PKG-003

The `minimum` runner label's version equals the minimum implied by `engines.vscode`. And the type packages describe that floor: `@types/vscode` is `~` the engine's major.minor, and `@types/node`'s major is `engines.node`'s, so an API newer than the floor does not typecheck (with `@types/node` 26, `URLPattern`, a Node 24 global, typechecked against a Node 22 floor).

<a id="ut-pkg-010"></a>
## UT-PKG-010 — one bundle per target, and nothing else in the package

**Where:** `tools/perf.test.mjs:196` · **Covers:** REQ-PERF-009

Each build target bundles into a single entry file, the package contains no source, dependencies or test output, and it ships the bundles rather than a directory of modules, `out/onig.wasm` among them since H2. A bundle carries everything it requires: a `require` left in it for anything but `vscode` or a Node builtin, or any call with a relative path (how a minified bundle spells esbuild's require alias), is a module the installed extension does not have. The control is `jsonc-parser` bundled from its UMD build, which leaves `./impl/format` — the bug that kept 66630a5 from activating — caught both plain and minified; from its ESM build nothing is left. `npm run check:package` applies the same rule to the bundles it has just built.

<a id="ci-pkg-010"></a>
## CI-PKG-010 — packaging builds what it packages

**Where:** `tools/distribution.test.mjs:148` · **Covers:** REQ-PKG-010 (also traced from REQ-PERF-009)

`vscode:prepublish` is the bundling hook `vsce` runs; type-checking is separate because esbuild does not type-check; minification happens for production only.

<a id="ci-pkg-011"></a>
## CI-PKG-011 — the file list is approved

**Where:** `tools/distribution.test.mjs:180` · **Covers:** REQ-PKG-011

`.vscodeignore` excludes everything the requirement names; the built archive is asserted against the snapshot, not only the working tree; the snapshot lives in the repository so drift is a diff.

<a id="ut-pkg-012"></a>
## UT-PKG-012 — nothing depends on a function keeping its name

**Where:** `tools/distribution.test.mjs:113` · **Covers:** REQ-PKG-012

The TypeScript checker, over `src/` as `tsconfig.json` defines it, lists every `.name` read whose object is a function or a constructor: its type has a call or construct signature, or is `Function` itself, which is how `x.constructor` is typed. Minification renames functions, so such a read behaves differently once packaged. Every read must be on the allow-list in the test file (`FUNCTION_NAME_READS`, by file and expression, with the reason), and that list is empty: `src/` reads none. The scan is by type, not by spelling, because `.name` on a repository or a file entry is everywhere. The control plants a scratch copy of `src/planted.ts` in memory with `handler.name`, `Thing.name`, `new Thing().constructor.name` and an arrow function's `.name`. All four are found and an object's `.name` is not; unlisted they fail, and once the allow-list records them they pass. The program holding `src/extension.ts` is checked first, so the scan is known to cover the real source.

<a id="ci-pkg-013"></a>
## CI-PKG-013 — one VSIX, because there are no native modules

**Where:** `tools/distribution.test.mjs:214` · **Covers:** REQ-PKG-013

The manifest has no runtime dependencies and the release fails if more than one GongJuBao VSIX is produced.

<a id="ci-pkg-019"></a>
## CI-PKG-019 — no publish job: the release is built, validated and attached on every tag

**Where:** `tools/distribution.test.mjs:233` · **Covers:** REQ-PKG-019

The workflow has no `publish` job and holds no `vsce publish`, `ovsx` or `PUBLISH_TO_REGISTRIES`; `build` runs only in `wireless-cable/gongjubao`, and `validate` and `release` have no `if`, so build, validate and attach run on every tag; validation runs on the artifact that was built, not a rebuild.

<a id="ci-pkg-020"></a>
## CI-PKG-020 — no Marketplace credential in the workflow

**Where:** `tools/distribution.test.mjs:256` · **Covers:** REQ-PKG-020

No Marketplace personal access token anywhere in the workflow, and no `azure/login`. Only `release` gets `id-token: write`, for the build provenance attestations.

<a id="ci-pkg-021"></a>
## CI-PKG-021 — Open VSX is not published from this workflow

**Where:** `tools/distribution.test.mjs:275` · **Covers:** REQ-PKG-021

The workflow has no publish job, runs no `ovsx` and holds no `OVSX_PAT`.

<a id="ci-pkg-022"></a>
## CI-PKG-022 — the VSIX is attached to the release

**Where:** `tools/distribution.test.mjs:284` · **Covers:** REQ-PKG-022

The release job needs only `build` and `validate`, there is no publish job, and `gh release create` uploads the files themselves (`in/dist/*`).

<a id="ci-pkg-023"></a>
## CI-PKG-023 — the documented install command is the one CI runs

**Where:** `tools/distribution.test.mjs:298` · **Covers:** REQ-PKG-023

The README contains the three `code --install-extension gongjubao-<version>.vsix` forms (plain, `--force`, `--profile Work`) verbatim, and the GUI path "Install from VSIX…". The release `validate` job runs `tools/check-install.mjs`, and the activation probe loads the installed copy (it contains `wireless-cable\.gongjubao-` and calls `extension.activate()`), so the check cannot pass by pointing at the working tree.

<a id="ut-pkg-023"></a>
## UT-PKG-023 — the README install command matches the CI command (comment only)

**Where:** named in `tools/check-install.mjs:24` and `:39` · **Covers:** REQ-PKG-023 (not traced under this id)

No block carries this id. `INSTALL_COMMAND` in `check-install.mjs` is "the part the README must match, and `UT-PKG-023`" is cited as the test; the matching assertion is the CI-PKG-023 block above.

<a id="ut-pkg-024"></a>
## UT-PKG-024 — the Dev Container snippet is present and valid

**Where:** `tools/distribution.test.mjs:327` · **Covers:** REQ-PKG-024

The README carries a snippet that parses as JSON and names this extension, using the identifier the manifest produces.

<a id="ci-pkg-025"></a>
## CI-PKG-025 — each release is a normal release, whatever its number

**Where:** `tools/distribution.test.mjs:343` · **Covers:** REQ-PKG-025

No step of `release.yml` and nothing in `tools/release-local.mjs` marks a package or a GitHub release as a pre-release.

<a id="ci-pkg-026"></a>
## CI-PKG-026 — no proposed-API key survives to the package

**Where:** `tools/distribution.test.mjs:354` · **Covers:** REQ-PKG-026

`enabledApiProposals` is absent from the manifest and is asserted against the packaged manifest too.

<a id="ut-pkg-027"></a>
## UT-PKG-027 — the Commit container icon

**Where:** `tools/distribution.test.mjs:476` · **Covers:** REQ-PKG-027

The container icon points at an asset of this extension rather than a borrowed codicon, the asset ships, and it is tintable so it follows theme and active state.

<a id="ut-pkg-028"></a>
## UT-PKG-028 — the artifact carries no proposed API

**Where:** `tools/variant.test.mjs:17` · **Covers:** REQ-PKG-028, REQ-PKG-026

`stableProblems` rejects a manifest declaring the proposal, and one contributing a proposed menu id — even with an empty item list, which VS Code still rejects — and the menu gate names it too; the committed manifest passes. The proposed-variant cases left with that variant. A second block in `tools/vsix.test.mjs:41` checks the reader the gate uses to take the manifest out of the archive (`tools/vsix.mjs`, which replaced `jszip` on 2026-10-11): on a zip assembled in the test it returns a deflated entry by exact name past an archive comment and a local extra field, returns a stored entry as it is, returns null for an absent name and for a prefix, throws on a buffer with no end record, on a central-directory offset that lands on a local header and on a compression method other than stored or deflated; and the gate imports it while `jszip` is in neither the gate nor `devDependencies`. The gate packages into a directory from `mkdtempSync(join(tmpdir(), …))`, never the shared `<tmpdir>/<label>-gate.vsix`: two gates side by side failed with `not a zip` (rootsweep).

<a id="ci-pkg-028"></a>
## CI-PKG-028 — the packaged manifest carries no proposed API

**Where:** `tools/check-package.mjs` (gate, run by `npm run check:package`) · **Covers:** REQ-PKG-028

Not a test block. One artifact is packaged since 2026-10-09 (REQ-DIF-076); the gate runs `vsce package` once and fails on any warning or on a failed package. It then reads `extension/package.json` out of the `.vsix` itself, not off disk, and applies `stableProblems` (`tools/variant.mjs`): the manifest must have no `enabledApiProposals` and contribute neither `diffEditor/gutter/hunk` nor `diffEditor/gutter/selection`. The rule alone is unit-tested by UT-PKG-028 (`tools/variant.test.mjs`); this is the end that runs `vsce`. The same run holds the file list to its other rules: the sorted `vsce ls` must equal `tests/vsix-files.snapshot` (a missing snapshot is a failure, and `--update` re-creates it deliberately), `README.md`, `LICENSE` and `CHANGELOG.md` must be in it, nothing under `src/`, `node_modules/`, `out/test/`, no `.map` and no `tsconfig*` may be, and the archive must stay under 5 MB (REQ-PERF-009).

<a id="it-pkg-030"></a>
## IT-PKG-030 — the walkthrough

**Where:** `tests/integration/default/packaging.test.ts:34` · **Covers:** REQ-PKG-030

Inside a running host: the walkthrough is contributed with the steps the requirements name, and every step has a completion event that can actually fire. Sibling blocks in the same file cover telemetry (REQ-TEL-001, 002, 005), which belong to another area.

## Performance

<a id="ut-perf-002"></a>
## UT-PERF-002 — the window is the viewport, not the history

**Where:** `tools/perf.test.mjs:67` · **Covers:** REQ-PERF-002

Tests the virtual-window arithmetic: 250 000 commits build the same number of rows as 500; the window grows with the viewport; windows around the scroll position; clamps to the end when the list shrinks; builds nothing for an empty list; never asks for a negative row; and is what the webview actually uses, not a second copy.

<a id="e2e-perf-002"></a>
## E2E-PERF-002 — the log renders a viewport, not a history

**Where:** `tests/ui/large/log-window.test.js:23` · **Covers:** REQ-ARC-034, REQ-PERF-002

Tier 3 on the 250 000-commit reference repository in its own window. It loads the full history through the real webview a page at a time (setting the page size in this run's own `large.code-workspace` under `TEST_RESOURCES`, written fresh by `tools/run-ui-tests.mjs`, which also removes a `.vscode` left in the shared repository) and asserts the log draws no more DOM nodes than with 500 commits. It catches a renderer that computed a window and then appended a row per commit.

<a id="ut-perf-006"></a>
## UT-PERF-006 — a filtered page comes out of the index

**Where:** `tools/log-index-page.test.mjs:19`, `tools/log-index.test.mjs:297` · **Covers:** REQ-PERF-006

Page: the window is taken from the resolved hash list; git is asked for exactly those commits with `--no-walk=unsorted`. Index: scanning the serialised index finds the same commits a full parse would, and is a superset before it is an answer (candidates still go through the real matcher). Case-insensitive search does not lower-case a copy of the body for an ASCII needle (enforced by making `toLowerCase` throw on a large string during the search), stays equal to a full parse over random messages with `İ`, `ß`, `ǅ` and the Kelvin sign, and parses everything once a needle is in more than 20 000 lines.

<a id="ut-perf-008"></a>
## UT-PERF-008 — the discovery walk yields

**Where:** `tools/repository.test.mjs:586` · **Covers:** REQ-PERF-008

With an injected clock and yield, `discoverYielding` hands the thread back when its time budget is spent (time, not directory count), and pausing does not change the answer.

<a id="ut-perf-010"></a>
## UT-PERF-010 — every cache has a bound, a policy and a clear

**Where:** `tools/perf.test.mjs:126` · **Covers:** REQ-PERF-010

The LRU cache holds no more than its bound, evicts least recently used (reads and overwrites count as use), reports a miss as undefined without disturbing order, empties on clear, refuses a non-bound, and the blame cache (unbounded key space) is bounded.

<a id="ut-perf-011"></a>
## UT-PERF-011 — when a commit-graph is offered

**Where:** `tools/commit-graph.test.mjs:22` · **Covers:** REQ-PERF-011

`commitGraphDecision`: offers once a page takes more than five seconds; stays quiet for a fast log; asks once per repository; never writes to an untrusted workspace whatever the setting says; says nothing when the repository already has one.

<a id="ut-perf-012"></a>
## UT-PERF-012 — the first screen is bounded, and parsed once

**Where:** `tools/history.test.mjs:600` · **Covers:** REQ-PERF-012

File history asks git for a bounded first page (500, plus one to tell "exactly 500" from "more"), and a chunked stream (chunk boundaries inside records, fields and on the separator) parses to exactly what one parse of the whole gives.

<a id="ut-perf-014"></a>
## UT-PERF-014 — a background invocation waits for the foreground to finish

**Where:** `tools/git-core.test.mjs:2273` · **Covers:** REQ-PERF-014

Reported from the field: log indexing (eight full-history walks at once) starved foreground work such as Annotate. The executor now holds a `background` git invocation until no foreground invocation is running. The test uses a fake child process, because the question is the order of spawns, which a real git would turn into a stopwatch. Three cases: a background command does not start while a foreground one runs (checked across two event-loop turns, so a one-tick delay would be caught) and starts when it closes; with nothing in the foreground it starts at once; and a second foreground command is not queued behind the waiting background one.

```mermaid
sequenceDiagram
  participant U as Foreground
  participant G as GitExecutor
  participant B as Background
  U->>G: run blame
  G-->>U: spawned at once
  B->>G: run log (background)
  Note over G: held, two turns later still not spawned
  U->>G: run blame (second)
  G-->>U: spawned at once
  G-->>U: first blame closes
  Note over G: no foreground left
  G-->>B: log spawned
```

<a id="it-perf-002"></a>
## IT-PERF-002 — the Log of large pages from one walk

**Where:** `tests/integration/large/budgets.test.ts:695` · **Covers:** REQ-PERF-002

On the `large` label, with the commit-graph moved aside for the case (the budget is stated without one) and the default page size: the second page is answered within 150 ms and a scroll to the end of all 250 000 commits finishes within 30 s. Measured 2026-10-11: second page 20–22 ms and scroll 4.8–5.0 s, against 1 315 ms a page and about 330 s for the scroll on the `--skip` route the same day.

<a id="it-perf-001"></a>
## IT-PERF-001 — first paint on large

**Where:** `tests/integration/large/budgets.test.ts:78` · **Covers:** REQ-PERF-001

On the `large` label (250 000 commits, 5 000 refs, 60 000 files) the first screen paints within 1 000 ms. The suite first asserts the repository is the size §22 describes, has the 5 000-line file, and has no commit-graph.

<a id="it-perf-003"></a>
## IT-PERF-003 — extension-host heap with the log fully scrolled

**Where:** `tests/integration/large/budgets.test.ts:128` · **Covers:** REQ-ARC-023, REQ-PERF-003

With all 250 000 commits loaded the extension host stays under 250 MB, read after a forced collection and printed (M6: 108.8 MB before, about 32 MB after).

<a id="it-perf-004"></a>
## IT-PERF-004 — activation on the medium reference repository

**Where:** `tests/integration/perf/budgets.test.ts:16` · **Covers:** REQ-PERF-004

On `medium` (20 000 commits) activation completes within 200 ms. It measures the body of `activate`, a lower bound, because module load is not reachable from inside the host.

<a id="it-perf-005"></a>
## IT-PERF-005 — a working-tree status refresh on medium

**Where:** `tests/integration/perf/budgets.test.ts:77` · **Covers:** REQ-PERF-005

A status refresh completes within 500 ms; no task runs for 50 ms or more, and no turn of the event loop for 100 ms (the case is described under the repositories area).

<a id="it-perf-006"></a>
## IT-PERF-006 — filtering large

**Where:** `tests/integration/large/budgets.test.ts:181` · **Covers:** REQ-PERF-006

A text filter returns first results within 500 ms on `large`.

<a id="it-perf-007"></a>
## IT-PERF-007 — blame on large

**Where:** `tests/integration/large/budgets.test.ts:314` · **Covers:** REQ-PERF-007

A 5 000-line file renders blame within 2 000 ms; cancelling stops it and leaves what was on screen alone. A further suite, run before the commit-graph is built (a blame of ~2.5 s), cancels at 25 %, 50 % and 90 % of the run and asserts each stops within 200 ms (measured 15–24 ms). Its control cancels a token the run never sees, as an ignoring handler would: at 25 % and 50 % that runs on 1.2–1.9 s and fails the bound; at 90 % only ~10 % of the run is left (175–259 ms measured), so when it is within 50 ms of the bound the control is skipped with the measured reason printed. A deeper blame fixture would make the 90 % control reliable.

<a id="it-perf-008"></a>
## IT-PERF-008 — the host stays responsive; a save does not re-ask git

**Where:** `tests/integration/large/budgets.test.ts:487`, `tests/integration/default/index-maintenance.test.ts:21` · **Covers:** REQ-PERF-008

On `large`, an unrelated command is answered within 100 ms during a full index build. In the default label, a file save does not trigger `for-each-ref` for every index, while a commit that moved HEAD does (asserted as a comparison of invocation counts).

<a id="it-perf-011"></a>
## IT-PERF-011 — the commit-graph offer

**Where:** `tests/integration/large/budgets.test.ts:234` · **Covers:** REQ-PERF-011

Keeps what the user has scrolled when a graph is written; writes nothing when the setting is off however slow the page was; writes one without asking when the setting is on. A second block, in `tests/integration/default/log-args.test.ts`: in a linked worktree made in a temporary folder, after `commit-graph write --split`, the old place (`objects/info/commit-graph` under the worktree's git directory) has nothing and the chain is under the common directory (the controls), and the log view's `hasCommitGraph` answers true; a961c294 looked only for the single file, under the git directory.

<a id="it-perf-013"></a>
## IT-PERF-013 — refreshing a repository runs one git process

**Where:** `tests/integration/default/refresh-invocations.test.ts:24` · **Covers:** REQ-PERF-013

A rescan runs exactly one git invocation per repository (counted by the executor's observer, not timed, with the Log hidden and the repository idle first); a burst of commands is spread across turns (its stall measured against the same burst with the cap lifted, in the same run); the branch, head and shallow flag are still read out of that one process. A control checks that with no repository any number would pass.

<a id="it-perf-015"></a>
## IT-PERF-015 — the Changes page at 5 000 changed files

**Where:** `tests/integration/perf/tree-pages.test.ts:16` · **Covers:** REQ-PERF-015

On `medium`, the first 1 000 and then all 5 000 tracked files are changed, the tree is waited for until it holds that many files, and every folder is opened on the page's own record of opened rows, then one draw (asserting more rows than files, so a closed tree cannot pass). The median of five draws after one: at 1 000 recorded; 50 draws of 5 000 grow the live host heap, read after a forced collection (`withLiveHeap`), under 20 MB; one draw of 5 000 under 240 ms (the median measured with the rows slimmed, 176–187 ms in three runs, plus about 30 %; REQ-PERF-015 has the profile) and under 8 times the draw of 1 000. Before (96c95f9b): 92.6 ms and 1 040.7 ms (11.2 times), 167.6 MB held by 50 draws; after: about 40 ms and 186 ms (4.5 times), 3.9 MB; with the folders closed the heap case passed at −0.1 MB, which is why the folders are opened and counted.

<a id="e2e-perf-015"></a>
## E2E-PERF-015 — the Changes page at 5 000 rows

**Where:** `tests/ui/fresh/changes-scale.test.js:30` · **Covers:** REQ-PERF-015

In the fresh window, 5 000 staged files in `scale-rows/` of the scratch repository; the folder is opened by its twistie and a file row (one of 5 000, `aria-setsize`) is clicked. In the page, 20 ArrowDown keydowns are each timed with the layout they force (`getBoundingClientRect` of the focused row): the focus ends on `f0020.txt` with `aria-activedescendant` on it, the slowest key is under 16 ms and the page holds under 2 000 elements. Before (96c95f9b): 477–705 ms a key, 80 035 elements and 5 002 rows. After: 0.3–1.0 ms, 661 elements, 41 rows.

<a id="it-arc-041"></a>
## IT-ARC-041 — an untrusted read runs none of the repository's programs

**Where:** `tests/integration/default/address-root.test.ts:24`, `tests/integration/default/named-pipes.test.ts:26`, `tests/integration/default/untrusted-programs.test.ts:26`, `tests/integration/default/repository-trust.test.ts:27`, `tests/integration/default/untrusted-settings.test.ts:12`, `tests/integration/untrusted/remote-contact.test.ts:24`, `tests/integration/untrusted/planted-config.test.ts:25` · **Covers:** REQ-ARC-041

A file of the `default` label holds that the address of a document reaches the repositories of this window only. A repository outside the workspace has a `textconv` that leaves a marker file. Its folder goes into a `gongjubao-git` and a `gongjubao-rev` address: the document is empty, Blame, the comparison columns and the diff commands run no git there, and no marker is there. The control: git's own blame there runs the program. A repository of the window and a worktree that it lists outside the workspace are served, and a listed folder that now holds another repository is not. An answer asked before the first walk waits for it. A network folder that only the list of a repository names is not looked at. In `repository-trust.test.ts` also: eight folders of the workspace whose `.git` leads to a repository outside it (a link, a `.git` file, the file of its worktree, a path with the form of a submodule's, a `.git` directory with its `commondir`, a `commondir` through a link inside `.git`, one with a space at its end, and links in the place of `refs` and `objects`) are listed read-only, a commit there is refused, one message is for all of them, and Add Repository names the other git directory and trusts that folder only, until its `.git` leads to another place; one answer then trusts the others, and the question names each with its place; with the rule of Windows it is withheld; corrected, it is trusted without a question. A linked worktree, one with relative paths, a submodule, one that git still makes (no `core.worktree` yet) and a plain repository ask nothing (red before: the link, the worktree's file, the submodule's form and the `commondir` were trusted, and the plain file was left out). Add Repository of a folder that no walk has seen says where its `.git` leads, with a hidden character of its name as a code; with the rule of Windows a second question says it, and the first yes does not count for that place. Two folders whose names differ only in the variant of an emoji, a joiner or the kind of a space have different names in the question, and so has the place (red before). A folder with a `commondir` of 33 MB is not trusted; the control is the folder before that file. When git fails one time to say where a repository is: without an earlier answer the repository is not trusted, no question comes, the reason is there, and the extension asks again by itself; with an earlier answer nothing changes; after its `.git` became a link to another repository it is not trusted, and the question comes when git answers. All of this is run also with the rule of Windows (red before: there the repository stayed away): it keeps its row with git's words, no other git runs there, and for the link no git runs at all, because the files say enough. The question that comes again is only for the repositories without an answer, with no walk; it comes again also after git could not start; after the longest wait of 5 minutes with the same refusal the next wait begins, and a change of the `config` starts a walk (red before: the first git that could not start ended it, and so did the longest wait). A long message of git with the `safe.directory` advice stays whole; the tooltip shows it in one line, with a code for a hidden character, and at most 1000 characters. A folder whose `.git` file names a bare repository is not added, and a message says why: before the question, and with the rule of Windows after the yes, because nothing there is read before it (red before: no message). With links in the place of `objects`, `logs` and `packed-refs`, and with a link in a git directory that is elsewhere, the question names each place, and the yes counts until one is new or another one (red before: only the first place). With the rule of Windows, only the exact questions where a repository is run in one without an answer; not in a folder without a yes, and not when a link or a `.git` file leads to another place. A worktree that its git directory names is asked about (red before: each `rev-parse` ran). A link in the place of `packed-refs`, `index`, `config` or `HEAD` is not trusted, also when its target is not there; the control is a `HEAD` that is a link to its own branch.

The file `named-pipes.test.ts` puts a named pipe in the place of a file that the extension reads itself: the state of a rebase, the ignore-revs file, a list in `info/`, the records of the worktrees and the list of the other object stores. A writer gives its text after two seconds, so that a reader that waits gets it. No reader gets it, and a list that cannot be read is not written over.

`repository-trust.test.ts` adds a repository outside the workspace whose `core.fsmonitor` leaves a marker file. Cancel adds nothing. As read-only, its status is shown, a change is refused, its linked worktree is read-only too, and no marker is there. After Trust Repository the marker is there (the control) and a change runs. There is no question for a worktree of the workspace's repository, for a link to a workspace folder, or after one yes. A repository in the registry without an answer gives one message. Before anything is added, no folder outside the workspace is trusted, also when its git directory is spelled in another way. A worktree that the user trusts and its main repository that the user does not keep their own decisions in each order, and an answer does not count on another remote. With the rule of Windows switched on, on any system: the question has only Trust Repository and Cancel, a repository in the registry without an answer is not in the list, one message and the line above the list name it, and git does not start there or in its linked worktree. The control: with the rule off, git runs. After Trust Repository it is in the list, and its worktree has its trust until its `.git` file leads out of the trusted folder. When the last trusted repository is disabled, the event with the text of the empty views comes. Remove Repository in the message removes an added one, and the next window says nothing. A worktree whose `.git` file has the path of the workspace folder before its links are resolved is read. One that has another link to that folder, a folder in it with a no of the user, or a folder beside it is not read, and none of these gets trust. Initialize Repository stops with a message in a folder with `.GIT` and in a folder whose names cannot be listed; the control is a folder in no repository, where the picker opens. Add Repository on a repository without a working tree, and on one in a folder that cannot be listed, asks for the trust and keeps the yes; the control is a folder that is no repository. Delete Worktree does not look at what the `.git` file of an untrusted folder names. The row says *read-only*. Add to .gitignore writes nothing, names the repository and has the button. A repository that lists another repository's folder as its worktree starts nothing there on Delete Worktree. Beside a trusted one, Commit names it and commits nothing, Fetch leaves it out and says so one time, and Update Project gives the reason. After the yes, the Log reads it again. A `.git` file or a link that names another repository is decided again at the next run. An earlier no stays in a folder that is opened later, and Add Repository asks again without the words *outside the folders*. Commit Empty and Push are refused before anything is asked. So are Undo Commit and Drop Commit, and a rebase of several repositories when one of them is read-only. A listed folder without a `.git` gets its reason, and git does not run there. An answer counts also when VS Code gives an older value of the saved state for a moment, and it is saved again when VS Code lost it. When a program overwrites the `.git` file of a trusted folder in an open window with another place, the trust ends without a command of the user (red before: the yes stayed).

Builds a throwaway repository that plants a script everywhere a read was measured running one: a clean filter marked `required = true` (as `git lfs install` does) and a textconv selected by `.gitattributes`, a textconv selected from `.git/info/attributes` under a driver named `z=q`, and `gpg.program` with a commit carrying a signature header. Each script leaves a marker file. It then runs status (over a stale file time), blame on both files, `log -L`, `log --format=%G?` and `diff` through the executor the extension builds, once with trust answering yes and once with no. The trusted run is the control: every marker appears, so the plants are live. Untrusted, no marker appears, every command exits 0 and the diff still contains the changed line. The runner forces trust (see IT-TST-020), so this drives the executor's own trust question rather than an untrusted window. The scripts are written with `/` paths, so they run on Windows too, through the `sh` of Git for Windows.

The `untrusted` label's file does the same for the commands that contact a remote: a repository whose `origin` points at itself with `remote.origin.uploadpack` planted, and a `git://` remote with `core.gitProxy` planted. It runs the Branches view's `ls-remote --heads`, Push Tag's `ls-remote --tags` and Prune Remote's `remote prune --dry-run`, and `ls-remote` on the `git://` remote. Trusted, both plants run (the control). Untrusted, each command exits 128 with the refusal and no plant runs. A third case runs `ls-remote` with only an empty `GIT_ALLOW_PROTOCOL` and expects `transport 'file' not allowed`: the second lock holds on its own.

In the same file, a superproject with a checked-out submodule whose own config plants a clean filter and a diff command (selected by the submodule's `.gitattributes`), with `diff.submodule=diff` and `submodule.sub.ignore=none` in the superproject. Status (the extension's own argv), `diff HEAD`, `log -p`, `show` and `diff-index` run over a stale file time. Trusted, both plants run (the control); untrusted, neither runs and every command exits 0.

A third part runs three writes with the default intent, `read` (`update-ref` of a tag, `config` of a key, `branch`). Trusted, all three are written (the control); untrusted, each is refused with the explanation and git shows none of them.

A second file of the `untrusted` label plants what a list of driver names can miss. Untrusted, a clean filter with an empty name does not run and `status` answers; one with the byte 0xFF as its name does not run and `status` is refused; a filter added after the first `status` does not run in the second. `git diff` over a stale file time does not write the index and starts no configured `post-index-change` hook. A diff and a blame with `cachetextconv` write no ref. A fetch refspec that makes `--output=notes` the upstream gives no upstream, and `rev-list --output=notes` is refused, so the file keeps its content. `format.signatureFile` does not go into a commit's patch. A `status` that waits on an included named pipe ends when it is cancelled (not on Windows). A configuration that includes `/dev/stdin` gets a `hash-object --stdin` refused, where the text on stdin names a filter; git's stdin is a pipe there, because Linux does not open the socket that Node makes (not on Windows). Two refused `text` reads in one folder, which look like empty answers, show one warning and the status-bar text; a read that works there takes the text away, and a refusal after it warns again. A folder that is gone gives no warning. More folders give no second warning: the tooltip names five and counts the others, and a folder that is deleted or whose workspace folder leaves goes from it. The trusted run is the control for each plant; for the pipe, the old executor is: its read did not end.

The settings file of the `default` label holds the actions that write a setting of the workspace: the built-in Git, the Changes layout and the Log columns where the workspace sets them, and a value, a reset and the settings file on the Workspace tab of the settings page. Each is refused with one message, and no setting changes. A Log column that only the user's settings hold still changes.

```mermaid
flowchart LR
  A["Repository with four planted scripts"] --> B["Reads through the executor, trusted"]
  A --> C["Reads through the executor, untrusted"]
  B --> D["All four markers exist (control)"]
  C --> E["No marker, every exit 0, diff shows the change"]
```

<a id="it-arc-044"></a>
## IT-ARC-044 — Dump Diagnostics shows what the extension waits on

**Where:** `tests/integration/default/diagnostics.test.ts:15` · **Covers:** REQ-ARC-044

. The command runs and the snapshot has the `git`, `log`, `history`, `sideBySide`, `blame` and `repositories` sections. The control is the suspected stuck shape: a `git rev-parse` run whose output consumer never finishes. Git exits and the run does not; the snapshot must list it as running with `exitedMsAgo` set, and once the consumer finishes it must be gone.

## Planned tests, not implemented

IDs named by this area's requirements that exist in no test file, tool or workflow. Rows marked with an asterisk have a partial implementation under a different id, described in the last column.

| ID | Requirement | What it would test |
|---|---|---|
| IT-ARC-001 | REQ-ARC-001 | The extension coexists with the built-in Git extension (the requirement's own acceptance). Its unit half is `UT-ARC-001`. |
| IT-ARC-002 | REQ-ARC-002 | Offering to stand down (a SHOULD; "not yet" covered). |
| IT-ARC-003 | REQ-ARC-003 | The extension is self-contained, no dependency on another extension. Its unit half is `UT-ARC-003`. |
| IT-ARC-040 | REQ-ARC-040 | Lazy activation in a host. The unit half is `UT-PKG-005`. |
| IT-ARC-042 | REQ-ARC-041 | Workspace-trust posture: mutating commands refused in an untrusted window. Blocked at every tier by REQ-TST-027 (both runners force trust). The executor half is `IT-ARC-041`. |
| IT-ARC-043 | REQ-ARC-042 | Virtual-workspace posture (`corner-cases.test.mjs` is listed as covering REQ-ARC-042 without this id). |
| CI-TST-025 | REQ-TST-025 | Removing a coverage annotation from a finished package fails `npm run check` (end to end). Unit half is UT-TST-025. |
| CI-TST-041, IT-TST-041 | REQ-TST-041 | Fixture commit hashes identical on Linux, macOS and Windows. The pinned inputs are asserted at tier 1 under UT-TST-041; the hash assertion and cross-platform run are not. * |
| IT-TST-043 | REQ-TST-043 | Cross-platform hazards: case-insensitive collisions, paths over 260 characters, executable bit, symlinks, with platform-explicit skips. |
| CI-TST-044 | REQ-TST-044 | The suite passes with networking disabled. |
| IT-TST-050 | REQ-TST-050 | Fault injection through the git process layer, one test per fault. The six faults are covered at tier 1 by `UT-TST-050`. * |
| IT-GIT-024 | REQ-TST-051 | Serialised mutating commands. Tier-1 coverage is `UT-TST-051`. * |
| IT-GIT-011 | REQ-TST-052 | External mutation mid-session converges (SHOULD, "not yet"). |
| IT-GIT-025 | REQ-ARC-025 | Cancellation honoured end to end. |
| IT-LOG-010 | REQ-ARC-021 | Git is shelled out to rather than using `vscode.git` for history. |
| E2E-LOG-020 | REQ-ARC-032 | Theme parity in the rendered log (static half is `npm run check:theme`). |
| IT-HIS-012, IT-PERF-012 | REQ-PERF-012 | Opening a change outranks the history beside it; first screen under a second on a real repository. Unit half is UT-PERF-012. |
| IT-PERF-101 | REQ-PERF-006 | A second filtering budget case; the id is listed but unnamed in code. |
| CI-TST-001, CI-TST-002, CI-TST-003, CI-TST-004, CI-TST-008, CI-TST-020, CI-TST-022, CI-TST-033, CI-PKG-001, CI-PKG-002, CI-PKG-004, CI-PKG-005 | REQ-CI-001 to 004, REQ-CI-008, REQ-TST-020, 022, 033, REQ-PKG-001, 002, 004, 005 | Named on those requirements' Tests lines but carried by no title. The workflow and manifest assertions run as `UT-CI-…`, `UT-TST-020`, `UT-TST-033` and `UT-PKG-…`. `CI-TST-003` is also named by REQ-TST-003 for the coverage floor, which `check:coverage` enforces; `CI-TST-022` is the mutation-testing acceptance, which is not implemented. |

<a id="it-tst-021"></a>
## IT-TST-021 — the test host's git reads a test-owned config and schedules nothing

**Where:** `tests/integration/default/test-isolation.test.ts:19` · **Covers:** REQ-TST-021

Inside the tier 2 host, git run outside every repository answers `user.name` from the run's copy of the fixture, and `git config --list --show-origin` names no other file: not `~/.gitconfig`, not the tracked fixture (a `git config --global` would write into the repository), no system config. `XDG_CONFIG_HOME` is not under `~/.config`, `GIT_TEST_MAINT_SCHEDULER` makes `systemctl` and `crontab` `true`, `SSH_AUTH_SOCK` is empty, and no askpass reaches the host (`SSH_ASKPASS`, `GIT_ASKPASS` empty, `SSH_ASKPASS_REQUIRE=never`). A 401 from a local HTTP server, with a fake `SSH_ASKPASS` in the environment the runner starts from: git asks it for the username and password with no isolation (the control), and asks nothing through the environment `tools/test-env.mjs` builds; on main it did. The control: on `main` before testiso it fails (the global config was the tracked fixture, XDG and the schedulers the developer's).

<a id="e2e-tst-021"></a>
## E2E-TST-021 — tier 3's git reads a test-owned config and schedules nothing

**Where:** `tests/ui/test-isolation.test.js:16` · **Covers:** REQ-TST-021

The same assertions in tier 3's suite process (the askpass variables included), which shares the environment `tools/run-ui-tests.mjs` gives `extest` and the window it drives. The control: on `main` before testiso `user.name` answered from `~/.gitconfig`.

# Developing GongJuBao

This document is for people who build, run, debug and test the extension from its source. For the product
itself, read [README.md](README.md). The rules that a test must obey are in [Writing tests](#writing-tests).

The extension ID and the command names in this repository still use the old name `gongjubao`. A later
change renames them to `gongjubao`.

<!-- toc -->
- [Prerequisites](#prerequisites)
- [Get the source and install](#get-the-source-and-install)
- [Build](#build)
- [Run the extension](#run-the-extension)
- [Debug](#debug)
  - [The extension host](#the-extension-host)
  - [The webviews](#the-webviews)
  - [What git did](#what-git-did)
- [The companion](#the-companion)
- [Tests](#tests)
  - [Tier 1](#tier-1)
  - [Tier 2](#tier-2)
  - [Tier 3](#tier-3)
  - [Off screen and one run at a time](#off-screen-and-one-run-at-a-time)
  - [The README's screenshots](#the-readmes-screenshots)
- [Writing tests](#writing-tests)
  - [The tier of a test](#the-tier-of-a-test)
  - [Tier 2 labels](#tier-2-labels)
  - [The untrusted label](#the-untrusted-label)
  - [Tier 3](#tier-3-1)
  - [Waiting](#waiting)
  - [Asserting](#asserting)
  - [Windows](#windows)
  - [Fixtures](#fixtures)
  - [The performance baseline](#the-performance-baseline)
- [Checks](#checks)
- [Project layout](#project-layout)
- [The functionality reference](#the-functionality-reference)
- [Requirements and test IDs](#requirements-and-test-ids)
- [Package a .vsix](#package-a-vsix)
- [Release](#release)
<!-- /toc -->

## Prerequisites

| Tool | Version | Used for |
|---|---|---|
| Node.js | 22.12 or later (`engines.node` in `package.json`) | build, checks, tests, packaging |
| npm | the one that comes with Node.js | install |
| git | 2.25 or later | the extension itself, the test fixtures |
| VS Code | 1.138.0 or later (`engines.vscode`) | to run the extension |
| Xvfb (`xvfb-run`) | any | tiers 2 and 3 on Linux, off screen |
| mutter | any, optional | tiers 2 and 3 on Linux: it maximises the test window |

The tests download their own copy of VS Code. They do not use the VS Code that you work in.

## Get the source and install

```sh
git clone <repository URL> gongjubao
cd gongjubao
npm ci
```

`npm ci` installs everything that the build, the packaging, `npm run check` and the tiers 1 and 2 need.
Tier 3 needs a second set of packages (the UI driver and the mutation tester):

```sh
npm run install:dev
```

This installs into `tools/dev-env/`, which has its own `package.json` and lockfile. The tier 3 runner
runs this step itself when `tools/dev-env/` is empty.

## Build

```sh
npm run build        # the bundles in out/, and the tier 2 tests in out/test/
npm run watch        # the same bundles again on each save
npm run typecheck    # TypeScript checks (esbuild does not check types)
```

`tools/build.mjs` makes the bundles with esbuild: the extension host bundle `out/extension.js`, one bundle
for each webview, and the companion's bundle in `companion/out/`. It also writes
`THIRD-PARTY-NOTICES.txt` beside each bundle, with the licence of each bundled third-party package.

## Run the extension

This repository has no `.vscode/launch.json`. Start an Extension Development Host from the command
line:

```sh
npm run build
code --extensionDevelopmentPath="$PWD" path/to/a/git/repository
```

The new window loads the extension from `out/`. After a change, run `npm run build` again (or keep
`npm run watch` running) and use **Developer: Reload Window** in that window.

To use a separate profile, so that your own extensions do not run beside it, add
`--profile gongjubao-dev`.

## Debug

### The extension host

Start the Extension Development Host with an inspector port:

```sh
code --extensionDevelopmentPath="$PWD" --inspect-extensions=9229 path/to/a/git/repository
```

Then attach a Node.js debugger to port 9229. In VS Code, use a debug configuration of type `node` with
`"request": "attach"` and `"port": 9229`. `npm run build` writes source maps, so breakpoints in `src/` work.

### The webviews

The Log, the Changes page, the History view, the diff, merge and rebase views are webviews. To inspect one,
open it in the Extension Development Host, then run **Developer: Open Webview Developer Tools**. The tools
show the DOM, the styles and the console of the webview that has the focus.

### What git did

Every git command that the extension runs goes to the Git console, with its arguments, exit code, time and
output. Run **GongJuBao: Show Git Console** to open it. **GongJuBao: Dump Diagnostics** writes what each part of the
extension waits for to an output channel. Use it when a window stops to refresh.

## The companion

`companion/` is a second, small extension. It runs on the local computer when VS Code works in a remote
session (WSL, SSH, a Dev Container). It reads the colour theme, the grammars and the file icon theme on the
local computer for the extension in the remote. In a local window, it does nothing.

`npm run build` also builds it. The tier 2 label `companion` tests it.

## Tests

There are three tiers. Each tier has its own folder, and `npm run check:tiers` keeps each test in its tier.

| Tier | Where | Runs in | Needs |
|---|---|---|---|
| 1, unit | `tools/*.test.mjs` | plain Node.js, with vitest | nothing more |
| 2, integration | `tests/integration/` | a real Extension Development Host | a VS Code download, Xvfb on Linux |
| 3, UI | `tests/ui/` | the real VS Code window, driven with `vscode-extension-tester` | `npm run install:dev`, a VS Code download, Xvfb on Linux |

The tests build their git repositories when they start (`tools/test-workspaces.mjs` and
`tools/fixtures/`). No repository is in the source tree.

### Tier 1

```sh
npm test                               # all of tier 1, with coverage
npx vitest run tools/toc.test.mjs      # one file
```

### Tier 2

```sh
npm run test:integration                                     # build, then the label default
npm run test:default                                         # build, then the label default in two halves side by side (untested)
npm run build && tools/offscreen.sh npx vscode-test --label multiRoot
npm run build && tools/offscreen.sh npx vscode-test --label default --grep 'IT-SYN-001'
```

Each label opens a different workspace: `default`, `companion`, `sha256Reftable`, `insiders`, `minimum`,
`untrusted`, `parentFolder`, `containing`, `multiRoot`, `nestedRepos`, `perf`, `large`
and `stress`. `.vscode-test.mjs` defines them. `large` and `stress` build big repositories in
`~/.cache/gongjubao/workspaces/` the first time.

On Linux, a tier 2 run refuses to start outside `tools/offscreen.sh` (or CI), so that no window opens on your
desktop.

### Tier 3

```sh
npm run test:ui                                                     # every suite (untested)
npm run test:ui -- --suite tests/ui/fresh/side-by-side-diff.test.js         # one suite
```

The runner packages the extension, installs it in a downloaded VS Code and runs the suites in up to three
windows: `main` (`tests/ui/`), `fresh` (`tests/ui/fresh/`) and `large` (`tests/ui/large/`). On Linux it runs
itself again under `tools/offscreen.sh` when it is not off screen.

### Off screen and one run at a time

```sh
tools/offscreen.sh npx vscode-test --label default --grep 'IT-SYN-001'
TEST_RESOURCES="$PWD/.vscode-test/extest" tools/offscreen.sh npm run test:ui -- --suite tests/ui/fresh/side-by-side-diff.test.js
tools/with-lock.sh npm run test:integration
```

- `tools/offscreen.sh` runs a command on a private Xvfb screen of 1920 × 1080. A test window never opens on
  your desktop and never reads your clipboard.
- `TEST_RESOURCES` gives tier 3 its own VS Code settings and logs. Use it when two checkouts run tier 3 at
  the same time.
- `tools/with-lock.sh` waits for a free slot of a machine lock (two slots by default, `GONGJUBAO_LOCK_SLOTS`),
  runs the command and releases the slot.

CLI-driven extension tests cannot run while another instance of the same VS Code channel is running. The run
then hangs, or ends and starts nothing. So develop in Insiders and run CLI tests against Stable: then the
VS Code that you work in is never the channel under test.

### The README's screenshots

The images in `docs/images/` come from a tier 3 suite, `tests/ui/fresh/readme-shots.test.js`. It builds a
history with made-up people in the test repository and saves one PNG for each view. Make them again after a
change to the user interface:

```sh
tools/with-lock.sh npm run shots
```

The suite runs only when `E2E_README_SHOTS` names a folder. `npm run shots` names `docs/images/`. Look at each
image before you commit it.

## Writing tests

### The tier of a test

The folder of a test file sets its tier: `tools/` is tier 1, `tests/integration/` is tier 2, `tests/ui/` is
tier 3. `npm run check:tiers` rejects a test file in any other place. It also checks these rules:

- A tier 1 test does not import `vscode`, does not start `git` and writes only inside a temporary folder.
- Each tier 2 label has a suite with sources. An empty suite would pass with zero tests.
- Each skip names its reason. Tiers 2 and 3 skip with `skipBecause(this, reason)` from their `support/`
  folder.

### Tier 2 labels

Each label opens its own workspace, so each label has its own suite:

| Label | Suite | What it covers |
|---|---|---|
| `default` | `tests/integration/default/` | the main suite, on stable VS Code, in one repository |
| `insiders` | `tests/integration/default/` | the next VS Code and the upcoming git (`tools/git-next.mjs`), a signal and not a gate |
| `minimum` | `tests/integration/default/` | the VS Code of `engines.vscode` |
| `untrusted` | `tests/integration/untrusted/` | see *The untrusted label* below |
| `parentFolder` | `tests/integration/parent/` | one folder, with the repository one level down |
| `containing` | `tests/integration/containing/` | one folder four levels below the root of its repository |
| `multiRoot` | `tests/integration/multi-root/` | three workspace folders, one repository in each |
| `nestedRepos` | `tests/integration/nested/` | a repository inside the working tree of another |
| `perf` | `tests/integration/perf/` | the `medium` reference repository |
| `large` | `tests/integration/large/` | the `large` reference repository |

`.vscode-test.mjs` lists the other labels. `tools/test-workspaces.mjs` builds each workspace before VS Code
starts. Each test resets what it changed.

`large` has 250 000 commits, 5 000 refs and 60 000 files. The runner builds it in
`$XDG_CACHE_HOME/gongjubao/workspaces/`, and only when a run selects it (or selects no label). A marker file
keeps it between runs. Delete the folder to build it again. A test in `perf` or `large` must not change its
repository: the next run would measure a different one.

### The untrusted label

`@vscode/test-electron` and `vscode-extension-tester` both start VS Code with `--disable-workspace-trust`, and
nothing can undo that flag. So no tier can open an untrusted workspace. The `untrusted` suite and
`tests/ui/workspace-trust.test.js` assert this limitation. They fail when a runner stops forcing trust.

### Tier 3

- `getViewControl(name)` matches the start of an Activity Bar label. So `'Git'` can find a container called
  `GitHub Actions`. The runner passes `-e .vscode-test/ui-extensions` so that your own extensions are not
  there, and a suite checks the title of the control it opened.
- A container with one view shows no container title. The header of the view takes its place. `Commit` is
  such a container. Find a view by its section titles.
- The suites are plain CommonJS that mocha runs. They assert with `node:assert`.
- The runner fails when a flow that REQ-TST-030 requires has no suite. `tests/ui/pending.baseline` lists the flows
  that are still owed. Delete the line when the suite exists.

### Waiting

Tests wait for events or poll a predicate with a timeout. Fixed `setTimeout` sleeps are forbidden, and
`npm run check:tiers` rejects them. A sleep only guesses how long something takes, and it fails on a slow
machine.

In tier 2, `waitFor` allows 25 seconds on Windows and 10 seconds on the other systems. Every `git` start costs
more time on Windows.

### Asserting

After a command that changes the repository, verify the outcome by invoking `git` directly: `rev-parse`,
`status --porcelain=v2 -z`, `cat-file`, `for-each-ref`. A test that asserts only the model of the extension
also passes when the code never ran git at all.

### Windows

A test that expects Unix behaviour fails on Windows while the product works as it should. Know these four
differences:

- Windows has no process groups. `signalTree` kills the child process there.
- Line endings: the fixture repositories set their own `core.autocrlf`, so the configuration of the runner does
  not apply.
- `git worktree list --porcelain` writes forward slashes on every system.
- VS Code gives a lower-case drive letter (`d:`) and git an upper-case one (`D:`). Compare them in lower case.

### Fixtures

The tests build their repositories in a temporary folder and delete them after the run. No `.git` folder is
in the source tree. `tools/fixtures/catalogue.mjs` has one builder for each fixture of the specification. The
builders fix every hash input, so a builder makes the same commit IDs on every computer.

Parser fixtures in `tests/fixtures/` are real `git` output. `npm run fixtures` records them again. Do not edit
them by hand. A change after you record them again is a change in git's behaviour.

### The performance baseline

`npm run check:perf` compares timings with `tests/perf.baseline.json`. It refuses a baseline that a different
platform, architecture or Node.js major version recorded. The committed baseline belongs to the CI runner, so
the check refuses on your computer. `npm run check` does not run it.

The maintainers record the baseline again on that runner class. This repository has no workflow for it. On
the runner itself, the command is:

```sh
node tools/check-perf.mjs --update
```

## Checks

```sh
npm run check
```

`npm run check` runs every fast gate in order and stops at the first failure. The gates check types, lint,
architecture rules, the manifest, theme colours, localisation, tier rules and the generated documents. Then
come traceability, packaging, tier 1 and coverage. It does not run tiers 2 and 3. Make it pass before each commit.

GitHub runs no checks on a push or a pull request, and no status check is required. `npm run check` on your
computer is the gate: run it before every push.

Tools write these documents. Do not edit them by hand. Run the command, then commit the result.

| Document | Write it | `npm run check` checks it with |
|---|---|---|
| `docs/functions/REFERENCE.md` | `npm run docs` | `check:docs` |
| `docs/map/` | `npm run map` | `check:map` |
| `docs/SETTINGS.md` | `npm run settings-doc` | `check:settings-doc` |
| the table of contents of `DEVELOPING.md` | `npm run toc` | `check:toc` |

`npm run deps` is a report, not a gate. It lists the dependency updates in range and the major updates apart,
the `npm audit` findings, and each GitHub Actions pin that is behind its latest release. It holds back
`@types/vscode` above the minimum VS Code of `engines.vscode`. It changes no file and exits 0 whatever it finds.
For `tools/dev-env` it gives the `npm audit` findings only, from the lockfile.
`npm run deps -- --json` gives the same data as JSON. The pin check uses `gh`. Without `gh` or a network, the
report gives a note for each action, and it says that the audit did not run.

## Project layout

| Path | Holds |
|---|---|
| `src/` | the extension. `src/core/` holds the logic that does not import `vscode`. `src/webview/` holds the webview pages |
| `companion/` | the companion extension |
| `tests/integration/` | tier 2 suites, one folder for each label |
| `tests/ui/` | tier 3 suites and their helpers |
| `tools/` | build, checks, test runners, and the tier 1 tests |
| `docs/ARCHITECTURE.md` | the layers and the rules between them |
| `docs/functions/` | the functionality reference |
| `docs/map/` | the generated code map |
| `REQUIREMENTS.md` | the specification |

To find the file that holds an export, open [docs/map/INDEX.md](docs/map/INDEX.md), then the file of its
directory.

## The functionality reference

`docs/functions/` describes each command, test and requirement, area by area. You edit the parts in
`docs/functions/_parts/`, and `npm run docs` writes `docs/functions/REFERENCE.md` from them.
`npm run check:docs` fails when the reference and the code do not agree. When you add or change a command, a
test ID or a requirement, update its section, its quick reference and `docs/functions/tests/<area>.md` in
the same commit. [docs/functions/_parts/README.md](docs/functions/_parts/README.md) has the rules.

## Requirements and test IDs

Each requirement in `REQUIREMENTS.md` has an ID such as `REQ-LOG-115` and names the tests that prove it.
To read one requirement:

```sh
tools/req.sh REQ-LOG-115        # one requirement
tools/req.sh CMT 050 058        # a range
```

A test ID starts with its tier and ends with the number of the requirement that it tests:

| Prefix | Tier |
|---|---|
| `UT-` | tier 1 |
| `IT-` | tier 2 |
| `E2E-` | tier 3 |
| `CI-` | a step of the CI workflow |
| `MV-` | a manual check |

A test file names the requirements that it covers in an `@covers REQ-…` tag. `npm run traceability` fails
when a requirement of a finished work package has no test that covers it.

## Package a .vsix

```sh
npx vsce package
cd companion && npx vsce package --no-dependencies
```

The first command builds the production bundles (`vscode:prepublish`) and writes
`gongjubao-<version>.vsix`. The second writes `gongjubao-companion-<version>.vsix` in `companion/`.
Each `.vsix` holds `THIRD-PARTY-NOTICES.txt`, with the licence texts of the bundled third-party code.

To install a package in VS Code:

```sh
code --install-extension gongjubao-<version>.vsix
```

## Release

A release starts when a tag `v<version>` is pushed to the public repository. The tag must match `version` in
`package.json`, and `CHANGELOG.md` must have a section for that version. The workflow
`.github/workflows/release.yml` then:

1. Builds `gongjubao-<version>.vsix` and `gongjubao-companion-<version>.vsix` from the tagged commit.
2. Opens both packages and installs them into VS Code.
3. Writes `SHA256SUMS` and a build provenance attestation for each file.
4. Creates the GitHub release with the two `.vsix` files and `SHA256SUMS`.

It does not publish to the Marketplace. Before you push the tag, run the local CI on the commit:
`node tools/release-local.mjs`. That script makes no release: `--publish` refuses and names the tag push.

To check a downloaded file, put it in a folder with `SHA256SUMS`. Then, in that folder, run:

```sh
sha256sum -c --ignore-missing SHA256SUMS
gh attestation verify gongjubao-<version>.vsix -R wireless-cable/gongjubao
```

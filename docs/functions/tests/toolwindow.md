# Tool windows and layout — tests

Back to [the reference](../REFERENCE.md#tool-windows-and-layout).

<a id="e2e-tst-030"></a>
## E2E-TST-030 — opening both tool windows

**Where:** `tests/ui/tool-windows.test.js:72` · **Covers:** REQ-TST-030 (the UI suite requirement, outside this area). The code also tags REQ-TW-001, REQ-TW-002, REQ-TW-018, REQ-TW-019.

Tier 3: drives the rendered VS Code chrome with `vscode-extension-tester`, and reads the expected containers and views out of `package.json` so a view contributed and never rendered fails here. A view contributed with `when: false` is left out, as VS Code never renders it. It checks that exactly two containers exist in their homes (Commit in the Activity Bar, Git in the panel; Worktrees had its own until REQ-TW-031), that the Commit container renders Changes and History (History below Changes), that Git is a panel tab and not an Activity Bar control, that the panel shows Repositories, Worktrees and Log left to right, and that the panes sit on one row in distinct columns, which is why the requirement asks for an order and not a stack. It also contains the Repositories-width check documented as E2E-TW-022. The control's own title is checked before its view is read, because the activity-bar lookup matches on a label prefix and `Git` can resolve to `GitHub Actions`.

```mermaid
flowchart LR
  A["Read containers and views from package.json"] --> B["Assert two containers in their homes"]
  B --> C["Open Commit in the Activity Bar"]
  C --> D["Assert Changes and History render"]
  B --> E["Open the Git panel"]
  E --> F["Assert not in the Activity Bar"]
  F --> G["Assert pane order by x position"]
  G --> H["Assert panes share one row, one per column"]
```

<a id="e2e-tw-017"></a>

## E2E-TW-017 — Switch Branch: a typed existing name and an immediate Enter switch to that branch

**Where:** `tests/ui/switch-typed.test.js:26` · **Covers:** REQ-TW-017

Tier 3, against the real window: the requirement's acceptance with no pause between the last key and Enter. From a branch `pick-home`, six rounds of **Switch Branch**, type `typed-switch` (an existing branch whose every prefix is a new name, so the picker's list changes on each key), Enter at once; every round must land on `typed-switch`. Before the fix, 3 of 6 rounds landed on `main`: the extension host names an item by its index in the latest list, and the create entry, first in the list, shifted every branch's index as it came and went. Second case: type the new name `typed-new` and Enter at once; it must create and switch to it. With the entry moved last, that case closed the picker and did nothing in 3 of 3 runs (inferred: the Enter arrived before the window's list held the entry, so nothing was selected), until the accept fell back to the typed name's create offer.

<a id="e2e-tw-032"></a>
## E2E-TW-032 — a push whose hook takes its time is visible while it runs

**Where:** `tests/ui/push-live.test.js:41` · **Covers:** REQ-TW-032

In the real window, against the `scratch` workspace: a pre-push hook prints *checking the branch (1/2)*, sleeps 2 s, prints *running the tests (2/2)* and sleeps 15 s. An empty commit is pushed through Push… (the review's first row). Once the Pushing toast counts at least one second (`1s` or more; a condition, not a sleep), it must also read *Show Git Console*; Show Git Console then shows the push's `→ running…` line and the hook's first line before the push has ended. The remote's `main`, the tracking ref and HEAD are put back afterwards. With `E2E_SHOTS` set it does this in Default Dark Modern and Default Light Modern (each waited for by the workbench's theme class) and saves `E2E-TW-032-notification-<theme>.png` and `E2E-TW-032-console-<theme>.png`; it then hides the toast with Escape and saves `E2E-TW-032-statusbar-<theme>.png`, and the status bar items that stand for the hidden notification with their tooltips in `E2E-TW-032-statusbar-<theme>.json`, for a visual check.

<a id="e2e-tw-031"></a>
## E2E-TW-031 — Worktrees is a column beside Repositories

**Where:** `tests/ui/tool-windows.test.js:209` · **Covers:** REQ-TW-031. The update case is `tests/ui/worktrees-update.test.js:82` (also REQ-TW-018).

Tier 3. In the default arrangement the Activity Bar has no Worktrees control and the Git panel shows Repositories, Branches (REQ-BRN-080), Worktrees and Log left to right on one row, the Log the widest; the widths are logged (1440 px window: 222, 223, 223 and 427 px; 222, 223 and 649 px before the Branches view). Before the change both cases failed: a `worktrees` control in the Activity Bar, and the panel holding Repositories (222 px) and Log (871 px) only.

The update case runs when `E2E_UPDATE_VSIX` names the new build and the window starts on an older one; every release run does so, from the previous release to its own package (`tools/previous-release.mjs`, step `tier 3: update from <tag> (E2E-TW-031)`, tier 3 part `update`). Without it the case is pending, naming why. The control that an update happened is the installed version (`code --list-extensions --show-versions`): another build's before, the new build's after the install. The user moves the Worktrees view to the Explorer with **View: Move View**, the editor group focused first (upd031: Move View preselects the focused view and, on VS Code 1.138, accepts it at once, so a window restored with Repositories focused asked where to move Repositories; each pick fails naming the picker and its rows instead of paging on without end); the new build is installed over it with VS Code's CLI and the window reloads. The view is still in the Explorer, not in the Git panel, and the Activity Bar has no Worktrees control. Then **GongJuBao: Reset Layout** puts it in the Git panel beside Repositories. Run as `E2E_UPDATE_VSIX=<new.vsix> npm run test:ui -- --suite tests/ui/worktrees-update.test.js --vsix <old.vsix>` (the runner's `--vsix`, uivsix). Until 2026-11-15 the old build was one from before REQ-TW-031, its own Worktrees container the control: on 4ac9648a's build with the new one as 0.11.99, 1 passing.

<a id="e2e-tw-020"></a>

## E2E-TW-020 — opening Commit opens Git

**Where:** `tests/ui/tool-windows.test.js:264` · **Covers:** REQ-TW-020

Tier 3, against the real window. The default arrangement already has both halves open, so the suite first waits until Commit (Side Bar) and the Git tab (panel) are both showing, as a control. Case one: select the Terminal tab in the panel and assert the Commit container is still open. The original requirement wanted it to close too, and that was withdrawn. Case two: close Commit by clicking its Activity Bar control, then open it again with the command *Commit: Focus on Changes View*, and assert the Git tab comes back with it. A second click on the control does not reopen Commit when it comes right after the click that closed it (t3fix: red in the 0.11.18 release run and in 4 of 4 local runs; green with a 1.5 s pause before the click), so the test uses the command. That Git does not open Commit is held by the unit test UT-TW-020, not here. Closing first is part of the test, because revealing something already on screen fires no event.

```mermaid
flowchart TD
  A["Wait: Commit open and Git tab selected"] --> B["Click the Terminal tab"]
  B --> C{"Commit still open?"}
  C -->|"yes"| D["Pass: leaving Git does not close Commit"]
  D --> E["Close Commit (click), then open it (command)"]
  E --> F{"Git tab selected again?"}
  F -->|"yes"| G["Pass: opening Commit opens Git"]
```

<a id="e2e-tw-022"></a>
## E2E-TW-022 — Repositories takes the smaller share (comment id)

**Where:** `tests/ui/tool-windows.test.js:156` (comment), test body `it('gives Repositories the smaller share of the panel')` at `:165` · **Covers:** REQ-TW-022

The ID appears only in a comment above the test, not in a describe or it title. The test measures the pane widths of Repositories and Log in the open Git panel and asserts the Log is more than 1.5 times as wide. It is a ratio rather than a pixel count: the workbench's floor (measured 222 px against an 852 px panel) is the host's constant, and nothing in the extension encodes it. Equal halves is what the panel does by default, so "not equal, by a clear margin" is the claim.

<a id="it-pkg-030"></a>
## IT-PKG-030 — the walkthrough

**Where:** `tests/integration/default/packaging.test.ts:34` · **Covers:** REQ-PKG-030 (outside this area; test id assigned here by override)

Two tests in a running host. The manifest has exactly one walkthrough, `gongjubao.gettingStarted`, with steps `gitPanel`, `commitView`, `branchesPopup`, `diffSettings` (the keymap step went with the profile). Each step has one completion event that names something that exists: a registered command, a contributed view, or a setting of this extension. VS Code does not expose walkthrough progress, so existence is what can be checked.

<a id="it-tw-032"></a>
## IT-TW-032 — a running commit or push is in the Git console while it runs

**Where:** `tests/integration/default/console-live.test.ts:23` · **Covers:** REQ-TW-032

Four cases in the `scratch` workspace; each puts the remote's `main` back afterwards. The console is read as the Output view holds it: Show Git Console, then the `output:` document whose path names the Git Console.

- A pre-push hook prints *hook: step one*, sleeps 3 s, prints *hook: step two* and sleeps 2 s. While Push runs (the control: no push has ended at the executor), the console has the push's start line `→ running…` and *step one*, and not yet *step two*; after it, the entry's `→ exit 0 in` follows *step two*, and *step one* is in the console once.
- A push whose hook sleeps 3 s holds the repository's queue; a `tag` run behind it is told `git push --end-of-options origin`, then `null`, and the console says `tag it-tw-032` `→ waiting for git push --end-of-options origin`, then `[git tag] → running… (waited …)` and `[git tag] → exit 0 in …`; the `tag` command line is in the console once.
- Push with the progress replaced and a silent hook that sleeps 6 s, past one 5 s tick: the notification is cancellable, every message ends with `s · [Show Git Console](command:gongjubao.showConsole)` (no-break spaces around the `·`), and one counts at least `1s`; the Show Git Console command opens the console's document.
- Commit with the progress replaced: the *Commit* notification is cancellable and says `Committing… — Ns · [Show Git Console](command:gongjubao.showConsole)`.

Red on a60e1025 (the bug-fix commit before option A): the console has no line until a command ends, and the notifications carry neither seconds nor a console link. The texts changed with the code in the same commits.


<a id="ut-tw-033"></a>
## UT-TW-033 — a filtered view's header tint, and the Log's colour per filter type

**Where:** `tools/filter-indicator.test.mjs:21` · **Covers:** REQ-TW-033

Pure, on `src/core/log/filters.ts`, the manifest and the stylesheets. `gongjubao.filteredView` and one `gongjubao.logFilter…` colour per Log filter type (branch, date, path, signature, text, user) are contributed with defaults for dark, light, high contrast and high contrast light, seven distinct defaults per kind. `filterTint` answers null unfiltered, the type's colour for chips of one type, the filtered colour for two types. `graph.css` tints `#toolbar` and `#columns` at 22 % under `body[data-filtered]`, `base.css` colours `.filter-chip[data-dimension]` from `--ij-filter`, and `tree.css` tints `.filtered` at 22 %. `emptyState` with hidden changes says *No conflicted files. The filter hides 3 changed files.* (1: *1 changed file*) with *Show All Changes* (`gongjubao.filterByConflicted`); with none hidden, *There are no changes*. Red first: no colour, no `filterTint`, no rule; the empty-page case red on b3220529 (it said there are no changes).

<a id="it-tw-033"></a>
## IT-TW-033 — a filtered view says so

**Where:** `tests/integration/default/filter-indicator.test.ts:16` · **Covers:** REQ-TW-033

Filter by Conflicted File on: the Changes page is sent `filtered: "Filtered: conflicted files only"` (the control: null before), and null again after it is off. With one changed file and the filter on, the empty page reads *No conflicted files. The filter hides 1 changed file.* and links Filter by Conflicted File (red on b3220529: *There are no changes: every file matches the last commit.*). A scope over every repository sends both Changes and Branches `filtered: null`. A Repositories search for `zz-no-such-repository` reads *Filtered: name contains zz-no-such-repository*, an empty one null. Red with `filtered()` answering null: the first and third cases failed.

<a id="e2e-tw-033"></a>
## E2E-TW-033 — a filtered view says so

**Where:** `tests/ui/filter-indicator.test.js:40` · **Covers:** REQ-TW-033

A real window. The Log page sent no chips: no tint, the toolbar named *Log filters. Not filtered* (the control). Sent a user chip: `body[data-filtered]`, the tint `--vscode-gongjubao-logFilterUser`, a gradient on the toolbar and the column header, the chip's border the user colour, the toolbar named *Log filters. Filtered: by robert.meier*. Sent a user and a branch chip: the tint is the filtered colour. With a changed file listed (the control), Filter by Conflicted File shows the strip *Filtered: conflicted files only* above the Changes rows, tinted, the tree named *Changes, Filtered: conflicted files only*, and the empty page *No conflicted files. The filter hides 1 changed file.* with *Show All Changes*; a click on it turns the filter off and the strip goes. Screenshots in Dark, Light and High Contrast: `.vscode-test/screenshots/tw033-log-user-*`, `tw033-log-two-*`, `tw033-changes-*`.

<a id="it-tw-010"></a>
## IT-TW-010 — the Git console can be copied and cleared

**Where:** `tests/integration/default/view-commands.test.ts:176` · **Covers:** REQ-TW-010 (the code also tags REQ-TST-054)

A rescan makes the extension run real git commands. The test empties the clipboard, runs **Copy Git Console to Clipboard**, and asserts something was copied that mentions a git command. It then runs **Clear Git Console**, puts a sentinel on the clipboard, copies again, and asserts the copy is shorter than before. It asserts "shorter", not "empty", because the console may record the copy command itself.

```mermaid
flowchart LR
  A["Rescan so git runs"] --> B["Copy console"]
  B --> C["Assert text names a git command"]
  C --> D["Clear console"]
  D --> E["Copy again over a sentinel"]
  E --> F["Assert copy is shorter than the first"]
```

<a id="it-tw-014"></a>
## IT-TW-014 — the worktree list is read only when it could have changed

**Where:** `tests/integration/default/reload.test.ts:77` · **Covers:** REQ-TW-014

Real repository, three tests. First, `git worktree add` followed by a rescan puts one fingerprint naming the new worktree into the repository state, which is what lets the view notice a worktree added in a terminal. Second, after the repository is quiet, a file is written and the git executor is observed: the save must trigger git activity (the control, so the test cannot pass against a dead extension) and none of it may be a `git worktree` command. Third, the git-directory watcher patterns include `worktrees/**`.

```mermaid
flowchart TD
  A["Quiesce repository"] --> B["Observe git executor"]
  B --> C["Write a file"]
  C --> D["Wait for git to see it, then quiesce"]
  D --> E{"Any git ran at all?"}
  E -->|"no"| F["Fail: the test proves nothing"]
  E -->|"yes"| G{"Any worktree subcommand?"}
  G -->|"yes"| H["Fail"]
  G -->|"no"| I["Pass"]
```

<a id="it-tw-016"></a>
## IT-TW-016 — a row menu acts on the repository under the cursor

**Where:** `tests/integration/multi-root/row-menu.test.ts:17` · **Covers:** REQ-TW-016

Multi-root workspace with three repositories and no scope filter. Fetch is invoked with the second repository, exactly as the row menu sends it, and the executor is observed: the fetches that ran must all be in the second repository's directory and there must be at least one. A second case passes a hash-shaped string to Fetch and asserts it was not read as a repository (zero fetches or one per repository, never a single wrong one). A third reads the manifest and asserts the ten operations plus Switch Branch are on the Repositories row menu, that Commit, Stage and Reset to Here are not, and that Switch Branch is an inline action. Containment, not an exact list, so adding a row action does not break the test.

```mermaid
flowchart TD
  A["Discover three repositories"] --> B["Observe git executor"]
  B --> C["Run Fetch with the second repository as argument"]
  C --> D{"Any fetch ran?"}
  D -->|"no"| E["Fail: the test proves nothing"]
  D -->|"yes"| F{"All fetches in the second repository only?"}
  F -->|"yes"| G["Pass"]
  F -->|"no"| H["Fail"]
```

<a id="it-tw-004"></a>
## IT-TW-004 — Filter by Repository narrows Changes to the picked repository

**Where:** `tests/integration/multi-root/repository-filter.test.ts:16` · **Covers:** REQ-TW-004, REQ-LOG-106

Multi-root workspace with three repositories. A new untracked file is written into each of two repositories, and the Changes view (which follows the same scope as the Log) is read until both files are listed; that is the control that shows the test could fail. Then `gongjubao.setRepositoryScope` is run with the quick pick answered for the second repository: only that repository's file may be listed. Running it again answering **All repositories** must list both again. The files and the scope are cleaned up afterwards. Before, the picker set only the Repositories list's own filter and the Changes tree kept every file. The Log is not read directly; the Changes view is the observable stand-in.

```mermaid
flowchart LR
  A["Two repositories each get a new file"] --> B["Control: both files listed"]
  B --> C["Filter by Repository: pick the second"]
  C --> D["Only the second repository's file listed"]
  D --> E["Filter by Repository: All repositories"]
  E --> F["Both files listed again"]
```

<a id="it-tw-021"></a>
## IT-TW-021 — the log follows the repository selection

**Where:** `tests/integration/multi-root/multi-root.test.ts:130`, `tests/integration/multi-root/log-stream.test.ts:75` · **Covers:** REQ-TW-021

Three repositories. The selection is set through the extension's own scope holder and the log is refreshed; the assertion is on where `git log` ran, because a tier-2 host has no webview to read rows from. With nothing selected it must read all three. With two selected it must read exactly those two and not the third. After clearing, it must read all three again. Only `git log` runs that started inside the refresh count: the executor tells observers when a run ends, and the previous case's walk of `docs` ending inside the window was counted as read for a selection without it (the suite's intermittent failure, on loaded machines). A fourth case makes that timing certain: `docs`' `git log` from an all-repositories refresh is held open (its `close` withheld through the executor's spawn) and released inside the next refresh, which selects only `app` and `sdk`. The walk is seen ending in the window (the control), and the selection still reads only `app` and `sdk`; with the old count, every run that ended in the window, the case fails (run once by hand). Only the Log's page reads count, the `git log` runs carrying `--decorate=full` (every route that gives the view rows uses it): the webview's signature lookup for rows already on screen (`log --no-walk=unsorted`, REQ-LOG-115) and the commit index (`log --name-only --stdin`) run in every repository on their own clock and read no page; counted, a lookup of `docs`' row from the page before, asked inside the next window, failed the suite in 2 of 3 release runs and 3 of 6 runs with every core busy (mrflake), and in the fourth case it was the lookup, not the walk, that got held. The M14 suite's "no walk after the first page" counts page reads the same way.

```mermaid
flowchart LR
  A["Clear scope"] --> B["Refresh log: git log in all three"]
  B --> C["Select two repositories"]
  C --> D["Refresh log: git log in those two only"]
  D --> E["Clear scope"]
  E --> F["Refresh log: all three again"]
```


The parked streams (second block): each of the three repositories gets a side branch of 3 000 commits whose dates interleave with the others'. With two rows a page, pages two to five finish no `git log` of their own, one stream per repository is parked after them, and the ten rows equal the paged route's (`streaming` off) row for row; the control that the merge alternates is that the ten newest come from all three side branches. A reload ends all three streams.
<a id="ut-pkg-024"></a>
## UT-PKG-024 — the Dev Container snippet is present and valid

**Where:** `tools/distribution.test.mjs:328` · **Covers:** REQ-PKG-024 (outside this area; test id assigned here by override)

Finds the `{ "customizations": … }` snippet in the README, parses it as JSON, and asserts it lists `wireless-cable.gongjubao`. A second case asserts that `<publisher>.<name>` from the manifest is that identifier, so the snippet cannot name an extension that does not exist.

<a id="ut-pkg-027"></a>
## UT-PKG-027 — the Commit container icon

**Where:** `tools/distribution.test.mjs:490` · **Covers:** REQ-PKG-027 (outside this area; test id assigned here by override)

The `gongjubao-commit` container icon is `assets/commit.svg`, not a borrowed codicon. That file is in the packaged file list snapshot `tests/vsix-files.snapshot`. The SVG uses `currentColor` and no hard-coded `fill` or `stroke` colour, so it follows the theme and the active state.

<a id="ut-tw-001"></a>
## UT-TW-001 / UT-TW-002 / UT-TW-003 — two containers, activation commands, keybindings

**Where:** `tools/toolwindow.test.mjs:88` (one describe carrying all three IDs; the same block is described once here and the other two entries point to it) · **Covers:** REQ-TW-001 (this entry), REQ-TW-002 ([UT-TW-002](#ut-tw-002)), REQ-TW-003 ([UT-TW-003](#ut-tw-003)). One nested test also carries `@covers REQ-TW-018, REQ-TW-019`.

A manifest read, with no host. Six tests:

- **Containers (REQ-TW-001).** The manifest contributes exactly the Git container in the panel and Commit in the Activity Bar, compared as a whole object so a container that moved home or went missing fails. Every container has at least one view, so neither appears empty.
- **Order of the views (REQ-TW-018, REQ-TW-019).** Git holds Repositories, Worktrees, then the Log, in that order, because a panel container renders its views as columns in declaration order. Commit holds Changes then History, which is where History lives.
- **Commands (REQ-TW-002).** `gongjubao.showGitPanel` and `gongjubao.showCommitView` are contributed commands.
- **Keybindings (REQ-TW-003).** They are bound to `alt+9` and `alt+0`, with `cmd+9` and `cmd+0` on macOS, and every keybinding has a `when` clause so none fires with no repository open.

<a id="ut-tw-002"></a>
## UT-TW-002 — the activation commands exist

**Where:** `tools/toolwindow.test.mjs:127` (the combined describe; test `contributes the two activation commands REQ-TW-002 names` at `:124`) · **Covers:** REQ-TW-002

Same block as [UT-TW-001](#ut-tw-001). The part that belongs to this ID asserts that Show Git Panel and Show Commit View are contributed commands. It does not run them: that Show Git Panel pressed twice returns focus to the editor is the planned IT-TW-002 below.

<a id="ut-tw-003"></a>
## UT-TW-003 — Alt+9 and Alt+0

**Where:** `tools/toolwindow.test.mjs:88` (the combined describe; tests at `:130` and `:139`) · **Covers:** REQ-TW-003

Same block as [UT-TW-001](#ut-tw-001). The manifest binds Show Git Panel to `alt+9` (`cmd+9` on macOS) and Show Commit View to `alt+0` (`cmd+0`), and every keybinding has a `when` clause. The clause's content is not checked, only that it exists. Whether the key opens the container in a clean profile is the planned E2E-CMD-003 below.

<a id="ut-tw-032"></a>
## UT-TW-032 — a running mutation is in the console while it runs

**Where:** `tools/console.test.mjs:391` · **Covers:** REQ-TW-032

`LiveLines` splits a running command's output into lines: a line ending in `\n` (or `\r\n`) is written as it completes, a line git redraws with `\r` keeps only its latest value, which `flush` writes once and not again until it changes, and `end` writes what is left. A counter finished with `\r` and then `\n` is written once. `formatLive` says `waiting for …` or `running…` under the entry's own head line. The executor tells a watcher (`watch`) of a mutation's start, its stderr and its stdout when no caller reads it, redacted and with its stream, and nothing of a read; a mutation queued behind another is reported with the command ahead (redacted) and starts with `waitedMs`.

A second block drives `LiveConsole`, which decides what the console writes and in which order: the command line once, then every line tagged `[git push]`: `→ running… (waited 2.4s)`, git's lines, `→ exit 0 in 4.1s` and the held-output line. A run that started at once gets its full command line with `→ running…`. Stdout's and stderr's unfinished lines are kept apart. A run cancelled while it waited ends with `→ cancelled while waiting`, one that could not start with `→ could not start: …`. While two run at once the tag names the repository. A repository's successful reads that end while its mutation runs are written after that mutation's end; a failed read and another repository's read are written at once. All 7 cases failed before `LiveConsole` existed.

A third block caps what is held: with a cap of 3, the third held read writes all three at once, and the next is held again; `drop` (a `follow` disposed) ends a run with its unfinished line and `→ no longer followed`, then writes what it held. A fourth, in `tools/multi-commit.test.mjs`, has the row of a push that Commit's Cancel kept from starting say `abc1234  1 file — not pushed: Commit was cancelled` with `ok` true, so the notification is `info`. All three cases failed on f0f343f9.

<a id="ut-tw-031"></a>
## UT-TW-031 — Worktrees is a view of the Git panel, beside Repositories

**Where:** `tools/toolwindow.test.mjs:71` · **Covers:** REQ-TW-031

A manifest read. The Git panel's views are Repositories, Worktrees and the Log in that order, with `initialSize` 1, 1 and 7; no container is called `gongjubao-worktrees` and no views are contributed to one. Both cases failed on the manifest before the change.

<a id="ut-tw-004"></a>
## UT-TW-004 — repository scope is a filter, never a container

**Where:** `tools/toolwindow.test.mjs:148` · **Covers:** REQ-TW-004

Unit test of the scope functions on three rows from three repositories (one nested inside another). With no scope (`ALL_REPOSITORIES`) `applyScope` returns every row and `scopeRoot` is null. Scoping to one repository returns the very same row objects in the same order, so it filters and does not regroup. Clearing returns exactly the original list. A scope naming a repository that is no longer open reconciles to all repositories, and a scope that still exists is returned unchanged. The picker describes the unscoped state as `All repositories`, so nothing has to be chosen first.

<a id="ut-tw-005"></a>
## UT-TW-005 — repository colour is derived from the path

**Where:** `tools/toolwindow.test.mjs:187` and `:465` · **Covers:** REQ-TW-005

Unit test of `deriveIdentities`, `assignSlots` and `hashPath`. The same list gives the same colour slots on every run. The slot comes from the repository path, not its position in the list, so a reversed list gives the same pairs. Two repositories get two distinct slots. Every slot is inside the palette (`BADGE_SLOTS`). The hash is deterministic and differs between two paths, which is what lets two windows agree. With more repositories than slots, colours are reused and every repository still gets one. Whether the stripe is distinct in the rendered log is the planned E2E-LOG-030.

The second block covers `codeSpan`, which the Repositories, Changes and Worktrees tooltips use for every path and ref name they show: an ordinary name gets one backtick, a name with a backtick inside gets a longer fence so the Markdown after it stays text (measured first: a file named ``notes`[Open the report](https://evil.example/x)`.txt`` rendered a link), a name starting or ending with a backtick is padded as CommonMark expects, and a source check holds the three views to it (for Worktrees, `src/core/branches/manage.ts`).

<a id="it-tw-005"></a>
## IT-TW-005 — the Log names each row's repository with more than one, and none with one

**Where:** `tests/integration/multi-root/log-root-names.test.ts:25`, `tests/integration/default/log-settings-live.test.ts:63` · **Covers:** REQ-TW-005

`multiRoot` (three repositories, `app`, `sdk`, `docs`): the Log's settings list the three repositories in the host's order, each labelled with its folder's name and in three different colour slots; every row of the first page carries the index of a repository, git finds the row's commit in that repository and in no other, and rows come from all three. `default` (one repository, the control that the label has one): the settings list no repository and no row carries one. Before: `log.showRootNames` was read and sent, and nothing drew it.

<a id="e2e-tw-005"></a>
## E2E-TW-005 — the Log's Repository column: one width, every name readable, the subjects in line

**Where:** `tests/ui/log-repository-column.test.js:113` · **Covers:** REQ-TW-005, REQ-LOG-020

A real Log page, given by `postMessage` what the host sends for three repositories (`app`, `gongjubao-sdk`, `docs`, the last in colour slot 3, `charts.orange`; IT-TW-005 checks the host's half): the settings with the three, and six rows naming one each, the first with a branch and a tag. With the references inline and on the left, at 300, 420 and 826 px: every subject starts at the same x (±0.5 px), every Repository cell has the same width, a bar of at least 2.5 px inside the cell, at least one character of the name readable (counted glyph by glyph, a glyph counting only when it ends before the ellipsis' own width at the visible right edge), `aria-hidden`, the path as its tooltip, and the row's label says *in <name>*; the three bars have three colours; the header's first title is *Repository* and each title starts over its column (±1 px). In Default High Contrast and Default High Contrast Light every bar's computed colour is not transparent (red without the foreground fallback: the orange bars were `rgba(0, 0, 0, 0)`). Logged for a visual check: the column's width, the characters shown, and Author's width with and without the column. Before (b6078507): no column (the name started the Subject cell); after the column first went in, the bar sat left of the cell and was cut off (the shared lane-gap rule), which the bar check now catches. The host's rows come back with *Refresh Log*.

<a id="ut-tw-034"></a>
## UT-TW-034 — the Log names a repository once per run of its rows, and pins the name while it scrolls

**Where:** `tools/toolwindow.test.mjs:226` · **Covers:** REQ-TW-034

Unit test of `continuesRun`, `repositoryPin` and `SLOT_COLOURS` in `src/core/workspace/identity.ts`, on ten 20 px rows (four in one repository, one in another, five in the first again). A row starts a run where its repository differs from the row above. Nothing is pinned while the top row is a run's first row starting at the top. Inside a run the top row's name is pinned at offset 0; with the run's last row at the top the offset moves the name up with that row, also for a run of one row. No rows, no row height or no repository pins nothing. The palette has one `charts.*` token per slot, and the Repositories view and the Log page both index `SLOT_COLOURS` and hold no palette of their own. Red before the change: the three functions and the shared palette did not exist.


<a id="ut-tw-010"></a>
## UT-TW-010 — every git command is logged

**Where:** `tools/console.test.mjs:48` · **Covers:** REQ-TW-010

Unit test of `formatEntry` and `formatDuration`, the code that turns an executor record into a console line. A line carries the `HH:MM:SS.mmm` time, the repository label, the full `git` argument line, the exit code and the duration. The argument line is printed exactly as passed so it can be re-run in a terminal. Stderr is printed indented underneath. A probe that fails with exit 128 (the `git show:0:<path>` that VS Code's quick diff runs for every file) reads `asked and answered no` while still printing the command and git's own words. A probe that succeeds, and a real command that fails, do not get that note. Credentials arrive redacted from the executor and the console does not reconstruct them. A cancelled command reads `cancelled after` and not `exit 128`. Durations print as `120ms` and `2.4s`. A run in a review-mode dry run's sandbox starts with `dry run:`, and only that one. The observer at the executor that guarantees nothing runs unlogged is tested in `tools/git-core.test.mjs:772`, which carries no test ID in its title.

an entry whose run ended while a process git started still held its output (`heldOpen`) ends with the line *git exited; a process it started still holds its output*, after git's own lines; an ordinary entry has no such line.

<a id="e2e-tw-034"></a>
## E2E-TW-034 — the Log names a repository once per run, with one bar, and pins the name while scrolling

**Where:** `tests/ui/log-repository-column.test.js:208` · **Covers:** REQ-TW-034

A real Log page, given by `postMessage` three repositories and 120 rows: 50 in `app` (slot 0, `charts.blue`), 10 in `gongjubao-sdk` (slot 1, `charts.green`), 60 in `docs` (slot 3, `charts.orange`). At the top: only each run's first row shows its name, no name is pinned, every bar is the row's full height and meets the next row's bar (±0.5 px), its computed colour equals the slot's `charts.*` token resolved in the page (the token the Repositories view's icon uses, UT-TW-034), and every row's label says *in <name>*. Scrolled to 10.5 rows: `app` is pinned at the list's top (±0.5 px), over the top row's Repository cell, `aria-hidden`, in the run's colour, and no row shows a name but the next run's first. At 49.5 rows the pin is half a row above the top and row 50 shows its name; at 50 rows nothing is pinned; at 52 rows `gongjubao-sdk` is pinned. A second case at 826 px: the same repository posted again with another label and slot, and the pin shows the new name in the new slot's colour (red before: it kept `app` in blue); Author's left edge dragged 600 px (pointer events, no pointerup) until the Repository cell gives way (the control), and the pin keeps the cell's x and width during the drag (red before: 95 px over a 51.6 px cell). Screenshots `E2E-TW-034-top.png`, `E2E-TW-034-pinned.png` and `E2E-TW-034-boundary.png` in `.vscode-test/screenshots`. Before (20b6c190): every row showed its name and a 14 px bar.


<a id="it-tw-011"></a>
## IT-TW-011 — Show Git Console

**Where:** `tests/integration/default/notifications.test.ts:335` · **Covers:** REQ-TW-011

With the panel closed, no visible editor is the "GongJuBao Git Console" output (the control). **Show Git Console** puts it on screen: the output panel's editor is one of `visibleTextEditors` while it shows (measured, VS Code 1.141), so tier 2 can see it without a window.

<a id="ut-tw-013"></a>
## UT-TW-013 — the repository and worktree lists are searchable

**Where:** `tools/log-details.test.mjs:568` · **Covers:** REQ-TW-013

Unit test of `searchList`: a case-insensitive substring match (`sdk` finds both `app-vendor-sdk` and `SDK`), an empty or blank query is no filter rather than no matches, no fuzzy matching (`avs` finds nothing), and no match returns an empty list without throwing.

<a id="ut-tw-014"></a>
## UT-TW-014 — when the worktree list is stale

**Where:** `tools/state.test.mjs:455` · **Covers:** REQ-TW-014

Unit test of `worktreesCouldHaveChanged` and `worktreeSignals`. The list is stale before the first read; not stale when only working-tree status changed; stale when a worktree is added, removed or has its HEAD moved, when the branch moves or goes detached, and when the repository set changes. A last case asserts the signal carries only root, branch, detached and worktrees, which is what stops a status change from counting.

<a id="ut-tw-015"></a>
## UT-TW-015 — title-bar actions declare an icon

**Where:** `tools/menus.test.mjs:425` (explained in the comment at `:398`) · **Covers:** REQ-TW-015

Tests the manifest rule `checkMenuContributions` with synthetic manifests, so the rule can be seen to fail. A `navigation` action with no icon is rejected ("declares no icon"). The same action with a codicon icon passes. An icon that is not a codicon (a PNG path) is rejected. A non-navigation action asks for nothing. The real manifest passes, with a control that the navigation list is not empty. Every title-bar icon's command has a non-empty, resolved title, because the title is the tooltip.

<a id="ut-tw-016"></a>
## UT-TW-016 — the repository a row menu names

**Where:** `tools/toolwindow.test.mjs:384` · **Covers:** REQ-TW-016

Unit test of `repositoryRootOf`, the single place that decides whether a command argument is a repository row. A row object with a known root gives that root. No argument (title-bar call) or null gives nothing. A branch name or commit hash gives nothing, so the row menu can never merge a branch called `/w/app`. An object with an unknown or non-string root, or `{}`, gives nothing, so a stale row selects nothing. With no repositories open, everything gives nothing.

<a id="ut-tw-017"></a>
## UT-TW-017 — what the branch switcher offers

**Where:** `tools/branches.test.mjs:454` · **Covers:** REQ-TW-017

Unit test of the two decisions behind the Switch Branch picker. `createOffer` returns the trimmed name when it is not an existing branch and git would accept it, and nothing for an existing name, empty or blank text, or a name git refuses. `switchableRefs` keeps local and remote branches and drops tags, since checking out a tag detaches HEAD and belongs to another flow.

<a id="ut-tw-018"></a>
## UT-TW-018 — when to arrange the default layout

**Where:** `tools/toolwindow.test.mjs:428` · **Covers:** REQ-TW-018

Unit test of `shouldArrange` and two constants. It arranges when the flag is undefined, and not when it is exactly `true`. Any other value (`false`, `null`, `0`, `''`, `'true'`, `{}`) arranges again, so a corrupt flag is not a lock-out. `GIT_CONTAINER` is `workbench.view.extension.gongjubao-git`, the command read out of a running host (a `.focus` suffix is the pattern for a view and opens nothing for a container), and the flag key contains `gongjubao`.

<a id="ut-tw-020"></a>
## UT-TW-020 — opening Commit opens Git

**Where:** `tools/linked.test.mjs:27` · **Covers:** REQ-TW-020

Unit test of the visibility state machine in `core/workspace/linked.ts`, folding scripts of `[view id, visible]` events. The half-to-container table equals the manifest's containers and views. A Commit view appearing asks for Git to be revealed, once; a Git view appearing asks for nothing; with `openGitWithCommit` false nothing is revealed; the setting is declared as a boolean, default `true`, and is in `START_HERE`. Revealing does not bounce back, and a second view of the same half is no change. Collapsing one view of a half that is still showing does nothing. Nothing is ever hidden, whichever half goes away, even with both halves open. A view outside the pair (the Explorer's file tree) is ignored; Worktrees is a view of the Git half since REQ-TW-031. Reveal commands are `workbench.view.extension.gongjubao-git` and `…gongjubao-commit`.

```mermaid
flowchart TD
  A["Event: view id and visible flag"] --> B{"View in the pair?"}
  B -->|"no"| C["No action"]
  B -->|"yes"| D{"Half's overall visibility changed?"}
  D -->|"no"| C
  D -->|"yes, now hidden"| C
  D -->|"yes, now visible"| J{"Commit half, and openGitWithCommit on?"}
  J -->|"no"| C
  J -->|"yes"| E{"Git half already visible?"}
  E -->|"yes"| C
  E -->|"no"| F["Action: reveal Git"]
```

<a id="ut-tw-021"></a>
## UT-TW-021 — the log shows the repositories that are selected

**Where:** `tools/log-scope.test.mjs:17`, `:73`, `:131` and `:181`, `tools/log-multistream.test.mjs:42` (five describes with this ID) · **Covers:** REQ-TW-021

Three groups of unit tests.

- **The selection is a set, and nothing selected means everything** (`:17`): an empty selection widens to all repositories; a selection narrows to exactly those; a stale root cannot select a ghost; one repository of a selection closing keeps the survivors, and all-stale falls back to all; `scopeRoot` is null for several selected; two different multi-selections are told apart, including one extending the other; filtering keeps rows unshaped and in order; a multi-selection is named `2 repositories`.
- **Merging several repositories into one page** (`:73`): `mergePages` orders by instant, not timestamp text (offsets matter), takes the skip/limit window from the merged order and not per repository, keeps page order for equal timestamps, sorts an unreadable date last, and drops an empty repository without dropping the others.
- **Which repositories a surface is reading** (`:131`): `repositoriesInScope` returns all for no selection, exactly the selected ones in declared order, all when the selection matches nothing, the survivors on partial staleness, an empty result for an empty workspace, and matches the root repository whose workspace path is the empty string.


The k-way merge (`:181`): a repository whose dates run backwards keeps git's order — the child stays above its parent, where the sort used before M14 put the parent first (the control); for monotonic repositories the merge equals that sort in 500 random cases; pages of any size join into the whole merge with no row twice or missing and each repository in git's order (300 random cases, dates in any order); `nextSource` picks the latest head, the first repository on a tie and an unreadable date last. `MultiStream` (`log-multistream.test.mjs`, over a fake executor): page after page it gives the paged route's merge; with ten repositories it starts eight streams and pages the other two; a stream that fails is topped up from `--skip` from that repository's position and paged from then on, no row lost.
<a id="ut-tw-022"></a>
## UT-TW-022 — Repositories declares the smaller share of the Git panel

**Where:** `tools/linked.test.mjs:148` · **Covers:** REQ-TW-022

A manifest read. `initialSize` of `gongjubao.repositories` is greater than 0 and smaller than the Log's, and the Git container is one of this extension's own containers, which is the host's condition for honouring `initialSize`. A view moved into someone else's container would silently stop being sized.

<a id="ut-tw-023"></a>
## UT-TW-023 — repositories in a readable order

**Where:** `tools/toolwindow.test.mjs:460` · **Covers:** REQ-TW-023

Unit test of `orderByLabel`. `zebra`, `alpha`, `Mango` come out as `alpha`, `Mango`, `zebra` (locale compare, not code point). The order follows the displayed label even when absolute paths order the other way. The caller's list is not mutated.

<a id="it-tw-013"></a>
## IT-TW-013 — searching the Repositories and Worktrees views

**Where:** `tests/integration/multi-root/worktrees.test.ts:14` · **Covers:** REQ-TW-013

Runs in the multi-root workspace (label `multiRoot`), three repositories rather than the requirement's twenty: what is asserted, exact narrowing and full restore, shows as well with three. **Search Repositories** with the second repository's label leaves exactly that repository among the view's rows (read through the extension's `repositoriesView` API); a query nothing matches leaves none (the control); an empty query brings all three back. **Search Worktrees** with the second repository's root leaves only its group; nothing for a non-matching query; all groups when cleared. Both searches are cleared after the block.

## Planned tests, not implemented

These IDs are named by the requirements and exist nowhere in the code. Where the claim is covered by a differently-titled test, that is noted.

| ID | Requirement | What it would test |
|---|---|---|
| IT-TW-001 | REQ-TW-001 | The two containers exist in a live host in the arrangement REQ-TW-018 requires. The manifest side is covered by [UT-TW-001](#ut-tw-001) and by E2E-TST-030. |
| E2E-TW-001 | REQ-TW-001 | The same in the rendered chrome. E2E-TST-030 does this under another ID. |
| IT-TW-002 | REQ-TW-002 | Running Show Git Panel twice returns focus to the editor. Only the contribution of the command is tested, in [UT-TW-002](#ut-tw-002). |
| E2E-CMD-003 | REQ-TW-003 | In a clean profile, Alt+9 opens the Git container. Only the binding is tested, in [UT-TW-003](#ut-tw-003). |
| IT-TW-004 (rest) | REQ-TW-004 | With three repositories and nothing selected, every surface shows all of them (the Log's and Changes' narrowing through Filter by Repository… is in [IT-TW-004](#it-tw-004)). The pure scope rules are in [UT-TW-004](#ut-tw-004). |
| IT-LOG-030 | REQ-TW-004 | The log shows commits from all three repositories with no repository selected. |
| IT-CMT-016 | REQ-TW-004 | The changes tree shows files from all repositories in one path-shaped tree. |
| UT-LOG-005 | REQ-TW-005 | Colour stripe per repository. The slot derivation is covered in [UT-TW-005](#ut-tw-005). |
| E2E-LOG-030 | REQ-TW-005 | Two repositories give two distinct stripe colours, identical after reload and in a second window. |
| IT-NTF-011 | REQ-TW-011 | Clicking Show details in console on a failed merge reveals that merge's console entry. |
| IT-TW-012 | REQ-TW-012 | The console exposes no input and ignores keystrokes other than selection and copy. Coverage is marked "not yet" in traceability. |
| E2E-TW-015 | REQ-TW-015 | The Repositories, Worktrees and Commit title bars render icons only, each with a hover tooltip. |
| E2E-TW-016 | REQ-TW-016 | Right-click Fetch on the second of three repositories in the rendered UI. |
| IT-TW-017 | REQ-TW-017 | Typing an existing branch name and pressing Enter checks it out; a new name offers and creates it. |
| IT-TW-018 | REQ-TW-018 | A clean profile shows the Git container open in the panel; a moved view stays moved after restart; the restore command returns it. |
| E2E-TW-018 | REQ-TW-018 | The same in the rendered chrome. E2E-TST-030 covers the panel and pane order without the ID. |
| IT-TW-019 | REQ-TW-019 | History is in the Commit container below Changes and not in the Git container. Covered by the manifest test in [UT-TW-001](#ut-tw-001) and by E2E-TST-030, under other IDs. |

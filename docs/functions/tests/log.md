# Log and commit graph — tests

Back to [the reference](../REFERENCE.md#log-and-commit-graph).

<a id="ut-log-001"></a>
## UT-LOG-001 — lanes and edges follow the true parent set

**Where:** `tools/log.test.mjs:32`, `tools/log-column.test.mjs:83` · **Covers:** REQ-LOG-001, REQ-LOG-002

Pure-function checks on the graph layout: it takes `{hash, parents[]}` records and returns a lane per commit plus edge segments. A linear history is one straight lane; a merge gets one lane per parent that converges again at the merge base; an octopus merge (including five parents) draws every edge, one segment per parent; a criss-cross merge labels both crossing lines so the crossing is attributable. Edges that merely pass a row are drawn, a segment lands in the lane its target really occupies, freed lanes are reused instead of growing without bound, two commits sharing a parent do not open a duplicate lane, a segment runs off the bottom when its target is not on the page, and empty / single-root histories do not throw. A second block in `log-column.test.mjs` checks `isMergeCommit`: a two-parent commit is a merge; a one-parent commit (even with lines passing it) and a root commit are not. The rendered side of that is `E2E-LOG-001`. A commit with 2, 16, 66 or 500 parents has a segment for each parent. On a page of 1000 commits where one has 50 000 parents, at most 500 parents and lanes are drawn, the row has the number of the other parents, and the first parent of each commit keeps its segment. Red first: 50 million segments.

Test blocks with this ID:

- `tools/log.test.mjs:31` — lanes and edges follow the true parent set
- `tools/log-column.test.mjs:82` — merge rows are distinguishable

<a id="ut-log-002"></a>
## UT-LOG-002 — layout is a pure function, fast enough to run on every page

**Where:** `tools/log.test.mjs:183` · **Covers:** REQ-LOG-002

Checks that the layout module imports without a VS Code host and returns plain data, and that 10 000 commits lay out completely, with lanes reused. How the cost grows with the commits is [IT-LOG-002](#it-log-002), under the `perf` label (the ratio read 13.09 against 12 here once, under load). The requirement's own 200 ms is the perf gate's (`graphLayout` in `npm run check:perf`): an absolute bound here read 556 ms at load 30, and that the layout is deterministic: the same input always gives the same lanes.

<a id="ut-log-003"></a>
## UT-LOG-003 — ref chips survive High Contrast and colour blindness

**Where:** `tools/log-view.test.mjs:166`, `tools/log-column.test.mjs:159` · **Covers:** REQ-LOG-003

Checks the decoration parser behind ref chips, and that the HEAD chip is filled with `gitDecoration.modifiedResourceForeground` in `graph.css` and written in `--ij-head-chip-foreground`, black or white by `textOn`, at 4.5:1 or more on Dark+'s, Light+'s and High Contrast's fills. Full `%D` decoration is parsed into the four kinds (HEAD, local branch, remote branch, tag); a detached HEAD (bare `HEAD`, no arrow) is read; every kind carries a non-colour cue (glyph plus accessible label) so chips survive High Contrast and colour-vision deficiency; an undecorated commit gives nothing; an unmodelled ref namespace is named rather than dropped; a bare `refs/tags/` entry is a tag; unicode branch names and slashes in names survive; stray separators do not produce empty chips.

`fullRefsPlacement` (`src/core/log/column.ts`): the strip with a row's whole ref names starts at the chips' cell and never moves left, never starts before the row's text, and gets the width from its start to the row's end (names wider than that wrap and are cut there); a row with no text side gets 0. Red first: the four cases failed against the earlier version, which moved the strip left.

<a id="ut-log-004"></a>
## UT-LOG-004 — the chip toggles

**Where:** `tools/log-view.test.mjs:264` · **Covers:** REQ-LOG-004, REQ-LOG-006

Checks the chip toggles. Compact mode collapses to the first chip plus a count of the rest; with the toggle off all chips show and an overflow of zero is never rendered; turning tag names off hides tag chips and nothing else. Chips always sit after the subject (removed the references-on-the-left layout).

`RefsOpening`, with the same clock: the popup opens after the pointer was on `+N` for 150 ms, not at 149 ms, one time. A pointer that only crosses `+N` opens nothing, and each `+N` has its own 150 ms.

`RefsHover` (`src/core/log/refs-hover.ts`), how long the popup of `+N` stays open, with a fake clock: open while the pointer is on `+N` or in the popup, closed 500 ms after it left both and not at 499 ms, kept when the pointer comes back in time, not put off by a pointer that moves about outside. From a right-click on a name it waits for the page to get the keyboard or the pointer back.

<a id="ut-log-008"></a>
## UT-LOG-008 — collapsing linear runs

**Where:** `tools/log-view.test.mjs:571` · **Covers:** REQ-LOG-008

Checks `linearRuns`. A 50-commit linear run collapses to one segment labelled 50 (the requirement's acceptance); a commit carrying a ref is never swallowed; a run of two or fewer is left alone; collapsing never crosses a merge; an empty history is fine.

<a id="ut-log-009"></a>
## UT-LOG-009 — what the graph asks git for

**Where:** `tools/log-view.test.mjs:400`, `tools/log-view.test.mjs:506` · **Covers:** REQ-LOG-009

Checks `graphArgs`, the `git log` argument builder. It asks for the order it means (`--date-order` or `--topo-order`) instead of git's default, adds `--first-parent` / `--no-merges` only when on, pages with `--skip` (which does not lose branches, unlike a parent-hash cursor), terminates options with `--end-of-options` before revisions and asks for full decoration, and keeps the record format and its field list in step. A second block: `streamGraphArgs` is the page's argument list without `--skip` and `--max-count`, and leaves a path spelled like the option after the terminator alone; `LogStream`, against a fake executor, reads one page ahead and then parks git until that page is taken; ends a page short only at the true end of history, and marks a page from a process that died early as incomplete; and serves only its own walk at its own position, ending by itself when left idle. With no `--end-of-options` in the arguments (`filterArgs` mocked to write nothing, which no real query does), the streamed walk still drops `--max-count=1` and keeps every other argument (rel1117; before, `indexOf` gave -1 and `slice(-1)` carried the last argument, `--max-count=1`, past the filter).

<a id="it-log-009"></a>
## IT-LOG-009 — the Log's pages from one parked process

**Where:** `tests/integration/default/log-stream.test.ts:72` · **Covers:** REQ-LOG-009

M3, in the default workspace with twelve commits on `main`, a side branch of 3 000 commits made with `git fast-import` (more output than a pipe holds, so the stream is still alive after its first page) and two rows a page. Five pages drawn from the stream (no `--skip` invocation seen) are the same rows as five pages drawn with the stream's idle timeout at zero, where every page after the first comes from `--skip` (the control: at least four `--skip` pages seen). After the first page exactly one `git log` runs in the repository, found by `pgrep` and the process's working directory; it is gone after a text-filter change (an indexed filter takes the hash route, and the stream still ends), after a ref the drawing did not see, after a short idle timeout and after the view is disposed. And a parked stream killed with SIGKILL is followed by four pages from `--skip`: the rows on screen are `git log --date-order --all` in order, none lost or repeated.

<a id="ut-log-020"></a>
## UT-LOG-020 — the column set and its persistence

**Where:** `tools/log-details.test.mjs:54` · **Covers:** REQ-LOG-020, REQ-LOG-021

Checks the column model. Subject, Author, Date and Hash are rendered; any column except Subject can be hidden; toggling twice returns to the start; a layout stored by an older build is reconciled (missing columns added, removed ones dropped); no stored layout at all still works. the header's right-click menu is VS Code's own, so the manifest's `webview/context` entries for `logColumns` are `COLUMN_MENU` in its groups and order, titled Show/Hide Author, Date and Hash Column and Reset Column Order and Widths, each hidden from the palette, Subject never offered; `columnContext` hands the `when` clauses which columns show, and `columnMenuMessage` turns an item into the `toggleColumn` or `setColumnLayout` the drawn menu posted, refusing a Show of a shown column (a Hide of a hidden one), another section's context, a command not in the table and a state that is not a boolean (red on 5da3a459: the table did not exist).

<a id="ut-log-022"></a>
## UT-LOG-022 — author and committer differing is marked

**Where:** `tools/log-details.test.mjs:143` · **Covers:** REQ-LOG-022

Checks the author-versus-committer marker. A commit whose committer is somebody else is marked; an ordinary commit is not; the comparison is by email, so a renamed identity is not treated as a different person.

<a id="ut-log-023"></a>
## UT-LOG-023 — date presentation

**Where:** `tools/log-details.test.mjs:168` · **Covers:** REQ-LOG-023

Checks date presentation. Absolute and relative formats exist; relative counts back in the largest unit that fits; the full ISO timestamp is always kept for the tooltip; an unparseable value is returned unchanged rather than turned into a plausible wrong date; a future-dated commit does not count backwards.

<a id="ut-log-030"></a>
## UT-LOG-030 — five dimensions, combining conjunctively

**Where:** `tools/log-filters.test.mjs:30` · **Covers:** REQ-LOG-030

Checks the five filter dimensions. Each produces a chip in the specification's phrasing (`on`, `by`, `made between … and …` / `made since` / `made until`, `for`, `containing`), a branch by its short name (`refs/heads/feature/a` reads `feature/a`); the empty set shows no chips and counts as no filter; removing a chip removes exactly its dimension; `filterArgs` asks for every ref when none is selected, puts paths after `--`, and terminates options before refs. Dimensions combine with AND, as git does.

<a id="ut-log-031"></a>
## UT-LOG-031 — Regex and Match Case, and a pattern that does not compile

**Where:** `tools/log-filters.test.mjs:99` · **Covers:** REQ-LOG-031

Checks the text filter flags. `-i` is added only when Match Case is off (case-sensitive is git's default); `--fixed-strings` only when Regex is off; an invalid pattern such as `[` is reported as an error message instead of being handed to git (which would fail with no output, indistinguishable from "nothing matched"); validation never throws. A regex is given to git in the Perl syntax or in the extended syntax, with `\d`, `\s` and `\w` spelled out in the second. A pattern that git reads in another way is refused, and an author beside a regex is text. A reference to a group (`\1`, `\k`) and a code from `\x80` are refused too: git reads them in another way. A probe that failed for another reason than the pattern is told apart by the message of git.

<a id="ut-log-032"></a>
## UT-LOG-032 — the empty state, and a restored filter that says so

**Where:** `tools/log-filters.test.mjs:172` · **Covers:** REQ-LOG-032, REQ-LOG-036

Checks the empty state and the restore notice. The strings `No commits matching filters` and `Reset filters` are the verified reference ones; a restored filter set produces a visible notice naming the filters, and no notice when there is no filter.

<a id="ut-log-033"></a>
## UT-LOG-033 — the branch visibility picker

**Where:** `tools/log-filters.test.mjs:189` · **Covers:** REQ-LOG-033

Checks the branch visibility picker model. It has the six sections (Favourites, HEAD, Local Branches, Remote Branches, Tags, Recent) with the specification's labels; a ref appears in every section it qualifies for; empty sections are dropped; search is a case-insensitive substring; several refs give the union of their history. The same block also holds the exclusion checks that `UT-LOG-034` is named for: exclusion uses the `^ref` sigil rather than `--not`, a ref cycles through included, excluded and unset, and an excluded ref shows in its chip.

<a id="ut-log-035"></a>
## UT-LOG-035 — a second log tab with its own filters

**Where:** `tools/log-filters.test.mjs:361` · **Covers:** REQ-LOG-035

Source-level checks for the second log tab. `gongjubao.openAnotherLogTab` opens an editor-area webview panel rather than a second sidebar view, gives the new tab its own `GraphView` rather than reusing this one, and restricts the panel's local resources to the build output like the sidebar view does.

<a id="ut-log-040"></a>
## UT-LOG-040 — the four highlighters

**Where:** `tools/log-filters.test.mjs:243` · **Covers:** REQ-LOG-040

Checks the highlighters. Exactly four are offered (My Commits, Merge Commits, Current Branch, Not Cherry-Picked Commits); `git cherry` output is read the right way round (`-` means already upstream); only highlighters that are switched on apply; with an unknown own email no commit is claimed as "mine"; an ordinary commit is not marked as a merge.

<a id="ut-log-050"></a>
## UT-LOG-050 — details content, and the signature that must not lie

**Where:** `tools/log-details.test.mjs:203` · **Covers:** REQ-LOG-050

Checks signature parsing for the details pane. An unsigned commit (`%G?` = `N`) shows nothing at all rather than a false negative; a good signature reports its signer; `could not be checked` (`E`) stays distinct from `BAD`; a code from a future git renders nothing.

<a id="ut-log-051"></a>
## UT-LOG-051 — containment, computed on demand and collapsed past six

**Where:** `tools/log-details.test.mjs:249` · **Covers:** REQ-LOG-051

Checks containment helpers. `containedRefsArgs` asks git for full refnames across every ref with the hash attached to the flag; a detached-HEAD line is dropped; the list collapses past six entries and reports how many it hid. The code comment in `view.ts` states that nothing calls these yet, so this tests helpers rather than a visible feature.

<a id="ut-log-052"></a>
## UT-LOG-052 — a linkified message

**Where:** `tools/log-details.test.mjs:277` · **Covers:** REQ-LOG-052

Checks `linkifyMessage`. Only the first 4096 characters are searched for issue keys (webharden): a key after 5000 characters is not linked. The pattern runs through `issueMatches` under a 50 ms limit (webfollow): `(x+)+$` on thirty `x`s and a `!` gives no links, calls `onTimeout` once, while the control, the same pattern on the plain path on 25 characters, runs past it; a bad pattern is `invalid`, not `timedOut`; without a matcher (the webview's case) there are no issue links. A non-string pattern (an array from a settings file, which would stringify to `(x+)+$`) gives no links and no timeout, and `(?=(x*))` on 4096 characters yields at most 256 matches. A commit hash in a message becomes a link; an issue id becomes a link through the configured pattern and URL template; the result is ranges, not markup; a user-typed bad pattern does not throw; words that merely look like hashes are ignored; a configured issue wins over an overlapping hash. The code comment in `view.ts` states the pane computes these links but does not render them yet. The cases that expect matches pass `issueMatches` a 10 s limit (`roomy`); the cases about the limit keep the shipped 50 ms. Under 160 busy loops the 256-cap case returned no matches (`timedOut`) in 3 of 10 runs before, 0 of 10 after. A message with 125 000 words that look like hashes gives all its links at once, because a hash is compared only with the issue links. `withinLimit` stops a regular expression that runs past its limit and gives null. Otherwise it gives the result, or throws the error of the function.

<a id="ut-log-053"></a>
## UT-LOG-053 — what a selection of commits means

**Where:** `tools/log-details.test.mjs:379` · **Covers:** REQ-LOG-053

Checks `selectionMode`. Exactly two commits give the compare mode (Compare Versions offered); three do not; one and none are handled; the same commit selected twice counts as one.

<a id="ut-log-060"></a>
## UT-LOG-060 — the changed-files tree

**Where:** `tools/log-details.test.mjs:406` · **Covers:** REQ-LOG-060, REQ-LOG-063

Checks the changed-files tree. `--name-status -z` is parsed including the three fields of a rename, and the one path of a merge that renames (`RM`); an empty commit and a truncated stream do not throw; grouping by directory builds a tree; flat mode gives full paths, not a one-level tree; the list can be restricted to filtered paths, and no filter means no restriction.

<a id="ut-log-132"></a>
## UT-LOG-132 — a changed file's box: its letter, its colour and a rename's old name

**Where:** `tools/log-details.test.mjs:823` · **Covers:** REQ-LOG-132

M, A, D and R are their own letter and the modified, added, deleted and renamed colour; `R100` is R, never git's score, with its old name. A copy (`C75`) is C in the added colour with its source; a type change (T) is modified. A rename parsed from git's own `--name-status -z` output keeps its old name.

<a id="ut-log-061"></a>
## UT-LOG-061 — per-file actions, per-parent diffs, preview placement

**Where:** `tools/log-details.test.mjs:460` · **Covers:** REQ-LOG-061, REQ-LOG-062, REQ-LOG-070

Checks the per-file action set. Every action the requirement names is offered; Compare with Local is disabled for a file not in the working tree; opening and annotating are disabled for a file the commit deleted; a merge is diffed against one parent at a time, unambiguously; only the three preview placements (bottom, right, off) are accepted. the menu is VS Code's own, so the manifest's `webview/context` entries for `logFile` are `FILE_MENU`, one per action in `FILE_ACTIONS`' order, under titles that are the rows' words; I43: one word per action with the History's row menu, so Show Diff for This Commit, Show File at Revision, Blame Revision and Save Patch for This File… are the History's commands (`showCommitDiffForFile`, `showFileAtRevision`, `historyBlameRevision`, `historySaveFilePatch`, each contributed to both sections), the History's revert reads Revert This File's Changes like `revertFile`, and the Log-only `logFileShowDiff` and `logFileBlame` are gone (red on 4d9dedba: 3 failing); an item is hidden (`!logFileDeleted`) exactly where `isFileActionEnabled` switched it off. `fileContext` and `fileMenuMessage` turn a clicked item into the `fileAction` or `openFileDiff` (with its parent) the drawn menu posted, and refuse another command, a hash that is not a full one, an empty path, a parent below 1 and another section; the page can no longer post a `fileAction` (`FROM_WEBVIEW_KINDS`), while `openFileDiff` stays; the page writes both contexts and draws no file menu (source check). Red on 5da3a459 (5 failing).

<a id="ut-log-080"></a>
## UT-LOG-080 — going to a commit, and moving by parent and child

**Where:** `tools/log-filters.test.mjs:302` · **Covers:** REQ-LOG-080

Checks go-to and parent/child navigation. A commit on the page is found; a real commit that the filters exclude is reported as filtered (with the reset offer), not as unknown; a real commit not yet paged in is distinguished from one that does not exist; moving to a single parent or child works; a commit with two children yields a choice; nothing to move to at either end; children are derived from the loaded page because git records only parents.

<a id="ut-log-082"></a>
## UT-LOG-082 — Ctrl+L focuses the text filter

**Where:** `tools/log-filters.test.mjs:385` · **Covers:** REQ-LOG-082

Source-level checks for keybindings. `Ctrl+L` is bound to the text filter, scoped to the log view; parent and child are on `Right` and `Left` like the reference implementation's keymap; the webview really has the control the command focuses.

<a id="ut-log-090"></a>
## UT-LOG-090 — the full commit menu, in the specification's groups

**Where:** `tools/log-menu.test.mjs:83`, `tools/log-menu.test.mjs:387`, `tools/log-menu.test.mjs:411` · **Covers:** REQ-LOG-090, REQ-RWR-060

Checks the commit menu model across four blocks. The menu carries every row of the specification table (23 rows since Cherry-Pick joined), grouped in order (Inspect, Apply, Browse, Rewrite, Publish, Create, Navigate, Open); with three commits selected Compare Versions and Fixup are refused while Drop Commits is not; Compare Versions runs on exactly two; every allowed entry reports no reason and every refused one reports one. A second block checks that every menu row resolves to a registered command in this build. A third checks that the menu asks the rewrite guard rather than deciding itself (a protected branch refuses every rewrite in one change, and the refusal text is identical to the runtime guard's). A fourth holds `package.json`'s `webview/context` entries with `webviewSection == logCommit` to what the test derives from `COMMIT_MENU`: every row in the table's order, the tip's `gongjubao.push` beside *Push All up to Here…*, groups `1_inspect` to `8_open`; Compare Versions shows on `logSelection == 2`, Fixup… on `== 1`, Drop Commits on any; `commitContext` hands VS Code `logSelection`, `logMerge` and `logTip` (`none` without a tip), and `logMenuArguments` turns the context VS Code hands back (with `webview` added) into the command's arguments: the selection for Drop Commits, the compared pair in order for Compare Versions, the hash for Edit Commit Message…; a context that is not the Log's, a command that is not a menu row, a hash that is a revision expression is refused, and a selection entry that is not a hash is dropped. The fourth block failed before the change (no such entries, no `commitContext`).

Test blocks with this ID:

- `tools/log-menu.test.mjs:79` — the full commit menu, in the specification's groups
- `tools/log-menu.test.mjs:377` — which rows this build can actually run
- `tools/log-menu.test.mjs:404` — the menu asks the guard rather than deciding for itself
- `tools/log-menu.test.mjs:472` — the commit menu is VS Code's own, contributed from the table

<a id="ut-log-091"></a>
## UT-LOG-091 — what cannot run is hidden, and a refused item says which state refused it

**Where:** `tools/log-menu.test.mjs:143` · **Covers:** REQ-LOG-091

Checks the reasons, which are the click-time refusal of an item VS Code's menu showed. A paused operation is named in the specification's phrasing (rebase, and identically for merge, cherry-pick, revert); a commit outside the current branch names itself; a merge commit names its parent count; a not-yet-built command is not dressed up as a repository state; when several reasons apply the most actionable comes first. `menuOperation` (moved from the Log view to `core/log/commit-menu.ts`) reads the repository's operation in the menu's terms: `cherry-pick` is a cherry-pick (the view matched `cherryPick`, which no repository reports, so a paused cherry-pick disabled nothing), and bisect or nothing is none. A second block checks what the `when` clauses hide: every rewrite and only the rewrites carry `gongjubao.operationInProgress == none`, Fixup… carries `!logMerge` and Drop Commits does not, and `commitMenuRefusal` answers *Cannot Edit Commit Message… during rebase* and *Commit abc1234 is not in the current branch*, nothing on a commit it can run on, and nothing for the tip's Push (failed before the change: no `commitMenuRefusal`). A third block: `runFromLogMenu` with a commit context no Log owns warns *Commit <8> is no longer listed in the Log; right-click it again* and runs nothing; with an owner that allows it, it runs the command with the hash, with one that refuses it warns the owning Log's reason and runs nothing, and a plain argument passes through (the control); `pageInvocation`, what the page's `invoke` may run, accepts Compare Versions and refuses Drop Commits, Interactively Rebase, Reset and Delete Tag, and the view uses it; `logMenuArguments` refuses an abbreviated hash, accepts a 64-hex one, drops an abbreviated selection entry and ignores an abbreviated compared pair. All four failed before the fix.

<a id="it-log-091"></a>
## IT-LOG-091 — a Log menu item clicked and refused names the state

**Where:** `tests/integration/default/log-menu.test.ts:49` · **Covers:** REQ-LOG-091, REQ-LOG-092, REQ-LOG-131

The Log resolved against a stub view, and each command run as VS Code runs a `webview/context` item: `executeCommand(id, context)` with the context the page writes (`commitContext`, `refContext`) and `webview: 'gongjubao.graph'` added; `showWarningMessage` and `showInputBox` recorded. Edit Commit Message… on a commit of another branch shows *Commit <8 characters> is not in the current branch* and asks nothing; on a commit of the current branch it asks for the message and warns nothing (the control); during a rebase stopped on a conflict (the repository's state reads `rebase`) it shows *Cannot Edit Commit Message… during rebase*. Interactively Rebase on a hash the Log does not list warns that it is no longer listed and opens nothing; `invoke` messages for Undo Commit… and Edit Commit Message… from the page leave HEAD and ask nothing. A branch with no upstream at the new commit: the page is sent `tips` with that commit `unpublished`. A tag chip's context runs Delete Tag on that tag.

<a id="ut-log-131"></a>
## UT-LOG-131 — Push on the unpushed tip, and the menu's keys

**Where:** `tools/log-menu.test.mjs:438` · **Covers:** REQ-LOG-131

Since also as contributions: `gongjubao.push` shows on `logTip =~ /^(unpushed|unpublished)$/` and *Push All up to Here…* on the other tips, and `menuTips` reads each repository's tip from its state (`status.branch.oid`, `ahead`, `upstream`): ahead of its upstream unpushed, level with it pushed, no upstream unpublished, detached or unborn none. `resolveCommitMenu` with `tip: 'unpushed'` (and `gongjubao.push` registered) shows **Push** (`gongjubao.push`, Publish, enabled) in place of *Push All up to Here…*; with `tip: 'unpublished'` (no upstream) the row reads **Push…** (same command, it opens the Push dialog; failed before the change, still *Push*); with `tip` null, `'pushed'` or absent there is no Push and *Push All up to Here…* is there. `invocationFor` lets the page ask for `gongjubao.push` with the clicked hash. `menuStep` (core/log/menu.ts, the shared menu's keys): ArrowDown 2→3 and 4→0 of 5 (wrapping), ArrowUp 0→4 and from none (-1) to 4, Home → 0, End → 4, any other key and an empty menu → null. The Push and keys cases failed before the change (`menuStep is not a function`, no `gongjubao.push` row).

<a id="e2e-log-131"></a>
## E2E-LOG-131 — the log's menu offers Push on the unpushed tip

**Where:** `tests/ui/log-menu-push.test.js:35` · **Covers:** REQ-LOG-131

A commit made on HEAD above `origin/main` in the scratch repository, its row (retried until the Log's refresh shows it and the page has the tips) focused and right-clicked: VS Code's own menu (read in the workbench) lists **Push…** (`gongjubao.push`'s title) and not *Push All up to Here…*, and Escape closes it. The case on the shared webview menu's focused row and hover went with the drawn commit menu. The case on the drawn file menu's measurements went with it's slice 2: the file menu is VS Code's own (E2E-LOG-132). Then `refs/remotes/origin/main` is moved onto the commit (the tip is pushed): the menu has no Push… and lists *Push All up to Here…*. The after hook moves `origin/main` back and drops the commit. With `E2E_SHOTS` naming a folder, a third case screenshots the menus for a visual check in Dark 2026, Light 2026 and Dark High Contrast: the commit menu with the panel maximized, the file menu in the details (VS Code's own), and the commit menu at the panel's own height; without it the case skips.

<a id="it-log-133"></a>
## IT-LOG-133 — Compare with Remote

**Where:** `tests/integration/default/compare-remote.test.ts:14` · **Covers:** REQ-LOG-133

`origin/main` at the seed and set as `main`'s upstream, then two commits adding `ahead1.txt` and `ahead2.txt`. The command is run as a Repositories row runs it (`{ root }`), with the quick pick answered by its first row: the first row offered is `origin/main`, and the Compare view's top root, `origin/main ↔ HEAD`, lists exactly `ahead1.txt` and `ahead2.txt` (the Changes view's Compared section before REQ-DIF-114). The after hook puts `origin/main` back at the seed, where `reset()` puts the branch.

<a id="e2e-log-130"></a>
## E2E-LOG-130 — the rows, the details and the changed files each wait under their own indicator

**Where:** `tests/ui/log-waiting.test.js:147`, `tests/ui/log-quiet-reload.test.js:43` · **Covers:** REQ-LOG-130

Nested in E2E-NTF-013's suite and its window, posting the host's own messages inside the Log's page. A refresh (`busy`): at 100 ms the grid is `aria-busy` and the badge *Updating…* sits inside it, nothing dimmed; at 600 ms the same number of rows is there, the grid's content at 50 % under the overlay with its ring and no label; when it ends nothing is left and no `.refreshing` strip exists. A refresh that ends after 90 ms showed the badge and never dims or draws the overlay, at 30 ms and at 600 ms after its end. A new selection on the seed commit, which has files: each region has its own badge at once (*Loading commit details…*, *Loading changed files…*, each inside its region), from 300 ms each is `aria-busy` with its content at 50 % and its own overlay, the region itself not dimmed (so the files are dimmed once, not twice), and both clear together. All three failed on 8f398ce8's page (no indicator on the grid, no second region).

A second suite (d): 200 commits on a branch of their own, the Log scrolled 80 rows down and the fourth row in view selected; a newer commit on a new branch made outside VS Code (refs moved, a quiet reload) adds a row above. The control: the scroll height grows by a row. The row at the top of the view stays at the same place on screen, the same row stays selected, and the busy layer never shows. A second case then deletes both branches, the view still 80 rows down: once the list is back to the scratch repository's own commits (the control, `aria-rowcount` under 200), at least one row is in view. It was red on main and on bgquiet (`scrollTop` 1789 over one row, nothing in view: the canvas, translated to `scrollTop`, kept the scroll area that tall, so the browser never clamped it), which is what timed out E2E-NTF-013's before-all on "the Log's rows" in the full window.

<a id="ut-log-130b"></a>
## UT-LOG-130b — the Log's rows, details and changed files each wait under their own indicator

**Where:** `tools/waiting.test.mjs:366` · **Covers:** REQ-LOG-130

Source scans of the Log's page: three indicators, labelled *Updating…*, *Loading commit details…* and *Loading changed files…*, the rows' one on the grid with its content judged by the rows (`rows.length > 0`, the grid always holding its canvas and spacer) and started and stopped by the page's `busy`; the details split into a `.details-info` region and the `.files` region; and no `.refreshing` strip or `waiting-pulse` left in `main.ts`, `graph.css` or `base.css`. Both failed on 8f398ce8.

<a id="ut-log-130"></a>
## UT-LOG-130 — a tree view's progress bar only for a load past the clock

**Where:** `tools/tree-progress.test.mjs:14` · **Covers:** REQ-LOG-130

DESIGN §8.1, with fake timers. The clock is 300 ms. A load that ends one millisecond before it never shows the bar, and its answer still comes back (the control). A load that lasts 500 ms past it shows the bar at the clock and not a millisecond earlier, the bar's promise settles only when the load ends, and the load's answer is passed on; a load that fails ends the bar too and its failure reaches the caller.

<a id="it-log-130"></a>
## IT-LOG-130 — a tree view's load past 300 ms shows its progress bar

**Where:** `tests/integration/stress/tree-progress.test.ts:18` · **Covers:** REQ-LOG-130

On the stress workspace, where every one of these loads was measured past 300 ms on 2026-11-01. `vscode.window.withProgress` is recorded during each load: a rescan shows the progress of `gongjubao.repositories` and `gongjubao.changes`, one repository's state refresh (the enclosing repository, 91 573 directories in its tree) the same two, and the worktree lists `gongjubao.worktrees`. Since c9073196 the Worktrees view runs `git worktree list` only for top-level repositories, one of the stress workspace's 61, and the load takes 21 ms, so the case failed from then on; it now holds each `git worktree list` 600 ms, past the clock. Red first: with the Worktrees view's `viewProgress` taken out, the case fails with `[]`. The Worktrees view may also reload, with its own bar, on a rescan's publish, so each case checks that its views are there, not that they are the only ones.

A second block, in the default label (`tests/integration/default/tree-progress-quiet.test.ts`): every `status` and the switch itself held 600 ms, past the clock. The working tree's watcher refreshing the state after a file written outside VS Code shows no bar of `gongjubao.repositories` or `gongjubao.changes` (red first: both showed); a refresh the user waits on (`repositories.refresh`) and a branch switch (`checkoutBranch`) show both (the control).

<a id="ut-log-092"></a>
## UT-LOG-092 — a ref chip offers the ref actions, not the commit menu

**Where:** `tools/log-menu.test.mjs:208` · **Covers:** REQ-LOG-092

Checks ref-chip menus. A remote chip offers remote-branch actions; a tag chip offers Checkout, Delete Tag and Push Tag; HEAD is treated as the local branch it is; a ref chip never offers a commit-menu rewrite. Since the `webview/context` entries with `webviewSection == logRef` are each kind's table (one entry per row, its `logRefKind` pattern), and for each kind (`head`, `localBranch`, `remoteBranch`, `tag`) the entries whose `logRefKind` pattern holds are that kind's table in order; `logMenuArguments` hands a chip's command `{ name, kind }`, refuses a name that is not a ref (`--upload-pack=x`) and a command outside the kind's table (Delete Branch from a tag chip).

<a id="ut-log-100"></a>
## UT-LOG-100 — when the log's rows are stale

**Where:** `tools/state.test.mjs:549` · **Covers:** REQ-LOG-100

Checks `historyCouldHaveChanged`: the log only re-pages when its rows could have moved. It is stale before the first page; not stale when only the working tree changed (a save cannot move a commit); stale when HEAD moves (an external commit). This is what stops a reload from re-running `git log` from `skip=0` on every file save.

<a id="ut-log-101"></a>
## UT-LOG-101 — the index record, as git actually emits it

**Where:** `tools/log-index.test.mjs:29`, `tools/log-index.test.mjs:113`, `tools/log-index.test.mjs:390` · **Covers:** REQ-LOG-101

Checks the commit index record format as git really emits it. A commit and its paths parse; a merge (which lists no paths) parses; a multi-line body survives; a separator inside the message survives; an empty stream gives nothing; the index query asks for every ref with options terminated; records round-trip through the on-disk form; a half-written final line is recovered from; progress is reported including for an empty repository; the index re-builds when a ref tip moved and not otherwise. A second block: the stream splitter yields the same records whatever the chunk boundaries (1 byte up to the whole stream) and holds back a record still arriving; the finished header is the same byte length as the unfinished one and both parse; and `resumePoint` cuts after the last whole record and counts them, a newline inside a file name included (it is escaped in the record's JSON line). A header without the current version, or one that is cut short, is refused. The splitter tells when a commit was not readable, so that the file is not taken as whole. A commit that is larger than the limit, in its message or in its paths, is not indexed. The index does not count as whole, and the limit is for one commit, not for all.

A third block (c): the extending walk is `log … --ignore-missing --stdin` with the current tips and every indexed tip negated, and the dropped-tip check counts the gone tips minus the current ones, or is not asked when no tip went; red first (the functions did not exist).

<a id="ut-log-102"></a>
## UT-LOG-102 — the index never changes an answer, only the speed

**Where:** `tools/log-index.test.mjs:186`, `tools/log-index.test.mjs:402` · **Covers:** REQ-LOG-102

Checks that the index never changes an answer, only the speed. Text matches in the body exactly as `--grep` does; Match Case and Regex behave as in git; an author matches by substring over name and email; a path prefix matches and a directory only at a boundary; dimensions AND together; filters the index cannot answer exactly (dates, branches) are refused so the git fallback runs; a pattern that does not compile matches nothing rather than throwing; no filter returns everything. A regex matches line by line, as in git: `^` and `$` are the ends of a line, and `^$` matches each commit.

A second block (c): the tips compare as lists, so two refs at one commit after a reset (`[x, x]`) are a change from `[x, y]`; red first (the set comparison called it current, and a dropped commit stayed in the index).

<a id="ut-log-103"></a>
## UT-LOG-103 — opting out for very large repositories

**Where:** `tools/log-index.test.mjs:266` · **Covers:** REQ-LOG-103

Checks `indexingDisabledReason`: when a repository is over the commit threshold or indexing is switched off, the reason says which rule applied; when indexing should run it returns null. A second case: one commit over `log.indexing.maxCommits` turns indexing off, and the setting's description says so (*not indexed at all*) instead of *stop indexing after this many commits* (red on `main`).

<a id="ut-log-105"></a>
## UT-LOG-105 — activating a changed file compares the commit with its parent

**Where:** `tools/log-details.test.mjs:556` · **Covers:** REQ-LOG-105

Checks which revisions a changed-file click compares. The first parent is the left side; a root commit uses the empty tree so a file it adds has an empty left side rather than an empty diff; for a merge the chosen parent index selects the parent.

<a id="ut-log-106"></a>
## UT-LOG-106 — selection scopes the surfaces, and clearing restores them

**Where:** `tools/log-details.test.mjs:583` · **Covers:** REQ-LOG-106

Checks repository/worktree scope. It defaults to the combined view; narrowing to one repository and clearing restores the original exactly; a scoped repository that has gone falls back to the combined view; filtering happens before the tree is built so no empty directories are left. A Worktrees row scopes by its repository's workspace path, never its filesystem path (`worktreeScope`): a worktree that is not open scopes to the repository whose list it is on, the main worktree's row and the heading to that repository, an open worktree to its own (also when git and VS Code spell its Windows path differently), and nothing selected or a repository no longer open to the combined view.

<a id="it-log-106"></a>
## IT-LOG-106 — selecting a worktree keeps the Changes and the Log

**Where:** `tests/integration/default/worktree-select.test.ts:20`, `tests/integration/large/worktree-select.test.ts:19`, `tests/integration/multi-root/worktree-select.test.ts:19` · **Covers:** REQ-LOG-106

A reported defect, *"selecting a worktree item clears all in the git window and on huge repos it takes forever to appear again"*. A row is selected as a click selects it (`worktreesTree.reveal` with `select`, so the view's own handler runs; `focus: false`). In the default workspace (one repository), with an uncommitted file listed: for the linked worktree's row and for the main worktree's, sampled every 10 ms for a second, the Changes never empty and still list only that file, and the Log, resolved against a stub view after its first page, posts no `busy`, `graph` or `settings` (the control: one repository, so every row scopes to the one already drawn). Failed before the fix: the Changes emptied, because the row scoped by its absolute path, which no repository's workspace path is. On `large` (250 000 commits), with a probe file listed and a linked worktree added beside it: the linked row, the main row, the linked row again — each time the Changes never empty and the Log does not reload, and the time to the scope is printed (after: 24, 1 and 1 ms). Before the fix the first selection emptied the Changes (`[1,1,0,0,…]`), and the measured run had the Log re-read its first 1 000 rows each time: page at +2 198 ms (first), +1 451 ms (second), +1 428 ms (main row), the rows dimmed meanwhile. In the three-repository workspace (`multiRoot`), with a change in `app` and one in `sdk`, scoped to `app` through its main worktree's row and its page drawn, a linked worktree of `sdk` is selected: at every redraw of the Changes from the first on they list only `sdk`'s change (never empty), and the Log's first page after the selection is all `sdk`'s commits with no page before it (posted: `settings`, `busy`, then `sdk`'s page at +46 ms). Passed on the fix with nothing changed for it; on the old handler it fails already at scoping to `app` (the Changes emptied).

<a id="ut-log-107"></a>
## UT-LOG-107 — an author link is built only from an address that is one

**Where:** `tools/containment.test.mjs:596`, `tools/log-details.test.mjs:699` · **Covers:** REQ-LOG-107

Checks the details pane composition. The author shows as a name linked to the address, not the whole identity; the hash shows short and copies the full one; signature state is carried by a phrase as well as by colour; Copy Signature copies the signer and key on one line (`Robert Meier <…> key ABCD…`, an empty part left out); every abbreviated value stays reachable (REQ-LOG-108); the subject wins the row and author/date drop while the pane is open; closing the pane restores layout; both routes out of a selection (click again, Escape) exist. A second block in `containment.test.mjs` checks that the author link (`mailto:`) is built only from a well-formed address and refuses anything with an encoded line break, extra recipients, whitespace, angle brackets or query strings, rather than encoding it. An address with `?`, `&`, `=`, `#` or `/` gives no link, because a mail program reads the text after a `?` as fields of the message.

Test blocks with this ID:

- `tools/containment.test.mjs:254` — an author link is built only from an address that is one
- `tools/log-details.test.mjs:503` — the details pane composed, the row rebalanced, the selection clearable

<a id="ut-log-111"></a>
## UT-LOG-111 — closing the details pane returns its space

**Where:** `tools/log-details-layout.test.mjs:72` · **Covers:** REQ-LOG-111

Checks the stylesheet rule behind the details pane gutter. Once the commit is deselected no width is reserved for the pane (in either preview placement); while the pane is open the width is still reserved (the control); with the preview off nothing is reserved in either state; the bottom placement is untouched when the preview is on the right; the pane itself is hidden when the selection is cleared; and the test is shown to catch the original equal-specificity defect.

<a id="ut-log-114"></a>
## UT-LOG-114 — the graph cannot take the whole row

**Where:** `tools/log-column.test.mjs:18`, `tools/log-column.test.mjs:110` · **Covers:** REQ-LOG-114

Checks the graph column arithmetic. The text keeps its floor at the width the defect was measured in; the scroll offered reaches every lane; only what the lanes need is taken when they fit; scrolling stops once the pane can hold the whole graph; a commit dot stays visible in a pane too narrow for both floors; a single-lane history has no zero-width column; the width matches the painter's one lane of margin; a scroll offset is pulled back when the pane grows. A second block checks that each row's text starts at that row's own lane extent (counting segments arriving from the row above), never giving the text less than the reserved room.

Test blocks with this ID:

- `tools/log-column.test.mjs:18` — the graph cannot take the whole row
- `tools/log-column.test.mjs:109` — text starts at the row's own lanes, not the history's widest

<a id="ut-log-115"></a>
## UT-LOG-115 — a signature has more than two states

**Where:** `tools/log-details.test.mjs:783`, `tools/signatures.test.mjs:24` · **Covers:** REQ-LOG-115

Checks signature badges. A lock only for a signature that verified; a failed signature is never called unsigned; `could not be checked` is kept apart from both; an unsigned commit gets no mark at all; the signature code is carried in the row format before the subject, which stays last.


The lookup the Log and blame share (`src/git/signatures.ts`, second block), over a fake git: one `git log --no-walk=unsorted --format=%H%x1f%G? -z --end-of-options …` per repository for the hashes it does not know, the answers decoded by `signatureBadge` (`G` signed, `B` invalid, `N` unsigned — known, not unknown) and kept, so a second request is answered from the cache with no second process. Only commit hashes are taken (a flag, a ref name and a number are dropped), at most the cap, and a hash with no repository is skipped. An answer that arrives after `reset` is dropped and not cached.
<a id="ut-log-116"></a>
## UT-LOG-116 — clicking a row, with and without modifiers

**Where:** `tools/log-selection.test.mjs:23`, `tools/log-selection.test.mjs:86`, `tools/log-selection.test.mjs:100` · **Covers:** REQ-LOG-116

Checks selection rules across three blocks. A plain click replaces the selection and clicking the only selected row again clears it; Ctrl/Cmd-click adds and removes; Shift-click takes the range from the anchor in either direction and the anchor stays so a range can be dragged back, or extends from the row itself when there is no anchor; a hash the log is not showing is refused; selection is bounded at 500. The menu acts on the selection the user can see: right-clicking inside a selection keeps it, outside replaces it. Compare Versions is enabled for exactly two commits with a reason otherwise, and reaches the details pane's compare mode.

Test blocks with this ID:

- `tools/log-selection.test.mjs:23` — clicking a row, with and without modifiers
- `tools/log-selection.test.mjs:86` — the menu acts on the selection the user can see
- `tools/log-selection.test.mjs:100` — Compare Versions becomes reachable

<a id="ut-log-118"></a>
## UT-LOG-118 — the authors a picker offers

**Where:** `tools/log-filters.test.mjs:425`, `tools/log-filters.test.mjs:462`, `tools/log-filters.test.mjs:491` · **Covers:** REQ-LOG-118

Checks the pickers' models across three blocks. The authors offered are one entry per person however many commits they have, one address is one person whatever name they spelled (first seen, i.e. most recent, name kept), sorted by name like a reader would (locale compare), falling back to the address when a commit has no name, ignoring text that is no commit. A name that holds a separator stays whole, beside its own address. A date bound is kept exactly as typed (anything git accepts), an emptied box means no bound, and surrounding spaces are trimmed. Signature filtering: nothing selected shows everything; only a trusted good signature counts as verified; everything else, including a failed signature, is unverified; both shows both; it never reaches the git argument list (git has no predicate for it); it counts as a filter so the empty state can tell; it is removable as its own chip.

Test blocks with this ID:

- `tools/log-filters.test.mjs:389` — the authors a picker offers
- `tools/log-filters.test.mjs:422` — a date bound as the user typed it
- `tools/log-filters.test.mjs:451` — filtering by signature

<a id="ut-log-119"></a>
## UT-LOG-119 — whether to ask the host at all

**Where:** `tools/host-verification.test.mjs:30`, `tools/host-verification.test.mjs:62`, `tools/host-verification.test.mjs:84`, `tools/host-verification.test.mjs:114`, `tools/host-verification.test.mjs:133` · **Covers:** REQ-LOG-119

The fifth block (S5/D7) reads the adapter's source: no `/api/v3`, no URL built from the remote's hostname, and the API host is the constant `https://api.github.com`. The GitHub Enterprise branch it replaces was unreachable (`asksTheHost` says yes only for github.com) and would have sent the user's `repo`-scoped token to whatever host `.git/config` named.

Checks the pure decisions behind host verification across four blocks. The host is only asked when the setting is on, the workspace is trusted, a credential is already granted and the host is one whose API can answer (GitHub); a reply of true/false is the answer, `unsigned` is nothing to say rather than a failed check, and no answer is `unknown`; a page only asks about hashes not already known, each once, and is cut to the request budget (10 requests of 100) with the remainder left unknown rather than dropped; only failures a later attempt could answer (429, 5xx) are retried, not network errors.

Test blocks with this ID:

- `tools/host-verification.test.mjs:29` — whether to ask the host at all
- `tools/host-verification.test.mjs:61` — what a reply means
- `tools/host-verification.test.mjs:83` — what a page is allowed to cost
- `tools/host-verification.test.mjs:113` — when a failure is worth trying again

<a id="ut-log-121"></a>
## UT-LOG-121 — every ref-chip row resolves to a command, and is told which ref

**Where:** `tools/log-menu.test.mjs:250` · **Covers:** REQ-LOG-121

Checks that menu rows resolve to commands and are told which ref. A further case covers the commit rows that take any number of commits: with `aaa111`, `bbb222`, `ccc333` selected and `bbb222` clicked, Cherry-Pick, Revert Commit and Drop Commits receive `['bbb222', 'aaa111', 'ccc333']`, the clicked commit first. Controls: a one-commit row (Checkout Revision) keeps only the clicked commit, and so does a Cherry-Pick click on a commit outside the selection. No ref-chip row names a command nothing contributes; the eleven chip rows route through one implementation; every row of every chip menu is registered so none is ever greyed; six rows whose commands take a string receive the ref name; the chip knows which ref it stands for; invoking from a chip runs the command with the chip's ref; a commit row still runs on its hash and refuses what it always refused; a ref name is accepted and a revision expression refused.

<a id="it-log-051"></a>
## IT-LOG-051 — the argument lists P3 built and never ran

**Where:** `tests/integration/default/log-args.test.ts:112` · **Covers:** REQ-LOG-051

Runs the argument lists from the details pane against real git, because earlier tests only compared argument lists. It asks which branches and tags contain a commit (`for-each-ref --contains=<hash>`, a tag on the commit listed and absent for a later commit), checks the host answers the pane's `requestContained` with short names and refuses a non-hash, lists a commit's changed files including a rename, diffs a merge against each parent and refuses a parent that does not exist, reads `git cherry` the right way round, checks that each whitespace policy is a different comparison and not just a different rendering, and follows a rename between two revisions. The file's own `@covers` names REQ-LOG-051, REQ-LOG-061, REQ-LOG-062 and REQ-LOG-040, but the trace lists `IT-PERF-051` for REQ-LOG-051.

<a id="it-log-061"></a>
## IT-LOG-061 — the changed-files pane's actions reach their commands

**Where:** `tests/integration/default/log-file-actions.test.ts:24` · **Covers:** REQ-LOG-061

Runs in a real host with a file committed twice. The test posts exactly the message the webview posts, a `fileAction` with the commit hash and the path, and reads the outcome from the view or the editor. The pane used to post every action as `(hash, path)`; Show History takes a file and threw a `TypeError` in `pathOf` without opening anything, and Annotate acts on the active editor, which from the Log is none, so it did nothing. Show History must fill the History view with both commits of that file. Blame Revision, with all editors closed and on the older commit, opens the file as of that commit in a tab `<file> @ <short hash>`, annotated as of it, its text the older content (before, the working copy was annotated). a second block: the menu is VS Code's own, so each item's command runs with the file's context (`fileContext`) on a Log whose view is resolved. Show Diff for This Commit (`gongjubao.showCommitDiffForFile`) opens a diff tab whose left side is the commit's parent; Show History fills the History with the file's commits; Blame Revision (`gongjubao.historyBlameRevision`) opens the revision tab annotated as of the commit (the control: none before); Copy Path puts `alpha.txt` on the clipboard, with no warning. Compare with Local on a file removed from the working tree warns *Compare with Local was not started: alpha.txt is not in the working tree.* and opens nothing; with the file checked out again the same click opens the comparison (the control). Blame Revision on a file removed from the working tree warns *Blame Revision was not started: alpha.txt is not in the working tree.* and opens nothing. Save Patch for This File… (`gongjubao.historySaveFilePatch`, Normal, the save dialog answered) on a commit that changed `alpha.txt` and `beta.txt` writes a patch with one `diff --git`, `alpha.txt`'s (before, Create Patch… wrote the whole commit). A context with `HEAD~1` as its hash, or a path outside the repository, leaves the clipboard as it was.

```mermaid
flowchart TD
  A["Two commits of alpha.txt"] --> B["fileAction showHistory with HEAD and alpha.txt"]
  B --> C["History view lists both commits"]
  A --> D["Close all editors, fileAction annotate"]
  D --> E["alpha.txt is the active editor and annotated"]
```

<a id="it-log-080"></a>
## IT-LOG-080 — revealing a commit pages to it, and only a filter says "doesn't match"

**Where:** `tests/integration/default/log-reveal.test.ts:16` · **Covers:** REQ-LOG-080

. Eight commits and a page size of 2. **Show Commit Details** (the blame command) on the commit seven back, with no filter on, must select it in the Log and say nothing; the Log must have paged past its first page. Then, with an author filter that matches nobody, **Show in VCS Log** on the same commit must say "<hash> doesn't match the filters" and offer the reset. The control: on 8c37a44 the first case says "<hash> doesn't match the filters" with no filter on, which is the issue's report.

<a id="it-log-081"></a>
## IT-LOG-081 — the commit clicked in the Log is the one its commands act on

**Where:** `tests/integration/default/log-lead-selection.test.ts:15` · **Covers:** REQ-LOG-081

VS Code host, three empty commits. Each case posts exactly what a row click posts (`select` with one hash) and reads the result from the clipboard. Copy Revision Number with no argument copies the clicked commit; Go To Parent Commit after the click moves to its parent, which Copy Revision Number then copies. Before 2026-10-08 a click set the view's selection list but not its lead commit, which only navigation set, so both cases read nothing.

```mermaid
flowchart LR
  A["Click: select the middle commit"] --> B["Copy Revision Number"]
  B --> C["Clipboard: middle commit"]
  A --> D["Go To Parent Commit"]
  D --> E["Copy Revision Number: oldest commit"]
```

<a id="it-log-100"></a>
## IT-LOG-100 — a page and a reload never run at the same time

**Where:** `tests/integration/default/log-paging.test.ts:27`, `tests/integration/default/log-args.test.ts:31` · **Covers:** REQ-LOG-100

Two suites share this ID. In `log-args.test.ts` the `git log` argument lists built by the log are run against real git: the unfiltered query (the case string assertions missed, where `--all` after `--end-of-options` made git refuse), a query filtered to one branch and to two, an exclusion plus a text filter plus a path filter, and the indexing query with the parser agreeing with git. In `log-paging.test.ts` a reload landing in the middle of a page is observed: two of the log's own `git log` invocations must never be in flight at the same time (the overlap used to make the webview oscillate 500 to 1000 rows and never grow). Since M3 that case turns the stream off (`streaming = false`): with it a reload and a page are one process and there is nothing to overlap; the stream has its own cases ([IT-LOG-009](#it-log-009)).

Test blocks with this ID:

- `tests/integration/default/log-paging.test.ts:27` — a page and a reload never run at the same time
- `tests/integration/default/log-args.test.ts:27` — the argument lists are ones git will actually accept

```mermaid
flowchart LR
  A["Page request in flight"] --> B["Reload arrives"]
  B --> C["Reload waits its turn"]
  C --> D["Page finishes and appends"]
  D --> E["Reload runs from the start"]
  E --> F["No two log invocations overlap"]
```

<a id="it-log-101"></a>
## IT-LOG-101 — indexing into a storage directory that does not exist

**Where:** `tests/integration/default/index-storage.test.ts:28`, `tests/integration/default/index-storage.test.ts:105`, `tests/integration/default/index-storage.test.ts:158`, `tests/integration/large/budgets.test.ts:582` · **Covers:** REQ-LOG-101

Deletes the extension's index storage directory first (a test run against an existing one would pass against the defect), then builds the index and asserts that the directory was created and the index written. This is the remote-workspace failure `ENOENT … globalStorage` from v0.4.0. A second case starts a discard at the last step of a build, where the file is whole and its header is not yet remembered as complete, then deletes the directory: the next build writes the index again. A third case deletes only the index file: the index does not count as built, and the next build writes it. Two more blocks. Default label: a file without a version, which says that it is complete for the current tips and holds a false author, does not count as built and answers no filter; the build then writes each commit one time and nothing of the old file is left. A second case writes such a file after this window built its index, and then makes a commit: the build walks the whole history again and does not put the new commit in front of the old records. Label `large`: the full build is timed against `git log` of the same walk run in the same test (its uncollected peak heap growth printed, not asserted), then built again for its heap: the peak of the live heap above what was live before, each sample taken after a forced collection every 250 ms (`withLiveHeap` in the harness), at most 15 MB (heap101: the uncollected peak swung 17–31 MB between runs of the same build, failing a gate once, and 42–59 MB once the meter's control ran first; live, five runs read 2.4–5.3 MB, and a build changed to keep its records read 92 MB and failed). A control case first checks the meter: 40 MB of doubles held across samples reads ≥ 35 MB, the same 40 MB made and dropped repeatedly reads < 10 MB; and a build is cancelled part-way by a second one, which waits for it, resumes with `--skip` (seen through the executor's record of the run), and leaves a file ending on a whole record with exactly one record per commit and none twice. A last block, also for REQ-LOG-102: a commit has a line with `fix` 100 000 times, and the regex filter is `fix.*bug`. The index gives no answer for it, also the second time. With the filter `a*a*a*a*Z` and a line of 400 `a`, which is slow in the index and fast in git, the Log shows the one commit that git finds. Another regex still has its answer from the index. Red first: the match needed more than 10 seconds on the thread of the host. One more block: 16 patterns in both cases give the same commits from the index and from git, in each syntax that git has. Without an index the Log shows the commits of `a|b`, and the reason for a pattern that git cannot read. When the index has no answer for a next page, the list starts again from git. When git does not answer in time, the page and the header say that the pattern can be too slow. A new filter does not wait for the one before. A probe that fails because git did not run gives no reason, and the next page asks again. A filter that changes while a page reads the refs starts git one time. The same is true when the filter is stored only after a reload that waited has run, and when the filter changes before the reload in front of it has begun its page.

part 2 (c), every git run observed: after a commit, the build walks only `--ignore-missing` (the incremental walk), the new commit is first in the file and no progress shows; after `reset --hard HEAD~1` the build walks the whole history and the dropped commit is gone from the file; Resume Indexing on a discarded index shows *Log Indexing…* (the control). Red first: the commit was indexed by a full walk.

A block for a commit that cannot be read: the test puts text in front of the first commit of each walk. Two builds for the same tips walk one time and write one line in the output channel, and the index does not count as built. When only a new commit cannot be read, the build walks the new commits one time and never the whole history. The old index answers no filter. When git is read again, the next build adds both new commits.

```mermaid
flowchart LR
  A["Discard index and delete storage directory"] --> B["Assert directory is gone"]
  B --> C["Build index"]
  C --> D["Wait for index to be built"]
  D --> E["Assert directory exists again"]
```

<a id="it-log-112"></a>
## IT-LOG-112 — a file under a commit offers its own revision actions

**Where:** `tests/integration/default/file-actions.test.ts:18` · **Covers:** REQ-LOG-112

Runs the file actions of a commit's changed-files menu in a real host. Every action in `FILE_ACTIONS` must be a registered command (otherwise the menu drops it silently). Revert This File's Changes restores the previous content in the working tree only, leaving it unstaged and HEAD unmoved; when the user has since edited the file it refuses and leaves their edit alone; Open File at This Revision (the palette's id for Show File at Revision) opens the content without touching the working tree. The patchstale cases: Revert asks "Revert the changes <commit> made to subject.txt?" and, declined, leaves the file as it was (d9; before, it reverted unasked); with an editor holding unsaved changes to the file it refuses, naming them, and writes nothing (d10); the other cases answer **Revert**.

```mermaid
flowchart TD
  A["Commit changes subject.txt"] --> B["Run revertFile with hash and path"]
  B --> C{"Local modification present?"}
  C -->|"no"| D["Working tree restored, unstaged, HEAD unchanged"]
  C -->|"yes"| E["Refuse, keep local edit"]
```

<a id="it-log-116"></a>
## IT-LOG-116 — two commits selected, and what the extension does with them

**Where:** `tests/integration/default/log-selection.test.ts:20` · **Covers:** REQ-LOG-116

Drives the extension with `select` and `invoke` messages as the webview would. Two selected commits make the extension run `git diff --name-status <older> <newer>` in history order, whichever way they were clicked; a single commit takes the `git show` path (the control); Compare Versions invoked with both hashes diffs those two commits instead of opening a picker; a second hash that is not a hash (`HEAD@{1}`) is refused, and non-hash entries in the selection list (`--upload-pack=evil`, empty) are ignored.

```mermaid
sequenceDiagram
  participant W as Webview
  participant E as Extension
  participant G as git
  W->>E: "select two hashes"
  E->>E: "order by log position, older first"
  E->>G: "diff --name-status older newer"
  G-->>E: "files that differ"
  E-->>W: "details with compare pair"
```

<a id="it-log-118"></a>
## IT-LOG-118 — filtering the log by more than one thing

**Where:** `tests/integration/default/log-filters.test.ts:21` · **Covers:** REQ-LOG-118

Drives the filter commands with the values their pickers would supply and reads the number of rows shown. An author with no commits empties the log and a reset restores it (the control); a date before any commit empties it; git's own date syntax is accepted; several dimensions combine rather than replace each other; a branch filter shows the branch asked for; verified-signature is empty when nothing is signed and unverified fills; paging stays honest while every row is filtered out; refresh reloads without disturbing what is shown.

<a id="it-log-119"></a>
## IT-LOG-119 — verification the host was not able to answer

**Where:** `tests/integration/default/host-verification.test.ts:23` · **Covers:** REQ-LOG-119

In a test host with no GitHub session and no network, checks that `log.hostVerification` is `off` by default and that, once set to `github`, the log still draws git's own answer, sends no `hostSignatures` message (no claim on the host's behalf) and does not prompt for a login (a prompt would hang the test).

```mermaid
flowchart TD
  A["Setting set to github"] --> B["Log reloads"]
  B --> C["First page posted with rows"]
  C --> D{"Session available?"}
  D -->|"no"| E["No hostSignatures message, no prompt"]
```

<a id="it-log-120"></a>
## IT-LOG-120 — the cached page belongs to one scope

**Where:** `tests/integration/nested/nested.test.ts:178`, `tests/integration/default/log-reopen.test.ts:23` · **Covers:** REQ-LOG-120

Two suites. In the default host a first open draws a page; a second webview that opens (a torn-down webview coming back) must receive the cached `graph` message before the first `busy` message, with the same rows, and `more: false` so it cannot page from a cursor that is back at zero. In the nested workspace (three repositories) the cache is scoped: after switching the repository scope the reopened webview must draw the other repository's rows, not the cached first one (checked by order, because the fixture repositories have identical seed hashes).

Test blocks with this ID:

- `tests/integration/nested/nested.test.ts:182` — the cached page belongs to one scope
- `tests/integration/default/log-reopen.test.ts:24` — the log reopens on the page it last drew

```mermaid
sequenceDiagram
  participant W as Reopened webview
  participant E as Extension
  W->>E: "ready"
  E-->>W: "graph with cached rows, more false"
  E-->>W: "busy true, refreshing"
  E->>E: "git log first page"
  E-->>W: "graph with fresh rows"
```

<a id="it-perf-116"></a>
## IT-PERF-116 — showing a view again draws it once

**Where:** `tests/integration/default/log-reopen.test.ts:123` · **Covers:** REQ-LOG-120, REQ-ARC-033

A show of a view that is not retained (REQ-ARC-033) is a new page, and that page's `ready` is what draws it. Over a stub webview, hidden, shown and then sent `ready` in the order VS Code delivers them: the Log reloads once and posts two pages, the cached one (REQ-LOG-120) and git's; the old code also reloaded on the visibility event, so every show ran `git log` twice and posted three pages (failed before the fix: "one show reloaded the Log 2 times"). The Branches page, with a change made while it was hidden, posts its rows once; the old code drew on the visibility event too, so the rows went twice (2 MB each for the 5 000 branches of `large`; failed before: "one show posted the rows 2 times"). Each case checks that what was drawn has rows, so a show that drew nothing cannot pass.

```mermaid
sequenceDiagram
  participant V as VS Code
  participant E as Extension
  participant W as New page
  V->>E: "visible true (nothing drawn)"
  W->>E: "ready"
  E-->>W: "cached page (Log) / rows (tree page)"
  E->>E: "git log, once"
  E-->>W: "fresh page"
```

<a id="it-log-121"></a>
## IT-LOG-121 — the ref chip menu reaches a command, with its ref

**Where:** `tests/integration/default/ref-chip.test.ts:21` · **Covers:** REQ-LOG-121

Runs ref-chip menus in a real host. Every command all three chip menus (local, remote, tag) name is registered; Rename on a chip renames the branch the chip names rather than asking which; Delete Tag deletes the tag the chip names; invoked with no ref (as from the Command Palette) the command opens the branches popup.

<a id="e2e-log-001"></a>
## E2E-LOG-001 — merge commits are distinguishable

**Where:** `tests/ui/log-merge-rows.test.js:39` · **Covers:** REQ-ARC-010, REQ-LOG-001, REQ-TST-031

In a rendered window a merge fixture is built with `git commit-tree` (and removed afterwards). The merge row carries the `.merge` class and an ordinary row does not; the merge row's subject and author are dimmed; the merge node is drawn as a ring and an ordinary node as a filled dot.

<a id="e2e-log-090"></a>
## E2E-LOG-090 — the log context menus

**Where:** `tests/ui/log-context-menu.test.js:24` · **Covers:** REQ-LOG-090

Right-clicks in the Log webview frame and reads VS Code's own menu in the workbench (`tests/ui/support/native-menu.js`): a commit row body's menu has Copy Revision Number, Revert Commit and New Tag…, is drawn with separators between its groups, hides Compare Versions on one selected commit, and has none of the browser's Cut, Copy and Paste; a ref chip's menu has a Checkout item and none of the commit's (the commit row contains the chip, so the commit menu could swallow it); a chip's *New Branch…*, picked by keyboard, opens the dialog naming the chip's ref (REQ-LOG-121). The cases on the drawn menu's off items went with it.

<a id="e2e-log-113"></a>
## E2E-LOG-113 — no control is under the graph

**Where:** `tests/ui/log-toolbar.test.js:19` · **Covers:** REQ-LOG-113

Hit-tests the toolbar in a rendered Log: `elementFromPoint` at the filter input's centre must return the input itself, and every focusable control in the toolbar must be reachable the same way, so no canvas or scroller sits above them. A third case opens the Log as an editor tab (Open Another Log Tab) and presses Ctrl+A in its filter field, types and Enter: the field keeps what was typed and the page saw no `document.execCommand('selectAll')` by the time the host answered the filter (VS Code ran Select All a round trip after an unstopped Ctrl+A in an editor tab; red on 1eac17ce: 1).

<a id="e2e-log-003"></a>
## E2E-LOG-003 — the HEAD chip, filled with its colour

**Where:** `tests/ui/log-head-chip.test.js:39`, `tests/ui/log-row-cells.test.js:296` · **Covers:** REQ-LOG-003, REQ-LOG-004

A real window, the Log. In Default Dark+, Default Light+, Default High Contrast and Default High Contrast Light (every theme kind) the HEAD chip's computed background is the theme's `gitDecoration.modifiedResourceForeground` (read through a probe), its text reads at 4.5:1 or more on it, and another chip, where one is drawn, is not filled the same. Measured: Dark+ and High Contrast black on rgb(226, 192, 141), 12.16:1; Light+ and High Contrast Light white on rgb(137, 85, 3), 6.24:1. With the old stylesheet the chip's background is transparent and the case times out. Shots: `log003-head-chip-<theme>.png`.

(`log-row-cells.test.js`): a signed commit (not HEAD) carries a 75-character tag and branch. With compact references on (the default) and off, at a 420 px page and at the panel's full width (the Log's neighbours collapsed; a control asserts the row is wider than 700 px), every chip of that row ends before the next column's cell, stays inside the row's height, shows at most two lines (counted from its text's line boxes), ends in an ellipsis when cut, and no element of the row has the name in a `title`; at 420 px the long chip uses exactly two lines. The pointer on the first chip shows its whole name in an element drawn on top (hit-tested at both ends), inside the row, past the next column's left edge, with the Author, Date and Hash cells where they were; moving off folds it back. The strip starts at the chips' cell (1B). A row the keyboard moved to (`:focus-visible`) shows no strip (2B), and its `aria-label` holds the long tag and branch, also the one behind `+1` (a control asserts that a name is behind `+N`); a control run with the old `:focus-visible` rule put back failed this case. The pointer on `+N` hides the strip, which the chip beside it showed (the control): its names are in the popup of E2E-LOG-004. At 420 px the HEAD chip `▶ main` keeps `main` on one line (`mai / n`). Then the same containment and the hash alignment of E2E-LOG-115 in Default Dark Modern, Light Modern and High Contrast, narrow and wide, with a shot of each and of its hover: `log194-<theme>-<420|wide>[-hover].png`. Red first on `main`: the tag chip ended at x 532 in a 420 px row, the `+1` chip had the names in its `title`, and nothing showed on hover or focus. The suite collapses the Git panel's other views to widen the Log and expands exactly those again afterwards, by each view's *Git: Focus on … View* command, waiting for each; a view it cannot expand fails the suite (Gate B: the earlier restore left Worktrees collapsed, and E2E-BRN-064 failed after it). It also scrolls the Log to its top before it waits for its commits: a quiet reload keeps the place an earlier suite left (REQ-LOG-130), and the newest rows are not built nine rows down (Gate B).

<a id="e2e-log-004"></a>
## E2E-LOG-004 — the refs behind `+N`, in a popup

**Where:** `tests/ui/log-refs-popup.test.js:94` · **Covers:** REQ-LOG-003, REQ-LOG-004, REQ-LOG-092

A real window, the Log, a real pointer, commits with 2 refs, 12 refs and a very long branch name. The page's 500 ms timers are held by the test, which runs them itself. With the 150 ms timer held, the pointer on `+N` opens nothing until the timer runs, and the timer goes when the pointer leaves. The pointer on `+N` opens the popup: every ref in git's order, one on each line, none cut, the first in the colour of the row's chip, a name with `<b>` in it as text, inside the window, the cells where they were. On the last row in view it opens above its chip (a control asserts that there is no room below). With less height than its names need, it scrolls inside to the last one. It stays while the pointer is in it; a close waits after the pointer left, goes away when the pointer comes back, and closes it when it runs. Escape (the selected commit stays selected), a click outside, a scroll and a new branch on the commit close it at once. From the chip beside it, whose strip covers `+N`, the pointer still opens it. The right-click menu on a name has the entries of the chip's, and no close waits while that menu is open. A drag over a name and Ctrl+C give the name without its glyph, read back by a paste, and select no commit; a click selects the commit. Shots in Default Dark Modern and Light Modern: `refs-popup-<dark|light>-<2|12|long>.png`. A commit with three branches, two of which look the same because one has a U+200B in it, and one with a U+202E, shows each of these characters as its code, in the chips, the popup and the label of the row, while `data-name` keeps the name. A commit with 502 parents shows `2 parents not drawn` before its subject and in the label of the row.

```mermaid
stateDiagram-v2
  [*] --> Open: "pointer on +N"
  Open --> Waiting: "pointer left both"
  Waiting --> Open: "pointer back"
  Waiting --> [*]: "500 ms"
  Open --> Held: "right-click on a name"
  Held --> Open: "menu closed"
  Open --> [*]: "Escape, click outside, scroll, rows changed"
```

<a id="e2e-log-114"></a>
## E2E-LOG-114 — the graph column

**Where:** `tests/ui/log-graph-column.test.js:47` · **Covers:** REQ-LOG-114

Builds a wide history (unmerged branches, count computed from the pane's real width, removed afterwards) and checks in a rendered window that the row text keeps its floor whatever the graph wants, that the graph column can be scrolled to its far side, and that scrolling moves the lanes while leaving the subjects where they were.

<a id="ut-perf-003"></a>
## UT-PERF-003 — a fully scrolled Log appends its pages without copying them

**Where:** `tools/perf.test.mjs:26`, `tools/log-model.test.mjs:32`, `tools/log-model.test.mjs:117` · **Covers:** REQ-PERF-003

`appendPage` takes 50 pages of 500 rows into one array: it returns the same array every time, the 25 000 rows are in order, and a proxy counting the writes into the array sees at most two per row (the element and the length). The control: a copying append, the shape M5 removed, writes more than ten times that. The count replaced a 100 ms wall-clock bound that failed once at 152 ms in a full run under load: timing in tier 1 shares the machine with every other test file, and the property is copying, not speed (the `[...rows, ...page]` it replaced took 990 ms on 250 000 rows). A source check holds the two per-page appends E found, the host's `this.commits` and the webview's `rows`, to `appendPage` and not a spread; it fails on the old code.

M6 (`tools/log-model.test.mjs`): the Log's flat `LogModel` answers as the array of `{hash, parents, root}` did, the array's own functions being the oracle: over four random histories with merges, two roots and parents past the last loaded commit, appended 37 at a time, every loaded hash and two unloaded ones give the same parents, children, position and membership, and `navigate`, `resolveGoTo` and `comparePair` give the same answers through the model as through the array. A parent not loaded yet is named by its hash and becomes an index when it arrives; `reset` forgets the waiting parents too; over a 1 000-page replay the waiting parents are never more than the distinct ones that never arrive, plus the next page's; a commit appended twice is kept once. The webview's `internPeople` swaps each row's names and emails for one pooled string per value and keeps every value.

<a id="ut-perf-002"></a>
## UT-PERF-002 — the window is the viewport, not the history

**Where:** `tools/perf.test.mjs:67` · **Covers:** REQ-PERF-002

Checks `visibleWindow`. The same number of rows is built for 250 000 commits as for 500; it grows with the viewport; it windows around the scroll position; it clamps when the list shrinks under the scroll position; builds nothing for an empty list; never asks for a negative row; and is what the webview actually imports rather than a second copy.

<a id="ut-perf-006"></a>
## UT-PERF-006 — a filtered page comes out of the index

**Where:** `tools/log-index-page.test.mjs:19`, `tools/log-index.test.mjs:297` · **Covers:** REQ-PERF-006

Two files. `log-index-page.test.mjs`: a filtered page is read out of the already-resolved hash list (`pageOfHashes`), git is asked for exactly those commits with `--no-walk=unsorted` and the hashes after the option terminator, `--no-merges` is kept, the index only answers when it can answer exactly, and its matches equal git's. `log-index.test.mjs`: the index body is searched as text before being parsed into objects; the candidate set is a superset before it is an answer; a regex parses everything because an anchor would lie; it combines with other dimensions exactly as a full parse does; an empty body and filter invent nothing; case-insensitive search makes no lower-cased copy of the body for an ASCII needle and still equals a full parse with `İ`, `ß`, `ǅ` and the Kelvin sign in the messages; a needle in more than 20 000 lines falls through to a full parse.

Test blocks with this ID:

- `tools/log-index-page.test.mjs:19` — a filtered page comes out of the index
- `tools/log-index.test.mjs:253` — the index is searched before it is built into objects

<a id="ut-perf-011"></a>
## UT-PERF-011 — when a commit-graph is offered

**Where:** `tools/commit-graph.test.mjs:22` · **Covers:** REQ-PERF-011

Checks `commitGraphDecision`. A graph is offered once the page takes longer than five seconds; nothing for a fast log; asked once per repository whichever way it was answered; never written in an untrusted workspace; nothing for a repository that already has one; settings `on` and `off` are honoured; the write command covers everything the refs reach with changed-path filters; the setting is declared in the manifest, defaulting to `ask`.

<a id="it-perf-001"></a>
## IT-PERF-001 — first paint on large

**Where:** `tests/integration/large/budgets.test.ts:78` · **Covers:** REQ-LOG-100

On the large reference repository (with a commit-graph written first, because the budget is stated with one), focuses the log and asserts the first screen paints within 1 000 ms.

<a id="it-perf-003"></a>
## IT-PERF-003 — extension-host heap with the log fully scrolled

**Where:** `tests/integration/large/budgets.test.ts:128` · **Covers:** REQ-ARC-023, REQ-PERF-003

On the large repository, scrolls the log through all 250 000 commits and asserts the extension-host heap stays under 250 MB. The heap is read after a forced collection (the flag set at run time, `gc` taken from a fresh context) and the growth printed: 108.8 MB before M6 (two runs, 108.9 and 108.7), 31.6 and 32.6 MB after.

<a id="it-perf-006"></a>
## IT-PERF-006 — filtering large

**Where:** `tests/integration/large/budgets.test.ts:181` · **Covers:** REQ-PERF-006

On the large repository, applies a text filter and asserts first results arrive within 500 ms (the index path).

<a id="it-perf-008"></a>
## IT-PERF-008 — the host stays responsive while the index builds

**Where:** `tests/integration/large/budgets.test.ts:487`, `tests/integration/default/index-maintenance.test.ts:21` · **Covers:** REQ-PERF-008

Two suites. In the default host, counts `for-each-ref` invocations after a plain file save versus after a commit that moves HEAD: saving must not re-ask git whether every index is stale, a commit must. On the large repository, a full index build is run (after discarding the saved index) while an unrelated built-in command is probed; the worst round trip must be under 100 ms, with controls that the build took over 5 s and more than 100 probes ran.

Test blocks with this ID:

- `tests/integration/large/budgets.test.ts:402` — the host stays responsive while the index builds
- `tests/integration/default/index-maintenance.test.ts:21` — a save does not re-ask git whether every index is stale

<a id="it-perf-011"></a>
## IT-PERF-011 — the commit-graph offer

**Where:** `tests/integration/large/budgets.test.ts:234` · **Covers:** REQ-PERF-011

On the large repository (any commit-graph removed before each case), checks the commit-graph offer: a graph written while the user has scrolled does not drop the rows they scrolled to (a graph changes speed, not rows); with the setting off nothing is written however slow the page; with the setting on one is written without asking. A second block, in `tests/integration/default/log-args.test.ts`: in a linked worktree made in a temporary folder, after `commit-graph write --split`, the old place (`objects/info/commit-graph` under the worktree's git directory) has nothing and the chain is under the common directory (the controls), and the log view's `hasCommitGraph` answers true; a961c294 looked only for the single file, under the git directory.

<a id="e2e-perf-002"></a>
## E2E-PERF-002 — the log renders a viewport, not a history

**Where:** `tests/ui/large/log-window.test.js:23` · **Covers:** REQ-ARC-034, REQ-PERF-002

On the 250 000-commit reference repository, loads the whole history through the real webview a page at a time and compares the DOM node count inside the scroller against the 500-commit reading: it must not grow. Row count is read back from `aria-rowcount`. The page-size setting is written into this run's own workspace file (`<TEST_RESOURCES>/large.code-workspace`, written fresh at each launch), never into the shared repository, so a run beside it or a dead run's leftover cannot change the first page (a planted `<large>/.vscode/settings.json` at 25 000 failed it before, `the log never loaded its first page of 500`).

<a id="ut-arc-010"></a>
## UT-ARC-010 — the graph is a webview, declared as one

**Where:** `tools/log-view.test.mjs:627` · **Covers:** REQ-ARC-010

Source checks that the log is registered as a `webview` view, through `registerWebviewViewProvider`, never as a tree view.

<a id="ut-arc-030"></a>
## UT-ARC-030 — a strict policy, and a nonce that is new every load

**Where:** `tools/log-view.test.mjs:58`, `tools/containment.test.mjs:645` · **Covers:** REQ-ARC-030

Checks the webview's content security policy and script embedding. Every page's frame comes from one `webviewDocument` (audit D2): doctype, charset, the policy before the stylesheet, the title, HTML-escaped (`&<>"`), the viewport only when asked, and a scan of `src/` fails if any other file writes its own `<!doctype html>`. The policy starts from `default-src 'none'`; two loads get different nonces; inline script is never allowed; the policy carries the webview origin it is given; and (in `containment.test.mjs`) a repository-controlled payload cannot close the `<script>` element it is embedded in.

Test blocks with this ID:

- `tools/log-view.test.mjs:32` — a strict policy, and a nonce that is new every load
- `tools/containment.test.mjs:301` — a payload cannot close the script element it sits in

<a id="ut-arc-031"></a>
## UT-ARC-031 — the message union has a producer and a consumer for every kind

**Where:** `tools/log-view.test.mjs:132`, `tools/history-protocol.test.mjs:20`, `tools/history-protocol.test.mjs:44`, `tools/log-view.test.mjs:915`, `tools/tree-pages.test.mjs:84` · **Covers:** REQ-ARC-031, REQ-TST-032

The block at the end of `log-view.test.mjs` covers the two panels that key on `type` rather than `kind`: `isTypedMessage` accepts only an object with a string `type` (null, a string, a number, an array, an empty object, a numeric `type` and a `kind`-shaped message are all refused), and the rebase and merge editors' handlers take `raw: unknown` and check it first — a page VS Code restored from an older build used to throw inside them as an unhandled rejection.

Checks the message protocol. Every kind in both directions is enumerated, each declared kind is accepted, an unknown kind is discarded rather than throwing, and malformed values are discarded. A second file (`history-protocol.test.mjs`) applies the same standard to the History view's own protocol: it accepts a row activation, a revision open, every declared menu action, a tab index and a request for more; refuses non-objects, unknown kinds, unknown actions, non-string hashes and bad indexes; ignores extra properties. A third (`tree-pages.test.mjs`, covb) holds the tree pages' `isFromTreePage` (Changes, Branches, Worktrees) to it: every `FromTreePage` kind is accepted as the page sends it, and a missing or mistyped field, an unknown kind or a non-object is refused.

Test blocks with this ID:

- `tools/log-view.test.mjs:78` — the message union has a producer and a consumer for every kind
- `tools/history-protocol.test.mjs:20` — what the History view accepts
- `tools/history-protocol.test.mjs:44` — what it refuses

<a id="ut-arc-032"></a>
## UT-ARC-032 — the theme rule rejects a literal colour

**Where:** `tools/log-view.test.mjs:647` · **Covers:** REQ-ARC-032

Checks the theme rule: a stylesheet scan flags hex, functional and named literal colours, passes `--vscode-*` tokens and the two literals the requirement allows, does not flag a token whose name merely contains a colour word, and finds no literal colour in the shipped stylesheet.

<a id="ut-arc-033"></a>
## UT-ARC-033 — surviving being hidden without retaining the DOM

**Where:** `tools/log-view.test.mjs:676` · **Covers:** REQ-ARC-033

Checks that the log view does not set `retainContextWhenHidden` and persists scroll position and selection through `getState` / `setState` instead.

<a id="ut-arc-034"></a>
## UT-ARC-034 — Lit for the chrome, canvas for the graph, neither in the other place

**Where:** `tools/log-view.test.mjs:696` · **Covers:** REQ-ARC-034

Source checks on the webview: Lit is used for the chrome and a canvas for the graph, each in its own half; Lit stays off the per-frame scroll path however many calls deep; rows are built with plain DOM rather than a template.

<a id="it-log-030"></a>
## IT-LOG-030 — Filter Log by Path shows only the commits that touch the path

**Where:** `tests/integration/default/log-details-pane.test.ts:87` · **Covers:** REQ-LOG-030

`main` and `side` each commit after a common base, `main` under `dir/`, then merge. The control: unfiltered, the side commit is a row. **Filter Log by Path** with `dir` leaves the commit under `dir/` and drops the side commit, and the toolbar state carries a `path` chip. A path outside the repository (`../outside`) adds no chip. The first run found a defect: a stale commit index answered the filter and returned no rows.

<a id="it-log-062"></a>
## IT-LOG-062 — a merge commit offers its changes to each parent separately

**Where:** `tests/integration/default/log-details-pane.test.ts:118` · **Covers:** REQ-LOG-062

The same merge. Its details carry two sections, `[1, <first parent>, side.txt]` and `[2, <second parent>, dir/main.txt]`; opening `dir/main.txt` with `parent: 2` opens a diff whose left side is the second parent. The control: an ordinary commit carries no sections.

<a id="it-log-063"></a>
## IT-LOG-063 — the details carry the Log's path filter for the pane to restrict to

**Where:** `tests/integration/default/log-details-pane.test.ts:159` · **Covers:** REQ-LOG-063

The merge's details carry `filteredPaths: []` unfiltered and `['dir']` after **Filter Log by Path** with `dir`. The restriction itself is `onlyAffected` in the webview (unit-tested in UT-LOG-060); the toggle is drawn there.

<a id="it-log-033"></a>
## IT-LOG-033 — the branch filter is sectioned, and two refs show their union

**Where:** `tests/integration/default/log-branch-picker.test.ts:127` · **Covers:** REQ-LOG-033

`feature/x` and `other` each commit off `main`, a tag sits on `main`, and both branches were checked out a moment ago. The quick pick is stubbed and its items read. The control: unfiltered, `other`'s commit is a row. The picker has the HEAD, Local Branches, Tags and Recent sections, Recent holding a just-checked-out branch; ticking `main` and `feature/x` shows both their commits and not `other`'s. Before 2026-10-09 the picker was one flat list.

<a id="it-log-034"></a>
## IT-LOG-034 — excluding a ref from the branch filter hides its commits

**Where:** `tests/integration/default/log-branch-picker.test.ts:152` · **Covers:** REQ-LOG-034

The same branches. Pressing `feature/x`'s button marks every row of it `excluded`; accepted with nothing ticked, the Log drops `feature/x`'s own commit and keeps `other`'s, and the chip shows `-feature/x`.

<a id="it-log-008"></a>
## IT-LOG-008 — Collapse Linear Branches folds a run into the row above it

**Where:** `tests/integration/default/log-columns.test.ts:159` · **Covers:** REQ-LOG-008

Five commits on `main`, the second tagged `kept`. The control: expanded, every commit is a row. **Collapse Linear Branches** resolves to `true`; the two commits under the tip leave the rows, the tip carries `collapsed: 2`, and the tagged commit stays a row. The title bar then shows **Expand Linear Branches** in its place, which resolves to `false`; the run is back with no count and Collapse is shown again. The titles are read as a menu shows them: the manifest's items in the view's title menu whose `when` holds over the published context keys (`shownTitles`, DESIGN.md D12).

<a id="it-log-020"></a>
## IT-LOG-020 — the header hides and shows columns, and the choice persists

**Where:** `tests/integration/default/log-columns.test.ts:48` · **Covers:** REQ-LOG-020

`toggleColumn` with `hash` posts settings with `hiddenColumns: ['hash']`, and a newly resolved view starts with it hidden. `subject` and a non-column change nothing. `hash` again shows it. VS Code's header menu, as its commands run with the header's context (`columnContext`): Hide Hash Column hides it, Show Author Column with Author shown changes nothing, Show Hash Column shows it again, and Author and Date are hidden and shown back the same way.

<a id="it-log-021"></a>
## IT-LOG-021 — a dragged column layout is normalised, stored per workspace, and restored

**Where:** `tests/integration/default/log-columns.test.ts:126` · **Covers:** REQ-LOG-021

`setColumnLayout` with order `hash, bogus, author` and widths `author 10, date 'wide', bogus 99, hash 120.4` posts `order: hash, author, subject, date` and `widths: author 40, hash 120` — the unknown column dropped, the missing ones appended, a width raised to 40 and rounded, a non-number dropped — and a newly resolved view gets the same. Reset Column Order and Widths from VS Code's header menu (`gongjubao.logResetColumns` with the header's context) puts the default order back, with no widths, after a layout was set (the control).

<a id="e2e-log-021"></a>
## E2E-LOG-021 — the column header

**Where:** `tests/ui/log-columns.test.js:54` · **Covers:** REQ-LOG-020, REQ-LOG-021

In a real window: the header has Author, Date, Hash in the rows' order; Alt+Left on Hash moves it before Date in the header and in the rows; dragging Hash's left edge 60 px widens the header cell by at least 50 px and the row cell to within 1 px of it; VS Code's own header menu (a right-click on the header, picked by Down and Enter) lists Hide Author Column, Hide Date Column, Hide Hash Column and Reset Column Order and Widths, hides Hash from header and rows with no drawn menu opened, then lists Show Hash Column in Hash's place with one separator, and shows it again. **Reset Column Order and Widths** from the same menu restores the layout afterwards. The first case: a real click on the Hash header (the drawn menu is the header names' drop-down) opens the column menu with the shared `.ij-menu` look, the menu is named Columns, each shown column's item reads its plain name (Author, Date, Hash) with `aria-checked` true and a 16 px check glyph inside the item's left padding, the check column (DESIGN §7.4; before, a `✓` in the label), Tab closes it and gives the Hash cell the focus back (red on 8d0c77a9), it is opened again, the webview has the focus (the control), and a real click on the editor area outside the webview closes it within 5 s (`document.hasFocus` false, the second control). The resize is dispatched as pointer events in the page, because WebDriver's pointer actions do not reach the nested webview frames (measured: none arrived). The mouse drag to reorder is not driven at all — WebDriver cannot synthesise HTML5 drag-and-drop in Chromium — and Alt+Left calls the same `moveColumn`.

<a id="e2e-log-008"></a>
## E2E-LOG-008 — a collapsed run is one row that says how many it hides

**Where:** `tests/ui/log-columns.test.js:170` · **Covers:** REQ-LOG-008

Four commits on a branch of their own. After **Collapse Linear Branches** from the palette, the tip's row reads `collapse demo 4 ⋯ 3 more` and the three below are not rows; after **Expand Linear Branches**, they are.

<a id="ut-log-122"></a>
## UT-LOG-122 — incoming commits, per branch, by name

**Where:** `tools/incoming.test.mjs:11` · **Covers:** REQ-LOG-122

`for-each-ref` output with a branch behind its upstream, one with no upstream and one ahead of a local upstream parses to the two with upstreams, `behind` true only for the first; the rev-list asks for `<upstream> ^<branch>`, bounded at 1 000, after `--end-of-options`; an upstream that is not a ref (`--output=notes`, from a fetch refspec) is no upstream; names read `origin/main`; a filtered Log adds a filtered branch's upstream once; the row's accessible name ends `incoming from origin/main`.

<a id="it-log-122"></a>
## IT-LOG-122 — commits the upstream has and the branch has not are drawn as incoming

**Where:** `tests/integration/default/log-incoming.test.ts:14` · **Covers:** REQ-LOG-122

`incoming-demo` is pushed with one commit more than the local branch keeps: that commit's row carries `incoming: origin/incoming-demo` and the branch's own does not (the control). The remote then gains a commit under another name and has the branch pointed at it there, so nothing local knows (asserted); **Fetch** redraws the Log with the new commit incoming, without a reload. Moving the branch to its upstream makes both ordinary — which needed a fix, as moving a branch that is not checked out never reloaded the Log.

<a id="e2e-log-122"></a>
## E2E-LOG-122 — incoming commits are hollow

**Where:** `tests/ui/log-incoming.test.js:30` · **Covers:** REQ-LOG-122

In a real window, the same fixture: the incoming row's accessible name says `incoming from origin/incoming-e2e`, and the lanes canvas at its dot's centre differs from its rim (empty), while the branch's own commit has centre and rim alike (filled, the control).

<a id="e2e-log-123"></a>
## E2E-LOG-123 — the lanes show through a selected row

**Where:** `tests/ui/log-selection-lanes.test.js:28` · **Covers:** REQ-LOG-123

Two commits made on the scratch branch; the Log's second row selected. At the lane's position inside that row, `elementsFromPoint` (with the canvas taking pointer events for that one reading) finds the lane canvas on top. Without the canvas's `z-index` it fails: the row is on top, its highlight `rgba(255, 255, 255, 0.13)` over the lanes — the user's screenshot.

<a id="it-perf-113"></a>
## IT-PERF-113 — the Log reads the Current Branch highlighter once per reload

**Where:** `tests/integration/default/log-highlight-inputs.test.ts:19` · **Covers:** REQ-PERF-013

Two commits on a side branch and three on `main`, `log.initialPageSize` 2, the Log resolved against a stub webview. Turning *Current Branch* on (through the command's quick pick) reloads and must run `git rev-list … main` (the control); the next two pages must run it **no more**, and every row the page shows (from the last `graph` on) is highlighted exactly when `git rev-list main` lists it. Every run starts a reload just before the toggle: counting every page ever posted read that reload's unhighlighted, already-replaced rows — B's two full-run failures, 3 of 3 when forced. A second case checks the counting itself: a later `graph` replaces an earlier one, and the count of every posted page holds the stale row (the control). A commit on `main` then moves the tip, and a reload (the state event's or the test's own) runs it again. The suite deletes its `side` branch afterwards: `reset()` keeps branches, and IT-LOG-030 and IT-BRN-030 failed on the one it left. Before the fix each page re-ran it (1.33 s per page on the reference repository).

<a id="it-perf-114"></a>
## IT-PERF-114 — a page of 200 signed commits is drawn without verifying them

**Where:** `tests/integration/default/log-signed-page.test.ts:24` · **Covers:** REQ-LOG-115

200 empty commits signed with a fresh ed25519 key (`gpg.format=ssh`, an allowed-signers file), checked first: git's own `%G?` reports `G` for all 200 (the control). A reload's `git log --date-order` page must not ask for `%G?` and must take at most 500 ms of git (`VERIFIED_MS`, 100 ms until perfflake, when the 0.11.6 release failed it at 104 ms under load); on the old format it asked for `%G?` and took 1 247 ms in a shell. With *Verified* chosen in the signature filter, the page asks for `%G?` again and takes more than 500 ms of git (the control that the bound still tells a verifying page from one that does not: 1 628 ms when that bound was asserted on it, red first), and exactly the 200 signed commits are shown, with the unsigned seed commit read and filtered out.

<a id="it-log-115"></a>
## IT-LOG-115 — the Log answers the signatures of the rows on screen

**Where:** `tests/integration/default/log-signature-badge.test.ts:18`, `tests/integration/default/blame-signature.test.ts:14` · **Covers:** REQ-LOG-115

60 commits signed with a fresh ssh key git trusts, over the unsigned seed; the Log reloaded against a stub webview. The page's rows carry no `signature` (the control: a badge can only come from the lookup). `lookUpSignatures` with the 50 newest hashes, the seed, `HEAD@{1}` and a hash not in the Log must run **one** git process, drop the last two, and post for each asked hash exactly `signatureBadge` of git's own `%G?` for it — `signed` for the newest, `null` for the seed. Asked again for five of them, it answers without another git process.


Blame's hover (second block): a file with one line from an unsigned commit and one from a commit signed with a fresh ssh key git trusts (git's own `%G?` says `N` and `G` — the oracle). Annotated, the signed line's hover reads `` `<hash>` · 🔒 Signature verified `` beside the hash, the unsigned line's hover carries no signature mark (the control), and the executor saw exactly one `%G?` lookup for the window — not one per line. The hover text is read through blame's `hoverText` test surface, since no API reads a decoration's `hoverMessage`.
<a id="e2e-log-132"></a>
## E2E-LOG-132 — a commit's files boxed and coloured by status

**Where:** `tests/ui/log-files.test.js:47` · **Covers:** REQ-LOG-132

A commit on HEAD that modifies, adds, deletes and renames a file (`lgf/`), selected in the Log: four rows, one per letter M, A, D, R. Each box's border is its status's `gitDecoration.*ResourceForeground` as the theme computes it (a probe span), and M, A and D are three different colours; Default Dark Modern gives renamed the same colour as added (both `rgb(115, 201, 145)`, measured), so R is told apart by its letter and its two boxes. Each box's text is its border's colour, it has a tint, it is not struck through and shows a pointer; the letter after it is `descriptionForeground`, as a probe span computes it. The rename reads `old-name.txt → new-name.txt R`, two boxes, the old one dashed and not a button, the new one a button. The files hold four tab stops, one per file. The pointer over `mod.txt` underlines it; Enter on the focused `added.txt` box opens a tab named for it. A second case: a right-click on `mod.txt` opens VS Code's own menu with all nine items (Show Diff for This Commit, Compare with Local, Show File at Revision, Show History, Blame Revision, Copy Path, Save Patch for This File…, Revert This File's Changes, Apply This File's Changes, the History's words) in three groups (two separators); on `gone.txt`, which the commit deleted, only Show Diff for This Commit, Show History, Copy Path, Save Patch for This File… and Apply This File's Changes; Shift+F10 on the focused `mod.txt` box opens the same nine; the page draws no menu of its own. The commit's row is clicked only while it is not selected: a click on the one selected row clears the selection (REQ-LOG-110), and the waits used to click on every poll, so a poll could take the selection off while the pane still showed the files; the case then passed its waits with nothing selected and failed at the hover step with `scrollIntoView` of undefined (2 of 3 tier 3 main windows on reviewfix 26881ab1, 0 of 3 on main; a page trace showed select, a clear by that click, and a select).

<a id="e2e-log-115"></a>
## E2E-LOG-115 — a signed commit shows a lock beside its hash in the Log

**Where:** `tests/ui/log-signature-lock.test.js:28`, `tests/ui/log-row-cells.test.js:522` · **Covers:** REQ-LOG-115, REQ-LOG-020

On the scratch repository, an unsigned commit and then one signed with a fresh ssh key (the repository's `gpg.ssh.allowedSignersFile` names it). In the rendered Log the signed row gains `.signature.signed`, labelled *Signature verified*, once the view holds still; the unsigned row has no badge. The tint is not asserted: `log.signatureTint` is off by default.

(`log-row-cells.test.js`): with a signed commit beside unsigned ones and a long branch, at a 420 px page, at 260 px (what the details pane leaves of a 420 px Log) and at the panel's full width (the Log's neighbours in the Git panel collapsed), every visible row's hash text (its own box, read through a range) starts and ends at the same x, the Hash column ends inside its row, and the lock is after the hash, inside the Hash column. The 260 px case was red against the first fix's 12em floor for the subject's column (the Hash column ended at x 278 in a 260 px row). Red first on `main`: at 420 px the signed row's hash started at x 206 with the lock at 185 before it, and the other rows' hash cells started at 160 and 190. With `log.hostVerification` set to `github` and a host verdict handed to the page, the same at 420, 260 and full width, and the column cuts nothing: the host's mark after the lock, inside the column (the mark at x 419–427 in a cell ending at 412). With `log.referencesOnLeft` at 420 px, the same alignment, every Author cell wider than 0 and the header's Hash at the rows' x (Author 0 px and the Hash cell ending at 464.5 in a 420 px row, `main` was not broken there). Each column title (Refs, Subject, Author, Date, Hash) starts at its column's x in the first row, ±1 px, at 420 px and full width, references inline (removed the case with the references on the left, designer re-check: red on 6923a528, *Author* at 196 against 182 inline at 420 px, 224 against 196 on the left, the Subject title 14 px off with the references on the left, wide). Then a side branch merged with `--no-ff` gives rows of two lanes beside rows of one (a control asserts two different indents): every visible row's Author, Date and Hash start at their titles' x, ±1 px, at 420 px and full width, references inline (red with the per-row `--lane-gap` taken out: the merge row, indent 28, had Author at 187.6 against its title at 196). With an always-shown scrollbar in the list (a style the case adds; a control asserts it takes at least 10 px), every title starts and ends where its column does, ±1 px, at 420 px and full width (red without the header's scrollbar padding: Hash title at 327.5, its column at 312.5).

<a id="it-log-040"></a>
## IT-LOG-040 — Not Cherry-Picked Commits greys what the chosen branch already has

**Where:** `tests/integration/default/log-cherry-source.test.ts:18` · **Covers:** REQ-LOG-040

`main` gains `picked.txt` and `kept.txt`; a branch `source` from the seed gets a commit of its own and then a cherry-pick of `picked.txt` (its own commit first, or the pick would be the same commit object). Turning the highlighter on offers the other branches (`source`, not `main`); with the pick cancelled nothing is greyed (the control). Off and on again with `source` chosen, the greyed rows are exactly `git cherry source main`'s already-there commits, one. Toggling Merge Commits beside it does not ask again and keeps the stored source.

<a id="it-log-002"></a>
## IT-LOG-002 — the layout's cost grows with the commits, not their square

**Where:** `tests/integration/perf/ratios.test.ts:63` · **Covers:** REQ-LOG-002

The timing half of UT-LOG-002, moved under the `perf` label, which the landing gate runs with the machine to itself. 9 900 commits of a branchy history are laid out completely (the control), and on samples taken alternately with a quarter of them (medians), four times the commits cost under 12 times as much; a quadratic stand-in on the same inputs reads over 12 (the control of the ratio; 21.9–27.4 at load 17 in tier 1, 4.0–6.8 for the layout).

<a id="it-log-052"></a>
## IT-LOG-052 — a hash in a commit message goes to that commit

**Where:** `tests/integration/default/log-message-links.test.ts:14`, `tests/integration/perf/ratios.test.ts:137` (the time limit, under `perf`) · **Covers:** REQ-LOG-052

A commit whose message names an earlier commit by a 10-character hash and `ABC-42`, with `log.issuePattern` `ABC-(\d+)` and `log.issueUrl` `https://issues.example/ABC-{id}`: its details carry a commit link to the hash and an issue link to `https://issues.example/ABC-42`. A second case (webfollow) sets `log.issuePattern` to `(x+)+$` and asks twice for the details of a commit whose subject is thirty `x`s and a `!`: each answer arrives within the limit plus two seconds, with no issue links, and the output channel is warned once; the control, the plain path on 25 characters in the same host, runs past the limit. `goToRevision` with the hash selects the earlier commit; with `main^{/the commit}` nothing is selected.

## Planned tests, not implemented

IDs a requirement's trace names that have no describe/it/test title in the code. Where the ID is mentioned in a comment, that is said.

| ID | requirement | what it would test |
|---|---|---|
| IT-LOG-001 | REQ-LOG-001 | real-git version of the layout fixtures; only mentioned in the header comment of `tools/log.test.mjs:5` ("belongs to tier 2"), no block exists |
| E2E-LOG-020 | REQ-LOG-003 | High Contrast Dark, colour rendering off, four ref kinds still distinguishable in a rendered window (UT-LOG-003 covers the cues as data only) |
| IT-LOG-004 | REQ-LOG-004 | compact-references toggle through a host and a rendered pane |
| IT-LOG-006 | REQ-LOG-006 | tag-names toggle |
| IT-LOG-009 (the other cases) | REQ-LOG-009 | sort order, first-parent and no-merges against real git; the entry above checks the parked stream against the `--skip` route, not the order options |
| IT-LOG-022 | REQ-LOG-022 | a rebased commit shows the author marker, a normal one does not, in a real repository |
| IT-LOG-031 | REQ-LOG-031 | `[` with Regex on shows a validation message and keeps results, end to end |
| IT-LOG-032 | REQ-LOG-032 | filter to a nonexistent author shows the empty state and Reset filters restores the view (IT-LOG-118 does the host half without the webview) |
| E2E-LOG-033 | REQ-LOG-033 | branch picker in a rendered window |
| UT-LOG-034 | REQ-LOG-034 | branch exclusion as a model; the exclusion assertions exist inside the `UT-LOG-033` blocks (`tools/log-filters.test.mjs:183-205`) and the ID appears only in that file's header comment (line 3) |
| IT-LOG-035 | REQ-LOG-035 | second log tab keeps its own filter state, in a host |
| IT-LOG-036 | REQ-LOG-036 | filters persist across a reload and the restore is announced |
| IT-LOG-050 | REQ-LOG-050 | details content (message, hashes, author, signature, root) for a real signed and unsigned commit |
| IT-PERF-051 | REQ-LOG-051 | lazy containment on demand, never per row; the implementation is not wired (see notes) |
| IT-LOG-053 | REQ-LOG-053 | three commits selected: summary count, union of files, no Compare Versions |
| IT-LOG-060 | REQ-LOG-060 | changed-files tree grouping persists |
| E2E-LOG-061 | REQ-LOG-061 | per-file menu in a rendered window |
| IT-LOG-070 | REQ-LOG-070 | diff preview placement persists across reload |
| E2E-LOG-070 | REQ-LOG-070 | diff preview placement in a rendered window |
| E2E-LOG-082 | REQ-LOG-082 | Ctrl+L focuses the text filter in a rendered window |
| IT-LOG-090 | REQ-LOG-090 | presence and enablement matrix for the commit menu in a host; only named in the header comment of `tools/log-menu.test.mjs:4` ("IT-LOG-090…092 need a rendered menu in a host") |
| IT-LOG-091 | REQ-LOG-091 | during a paused rebase, Edit Commit Message is disabled with a tooltip naming the rebase |
| IT-LOG-092 | REQ-LOG-092 | ref chip menus in a host (IT-LOG-121 covers part of this) |
| E2E-LOG-092 | REQ-LOG-092 | ref chip menu in a rendered window (E2E-LOG-090 covers it under the other ID) |
| IT-PERF-101 | REQ-LOG-101 | text filter over 100 000 commits within 500 ms with the index built (IT-PERF-006 measures 250 000) |
| IT-LOG-102 | REQ-LOG-102 | deleting the index mid-session gives identical filter results |
| IT-LOG-103 | REQ-LOG-103 | large repository has indexing disabled by default and the command offers to enable it |
| IT-LOG-104 | REQ-LOG-104 | Refresh re-reads refs and reloads the visible page (IT-LOG-118 calls refresh as a step) |
| IT-LOG-105 | REQ-LOG-105 | click a changed file, left side is the parent, right is the commit, in a host |
| IT-LOG-106 | REQ-LOG-106 | three repositories, select the second, only its changes show; clear restores |
| IT-LOG-107 | REQ-LOG-107 | pane shows `Alice Anderson`, `abc1234`, `Good signature`; clicking the hash copies all 40 characters |
| UT-LOG-108 | REQ-LOG-108 | every shortened field has its full value in its tooltip |
| UT-LOG-109 | REQ-LOG-109 | stylesheet rule: subject is last to lose space, author/date hidden while the pane is open (UT-LOG-107 covers part of it) |
| IT-LOG-109 | REQ-LOG-109 | 400 px sidebar with the pane open, every subject legible |
| UT-LOG-110 | REQ-LOG-110 | click-again and Escape clear the selection (UT-LOG-107 and UT-LOG-116 cover part of this) |
| IT-LOG-110 | REQ-LOG-110 | select a commit, press Escape, no pane and no selected row |
| UT-LOG-112 | REQ-LOG-112 | revert-this-file patch logic as a unit |
| UT-LOG-113 | REQ-LOG-113 | no focusable element under the canvas, as a unit |
| E2E-LOG-116 | REQ-LOG-116 | Ctrl-click and Shift-click select rows and the menu enables Compare Versions, in a rendered window |
| UT-LOG-117 | REQ-LOG-117 | two-commit details list as a unit (IT-LOG-116 covers the git call) |
| IT-LOG-117 | REQ-LOG-117 | two commits ten apart list the files that differ and name both |
| E2E-LOG-118 | REQ-LOG-118 | filter toolbar icons and pickers in a rendered window |

The second block, under the `perf` label: `issueMatches('(x+)+$', …)` on thirty `x`s and a `!` reports `timedOut` (the control) and returns in under the 50 ms limit plus 200 ms.

<a id="ut-arc-035"></a>
## UT-ARC-035 — a page loads no script or stylesheet by URL

**Where:** `tools/page-inline.test.mjs:22` · **Covers:** REQ-ARC-035

No file under `src/` outside the page code builds a webview URI, writes a `<script src=>` or a stylesheet link; the control is that the eight pages calling `inlineScript` are found. `inlineScript` draws `<script nonce="…">` and refuses a source holding `</script` (any case) or `<!--`; `inlineStyle` draws `<style>` and refuses `</style` and `@import`; the frame carries the stylesheet as `<style>`, with no `<link>`. Every page file the pages name (`merge.js`, `side-by-side.js`, `three-way.js`, `webview.js`, `history.js`, `review.js`, `switch-page.js`, `worktree-page.js` and their stylesheets) is read from `out/` and inlines without being refused, so a bundle that grows a `</script` fails here, not in a window. Red first on 763500a7 (before the fix): all three cases failed, the first listing 12 files that loaded by URL.

<a id="ut-log-134"></a>
## UT-LOG-134 — a compact graph

**Where:** `tools/log-compact.test.mjs:36` · **Covers:** REQ-LOG-134

Pure, `CompactGraph` over `layout()`'s rows. A side commit whose parent is nine rows down is drawn as its first and last segment, a downward arrow on the row below the child naming the parent and an upward one on the row above the parent naming the child, in the line's own lane colour; the rows between draw main's lane alone, in column 0, and the width is 2. A link of six rows is drawn whole with no arrow. With HEAD on the side commit its line is column 0 on every row, marked current, and main moves to column 1; nothing collapses. Selecting either end keeps the link whole. A link to a parent not loaded keeps its first segment and a downward arrow naming that parent. Rows appended in slices draw as rows given at once. Before: the module did not exist, all six failed.

<a id="ut-perf-117"></a>
## UT-PERF-117 — a Log page sent without the segments the row above implies

**Where:** `tools/log-pack.test.mjs:51` · **Covers:** REQ-LOG-001

Pure, `packEdges` and `unpackEdges` over `layout()`'s rows. A page of 1 000 main commits under 400 open branches (241 000 segments, the shape a soak measured at 26 MB a page) is packed to under three segments a row and a twentieth of its JSON, and unpacked to exactly the page. Sixteen seeded random histories (seeds 17 to 32 of the forty it began with: each takes every path of `packEdges` any of the forty took, and 18 and 32 are the two with a row the row above predicts nothing for; merges, octopus merges, shared parents, parents outside the page), with and without long edges, unpack to exactly what was packed, with more than 8 000 rows packed and rows kept whole the exception. Pages are compared as the wire carries them, as JSON (`toEqual` runs only on a difference, for its diff): `toEqual` over these pages' 550 000 segments was 850 of the cases' 1 000 ms and ran past vitest's 5 s under load; the two large cases have the runner's 120 s guard, as they assert no time. The first row of any slice is kept whole, so a message stands alone; a page with nothing to imply is left unmarked. Before: the functions did not exist.

<a id="ut-perf-118"></a>
## UT-PERF-118 — the commit index file is read and rewritten a block at a time, and written a bounded batch at a time

**Where:** `tools/index-file.test.mjs:35` · **Covers:** REQ-LOG-101, REQ-PERF-003

`readHeaderLine`, `replaceHeadWith`, `resumePointOf` and `batchWriter` over real files in a temporary folder. Replacing the header keeps every byte after it, multi-byte text included, through `<path>.next.<pid>.<random>` and a rename, with no such file left behind; a missing file answers `null` and `false`, a file that is only a header is replaced whole, as the old reader did, and a head abandoned part-written (a cancelled walk) leaves the file as it was and no temporary file. The release 0.11.16 review, N2: the file replaced by another writer between the header read and the copy (a longer header) is left as that writer made it and the rewrite answers `false`, as the rest is copied only from a handle whose own first line is still the header read; two rewrites in flight together use two files, the first lands whole and the second, finding a header it did not read, changes nothing. Red on 45c66793: the rewrite answered `true` and cut the other writer's first record. N4: a rewrite first removes the old fixed `<path>.next` and the `<path>.next.<pid>.…` of a process that is gone, and keeps a live process's and another index's; red on 45c66793 (both stale files stayed). A 96 MB index is read and rewritten in a worker whose heap is capped at 32 MB. The control: with the old whole-file rewrite in its place the worker ended with "Worker terminated due to reaching memory limit: JS heap out of memory" and the test failed. Measured on the real `CommitIndexer` with a 211 MB index (60 000 commits of 25 paths and a 1.5 kB message each): the first ref move after a restart peaked at 842 MB of heap before and 2 MB after, a later one 632 MB before and 2 MB after, and the rewritten file is byte for byte what the old code wrote. When a commit cannot be indexed, the writer says at once that the rest of the walk is of no use.

The resume point of a cancelled build (the bytes up to the last whole record and how many records that is) is found a block at a time, a newline inside a path included; a missing file or one without a whole header line has none.

The walk's output for 400 commits, eight of them over a vendored tree of 200 000 paths (16 MB of output each), goes through `batchWriter` in 64 KiB pieces in a worker capped at 96 MB, and every record lands on disk whole and in order. The control: with the batch bounded by record count only (5 000, as the indexer had it) the eight are in memory at once and the worker ended with "Worker terminated due to reaching memory limit: JS heap out of memory". The old splitter, which joined the unfinished record to every piece, passes the cap but takes 13.5 s against 1.8 s; that is measured, not asserted.

<a id="it-perf-117"></a>
## IT-PERF-117 — a Log page under open branches is posted without the implied segments

**Where:** `tests/integration/default/log-wire.test.ts:15` · **Covers:** REQ-LOG-001

Forty branches, each one commit newer than main and forked off one of 80 main commits, so their lines pass the main rows. A reload of the Log over a stub webview posts a `graph` whose rows carry fewer than three segments a row, and that the page's `unpackEdges` turns back into more than ten segments a row (the control: the page is the shape this is about). Before the fix every pass-through segment was posted, a row's worth per open branch: 26 MB a page and 79 MB a show under the 400 feature branches of a soak run. A second case: after that reload, the page's `ready` (a show) paints the cached page with the very `rows` array the reload posted, packed once at load (the control: that page holds packed rows); the old code kept the page unpacked and packed it again on every show (red on 801d9103).

<a id="it-log-134"></a>
## IT-LOG-134 — Log: Toggle Compact Graph, the Compact toggle, and what the compact graph costs

**Where:** `tests/integration/default/log-compact.test.ts:13`, `tests/integration/perf/ratios.test.ts` · **Covers:** REQ-LOG-134

The extension host (`default`): `gongjubao.log.compactGraph` defaults to `true`; the command returns `false` then `true`, writes the setting each time and posts the page a `settings` message with it; the page's `setSetting` writes `false` and `true` and refuses a string. Under the `perf` label, with the machine to itself: building the compact graph for 100 000 commits of a 30-branch history costs under 12 times what 25 000 cost, and 250 000 commits built as the Log builds them (1 000-row slices, the width read after each) take under 3 s, a selection change redrawing 60 rows under 16 ms (measured 1.5 s and 0.7 ms). Before: no command and no setting; both default cases failed.

<a id="e2e-log-134"></a>
## E2E-LOG-134 — the compact graph in a real Log

**Where:** `tests/ui/log-compact.test.js:32` · **Covers:** REQ-LOG-134

A real window, the scratch repository: eight dated commits on the current branch and a side commit, newest of all, whose parent is the commit both started from, nine rows down. Read from each row's `data-lane` (its node's column) and its text indent: the toolbar's Compact toggle comes after Match Case and a separator and is pressed; the toolbar is one row (its controls' centres within 8 px) at the pane's width (426 px), at 300 px with the four toggles as `.*`, `Aa`, Compact Graph's and Long Edges' icons, and at 550 and 900 px with their words, named Regex, Match Case, Compact Graph, Long Edges at every width (screenshots of the first two for review), and again with a filter chip at the pane's width, 300 and 900 px, the chip inside the toolbar, its whole text and ✕ its text, at least three characters of its label shown at every width, counted glyph by glyph and only those that end before the ellipsis' own width at the label's right edge (red at b6078507: a 24 px chip with only its ✕ at 300 px; red again at 34b9624d once counted that way, *by* where a reader saw *b…*, DESIGN §11.11), not cut short at 900 px (red before the chip's narrow rule: two rows at 300 px); the six rows between the side link's ends are indented one lane (14 px) and every main commit is in column 0; a click in the lower half of main's newest row, in the second column, selects the parent; with the side commit selected the rows between are two lanes again (28 px); Compact off gives main its lane 1 back, reads `false` and announces *Compact graph off*; the palette's Log: Toggle Compact Graph turns it on again; a `git checkout` of the side branch moves it to column 0 and main to 1 on the reload the checkout causes, the selected row still selected. Before: no toggle; the first case failed.

<a id="ut-log-139"></a>
## UT-LOG-139 — the compact graph draws at most 5 columns, the rest in one bundle

**Where:** `tools/log-compact.test.mjs:164` · **Covers:** REQ-LOG-139

Pure, `CompactGraph` over `layout()`'s rows. `drawnColumn`: a row of 5 columns or fewer is unchanged; past 5, the node in columns 0 to 3 keeps 0 to 3 and puts every column from 4 up in column 4; the node in column 4 or further is drawn in 3, with 0 to 2 kept and every other column in 4. Fifty tips off one commit (HEAD the first): no row draws past column 4, a bundled row's node is left of column 4, HEAD's line is alone in column 0 and current, and no row has two lines on one pair of columns; the fan-in row draws its node in column 3 and its 46 lines into the bundle as one line with `count` 46, and its 41 arrows in column 4 as one stack whose `targets` are in row order, the arrows in columns 1 and 2 as before. Five short branches: rows of 5 columns or fewer are as before, the row before the sixth bends a lane into the next row's bundle. `bundleLinks` counts a stack's distinct far ends (or the lanes when there is no arrow) and names the commit the links share at this end: the fan-in row's upward stack and the row above's lines both name `p`, two stacks ending at different commits name none; `revisionChoices` takes the first entries up to the cap, keeps only commit hashes from the page (not `HEAD~1` or a leading dash), cuts a subject to 200 characters, writes `$(` as `$ (` and drops bidirectional marks, and uses the short hash when there is none; `pickRevision` is a page message. The fifty-lane case of UT-LOG-134 now expects the node in column 3 and the stack. Red on 8e0c97af: the new cases failed (no `drawnColumn`, `bundleLinks`, `revisionChoices`), and UT-LOG-134's fifty-lane case read lane 49.

<a id="it-log-139"></a>
## IT-LOG-139 — a bundle's Show N more… lists its commits in a Quick Pick and goes to the one chosen

**Where:** `tests/integration/default/log-compact.test.ts:83` · **Covers:** REQ-LOG-139

The extension host over a stub webview: `pickRevision` with `HEAD` (a revision expression, not a hash), the second loaded commit and the first opens a Quick Pick; accepting its first item selects the second commit (`selection`), so `HEAD` was not listed. The control: HEAD is not that second commit. Red on 8e0c97af: the message was refused and nothing was selected.

<a id="e2e-log-139"></a>
## E2E-LOG-139 — the bundle in a real Log

**Where:** `tests/ui/log-bundle.test.js:35` · **Covers:** REQ-LOG-139

A real window, the scratch repository: a new commit on HEAD and 24 branches of one commit each off it, all newer. No fixture row's `data-lane` is past column 4, HEAD's base is in column 0, and the graph column is at most 84 px (5 lanes and REQ-LOG-114's lane of margin). The pixel inside the first arrowhead in column 4 of the row above the base, where the collapsed links' upward arrows are drawn, is `descriptionForeground` (the control: it and `focusBorder` differ in the theme), `focusBorder` with the pointer on the column (and the row's tooltip *n links grouped · click to choose one*), and `descriptionForeground` again when it leaves. A click in the upper half of that column opens a `role="menu"` named *Links to bundle base*: the title *n links to bundle base · go to* (n above 8; the tooltip names the base too, the commit all the grouped links share), eight items named *Go to bundle tip k, <hash>*, a separator and *Show n − 8 more…*, the first item focused; Up wraps to the last, Home and End, Escape closes it and gives the focus to the row. With a row selected, Escape in the bundle menu and in the column menu closes it and the row stays selected (red on 44c03c7b: the page's Escape cleared it). Two clicks on the stack leave one menu, and a click elsewhere in the row closes it (red on 44c03c7b: it stayed). An item selects its commit; *Show N more…* opens VS Code's Quick Pick listing the first target's hash, and Enter selects it. Screenshots of that row under the pointer, the panel maximised, in Dark Modern, Light Modern and High Contrast go to `.vscode-test/screenshots/bundle-{dark,light,hc}.png`. Red on 8e0c97af: the rows reached column 23.

<a id="ut-log-140"></a>
## UT-LOG-140 — the Repository column can be hidden from the column menu

**Where:** `tools/log-details.test.mjs:115` · **Covers:** REQ-LOG-140

`HIDEABLE_COLUMNS` is Repository, Author, Date and Hash, the manifest's enum of `log.hiddenColumns` the same; `toggleColumn` toggles `repository` like the others, drops what is not hideable and never hides Subject. `columnContext` names Repository (`logRepositories`, `logColumnRepository`) only with more than one repository; *Show* and *Hide Repository Column* are the header menu's first two items, a Show of a shown or a Hide of a hidden one refused, and neither with one repository. Red on 8e0c97af: no `HIDEABLE_COLUMNS`, and the menu began with Author.

<a id="it-log-140"></a>
## IT-LOG-140 — the Repository column is hidden and shown as the other columns are

**Where:** `tests/integration/default/log-columns.test.ts:97` · **Covers:** REQ-LOG-140

The extension host over a stub webview: the page's `toggleColumn` for `repository` writes `["repository"]` and posts it; *Reset Column Order and Widths* (the command and the page's `setColumnLayout`) leaves it hidden; *Show Repository Column* and *Hide Repository Column* with the header's context toggle it. Red on 8e0c97af: `repository` was refused.

<a id="e2e-log-140"></a>
## E2E-LOG-140 — Repository in the column menu, and hidden by log.hiddenColumns

**Where:** `tests/ui/log-repository-column.test.js:374` · **Covers:** REQ-LOG-140

The real Log page given three repositories (as E2E-TW-005): the column menu opened from the Author title lists Repository, Author, Date and Hash as ticked checkboxes; with `hiddenColumns: ["repository"]` there is no Repository cell or header, the row's label still says *in app*, and the item is unticked. With one repository the menu begins with Author. Red on 8e0c97af: the menu began with Author and the cells stayed.

<a id="it-log-135"></a>
## IT-LOG-135 — the Log's header names the worktree that scopes the window

**Where:** `tests/integration/default/tree-pages.test.ts:91` · **Covers:** REQ-LOG-135

The control: nothing chosen, the header names nothing. The main worktree chosen on the Worktrees page (told `single`) scopes the window and the Log's header names it (`scopeName`, the text ahead of any notice); the page's `select` with nothing, as a second click sends it, clears the scope and the name.

<a id="ut-log-136"></a>
## UT-LOG-136 — the agent host's checkpoint refs are no tips, unless asked for

**Where:** `tools/log-filters.test.mjs:544` · **Covers:** REQ-LOG-136

The unfiltered Log's arguments carry `--exclude=refs/agents/*` and `--exclude=refs/sessions/*/checkpoints/*` directly before `--all`, the only place git applies them, and before `--end-of-options`; with the setting on they do not. A branch filter gets no exclusion (it never walks them). `graphArgs` carries them; History's `historyArgs` for *All Branches* carries none. `isHiddenRef`, which the commit index's tips use, agrees with git's `--exclude` as measured: the agent and legacy checkpoint refs (a nested `refs/sessions/a/b/checkpoints/…` too) are hidden; `refs/stash`, `refs/sessions/x`, `refs/sessions/abc/other`, `refs/sessions/checkpoints` and a branch named `refs/agents/x` are not.

<a id="it-log-136"></a>
## IT-LOG-136 — the agent host's checkpoint commits are not in the Log unless asked for

**Where:** `tests/integration/default/log-agent-refs.test.ts:22` · **Covers:** REQ-LOG-136

The scratch repository gets the refs VS Code's agent host writes, made with its own commands: `commit-tree` of a parentless baseline, a *turn 1 start* and a *turn 1* commit, `update-ref` of `refs/agents/<session>/checkpoints/turn/0` and `/1`, a peer chat's `refs/agents/chats/<key>/…`, and one agent ref on `main`'s tip; then a legacy `refs/sessions/<id>/checkpoints/turn/1` and a `refs/sessions/x` that is no checkpoint, each on a commit only it reaches. The control: git's own `log --all` lists all of them. By default the Log draws the rows of before plus `refs/sessions/x`'s commit, and a text filter for the agent subject finds none. A ref event that arrives while a reload reads the refs starts no second walk: the case holds the Refresh's reload before it reads the tips, moves `refs/sessions/y`, calls the event timer's step (`refsSettled`) directly, and checks that it reads no tips while the reload runs and that one first page is walked, not two (red without the fix: `1 !== 0`, and `2 !== 1` with the timer; that second, quiet reload was the gate's sha256Reftable flake, `shown` 0 just after a refresh). With `gongjubao.log.showAgentCheckpoints` on, the Log reloads by itself to five rows more than before, and the filter finds the three agent commits.

```mermaid
flowchart LR
  A["Commit on main, Log drawn: N rows"] --> B["commit-tree + update-ref refs/agents/..."]
  B --> C["Refresh: N + 1 rows (refs/sessions/x)"]
  C --> D["Filter by agent subject: 0 rows"]
  D --> E["Setting on: N + 5 rows, filter finds 3"]
```

<a id="ut-log-141"></a>
## UT-LOG-141 — a stash is no tip of the Log

**Where:** `tools/log-filters.test.mjs:597` · **Covers:** REQ-LOG-141

`--exclude=refs/stash` is directly before `--all` whatever `log.showAgentCheckpoints` says, and the ref is not a tip that the Log or the commit index compares.

<a id="it-log-141"></a>
## IT-LOG-141 — the stash entries are not in the Log

**Where:** `tests/integration/default/stash-log.test.ts:5` · **Covers:** REQ-LOG-141

A stash with unversioned files adds three commits to git's own `--all` (the control) and no row to the Log. A text filter for its message finds nothing.

<a id="ut-log-137"></a>
## UT-LOG-137 — the signature key settings, the content checks, the reads that get the keys, and the companion's bundle

**Where:** `tools/signature-trust.test.mjs:30` · **Covers:** REQ-LOG-137

`parseAllowedSigners` takes a path, or lines (a newline, or a key type followed by `AAAA`); `parseKeyPaths` keeps strings, once each, at most 16. `readablePath` opens only an absolute path after `~`, and on Windows never `\\…`, `//…`, `\\?\` or `\\.\`; a `C:\` path is not absolute on Linux. `isAllowedSigners` wants a key on every line that is not blank or a comment (`/etc/passwd` and a line `export PATH=…` are refused); `isPublicKeyData` walks every OpenPGP packet, in the old and the new length formats (one-, two-, four- and five-byte lengths): the first a public key, each one public key, public subkey, user ID, user attribute, signature, trust or marker; a secret key or subkey before or after, an encrypted packet, a stray byte, a length past the end or cut short, a partial or indeterminate length are refused. Armour is taken only when each block is a public key block that decodes to such packets, with CRLF or LF and nothing but white space around it (text before or after, bad base64, an empty block are refused). `withoutBom` drops `EF BB BF` and answers `'UTF-16'` for `FF FE` and `FE FF`. `companionKeyNames` reads the companion's two settings from `inspect().globalValue`: a default alone gives nothing. Limits count UTF-8 bytes. `readsSignatures` looks only at the options: a `--format=%G?` after `--end-of-options` or `--` is an operand. Against a fake child: no keys, the argv and environment are the executor's of before; with keys, SSH's `-c` is on every signature read and `GNUPGHOME` only on a `privateKeyring` read; a mutation never gets them (the control: the read before it does); a signature read waits for a build, but stops after `SIGNATURE_KEYS_WAIT_MS` (10 s, fake timers) and runs with no keys at all, not the previous build's, said once per build, or when its own signal aborts; a planned job (`runPlanned`) that reads a signature is refused, and one that reads anything else runs; untrusted, nothing. Two passes over a fake git: only the `E` commits are asked again, the user's `B`, `R`, `X` stand, no second pass without a private keyring; a commit that makes git fail is split out and becomes `E`, and a failure of the whole batch costs three processes. The companion's answer is refused for another protocol, text that is not allowed-signers lines, a NUL, text over 1 MiB in bytes, bad base64, a secret key, a non-key file or more than 16 keys; an entry for a path the companion settings do not name is dropped. The gpg git runs: `gitsGpg` gives the configured program when set (a full path as it is), on Windows with it unset or `gpg` / `GPG.EXE` / `Gpg` the `usr\bin\gpg.exe` three folders above the exec path `C:/Program Files/Git/ucrt64/libexec/git-core` (as on a Windows 11 machine; a trailing `/` ignored; a UNC `\\srv\share\…` kept), when that file exists, else the name (`gpg2` stays); on Linux `gpg`. `configuredGpg` takes the last `-z --get-regexp` record of the system's and then the global's answer (git 2.56's output for a file with both keys), `''` for none; `gpgProgramArgs` reads one scope with includes. `usesHome` wants a `gpg (GnuPG)` line and a `Home:` line equal to the keyring (on Windows ignoring case and slashes): a wrapper's output, another home or no Home line is refused, and an MSYS gpg's answer to `C:\…` is refused while its answer to `/c/…` is taken. `fillKeyring` with a fake gpg that reports an import: with no pubring in the folder it removes the copy, answers `noPubring` and runs no ownertrust (0 keys); the control with a pubring runs it (1 key); red on 8255ad31 with a stub that does what its `keyring()` did. `msysPath` turns `C:\…`, `D:/…` and `\\srv\share\…` into `/c/…`, `/d/…` and `//srv/share/…` and leaves `/home/…`. The first case was red on 85d2f427 (the exports missing); the review cases (both keys, the guard, UNC and `gpg.exe`) red on 66ee642c.

`tools/companion-keys.test.mjs` bundles `companion/src/extension.ts` with esbuild into a temporary folder beside a stand-in `vscode`, and calls `gongjubaoCompanion.signatureKeys` with an argument naming `/etc/passwd`: with only `gongjubao.signatures.*` set (to `local:` paths) it reads nothing; with its own settings it sends the allowed-signers file and the public key, and lists as unread a secret key, a passwd file, a file over 1 MiB, a symlink to the passwd file, a folder, a relative path and a missing file; a passwd file named as allowed signers is not sent. With the two settings set only as defaults (the stand-in's `get` returns them, as VS Code's does) it reads nothing. A public key followed by a secret key packet (armoured and binary) and armour followed by text are unread. A file with a UTF-8 byte order mark is sent without it; a UTF-16 file is unread.

<a id="it-log-137"></a>
## IT-LOG-137 — signatures checked against the keys the settings name

**Where:** `tests/integration/companion/signature-keys.test.ts:25` · **Covers:** REQ-LOG-137

In the `companion` label, the scratch repository gets two commits signed with fresh SSH keys and one signed with a fresh GPG key; every gpg has its own `GNUPGHOME`. Codes are asked as the Log asks (`signatureCodes`, two passes). SSH: unset, `N`; the user's own global `gpg.ssh.allowedSignersFile` gives its commit `G` and the other `U`; with the setting as a path, then as lines, both are `G`, git reads the copy in the storage, and the repository's `gpg.*` config is unchanged. GPG: unset, `E` against an empty user keyring; with the key file, `G` on the second pass, the user keyring unchanged byte for byte, the private keyring in the storage and no `key-*` copy left beside it; with the signer's keyring as the user's, still `G`. Each build is a new folder, and the one it replaced is still there for a read in flight. A `build-*` folder dated 20 minutes back is removed by the next build, and one made just now is kept. A second `SignatureTrust` on its own storage, after two builds: `dispose` leaves no build folder, the one in its grace included. Remote (`forceRemote`): the companion's own two settings, with a FIFO among the key files; the companion sends the files, lists the FIFO as unread without blocking, git gets the storage copy, both commits `G`.

```mermaid
flowchart LR
  A["SSH- and GPG-signed commits"] --> B["Unset: N and E (controls)"]
  B --> C["allowedSigners path or lines: SSH G, user's own still G"]
  C --> D["gpgKeyFiles file: GPG G on the second pass, user keyring unchanged"]
  D --> E["New folder per build"]
  E --> F["forceRemote, companion settings: both G, FIFO unread"]
```

<a id="ut-log-138"></a>
## UT-LOG-138 — a filter set that lists every commit the one before listed

**Where:** `tools/log-filters.test.mjs:611` · **Covers:** REQ-LOG-138

Pure check of `onlyClears(before, after)`: every condition of `after` was already in `before`. A removal: one chip's dimension removed (author, branch with its exclusions), every filter reset, the text emptied with the regex flag still on, a picker left with nothing, either of two date bounds removed, one of two excluded refs taken out, a value added to the author, ref, path or signature union, no change. Not a removal: a filter added to none, the text shortened, an author removed and a date added at once, the regex flag turned on, an earlier since, an excluded ref added, a value taken out of the author, ref or path union, a ref picked where every ref was shown. Against the onlyClears of a65dfd05 (per dimension) the first case fails (measured).

<a id="it-log-138"></a>
## IT-LOG-138 — a filter removed keeps the selected commit

**Where:** `tests/integration/default/log-keep-selection.test.ts:16` · **Covers:** REQ-LOG-138

Eight commits, a page size of 2, the target seven back. The Log is resolved against a stub page that records what the host posts. Each case filters to the target (by its subject, or by its author), selects it as a click does, then removes the filter: the text field emptied (`setFilterText` with ''), the text chip closed (`removeFilter`), Reset (`resetFilters`), the author filter turned off (`filterByUser` with none), and of a date range around the target (the commits are a day apart in January 2020) the until bound removed, which leaves the target the oldest listed. Each must post exactly one `selection` of the target marked `keep`, page past the first page and show no message. The control: an author filter that leaves the target out posts no selection and says nothing. On main (measured) the removal cases time out waiting for a selection; the date-bound case also does on a65dfd05, whose onlyClears counted only whole dimensions.

```mermaid
flowchart LR
  A["Filter to the target"] --> B["Select it"]
  B --> C["Remove the filter: field, chip, Reset, picker"]
  C --> D["Host pages past page 1"]
  D --> E["selection of the target, keep"]
```

<a id="e2e-log-138"></a>
## E2E-LOG-138 — a filter removed keeps the selected commit in view

**Where:** `tests/ui/log-keep-selection.test.js:47` · **Covers:** REQ-LOG-138

In a rendered window, 200 commits on a branch of their own, the target about 170 rows below the top. The text filter is set to the target's subject and its one row clicked. After the text field is emptied, and again after the filter's chip is closed (scrolled to the top first): every row is back, the target is the one selected row, inside the scroller's box, the grid's tab stop (`tabindex` 0) and the focused element. On main (measured) the target is not drawn after the filter goes, so nothing in view is selected; with the selection fixed but the focus not, a row redrawn for its signature lost the focus (it had no `tabindex` yet) and, given one, scrolled the view to its unplaced top.

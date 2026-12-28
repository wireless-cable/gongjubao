# Editor integration — tests

Back to [the reference](../REFERENCE.md#editor-integration).

Test IDs below are the ones that appear in the code: every `describe` that tests an editor requirement is titled with its test ID. Some IDs have no test block of their own, only a mention in a comment; those entries say so. IDs that are neither a block nor a comment are in the planned table at the end.

<a id="ut-edt-002"></a>
## UT-EDT-002 — the change popup offers four actions; all four are reachable

**Where:** `tools/gutter.test.mjs:121`, `tools/menus.test.mjs:389` · **Covers:** REQ-EDT-002

Two pure blocks, one on the action catalogue and one on the manifest.

- **Catalogue (`gutter.test.mjs`):** the four actions are named, in order, **Rollback This Change**, **Show Diff for This Change**, **Copy Previous Content**, **Stage This Change**. **Copy Previous Content** copies what the hunk replaced and not what replaced it: for the line-5 hunk the text holds `line 5` and not `CHANGED`, and it has seven lines because the hunk's context lines count as previous content. A pure deletion copies the deleted line.
- **Manifest (`menus.test.mjs`):** each of the four ids is a contributed command under exactly the title the catalogue uses (the titles are taken from the catalogue, so a title changed in one place fails here), and all four appear in the line-number context menu `editor/lineNumber/context`. The check is containment, so the menu may carry more entries.

Clicking a real marker and seeing the popup is not tested (planned, E2E-EDT-002). Whether each action acts on its own hunk only is tested elsewhere: [UT-EDT-004](#ut-edt-004), [IT-EDT-007](#it-edt-007).

<a id="ut-edt-003"></a>
## UT-EDT-003 — change navigation

**Where:** `tools/gutter.test.mjs:69` · **Covers:** REQ-EDT-003

Pure logic over a synthetic three-hunk patch whose hunks start at lines 3, 28 and 53. The next hunk after line 1 starts at 3, after line 5 at 28, after line 30 at 53. Past the last hunk, **Next Change** wraps to the first (line 60 gives 3), and **Previous Change** wraps from before the first to the last (line 1 gives 53), so stepping never appears to stall. A file with no hunks gives nothing in both directions, which is the "No unstaged changes in this file." case. The same behaviour with a real caret in a real editor is [IT-EDT-003](#it-edt-003).

<a id="ut-edt-004"></a>
## UT-EDT-004 — rollback reverts only the selected hunks

**Where:** `tools/gutter.test.mjs:94` · **Covers:** REQ-EDT-004

Uses a synthetic three-hunk patch for one file. Asks which hunks a set of selected line ranges touches, through `selectionFromRanges` as Rollback does since patchstale (it anchors a deletion where it was; `hunksIntersecting`, which did not, is gone): a selection on one hunk's changed line returns that hunk only; a selection spanning two returns two; a selection between changes returns none; two disjoint selections return their two hunks. This is the selection-to-hunk rule that **Rollback This Change** uses to decide what to revert, so "the rest of the file is untouched" holds. It is pure logic; the git apply step is not exercised here.

<a id="it-edt-001"></a>
## IT-EDT-001 — gutter markers come from one provider, never a phantom repository

**Where:** `tests/integration/default/quick-diff.test.ts:16` · **Covers:** REQ-EDT-001

. With VS Code's built-in Git installed and its repository open (checked first, so the gutter still has markers) and on, GongJuBao registers no source control, so Source Control lists no "GongJuBao" repository. With `git.enabled` off, GongJuBao's own quick-diff source becomes active, and the original document it gives for a staged file is that file's index revision (an `gongjubao-git` URI of kind `index`). With `git.enabled` back on, the source steps back. The control is the behaviour before the fix, a source control always registered: both cases fail. The drawn markers themselves are not read.

<a id="it-edt-003"></a>
## IT-EDT-003 — moving between changes in a file

**Where:** `tests/integration/default/editor-commands.test.ts:198` · **Covers:** REQ-EDT-003

In a real VS Code host, a committed 40-line file gets two edits (line 5 and line 31), so git reports two hunks. The caret is put at the top, **Next Change** is run twice, then **Previous Change** once. The caret must be at the first hunk's start, then the second's, then back at the first. Expected positions are read from `git diff --unified=3` instead of being computed, because a hunk starts three context lines before the edit.

```mermaid
flowchart LR
  A["Two hunks in a committed file"] --> B["Caret at line 1"]
  B --> C["Next Change"]
  C --> D["Caret at hunk 1"]
  D --> E["Next Change"]
  E --> F["Caret at hunk 2"]
  F --> G["Previous Change"]
  G --> H["Caret back at hunk 1"]
```

<a id="it-edt-006"></a>
## IT-EDT-006 — acting on a staged change

**Where:** `tests/integration/default/partial-staging.test.ts:490` · **Covers:** REQ-EDT-006

A file is edited and fully staged, so `git diff` (unstaged) is empty and only the index holds the change. Two checks. First, **Copy Previous Content** with the caret inside the staged change puts the replaced text ("line two") on the clipboard and not the new text, instead of saying the caret is not inside a change. Second, **Rollback This Change** invoked with a line range for that change reaches the confirmation modal (the test host refuses modals, which proves the staged change was found and the question asked) and leaves the staged diff byte-for-byte unchanged, so nothing is reverted unasked. The confirmed path and the "both index and working tree" outcome are not tested here.

```mermaid
flowchart LR
  A["Stage a change, unstaged diff is empty"] --> B["Copy Previous Content in the change"]
  B --> C["Clipboard holds the replaced text"]
  A --> D["Rollback This Change"]
  D --> E["Modal refused by the test host"]
  E --> F["Staged diff unchanged"]
```

<a id="it-edt-007"></a>
## IT-EDT-007 — the change widget stages exactly its own change

**Where:** `tests/integration/default/partial-staging.test.ts:29`, `tests/integration/default/file-conversion.test.ts:293` · **Covers:** REQ-EDT-007

Calls the commands the way VS Code's inline widget does, with `(uri, changes, index)`, on a 15-line file with three separate edits (lines 2, 8 and 14). A further case (patchsafe, `diff.noprefix`): `sub/f.txt` and a root `f.txt` with the same lines, the repository set to `diff.noprefix=true`; Stage This Change on `sub/f.txt` stages it there and nowhere else, and the root `f.txt` stays clean in the index and on disk. The pair rule, against the second review's fixtures, each asserting the exact index: `abc`→`aBC` B alone gives `a B c`; `abc`→`aXYZ` X gives `a X c` and Z (no partner) is refused, leaving `a b c`; `abcd`→`aXY` X gives `a X c d`; `abcd`→`aBCd` B gives `a B c d` and C gives `a b C d`; unstaging B gives `a b C d` and `a b C`; and a line with no partner after a last line without a newline is refused with "select the whole change", staging nothing. Two earlier review cases: `a b c` become `a B C`, neither with a final newline, and Stage This Change on line 3 alone stages `a b C` (the first version staged `B` and lost `c`); and with `diff.external=false` and `color.ui=always` in the repository's config, Stage This Change still stages the change (it read "nothing unstaged"). The patchstale cases: the rollback's question names "line 3 in neighbours.txt" (before: "1 change", the git hunk of both). From the gutter's invocation (`mapping`, `originalUri` the index document, `modifiedUri`), a change shown against the current index is staged (the control); after another program stages line 2 behind the view, the same invocation is refused with "the staged version of three.txt changed since this change was read" and the index stays as that program left it. The review of patchstale: an intent-to-add file stages one line (refused before); an unstage lens carrying the index blob it was built from is refused after another program staged five lines on top, and the index stays as that program left it, while a lens built against the current index unstages its line and only it (U2c and U1); with two unsaved lines in the editor, Stage This Change and Rollback are refused, naming the unsaved changes, and index and disk are unchanged; with another program's `index.lock` that goes once our apply is refused, the line is staged, and when that program also moves the index the stage is refused; a deleted line is rolled back from VS Code's deletion change and named "the removed line after line 2" (before, "covers no change").

- **Stage This Change** with index 1 stages the middle change and leaves the other two unstaged.
- **Rollback This Change** with index 2 does not revert anything until the confirmation is answered. The modal is refused by the test host, and the unstaged diff must be unchanged.
- **Stage This Change** with an index that names no change (7) does nothing: the index stays as it was.

Clicking the real widget is not possible from this tier. In `file-conversion.test.ts`, Stage, Unstage and Rollback This Change on a file with a filter change nothing and say why, and so does Stage This Change on a line that is not UTF-8; the control is a change of an ordinary file, which is staged.

A filtered file: Apply This Hunk in a comparison of two commits, Revert This Hunk in HEAD ↔ index, and the selected lines of a commit change nothing and say why. A file that gets a filter after the first check is not staged in part. When git cannot answer, the message says that.

<a id="ut-edt-007"></a>
## UT-EDT-007 — the inline change widget: its arguments, its buttons and its keys

**Where:** `tools/line-change.test.mjs:19`, `tools/line-change.test.mjs:44`, `tools/menus.test.mjs:183` · **Covers:** REQ-EDT-007 (the manifest block also REQ-CMD-013)

Three blocks. Two are pure checks on how the widget's arguments are read; the third checks the manifest.

- **Position:** a modification takes its modified lines; an insertion takes the added lines; a deletion (nothing on the modified side) is anchored on the line it followed; the range never starts before line 1 and never ends before its start.
- **Invocation:** the widget's `(changes, index)` yields the range of the change at that index. Calls from the editor (no arguments) yield nothing, so the command falls back to the caret. An index outside the array, negative, non-integer, or an element that is not a line change, yields nothing, so the command never acts on the wrong change.
- **Manifest (`menus.test.mjs`):** the `scm/change/title` menu holds **Stage This Change** then **Rollback This Change**, in that order, both in a `navigation@…` group (which is what makes them buttons on the widget and not overflow items). Both are gated on `originalResource =~ /^gongjubao-git:/`, so they appear on GongJuBao's own markers and not on another provider's. In the editor, Rollback is bound to `Ctrl+Alt+Z` and Stage to `Ctrl+Alt+A` (Stage also needs a repository). No two bindings share one key and `when` context.

<a id="ut-edt-010"></a>
## UT-EDT-010 — the branch widget shows the branch, or a detached HEAD

**Where:** `tools/toolwindow.test.mjs:226` (one `describe` titled for UT-EDT-010 and UT-EDT-011 together) · **Covers:** REQ-EDT-010

Pure checks on the text the branch status-bar item is built from. A normal branch shows `$(git-branch) main`. In detached HEAD it shows the first seven characters of the commit and `(detached)`, `$(git-commit) a1b2c3d (detached)`, and the tooltip says "Detached HEAD". A repository with no commits shows its unborn branch name. The click that opens **Branches…** and the live item in a status bar are not tested (planned, IT-EDT-010 and E2E-EDT-010). The rest of the same `describe` is [UT-EDT-011](#ut-edt-011).

<a id="ut-edt-011"></a>
## UT-EDT-011 — ahead and behind counts, and the tooltip wording

**Where:** `tools/toolwindow.test.mjs:226` (the same `describe` as UT-EDT-010) · **Covers:** REQ-EDT-011

Pure checks on the same widget.

- **Counts:** with an upstream, `$(git-branch) main ↓2 ↑1` (behind 2, ahead 1).
- **Unknown versus zero:** with no upstream the tooltip says "tracking is unknown"; with an upstream and zero ahead and behind it says "0 incoming commits" and "0 outgoing commits", and the label shows no arrows in either case. Zero is plural: a choice pattern without an explicit `0#` renders "0 incoming commit".
- **Wording:** "1 incoming commit" and "1 outgoing commit" in the singular, "2 incoming commits" and "3 outgoing commits" in the plural.
- **Last fetch:** "Last fetch: never this session" with no recorded fetch, "Last fetch: 5 minutes ago" with one. Relative times read "just now", "1 minute ago", "3 hours ago", "2 days ago".

This test feeds the fetch time in directly; that a real fetch records it is [IT-EDT-011](#it-edt-011).

<a id="it-edt-011"></a>
## IT-EDT-011 — the branch widget's "Last fetch" follows a fetch

**Where:** `tests/integration/default/statusbar-fetch.test.ts:15` · **Covers:** REQ-EDT-011

Found by running it on 2026-10-08 (fixed): nothing called `StatusBar.noteFetch`, so after a successful fetch the tooltip still read "Last fetch: never this session". No VS Code API reads a status bar item back, so the test wraps the `tooltip` setter on the status bar item prototype for its duration and records every tooltip that contains "Last fetch". It first checks that the accessor exists (the control), rescans, runs **Fetch**, and waits for a recorded "Last fetch" line that no longer says "never". The ahead/behind counts in a running host are still untested (planned IT-EDT-010).

```mermaid
flowchart LR
  A["Wrap the tooltip setter"] --> B["Rescan, then run Fetch"]
  B --> C["Fetcher fires onDidFetch"]
  C --> D["noteFetch re-renders the tooltip"]
  D --> E["Recorded line names a time, not never"]
```

<a id="ut-edt-012"></a>
## UT-EDT-012 — the in-progress indicator cannot be missed

**Where:** `tools/toolwindow.test.mjs:343` · **Covers:** REQ-EDT-012 (the progress-spinner case left with `progressWidget` on 2026-10-09; REQ-EDT-013 is [IT-EDT-013](notifications.md#it-edt-013))

Pure checks on the operation status-bar item.

- It is absent (nothing is built) when no operation is in progress.
- During a rebase with one conflict it reads `$(warning) Rebasing — 1 conflicted file` and is flagged as a warning, which is the prominent presentation.
- The tooltip lists exactly the actions the state allows: a rebase offers "Continue Rebase · Skip Commit · Abort Rebase"; a merge offers "Abort Merge" and does not offer "Skip Commit".
- A state with no actions (a bisect) says "No continue or abort action applies".
- The progress widget model produces the spinner text `$(sync~spin) Fetching origin`. Nothing creates that item in the running extension (see the notes file), so this only tests the text.

The warning colour as drawn on screen is not tested (planned, E2E-EDT-012).

<a id="ut-edt-020"></a>
## UT-EDT-020 — a modified file and an untracked file look different in the Explorer

**Where:** `tools/gutter.test.mjs:142` (one `describe` titled for UT-EDT-020, UT-EDT-021 and UT-EDT-022 together) · **Covers:** REQ-EDT-020

Pure checks on the badge and colour table that the file decoration provider uses (`decorate`). Every status the commit view needs has a badge, which is the "same vocabulary" rule, since one table serves the Changes view, the Explorer and editor tabs. A modified file and an untracked file differ in both badge and colour. Whether the provider is registered and a real Explorer row shows the badge is not tested (planned, IT-EDT-020).

<a id="ut-edt-021"></a>
## UT-EDT-021 — directories carry the propagated indicator (named, not tested)

**Where:** `tools/gutter.test.mjs:142` (the title names UT-EDT-021; no case in the block is about directories) · **Covers:** REQ-EDT-021

The shared `describe` is titled `UT-EDT-020 / UT-EDT-021 / UT-EDT-022`, but its three cases are the badge vocabulary, modified versus untracked, and ignored versus untracked. None of them looks at a directory or at propagation. The behaviour exists: the provider sets `propagate` for every status except ignored (`src/views/changes.ts:337`). It is untested, and the planned IT-EDT-021 (below) would be the first test of it.

<a id="ut-edt-022"></a>
## UT-EDT-022 — ignored files are not shown as untracked

**Where:** `tools/gutter.test.mjs:142` (the same `describe` as UT-EDT-020) · **Covers:** REQ-EDT-022

Pure check on the decoration table: the badge for an ignored file differs from the one for an untracked file, and its colour is the theme colour `gitDecoration.ignoredResourceForeground`. Ignored files not propagating to their parent directories is behaviour in the provider, not asserted here.

<a id="ut-edt-030"></a>
## UT-EDT-030 — deriving the pattern; writing the pattern into the file

**Where:** `tools/ignore.test.mjs:17`, `tools/ignore.test.mjs:78`, `tools/ignore.test.mjs:116` · **Covers:** REQ-EDT-030

Pure checks on the line written by **Add to .gitignore…** and **Add to .git/info/exclude…**. Long runs of slashes, spaces and line breaks are read one time.

- **Derivation:** paths are anchored with a leading `/` (`build/out.log` becomes `/build/out.log`; `out.log` becomes `/out.log` so namesakes elsewhere are not ignored); directories end in `/`; `./` and leading `/` are normalised; an empty path is refused; a name with a line break has no pattern (red before: its rest, for example `!.env`, was a second rule); `[ ] * ? \` are escaped; a trailing space is escaped; leading `#` or `!` stay harmless behind the anchor.
- **Writing:** appends to existing content keeping it; writes the first line of a missing file; adds a missing final newline; does not add a pattern that is already present but reports where it is; keeps CRLF files CRLF; collapses trailing blank lines; reads patterns ignoring comments and blank lines.
- **Targets (third block):** the two targets are distinct and complete (`.gitignore` in the working tree, shared with everyone who clones; `info/exclude` in the git directory, private and never committed). The tracked-file refusal in the same file is [UT-EDT-031](#ut-edt-031).

<a id="it-edt-030"></a>
## IT-EDT-030 — the line reaching the expected file (comment only)

**Where:** mentioned in the header comment of `tools/ignore.test.mjs:6`; no test block carries this ID · **Covers:** REQ-EDT-030

The comment says this test needs a running host and belongs to the integration tier. No test block carries this ID. The nearest real test is [IT-EDT-032](#it-edt-032), which only checks the multi-file route up to its confirmation, and the single-file input-box route "which no test can answer", so no test currently asserts that the line reaches `.gitignore` or `.git/info/exclude`.

<a id="ut-edt-031"></a>
## UT-EDT-031 — refusing a tracked file

**Where:** `tools/ignore.test.mjs:125` · **Covers:** REQ-EDT-031

Pure checks on the refusal message, which is built before any dialog. For one tracked file the text contains `git rm --cached src/app.ts`, so the fix is in the sentence, and says the file is tracked. For several files it is one sentence, "3 of the selected files" followed by "a.ts, b.ts, and c.ts", with no `git rm --cached` command. The plural form is built here, as its own message, so that the translation lint can see it. The message appearing in a running host is [IT-EDT-032](#it-edt-032).

<a id="it-edt-031"></a>
## IT-EDT-031 — the action being unavailable in a real menu (comment only)

**Where:** mentioned in the header comment of `tools/ignore.test.mjs:6`; no test block carries this ID · **Covers:** REQ-EDT-031

Again a comment only. What exists instead: the manifest test [UT-EDT-040](#ut-edt-040) asserts that both ignore entries in the editor submenu are gated on `gongjubao.activeFileUntracked`, and the refusal text is tested by [UT-EDT-031](#ut-edt-031). [IT-EDT-032](#it-edt-032) checks the refusal in a running host.

<a id="ut-edt-060"></a>
## UT-EDT-060 — which .gitignore takes the pattern

**Where:** `tools/ignore.test.mjs:143` · **Covers:** REQ-EDT-060

`gitignoreChoices` with an existence check: for `a/b/x.log` with `a/.gitignore` and the root one, `a/.gitignore` (relative `b/x.log`), `.gitignore` (`a/b/x.log`), then a new `a/b/.gitignore` (`x.log`); for `a/x.log` with none, a new root one and a new `a/.gitignore`; for `x.log` one choice, new or existing, so nothing to pick. All three failed before the helper existed.

<a id="it-edt-060"></a>
## IT-EDT-060 — Add to .gitignore picks which .gitignore

**Where:** `tests/integration/default/ignore.test.ts:121` · **Covers:** REQ-EDT-060

`a/b/x.log` with `a/.gitignore` and a root `.gitignore`, the command run on the file with the quick pick and the input box answered by stubs: the pick offers `a/.gitignore`, `.gitignore`, `a/b/.gitignore` in that order; choosing `a/.gitignore` shows `/b/x.log` and writes it there, and the root file is unchanged. Before the change the pick never showed (*Expected values to be strictly deep-equal*). The after hook removes `a/` and the root `.gitignore` before resetting: `git clean -fd` keeps `a/b/x.log`, ignored by `a/.gitignore` when the clean starts, and the next suite's reset then never sees an empty tree.

<a id="it-edt-032"></a>
## IT-EDT-032 — ignoring from a selection

**Where:** `tests/integration/default/ignore.test.ts:16` · **Covers:** REQ-EDT-032

Four checks in a running host.

- **Tracked file:** `Add to .gitignore…` on tracked `README.md` shows a warning that contains `git rm --cached README.md` (the test captures the message text so it is the sentence that is asserted, not a refused-dialog error) and `.gitignore` is not changed.
- **Several files:** called the way the Explorer calls it (clicked URI plus the whole selection) for two untracked files, it asks for one confirmation (the modal is refused by the host) and writes nothing unconfirmed.
- **Line break:** a file named `cache`, a line break, `!.env` beside two others: the warning names it with the break as `\n`, the confirmation is for two patterns, and `.gitignore` has those two lines (red before: three patterns, with the rule `!.env`).
- **Locations:** a sanity check that `.git/info` exists and both ignore files start empty.

```mermaid
flowchart LR
  A["Tracked README.md"] --> B["Add to .gitignore"]
  B --> C["Warning names git rm --cached"]
  C --> D["gitignore unchanged"]
  E["Two untracked files"] --> F["Add to .gitignore with the selection"]
  F --> G["One confirmation, refused by host"]
  G --> H["Nothing written"]
```

<a id="ut-edt-032"></a>
## UT-EDT-032 — the ignore actions in the Explorer

**Where:** `tools/menus.test.mjs:223` · **Covers:** REQ-EDT-032

Manifest checks. The `explorer/context` menu holds the Explorer's own **Git** submenu (`gongjubao.explorerGit`), not the editor's one, which carries comparisons and change actions the Explorer cannot run. That submenu contains **Add to .gitignore…** and **Add to .git/info/exclude…** and does not contain Stage This Change, Compare with Clipboard or Rollback This Change. It is checked by what must be absent, not by an exact list, so legitimate additions do not fail it. No row is gated on `activeFileUntracked`: that key describes the active editor, not the file clicked, so the Explorer offers the actions always and refuses a tracked file at the point of use ([UT-EDT-031](#ut-edt-031), [IT-EDT-032](#it-edt-032)).

<a id="it-edt-040"></a>
## IT-EDT-040 — Git submenu rendered in a running host (comment only)

**Where:** mentioned in `tools/menus.test.mjs:11` and in a note in `REQUIREMENTS.md`; no test block carries this ID · **Covers:** REQ-EDT-040

The comment says menu rendering in a running host belongs to tiers 2 and 3. What does exist is the manifest-level test [UT-EDT-040](#ut-edt-040).

<a id="ut-edt-040"></a>
## UT-EDT-040 — one Git submenu on the editor

**Where:** `tools/menus.test.mjs:149` · **Covers:** REQ-EDT-040

Manifest checks on the editor's right-click menu.

- `editor/context` holds exactly one entry, the `gongjubao.git` submenu (labelled "Git"), not a row of loose entries.
- That submenu contains Show Diff, Compare with Branch or Tag, Compare with Revision, Rollback and Add to .gitignore. Show History, Show History for Selection, Annotate and Open on Remote are not required here: they belonged to later work packages, and an unimplemented item is omitted, not greyed out.
- Both ignore entries (`.gitignore` and `info/exclude`) are gated on `gongjubao.activeFileUntracked`, which is false for a file git already tracks ([REQ-EDT-031](#ut-edt-031)).
- Every command in the submenu is also in the Command Palette.

Rendering the menu in a host is [IT-EDT-040](#it-edt-040) and [E2E-EDT-040](#e2e-edt-040), neither implemented.

<a id="e2e-edt-040"></a>
## E2E-EDT-040 — Git submenu in the real UI (comment only)

**Where:** mentioned in `tools/menus.test.mjs:11`; no test block carries this ID · **Covers:** REQ-EDT-040

Comment only: end-to-end rendering of the editor menu is assigned to tier 3. Nothing implements it.

<a id="it-edt-041"></a>
## IT-EDT-041 — line-number gutter menu rendered in a running host (comment only)

**Where:** mentioned in `tools/menus.test.mjs:11`; no test block carries this ID · **Covers:** REQ-EDT-041

Comment only. The manifest-level test is [UT-EDT-041](#ut-edt-041).

<a id="ut-edt-041"></a>
## UT-EDT-041 — the line-number gutter menu

**Where:** `tools/menus.test.mjs:335` · **Covers:** REQ-EDT-041

Manifest checks on `editor/lineNumber/context`.

- The four change actions are in it, in the popup's order (Rollback, Show Diff, Copy Previous Content, Stage). They are checked as a subsequence, not as the whole menu, since blame entries were added to the same menu and an exact list made a correct addition a failure.
- The blame entries come first, in group `0_blame`: GongJuBao: Blame and GongJuBao: Hide Blame (`gongjubao.annotateFromMenu`, `gongjubao.hideAnnotationsFromMenu`), Copy Revision Number, Copy Commit Details. Annotate is gated on `!gongjubao.blameVisible` and Hide on `gongjubao.blameVisible`, so one of the two shows. The two copy actions are gated on `blameVisible`, because they act on an annotated line.

<a id="ut-edt-050"></a>
## UT-EDT-050 — the remote URL, and never guessing one

**Where:** `tools/history.test.mjs:316` · **Covers:** REQ-EDT-050 (also REQ-EDT-051 by its `@covers` tag)

Pure checks on URL building, one case per host.


- Both remote spellings parse to host, origin and path; an empty or nonsense remote parses to nothing.
- GitHub produces `https://github.com/owner/repo/blob/abc123/src/a.ts#L10-L20`, the specification's own acceptance. GitLab, Bitbucket and Azure DevOps each get their own fragment shape (`#L10-20`, `#lines-10:20`, `version=GC<sha>`).
- A single line gives `#L7`; spaces and `#` in a file name are percent-encoded while the `/` separators stay.
- Only the four hosts are recognised; `git.example.com` and `github.example.com` are not.
- The unknown-host message mentions "does not know the host" and "template"; a configured template is filled with `{path}`, `{revision}`, `{startLine}`; an empty or blank template means none.

<a id="ut-edt-055"></a>
## UT-EDT-055 — a self-hosted server named by its URL, one link per forge

**Where:** `tools/history.test.mjs:410` · **Covers:** REQ-EDT-055

Pure checks. It configures `{"https://git.example.com/": "bitbucketServer"}` and checks four URLs exactly, each with `?at=<sha>`, from an https `/scm/` clone, an `ssh://…:7999` clone and an upper-case key: `…/projects/SPACEA/repos/project_a/browse/file.ext`, `…/SPACEA/repos/project_c/…`, `…/SPACEB/repos/project_b/…` and `…/PROJ/repos/repo/browse/file.ext#38-45,57-58,66`. One line is `#66`, one range `#38-45`; a context path and a `~user` repository are kept. A table builds one link per configured kind (`bitbucketServer`, `bitbucketCloud`, `github`, `gitlab`, `azureDevOps`, `gitea`) under `https://h.example/ctx/`, only Bitbucket Server with both selections; the kinds equal the setting's enum. An unnamed hostname, an unknown kind or a server that is not a URL is not matched (REQ-EDT-051); Bitbucket Cloud keeps `#lines-38:45`; an `ssh://` remote opens over https without its port.

<a id="ut-edt-056"></a>
## UT-EDT-056 — a commit on its remote host

**Where:** `tools/history.test.mjs:683` · **Covers:** REQ-EDT-056

Pure checks. From a real remote URL, through `remoteLocation` (the same host detection and `openOnRemote.hosts` lookup as the file links), `commitUrl` gives one link per host: GitHub `…/commit/<sha>`, GitLab `…/-/commit/<sha>`, Bitbucket Cloud `…/commits/<sha>`, Azure DevOps (cloud, and a server under a `/tfs/` context path) and Gitea `…/commit/<sha>`, Bitbucket Server `…/projects/PROJ/repos/repo/commits/<sha>` from an https and an ssh clone, and a `~jdoe` repository under `users/jdoe`. A remote that is not a URL, an empty one and an unknown host give no location (REQ-EDT-051). The commit template fills `{revision}`, an empty one gives nothing, and the unknown-host message names `gongjubao.openOnRemote.commitTemplate` for a commit and still the file template for a file. Review notes N1–N3: an scp remote `git@github.com:o r/x?y#z.git` is escaped per segment for commit and file links (and agrees with the escaped `https://` spelling, nothing escaped twice; Bitbucket Server with a space and `~jdoe`); `linkRefusal` refuses `javascript:` and `file:` and passes https; `remoteCommitHash` takes 40 or 64 hex and refuses an abbreviation, 39 or 41 characters, `HEAD` and a non-string.

<a id="ut-edt-057"></a>
## UT-EDT-057 — the pull request a commit came from

**Where:** `tools/pull-request.test.mjs:32` · **Covers:** REQ-EDT-057

Pure checks. The pull request page on each of the six hosts, from cmt200's `remoteLocation`, a personal Bitbucket Server repository included; segments `parseRemote` escaped are not escaped twice. Each host's message forms give the number; another host's form, a number outside the subject, `#0`, an oversized number and a GitLab line naming another project give none. The git argv put every operand after `--end-of-options`. The merge lookup runs on `git rev-list --ancestry-path --parents` answers captured from a real repository (git 2.56.0 and 2.25.0): a branch commit finds its merge, a criss-cross commit the first merge that brought it, a nested branch's commit the merge on the default line; a direct commit, a fast-forward, the merge itself and an unmerged commit find none. The token is keyed by the https origin and refused for http; the API request is built only for Bitbucket Server, GitLab and Gitea, on the token's origin, with the token in a header and never in the URL; a project with a dot segment gets no request. An answer keeps only positive integer numbers and never a URL. The vscode side logs nothing, refuses redirects and asks with a password box. A third block holds the security cases: an scp remote whose host is not a plain hostname (`#`, `?`, `\`, a second `@`, `%2F`) has no location, so no host and no token request; an escaped dot segment (`%2e%2e`, `%2E`, also escaped twice) gets no API request; an API title reaches the quick pick on one line, without controls, bidirectional marks or `$(`; and the unknown-host warning shows a remote URL without its user and password. A fourth block holds git-safety cases: the offline order (a merge commit's own merge form, then the merge that brought the commit, then the commit's own squash or subject form only when no merge brought it, so an issue reference or a copied merge subject does not win), the parents read with the message, GitLab's last "See merge request" line, and a full object id only. A second case checks that the three commands are declared, in the palette only with a remote, and in the Log, History and blame menus.

<a id="ut-edt-058"></a>
## UT-EDT-058 — a branch on its remote, and its pull request

**Where:** `tools/branch-link.test.mjs:26` · **Covers:** REQ-EDT-058

Pure checks. The branch page and the create-pull-request page on each of the six hosts, from `remoteLocation` (a branch name with a slash and a space keeps its slashes and escapes the rest); GitHub with and without the default branch. A remote-tracking name is split at the longest remote it starts with (`team/a/feat` with remotes `team` and `team/a`), and one of no remote is none. The upstream is read with `for-each-ref --format=%(upstream:remotename)%00%(upstream:remoteref) --end-of-options refs/heads/<branch>`; an empty answer is none. Remote URLs are read from a config file's `[remote "…"]` sections; an upstream on GitHub is linkable, one on an unknown host or none is not. The manifest puts both commands on Repositories rows matching `:linkable` and on the Log's local and remote branch chips with `gongjubao.remoteLinkable`. `remoteUrlsInConfig` reads an address with 200 000 spaces inside one time, and it cuts the spaces, the CRLF and the quotes around an address.

<a id="it-edt-058"></a>
## IT-EDT-058 — a branch on its remote, and its pull request

**Where:** `tests/integration/multi-root/branch-on-remote.test.ts:20` · **Covers:** REQ-EDT-058

Multi-root. `docs` gets a second remote `gh` at `git@github.com:o/r.git` (never contacted), a branch `topic214` tracking `gh/topic214`, that ref, and `refs/remotes/gh/HEAD` pointing at `gh/main`; `vscode.open` and information messages are recorded. The `docs` row's context has no `:linkable` on `main` (its upstream is a path on disk) and has it once `topic214` is checked out. From that row Open Branch on Remote opens `https://github.com/o/r/tree/topic214` and Open or Create Pull Request `https://github.com/o/r/compare/main...topic214?expand=1`. A remote branch chip `gh/topic214` opens its branch. A branch with no upstream opens nothing and says it has none. On main (measured) all four fail: no `:linkable`, and the command does not exist.

<a id="ut-edt-051"></a>
## UT-EDT-051 — only a web link may be opened externally

**Where:** `tools/containment.test.mjs:295` · **Covers:** REQ-EDT-051

`isSafeExternalUrl` accepts http and https, and refuses `javascript:`, `file:`, `vscode:`, `data:`, a non-URL and an empty string. This is the guard between a user-configured URL template (or a remote URL) and the browser. Note that this tests the scheme guard, while the "never guess a host" half of REQ-EDT-051 is tested in UT-EDT-050.

<a id="it-edt-052"></a>
## IT-EDT-052 — the remote commands reach the file that was clicked, and only where there is a remote

**Where:** `tests/integration/default/remote-links.test.ts:21` and `tests/integration/default/remote-gating.test.ts:15` · **Covers:** REQ-EDT-052 (also tagged REQ-EDT-050)

Two files share this ID. `remote-links.test.ts` checks that the commands reach the file that was clicked; `remote-gating.test.ts` checks that they are offered only where there is a remote (below).

In a real host, in `remote-links.test.ts`, the scratch repository's `origin` is pointed at `https://github.com/owner/repo.git` (and restored after each test).

- **Uri argument:** **Copy Link to Remote** called with a file Uri (what the Explorer passes) puts `https://github.com/owner/repo/blob/<sha>/remote-target.txt` on the clipboard.
- **No known remote:** with the fixture's local bare-path `origin`, **Open on Remote** produces nothing (the clipboard probe is left untouched) and never reaches the browser.
- **Range only for its own file:** with lines 2 to 3 selected in the target file the link ends `#L2-L3`; asking for a link to a different file while those lines are still selected carries no `#L`.

```mermaid
flowchart LR
  A["origin set to GitHub"] --> B["Copy Link with a file Uri"]
  B --> C["Link has blob, sha and path"]
  A --> D["Select lines 2 to 3 in the file"]
  D --> E["Copy Link"]
  E --> F["Link ends with L2-L3"]
  F --> G["Copy Link for another file"]
  G --> H["No line fragment"]
  I["origin is a local path"] --> J["Open on Remote"]
  J --> K["Nothing produced"]
```

**Offered only with a remote (`remote-gating.test.ts`).** Before, the menus asked only for a repository, so with no remote the entries were offered and answered "This repository has no remote to open." after the click.

- **Manifest:** every Open on Remote and Copy Link to Remote entry in every menu except the Changes view context menu (which is not gated) requires `gongjubao.hasRemote` in its `when`; there are at least four, as the control.
- **Key follows the remote:** after `git remote remove origin` and a rescan, the extension's `setContext` call for `gongjubao.hasRemote` ends on `false`; after `git remote add origin …` it ends on `true`. No API reads a context key back, so the test wraps `vscode.commands.executeCommand` and records the calls. The remote is restored after each test, fetched, and `main`'s upstream set to `origin/main` again: `remote remove` takes both with it, and in the `minimum` label, where this suite runs before IT-SYN-030, that case's `git rev-parse @{u}` failed with "no upstream configured for branch 'main'" (0.11.6 release run).

```mermaid
flowchart LR
  A["git remote remove origin"] --> B["Rescan"]
  B --> C["setContext hasRemote false"]
  D["git remote add origin"] --> E["Rescan"]
  E --> F["setContext hasRemote true"]
  G["Every remote menu entry"] --> H["when contains hasRemote"]
```

<a id="ut-edt-053"></a>
## UT-EDT-053 — the Explorer's Git submenu carries the whole menu

**Where:** `tools/menus.test.mjs:251` · **Covers:** REQ-EDT-053

Checks `package.json` against the table in `src/core/commands/explorer-git.ts`. The `gongjubao.explorerGit` submenu must list the table's rows with the same groups and order; it must have 23 rows (the reference implementation's 22 and Compare with Worktree…, REQ-DIF-124) including the original five (Add to .gitignore, Add to exclude, Show History, Open on Remote, Copy Link to Remote); every row names a command that is registered; the four rows that cannot be offered (Commit File…, Show Current Revision, Reset HEAD…, Clone…) must really be absent from the command list, with a written reason; and every row is gated on a repository existing.

<a id="it-edt-053"></a>
## IT-EDT-053 — the Explorer submenu's commands all exist at runtime

**Where:** `tests/integration/default/explorer-menu.test.ts:18` · **Covers:** REQ-EDT-053

In a running host, every command the Explorer submenu names is registered (so no row would fail on click with "command not found"); the control asserts the extension did activate. A second test asserts that the four absent rows (`commitFile`, `showCurrentRevision`, `resetHead`, `clone`) are still not registered, so the day one is built this test fails and tells you to add its row. A third test runs each command with a file, as the Explorer gives it, cancels each question, and asserts that none throws. Stage has its own case in IT-NTF-022. Annotate, Pull, Push, Fetch and Open on Remote are not in it.

<a id="ut-edt-054"></a>
## UT-EDT-054 — a menu opened on a file acts on that file's repository

**Where:** `tools/menus.test.mjs:308` · **Covers:** REQ-EDT-054

Every row of the Explorer table must declare a scope, `file` or `repository`; the repository-scoped rows must be exactly the eleven listed (Push, Pull, Fetch, Merge, Rebase, Branches, New Branch, New Tag, Stash Changes, Show Git Stash, Manage Remotes); and the every-repository commands Update Project and Fetch All Remotes must not be in that submenu.

<a id="it-edt-054"></a>
## IT-EDT-054 — New Branch… from the Explorer branches one repository

**Where:** `tests/integration/nested/explorer-scope.test.ts:21` · **Covers:** REQ-EDT-054

Fixture: three repositories, `app` (which contains the nested `app/vendor/sdk`) and `docs`. Dialogs are stubbed (branch name typed, no options chosen). The command is invoked as the Explorer invokes it, with the clicked file Uri.

- **New Branch…** on `sdk/client.ts` creates the branch in `sdk` and the branch lists of `app` and `docs` are unchanged.
- Control: on `app/README.md` the branch is created in `app` and `sdk` is unchanged.
- **New Tag…** on `sdk/client.ts` tags `sdk` only (this was the row that used to pick the first repository silently).
- The list of repository-scoped rows has eleven entries including `createBranch`.

```mermaid
flowchart LR
  A["Click a file in sdk"] --> B["New Branch from the Explorer"]
  B --> C["Branch exists in sdk"]
  B --> D["app and docs unchanged"]
  E["Click a file in app"] --> F["New Branch"]
  F --> G["Branch exists in app, sdk unchanged"]
  H["Click a file in sdk"] --> I["New Tag"]
  I --> J["Tag only in sdk"]
```

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| IT-EDT-002 | REQ-EDT-002 | Each of the four change actions is reachable and acts on that hunk only (the catalogue and manifest-level reachability is [UT-EDT-002](#ut-edt-002)) |
| E2E-EDT-002 | REQ-EDT-002 | Clicking a real marker opens the popup with the four actions |
| IT-EDT-004 | REQ-EDT-004 | Selection inside one of three hunks, run rollback in a real file, only that hunk reverts (only the hunk-selection logic is tested, as UT-EDT-004) |
| E2E-EDT-005 | REQ-EDT-005 | Staged and unstaged changes look different in the gutter (REQ-EDT-005 is on the uncovered baseline and the feature is not built) |
| UT-EDT-006 | REQ-EDT-006 | Pure test of the staged-change rollback decision |
| E2E-EDT-007 | REQ-EDT-007 | Clicking a real marker shows the widget and its stage button stages that hunk |
| IT-EDT-010 | REQ-EDT-010 | Branch widget in a running host, including detached HEAD after checking out a tag (the pure widget text is [UT-EDT-010](#ut-edt-010)) |
| E2E-EDT-010 | REQ-EDT-010 | Detached-HEAD presentation seen in the real status bar |
| IT-EDT-012 | REQ-EDT-012 | In-progress indicator during a paused rebase in a running host (pure model is [UT-EDT-012](#ut-edt-012)) |
| E2E-EDT-012 | REQ-EDT-012 | Warning colour visible during a paused rebase |
| IT-EDT-020 | REQ-EDT-020 | Explorer decoration for a modified file and an untracked file (the badge and colour table is [UT-EDT-020](#ut-edt-020)) |
| IT-EDT-021 | REQ-EDT-021 | Directories carry the propagated indicator (nothing tests this yet, see [UT-EDT-021](#ut-edt-021)) |
| IT-EDT-022 | REQ-EDT-022 | Ignored files decorated distinctly in a running host (the table is [UT-EDT-022](#ut-edt-022)) |
| IT-EDT-050 | REQ-EDT-050 | Open and copy a remote link in a running host for a selection (URL building is covered by UT-EDT-050) |
| E2E-EDT-052 | REQ-EDT-052 | Right-click a tracked file in the real UI and see Open on Remote |

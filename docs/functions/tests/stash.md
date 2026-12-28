# Stash and patches — tests

Back to [the reference](../REFERENCE.md#stash-and-patches).

<a id="it-shv-001"></a>
## IT-SHV-001 — stash and patch argument lists, executed

**Where:** `tests/integration/default/stash-patch.test.ts:24` · **Covers:** REQ-SHV-001


This runs the stash and patch git argument lists against a real throw-away repository, because the options read interchangeably and are not (`--keep-index` on push, `--index` on apply). Its `@covers` tag also names REQ-SHV-004, 006, 020 and 021, which the Tests lines give to other IDs (IT-SHV-004, IT-SHV-026, IT-SHV-020 and 024, and the real block [IT-SHV-021](#it-shv-021)); this block is listed under REQ-SHV-001 only. Eight cases:

- Keep index: after a push with keep-index the staged change is still staged (`M  s.txt`) and the working tree equals the index.
- Reinstate index: after a plain push the tree is clean; applying with reinstate-index brings back both sides (`MM`).
- The list reads message, branch (`main`), ref and ISO date, and keeps a two-line message whole.
- Branch from a stash: HEAD moves to the new branch and the stash list is empty, so git dropped it and nothing may drop it again.
- Conflicting pop: the pop really fails (control), and the stash is still listed afterwards; drop and clear then work.
- Patch from two of five modified files: the patch names exactly those two; after reverting them it restores them and leaves the other three untouched.
- A patch with an extra leading directory: only `-p2` passes `git apply --check` (`-p1` does not), and applying with `-p2` writes the change.
- `--include` applies only the named file of a two-file patch, the basis of "skip this file".

```mermaid
flowchart LR
  A["Reset repo, commit base"] --> B["Stash or build patch with the real arg list"]
  B --> C["Run git"]
  C --> D["Check status, file contents, stash list"]
  D --> E["Control: the failing or reverted case really happened"]
```

<a id="it-shv-002"></a>
## IT-SHV-002 — stashing without being asked anything

**Where:** `tests/integration/default/commit-variants.test.ts:16` · **Covers:** REQ-SHV-002 (the block's `@covers`, with REQ-TST-054). Until 2026-10-08 the block was titled IT-CMT-070 and traced to REQ-CMT-070 (multi-repository commit); its `@covers` named a nonexistent REQ-STS-001

Real VS Code. A change is staged and **Stash Silently** (`gongjubao.stashSilently`) is run; git must then show exactly one stash, `git status --porcelain` must be empty, and `git stash show --name-only stash@{0}` must name the staged file. The control first shows no stash exists. The answer is read from git, not from the view, because a view that had only stopped listing the file would look identical and would have lost the user's work. **Stash Changes** is not driven here because it opens a message prompt that a headless run cannot answer. The "auto message in `git stash list`" half of REQ-SHV-002 is not asserted. Its entry is cleared by the next `reset()`, which clears the stash (it failed IT-BRN-028 in every 0.11.7 release half, before `reset()` did).

```mermaid
flowchart LR
  A["Stage a change"] --> B["Run Stash Silently"]
  B --> C["git stash list has one entry"]
  C --> D["git status is clean"]
  C --> E["The stash names the file"]
```

Since 2026-10-09 it also reads `git stash list`: the stash carries a message of its own, not git's `WIP on <branch>`, which is REQ-SHV-002's "auto-generated message".

<a id="it-shv-004"></a>
## IT-SHV-004 — the unstash dialog names its repository when there are several

**Where:** `tests/integration/multi-root/unstash-title.test.ts:16` · **Covers:** REQ-SHV-004

Runs in the multi-root workspace of three repositories. A tracked file in the second repository is changed and stashed with real git (`stash push -m it-shv-004`), then **Show Git Stash** is run for that repository with `showQuickPick` replaced by a stub that records each `title` and picks the first stash from the list pick, then dismisses the unstash pick. The assertion is that the second title is exactly `Unstash Changes in <repository label> — stash@{0}`. The stash is dropped afterwards. With a single repository the title is the plain `Unstash Changes — stash@{n}`; that case is not driven here (no single-root control). Branch creation and Reinstate index through the real picks are still not driven; [IT-SHV-001](#it-shv-001) covers their git argument lists.

```mermaid
flowchart LR
  A["Stash a change in repository 2"] --> B["Run Show Git Stash for it"]
  B --> C["Stub picks the stash, records titles"]
  C --> D["Stub dismisses the unstash pick"]
  D --> E{"Title is Unstash Changes in label, stash@{0}?"}
```

<a id="it-shv-025"></a>
## IT-SHV-025 — Stash Changes asks whether to include untracked files

**Where:** `tests/integration/default/stash-fixes.test.ts:40` · **Covers:** REQ-SHV-001

This block (2 cases) drives the real **Stash Changes…** command with the input box and the quick pick stubbed, because the defect sat between the dialogs and git, not in the argument builder. The stub asserts the pick is multi-select (`canPickMany`): the options are checkboxes. Each case starts from a clean tree with one committed file, then changes it and adds an untracked `new.txt`.

- **Both options off:** the tracked file goes back to its committed content and `new.txt` is still on disk, as with a plain `git stash`.
- **Include untracked files ticked:** `new.txt` is in the stash (read from the stash's third parent, `stash@{0}^3`) and gone from the working tree. Both halves are checked, because under the literal pathspecs every git process runs with, the first held and the second did not. A `git stash pop` then brings the file back.

```mermaid
flowchart LR
  A["Change a tracked file, add new.txt"] --> B["Run Stash Changes with a stubbed pick"]
  B --> C{"Include untracked ticked?"}
  C -->|"no"| D["new.txt still on disk, tracked file restored"]
  C -->|"yes"| E["new.txt in stash^3 and removed from disk"]
  E --> F["git stash pop brings it back"]
```

<a id="it-shv-007"></a>
## IT-SHV-007 — Show Diff and Compare with Local, both in the stash's menu

**Where:** `tests/integration/default/stash-fixes.test.ts:84` · **Covers:** REQ-SHV-007 · 2 cases

Drives **Show Git Stash**, picks the stash, then the menu entry, and reads the diff document that opens. The file is committed as `parent`, stashed as `stashed`, then edited to `local`. (decision 10) replaced the `stash.diffBase` setting with the two entries; red on `main`, which had no such entries (the stub picks nothing, no diff opens).

- **Compare with Local:** the patch removes `stashed` and adds `local` (the stash against the working tree), and does not contain the removal of `parent`, which would mean it was the stash against its parent again (the defect).
- **Show Diff:** the patch removes `parent` and adds `stashed`.

```mermaid
flowchart LR
  A["Commit parent, stash stashed, edit to local"] --> C["Show Git Stash, pick the stash"]
  C --> D{"Menu entry"}
  D -->|"Compare with Local"| E["Diff: stashed to local"]
  D -->|"Show Diff"| F["Diff: parent to stashed"]
```

<a id="it-shv-023"></a>
## IT-SHV-023 — a patch that applies in part: skip the failures, then roll back

**Where:** `tests/integration/default/stash-fixes.test.ts:123` · **Covers:** REQ-SHV-022 · 3 cases

Drives **Apply Patch from Clipboard** with a two-file patch on the clipboard: `good.txt` takes its hunk and `bad.txt` has moved on, so its hunk fails. The preview pick is accepted; the warning and information messages are stubbed and their text recorded.

- **Abort:** the modal names `bad.txt` and carries "Abort and Rollback applying patch or Skip this file?", not "have been applied successfully", because nothing has been applied yet. Answering with nothing (Cancel) leaves `good.txt` as it was.
- **Skip, then Rollback:** after Skip the information message carries "Other changes from the patch have been applied successfully, would you like to rollback them?"; choosing Rollback restores `good.txt`, and `bad.txt` is untouched.
- **Skip, Rollback not chosen:** `good.txt` keeps the applied change.

```mermaid
flowchart TD
  A["Patch on the clipboard: good.txt applies, bad.txt fails"] --> B["Apply Patch from Clipboard, accept the preview"]
  B --> C["Modal: abort or skip"]
  C -->|"Cancel"| D["Nothing written"]
  C -->|"Skip"| E["good.txt applied"]
  E --> F["Info: rollback them?"]
  F -->|"Rollback"| G["good.txt restored"]
  F -->|"ignored"| H["good.txt keeps the change"]
```

<a id="it-shv-020"></a>
## IT-SHV-020 — Create Patch writes git's own patch

**Where:** `tests/integration/default/stash-fixes.test.ts:189` · **Covers:** REQ-SHV-020

Drives **Create Patch** and **Create Patch to Clipboard** with the dialogs stubbed, and compares the result with what git prints for the same source. With `p.txt` edited, **Normal** to the clipboard equals `git diff HEAD --binary`. Handed a commit hash, the clipboard equals `git diff <hash>^ <hash> --binary`. **Reverse** to the file the save dialog names equals `git diff HEAD --binary -R`. The controls: a cancelled save dialog writes no file, and a clean tree leaves the clipboard as it was and says "There is nothing to put in a patch." A root commit's hash on an orphan branch: the clipboard equals `git diff <empty tree> <hash> --binary` (before: *There is nothing to put in a patch.*; rootsweep). An argument that is a text but no commit hash, such as `--output=<file>`, makes no patch and no file.

<a id="it-shv-022"></a>
## IT-SHV-022 — Apply Patch, answered

**Where:** `tests/integration/default/stash-fixes.test.ts:292`, `tests/integration/default/stash-fixes.test.ts:338` · **Covers:** REQ-SHV-021

The other half of IT-SHV-021: the preview is answered. A patch made by git and then undone is applied by **Apply Patch** from the file the open dialog names, and by **Apply Patch from Clipboard**; after accepting the preview `q.txt` reads `after`. The control: cancelling the preview leaves `q.txt` at `before`.

A second block reads the rows of the preview. A patch with a section that has no `diff --git` line, a new file in a hidden folder, a quoted new name and a deletion: the rows are the files that `git status` then lists. A patch with one more folder in its paths shows the names at `-p2` and says the level. A row of a file writes nothing and the list comes again. Skip and Rollback take `[a].txt` and not `a.txt`, and a renamed file goes back to its old name. A patch of a Latin-1 file is saved and applied with the same bytes, and is not copied to the clipboard.

A patch made with `--no-prefix` for a file at the root is applied.

The hint of the `--no-prefix` patch names `-p0`.

<a id="it-shv-021"></a>
## IT-SHV-021 — applying a patch from the clipboard

**Where:** `tests/integration/default/editor-commands.test.ts:257` · **Covers:** REQ-SHV-021 (the block's `@covers`, with REQ-TST-054). Until 2026-10-08 the block was titled IT-STS-020, which no requirement lists; its `@covers` named REQ-STS-020, which does not exist

Drives the real **Apply Patch from Clipboard** command in VS Code.

- Nothing is written until the preview is answered: a genuine git-made patch is put on the clipboard, the command is started without awaiting, the quick pick is closed, and the file must still hold its old content. The happy path is deliberately not driven because a headless run cannot answer the quick pick (an earlier version hung for two minutes).
- Prose is refused: with "a shopping list" on the clipboard the command returns and `git status` is clean, before any preview is offered.

```mermaid
flowchart LR
  A["Commit a file, make a real patch, revert"] --> B["Put patch on clipboard"]
  B --> C["Start Apply Patch from Clipboard"]
  C --> D["Close the quick pick unanswered"]
  D --> E["File still has old content"]
  F["Put prose on clipboard"] --> G["Run command"] --> H["git status is clean"]
```

<a id="ut-shv-001"></a>
## UT-SHV-001 — creating a stash

**Where:** `tools/stash-patch.test.mjs:96` · **Covers:** REQ-SHV-001

Checks the push argument list: keep-index adds `--keep-index`; no or empty message omits `-m` entirely (an empty `-m` would record an empty message); the message is last, after `-m`, so a message starting with `-` is read as a value.

<a id="ut-shv-002"></a>
## UT-SHV-002 — stashing without being asked anything

**Where:** `tools/stash-patch.test.mjs:118` · **Covers:** REQ-SHV-002

The generated message is `main: stashed at 2026-09-04 16:21` on a branch and `Stashed at 2026-09-04 16:21` with no branch.

<a id="ut-shv-003"></a>
## UT-SHV-003 — the stash list carries message, branch and date

**Where:** `tools/stash-patch.test.mjs:25` · **Covers:** REQ-SHV-003

Parses what `git stash list -z --format=%gd%x00%H%x00%aI%x00%B` really emits: ref, branch, message, date. Also: NUL-separated records and `%B` (a newline separator or `%gs` would break multi-line messages); multi-line messages stay whole; several records do not drift; a message with the old separator and a copy of a record stays whole, and a record without all its values is left out; a detached-HEAD stash (`On (no branch):`) has branch null; only git's own `On <branch>: ` prefix is split off, so `fix: the thing` survives; the verified operation labels (Pop, Apply, Unstash…, Drop, Clear), the title `Unstash Changes` and `Unstash Changes in repo` are as specified. A message with 200 000 empty lines in it is read one time.

<a id="ut-shv-004"></a>
## UT-SHV-004 — every unstash control maps to real git behaviour

**Where:** `tools/stash-patch.test.mjs:126` · **Covers:** REQ-SHV-004

Reinstate index is `--index` on apply, distinct from push's `--keep-index`; Pop chooses `pop` over `apply`; Branch builds `stash branch <name> <ref>`; Drop and Clear build `stash drop <ref>` and `stash clear`. Refs and names follow `--end-of-options`.

<a id="it-shv-005"></a>
## IT-SHV-005 — Drop removes the stash that was picked, though another was made meanwhile

**Where:** `tests/integration/default/stash-identity.test.ts:36` · **Covers:** REQ-SHV-005

Stashes A and B; A is picked from Show Stash's list at `stash@{1}`; while the action is chosen another stash, C, is made, so A moves to `stash@{2}`. Drop must remove A and leave C and B. On the old code it dropped `stash@{1}`, which was B by then. The confirmation reads *Drop Stash <A's commit>?* with the detail *"A". Its changes are kept nowhere else.* and the one button **Drop Stash**, A named by its commit, not the position it was picked at (B1: on 6cbd8276 *Do you want to remove stash@{1}?* and **Remove**). With A and B stashed, Clear asks *Clear All Stashes?* with the detail *2 stashes. This cannot be undone.* and **Clear All Stashes**; declined, both entries stay; confirmed, the list is empty (on 3a70171a the prompt was a sentence and the count a bare *(2)*).

<a id="ut-shv-005"></a>
## UT-SHV-005 — destructive stash operations name what they destroy

**Where:** `tools/stash-patch.test.mjs:154` · **Covers:** REQ-SHV-005

Drop confirmation reads `Drop Stash stash@{0}?` with the detail `"my work". Its changes are kept nowhere else.`; the Drop button is `Drop Stash`; Clear asks `Clear All Stashes?` with the detail `1 stash. This cannot be undone.` or `3 stashes. This cannot be undone.` and the button `Clear All Stashes` (B1 and its nit on 3a70171a: the reference implementation's Remove before, then a sentence prompt with a bare count). All are messages, so a translation reaches the modal.

<a id="it-shv-026"></a>
## IT-SHV-026 — an apply or a pop that git stops says why, and that the stash was kept

**Where:** `tests/integration/default/stash-fixes.test.ts:666` · **Covers:** REQ-SHV-006

Real VS Code, through **Show Git Stash**, once with Apply and once with Pop. The stash changes f.txt and holds an untracked n.txt. In each case the stash must still be in the list.

- A local change in f.txt: git refuses, the change stays, and the one warning names f.txt and does not say that there is a conflict.
- A later commit changes f.txt: git leaves it unmerged (the control), and the warning says that the apply conflicted and the stash was kept.
- An untracked n.txt exists: f.txt is back, n.txt stays as it was, and the warning says that only the untracked files were not restored.

<a id="ut-shv-006"></a>
## UT-SHV-006 — a conflicting pop keeps the stash, and says so

**Where:** `tools/stash-patch.test.mjs:172` · **Covers:** REQ-SHV-006

The "kept" message contains the word kept and the stash ref. Control: the pop argument list contains no `drop`, so nothing in the extension drops after a pop. `trackedStatusArgs()` is `status --porcelain -z --untracked-files=no`, and `keptInTheWay(before, after, restored)` answers the pop's `untracked` (or the fallback's `both`) only when the tracked status read before and after the pop differ; the same status, or one unread (`null`), is `nothing`, which `offerKeptStash` says without *Restored* and without Drop Stash. Measured: with an untracked file in the way git 2.25-2.29 stop before the tracked changes, 2.44 and later restore them, and 2.29 and 2.44 both exit 1. B3: an unmerged entry in the status after the pop (`UU`, `AA`, as 2.44 and later leave a tracked conflict beside an untracked file in the way, gi-ast173c/pop.sh case f) is `undefined`, no `kept`, so the callers say a conflict (no Drop Stash; Smart Pull and Checkout note its source); a rename's old path that reads like a code is not one (the control). Failed on db38bf5c (`untracked`).

<a id="ut-shv-007"></a>
## UT-SHV-007 — what a stash is compared against

**Where:** `tools/stash-patch.test.mjs:214` · **Covers:** REQ-SHV-007

No `stash.diffBase` setting is declared (decision 10: red on `main`, where it was). `parent` (Show Diff) builds `git diff stash@{0}^ stash@{0}`; `local` (Compare with Local) builds `git diff stash@{0}`. Since 2026-10-08 the diff uses these two for both bases (`stashShowArgs`, which `local` used to run, is gone), and [IT-SHV-007](#it-shv-007) checks the result against real git.

<a id="ut-shv-009"></a>
## UT-SHV-009 — the Stashes tab

**Where:** `tools/stash-tab.test.mjs:18` · **Covers:** REQ-SHV-009

The files of a stash from git's output, with status, *staged* and *unversioned*. The age in the largest whole unit. The name of a stash in a title. Only the two tabs are accepted from the page. In the manifest: the title bar icons, the keys and the menus of each tab; Stash All (Filtered) replaces Stash All in the title bar and the palette exactly while a filter is on (REQ-CMT-106).

<a id="it-shv-009"></a>
## IT-SHV-009 — the Stashes tab

**Where:** `tests/integration/default/stash-tab.test.ts:91` · **Covers:** REQ-SHV-009

The list with branch, age and count; one stash opened, with no other stash read; a stash dropped outside; the empty page, whose link names Stash All as filtered while a filter is on; two selections that stay apart. Apply, Pop and Drop act on the stash of the row. A refresh that changed no stash draws nothing. A stash that git cannot read says why, and is asked again only when it is opened again. Rollback on a row of this tab does nothing. Always Take Incoming marks nothing from this tab, with a stashed file or with no row, and a stashed file has no sign. Show Diff on a stash row. The title of the branch box. A conflict opens the Changes tab, a refusal does not.

<a id="e2e-shv-009"></a>
## E2E-SHV-009 — the Stashes tab

**Where:** `tests/ui/stash-tab.test.js:61` · **Covers:** REQ-SHV-009, REQ-SHV-010, REQ-SHV-011

In the real window: the tab by keyboard, the icons that follow it, a stash opened, a file compared, two files applied from the bar, the focused row in view when the bar appears, Ctrl+D on a stash, the two menus, Stash All (Filtered) on both tabs and in the palette, and the empty page. It takes screenshots in Dark, Light and High Contrast.

<a id="it-shv-010"></a>
## IT-SHV-010 — a click on a stashed file compares it with the local file

**Where:** `tests/integration/default/stash-tab.test.ts:302` · **Covers:** REQ-SHV-010

The left side has the stashed text and the right side is the file on disk, which is edited and saved. An unversioned, a deleted, a missing and a renamed file each have the right sides.

<a id="ut-shv-011"></a>
## UT-SHV-011 — Apply Selected Files

**Where:** `tools/stash-tab.test.mjs:99` · **Covers:** REQ-SHV-011

A renamed file is both its paths. Only the paths asked for are taken from a tree. The index gets the conflicts and the added files, and no merged change; a file that git was told not to look at loses the mark. In high contrast a selected row and the open tab have a line. The menu has Apply File for one file and Apply Selected Files for more.

<a id="it-shv-011"></a>
## IT-SHV-011 — Apply Selected Files

**Where:** `tests/integration/default/stash-tab.test.ts:350` · **Covers:** REQ-SHV-011

On real repositories: only the selected files change, and the index and the stash are as before; a local change is merged; deleted, renamed and unversioned files; a conflict with its three stages; an unversioned local file that conflicts; the question for a partly staged file and for one staged as deleted; the refusals; files of two stashes; a conflict with a recorded resolution; `skip-worktree` and `assume-unchanged`; a conflict in a file marked Always Take Incoming, which stays a conflict; git stopped or failed after the merge; an index that git did not write; a split index.

<a id="it-shv-012"></a>
## IT-SHV-012 — the Stashes tab with more than one repository

**Where:** `tests/integration/multi-root/stash-tab.test.ts:20` · **Covers:** REQ-SHV-009

Two of three repositories have a stash: each is a root in its own colour, and the third is not there. A file applied from the second repository changes that repository only.

<a id="ut-shv-020"></a>
## UT-SHV-020 — creating a patch

**Where:** `tools/stash-patch.test.mjs:246` · **Covers:** REQ-SHV-020

Patch argument list: the two revisions go after `--end-of-options`, and the selected paths after `--`; Save Patch… on a commit is `git format-patch -1 --stdout --binary --end-of-options <hash>`, with `-- <path>` from a file's History, and its Reverse a `git diff -R` of the commit; the default name is `<short hash>-<subject slug>.patch` (accents dropped, at most 50 characters of slug, no slug for an empty subject); a commit is diffed against `<hash>^`; `-R` only when reversed; `--binary` always (a patch that drops binaries applies cleanly and loses work); the files a patch touches are read from the patch text itself. A root commit's change (`commitDiffRevisions` with no parents) puts the empty tree on the left of Create Patch and of Save Patch's Reverse, never `<root>^` (rootsweep).

<a id="it-shv-024"></a>
## IT-SHV-024 — Save Patch… on a commit, scoped to the History's file, applies with git am

**Where:** `tests/integration/default/stash-fixes.test.ts:475` · **Covers:** REQ-SHV-020

N6, "download patch". A commit by *Ada Author* changes `one.txt` and `two.txt`. `gongjubao.saveCommitPatch` is run with the commit and `one.txt`'s URI, the arguments the History's row menu passes. The save dialog must propose `<short hash>-both-files-one-and-two.patch`. The saved patch must hold the `one.txt` change only and carry `From: Ada Author`, and the success message must name `git am`. On a detached checkout of the parent, `git am` of the file must give a commit by Ada Author with the same subject, touching `one.txt` only. The control is the History's previous Create Patch with the same commit: its patch held both files and no `From:` header. Reverse of a root commit, from its file's History: the saved patch equals `git diff --binary -R <empty tree> <hash> -- r.txt` (before: no file was written; rootsweep).

<a id="ut-shv-023"></a>
## UT-SHV-023 — Copy Diff and Save Patch… on a commit, for this file or the whole commit

**Where:** `tools/stash-patch.test.mjs:295` · **Covers:** REQ-SHV-023

The History menu lists, after Copy Revision Number, Copy Diff for This File, Copy Diff for Whole Commit, Save Patch for This File… and Save Patch for Whole Commit…. `historyMenuInvocation` gives the file's rows `[hash, file URI]` and the whole commit's `[hash, file URI, true]` (the file only names the repository); a message without `whole`, as a page from an older build sends, is the file's row. `isFromHistory` accepts `whole` only as a boolean and only for a row that has a whole-commit twin. The Log's Inspect group starts Copy Revision Number, Copy Diff, Save Patch…; both are one-commit rows and `invocationFor` gives them `[hash, undefined]`, no file, so the whole commit.

<a id="it-shv-027"></a>
## IT-SHV-027 — Copy Diff and Save Patch… on a commit, for this file or the whole commit

**Where:** `tests/integration/default/stash-fixes.test.ts:576` · **Covers:** REQ-SHV-023

A commit changes `one.txt` and `two.txt`; the clipboard holds a sentinel. Each of the four History rows is run with the arguments `historyMenuInvocation` gives it for `one.txt`, and the Log's Copy Diff and Save Patch… with those `invocationFor` gives. Copy Diff for This File must leave on the clipboard exactly `git format-patch -1 --stdout --binary <hash> -- one.txt` and say "Copied the diff of <short hash> (<n> lines); paste it into git am or git apply" in the status bar (what the item's tooltip said; red on 5da3a459); Copy Diff for Whole Commit and the Log's Copy Diff the same without the path (two `diff --git` headers). The Save Patch rows, answered Normal, must write the same texts. The control is the sentinel: there was no `gongjubao.copyCommitPatch`, so it stayed on the clipboard, and no History row covered the whole commit.

```mermaid
flowchart LR
  A["History row or Log row"] --> B["historyMenuInvocation / invocationFor"]
  B --> C["copyCommitPatch or saveCommitPatch"]
  C --> D["git format-patch -1 --stdout --binary"]
  D --> E["clipboard or .patch file"]
  E --> F["equals git's own output"]
```

<a id="ut-shv-021"></a>
## UT-SHV-021 — applying a patch, including one with an extra directory

**Where:** `tools/stash-patch.test.mjs:337` · **Covers:** REQ-SHV-021

Strip candidates start at 1 and include 2; `-p1` is omitted because it is git's default; `--check` writes nothing; rollback reverses the same patch (`apply -R -p2`).

`patchFiles` reads what git prints for each kind of file, with the old name from the reversed read; reads that do not fit together give no file. `includeArgs` gives `--include` each name as itself.

`patchFiles` has the output of git 2.56.1 and of 2.25.5, whose reversed read has another order: the result is the same. A name that has a newline and the words of another line, and a name that ends as another one, take no line that is not theirs. A renamed file with another mode and a submodule are named as such.

<a id="ut-shv-022"></a>
## UT-SHV-022 — a partial apply is reported, never hidden

**Where:** `tools/stash-patch.test.mjs:408` · **Covers:** REQ-SHV-022

The plan separates appliable from failing files; the failure report contains the verified wording and the failing file name; the offer text includes "would you like to rollback them?" and the action is "Rollback". Control: a plan with no failures reports none. How the dialogs use these strings (abort-or-skip first, the rollback question after) is checked by [IT-SHV-023](#it-shv-023).

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| IT-SHV-003 | REQ-SHV-003 | The Show Git Stash view listing message, branch, date and offering the five operations with a diff preview |
| IT-SHV-005 | REQ-SHV-005 | Drop confirmation naming stash and message |
| IT-SHV-006 | REQ-SHV-005 | Clear confirmation stating it cannot be undone |
| IT-SHV-020 (selection) | REQ-SHV-020 | Create Patch from a Changes-view selection through the command (file, clipboard and commit sources exist) |

<a id="ut-cmt-083"></a>
## UT-CMT-083 — stash from a row, and Stash All

**Where:** `tools/stash-rows.test.mjs:8` · **Covers:** REQ-CMT-083

`stashPathsArgs` puts the message before `--` and each path after it as `:(literal)<path>`, so `-rf` and `star*.txt` stay those files; `--include-untracked` when asked; no paths, no `--` (a whole repository). The results read *Stashed src/a.ts as stash@{0}.*, *Stashed 3 files from src as stash@{0}.*, *Stashed 1 file from app as stash@{0}.*, *Stashed the changes of 2 repositories, each as stash@{0}: app, lib.* and, for one, *Stashed the changes of app as stash@{0}.*; the default message is `main: stashed at 2026-11-02 09:05` in local time (`Stashed at …` detached); the untracked choice names `--include-untracked`.

<a id="it-cmt-083"></a>
## IT-CMT-083 — stash from a row, and Stash All

**Where:** `tests/integration/default/stash-rows.test.ts:16`, `tests/integration/multi-root/stash-all.test.ts:18` (multiRoot) · **Covers:** REQ-CMT-083

Asserted with `git stash list`, `git stash show` and `git status`, the prompts answered by stand-ins. Stash on the row of one of two changed files stashes that file alone (the other stays changed, the control), with the message typed, and says *Stashed README.md as stash@{0}.* Stash on `star*.txt` stashes that file and not `starX.txt`. Stash All with `--include-untracked` leaves a clean tree and the untracked file in the stash; without it the untracked file stays, and an empty message takes the auto message. In the multiRoot label, with two of the three repositories changed (the third clean, the control), Stash All stashes those two, each with the message, and gives the third no stash. Without `:(literal)` the `star*.txt` case fails, `starX.txt` stashed too.


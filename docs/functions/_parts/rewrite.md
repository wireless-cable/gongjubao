## History rewriting

**Requirements:** REQ-RWR-001, REQ-RWR-002, REQ-RWR-003, REQ-RWR-004, REQ-RWR-005, REQ-RWR-010, REQ-RWR-011, REQ-RWR-020, REQ-RWR-021, REQ-RWR-022, REQ-RWR-023, REQ-RWR-030, REQ-RWR-031, REQ-RWR-040, REQ-RWR-041, REQ-RWR-042, REQ-RWR-043, REQ-RWR-044, REQ-RWR-045, REQ-RWR-046, REQ-RWR-047, REQ-RWR-050, REQ-RWR-051, REQ-RWR-060, REQ-RWR-061, REQ-RWR-062, REQ-RWR-063, REQ-RWR-064

**Tests:** UT-RWR-001, UT-RWR-002, UT-RWR-003, UT-RWR-004, IT-RWR-004, UT-RWR-005, IT-RWR-005, UT-RWR-064, IT-RWR-064, UT-RWR-010, UT-RWR-011, UT-RWR-020, UT-RWR-021, UT-RWR-022, UT-RWR-023, UT-RWR-030, UT-RWR-031, UT-RWR-041, UT-RWR-042, UT-RWR-043, UT-RWR-044, UT-RWR-045, UT-RWR-046, UT-RWR-047, UT-RWR-050, UT-RWR-051, UT-RWR-060, UT-RWR-061, UT-RWR-062, UT-RWR-063, IT-RWR-001, IT-RWR-002, IT-RWR-020, IT-RWR-047, IT-RWR-050, IT-RWR-051, IT-RWR-060, IT-RWR-062, IT-RWR-063, E2E-RWR-040, IT-RWR-063

Commands that change commits already made: undo, drop, reset, reword, squash, fixup, interactive rebase, and splitting one commit by file. They all run through one safety layer (guard, recovery point, git itself), so the rules below apply to every one of them. Revert Commit belongs to the same family in the spec (REQ-RWR-001) but adds an inverse commit instead of rewriting, and lives with merge and cherry-pick (not documented here).

### How to reach it

The questions of these actions cover the Log when the action starts there. In each other case they are modal dialogs (REQ-NTF-021). With several repositories in the window, a question names its repository. When HEAD, the branch, its upstream or an operation changed while a question was open, the action does not start and says why.

Every action here is a row in the **Rewrite** group of the commit context menu in the Log (right-click a commit in the graph). The commands also appear in the Command Palette, which passes no commit: Undo Commit…, Edit Commit Message… and Interactively Rebase from Here… use the commit selected in the Log, or say "Select a commit in the Log first."; the others differ (see Edge cases). The only keybindings are on Edit Commit Message: `F2` and `Shift+F6`, active while the Log is focused with exactly one commit selected.

| Menu row (Log) | Needs | Notes |
|---|---|---|
| Reset Current Branch to Here… | one commit | no current-branch requirement |
| Undo Commit… | one commit, on the current branch | tip only |
| Edit Commit Message… | one commit, on the current branch | |
| Fixup… | one commit, not a merge | |
| Squash Into… | one commit, not a merge | |
| Drop Commits | any selection, on the current branch | |
| Squash Commits… | any selection, on the current branch | |
| Interactively Rebase from Here… | one commit, on the current branch | |

Extract Selected Changes to Separate Commit… and Drop Selected Changes are registered commands (palette titles) that take a commit and file paths. I found no menu that invokes them in the code I read (see the reviewer notes).

### The safety layer

Every rewriting action asks the same predicate, `mayRewrite` in `src/core/rewrite/guard.ts`, before it does anything. In order, the first failing rule is the one reported, except that a command asks it first as if the tree were clean: any other refusal (protected, pushed, not on the branch, a merge above, a merge commit) is said before **Stash and Continue** is offered, so nothing is stashed and put back only to be refused. Drop Commits asks that before its confirmation too (N5: a merge above the selection was refused only after the user had confirmed the drop):

| Rule | Refusal text | Applies to |
|---|---|---|
| A merge, rebase, cherry-pick or revert is in progress | `Cannot <action> during <operation>` | every rewriting action (a bisect does not block; read-only menu rows such as Copy Revision Number are never blocked) |
| Dirty working tree | `<action> needs a clean working tree.` with a question offering **Stash and Continue** (`git stash push --include-untracked -m "GongJuBao: set aside before <action>"`, put back when the action ends; when its rebase stops on a conflict, put back by the Continue or the Abort that ends it, as for the Rebase dialog: see below) | Drop, Undo, Squash, Fixup, Reset, Interactive Rebase. Not Reword. Never waived for `rebase.autoStash`: every rebase a rewrite runs is `--no-autostash` (13A, because git's autostash brings the changes back all unstaged, the replay of Edit Commit Message, Squash, Fixup, Squash Into, Extract and Drop Selected Changes) |
| Branch matches `gongjubao.protectedBranches` | `Cannot <action>: <branch> is protected` | every rewriting action; on a detached HEAD the branch reads "this branch" |
| Commit already on the upstream | `Cannot <action>: <hash> is already on the upstream, and rewriting it would force others to recover` | every rewriting action |
| Commit not on the current branch | `Commit <hash> is not in the current branch` | Drop, Undo, Reword, Squash, Interactive Rebase |
| Merge commit | `Commit <hash> has <n> parents` | Fixup |

Adding a branch to the protected list therefore disables all seven actions at once. The Log menu consults the same predicate and shows the reason as the row's disabled explanation. The menu never refuses for a dirty tree, because the offer to stash happens at the point of use.

Before running, each action records a **recovery point**: every local branch and the SHA it pointed at. After it finishes, if any branch moved, the completion notification carries a **Restore** button, valid for the session. Restore compare-and-swaps each moved ref back against where the action left it (`git update-ref <ref> <old> <left>`; all zeros when the action deleted it), so a branch that moved again since, by a commit or a new root, is refused with "Nothing was changed". The checked-out branch is restored only while HEAD is still on it, after a confirmation naming the commits that leave it, with the swap and then `git read-tree -m -u`, which keeps uncommitted changes or changes nothing. Files that already hold the restored commit's content as git would check it out (byte for byte, after filters; regular files at exactly their path) are staged first so the merge takes them as its own; if anything after the swap fails, those paths' previous index entries are put back with `update-index --index-info` (under git's own lock, so another program's staging is kept), the swap is undone and that is said; nothing is deleted. A swap refused for another reason than a moved ref (a lock) shows git's reason only. Rewording, squashing and partial changes detach with `checkout --no-overwrite-ignore`, so an ignored local file is never overwritten.

Git commands run with a cancellable progress notification. A failing command shows `<action> stopped: <last stderr line>` with a **Show Git Console** button.

```mermaid
flowchart TD
  A["Pick a Rewrite action"] --> B{"Guard allows?"}
  B -->|"no, dirty tree"| C["Offer Stash and Continue"]
  C -->|"stash ok"| D
  C -->|"cancel"| X["Stop, nothing changed"]
  B -->|"no, other reason"| R["Show refusal text"]
  B -->|"yes"| D["Action-specific prompts"]
  D --> E["Record recovery point"]
  E --> F["Run git"]
  F -->|"fails"| G["Warning with Show Git Console"]
  F -->|"ok"| H["Notification with Restore"]
  H -->|"Restore clicked"| I{"Ref still where we left it?"}
  I -->|"yes"| J["Branches back to old SHAs"]
  I -->|"no"| K["Refuse, change nothing"]
```

### Undo Commit, Drop Commits, Revert (the three are distinct)

| | Revert Commit | Undo Commit… | Drop Commits |
|---|---|---|---|
| Rewrites history | no, adds an inverse commit | yes | yes |
| Pushed or protected commits | always allowed | refused | refused |

**Undo Commit…** removes the tip commit and leaves its changes in the working tree, **unstaged** (`git reset --mixed <commit>^`; for a root commit the branch ref is deleted and the index reset). Contents on disk are unchanged. It applies to the **most recent commit only**. For any other commit, a protected branch or a pushed commit it shows a question explaining why and naming the alternatives (Drop Commits and Revert Commit for an older commit; Revert Commit for protected or pushed), with a **Revert Commit** button that runs Revert on that commit.

**Drop Commits** removes a selection from history (`git rebase --no-autostash --onto <oldest>^ <newest>`). The selection must be one **unbroken run of the branch's own commits**, read on its first-parent line (`git rev-list --first-parent --parents HEAD`; order of clicking is irrelevant); a gap, a commit not on the branch or one that came in through a merge gives a warning and nothing runs, and a merge in the selection is refused by name (`Drop Commits cannot remove the merge <hash>: that would also remove the commits it brought in.`). Before asking, `git rev-list <oldest>^..<newest>` must be exactly the selection, and the confirmation's count is that set. Until 2026-11-15 contiguity was read in date order, which interleaves the two sides of a merge: on `A - B - M(B) - C - D`, dropping C, M and S2 also removed B (the git-integrity check of grd). A run that includes the root commit is refused. Unless `gongjubao.confirmDropCommits` is turned off (default on), a question asks `Do you want to drop N commits from the <branch> branch?`, or in detached HEAD `The repository is in the detached HEAD state. Do you want to drop N commits?`. Completion: `Dropped N commits.` plus Restore.

### Reset

**Reset Current Branch to Here…** opens a quick pick titled `Reset <branch> to <hash>` with four modes, each showing its consequence:

| Mode | Consequence shown |
|---|---|
| Soft | Soft leaves index and working tree, just moves head pointer |
| Mixed | Mixed resets index but not working tree |
| Hard | Hard resets index and working tree. Changes in the working tree will be lost |
| Keep | Keep resets index and working tree, but refuses rather than discard uncommitted changes to affected files (the extension's own wording; the spec quotes none) |

Mixed, Hard and Keep pass the guard first (Soft is not guarded). Only **Hard** then asks again, naming what is lost, button **Reset Hard**. A change of a tracked file while this question is open stops the reset, and so does a change of a file that the commit writes over, also an ignored one. Another untracked file, such as a log that grows, does not. After the reset an information message names the target and the prior HEAD SHA with a **Restore previous HEAD** button, which moves the branch back the way Restore does (confirmation, compare-and-swap, `read-tree -m -u`). The prior SHA is read before the reset runs. Invoked without a commit (palette) it resets to `HEAD`.

```mermaid
flowchart TD
  A["Reset Current Branch to Here"] --> B["Pick mode: Soft, Mixed, Hard, Keep"]
  B -->|"Soft"| E
  B -->|"Mixed, Hard, Keep"| D{"Guard allows?"}
  D -->|"no"| R["Refusal"]
  D -->|"yes, Hard"| C["Modal: names what is lost"]
  D -->|"yes, other"| E
  C -->|"cancel"| X["Stop"]
  C -->|"Reset Hard"| E["Read prior HEAD with rev-parse --verify"]
  E --> F["git reset with mode"]
  F --> G["Notification names prior SHA"]
  G -->|"Restore previous HEAD"| H["update-ref, then read-tree -m -u"]
```

### Edit Commit Message

**Edit Commit Message…** (`F2` / `Shift+F6` with the keymap profile) edits the message of one commit on the current branch in an input box pre-filled with the current message. Nothing happens if the text is unchanged or the box is dismissed.

- HEAD: `git commit --amend`.
- Older commit: detach at the commit, amend, then `git rebase --onto HEAD <commit> <branch>`. Other commits keep their trees. If a step fails, `rebase --abort` and `checkout --force <branch>` run to put HEAD back on the branch.
- The message goes to git on stdin, not in argv.
- Refused: protected branch (`Cannot edit selected commit(s): commit <hash> was pushed to protected branch '<branch>'`), and an older commit while HEAD is detached.
- The root commit first asks `Are you sure you want to edit the initial commit?` (button **Edit**).
- Completion notification offers **Undo** (re-rewords with the previous message) and **Edit again**; the new commit is located by its position from the branch tip.

### Squash, Fixup, Squash Into

All three validate the selection first and name the failing commit: `Commit <hash> is not in the current branch`, `Commit <hash> has <n> parents`, or `Could not find HEAD branch in repository which contains selected commit(s)` on a detached HEAD. They require an unbroken run of the branch's own first-parent commits, as Drop Commits does (two commits that came in through a merge are refused even when the log shows them side by side). Mechanism: detach at the newest, `reset --soft` to the oldest's parent, one commit with the chosen message, then `rebase --onto` back onto the branch. A run that starts at the root commit (which has no parent) starts instead with `git checkout --no-overwrite-ignore --orphan gongjubao-squash-<hash>` at the newest, so the one commit becomes the new root, and that branch is deleted at the end, as for a partial change of a root (below); until 2026-11-02 such a run was refused.

| Command | Message |
|---|---|
| Squash Commits… | input box `Edit message for squashed commit`, pre-filled with all messages joined by blank lines |
| Fixup… | the oldest selected commit's message alone, no prompt |
| Squash Into… | oldest message first, then the others, editable |

Completion: `<Title>: N commits became one.` plus Restore.

### Interactively Rebase from Here…

Lists every commit above the chosen one in an editor panel titled `Rebasing Commits — <hash>`, with columns Action, Hash, Subject. From a root commit, which has no `<hash>^` to rebase onto, it runs `git rebase -i --no-autostash --root`, and the root is listed too (`--no-autostash` always: a dirty tree is offered Stash and Continue instead, 13A). First, git is asked for its own todo (so `update-ref` rows appear when git inserts them, per `rebase.updateRefs`); the extension never passes `--update-refs` itself. If git reports `noop` or no rows, a modal (`Git Rebase`) explains that the branch would be reset to the base branch and asks to **Continue**.

| In the panel | Effect |
|---|---|
| Action dropdown per row | Pick (default), Reword, Edit, Squash, Fixup, Drop. Update Ref rows are read-only labels |
| Choose Reword | input box for the new message; dismissing it falls the row back to Pick (after a `Cancel Reword` / `Keep Editing` question over the editor if text was typed, now or earlier; Keep Editing shows that text again) |
| Drag a row, or Alt+Up / Alt+Down on a focused row | reorder; the row order is the todo order, and `update-ref` rows move with it |
| View Git Commands | opens the exact todo that will be written, read-only, beside the editor |
| Reset | every commit row back to Pick, original order, reworded messages cleared |
| Start Rebasing | runs `git rebase -i` with `GIT_SEQUENCE_EDITOR` and `GIT_EDITOR` pointed at a bundled helper that writes the computed todo and supplies the reworded messages |
| Esc or closing the tab | if the plan is edited, `Discard changes and cancel rebase?` with **Discard** / **Continue Rebasing**. Esc asks over the editor, a closed tab in a modal. Continue Rebasing has the focus and is the answer of Esc: the plan stays as it was, and a closed tab opens again with it. An unedited plan closes silently |

The todo is built by one function used for both the view and the run; an action that is not one of the seven is rejected (so `exec` can never be injected). Completion: `Interactive rebase finished.` plus Restore. The editor holds one plan: a second Interactive Rebase shows the open one.

```mermaid
flowchart TD
  A["Interactively Rebase from Here"] --> B{"Guard allows?"}
  B -->|"no"| R["Refusal or stash offer"]
  B -->|"yes"| C["Ask git for its todo, abandon that rebase"]
  C --> D{"noop?"}
  D -->|"yes"| E["Modal: branch will be reset to base"]
  E -->|"cancel"| X["Stop"]
  E -->|"Continue"| F
  D -->|"no"| F["Rebasing Commits panel"]
  F -->|"edit, reorder, Reword, Reset, View"| F
  F -->|"close with edits"| G["Discard changes and cancel rebase?"]
  G -->|"Continue Rebasing"| F
  G -->|"Discard"| X
  F -->|"Start Rebasing"| H["Record recovery point"]
  H --> I["git rebase -i with helper editors"]
  I --> J["Notification with Restore"]
```

### Extract Selected Changes, Drop Selected Changes

Both take one commit and a set of its files, on a named branch (refused on detached HEAD), and pass the guard as a Reword.

- **Extract Selected Changes to Separate Commit…**: the selected files become a new commit placed right after the original (the original keeps the rest). An input box proposes a message that names the files. Refused when nothing is selected or when every changed file is selected.
- **Drop Selected Changes**: asks `Remove N file's changes from <hash>? This rewrites the commit.` (button **Drop Selected Changes**; N counts the files the commit changed under a selected path too, and those are named: `… Besides the selected files, this removes the commit's changes to <them>, under a selected path.`, and in the result, `N removed from <hash> (<them>, under a selected path).`), then those files' changes leave the commit. The commit's files are read with their status (`git diff-tree --root --name-status --no-renames -r -z`): the selected files it modified or deleted are restored with `git checkout -- <them>`, the ones it added are removed with `git clean -f -- <them>`, each command given only its own files, and a failure of either stops the plan before the replay. Same refusals as Extract. Earlier, one `checkout` of every selected file, allowed to fail, failed as a whole on an added file (`pathspec … did not match`), so a modified file of the same selection kept the commit's change, unstaged, into the replay: with `rebase.autoStash` off the replay refused and HEAD stayed detached, on it finished `2 removed` with the dropped change back in the working tree. **Refused before anything runs when an untracked or ignored file of yours is where it would write**: `checkout -- <path>` wrote the parent's version over an untracked or ignored file or directory at a path the commit deleted (also inside a directory that replaced a file or a symlink, and over a file where the checkout needs a directory), and the action said *finished*; no commit, stash or blob kept it. Now, before Stash and Continue or the confirmation, `git ls-files --others --directory -z -- <the selection's paths>` and the same of the directories the restored files need list what is in the way, and *Drop Selected Changes was not started: untracked or ignored files that no commit keeps are where it would write or remove the commit's files: <the first five>. Move them out of the way first.* names them. A path whose checkout is a repository of its own (a file the commit replaced by a submodule, which `ls-files` does not look into) is refused with *… <path> is the checkout of a repository of its own (a submodule), and it would write the commit's files over it. Move it out of the way first.*; a submodule whose pointer the commit only moved (a gitlink in the commit and in its parent) is put back as a pointer and not refused, while a submodule the commit replaced by a file, which a later commit made a submodule again, is refused. A directory in the way is named with its `/`; an empty one is not in the way (`--no-empty-directory`: the checkout replaces it, and there is nothing to lose). Extract Selected Changes is refused the same way for its selection's untracked files, where its `add -- <paths>` committed them; it writes no file, and `add` of a directory leaves the ignored files in it, so an ignored file is not in its way (`--exclude-standard`). **Refused before anything runs when a selected file hides its local edit from git** : a file flagged `--assume-unchanged`, or `--skip-worktree` (which a sparse checkout sets on every path outside its cone), with a local edit was overwritten by Drop Selected Changes on every git (assume-unchanged) and on git 2.25 to 2.29 (skip-worktree), which said *finished*, and Extract committed the edit. `git ls-files -v -z -- <the paths>` is read first, and a lower-case tag or `S` refuses with *<action> was not started: git does not show local changes to <files> (marked assume-unchanged or skip-worktree, or outside the sparse checkout), and it would write over them or commit them. Clear the flag first (git update-index --no-assume-unchanged or --no-skip-worktree), or widen the sparse checkout.* All of these refusals are checked again right before the first step, after the confirmation, the message box and the review page (item 3), so a file made at the path meanwhile is refused too. A selected path also takes the files the commit changed under it, which its `reset -- <path>` resets anyway: selecting only the file of a commit that replaced a directory by a file or a symlink drops the directory's deletion with it, and finishes (NB-a; dms refused it with *cannot rebase: You have unstaged changes*). A step that fails between the pivot and the replay (a `clean` that cannot remove the added file from a read-only directory) no longer leaves HEAD detached at the commit's parent: when the checkout of the branch refuses over the half-rewritten tree, the plan puts the commit back and checks the branch out again, so you are back on it with nothing changed and the step's own error said. Putting it back writes only the plan's own paths : `git reset --no-quiet <commit> --` (mixed; `--no-quiet` so git 2.25 to 2.29 refresh the index), then `git clean -f -q -- <the selected paths the commit has no file at>` and `git checkout --no-recurse-submodules <commit> -- <the others>` (with `submodule.recurse` on, the checkout moved a submodule's HEAD and dropped an edit inside it), each step's exit read and the first failure stopping it; it used `reset --hard <commit>`, which wrote over every tracked file that differed from the commit, a file you saved while a slow pre-commit hook ran, a hook's own edit, an `--assume-unchanged` file's edit, and no object kept them. Before it runs: when the index outside the selected paths differs from the commit (`git diff --cached --name-only`), none of it runs; when a file outside them differs (`git diff --name-only`, submodules left out), an untracked or ignored file is at or under a selected path and is not one of them (`git ls-files --others`), or a selected path is on disk neither as the commit nor as its parent has it (`cat-file --filters`, byte for byte, and the executable bit), only the mixed reset runs, which writes no file, and it stops there: *<action> stopped, and HEAD is still detached at <hash>: could not check <branch> out again (<git's reason>), and putting <hash>'s files back would write over what changed while it ran: <files>. Nothing was discarded; <branch> is where it was, and your files are as the stop left them, now unstaged. The selected files now hold the version before <hash>, as far as the drop got, so committing everything here would commit the drop. To go back, click the commit in the status bar and choose <branch>, once your files are as you want them.* A step of it that fails stops it there, nothing after it runs, and the message names it: *… and putting <hash> back stopped at git <step> (<git's reason>). <branch> is where it was, and nothing outside the selected files was written. The selected files the restore did not reach still hold the version before <hash>, so committing everything here would commit that part of the drop. …* On a root commit the plan works on a temporary branch, not a detached HEAD, and the stop says *HEAD is on the temporary branch gongjubao-partial-<hash>* and that the branch *can be deleted* after going back (review 4, ORPH1). A file where the commit has a directory or a submodule is checked against the parent's file, so a file the commit replaced by a directory or a submodule, dropped, is put back and the plan goes back to the branch (review 4, FTD0: it stopped at the commit naming the file). A directory the plan put back counts as the parent's only when nothing else is in it, and a submodule's directory only while it is empty (review 3: a file saved in a directory that the commit replaced by a file or a symlink, or in the directory of a submodule it replaced by a file or deleted, was removed by the restore's checkout or `clean`). Extract writes no file, so its restore is the mixed reset alone, run whatever the working tree holds: a file saved while its hook ran goes back to the branch with it, uncommitted.

Both show `<Title>: ...` with Restore on completion.

On a **root commit** both work too: the commit's files are listed with `git diff-tree --root` (without it a root lists none, and the command said every file was selected), and since a root has no `<commit>^` to reset to, the plan starts with `git checkout --no-overwrite-ignore --orphan gongjubao-partial-<hash>` at the commit (HEAD unborn, the root's index) and ends by deleting that branch; the kept part stays the root. A failure goes back to the branch and deletes the orphan branch. The name is the first such branch name not taken.

### Edge cases a user hits

- From the Command Palette, Undo Commit…, Edit Commit Message… and Interactively Rebase from Here… act on the commit selected in the Log, and when none is selected show `Select a commit in the Log first.` and run nothing. Extract Selected Changes… and Drop Selected Changes need a commit and its files, which only a menu supplies; without both they show `Select files in a commit's changed files in the Log, then run this from their menu.` Drop Commits does nothing with an empty selection; Squash, Fixup and Squash Into show the empty-selection refusal; Reset Current Branch to Here… resets to HEAD.
- Drop Commits, Squash and Fixup cannot take a gapped selection; dropping commits one at a time would be wrong because each rebase renames the next hash.
- A pushed commit is refused even when its branch is not on the protected list.
- Interactive Rebase (and the Rebase dialog's *Edit commits*), Squash Commits, Fixup… and Squash Into are refused before any git runs when git's comment marker (`core.commentChar`, or `core.commentString` from git 2.45) is how a todo row would begin, `f` for `fixup` or `fixup ` and `pick 1` for rows starting with them, and the editor tests every row it writes: git would read that row as a comment and drop its commit (REQ-GIT-054).
- A dirty tree is not refused outright: you are offered **Stash and Continue**. `rebase.autoStash` does not change that: every rebase a rewrite runs is `--no-autostash`, so what was staged comes back staged (13A), and a tree left dirty before a replay (a pre-commit hook that rewrites a tracked file at the rewrite's own commit) is refused by git before anything is replayed, whatever the config (with `rebase.autoStash` the replay would otherwise finish with a conflict `UU` and a stray `autostash` entry). The plan's recovery then puts the branch back; when git cannot check it out over the hook's change, `<action> stopped, and HEAD is still detached: …` says so. When the recovery's `rebase --abort` failed too (an untracked file a hook made is in the replay's way and in the abort's), the replay is still in progress, and the warning says `<action> stopped, and its rebase is still in progress: git could not abort it, so HEAD is still detached and <branch> is where it was. Nothing was discarded. Continue or Abort the rebase from the header in Changes.`. The stash is named `GongJuBao: set aside before <action>` and, once the action is over, popped by its commit (`--index`): `Restored your changes to <files>.` (the first five names, then `and <n> more`). The names are read from the entry's own commits (`git diff-tree` of its base against the entry and against its index commit, and of its untracked commit when it has one), since `stash show --include-untracked` does not exist on git 2.25 to 2.29, where the message said `Restored your changes to.` (ast173's NB2). An entry made on a branch is not popped while HEAD is not on that branch (a rewrite that stopped with HEAD still detached): `<action> stopped with HEAD detached, so your changes set aside before it were not put back: they are in the stash <sha>. Check <branch> out again, then restore them from that stash.` with **Show Stash** and **Copy Restore Command**, rather than popping onto the detached commit. The sentence names the state there is: with HEAD on another branch it says `stopped with HEAD on <other>`; when the branch it started on no longer exists (a hook renamed or deleted it) `<action> stopped with HEAD detached, and the branch <branch> it started on no longer exists (renamed or deleted), … Check out the branch they belong on, then restore them from that stash.`; an action started on a detached HEAD that ended on a branch says `<action> started with HEAD detached and ended with HEAD on <branch>, … Check out the commit they were made on, then restore them from that stash.` When the action stopped part-way (a rebase stopped for a conflict or an edit) or the pop could not finish, it is kept and a warning says so: `Your changes were set aside before <action> and could not be put back: they are in the stash <sha>.` with **Show Stash**, and **Copy Restore Command** (`git -C <root> stash apply --index <sha>`, by the entry's commit; dropping it afterwards is left to the user) only when nothing of it was applied yet. Drop, Interactive Rebase and Modify Commit are rebases, and git's rebase leaves submodules out of its clean-tree check, so their dirty probe does too (`status --porcelain=v2 --ignore-submodules=none`, judged by `rebaseDirt`): a submodule's own change or its moved, unstaged pointer is not offered Stash and Continue, the action runs and leaves it, and Modify's Amend leaves it too (git commits and replays over it, review 3), as it leaves a submodule whose directory was removed (` D`, which commit and replay leave as it is; ast173's NB1, it was refused). Amend does not offer to set aside an untracked repository (`?? sub/`: a submodule a later commit adds, when the modified commit is older than it), which a stash leaves where it is: it asked, then made an empty entry. A staged submodule pointer, a staged removal of one, or a submodule replaced by a file is refused before anything starts: `<action> was not started: <paths> is a submodule whose pointer is staged or which a file replaced. A rebase would stop on it, and a stash cannot set it aside. Commit or unstage the submodule pointer first.` (review 3). With `submodule.recurse` on (`git config --bool --get submodule.recurse`), a submodule's own change counts as dirty (N1: git 2.25-2.29 delete it when the rebase goes back before the submodule was added). Stash and Continue is offered once per action, and not while an entry is already set aside: when git makes no entry (only a submodule's own changes are dirty, for the actions that are not a rebase) it says `Stash and Continue set nothing aside: git made no stash entry, as for changes inside a submodule. <action> was not started.`, and a tree still dirty after the entry is refused with the usual sentence, the entry put back at the end.
- Restore only covers local branches (`refs/heads`) and only for the session; it refuses rather than overwrite a branch that moved afterwards.
- Reset's guard (REQ-RWR-060, "Reset (non-soft)") does not apply to Soft: a Soft reset only moves HEAD and keeps every change staged, so it is not refused on a protected branch, a pushed commit or a dirty tree. Mixed, Hard and Keep are guarded, and the guard runs before Hard's confirmation, so a refused Hard reset never asks to confirm.

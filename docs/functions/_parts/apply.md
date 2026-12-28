## Merge, rebase, cherry-pick and revert

**Requirements:** REQ-APL-001, REQ-APL-002, REQ-APL-003, REQ-APL-010, REQ-APL-011, REQ-APL-012, REQ-APL-013, REQ-APL-020, REQ-APL-021, REQ-APL-022, REQ-APL-023, REQ-APL-024, REQ-APL-030, REQ-APL-031, REQ-APL-032, REQ-APL-033, REQ-APL-040, REQ-APL-041

**Tests:** UT-APL-001, IT-APL-001, UT-APL-002, UT-APL-010, UT-APL-040, UT-APL-041, IT-APL-010, IT-APL-041, UT-APL-011, UT-APL-020, UT-APL-021, IT-APL-021, IT-APL-022, UT-APL-030, UT-APL-031, IT-APL-002, IT-APL-012, IT-APL-024

The ways to bring somebody else's work into the current branch without rewriting history: merge, an ordinary rebase onto a new base, cherry-pick, and revert. All four run through one class (`ApplyOperations`, `src/apply/apply.ts`) over pure argv builders in `src/core/apply/`. Each runs as a cancellable notification progress. After it ends the repository is rescanned. If git exits non-zero (typically a conflict) a warning "<what> stopped: <last stderr line>" appears with a **Show Git Console** button. Cancelling is silent.

Continue, skip and abort are not implemented here. The in-progress indicator owns them (labels Continue Rebase, Skip Commit, Abort Rebase, Abort Merge, Continue Cherry-Pick, Skip Commit (a cherry-pick too, since set197), Abort Cherry-Pick, Abort Revert); see the Repositories section. Only the indicator's argv and labels are asserted from this area's tests.

### Merge

Reached by **Merge…** (palette; right-click or title bar of the Repositories view; Git menu of the Explorer), or **Merge into Current** on a branch row or chip in the Log and the branch popup (the branch name is passed in).

1. The repository is resolved (the named one, otherwise the user picks).
2. The branch is asked for in an input box unless it was passed in.
3. `git merge-base --is-ancestor <branch> HEAD` is run. If it exits 0 the user is told "Branch '<name>' is already merged" and nothing else happens.
4. A multi-select quick pick titled "Add Merge Options" lists the seven options, labelled by effect, not by flag.
5. Contradicting options (`--no-ff`, `--ff-only`, `--squash` against each other) are refused with an error naming the pair.
6. If the message option is chosen, an input box asks for the commit message. A blank message drops `-m` entirely.
7. `git merge <flags> --end-of-options <branch>` runs.

| Label shown | Flag |
|---|---|
| Create a merge commit even if it can be fast-forwarded | `--no-ff` |
| Merge only if it can be fast-forwarded | `--ff-only` |
| Create a single commit for all merged changes | `--squash` |
| Specify a message for the merge commit | `-m` |
| Do not commit the merge result | `--no-commit` |
| Bypass the pre-merge and commit message hooks | `--no-verify` |
| Allow merging histories that do not share a common ancestor. | `--allow-unrelated-histories` |

```mermaid
flowchart TD
  A["Merge or Merge into Current"] --> B["Resolve repository and branch"]
  B --> C{"Branch already an ancestor of HEAD?"}
  C -->|"yes"| D["Info: Branch is already merged"]
  C -->|"no"| E["Pick merge options"]
  E --> F{"Contradicting options?"}
  F -->|"yes"| G["Error naming the pair"]
  F -->|"no"| H{"Message option chosen?"}
  H -->|"yes"| I["Ask for the message"]
  H -->|"no"| J["git merge"]
  I --> J
  J --> K{"Exit code"}
  K -->|"0"| L["Rescan"]
  K -->|"conflict"| M["Warning with Show Git Console, indicator offers Abort Merge"]
```

### Rebase

Reached by **Rebase…** (same places as Merge) or **Rebase Current onto Selected** from a branch row, chip or popup.

1. The new base is asked for in an input box unless passed in. It is pre-filled with the remote default branch, what `origin/HEAD` points to (`git symbolic-ref --quiet --short refs/remotes/origin/HEAD`, for example `origin/main`), never the local branch of that name; without one, with the upstream of the current branch; without that, empty (REQ-APL-040).
2. If the commits are already pushed and the branch is protected, a question explains that rebasing would duplicate commits, with **Rebase Anyway**. Anything else cancels. The question covers the Branches view or the Log when the action starts there, and is a modal dialog in each other case (REQ-NTF-021). The same applies to **Stash and Continue**. When HEAD, the branch, its upstream or an operation changed while a question was open, the rebase does not start. With several repositories, it stops at the one that changed and names those that are done.
3. A multi-select quick pick "Add Rebase Options" lists eight options, each sentence with the git option it passes as the row's grey description (`--interactive`, `--onto <new base>`, `<branch>` for the switch-branch control; REQ-APL-041, `-m <message>` for the message). The rebase always adds `--no-autostash`, whatever `rebase.autoStash` says, and the hint names it: *Select none for the ordinary behaviour; it runs with --no-autostash, and uncommitted changes are offered Stash and Continue* (16A).
4. When **Specify a new base** or **Select another branch to rebase** is picked, its value is asked for next (see below the table).
5. Choosing the interactive option together with **Recreate commits topology** is refused with an error: the rebase editor cannot show the `label`, `reset` and `merge` rows `--rebase-merges` adds, and the plan written back would drop them.
6. With the interactive option (before that it was dropped with a message that the editor was not built), each repository in turn opens the rebase editor of **Interactive Rebase from Here** (see the Rewriting section) on the todo git proposes for this argv, titled with the new base. Closing the editor rebases nothing in that repository and names the ones not started.
7. While a merge, a rebase, a cherry-pick or a revert is open in any of the repositories, the command is refused at its start (*Cannot Rebase during merge*), because the changes can be its resolution; the same check runs again before each stash. With uncommitted changes in any of the repositories (tracked files, submodules left out as git's rebase leaves them), a modal *Rebase needs a clean working tree.* offers **Stash and Continue**; anything else rebases nothing. Each dirty repository is stashed just before its own rebase (`git stash push --include-untracked -m "GongJuBao: set aside before Rebase"`), and once that rebase is over the entry is popped by its commit with `--index`, so what was staged comes back staged (`Restored your changes to <files>.`). A rebase that stopped (a conflict, an `edit`) keeps the entry until it ends: `Your changes were set aside before Rebase, which stopped before its end: they are in the stash <sha>. They are put back when Continue finishes the rebase or Abort undoes it; if it ends another way, Copy Restore Command gives the command that restores them.` The entry is remembered by its commit, for that repository and that rebase, in the store that Continue's own Stash and Continue uses ([Conflict resolution](#conflict-resolution)), so more stops and a window reload do not lose it. The Continue that ends the rebase pops it with `--index` and says `Restored your changes to <files>.` With several repositories, each entry goes back when the rebase of its own repository ends. An **Abort** (Show Operation Actions, also with the roll-back of several repositories) puts it back in the same way; when HEAD is not at the commit the entry was made on, or another operation such as a bisect is in progress, the entry stays and is named. A Skip that ends the rebase puts nothing back and names the entry. A rebase ended in a terminal puts nothing back and says nothing. A pop that could not finish keeps the entry and says so, as the rewrite actions do (`Your changes were set aside before Rebase and could not be put back: they are in the stash <sha>.`). When git makes no entry all the same it says `Stash and Continue set nothing aside: … Rebase was not started.` A submodule's own change or its moved, unstaged pointer is not offered Stash and Continue: the rebase runs and leaves it. A **staged** submodule pointer (or a staged removal) and a submodule replaced by a file pass git's own check and then stop the rebase at its first pick, and a stash makes no entry for a staged pointer, so they are refused before any repository starts: `Rebase was not started: <paths> is a submodule whose pointer is staged or which a file replaced. A rebase would stop on it, and a stash cannot set it aside. Commit or unstage the submodule pointer first.`. With `submodule.recurse` on, a submodule's own change counts as dirty too (git 2.25-2.29 delete it when the rebase goes back before the submodule's addition); what the entry could not hold is asked again after Stash and Continue, *Rebase needs a clean working tree.*, and nothing starts, the entry put back. A pop that stops at an untracked file of the entry already here is said as the stash list and Update Project say it (REQ-SYN-022).
8. `git rebase --no-autostash <flags> [--onto <new base>] --end-of-options <base> [<branch>]` runs; with the interactive option it runs the plan from the editor.

| Label shown | Flag |
|---|---|
| Specify a new base for the rebased commits | `--onto <new base>`, asked for |
| Edit commits before rebasing | `--interactive` |
| Auto-update branches pointing to rebased commits | `--update-refs` (git 2.38 or later: on an older git the row says so underneath, and picking it leaves it out with that reason) |
| Recreate commits topology | `--rebase-merges` |
| Select another branch to rebase | `<branch>`, chosen from the local branches |
| Do not remove empty commits during rebase | `--keep-empty` |
| Rebase all commits in the branch | `--root` |
| Auto-squash commits marked for fixup or squash | `--autosquash` |

**Specify a new base** asks for it in an input box, proposed as the base itself is (REQ-APL-040), and runs `git rebase --onto <new base> --end-of-options <base>`: the commits after the base go onto the new base. **Select another branch to rebase** offers the local branches and adds the one chosen after the base (git checks it out first). Esc on either asks nothing more and rebases nothing (before 2026-11-02 both did nothing when picked). With `branchOperationsOnAllRoots` on, a rebase runs in each repository in turn and stops at the first that stops. **Abort** on that repository (operation actions) then asks `Abort rebase in <stopped> only or also rollback rebase in <others>?` (one other: `Do you want to rollback the successful rebase in <other>?`) with **Abort Only** and **Abort and Rollback**. Rollback runs `git reset --keep <pre-rebase commit>` in each, which refuses rather than overwriting uncommitted work; a repository whose branch moved since is left alone and named. The question is asked only when the rebase in progress is the one that stopped (its `ORIG_HEAD` is the commit recorded when it started).

```mermaid
flowchart TD
  A["Rebase or Rebase Current onto Selected"] --> B["Resolve repository and new base"]
  B --> C{"Pushed commits on a protected branch?"}
  C -->|"yes"| D{"Rebase Anyway?"}
  D -->|"no"| X["Stop"]
  D -->|"yes"| E["Pick rebase options"]
  C -->|"no"| E
  E --> S{"Uncommitted changes? Stash and Continue?"}
  S -->|"declined"| X
  S -->|"clean, or stashed"| F{"Interactive chosen?"}
  F -->|"with Recreate commits topology"| X2["Error: the editor cannot show merge rows"]
  F -->|"yes"| G{"Rebase editor: Start Rebasing?"}
  G -->|"closed"| P
  G -->|"yes"| H["git rebase --no-autostash, running the plan"]
  F -->|"no"| H
  H --> I{"Exit code"}
  I -->|"0"| P["Stash popped with --index, or kept and named while a rebase is in progress"]
  I -->|"conflict"| K["Warning, indicator offers Continue Rebase, Skip Commit, Abort Rebase"]
  K --> P
```

### Cherry-pick

**Cherry-Pick** (`gongjubao.cherryPick`) is hidden from the Command Palette (`when: false`) and takes commit hashes as arguments. It is offered in the Log's commit context menu, in its own **Apply** group between Inspect and Browse, for any number of selected commits (before that nothing invoked it). With several commits selected the menu hands the command the whole selection, the clicked commit first, and step 1 puts them in order. It is not subject to the rewrite guard, so unlike Drop it stays enabled during a paused operation or on a protected branch.

1. The selection is resolved to full hashes (`git rev-list --no-walk=sorted --reverse`), then ordered oldest-first by ancestry: `git merge-base --octopus` finds the selection's common ancestor and `git rev-list --topo-order --reverse <selection> --not <ancestor>^@` walks down to it, keeping only the selected commits. Until 2026-10-09 the date sort was the order, and commits made in the same second — which a rebase produces — were picked newest first; IT-NTF-011 found it.
2. The "cherry picked from commit" trailer (`-x`) follows the setting `gongjubao.cherryPick.addSuffix`: `protectedBranches` (the default), `always` or `never`. A boolean saved by an earlier version still works (`true` is `always`, `false` is `never`). With `protectedBranches` the command runs `git for-each-ref --format=%(refname:short) --contains <commit> … refs/remotes` (a repeated `--contains` means any of the picked commits), drops each result's remote prefix and ignores `<remote>/HEAD`, and adds `-x` when any remaining branch name matches `gongjubao.protectedBranches`. So the line is added for a commit already pushed to a protected branch of a remote, as in the reference implementation, and left out for a commit that is only local. Until 2026-10-08 the setting was a boolean defaulting to `true`, which put the line on every pick, and the condition it was meant to have looked at the branch being picked onto; IT-APL-021 covers the new behaviour.
3. A pick whose changes the branch already has is left out (`--empty=drop`) on git 2.45 and later dropped the `cherryPick.onEmpty` setting (IT-APL-022). Below 2.45 git refuses `--empty=drop` (a usage error, nothing applied; measured on 2.25 to 2.44), so it is left off: git stops on such a pick and the in-progress indicator offers **Skip Commit** (`git cherry-pick --skip`, which goes on with the rest; measured on 2.25 and 2.44) beside Continue and Abort. A commit that was empty to begin with stops the pick at every version, with the same choices.
4. One `git cherry-pick` runs with all commits; the progress notification counts "Cherry-Picking '<subject>' (n/N)" as each lands, and a cancel says how many are still applied. Git stops at the first conflict.

One file's part of a commit is applied with **Apply This File's Changes** in the Log's changed-files menu (REQ-APL-024; see the Log section).

```mermaid
flowchart TD
  M["Log commit menu, Apply group"] --> A["Cherry-Pick with the selected hashes"]
  A --> B["Order oldest-first by ancestry"]
  B --> C["Read addSuffix and, for protectedBranches, the remote branches holding the commits"]
  C --> D["git cherry-pick, one run for all commits"]
  D --> E{"Conflict?"}
  E -->|"no"| F["Rescan"]
  E -->|"yes"| G["Warning, indicator offers Continue Cherry-Pick, Skip Commit, Abort Cherry-Pick"]
```

### Revert

**Revert Commit** (`gongjubao.revertCommit`) is hidden from the palette and takes hashes. It is offered in the Log commit menu (Rewrite group, any selection size, with several commits selected it receives all of them, the clicked one first), in the file history commit menu, and as the "Revert Commit" button in the warning shown when a history-rewriting action is refused (for example on a protected branch).

- Revert makes an inverse commit and leaves the original in history, so it never checks `protectedBranches` and works on pushed commits and protected branches.
- Several commits are reverted in one `git revert` run.
- For a single merge commit, a quick pick "Which side of the merge should be kept?" names both parents (short hash and subject) and sets `-m 1` or `-m 2`. The first is described as "the branch the merge was made on", the second as "the branch that was merged in". Cancelling stops without reverting.
- With a multi-select, the merge check is skipped. A merge in a multi-selection reaches git without `-m` and git's own error is shown (inferred from the code: the check is under `commits.length === 1`).
- `git revert --no-commit` is supported by the argv builder, but the command never sets it.
- One file's part of a commit is reverted with **Revert This File's Changes** in the Log's changed-files menu (REQ-APL-033, REQ-LOG-112).

```mermaid
flowchart TD
  A["Revert Commit with hashes"] --> B{"Exactly one commit?"}
  B -->|"no"| E["git revert all"]
  B -->|"yes"| C{"Merge commit?"}
  C -->|"no"| E
  C -->|"yes"| D["Pick mainline parent"]
  D -->|"cancelled"| X["Stop"]
  D -->|"parent 1 or 2"| F["git revert -m N"]
  E --> G{"Conflict?"}
  F --> G
  G -->|"no"| H["Inverse commit, original stays"]
  G -->|"yes"| I["Warning, indicator offers Abort Revert"]
```

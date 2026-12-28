## Fetch, pull, push and Update Project

**Requirements:** REQ-SYN-001, REQ-SYN-002, REQ-SYN-003, REQ-SYN-010, REQ-SYN-011, REQ-SYN-012, REQ-SYN-013, REQ-SYN-014, REQ-SYN-020, REQ-SYN-021, REQ-SYN-022, REQ-SYN-023, REQ-SYN-030, REQ-SYN-031, REQ-SYN-032, REQ-SYN-033, REQ-SYN-034, REQ-SYN-035, REQ-SYN-036, REQ-SYN-037, REQ-SYN-038, REQ-SYN-039, REQ-SYN-040, REQ-SYN-041, REQ-SYN-042, REQ-SYN-043, REQ-SYN-044

**Tests:** IT-SYN-001, UT-SYN-001, IT-SYN-002, IT-SYN-040, UT-SYN-002, UT-SYN-003, UT-SYN-010, IT-SYN-011, UT-SYN-011, UT-SYN-012, IT-SYN-012, UT-SYN-013, IT-SYN-013, UT-SYN-014, IT-SYN-014, UT-SYN-042, IT-SYN-045, IT-SYN-020, UT-SYN-021, UT-SYN-022, UT-SYN-023, IT-SYN-030, UT-SYN-030, IT-SYN-032, UT-SYN-031, UT-SYN-033, UT-SYN-034, IT-SYN-035, UT-SYN-036, UT-SYN-037, IT-SYN-039, UT-SYN-038, IT-SYN-043, UT-SYN-039, IT-SYN-044, UT-SYN-040, UT-SYN-041, IT-SYN-041, IT-SYN-022, IT-SYN-046

Everything that talks to a remote: getting new commits (Fetch, Pull…, Update Project), sending yours (Push…, Force Push…, Push All up to Here…, Add Commits to Remote Branch…, Push Tag) and the settings that steer them. Every network operation runs as a cancellable progress notification, writes its git command to the Git console, and relies on git's own credential helper. The extension never stores or asks for a password and sets `GIT_TERMINAL_PROMPT=0` on every git call, so a missing credential fails with an error instead of hanging.

### Where to find it

| Action | Where |
|---|---|
| Update Project | Command Palette, Update Project button at the left of the Repositories view title bar, right-click a repository row |
| Fetch | Command Palette, Fetch button in the Repositories view title bar, right-click a repository row, Explorer Git submenu |
| Fetch All Remotes | Command Palette, Repositories view title bar overflow menu |
| Pull… | Command Palette, Repositories view title bar, right-click a repository row, Explorer Git submenu, ref chips (as *Pull into Current Using Merge*, which runs plain `git pull --no-rebase`) |
| Pull All Repositories | with two or more repositories: Command Palette, Repositories view title bar overflow menu, **All Repositories** at the top of the repository picker Pull… opens |
| Continue / Cancel Pull with Rebase in All Repositories | the warning that lists the conflicts of a pull with rebase (**Continue**, **Cancel Pull**); Command Palette |
| Push… | Command Palette, Repositories view title bar, right-click a repository row, Explorer Git submenu, local-branch chip, right-click a local branch in Branches or its popup |
| Force Push… | Command Palette, Repositories view title bar overflow menu, right-click a repository row |
| Push All up to Here… / Add Commits to Remote Branch… | the Publish group of the Log's commit context menu; also Command Palette |
| Push Tag | right-click a tag chip; Command Palette (asks which tag) |
| Update | local-branch chip row *Update*; Command Palette. Runs `git pull --ff-only` on the current repository |
| Commit and Push | Command Palette |

When a repository row or title-bar button invokes a command, that command acts on that repository. From the palette with several repositories open, Fetch, Fetch All Remotes, Update Project and Pull All Repositories cover every repository; Pull and Push ask which one, and Pull's question offers All Repositories first.

### Fetch

Fetch runs `git fetch --progress` against the remote the current branch tracks in each repository, falling back to `origin` and then to the first remote (Fetch) or every remote one at a time (Fetch All Remotes: one `fetch --end-of-options <remote>` per `git remote` name, never `fetch --all`, which re-spawns `fetch <name>` without the terminator). It only moves remote-tracking refs and never touches HEAD or the working tree. A failure shows "Could not fetch {repository}: {git's last line}".

**Which tags come is git's to decide**: a fetch passes neither `--tags` nor `--no-tags`, so the repository's `remote.<name>.tagOpt` applies (`--tags` for every tag, `--no-tags` for none; unset, git follows the tags of the commits it fetches). Which local tags a fetch deletes is git's to decide too (S1 B): a fetch passes neither `--prune-tags` nor `--no-prune-tags`. Without `fetch.pruneTags` or `remote.<name>.pruneTags`, git deletes no local tag, also with `--prune` or `fetch.prune`; with one of them set, a fetch deletes the local tags the remote does not have, as your own `git fetch` does. A remote whose own refspec maps tags (`+refs/tags/*:refs/tags/*`) has them pruned as refs by `--prune` or `fetch.prune`.

The Settings editor describes each value of `gongjubao.updateMethod` and `gongjubao.pullDefault` under the dropdown (the setting's `enumDescriptions`).

**Automatic fetch** is on by default since 0.10.0 (decision on REQ-SYN-002, 2026-10-09 — it was off until then). A timer fetches each repository every `gongjubao.autoFetch.intervalSeconds` (default 3600); `0` turns it off (merged `autoFetch.enabled` into the interval; an old `autoFetch.enabled: false` in the user or workspace settings keeps it off, beside an interval too, until that line is removed (B2: `intervalSeconds` existed beside it, and that pair fetched never before)). It runs quietly: no progress notification, failures go to the log only. It does not run in an untrusted workspace or in a repository without a remote; those skips are logged once per repository. One fetch that has not finished after ten minutes is cancelled and logged, and a period that comes round while the previous one is still running is skipped, so a stalled network never holds the repository's other commands. Changing the setting restarts the timer without a reload. The Log redraws after a fetch only when refs moved, and in place: a reload the Log did not ask for (refs moved, the repository's state changed) draws without the busy dim and overlay.

### Pull

Pull… asks, in order: the remote (skipped when there is one), the branch (an input box prefilled with the tracked upstream's branch), then a multi-select list of options. The branch reaches git as `refs/heads/<branch>` (a full `refs/…` name as typed), so a name beginning with `-` or `+` is a ref, not an option or a forced refspec; a remote whose name begins with `-` is refused with a message naming it. Each option is described in a sentence, not named by its flag:

| Option | Flag |
|---|---|
| Rebase instead of merging | `--rebase` |
| Stash local changes and put them back | `--autostash` |
| Only if it is a fast-forward | `--ff-only` |
| Always make a merge commit | `--no-ff` |
| Squash into one set of changes | `--squash` |
| Stop before committing the merge | `--no-commit` |
| Skip commit hooks | `--no-verify` |

Contradictory pairs (Rebase with Only if fast-forward, Rebase with Always make a merge commit, Squash with either, and so on) are refused by name before git is reached. Flags are always emitted in the list's order, and `--end-of-options` precedes the remote and branch.

**What is pre-ticked** is set by `gongjubao.pullDefault`:

- `rebaseAutostash` (default): Rebase and Stash are ticked, so the console shows `pull --progress --rebase --autostash`. A fast-forward flag is deliberately not sent: `--ff-only` overrides `--rebase` and refuses a diverged pull, and `--ff` beside `--rebase` does nothing.
- `branchDefault`: nothing ticked and no flag sent, so git's own `pull.rebase`, `branch.<name>.rebase` and `rebase.autoStash` decide.

**Dirty working tree.** If git refuses because local changes would be overwritten, the extension asks, over the Branches view or the Log when the pull starts there, else in a modal (REQ-NTF-021): "Your local changes to N files would be overwritten by pull.", and under it the first 5 affected files ("…and N more (Show Files)") with **Smart Pull**, **Force Pull**, **Show Files (N)…** and **Don't Pull**. Show Files lists every file in a list that stays open while a file opens its diff (`<remote>/<branch>` against your copy); **Back** or Escape returns to the same question (as for Checkout) (Escape or the built-in cancel is the same as Don't Pull). Smart Pull stashes everything including untracked files under a named entry, pulls, and pops that entry by name with `--index`, so what was staged comes back staged (since popindex, 2026-10-27; where git cannot put the index back it applies the entry without `--index` and keeps it (popkeep): the changes come back unstaged and a warning says *"Restored your changes, but not which of them were staged: git could not restore the staging. The stash {commit} is kept; drop it when you have checked."* with **Show Stash** and **Drop Stash**, which asks before it removes the entry. When an untracked file of the entry already exists, git has put the tracked changes back and the warning says so, with the same two buttons, rather than advising `git stash apply`; when both happen, the warning names both. Drop Stash's question, *Drop Stash <commit>?* with the detail *"<subject>". Its changes are kept nowhere else.* and a **Drop Stash** button, names the entry by its commit and subject, never by its position). If the stash push fails, the error says so with git's reason and ends "Nothing was pulled.", with **Show Git Console**; when git made the entry before it failed (git 2.25 and 2.29 on a typechange), it adds "The stash <commit> was made all the same and may hold your changes staged; check the stash and the staged files before you pull again." and **Show Stash**. If the pop conflicts, a warning starts "Uncommitted changes that were saved before pull have conflicts with files from `<remote>/<branch>`", names the entry and the `git stash pop <ref>` to run, and **Resolve Conflicts…** uses the same sentence. If the pull itself stops part-way (a conflict, or a hook that refuses the merge commit), nothing is popped into it: the entry is kept, and a warning says "Your changes were set aside before the pull, which stopped before its end: they are in the stash <commit>.", with **Show Stash** and **Copy Restore Command**. After a merge or a squash it says what to finish before the restore; after a rebase, Continue or Abort puts the changes back. While an operation is already open (a merge, a rebase, a cherry-pick, a revert or a bisect), Smart Pull and Force Pull are not offered and nothing is set aside: "Could not pull: a rebase is in progress, and local changes are in the way. Finish or abort it first. Nothing was set aside." When a file in the way, the index, HEAD or an operation changed while a question was open, nothing is set aside and nothing is pulled. Force Pull asks a second time ("Discard and Pull") that says the changes go to a stash, then runs `git stash push --include-untracked -m 'gongjubao: force pull <remote>/<branch>' --:(literal)<file>…` (both the staged and the unstaged change of each file git named, in every block of its refusal, the untracked ones too), pulls again and says the result: pulled, with the stash's commit to `git stash apply`, or still refused, naming the files. Each result names the stash, and nothing puts the changes back but the user. A pull that stops on a conflict gives git's reason first and then a warning that names the stash: what to finish or abort first, and to move a file of the stash away if it exists by then, with **Show Stash** and **Copy Restore Command**. A pull that fails with nothing open says it in one message: "Could not pull: <reason>. The changes set aside are in the stash <commit>." A cancelled one says "The pull was cancelled. The changes set aside are in the stash <commit>." Both have the same two buttons. When the pull left files staged that were not staged before (a cancel in a `pre-merge-commit` hook leaves the merge result staged and no merge open), the message adds: "The pull left files staged: check them before you commit or restore the changes." If `git stash push` fails after it made the entry (old git), nothing is pulled and the message names the entry. With the default autostash the refusal rarely happens. With the option **Stop before committing the merge** (`--no-commit`) the merge stays open on purpose, so Smart Pull and Force Pull keep the stash and a warning names it: commit or abort the merge first, then restore. With `pull.rebase=interactive`, a rebase that stops at an `edit` also ends the pull without an error. After Force Pull the discarded changes then stay in the stash: the warning names it and says to finish or abort the rebase first, and Continue and Abort do not put the changes back. If a file of the stash exists by then (after Continue, upstream's copy is there), git refuses the restore command and changes nothing: move the file away first, as the warning says.

```mermaid
flowchart TD
  A["Pull"] --> B["Pick remote and branch"]
  B --> C["Pick options - defaults from pullDefault"]
  C --> D{"Contradicting options?"}
  D -->|"yes"| E["Refused by name, nothing runs"]
  D -->|"no"| F["git pull with progress"]
  F --> G{"Refused over local changes?"}
  G -->|"no"| H["Done or error shown"]
  G -->|"yes"| I{"local-changes modal"}
  I -->|"Don't Pull"| J["Stop"]
  I -->|"Smart Pull"| K["Stash by name - pull - pop by name"]
  I -->|"Force Pull"| L["Confirm discard - stash files - pull - name the stash"]
```

### Pull All Repositories

Pull All Repositories (REQ-SYN-012) is Update Project's loop with Pull's default instead of the update method: every repository, up to `gongjubao.parallelSyncJobs` at once (see *More than one repository at once* below), in one cancellable notification "Pull All Repositories" with a "name (i/N)" message. Each runs `git pull --progress` with the flags `gongjubao.pullDefault` ticks (`--rebase --autostash` by default, none for `branchDefault`) and no remote or branch, so git pulls the branch's upstream; no dialog opens and the extension stashes nothing (a dirty tree is `--autostash`'s, or git's refusal, reported as that repository's failure). A repository part-way through a merge, rebase, cherry-pick, revert or bisect, on a detached HEAD, or without an upstream is skipped before git runs. One failure does not stop the rest; Cancel stops the running pull and starts no other. The summary is Update Project's, with a row per repository: "N files", "already up to date", git's first line, "skipped: a rebase is in progress", "skipped: detached HEAD", "skipped: no upstream" or "not pulled: cancelled", titled **Pulled**, **Partially Pulled** (warning) or **Pull Failed** (error); a skipped row is not a failure. View Commits works as it does for Update Project.

### More than one repository at once

Every fetch or pull over all the repositories works on up to `gongjubao.parallelSyncJobs` of them at once (REQ-SYN-013, from 1 to 16, 1 being one after another), starting the next as one finishes: Fetch and Fetch All Remotes with no repository chosen, the automatic fetch (each repository under its own ten-minute deadline), Pull All Repositories and Update Project. Inside one repository nothing changes: its remotes are fetched in turn, and its git queue still runs one mutating command at a time. Repositories that share refs (the same `store`: the real path of the shared git dir, read once when the repository is first seen) run one after another inside one job: the linked worktrees of one repository (one `refs/remotes/*` and one `refs/stash`; side by side, git refused one fetch with *cannot lock ref* and Update Project's stashes took each other's entry) and a submodule with its superproject (whose on-demand fetch writes the submodule's `refs/remotes/*`; side by side 6 of 60 rounds failed, git 2.56). A repository whose update throws becomes its own failed row, so the others are still summarised, and the stack goes to the output channel. One failure does not stop the others; Cancel stops the running ones and starts no other. The progress message names the repository last started, and *(i/N)* counts the ones started. The summary still has one row per repository in the view's order. With `fetchTags: sync`, the question before deleting local tags comes one repository at a time.


#### A pull with rebase over several repositories is one run

Pull All Repositories with a pull that rebases (the default *rebase with autostash*), and Update Project with the update method *Rebase*, run as one run (REQ-SYN-014). Update Project in rebase mode then pulls with `--rebase --autostash` and makes no stash entry of its own. Before any repository starts, the run reads and logs for each repository its branch (`symbolic-ref -q HEAD`), its commit (`rev-parse --verify --quiet HEAD`), its upstream, a snapshot of its uncommitted work (`stash create`: the index and the working tree as a commit, with no ref and no stash entry; untracked files are not in it and git does not move them) and its stash list. The pulls then run side by side as above. A repository that rebases cleanly finishes; a repository that hits a conflict stays stopped in its rebase, and its row says so. When all are done, one warning lists every stopped repository and its conflicted files (*sdk: conflict.txt; docs: conflict.txt*), with **Resolve Conflicts…** (the conflict list of the first one; the Changes view shows all), **Continue** and **Cancel Pull**. A repository that is not pulled at all, its row saying why: one with an operation in progress (a rebase of the user's own is never recorded, continued or aborted), on no branch or with no upstream, or whose uncommitted changes `stash create` cannot record (unmerged or intent-to-add entries). The snapshot is held by `refs/gongjubao/run/<ms>-<n>` while the run is open, so `gc --prune=now` cannot take it, and let go when the run ends. A pull that leaves a half-made rebase (git could not reset, no `head-name`) is no conflict: its row has git's error and the warning says git could not start the rebase. Update Project in rebase mode and Pull All Repositories with `--autostash` report git's autostash that it could not apply, left in the stash list, as the stash it could not restore. A second pull with rebase is refused while a run is open. Before Cancel Pull aborts a stopped rebase, it keeps a copy of each edit made after the stop (`git diff` against the tree that `AUTO_MERGE` named when it stopped tells them from what git wrote; the tree is read when the pull or Continue of that repository ends; when `AUTO_MERGE` names another tree now, as after `git stash pop` or `git cherry-pick -n`, or when that tree is not known, every file that the abort discards is copied), and the message at the end names the repositories where edits were discarded. When a copy fails, the repository stays stopped and is named.

**Continue** (also *Continue Pull with Rebase in All Repositories*) runs only when no stopped repository has a conflicted file left; otherwise it names every one left and runs nothing. A staged file that still holds conflict markers (`diff --cached --check`) counts as a conflict left. It then runs `git rebase --continue` (with `GIT_EDITOR=:`) in every stopped repository, side by side. A repository that stops on a later commit is listed again; one where git refuses for another reason is named with git's own words.

**Cancel Pull** (also *Cancel Pull with Rebase in All Repositories*, and the progress notification's Cancel while the pulls run) puts every repository of the run back. In a stopped repository it runs `git rebase --abort`, which puts the branch back and applies git's autostash. Then, in every repository, it reads the state again and compares it: a repository is left alone, and named with the reason, when another branch is checked out, its branch moved after its pull, its files changed after its pull, or the abort left it elsewhere. It is also left alone when the record of its uncommitted changes is gone (`cat-file -e`), or when going back would overwrite an untracked file, ignored ones included, that the old commit tracks (`ls-files -o --directory` against `ls-tree -r` of the old commit: the path itself, a file or symbolic link where it tracks a directory, or a directory over tracked files; without case when `core.ignorecase` is true; the file is named). A half-made rebase whose `--abort` fails is named with git's autostash that holds the work. Otherwise, before anything moves, the new tip and the work found now are held by kept refs `refs/gongjubao/backup/<ms>-<n>` (logged with how to restore them), the branch moves back with a compare-and-swap (`update-ref -m 'gongjubao: cancel pull' <branch> <old> <new>`), `reset --hard -q --no-recurse-submodules <old>` (so `submodule.recurse=true` leaves a submodule's work alone) and `stash apply --index -q <snapshot>` give back the index and the working tree exactly as they were. A repository whose stash list changed is named too: git's autostash that it could not apply, by its id, or a stash entry added during the pull. The message says either that every repository is back, or which were left and why.
### Update Project

Update Project updates every repository in the workspace, up to `gongjubao.parallelSyncJobs` at once, in a single cancellable notification titled "Update Project" ("Update Project (name)" for a single repository) with a "name (i/N)" progress message. It runs `git pull --progress` with the method from `gongjubao.updateMethod`:

| Method | Flag | Meaning |
|---|---|---|
| Rebase | `--rebase` | Rebase the current branch on top of incoming changes |
| Merge | `--no-rebase` | Merge incoming changes into the current branch |
| Branch Default (default) | none | defer to `pull.rebase` and the branch's configuration |

A dirty repository is stashed first (including untracked files) under a distinctive name of the form `gongjubao: update <repository> <timestamp>`, and the entry is popped by its commit (read straight after the push) afterwards, never by position. If the pop fails the row reads "N files - your changes are in <stash commit> and were not restored", so the work can be found. If the update itself stops part-way, nothing is popped into it: the row gives git's error and the stash commit, and a warning says where the changes are, as for Smart Pull. The same applies when `branch.<name>.mergeOptions` holds `--no-commit` and the merge stays open; the row then reads *the merge is not committed — your changes are in <stash commit> and were not restored*. A repository in which an operation is already open is skipped before the stash (*skipped: a rebase is in progress*). If the stash itself fails that repository is reported as failed ("could not stash the working tree") and the others continue; when git made the entry before it failed (git 2.25 and 2.29 on a typechange), the row names it: "could not stash the working tree: the stash <commit> was made all the same and may hold your changes staged; check the stash and the staged files before you update again".

When it finishes, one notification summarises every repository: updated files per repository, "already up to date", or the error. If some but not all failed it is titled **Project Partially Updated** (warning); if all failed it is an error; otherwise information. When files arrived the notification has a **View Commits** button that opens one multi-file changes editor per repository, comparing `ORIG_HEAD` against `HEAD`, titled "Update Project (name)". The Git console entry is linked from the notification.

```mermaid
flowchart TD
  A["Update Project"] --> B["For each repository in turn"]
  B --> C{"Working tree dirty?"}
  C -->|"yes"| D["Stash under a named entry"]
  C -->|"no"| E["git pull with the update method"]
  D --> E
  E --> F{"Stashed?"}
  F -->|"yes"| G["Pop the named entry"]
  F -->|"no"| H["Record files that arrived"]
  G --> H
  H --> I{"More repositories?"}
  I -->|"yes"| B
  I -->|"no"| J["One summary: all ok, Partially Updated or failed"]
  J --> K["View Commits opens a diff per repository"]
```

### Files marked Always Take Incoming

A file with the mark (REQ-CMT-110, set in the Changes view) gives way to the incoming version when your changes to it are not committed and git cannot combine the two (REQ-SYN-043). It applies to Update Project, Pull, Pull All Repositories, Merge, Rebase, and the pulls and rebases of the branch menus, when the extension starts them. A rewrite of your own commits (Drop Commits, for example) and Smart Checkout bring nothing in: there a marked file stays a normal conflict, and the stash entry stays.

```mermaid
flowchart TD
  A["Update, pull, merge or rebase"] --> B{"git refuses because of local changes?"}
  B -- "only marked files in the way" --> C["Set the changes aside, run again"]
  B -- "another file too" --> D["The question or error as without marks"]
  B -- "no" --> E["Put the changes back"]
  C --> E
  E --> F{"Could git combine the file?"}
  F -- "yes" --> G["Both changes stay"]
  F -- "no, marked" --> H["Keep a copy, then take the incoming version"]
  F -- "no, not marked" --> I["A normal conflict, the stash stays"]
```

The copy comes first (REQ-SYN-044): a ref `refs/gongjubao/backup/<time>-t<n>` holds the whole set-aside entry, with the staged and the untracked versions. When git cannot make that ref, nothing changes, and the conflict and the stash entry stay. The stash entry is dropped last, and only when all of it is back or in the copy. When another file had staged changes, the entry stays and the message says so, because the staging could not be put back. The message at the end names each file; the names come last, because a long text is cut at its end. A file that could not be written is not named, and then the entry stays. **Show Your Version** opens your version beside the new one, and with several files a list to pick from. The copy is kept for 30 days; the log of the extension names the command that prints it.

A conflict between two commits is never taken: it stays a conflict, also in a marked file. When a rebase stops on one, your changes wait in the stash, and **Continue** puts them back by the same rule. After **Abort** they come back complete.

Limits:

- A merge that stops on a conflict leaves the stash entry to you, with **Copy Restore Command** as before. The mark does nothing when you run that command, and nothing in a git command that you type in a terminal.
- A file that is part of a rename, on your side or upstream, stays a normal conflict. So does a submodule.
- The files that stay changed are not staged after a take.
- On git before 2.44, an untracked file in the way stops git before it puts the tracked changes back. When the entry has tracked changes too, nothing is taken and the stash stays.

### Push and Force Push

Push… never sends anything until you pick **Push** in a review. The review is a quick pick titled "Push {branch} — {repository}" listing:

- **Push** with a summary such as "3 commits to origin/main" (or "Nothing to push to origin/main."). This is the only row that pushes.
- **Set the upstream**, shown only when the branch has no upstream: a toggle, on by default; picking it flips it and shows the review again (REQ-SYN-032)
- **Change the target branch…** (an input box; the target ref is editable)
- **Push tags…** with three modes: *Do not push tags* (default, nothing sent), *Current Branch* (`--follow-tags`) and *All* (`--tags`)
- under a **Commits** separator, the outgoing commits (hash and subject), listed to be read: picking one shows the review again and pushes nothing. They are the commits the **picked** remote lacks: those after its remote-tracking ref for the branch (the upstream only when the upstream is that ref, else `refs/remotes/<remote>/<branch>` under the default refspec); with neither (a branch the remote has never had), the commits none of that remote's refs here has, so a first push or Push All up to Here lists only what it sends (c1). A tag or a file with the name of the branch changes nothing in this list. When git cannot list the commits, the **Push** row shows its reason

Every row is redrawn after each choice, so the target and tag mode shown are the ones that will be used.

Push on a local-branch chip in the Log, on a local branch row in Branches or in the branches popup reviews and pushes **that** branch (`refs/heads/<branch>:refs/heads/<target>`, its own upstream, and its own protection for Force Push), not the checked-out one. Both sides of the refspec are always under `refs/heads/`, so a branch named `refs/tags/v9` is that branch and never the tag. When such a push is rejected, Update and Retry is not offered, because Update pulls into the checked-out branch; the warning reads "{remote} has commits {branch} does not. Check out {branch} and update it, then push again, or force push it." with **Force push anyway**, or without the last clause and with no button on a protected branch. It asks for a remote first when the repository has several. A detached HEAD or a repository without a remote gets a warning instead of a review. After a successful push the notification reads "Pushed {branch} to {remote}" with ", and set it as the upstream" when applicable. While it runs, a cancellable "Pushing {branch} to {remote}" notification shows git's and its hooks' stderr line by line, the seconds it has run and a *Show Git Console* link (REQ-TW-032; Fetch, Pull and Update Project show the same); a push that waits behind another command of the same repository says "Waiting for git … to finish…" there, and Cancel ends it at once without starting it. A push whose git exited 0 is reported as pushed even when Cancel came after git had exited, and a hook's background job that holds git's output does not hold the push past 1 s after git exits (the Git console then says *git exited; a process it started still holds its output*).

**Cancel while a push runs.** Cancel before git sent the commits stops the push, and nothing is said. The remote moves its branch before git ends, so a later Cancel can come too late. Then the extension asks the remote (`git ls-remote`, at most 5 s). If the branch there is at the pushed commit, it says "Pushed {branch} to {remote}. Cancel came too late to stop it. Fetch to see the push here." If not, or if there is no answer in that time, a warning says "The push was cancelled, but {remote} may already have the commits. Fetch to find out." The warning also comes when tags were to be pushed, because only the branch is looked up. The sentence about Fetch is left out when the push URL is not the URL that Fetch reads. It uses your ssh command and stored credentials, and git and ssh ask nothing for this: where they must ask, there is no answer. An agent (`gpg-agent`, `ssh-agent`) or a security key can still show its own window. In both cases git did not update the remote-tracking ref and did not set the upstream. Commit and Push does the same. Its row ends with "pushed" for each push that was made, or says "could not push: the push was cancelled, but {remote} may already have the commits".

**Protected branches.** `gongjubao.protectedBranches` (default `main`, `master`, `release/*`) lists patterns. Force Push is unavailable on a match: it is refused with an error naming the branch and the setting, before the review opens, and checked again against the target ref if you changed it. A bad pattern is reported in the log individually and skipped; the rest still apply. Detached HEAD counts as unprotected.

**Force Push…** is a separate command so the safe push is never one click from the destructive one. After the review it asks "Force Push", naming the remote and branch, over the view where it started, else in a modal (REQ-NTF-021). The push does not start when the branch, the known commit of the remote branch or the URL of the remote changed while the question was open. A fetch that brings the first known commit of the remote branch counts too. A fetch meanwhile would otherwise let the lease take a commit that the question did not list. The push is the kind of force that the question named, also when the setting changed meanwhile. When git cannot read the dropped commits, the push does not start either. By default it sends `--force-with-lease --force-if-includes` (`gongjubao.useSafeForcePush`, default on), refused when the remote has commits the branch does not include, and the question says so and lists the commits the push would drop; with the setting off it sends the lease without `--force-if-includes`, and the question says that. The lease then names the last known commit of the remote branch (`--force-with-lease=refs/heads/<target>:<commit>`), so a later fetch does not change what it accepts. With the setting on it names none, because git then ignores `--force-if-includes`. Plain `--force` is never sent. On git older than 2.30, which does not know `--force-if-includes`, the default refuses before the question: "Force push uses --force-if-includes, which needs git 2.30 or later; this is git X.Y.Z. Turn off gongjubao.useSafeForcePush to force push with --force-with-lease alone." The question reads the dropped commits from the upstream of the branch as git maps it, else from the ref where `remote.<remote>.fetch` puts the remote branch. When there is no such ref, the question tells that the state of the remote branch is not known. A force push git refuses says why, in git's terms: the remote differs from what was last fetched, or was never fetched (`--force-with-lease`); it holds commits that were fetched but are not in what is pushed (`--force-if-includes`); or git's own `[rejected]` / `[remote rejected]` reason, such as a remote's `receive.denyNonFastForwards`, followed by what the remote said on its `remote:` lines, where a refusing hook gives its reason ("… (pre-receive hook declined). The remote said: POLICY: …"; at most 10 lines and 500 characters, control characters removed). A failed force push is never answered with the update-or-force question, which offered the same force push again. There is no "don't warn again".

**Rejected push.** When the remote has commits yours lacks, a warning offers **Update and Retry** (runs Update Project on that repository only, then pushes again — but only if the update succeeded; a failed update shows its error and the push is not retried) and, where force is allowed, **Force push anyway** (which still goes through the protected-branch check and the confirmation). Dismissing it leaves things as they are. On a protected branch only Update and Retry is offered. Nothing happens without asking: dropped `autoUpdateIfPushRejected`, and force is never automatic under any setting.

**Commit and Push** reviews or not according to `gongjubao.commitAndPush.pushDialog`: `always` (default), `protectedOnly` or `never` (the old pair still applies as before: "only for protected" on is `protectedOnly`, both off `never`). Without review (an unprotected branch under `protectedOnly`, any branch under `never`) it runs `git push --end-of-options <remote> refs/heads/<branch>:refs/heads/<b>` to where git itself would push the branch (`%(push)`, so `remote.pushDefault`, `branch.<name>.pushRemote` and `push.default` are followed), never a bare `git push`, which also follows the remote's mirror setting and `push.default=matching`; it opens the review when git has no push target (`push.default=nothing`, or a push remote with no fetch refspec), whatever the setting says. With `remote.pushDefault` at another remote than the upstream's and the default `push.default=simple`, git names a push target from 2.98 on: the branch of the same name at that remote. An older git names none there, so the review opens. A failed push never undoes the commit.

```mermaid
flowchart TD
  A["Push or Force Push"] --> B{"Force and branch protected?"}
  B -->|"yes"| C["Refused, error names the setting"]
  B -->|"no"| D["Review: commits, target, tags"]
  D -->|"cancelled"| E["Nothing sent"]
  D -->|"accepted"| F{"Force?"}
  F -->|"yes"| G["Modal names remote and branch"]
  F -->|"no"| H["git push"]
  G -->|"confirmed"| H
  G -->|"cancelled"| E
  H --> I{"Rejected as non-fast-forward?"}
  I -->|"no"| J["Pushed or error shown"]
  I -->|"yes"| K["Update and Retry, or Force push anyway if unprotected"]
```

### Push All up to Here… and Add Commits to Remote Branch…

Both are in the Publish group of the commit context menu in the Log.

**Push All up to Here…** pushes the selected commit and its ancestors to the current branch's push target, leaving later commits unpushed and the local branch untouched. It is an ordinary push of the refspec `<commit>:refs/heads/<branch>`, so it reuses the same review (showing only commits the target lacks), protected-branch handling, rejection handling and console record. The menu row is disabled with a stated reason when the commit is not on the current branch. The menu has a reason for a commit already on the remote branch ("{hash} is already on the remote branch, so there is nothing to send."), but the Log does not tell it so (it passes `pushed: false`, leaving the check to the push), and on such a commit the review lists nothing to send. On the branch's newest commit not yet on its upstream the row reads **Push** and is the branch's Push (REQ-LOG-131). Merge commits and protected branches do not disable it, since it publishes history instead of rewriting it.

**Add Commits to Remote Branch…** copies the selected commits (one or several) onto a remote branch you pick from the known remote-tracking branches (not `origin/HEAD`, not local branches). Nothing is checked out in your repository. A question over the Log, else a modal (REQ-NTF-021), first says the commits will arrive as copies with new hashes and the originals stay on your branch. When the known commit of the remote branch changed while the question was open, nothing starts. Then it creates a detached temporary worktree at the remote branch under the extension's storage, cherry-picks the commits in order, pushes the worktree's HEAD to that branch and removes the worktree. If a commit does not apply, nothing is pushed and an error names the commit and says nothing was added; there is no offer to resolve it. Cleanup (abort cherry-pick, then remove worktree, never `--force`) runs on every exit path. When git refuses to remove the worktree (something in it is modified or untracked, such as a file a hook wrote), it is kept as it is and an error names its path; its folder is deleted only when git removed the worktree or never made one. It refuses to run in an untrusted workspace.

```mermaid
flowchart TD
  A["Add Commits to Remote Branch"] --> B["Pick a remote branch"]
  B --> C{"Confirm: copies with new hashes"}
  C -->|"cancel"| D["Nothing happens"]
  C -->|"Add Commits"| E["Temporary detached worktree at the remote branch"]
  E --> F["Cherry-pick the commits in order"]
  F -->|"conflict"| G["Report the commit that would not apply"]
  F -->|"ok"| H["Push worktree HEAD to the branch"]
  G --> I["Abort cherry-pick, remove worktree"]
  H --> I
```

### Push Tag and Update

**Push Tag** (tag chip row, or palette) asks which remote, then pushes that tag. From the palette without a tag it opens the Tags manager. **Update** (local-branch chip row) fast-forwards the current branch with `git pull --ff-only` and reports git's last line on failure; it is not the same as Update Project and does not use the update method.

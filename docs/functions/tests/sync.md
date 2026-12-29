# Fetch, pull, push and Update Project — tests

Back to [the reference](../REFERENCE.md#fetch-pull-push-and-update-project).

<a id="it-syn-001"></a>
## IT-SYN-001 — fetch

**Where:** `tests/integration/default/sync.test.ts:18`, `tests/integration/default/sync-tracked.test.ts:28` · **Covers:** REQ-SYN-001

Runs in a real VS Code host against the `scratch` workspace, whose `origin` is a bare repository on disk (never the network). A second clone commits and pushes to that remote, as another person would. Four checks: the remote exists (a control so the rest cannot pass by doing nothing); after the Fetch command, `origin/main` moves to the other person's commit while HEAD, the tracked files and `git status` are unchanged; the repository model reports itself one commit behind; and Fetch All Remotes does the same. Teardown puts the remote back even if cleaning the clone fails. A further case (pullsafe F3): a second remote named `--upload-pack=<script>` is written into the config, and Fetch All Remotes must not run the script (no marker file); on main, `fetch --all` re-spawned `fetch <name>` without `--end-of-options` and the script ran.

The second suite ("Fetch reads the remote the branch tracks") adds a remote `aaa` beside the tracked `origin` and runs Fetch: exactly one `git fetch` runs, naming `origin` and not `aaa`. Before 2026-10-08 Fetch took the first of `git remote`'s alphabetical list.

```mermaid
flowchart LR
  A["Another clone pushes a commit"] --> B["Run Fetch"]
  B --> C["origin/main moves"]
  B --> D["HEAD, files, status unchanged"]
  C --> E["Model reports behind = 1"]
```

<a id="ut-syn-001"></a>
## UT-SYN-001 — fetching

**Where:** `tools/sync.test.mjs:34`, `tools/sync.test.mjs:51` · **Covers:** REQ-SYN-001

Pure test of `fetchArgs`. One remote gives `fetch --progress --end-of-options origin`; there is no `--all` (`fetchArgs({ all: true })` gives `fetch --progress` alone, pullsafe F3): every remote is fetched one at a time, each behind `--end-of-options`. `--prune` appears only when asked for. Options are terminated before the remote name, so a remote name written straight into `.git/config` as `--upload-pack=/tmp/x` cannot become an option. Because the requirement says Fetch never modifies the working tree, no argument that could write one (`--update-head-ok`, `checkout`, `merge`, `--force`, `--write-fetch-head`) may appear for any of the request shapes. No fetch carries `--prune-tags` or `--no-prune-tags`, with or without `--prune`: git's `fetch.pruneTags` decides (S1 B; red while `--no-prune-tags` was passed).

A second block: `fetchRemoteFor` picks the remote the branch's upstream names (`origin/main` with remotes `aaa` and `origin` gives `origin`; `upstream/feature/x` gives `upstream`), and with no upstream falls back to `origin`, then to the first remote, and to nothing when there are no remotes.

<a id="ut-syn-002"></a>
## UT-SYN-002 — automatic fetch

**Where:** `tools/sync.test.mjs:112` · **Covers:** REQ-SYN-002

Pure test of the decision to fetch in the background and of its interval. Auto-fetch is off unless enabled; an interval of 0 or below is off (decision 7: red on `main`, where 0 became 60 s), the manifest declares no `autoFetch.enabled` and gives the interval `minimum: 0`, and `autoFetchSwitchedOff` (`src/core/renamed-settings.ts`) is true when the user or workspace value of the old `autoFetch.enabled` is `false`, and false for `true` or none (red before, when the rule was a fallback the interval overrode); it never runs in an untrusted workspace (skip reason "not trusted", because a fetch runs the repository's own transport and credential helpers); it does not run without a remote (reason "no remote"); and when it was simply switched off the skip reason is `null`, since a skip the user chose needs no explanation. The interval is clamped: 1200 s stays, 1 s and NaN become the 60 s minimum, a huge value becomes the 24 h maximum, and 90.7 is floored to 90. The enabled, trusted, has-a-remote case is the second block of [UT-SYN-010](#ut-syn-010).

<a id="ut-syn-003"></a>
## UT-SYN-003 — git decides which tags come

**Where:** `tools/sync.test.mjs:97` · **Covers:** REQ-SYN-003

Pure test (decision 8). No fetch request, with or without `--prune`, carries `--tags` or `--no-tags`, so `remote.<name>.tagOpt` decides (measured on git 2.56 with this argument vector: `tagOpt=--no-tags` fetched no tag, `--tags` every one). The manifest declares no `fetchTags` and the setting catalogue has no row for it (red on `main`: both did).

<a id="ut-syn-010"></a>
## UT-SYN-010 — the pull options

**Where:** `tools/sync.test.mjs:161`, `tools/sync.test.mjs:344` · **Covers:** REQ-SYN-010

Pure tests of the Pull options. The seven options are exactly `--autostash`, `--ff-only`, `--no-commit`, `--no-ff`, `--no-verify`, `--rebase`, `--squash` (the six from the requirement plus autostash from REQ-SYN-042). Each has a prose description longer than 40 characters that does not repeat its flag, and a title with no `--`. Chosen options map to the documented flags in the dialog's fixed order whatever order they were picked in, with `--end-of-options` before the remote and branch. That alone does not protect them: `git pull` forwards its operands to its internal fetch, where `--upload-pack=<path>` runs `<path>` (measured on git 2.56: plain `fetch --end-of-options` reads it as a ref, `pull` runs it). So `pullArgs` returns null for a remote that begins with `-` (`optionLikeOperand` in `src/core/sync/operands.ts`), and sends the branch as `refs/heads/<branch>` (a `refs/…` name as given), so `--upload-pack=/tmp/x` and `+main` arrive as `refs/heads/--upload-pack=/tmp/x` and `refs/heads/+main` (pullsafe, F1: `+` is a refspec's force mark); `fix--upload-pack` is the control. Contradicting pairs are reported once each. The second block (line 286) pins that an enabled, trusted automatic fetch with a remote has no "skip reason" and does run, so a successful background fetch never produces a spurious notification.

<a id="it-syn-011"></a>
## IT-SYN-011 — Force Pull sets local changes aside where they can be got back

**Where:** `tests/integration/default/force-pull.test.ts:16` · **Covers:** REQ-SYN-011

The remote changes `f.txt`; locally `f.txt` is staged and then changed again, and `other.txt` is dirty but not in the way. Pull, refused over local changes, answered *Force Pull* and *Discard and Pull*: the pull must happen (`f.txt` is the remote's), `stash@{0}:f.txt` must hold the unstaged text and `stash@{0}^2:f.txt` the staged one, `other.txt` must be untouched, and the result must be said. The scratch repository turns `pull.rebase`, `rebase.autoStash` and `merge.autoStash` off, because a global `pull.rebase` with `rebase.autoStash` lets the pull through without asking. On the old code `checkout -- f.txt` restored the staged text, losing the rest, and the second pull was refused in silence. The success message names the stash by its commit, not `stash@{0}`. Two more cases from the review of the fix: a file named `a[1].txt` in the way is set aside alone, and the untracked `a1.txt`, which the name matches as a glob, stays in the tree (`stash push` runs with pathspec magic, so each path is `:(literal)`); and with a modified `f.txt` and an untracked `new.txt` both in the way, both go to the stash (`stash@{0}^3` holds the untracked one) and the pull goes through. All three fail on 907b5ef. Two more from the review of 9d87c14, each with an older stash of the user's in place: a file named ` lead.txt` is set aside (only git's one leading tab is taken off a name) and the message does not name the older stash; and with a file whose name has a newline in it, which cannot be read back from git's text, nothing is set aside, the message says so, names no stash, and the pull is not run. Both fail on 9d87c14. It sets no git config of its own: the extension's git reads the tier 2 fixture config (isoconf), where it used to set `pull.rebase`, `rebase.autoStash` and `merge.autoStash` to false in the scratch repository because a user's global config let the pull through on its own.

<a id="ut-syn-011"></a>
## UT-SYN-011 — pulling onto a dirty working tree

**Where:** `tools/sync.test.mjs:279` · **Covers:** REQ-SYN-011

Pure test of the prompt shown when a pull would overwrite local changes. Its message is one sentence, "Your local changes to 2 files would be overwritten by pull." ("1 file" for one), with no title, and it has exactly three buttons, Smart Pull, Force Pull and Don't Pull (kept as plain strings because the value VS Code hands back is matched against them). Fourteen affected files: the detail lists the first five and then "…and 9 more (Show Files)"; five list no count. A button maps to `smart`, `force` or `cancel`, and Escape (undefined) is a cancel, not a default. The affected paths are read out of git's own refusal text (real git 2.55 output, tab-indented lines), and a refusal about something else, or an empty one, yields none.

<a id="ut-syn-042"></a>
## UT-SYN-042 — the pull button's default, and the value that defers

**Where:** `tools/sync.test.mjs:224` · **Covers:** REQ-SYN-042

Pure test of `pullDefault`. `rebaseAutostash` ticks rebase and autostash only and yields `pull --progress --rebase --autostash --end-of-options origin refs/heads/main`, with no `--ff` or `--fast-forward` option anywhere. `branchDefault` ticks nothing and yields `pull --progress ...` with no rebase flag, so the user's own git config decides. Exactly the two values exist, each described in the setting's `enumDescriptions` (read through `valueDescription`, more than 40 characters each), and the `branchDefault` description names `pull.rebase` and `rebase.autoStash`. That check failed against the text the Settings editor showed, which did not name them; the shown text now reads *Follow `pull.rebase`, the branch's own configuration and `rebase.autoStash`, and send no flags*, and the duplicate table `PULL_DEFAULT_DESCRIPTIONS` is deleted. Rebase and Only-if-fast-forward conflict in both directions, and autostash combines with every mode without conflict.

<a id="it-syn-040"></a>
## IT-SYN-040 — Update and Retry pushes again only after an update that worked

**Where:** `tests/integration/default/sync-tracked.test.ts:50` · **Covers:** REQ-SYN-036

The scratch remote is given one change to `README.md` and the local branch a conflicting one, so a push is rejected and the update that follows conflicts. The push review is answered with Push and the rejection with **Update and Retry**, and every git process is recorded: the update runs (the control), and exactly one `git push` runs — the rejected one. Before 2026-10-08 the push was retried after the failed update, and the update ran across every repository. A second case (decision 6): with a leftover `gongjubao.autoUpdateIfPushRejected: true` in the workspace's `settings.json`, a push rejected by a non-conflicting remote commit runs once (the control) and asks *Update and try again* (answered with nothing), and no pull, merge or rebase runs; red on `main`, where the setting updated without asking. Afterwards the merge or rebase is aborted and the remote's `main` is put back at the seed commit.

```mermaid
flowchart LR
  A["Local and remote conflict on README.md"] --> B["Push: rejected"]
  B --> C["Update and Retry"]
  C --> D["Update conflicts"]
  D --> E["No second push"]
```

<a id="it-syn-045"></a>
## IT-SYN-045 — pull defaults to rebase with an autostash

**Where:** `tests/integration/default/pull-default.test.ts:21` · **Covers:** REQ-SYN-042

Runs real `git pull` in the `scratch` workspace, built from the extension's own `pullArgs`, with global and system git config disabled so the machine's own settings cannot influence it. Five cases: with a staged new file and a remote that moved, the default options pull successfully, print "Applied autostash", keep the local file and leave `git stash list` empty; plain `--rebase` on the same dirty tree fails with "cannot pull with rebase" (the control that makes autostash the default); rebase plus ff-only on a diverged branch fails and does not rebase; `branchDefault` sends exactly `pull --progress --end-of-options origin refs/heads/main` and still pulls; and the running host reports the `pullDefault` default as `rebaseAutostash`.

```mermaid
flowchart LR
  A["Remote moves, local tree dirty"] --> B["Default options"]
  A --> C["Rebase only"]
  A --> D["Rebase + ff-only, diverged"]
  B --> E["Pulled, work kept, no stash left"]
  C --> F["Refused: cannot pull with rebase"]
  D --> G["Refused, no rebase done"]
```

<a id="it-syn-046"></a>
## IT-SYN-046 — Always Take Incoming in an update, pull, merge and rebase

**Where:** `tests/integration/default/take-incoming.test.ts:139` · **Covers:** REQ-SYN-043, REQ-SYN-044

Real repositories with a local change that is not committed and an upstream commit, read back from git: the files, the index, the stash list and the kept refs. Without a mark the conflict and the stash stay (the control). With one: Update Project in each method, Pull, Pull with a rebase with and without git's autostash, Merge and Rebase leave the upstream version, one copy and one message, and ask nothing. The cases: unstaged, staged, both different, a change that git can combine, a file without the mark beside it, deleted on either side, binary, untracked, names that start with `:` or `#` or have a space, a folder and a pattern. When the ref of the copy cannot be made, nothing changes. A conflict between commits stays, Abort gives the local change back, and Continue takes the marked file. A file that is part of a rename stays a conflict. Drop Commits, also one that stops, and Smart Checkout leave a marked file in conflict, with the stash; a rebase of another branch takes it. An untracked folder where upstream adds a file keeps the entry. A file that could not be written is not named. When the restore is declined on its review page, the conflict and the stash stay, and the ref of the copy goes. Show Your Version opens the local version beside the file. With the marks read as none, the cases that take a file fail.

<a id="it-syn-022"></a>
## IT-SYN-022 — what was staged before an update is staged after it

**Where:** `tests/integration/default/stash-restore-index.test.ts:18` · **Covers:** REQ-SYN-022

popindex. Two tracked files, one change staged and one not (the control reads `M  staged.txt` and ` M unstaged.txt`). With `origin` pointed at a path that does not exist, Update Project stashes, fails to update and pops the entry: the stash list is empty and the status reads exactly as before. On main the pop ran without `--index` and the staged change came back unstaged. Smart Pull and Smart Checkout pop through the same `popStash`. popkeep adds cases, each against a bare `origin` one commit ahead. Upstream changes line 7 of a.txt and line 5 is staged: git 2.98 puts the staging back, so no entry is kept and nothing is said; an older git cannot, and the warning of (1) is there. (1) Upstream changes the staged line 5, and the file itself has only line 1 changed, so `stash pop --index` is refused by each git (*"conflicts in index"*): a.txt comes back with upstream's line and line 1, unstaged; the entry is kept and its index still holds the staged change; the warning reads *"Restored your changes, but not which of them were staged: git could not restore the staging. The stash {12 hex} is kept; drop it when you have checked."* with Show Stash and Drop Stash. (2) Upstream adds n.txt and an untracked n.txt is in the way: a.txt comes back staged, n.txt is upstream's, the entry is kept, no warning mentions `git stash apply`, and the warning reads *"Restored your changes, except the untracked files of the stash that already exist here: those were left as they are. The stash {12 hex} is kept with its copies of them; drop it when you have compared them."* (before it said the untracked files were not restored, while those not in the way were). Both fail on main (measured): the entry was dropped in (1), and (2) had no such warning. (3) Both at once (line 7 upstream with line 5 staged, and n.txt in the way): `pop --index` is refused, the fallback's apply puts a.txt back unstaged and stops at n.txt; the entry is kept and the warning names both: *"Restored your changes, but not which of them were staged: git could not restore the staging. The untracked files of the stash that already exist here were left as they are. The stash {12 hex} is kept with its copies of them; drop it when you have compared them."* (4) Drop Stash on the warning of (1), then Drop Stash on its modal: the modal reads *Drop Stash {12 hex}?* with the detail *"gongjubao: update workspace …". Its changes are kept nowhere else.* and the one button **Drop Stash** (on 271b7051 *remove*, *Remove Stash* and **Remove**), never a `stash@{n}` position; the entry is dropped and no file changes. Also REQ-BRN-022: a `stash push` that makes its entry and then fails (git 2.25 and 2.29 on a typechange, played by the real push answered with *error: t.txt: wrong type*; the control checks the entry exists) is named, as Stash and Continue names it: Smart Checkout says *Could not stash your changes: t.txt: wrong type. The stash {12 hex} was made all the same and may hold your changes staged; check the stash and the staged files before you check out again. Nothing was checked out.*, Smart Pull the same with *before you pull again. Nothing was pulled.*, Force Pull the same with *Could not set your changes aside*, and nothing is checked out or pulled; Force Checkout says *Could not set your changes aside: … The stash {12 hex} was made all the same and may hold your changes staged; check the stash and the staged files before you check out again. Nothing was checked out.*; each offers **Show Stash** and **Show Git Console**; Update Project's row reads *could not stash the working tree: the stash {12 hex} was made all the same and may hold your changes staged; check the stash and the staged files before you update again*. Each failed on 271b7051, which named no entry, and the wording on 9c382879.

A pull that stops: upstream and a local commit change the same line of a.txt, and f.txt has a local change that upstream changes too. Smart Pull and Update Project stop on the conflict; the one stash entry still holds f.txt, the message names the entry, and no message says that the local changes conflict. With a `pre-merge-commit` hook that refuses and no conflict left, Smart Pull leaves f.txt as the merge made it. Update Project reads *Update Failed*, not *already up to date*; in a rebase, its message says that Continue or Abort puts the changes back, and after each of the two a staged change is back once, staged, with no entry left. A `--squash` pull that stops on a conflict pops nothing. With a rebase of the user's own open and its resolution staged, Update Project skips the repository, Smart Pull and Force Pull are refused, and the index stays the same with no entry; with a bisect open, Update Project skips too. Smart Pull and Force Pull are refused also when the rebase is opened while the question is answered. A merge without a conflict that stays open on purpose, by the pull option `--no-commit` or by `branch.<name>.mergeOptions` for Update Project: f.txt is as the merge made it, the one entry holds the local change, and the message says to commit or abort the merge first. Force Pull with `--no-commit` says the same. Force Pull with `pull.rebase=interactive`, where the rebase stops at an `edit` and git exits 0: the message names the entry, says to finish or abort the rebase first and does not say *Pulled*; after Continue or Abort ends the rebase the discarded file is not put back and the entry stays, as does an older entry of the user. On the old code Continue and Abort put the file back. The command of *Copy Restore Command* brings back the discarded files, one of them with a space, quotes and a leading dash in its name. After Abort it works at once. After Continue upstream's files are there: git refuses, those files and the entry stay as they are, and the command works when upstream's files are gone from there. Force Pull whose merge or rebase stops on a conflict: git's reason is said one time and first, then the entry is named one time with what to finish first, and after Continue and after Abort nothing is put back and the entry stays. A squash that stops on a conflict names the entry too. A second pull that fails with nothing open (the remote is gone) gives one message with the reason and the entry, and its restore command brings back each file and its staging. A cancelled one says so and names the entry. On the old code none of these named it. A hook that refuses the merge commit leaves the merge open: the reason, then the entry, and Abort puts nothing back. A cancel in that hook leaves the result staged with no merge open, and the message says to check the staged files; a file that was staged before the pull does not cause that sentence.

ins002: with only an ignored file in the tree (a directory in `info/exclude`, listed by `git status --ignored=matching`), Update Project runs the update and no `stash push`, and says nothing. Before, the ignored entry counted as a change, `stash push --include-untracked` made no entry and the update stopped with *could not stash the working tree* (red at 1fba878d).

<a id="ut-syn-012"></a>
## UT-SYN-012 — Pull All Repositories

**Where:** `tools/update.test.mjs:194` · **Covers:** REQ-SYN-012

Pure tests of Pull All Repositories' per-repository pull and its summary. `pullAllArgs` is `pull --progress --rebase --autostash` for the default `rebaseAutostash` and `pull --progress` for `branchDefault`, never with a remote or branch. `pullSkipReason` pulls a repository on a branch with an upstream and no operation, and otherwise says "skipped: no upstream", "skipped: detached HEAD" or, before either, "skipped: a rebase is in progress". One summary over a pulled, an up-to-date, a failed and a skipped repository lists the four rows in order (git's first line only for the failure) under **Partially Pulled**, a warning; a repository Cancel stopped reads "not pulled: cancelled"; skipped and cancelled rows are not failures, so a summary of only those and successes is **Pulled** and information, and one failure alone is **Pull Failed**.

<a id="it-syn-012"></a>
## IT-SYN-012 — Pull All Repositories

**Where:** `tests/integration/multi-root/pull-all.test.ts:20` · **Covers:** REQ-SYN-012, REQ-SET-002

Runs in the multi-root workspace (`app`, `sdk`, `docs`, each with its own bare remote). The control: three roots, each tracking `origin/main`. Then someone pushes a file to `app`'s remote, `sdk`'s remote is renamed away and `docs` loses its upstream: one Pull All Repositories returns a row per repository in the view's order, `app` at the pushed commit with the file listed, `sdk` failed with git's reason and not moved, `docs` "skipped: no upstream". Last, Pull with no row opens a picker whose first of four items is All Repositories; picking it pulls `docs` to a newly pushed commit. decision 17: with `pullDefault: branchDefault` set on the `app` folder only, Pull All runs `sdk`'s pull with `--rebase` (the default, the control) and `app`'s without (red on `main`, where the folder's value was not read).

```mermaid
flowchart LR
  A["app behind, sdk remote gone, docs no upstream"] --> B["Pull All Repositories"]
  B --> C["app pulled"]
  B --> D["sdk failed, unmoved"]
  B --> E["docs skipped"]
  F["Pull, picker"] --> G["All Repositories first"] --> B
```

<a id="it-syn-020"></a>
## IT-SYN-020 — Update Project over every repository

**Where:** `tests/integration/multi-root/update.test.ts:19` · **Covers:** REQ-SYN-020, REQ-SYN-023

Runs in the multi-root workspace of three repositories (`app`, `sdk`, `docs`), each with its own bare remote. After a control check that three roots with remotes exist: one invocation of Update Project brings all three to the commit someone else pushed. With the `sdk` remote renamed away (unreachable), `app` and `docs` still update and `sdk` stays where it was. A failed `sdk` update leaves a clean tree and no stranded stash. The summary notification itself (the "partially updated" wording) is not asserted here; that is covered by pure tests listed below.

```mermaid
flowchart LR
  A["Others push to app, sdk, docs"] --> B["Run Update Project"]
  B --> C["All three reach their remote"]
  D["sdk remote unreachable"] --> B
  B --> E["app and docs updated, sdk unmoved, clean, no stash"]
```

<a id="ut-syn-013"></a>
## UT-SYN-013 — fetch and pull over all repositories, parallelSyncJobs at a time

**Where:** `tools/update.test.mjs:237` · **Covers:** REQ-SYN-013

Pure tests of the bounded loop Fetch, the automatic fetch, Pull All Repositories and Update Project share (`eachBounded` in `src/core/workspace/pool.ts`) and of the setting's reading (`syncJobs`). The setting reads as 4 when unset or not a finite number, at least 1, at most 16 (17 and 1000 read as 16), and whole; the manifest declares the same default 4, minimum 1 and maximum 16. Seven items held by gates with a limit of 3: the first three start, releasing one starts the fourth, the peak is exactly 3 and the results come back in order; a limit of 1 never has two running. Four items released in the order 3, 1, 0, 2 still return in the items' order. Cancel with two of five running: the two running see the abort and finish, the three queued never start and get the stopped row in their places; a stopped row of `undefined` (Update Project's) leaves them out. Two of four failing: the other two finish first, then the first item's error is thrown. Items with the same store key run one after another in their order beside the others: of four with a limit of 4, `main` and `other` start, the second and third of `main`'s store only as the one before finishes, never two of one store at once; on the code before the key (measured) all four start together. A failure in a store does not stop the next item of that store. `sharedStore` keys a main checkout's `.git` and a submodule's `.git/modules/<name>` (nested and Windows-style too, a submodule of a superproject worktree `.git/worktrees/<wt>/modules/…`, of a worktree of a bare superproject and of a `--separate-git-dir` one) by the superproject's store, folds a lower-case drive letter to upper case, and leaves a repository under a folder merely called `modules` its own. A main checkout opened through a symbolic link and its worktree found by its real path (laid out on disk as git writes them, no git run) get different `commonDir`s from discovery but one `storeOf`; on the key of `adc4f0cb` (no realpath, measured) the store and the layout cases fail. With the limit ignored and errors swallowed (measured), four of the seven fail.

<a id="it-syn-013"></a>
## IT-SYN-013 — fetch and pull over all repositories in parallel

**Where:** `tests/integration/multi-root/parallel-sync.test.ts:22` · **Covers:** REQ-SYN-013

Runs in the multi-root workspace (`app`, `sdk`, `docs`, each with its own bare remote). Each root's `remote.origin.uploadpack` is a wrapper script that marks itself running, waits until one more than the limit are running or two seconds pass, and writes the count it saw. `parallelSyncJobs` defaults to 4. With each remote one commit ahead and `parallelSyncJobs` 2, Pull All Repositories goes through the wrapper three times, sees at most 2 and 2 at some point, pulls all three to the pushed commit, and returns a row per repository, each with one file, in the view's order; with 1, the counts are all 1. Fetch with 2 fetches every root's `origin/main` to the pushed commit, at most 2 and 2 at some point. On main's sequential loop (measured) the two cases with a limit of 2 fail, seeing 1, 1, 1. a linked worktree `app/wt183` of `app` (excluded in app's `info/exclude`, on a branch tracking `origin/main`) is opened as a fourth repository with app's `commonDir` and `store`; the wrapper also writes, per fetch, how many were running against the same remote. With 4 jobs, Fetch fetches all four without a failure, at least two at once, but never two of app's remote at once; Pull All Repositories the same, both worktrees at the pushed commit and no error row; Update Project with `README.md` changed differently in both gives each its own change back and leaves no stash; and with `git.run` made to throw for the worktree's pull, Pull All Repositories still returns four rows, the worktree's with that error, and `sdk` is pulled. On the code before the grouping (measured) those four cases fail: 2 of app's remote at once in Fetch and Pull All, the main checkout holding the worktree's change after Update Project, and the throw rejecting the command.

<a id="ut-syn-014"></a>
## UT-SYN-014 — pull with rebase over several repositories as one run

**Where:** `tools/rebase-run.test.mjs:22` · **Covers:** REQ-SYN-014

Pure tests of `src/core/sync/rebase-run.ts`. Only a pull with `--rebase` runs as one run. The record reads `symbolic-ref -q HEAD`, `rev-parse --verify --quiet HEAD`, the upstream, `stash create` and the commit and message of each stash (NUL between them); the snapshot's two trees are read with one `rev-parse` of two revisions (with `--verify`, which takes one, it failed and read as no work: IT-SYN-014 found it). A finished repository goes back with the new tip and the work found kept first, a compare-and-swap `update-ref` of its branch, `reset --hard` and `stash apply --index` of the snapshot; with no work before, nothing is applied; with no work now, nothing is kept for it; a repository as it was gets no step; after an abort only the work is put back. It is left alone, with its reason, when another branch is checked out, its branch or its files changed after its pull, the abort left it elsewhere, or it was on no branch. Continue is held back by every repository that still has a conflicted file, one line each. The reset passes `--no-recurse-submodules`; `overwrittenUntracked` finds an untracked path the old commit tracks, a file where it tracks a directory, a directory over tracked files, and (re-review of d0949a0e) a file or symbolic link `d` where it tracks `d/x`, and nothing else; with `core.ignorecase` it finds `CASE` against a tracked `Case`, and without it does not; `markerFiles` names each file `diff --cached --check` finds a leftover conflict marker in, once, and ignores whitespace; `stashChange` tells git's autostash (by id) from an entry added or removed, and `strandedAutostash` returns only git's autostash.

<a id="it-syn-014"></a>
## IT-SYN-014 — Pull All Repositories with rebase as one run

**Where:** `tests/integration/multi-root/pull-rebase-run.test.ts:23`, `tests/integration/default/log-run-ref.test.ts:16` · **Covers:** REQ-SYN-014

Runs in the multi-root workspace. Each of `app`, `sdk` and `docs` gets a commit of its own and a commit pushed to its remote from a clone: in `app` a new file (a clean rebase), in `sdk` and `docs` `conflict.txt`, which the local commit adds too (a conflict). Each also has uncommitted work: a staged and a further unstaged change to one file, and an untracked file. An upload-pack wrapper counts the fetches running at once, as in IT-SYN-013; the warning dialog is replaced by a recorder. Pull All Repositories (rebase with autostash) fetches three times with at least two at once, returns `app` not conflicted and `sdk` and `docs` conflicted, leaves `app` rebased and the other two stopped in their rebase, and shows one warning naming `sdk: conflict.txt` and `docs: conflict.txt`. Continue returns *blocked*, names both again and continues nothing. Cancel leaves no repository out, and every repository has, read with git from outside the extension, its branch, commit, staged diff, unstaged diff, untracked file, stash list and status as before the pull; `app`'s rebased tip is held by a kept ref. Update Project with the update method *Rebase* does the same, and Cancel puts all three back. With `sdk` resolved and staged, Continue is still *blocked* by `docs` alone and `sdk` stays stopped; with both resolved it returns *done*, every repository is on top of its upstream with its work back, no stash entry is left, and `sdk` has its resolution. On the code before (measured) the first case fails: the two conflicts are error rows and the Cancel command does not exist. Further cases, each red on 741f4e48 (measured) and asserted with git from outside: Continue with `sdk`'s conflict staged with its markers is *blocked* and names the file; with both resolved and an unstaged change in `sdk`, Continue returns *failed* with git's words and never an empty list; a stash entry pushed in `sdk` during the stop is named as added during the pull. With the other two in step with their remotes: `app` in a rebase of the user's own is skipped by Update Project in rebase mode, and neither Continue nor Cancel touches the rebase or its resolution; an untracked `other211.txt` written after the pull deleted it makes Cancel leave `app`, naming the file, which keeps its text; with `submodule.recurse=true`, uncommitted work in a submodule survives Cancel; after `gc --prune=now` Cancel still gives `app` its work back, and no `refs/gongjubao/run/` ref is left; an intent-to-add file makes Pull All skip `app` unpulled; Update Project in rebase mode reports git's autostash it could not apply as the row's stranded stash, and Pull All Repositories does the same (re-review of d0949a0e; red on d0949a0e); a pull that leaves a half-made rebase is an error row and no conflict, and Cancel names git's autostash (t1c).

The default workspace runs a second describe, in `tests/integration/default/log-run-ref.test.ts`. It makes a `git stash create` snapshot held by `refs/gongjubao/run/<ms>-<n>`, as a run does. The control is git's own `--all`, which walks the snapshot and its index commit. The Log's rows must equal `--all` with that ref excluded, with `log.showAgentCheckpoints` off and on: the run ref is hidden always, the agent checkpoint refs only while the setting is off. With a ref named `refs/gongjubao` in the way of every kept ref, Cancel leaves the finished repository at the tip the pull gave it and says that a kept ref could not be written (on the code before, the branch moved with nothing kept). With `sdk` and `docs` stopped and uncommitted work in `sdk` from before the pull, edits are made in `sdk` at the stop: one unstaged, one file with a staged version and another on disk, and one in the conflicted file. Cancel gives the work from before back, backup refs hold each of the four texts and not the work from before, one warning says that edits were discarded in `sdk`, and nothing is copied in `docs`, which is as git left it. With the ref in the way, `sdk` stays stopped with its edit and `docs` goes back (both cases fail on the code before). With a resolution and another edit staged at the stop, then `git stash pop` or `git cherry-pick -n`, which write `AUTO_MERGE` again with these edits in it, both edits have a copy and the warning names `sdk` (both fail on the code before). With one pull at a time and the fetch of `docs` held by an upload-pack wrapper, `sdk` is continued in a terminal to its second conflict, a resolution is staged and a file goes through the stash; then `docs` goes on, and Cancel keeps a copy of both edits (the run must not read the tree when the last pull ends). A guard that passes there too: an edit at the stop with the text that an `AUTO_MERGE` from before the pull holds has a copy.

<a id="ut-syn-021"></a>
## UT-SYN-021 — the update method

**Where:** `tools/update.test.mjs:37` · **Covers:** REQ-SYN-021

Pure test: the update methods are exactly branchDefault, merge, rebase, and the `gongjubao.updateMethod` setting in `package.json` has the same enum with default `branchDefault`. Rebase and Merge carry the reference IDE's descriptions, read from the setting's `enumDescriptions` through `valueDescription` (*Rebase the current branch on top of incoming changes*, *Merge incoming changes into the current branch*), and the Branch Default description names `pull.rebase`; the table `UPDATE_METHOD_DESCRIPTIONS` in `src/core/sync/update.ts` that the test used to read is deleted. `branchDefault` sends nothing, `rebase` sends `--rebase`, `merge` sends `--no-rebase`. `updateArgs` names no remote or branch: it pulls the branch's own upstream. Its unused target operand was removed, because `pull` forwards operands to its fetch past `--end-of-options` (pullsafe).

<a id="ut-syn-022"></a>
## UT-SYN-022 — the stash an update makes is findable

**Where:** `tools/update.test.mjs:70`, `tools/update.test.mjs:173` · **Covers:** REQ-SYN-022

Pure tests of how the stash made by Update Project is named and found again. The name is `gongjubao: update <repo> <UTC time>` (for example `gongjubao: update app 2026-09-02T08:30:00Z`), so the notification can point at it. `findStash` turns `git stash list` output (real git 2.55 format) into the ref of the entry the extension named, matched on the message and returned as the entry's own `stash@{n}`, not a position. A foreign entry at the same index is not matched, which is the whole reason the entry is named rather than indexed. A stash that could not be restored makes that repository's row not-ok and names the ref with "not restored".

The second block (line 162) pins the corner cases. Empty output finds nothing. A line without a separator is ignored rather than read as a ref. When only someone else's entries exist the answer is "not found", which matters because callers then fall back to a bare `git stash pop` and a wrong "found" would restore someone else's work. Labels with spaces and non-ASCII characters match.

<a id="ut-syn-023"></a>
## UT-SYN-023 — Update Info

**Where:** `tools/update.test.mjs:96`, `tools/update.test.mjs:137` · **Covers:** REQ-SYN-023

Pure tests of the Update Project summary. The title is "Update Project (app)" and the failure title is "Project Partially Updated". When two of three repositories update, the notification is a warning that names the failure as partial rather than counting successes, with one row per repository ("app: 1 file", "docs: already up to date", "sdk: could not resolve host"). All failed is an error, none failed is information and does not use the partial title, and one file is "1 file" while two are "2 files". The second block (line 126) reads what arrived from `git diff --name-status -z`: status-and-path records, the new path of a rename (`R100`) or copy (`C75`), a mixed listing where the three-field rename record must not shift the paths after it, and an empty listing meaning nothing arrived.

It also checks that an update in which every repository failed is titled "Update Failed" rather than "Updated".

<a id="it-syn-030"></a>
## IT-SYN-030 — nothing is pushed unreviewed

**Where:** `tests/integration/default/push.test.ts:20`, `tests/integration/default/push.test.ts:144` · **Covers:** REQ-SYN-030, REQ-SYN-033

Runs in the host against the `scratch` workspace. A control confirms the remote head is readable and level with HEAD. Then a local commit is made and the Push command is started but its review quick pick is never answered: the remote must still be at its old commit. Finally Force Push on `main` (in the default protected list) must return without opening anything and leave the remote untouched. The review quick pick and modal cannot be answered by the test host, so this covers "nothing sent without being asked", not the content of the review.

A third block: with the bare remote holding a tag `v1.0` and `useSafeForcePush` off, Push of `feat` with the target changed to `v1.0` (and *Force push anyway* and *Force Push* answered if asked) must create the remote branch `refs/heads/v1.0` at `feat` and leave the tag. On main the refspec was `feat:v1.0`, and a forced push overwrote the tag. The review lists the commits of the branch when a file (a first push) or a tag has its name, and shows the reason of git in place of "Nothing to push" when git cannot list them.

The second suite ("only the Push row pushes") answers the review by replacing the quick pick: it picks a **commit row** first and dismisses the second showing. The review must come back once and the remote head must not move. Before 2026-10-08 any row other than the two settings rows started the push, so a commit row pushed the whole branch. One more: a second remote `other` one commit behind while `origin/main` (the upstream) has everything (the control); the review for `other` lists the commit `not on other`. It failed on a961c294, which listed upstream..main, nothing.

A fourth block (`push-held.test.ts`) puts a pre-push hook that leaves `sleep 20 &` in the repository and pushes with the progress notification replaced, cancelling it once the remote has moved. The push must be reported as *Pushed main to origin.* and the whole command must end within 10 s. Red on bacf9ca6: nothing was said, because the cancel after git's exit was reported as a cancel. Cancel comes when the executor reports that git has ended and its output is still held, so this case does not use the question to the remote. More cases of this block fix where Cancel comes. A `post-receive` hook of the remote that sleeps 20 s holds git after the remote moved: Push must say *Pushed main to origin. Cancel came too late to stop it. Fetch to see the push here.* A `pre-receive` hook that sleeps holds git after it sent the commits: the remote does not move, and the warning must say *The push was cancelled, but origin may already have the commits. Fetch to find out.* With a push URL that is another server than the fetch URL, and the commit on the fetch URL only, the warning is the same. A pre-push hook that sleeps holds git before it sends anything (the control): nothing is said. In one case the read of the commit before the push never answers: Cancel must end Push within 10 s, that read gets the Cancel, the remote does not move, and the next push of the repository runs (red on c8dc8284: Push never ended). Red on d48d644c: nothing was said in the first three, and the case with `sleep 20 &` failed in the same way when Cancel came before git's exit.

A commit made on the branch while the push ran does not change the answer: the pushed commit is read just before git starts (red before: the warning). Four cases are about the question to the remote. With *Current Branch* chosen under Push tags, the answer is the warning, although the branch moved. Over an ssh push URL (a program named `ssh` that writes down its call and runs git here), the question must keep the options of `core.sshCommand`, add `BatchMode=yes` and have an empty `GIT_ASKPASS`, and the push itself must not have `BatchMode`; the message leaves out the sentence about Fetch, as the fetch URL is another one. When a process outside git's group holds the output of the question for 30 s, the warning must come within 15 s (the limit is 5 s). A pre-push hook that prints *Total 5 tests* and is then cancelled gives no message, as git sent nothing. All four were red on 645dc60e.

A fifth block (psh229): `other` tracks `origin/other` and gets a commit without being checked out; `main` gets one too. Push with the Log chip's argument `{ name: 'other', kind: 'localBranch' }`, the review answered Push, moves the remote's `other` to that commit and leaves the remote's `main`, the local branches and tags, HEAD, the index and the working tree as they were. Force Push with the same argument after `other` is rewritten lands the rewrite with `--force-with-lease` and never `--force`, the refspec `refs/heads/other:refs/heads/other`; when the remote's `other` then moves without a fetch here, the next forced push of a rewrite is refused (*Could not force push*) and the remote keeps the other commit. Red on c9b15a58: *Pushed main to origin.*, and the force push was refused as `main` is protected. The review's title is *Push other — <repository>*. With `other` checked out, Force Push on the `main` chip is refused as protected before any review. A branch `fresh` with no upstream, while `main` has one, gets the *Set the upstream* row and the push sets `fresh@{upstream}` to `origin/fresh`. A rejected push of `other` (the remote moved on) says *origin has commits other does not. Check out other and update it, then push again, or force push it.* with the one button *Force push anyway*. Red on 7ab31458: the title *Push — workspace* and the *Update and try again* text; the protected and upstream cases failed with those two lines of the push reverted.

```mermaid
flowchart LR
  A["Local commit made"] --> B["Run Push, review left open"]
  B --> C["Remote unchanged"]
  D["Run Force Push on main"] --> E["Refused before any prompt, remote unchanged"]
```

<a id="it-syn-032"></a>
## IT-SYN-032 — setting the upstream is offered, and can be declined

**Where:** `tests/integration/default/push.test.ts:327` · **Covers:** REQ-SYN-032

A new local branch `topic` with one commit and no upstream is pushed to the scratch remote, with the review answered by replacing the quick pick and every `git push` recorded through the extension's git observer. Picking **Push** straight away pushes once with `--set-upstream`. Picking the **Set the upstream** row first turns it off and brings the review back; picking **Push** then pushes once, without `--set-upstream`. Before the fix that row was an information line, and picking it started a push that set the upstream.

```mermaid
flowchart LR
  A["Branch topic, no upstream"] --> B["Push review"]
  B -->|"Push"| C["git push --set-upstream"]
  B -->|"Set the upstream"| D["Toggled off, review again"]
  D -->|"Push"| E["git push without --set-upstream"]
```

<a id="ut-syn-030"></a>
## UT-SYN-030 — what a push would send, and where

**Where:** `tools/push.test.mjs:47` · **Covers:** REQ-SYN-030, REQ-SYN-032

Pure tests of the data behind the Push review, and of the ssh command for the question to the remote after a late Cancel: `BatchMode=yes` for OpenSSH, `-batch` for plink, by `ssh.variant` or else by the program's name (a key named `plink_key` changes nothing), and no ssh at all for the variant `simple`. The outgoing-commits query ends options before the range, and has `--` after it, so that a file with the name of the branch is no other reading. Hash and subject are read from git's own NUL-separated records (real git 2.55 output), so a subject with a colon, doubled spaces or a pipe survives intact, a subject that copies a record stays whole, and a row without an object ID or without a subject value is left out. The summary reads "2 commits to origin/main", "1 commit to origin/main" or "Nothing to push to origin/main.", and when the target branch differs it names the target and the push argument is `feature/x:main`. `--set-upstream` appears only when asked for (REQ-SYN-032), and options are terminated before the remote and the refspec. `outgoingArgs(range, remote)` (c1, no tracking ref) puts `--not --remotes=<remote> --not` before `--end-of-options`; without a remote there is no `--not`. Push on a row that names a local branch (`refs/heads/feature/x`) pushes `refs/heads/feature/x:refs/heads/feature/x`, forced with `--force-with-lease` and never `--force`; a remote-tracking ref, a tag, `refs/heads/*`, `refs/heads/-x`, a repository row or no row leaves the checked-out branch (psh229; red on c9b15a58: no `pushedBranch`). A branch named `refs/tags/v9` or `refs/heads/zzz`, or a typed target `refs/tags/v1`, stays under `refs/heads/` on both sides. The upstream read is `for-each-ref --format=<UPSTREAM_FORMAT> --end-of-options refs/heads/<b>`, none for a branch named `HEAD` (git answers it with the checked-out branch's upstream); `hasUpstream` is true only with a tracking ref.

<a id="ut-syn-031"></a>
## UT-SYN-031 — pushing tags

**Where:** `tools/push.test.mjs:31` · **Covers:** REQ-SYN-031

Pure test: the push tag modes are off, currentBranch and all, each labelled, and a push built with no tag choice has neither `--tags` nor `--follow-tags`, so off is the default. `all` maps to `--tags`, `currentBranch` to `--follow-tags`, `off` to nothing.

<a id="ut-syn-033"></a>
## UT-SYN-033 — protected branches

**Where:** `tools/push.test.mjs:154` · **Covers:** REQ-SYN-033

Pure test of the protected-branch list. With `main` and `release/*`, force push is not allowed on `main` or `release/1.0` and allowed on `feature/x`. The manifest's default list is non-empty and protects `main`. A broken pattern (an empty string, or `release/**`) is reported individually and skipped while valid ones (`main`) still protect. The skipped message reads "Skipped invalid protected branch pattern 'release/**': ...". A detached HEAD (no branch name) is treated as unprotected.

<a id="ut-syn-034"></a>
## UT-SYN-034 — force push is safe by default

**Where:** `tools/push.test.mjs:192` · **Covers:** REQ-SYN-034
 On git 2.29.3 (oldgit) `forceIfIncludesUnavailable` gives the message naming 2.30, the running version and the setting that turns it off; on 2.30, 3.0 and an unknown version it gives nothing, since git says so itself.
Pure test of force push. A forced push uses `--force-with-lease --force-if-includes` and never `--force`; with safe force switched off it uses `--force-with-lease` alone, still never `--force`. The manifest ships `useSafeForcePush` as true. A push without force asked for contains no force flag. The confirmation names remote and branch, says it may overwrite commits at the remote and ends with "Are you sure you want to proceed?". It also states which of the two it will do: the default says it is refused if the remote has commits the branch does not include, the lease-only variant says a fetch lets it overwrite.

<a id="it-syn-035"></a>
## IT-SYN-035 — Force Push keeps a commit it has only fetched, never integrated

**Where:** `tests/integration/default/push.test.ts:387` · **Covers:** REQ-SYN-034

Alice pushes `feature`; Bob, a second clone of the bare remote, pushes a commit on it; Alice rewords her commit, and the automatic fetch (`fetcher.tick()`) moves her `origin/feature` to Bob's commit (the control). Force Push from Alice, answered *Push* and *Force Push*, must leave the bare remote's `feature` at Bob's commit, and the confirmation's detail must name "BOB WORK" among the commits it would drop. On main the push overwrote it: `--force-with-lease` compares only with the fetched ref. The refused push then shows "Could not force push: origin/feature has commits that were fetched but are not in what you push (--force-if-includes)", and no "has commits … does not" rejection question (pushmsg; before, it asked that and offered Force Push again). A second case: the remote with `receive.denyNonFastForwards=true` refuses the force push (feature does not move, the control); the error reads "Could not force push: … (non-fast-forward)." and no rejection question is asked (the review's case 10; before, it asked it and looped). A third case: a pre-receive hook that prints "POLICY: no rewrites on feature" and refuses; feature does not move (the control), and the error is "Could not force push: feature -> feature (pre-receive hook declined). The remote said: POLICY: no rewrites on feature" (case 12; before, the hook's reason was not shown). A fourth: the review's hostile hook (`tests/fixtures/hostile-hook.sh`) refuses; the one error shows its POLICY line (the control) with no match for VS Code's link pattern and no control, zero-width or bidi character (msgsafe; before, its markdown command link reached `showErrorMessage` unchanged). A later case (msgsafe re-review 1) has a pre-receive hook print a markdown command link and refuse a force push: the hook's line must reach the progress notification (the control) with no link left in any reported text. Since 2026-10-27 the first stderr line blocks the host for 500 ms, as the busy 0.11.4 release run did, so git's later lines arrive in one chunk; before `progressLines` the progress took each chunk's last line and the hook's line was lost.

<a id="ut-syn-036"></a>
## UT-SYN-036 — a rejected push

**Where:** `tools/push.test.mjs:247` · **Covers:** REQ-SYN-036
 A force push's own refusals (pushmsg, git 2.56 output made on purpose): `(stale info)` is the lease, `(remote ref updated since checkout)` the includes check, and neither `(non-fast-forward)` nor `(fetch first)` is either; the lease's message names the remote branch and `--force-with-lease` ("differs from what was last fetched, or was never fetched"); `rejectionReason` reads git's own reason from a `[rejected]` or `[remote rejected]` line, `main -> main (non-fast-forward)` for a remote's own rule, and nothing from another failure; `remoteLines` reads a pre-receive hook's two `remote:` lines without git's padding, drops a colour sequence, stops at 10 lines, and finds nothing in a plain error. The tracking ref for the dropped-commits list follows git's mapping: an upstream `origin refs/heads/main refs/remotes/up/main` gives `refs/remotes/up/main`; another target gives the ref where the fetch refspec of the remote puts it, also when it is not there yet; a branch that no refspec has, or that a negative one leaves out, gives nothing.
Pure test of how a rejected push is recognised and answered. Git's non-fast-forward refusal is recognised in its "fetch first", "Updates were rejected" and "stale info" forms, and a different failure (or empty text) is not. On an ordinary branch the choices are Update then Force, in that order. On a protected branch (`main`, or `release/1.0` under `release/*`) Force is absent rather than offered and refused. Update is always first and always present for the checked-out branch, so a caller that takes the first choice can only ever update and nothing can auto-force. For a branch that is not checked out (psh229) Update is absent: only Force on `feat`, nothing on `main`, and the text reads "origin has commits feat does not. Check out feat and update it, then push again, or force push it.", without the force clause on `main`. `progressLines` reports every line of a rejected push's stderr (git 2.56 output, the hook's two lines among them), in order and trimmed, with `\r`-redrawn percentages as their own lines, both from one chunk and from three split mid-percentage and mid-line; the control is `lastLine` of the one chunk, which is the verdict, not the hook's line. `rejectionReason` reads 200 000 empty lines before the `[rejected]` line one time.

<a id="it-syn-039"></a>
## IT-SYN-039 — Commit and Push pushes the committed branch, and only to the ref it tracks

**Where:** `tests/integration/default/push.test.ts:642` · **Covers:** REQ-SYN-037

`other` exists at the remote and has a local commit the remote lacks; `feat` tracks `origin/feat`; the scratch repository sets `push.default=matching`, and `commitAndPush.pushDialog` is `protectedOnly` (`feat` is not protected), so it pushes at once. Commit and Push of a staged file on `feat` must bring the remote's `feat` to the new commit and leave the remote's `other` where it was. On main the bare `git push` published `other` too. A second case (the review of the first fix): with a `fork` remote and `remote.pushDefault=fork`, Commit and Push must not reach origin. Where git names no push target (a git before 2.98 with `push.default=simple`, or a fork with no fetch refspec), the review opens (under `never`: no push target wins over the setting). Where git names one (`push.default=current`, or git 2.98), the one push goes to `feat` of the fork, and nothing else is there. The first fix pushed to the upstream's remote, origin. A third case (decision 5A): with the new key unset and a leftover pair `showPushDialogForCommitAndPush: true`, `showPushDialogOnlyForProtected: true` in the workspace's `settings.json`, Commit and Push on the unprotected `feat` pushes at once and opens no review, as the old code did. The first two cases are red on `main`, where `commitAndPush.pushDialog` was not declared.

<a id="ut-syn-037"></a>
## UT-SYN-037 — whether Commit-and-Push stops to review

**Where:** `tools/push.test.mjs:352` · **Covers:** REQ-SYN-037

Pure test of `shouldReviewPush` (decision 5A: one choice). The manifest ships `commitAndPush.pushDialog` with the values `always`, `protectedOnly`, `never` and the default `always`, and no `showPushDialogForCommitAndPush` or `showPushDialogOnlyForProtected`. `always` reviews every branch; `protectedOnly` reviews a protected branch and not an unprotected one; `never` reviews none. Red on `main`, where the two booleans were declared. UT-SET-010's converter case maps the old pair's four combinations as the code applied them.

<a id="ut-syn-038"></a>
## UT-SYN-038 — Push All up to Here…

**Where:** `tools/publish.test.mjs:34` · **Covers:** REQ-SYN-038

Pure test. The request for a commit is the ordinary push request with the commit hash as source and `main` as target, producing `push --progress --end-of-options origin 497b7e3:refs/heads/main` (one push path, a refspec). The review range is `origin/main..<commit>`, so only ancestors the target lacks are shown. Using the real commit-menu logic: the row is disabled with the reason "497b7e3 is already on the remote branch, so there is nothing to send." when the commit is already pushed, and disabled off the current branch; it is enabled for an unpushed commit of the current branch (the control); and merge commits and protected branches do not disable it.

<a id="it-syn-043"></a>
## IT-SYN-043 — Push All up to Here…

**Where:** `tests/integration/default/publish.test.ts:55` · **Covers:** REQ-SYN-038

Real remote in the host. Four unpushed commits are made, the remote is set to the seed commit, and the command runs on the second commit with the review quick pick answered with its first row (Push). The remote-tracking ref and the remote's own `main` must be at the second commit, two commits remain unpushed, and local HEAD has not moved. A second case runs the command on an already-pushed commit and asserts the remote is unchanged and the review asked at most one question. Two more (c1, no tracking ref): a new branch `fresh` from `main`, which origin has, with commits f1 and f2 and no `origin/fresh` (the control); Push All up to f1 lists only f1, and a plain first push lists f2 and f1. dfc97c17 listed `seed` as well, which the remote has (its whole history); 8a71fdec listed nothing. The project's N3 on log160: run as from the palette on a commit of a branch `ahead` one commit past `main` (a fast-forward for the remote's `main`), it says *Commit <hash> is not in the current branch* and the remote's `main` stays at the seed. Failed on the code before: nothing was said and the push went through.

```mermaid
flowchart LR
  A["4 unpushed commits"] --> B["Push All up to Here on commit 2, accept review"]
  B --> C["Remote main = commit 2"]
  B --> D["2 commits left unpushed, HEAD unmoved"]
  E["Command on an already-pushed commit"] --> F["Nothing sent, at most one question"]
```

<a id="ut-syn-039"></a>
## UT-SYN-039 — Add Commits to Remote Branch…

**Where:** `tools/publish.test.mjs:84` · **Covers:** REQ-SYN-039

Pure test of the plan. The picker lists remote branches (`origin/main`, `origin/feature`) but not `origin/HEAD`, local branches or tags, and nothing when no remote branches were fetched. The plan is three steps in measured order: `worktree add -q --detach` at the remote branch, `cherry-pick` of the commits in the worktree, and `push origin HEAD:refs/heads/feature` from the worktree; the worktree is detached so no local branch is created. Cleanup is abort first, then `worktree remove`, neither with `--force`. The worktree path is under the given storage, named `publish-<timestamp>` with no colons. The confirmation says the commits arrive as copies with new hashes (singular and plural wording). The conflict report names the commit and the remote branch, says nothing was added and that the branch is one the user has not checked out.

```mermaid
flowchart LR
  A["add-worktree detached"] --> B["cherry-pick"]
  B --> C["push HEAD to remote branch"]
  B -.->|"conflict"| D["abort"]
  C --> E["remove worktree"]
  D --> E
```

<a id="it-syn-044"></a>
## IT-SYN-044 — Add Commits to Remote Branch…

**Where:** `tests/integration/default/publish.test.ts:195` · **Covers:** REQ-SYN-039

Real remote in the host, with the branch picker and confirmation answered by the test. Case one: two commits are added to `origin/feature`; both appear on the remote branch, their hashes differ from the originals, local HEAD and tree are unchanged, the confirmation text mentioned "new hashes", and the repository has the same number of worktrees as before. Case two: the remote branch has diverged so the cherry-pick conflicts; afterwards the worktree list, HEAD and tree are unchanged, the remote branch has not moved and an error was shown. Case three: a `pre-push` hook leaves an untracked `stray.txt` in the temporary worktree, so git refuses to remove it; the worktree is still listed, `stray.txt` is still in it, and an error names its path. It failed on cf380fcb, which ran `rm -rf` on the folder after git refused.

```mermaid
flowchart TD
  A["Choose commits and origin/feature"] --> B["Confirm copies"]
  B --> C{"Cherry-pick applies?"}
  C -->|"yes"| D["Remote branch gets copies, HEAD and tree unchanged"]
  C -->|"no"| E["Error shown, remote branch unmoved"]
  D --> F["Worktree count back to before"]
  E --> F
```

<a id="ut-syn-040"></a>
## UT-SYN-040 — credentials are the platform's business, not ours

**Where:** `tools/push.test.mjs:384` · **Covers:** REQ-SYN-040

A static scan of every source file under `src/`: no input box is created with `password` set to anything but `false` (also a quoted key or the shorthand `{ password }`), except the one for Open Pull Request's host token in `src/history/pull-request.ts` (REQ-EDT-057), which must store through `this.secrets.store` and never through `globalState`, `workspaceState` or a file, whose typed value is used only by the check and `secrets.store`, and whose stored value, read through `secrets.get`, goes only to `apiRequest`, which puts it only in the Authorization header; every key written to `globalState`, `workspaceState` or storage is free of words like pass, secret, token, credential, auth (and the commit draft key does exist); and no code sets `credential.helper=` to an actual value (an empty value that disables a helper is allowed).

<a id="ut-syn-041"></a>
## UT-SYN-041 — a missing credential fails, it does not hang

**Where:** `tools/push.test.mjs:443` · **Covers:** REQ-SYN-041

Pure test of the environment built for every git call: `GIT_TERMINAL_PROMPT` is `0` for both read and mutate intents, and a call site that passes its own environment with `GIT_TERMINAL_PROMPT=1` cannot turn it back on.

<a id="it-syn-041"></a>
## IT-SYN-041 — a credential prompt never outlives the git that opened it

**Where:** `tests/integration/default/askpass.test.ts:19` · **Covers:** REQ-SYN-041

Real git against a local HTTP server that answers 401. With no askpass, `ls-remote` fails at once with an authentication error (the control). With an askpass that writes its pid, ignores SIGTERM, holds none of git's pipes and waits 30 s: cancelling the run through the extension's executor ends the askpass too, and so does disposing an executor while it is open (the extension deactivating). On main both left the askpass running: the cancel's SIGKILL was dropped once git had closed, and `dispose` sent SIGTERM only.

<a id="it-syn-002"></a>
## IT-SYN-002 — the automatic fetch updates refs unasked and never holds the repository

**Where:** `tests/integration/default/auto-fetch.test.ts:21` · **Covers:** REQ-SYN-002

Cases against the scratch repository and its on-disk remote. First the acceptance: a branch is pushed to the remote and its remote-tracking ref deleted locally; one automatic period brings the ref back at the pushed commit. Then the stall (audit S7): the remote is pointed at an `ssh` URL whose transport never answers. A period started with a short deadline is cancelled at that deadline rather than waiting for ever; a second period started while the first runs returns at once instead of queueing behind it; and afterwards a mutating command in the same repository completes, which is the proof the repository's queue was freed. The remote is restored either way. One more (S1 B): with `remote.origin.prune` set and no `pruneTags`, a local tag nobody pushed survives an automatic fetch and the user's Fetch; with `remote.origin.pruneTags` set too, the user's Fetch deletes it (red while `--no-prune-tags` was passed, which kept it). (red on `main`, green after): with a leftover `gongjubao.fetchTags: never` in the workspace's `settings.json`, Fetch brings a tag the remote has on HEAD (on `main` it passed `--no-tags`), and with `remote.origin.tagOpt=--no-tags` it does not (the control); an interval of 0 fetches nothing in a period (on `main`, 0 became 60 s and it fetched), the default interval does (the control); and a leftover `autoFetch.enabled: false` in `settings.json` fetches nothing, alone or beside `intervalSeconds: 600` (B2: the branch before the fix fetched with the pair, which on `main` fetched never), while `intervalSeconds: 600` alone fetches (the control). Two more, with the Log resolved against a stub view that records what it posts: after one period to settle the refs, an automatic period that rewrites `FETCH_HEAD` (the control: it fetched) and moves no ref posts nothing to the Log, no `busy`, `graph` or `settings` (this passed before the fix too); and a period that brings a branch only the remote has redraws the rows (`graph`) without `busy: true`, the webview's dim and overlay (red first: the redraw posted `busy: true`). One more (a): a period shows no progress about fetching (red first: `Fetching in the background` in the status bar), and the user's Fetch shows its notification (the control). One more (d): with `log.initialPageSize` at 3 and a second page shown (6 rows), a ref moved outside VS Code makes a quiet reload that sends all 6 rows, marked `keep` (red first: it sent the first 3 only).

```mermaid
flowchart LR
  A["Remote has a branch the clone does not track"] --> B["One automatic period"] --> C["Tracking ref at the pushed commit"]
  D["Remote whose transport never answers"] --> E["Period with a short deadline"]
  E --> F["Second period returns at once"]
  E --> G["Cancelled at the deadline"] --> H["A mutating command completes"]
```

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| IT-SYN-003 | REQ-SYN-002 | the second half of the auto-fetch acceptance, presumably the untrusted-workspace or no-credential-prompt case; the requirement does not say which (header comment only) |
| IT-SYN-010 | REQ-SYN-010 | a real Pull whose Git console entry shows each option as its documented flag (header comment only) |
| IT-SYN-011 | REQ-SYN-011 | a real Pull with uncommitted changes showing the three-way Smart/Force/Don't choice (header comment only) |
| IT-SYN-021 | REQ-SYN-021 | each update method run against a real repository and the setting honoured |
| IT-SYN-022 (the rest) | REQ-SYN-022 | the notification naming the stash entry, and the case where restoring fails |
| IT-SYN-023 | REQ-SYN-023 | the Update Info summary in the host: files grouped by repository with a diff (only the roots' heads are asserted by IT-SYN-020) |
| IT-SYN-024 | REQ-SYN-023 | one of three roots failing reports two successes and one failure with its error |
| IT-SYN-031 | REQ-SYN-031 | the push surface offering off, Current Branch and All in a real push |
| IT-SYN-033 | REQ-SYN-033 | force push disabled on `main` and `release/1.0`, enabled on `feature/x`, in the host (only the `main` refusal is asserted in IT-SYN-030) |
| IT-SYN-034 | REQ-SYN-033 | second host-level protected-branch case (requirement does not say which) |
| IT-SYN-036 | REQ-SYN-035 | the force confirmation names remote and branch |
| IT-SYN-037 | REQ-SYN-036 | a rejected push offers exactly Update and Retry, Force, Cancel |
| IT-SYN-038 | REQ-SYN-036 | force absent after a rejection on a protected branch |
| IT-SYN-039 | REQ-SYN-037 | Commit-and-Push honouring the two push-dialog settings in the host |
| IT-SYN-042 | REQ-CMT-075 (a requirement of the commit area, not REQ-SYN-042) | Commit and Push across two repositories pushes both, and with one remote unreachable the other still pushes (`tools/multi-commit.test.mjs` says it does not exist) |

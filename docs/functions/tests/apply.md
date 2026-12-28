# Merge, rebase, cherry-pick and revert — tests

Back to [the reference](../REFERENCE.md#merge-rebase-cherry-pick-and-revert).

All unit tests are in `tools/apply.test.mjs` and check pure argv builders and label tables in `src/core/apply/`. The only host test is `tests/integration/default/apply.test.ts`, which drives real git.

<a id="ut-apl-001"></a>
## UT-APL-001 — the merge options

**Where:** `tools/apply.test.mjs:36` · **Covers:** REQ-APL-001

Checks the merge option table. There must be exactly seven options, in order: `--no-ff`, `--ff-only`, `--squash`, `-m`, `--no-commit`, `--no-verify`, `--allow-unrelated-histories`. Each carries the specification's description of its effect and none contains `--`. Choosing options must produce the matching flags (`--no-ff`; `--squash --no-verify`). `-m` is emitted only together with its value, so a bare `-m` cannot swallow the branch name. Contradicting pairs are named. `--end-of-options` is placed before the branch, so a branch named like a flag cannot be read as one.

```mermaid
flowchart LR
  A["MERGE_OPTIONS table"] --> B["Seven flags in order"]
  A --> C["Descriptions are prose, not flags"]
  D["mergeArgs with options"] --> E["Flags in table order"]
  E --> F["--end-of-options before branch"]
  D --> G["-m only with a non-empty message"]
  H["conflictingMergeOptions"] --> I["Pairs such as ffOnly and noFf"]
```

<a id="ut-apl-010"></a>
## UT-APL-010 — the rebase options

**Where:** `tools/apply.test.mjs:98` · **Covers:** REQ-APL-010

Checks the rebase option table: eight ids in the specified order (`onto`, `interactive`, `updateRefs`, `rebaseMerges`, `switchBranch`, `keepEmpty`, `root`, `autosquash`). `--rebase-merges` must read "Recreate commits topology" and the text "Preserve merges" must appear nowhere. Flag options become flags; `switchBranch` produces nothing; `onto` becomes `--onto <base>` when given. The branch to rebase is appended after the upstream. A second block: `unavailableReason` refuses `--update-refs` on a git older than 2.38 with a sentence naming both versions, allows 2.38 and later, leaves every other option alone, and treats an unknown version as no reason. A third block: `editorCannotShowMerges` refuses the interactive option together with `rebaseMerges`, and only that pair.

<a id="ut-apl-020"></a>
## UT-APL-020 — cherry-picking in order

**Where:** `tools/apply.test.mjs:264` · **Covers:** REQ-APL-020

Checks the argv that sorts a selection (`rev-list --no-walk=sorted --reverse --end-of-options ...`), that a selection is applied by a single `cherry-pick` invocation, and that progress text renders as "Cherry-Picking 'fix the thing' (2/3)". It does not run git; the real ordering is in [IT-APL-002](#it-apl-002).

<a id="ut-apl-021"></a>
## UT-APL-021 — the cherry-picked-from trailer

**Where:** `tools/apply.test.mjs:286` · **Covers:** REQ-APL-021, REQ-APL-022, REQ-APL-023

`-x` is passed only when `reference` is set. The trailer text is `(cherry picked from commit <40-char sha>)`. `referenceByDefault` is checked for the enum: `protectedBranches` follows whether a picked commit is on a protected branch, `always` is on and `never` is off whatever that says, an unset setting follows the condition, and the old booleans `true` and `false` still win in both directions. A further case checks `pushedToProtected`, which reads "protected" from the remote branches that hold a picked commit: `origin/main` with `origin/HEAD` is protected, `upstream/release/2.0` is protected (only the first path segment, the remote, is removed), `origin/feature/x` with `origin/HEAD` is not, and an empty list is not. `remoteBranchesContainingArgs` (the `for-each-ref --contains` argv) is not asserted here; [IT-APL-021](#it-apl-021) runs it against real git. The same describe also holds the check that an empty pick is skipped (`--empty=drop` on git 2.45 and later, never `--allow-empty`, and no `cherryPick.onEmpty` declared; REQ-APL-022), that `--empty=drop` is left out on git 2.25, 2.29 and 2.44 and when the version is unknown (git refuses it there with a usage error, red before the fix), continue and abort labels for a cherry-pick from the indicator's table (REQ-APL-023), and the argv for applying only selected files (REQ-APL-024).

<a id="it-apl-021"></a>
## IT-APL-021 — the cherry-picked-from line, by default only for a pushed protected commit

**Where:** `tests/integration/default/cherry-pick-suffix.test.ts:17` · **Covers:** REQ-APL-021

Real VS Code with a real remote (the test pushes to `origin`; I did not confirm which fixture workspace configures it). Before each case `gongjubao.protectedBranches` is set to `picked-*` (globally), so only a branch this test creates is protected and the remote's `main` is never touched; afterwards the settings are cleared, `main` is reset to where it began, and the side branch and the remote branch `picked-from` are deleted. Each case makes a commit on a branch `side`, optionally pushes it to `origin` as `picked-from`, returns to `main` and runs `gongjubao.cherryPick` on it, then reads the new HEAD's message.

| Case | Setting | Commit pushed to `picked-from` | Expected |
|---|---|---|---|
| Protected on the remote | default (`protectedBranches`) | yes | `(cherry picked from commit <40 hex>)` is in the message |
| Only local (the control) | default | no | no `cherry picked from` line |
| `always` | `always` | no | the line is added anyway |

The second case is the one the old boolean default (`true`, a line on every pick) would have failed. The `never` value, a boolean saved by an older version, and a commit held by several remotes are not driven.

```mermaid
flowchart LR
  A["Commit on side"] --> B{"Pushed to origin/picked-from?"}
  B -->|"yes"| C["Cherry-pick onto main, protectedBranches"]
  B -->|"no"| D["Cherry-pick onto main"]
  C --> E["Message has the line"]
  D --> F{"Setting"}
  F -->|"default"| G["No line"]
  F -->|"always"| E
```

<a id="it-apl-022"></a>
## IT-APL-022 — an empty cherry-pick is skipped (git 2.45 and later)

**Where:** `tests/integration/default/cherry-pick-suffix.test.ts:77` · **Covers:** REQ-APL-022 (decision 9)

Real VS Code and git. A commit on `side` adds `same.txt`; `main` gets a commit with the same change. With a leftover `gongjubao.cherryPick.onEmpty: createEmpty` in the workspace's `settings.json` (read back first, the control that the file was read), `gongjubao.cherryPick` on the side commit leaves no `CHERRY_PICK_HEAD` and makes no commit. Red on `main`, where `createEmpty` passed `--allow-empty` instead of `--empty=drop` and git stopped on the now-empty pick. It runs on the machine's git (2.56); below 2.45 the flag is not passed and git stops instead (UT-APL-021's version cases; the git side probed by hand on 2.25.0 and 2.44.4).

<a id="it-apl-001"></a>
## IT-APL-001 — the Merge dialog runs the options that were picked

**Where:** `tests/integration/default/merge-dialog.test.ts:22` · **Covers:** REQ-APL-001, REQ-APL-002

Real VS Code against the scratch repository. **Merge into Current** (`gongjubao.mergeIntoCurrent`) runs on a `feature` branch, as a branch row or ref chip runs it, and the *Add Merge Options* pick is answered by the test. Each case reads two things: the `git merge` argv the Git console records (`repositories.git.observe`), which is REQ-APL-001's acceptance, and the effect on the repository. No option merges diverged histories with a merge commit (`merge --end-of-options feature`). `--no-ff` makes a merge commit where a fast-forward was possible. `--ff-only` refuses diverged histories and HEAD stays. `--squash` stages `feature.txt`, commits nothing and leaves no `MERGE_HEAD`. `-m` asks for the message and the merge commit carries it; Escape on that prompt runs no merge (the control). `--no-commit` leaves `MERGE_HEAD` with HEAD unchanged. `--no-verify` merges past a `pre-merge-commit` hook that exits 1; the control, without the option, shows the hook stops the merge. `--allow-unrelated-histories` merges an orphan branch; the control shows git refuses it without the option. *Create a merge commit* with *Merge only if it can be fast-forwarded* is refused by name (*contradict each other*) and no merge runs; Escape on the options runs none. REQ-APL-002 through the same command: a branch HEAD already contains is reported as *Branch 'feature' is already merged*, no `git merge` runs, the options are never asked for and HEAD stays. With three defects planted in `ApplyOperations.merge` (options not passed to the argv, the probe ignored, the contradiction check skipped) nine of the twelve cases failed; the three that passed depend on none of those lines.

```mermaid
flowchart LR
  A["Merge into Current on feature"] --> BHEAD contains feature?
  B -->|"yes"| C["Already merged, no git merge"]
  B -->|"no"| D["Add Merge Options pick"]
  D -->|"contradicting"| E["Refused, no git merge"]
  D -->|"options"| F["git merge with the flags"]
  F --> G["Repository shows each flag's effect"]
```

<a id="it-apl-002"></a>
## IT-APL-002 — applying somebody else's work

**Where:** `tests/integration/default/apply.test.ts:24` · **Covers:** REQ-APL-002

Three cases against a real repository in the test host. The option dialogs cannot be answered there, so the cases exercise git behaviour the commands rely on, not the commands' UI.

1. Already merged: a branch at the same commit passes `merge-base --is-ancestor` (exit 0). After the branch gets its own commit the probe fails (exit 1). This copies the probe's logic into the test; it does not call `gongjubao.merge`. The command's own path, message and no merge, is [IT-APL-001](#it-apl-001)'s last case.
2. Ordering: three commits with distinct committer dates are listed in scrambled order to `rev-list --no-walk=sorted --reverse`, and must come back oldest-first. Distinct committer dates are used because the author date does not drive this sort. This too runs git directly, not the extension code.
3. Revert on a protected branch: a commit is pushed on `main`, then `gongjubao.revertCommit` is executed with its hash. The test waits for a commit whose subject contains "Revert", checks the original is still in history and that `git status` is clean, then resets and force-pushes to restore the fixture. This is the only case that runs the extension command.

```mermaid
flowchart LR
  A["Commit on main and push"] --> B["Run gongjubao.revertCommit"]
  B --> C["Wait for a Revert commit"]
  C --> D["Original still in log"]
  D --> E["Working tree clean"]
  E --> F["Reset and force-push to restore"]
```

<a id="ut-apl-002"></a>
## UT-APL-002 — a branch already merged

**Where:** `tools/apply.test.mjs:82` · **Covers:** REQ-APL-002, REQ-APL-003

Pure argv and text checks; no git runs. The probe argv is `merge-base --is-ancestor --end-of-options <branch> HEAD`, so a branch name cannot be read as an option. The message renders as "Branch 'feature' is already merged". Aborting a merge is `git merge --abort`. The real exit codes of the probe are exercised in [IT-APL-002](#it-apl-002).

<a id="ut-apl-040"></a>
## UT-APL-040 — Rebase proposes the remote default branch

**Where:** `tools/apply.test.mjs:142` · **Covers:** REQ-APL-040

`remoteHeadArgs` asks git for `origin/HEAD`'s target as a short name (`symbolic-ref --quiet --short refs/remotes/origin/HEAD`). `rebaseDefault` proposes that answer (trimmed), else the upstream, else nothing; an answer outside `origin/` (a local branch) is passed over for the upstream. The Rebase prompt's `value` is `rebaseDefault` of that answer.

<a id="ut-apl-041"></a>
## UT-APL-041 — the rebase options say which git option they are

**Where:** `tools/apply.test.mjs:165` · **Covers:** REQ-APL-041

`optionRow` keeps each rebase option's sentence as the label and gives the git option as the description: the eight rebase rows read `--onto <new base>`, `--interactive`, `--update-refs`, `--rebase-merges`, `<branch>`, `--keep-empty`, `--root`, `--autosquash`; every merge row's starts with `-` (`-m <message>` for the message); a reason the option cannot run stays underneath. `REBASE_PLACEHOLDER` names the `--no-autostash` every rebase from the dialog passes, and `rebaseArgs` puts it straight after `rebase` (16A; before, the hint named `rebase.autoStash` and `--autostash` when that was on, and the argv had no such flag). The source check: the options picker builds its rows with `optionRow` and the rebase passes `REBASE_PLACEHOLDER`.

<a id="ut-apl-011"></a>
## UT-APL-011 — a paused rebase

**Where:** `tools/apply.test.mjs:223` · **Covers:** REQ-APL-011, REQ-APL-012, REQ-APL-013

Checks the text and argv the in-progress indicator uses for a rebase; no rebase is actually paused. A rebase offers exactly continue, skip and abort, labelled Continue Rebase, Skip Commit, Abort Rebase, with `continue` producing `rebase --continue`. A merge offers only abort and a skip request yields null. The published-commit warning contains "already pushed to a protected branch" and "would duplicate commits"; its button is "Rebase Anyway". The abort-rollback question names one root ("Do you want to rollback the successful rebase in app?") or several ("... also rollback rebase in app and docs?") and offers Abort Only and Abort and Rollback.

<a id="ut-apl-030"></a>
## UT-APL-030 — reverting

**Where:** `tools/apply.test.mjs:343` · **Covers:** REQ-APL-030, REQ-APL-031, REQ-APL-032

Checks the revert builders; no git runs. `revert --end-of-options <commit>` for one commit and for several, with no reference to protected branches because revert rewrites nothing. Parent parsing (`log -1 --format=%P`) and merge detection (two or more parents). The two mainline choices carry labels and descriptions ("the branch the merge was made on", "merged in"), `-m 2` precedes `--end-of-options`, the indicator's Abort Revert label has argv `revert --abort`.

<a id="ut-apl-031"></a>
## UT-APL-031 — reverting a merge, and the parent question

**Where:** `tools/apply.test.mjs:406` · **Covers:** REQ-APL-030, REQ-APL-031

Edge cases from a test audit. `--no-commit` appears only when set. Several commits go in one invocation in the order given. `-m` comes before the option guard so git does not read the number as a revision. Empty or whitespace-only parent output means not a merge, and parents split on any whitespace run including a trailing newline. No parents gives no choices. A parent whose subject was not read still gets a label (`bbbbbbb`, never "undefined"). The first parent is described as the side kept, the rest as merged in.

<a id="it-apl-010"></a>
## IT-APL-010 — Edit commits before rebasing runs the rebase editor's plan

**Where:** `tests/integration/default/apply.test.ts:116` · **Covers:** REQ-APL-010

Three commits above the seed; the Rebase dialog (`ApplyOperations.rebase`) is called with the seed as new base and **Edit commits before rebasing** picked. The rebase editor is the one seam replaced: the test's stand-in records what it was asked for and returns a plan that drops the middle commit, written for the bundled rebase helper exactly as the editor's would be. Asserted from git: the editor was asked once, for `rebase --no-autostash --interactive --end-of-options <seed>` and titled with the seed; afterwards `<seed>..HEAD` is the first and third commit only, and the plan directory was disposed. The control: the editor closed — HEAD does not move and all three commits remain. Picking **Recreate commits topology** as well shows the error and never opens the editor. Measured: with the interactive path switched off in the dialog, the first two cases fail.

Three more: with **Specify a new base** picked, the new base is asked for once and the argv the editor is opened for is `rebase --no-autostash --interactive --onto apl-newbase --end-of-options <seed>`; with **Select another branch to rebase**, the second pick offers the local branches and the argv ends `<seed> apl-other`; the control: Esc on either second prompt opens no editor and leaves HEAD where it was (before the fix the editor opened with neither value).

<a id="it-apl-041"></a>
## IT-APL-041 — the Rebase dialog stashes a dirty tree itself and keeps the staging

**Where:** `tests/integration/default/apply.test.ts:279` · **Covers:** REQ-APL-041

16A. With `rebase.autoStash=true`, as a user's config may have it: a branch `up` one commit (`up.txt`) past the seed, and `work` from the seed with `a.txt` and `c.txt` committed, then `a.txt` staged, `c.txt` changed unstaged and `u.txt` untracked (`M a.txt`, ` M c.txt`, `?? u.txt`). **Rebase…** onto `up` with no option picked, through the command: *Rebase needs a clean working tree.* is offered; with **Stash and Continue**, `work` is on `up`, the split is back exactly (the index holds the staged `a.txt`), no `GongJuBao: set aside before` entry is left and `Restored your changes to …` was said. The control: declined, HEAD, the split and the stash list are unchanged. With `x.txt` changed on both branches the rebase stops on the conflict: the entry `On work: GongJuBao: set aside before Rebase` is kept and the warning names its commit and says that Continue or Abort puts the changes back; after `rebase --abort` and `stash apply --index <sha>` the split is back. With two commits that conflict, the rebase stops twice: nothing is put back at the second stop, the memory is made again as a window reload makes it, another entry lies on top of the stash, and **Continue** ends the rebase: the split is back exactly, only the other entry is left and *Restored your changes to a.txt, c.txt, u.txt.* was said (on 8e538486 the changes stayed in the stash). With `up.txt` changed at the stop and **Stash and Continue** answered there too, the Continue puts both entries back and the stash is empty. With `x.txt` also changed in the working tree, the put-back after Continue conflicts: the entry is kept and the warning names it, with no *Restored*. `rebase --continue` in a terminal puts nothing back, and the entry is not taken for the next rebase's. With a bisect in progress when the rebase ends, the entry made before it and the one made at its stop are both kept and named (on 89e8d001 neither was named). When another rebase starts as the first ends, the entry is named and the other rebase's Continue does not put it back. A **Skip** that ends the rebase puts nothing back, keeps the entry and names it. An **Abort** at the second stop puts the split back exactly and drops the entry; the entry made at the first stop stays and is named, and the confirmation names only that one (on bcf0f827 the Abort put nothing back). An Abort keeps and names the entry when an untracked file is in the way of it, when HEAD does not come back to the commit it was made on (the *Switch branch* option, another branch), and while a bisect is in progress. On ast173 before 16A (`--autostash` left to git, no offer) all three failed at the offer. *Edit commits before rebasing* picked and the rebase editor closed without a plan (the path a declined review takes too): nothing is rebased, the split is back exactly and no entry is left; with the put-back removed it fails (the control). With only a submodule's own file changed (the outer repository picked), *Rebase needs a clean working tree.* is not said, `work` is on `up`, the submodule's change is as it was and no stash is made; on ee80c1bb it said *set nothing aside* and did not rebase. The reviewer's fixture, `git rm --cached k.txt` with k.txt kept and edited plus an untracked `u.txt`, so the entry's own untracked k.txt is in the way of its pop, the editor closed: on this git (2.44 and later) the status is back exactly (`D k.txt`, `?? k.txt`, `?? u.txt`), the entry is kept and the warning reads *Restored your changes, except the untracked files of the stash that already exist here: … drop it when you have compared them.* with Show Stash and Drop Stash; with the pop played as git 2.25-2.29 do it (exit 1, *could not restore untracked files from stash*, nothing tracked restored) nothing says *Restored*, and the warning reads *Could not put your changes back: some untracked files of the stash {12 hex} already exist here, and git restored none of your tracked changes. Everything is kept in that stash, staging included. To put it back, first move every untracked file of that stash out of the way, those this attempt has just restored too: git restores the stash only when none of them is here.* with Show Stash only (the last sentence since review 3, N4: on old gits a retry works only once every untracked file of the entry is gone, gi-ast173c/retry.sh); the played pop's status after it is read in the pop's own queue slot. On ee80c1bb both said *Restored your tracked changes, but not your untracked files* with Drop Stash. A submodule case: the submodule `sub` committed, then moved inside and its pointer staged (`M sub`): *Rebase was not started: sub is a submodule whose pointer is staged or which a file replaced. …* is said, Stash and Continue is not offered, HEAD is unchanged, no rebase is in progress, `sub` is still staged and no stash is made. With `submodule.recurse=true`, the submodule's own file changed and `a.txt` changed: Stash and Continue is offered, the entry holds `a.txt` only, so *Rebase needs a clean working tree.* is said a second time and nothing is rebased; `a.txt` and the submodule's change are as they were and no entry is left. `x.txt` changed unstaged while `up` changes it too, plus the k.txt fixture: the rebase runs, the pop leaves `x.txt` unmerged and stops at k.txt in the way; the warning is *Your changes were set aside before Rebase and could not be put back: they are in the stash <sha>.* without Drop Stash, and nothing says *Restored*.

With the user's own merge or rebase of `up` open and its resolution of x.txt staged, the dialog is refused: HEAD and the index stay the same, there is no stash entry, the operation is still open, and the message is *Cannot Rebase during merge* (or *rebase*). It is refused also when the merge is opened while **Stash and Continue** is answered.

<a id="it-apl-012"></a>
## IT-APL-012 — aborting a part-done multi-repository rebase offers to roll the others back

**Where:** `tests/integration/multi-root/all-roots.test.ts:251` · **Covers:** REQ-APL-012, REQ-BRN-070

Multi-root workspace with `branchOperationsOnAllRoots` on. In each repository `main` and a new branch `base` gain one commit; in the third they edit the same file, so **Rebase Current onto Selected** with `base` rebases the first two and stops on a conflict in the third. **Abort** from the operation actions then asks once. The control, **Abort Only**: the third repository is back where it was and no longer mid-rebase, and the first two stay rebased. **Abort and Rollback**: the question names the two rebased repositories, and afterwards all three are at their pre-rebase commits on `main`. A third case starts the rebase again with a staged `mine.txt` in each repository and **Stash and Continue**, whose question names the three repositories, or the one with the setting off: the first two have it back at once, the third only after its conflict is resolved and **Continue** ends its rebase; no repository keeps an entry (on 8e538486 the third kept it). A fourth case answers **Abort and Rollback** there: the third has `mine.txt` back, still staged, and the first two keep theirs. Since conflictsafe, Abort first asks what it discards ("Abort Rebase will …", answered Abort Rebase), and the rollback question is the one after it.

<a id="it-apl-024"></a>
## IT-APL-024 — Apply This File's Changes brings one file's part of a commit into the working tree

**Where:** `tests/integration/default/file-actions.test.ts:734` · **Covers:** REQ-APL-024

A commit on `donor` changes the first line of `shared.txt` and adds `other.txt`. On `main`, with the last line of `shared.txt` edited locally, **Apply This File's Changes** for `shared.txt` brings the first-line change in and keeps the local edit (a `git checkout` of the file would have lost it); `other.txt` does not appear, nothing is staged, `HEAD` does not move. When the first line has been edited locally too, it shows one error, `Cannot apply shared.txt: …`, and the file is unchanged.

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| IT-APL-003 | REQ-APL-003 | Aborting a conflicted merge returns `git status` to clean |
| IT-APL-011 | REQ-APL-011 | Indicator offers Continue, Skip and Abort during a paused rebase |
| IT-APL-013 | REQ-APL-013 | Published-commit guard shows before rebasing on a protected branch |
| IT-APL-020 | REQ-APL-020 | Cherry-pick of several commits, per-commit progress, stop at first conflict |
| IT-APL-023 | REQ-APL-023 | Continue and abort a cherry-pick from the indicator |
| IT-APL-030 | REQ-APL-030 | Revert commit, multi-select (the host test above covers one commit on a protected branch) |
| IT-APL-031 | REQ-APL-030 | Revert of a pushed commit on a protected branch (the host test above does this but is titled IT-APL-002) |
| IT-APL-032 | REQ-APL-031 | Reverting a merge presents a two-option parent choice |
| IT-APL-033 | REQ-APL-032 | Abort a revert from the indicator |

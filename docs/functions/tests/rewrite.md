# History rewriting — tests

Back to [the reference](../REFERENCE.md#history-rewriting).

<a id="ut-rwr-001"></a>
## UT-RWR-001 — three operations, three names, not collapsed into one undo

**Where:** `tools/rewrite-undo.test.mjs:247` · **Covers:** REQ-RWR-001

Reads the manifest through the translation bundle and checks that Revert Commit, Undo Commit… and Drop Commits are three registered commands with exactly those titles, that no two share an id or a title, and that the Log commit menu has three separate rows for them. Of the three, only Revert is not flagged as rewriting history; the other two are. Guarantee: nobody can alias one of the three to another or paraphrase a verified label.

Traceability lists `IT-RWR-001` for REQ-RWR-001. That ID now exists, but as the palette-entry test [IT-RWR-001](#it-rwr-001); the manifest-title check stays here.

<a id="ut-rwr-002"></a>
## UT-RWR-002 — Undo returns the changes unstaged

**Where:** `tools/rewrite-undo.test.mjs:81` · **Covers:** REQ-RWR-002

Checks the git commands Undo Commit builds. For a normal commit it is `reset --mixed <hash>^`, which leaves changes unstaged. For a root commit it is `update-ref -d HEAD` followed by a bare `reset`, because `<root>^` does not exist and the delete alone would leave every file staged. It also checks the message-reading command and that the notification says the changes are unstaged. No git is run.

```mermaid
flowchart LR
  A["Undo of a commit"] --> B{"Has a parent?"}
  B -->|"yes"| C["reset --mixed hash^"]
  B -->|"root"| D["update-ref -d HEAD then reset"]
```

<a id="ut-rwr-003"></a>
## UT-RWR-003 — Undo is restricted, and every refusal offers a way forward

**Where:** `tools/rewrite-undo.test.mjs:107` · **Covers:** REQ-RWR-003

A context that is the tip of an unprotected, unpushed branch must be allowed (the control). Then each refusal is built: an older commit, a protected branch, a pushed commit. Each message must contain `Revert Commit`; the older-commit one also names `Drop Commits`; the protected one names `main`. The guarantee is that no Undo refusal is a dead end.

<a id="ut-rwr-004"></a>
## UT-RWR-004 — Drop confirms, naming the count and the branch; Drop works on an unbroken run

**Where:** `tools/rewrite-undo.test.mjs:147`, `tools/rewrite-undo.test.mjs:166` · **Covers:** REQ-RWR-004

Two blocks. Confirmation text: `Do you want to drop 3 commits from the feature branch?`, a distinct detached-HEAD sentence, and correct singular for one commit. Range logic over a newest-first list `e d c b a`: a single commit and an unbroken run (ordered by history, not click order) are accepted; a gap, an unknown commit and an empty selection give no range. `--onto <oldest>^ <newest>` is built from the oldest, a run that reaches a root commit is detected, and the notification counts `Dropped 1 commit.` / `Dropped 3 commits.` The list is the branch's first-parent line (`rev-list --first-parent --parents HEAD`, parsed by `firstParentLine` with each commit's parent count). On the git-integrity check's fixture `A - B - M(B) - C - D`, side `A - S1 - S2`: a selection holding M (`M`; `C, M`) gives no range and `selectedMerge` names M; `C, M, S2`, `S2` and `S1, B`, which came in through the merge or straddle it, give no range; `C, D` and `B` still do. Against date order, `C, M, S2` gave `--onto S2^ C`, which took B too.

```mermaid
flowchart LR
  A["Selected hashes"] --> B{"Known to branch?"}
  B -->|"no"| X["No range: refused"]
  B -->|"yes"| C{"Unbroken run?"}
  C -->|"no, gap"| X
  C -->|"yes"| D["newest and oldest"]
  D --> E["rebase --onto oldest^ newest"]
```

<a id="it-rwr-004"></a>
## IT-RWR-004 — Drop and Squash refuse a merge and what it brought in, and name what they remove

**Where:** `tests/integration/default/rewrite-undo.test.ts:142` · **Covers:** REQ-RWR-004

The git-integrity check of grd, through the real commands. `main A - B - M(B) - C - D`, `side A - S1 - S2`, dated so that `rev-list HEAD` lists D C M S2 S1 B A (asserted, the control). Drop Commits on C, M, S2 is refused naming the merge and the history is unchanged (on main `rebase --onto S2^ C` ran and B left the branch); M alone is refused (on main S1 and S2 went with it); S2 alone is refused as not an unbroken run of the branch's own commits; C and D ask *Do you want to drop 2 commits from the … branch?* and leave M S2 S1 B A; Squash Commits on S2 and S1 is refused with the fold's message. The re-check's N1: Drop of D passed twice asks about and announces 1 commit, and Squash of C, C, M names the merge (`Commit <M> has 2 parents`). N2: with `rebase.updateRefs=true`, E and F added and a branch `other` at E, Squash of C, D, C makes one commit, says *2 commits became one* and leaves `other` at E (the re-check saw it moved by the replay before `--no-update-refs`).

```mermaid
flowchart LR
  A["Selection"] --> B{"A merge in it?"}
  B -->|"yes"| X["Refused, merge named"]
  B -->|"no"| C{"Unbroken run on the first-parent line?"}
  C -->|"no"| Y["Refused"]
  C -->|"yes"| D["oldest^..newest is the selection"]
  D --> E["Confirm the count, rebase --onto"]
```

<a id="ut-rwr-005"></a>
## UT-RWR-005 — Modify Commit, its plan, its words and its guard

**Where:** `tools/modify-commit.test.mjs:18` · **Covers:** REQ-RWR-005

. `editFirst` turns git's first plan row to `edit` only when it is the commit's own `pick`, else null (Modify then does not start). `unstagedPaths` reads `git status --porcelain -z`: changed-but-not-staged and untracked paths are set aside at Amend, staged-only ones not, a rename's old path skipped. The modal and notification words are the mockup's (*2 files have changes that are not staged: src/parser.ts and README.md.*, *Modified d7184cd0 and replayed 2 later commits.*, *Nothing is staged. Drop d7184cd0 instead?*, the first-commit refusal). `REWRITE_ACTIONS.modify` has Drop's flags plus `refusesMerges`, so the guard refuses a merge commit and a Modify during a rebase. Modify Commit… follows Edit Commit Message… in the Log's Rewrite group. Git-safety cases: the rebase runs `--no-autosquash --no-autostash` and `--no-update-refs` where git has it (also Drop's `rebase --onto`), a plan with a later row other than `pick` is not run, the dirty-tree rule is not waived by `rebase.autoStash` (Stash and Continue is offered), Amend's commit passes `--date=@<raw>`, submodules among the leftovers are named, and `amendLeftovers` leaves a submodule whose own content or unstaged pointer moved (` M`) out of the leftovers, keeps another unstaged change of a submodule (` T`) as the refused `submodules`, and with no submodules known both are loose (the control); a submodule whose directory was removed (` D`) is left out like ` M` while a typechange still refuses, and an untracked repository (`?? later/`) is neither (both failed on e1193533), and the other commit commands' refusal is worded (*A Modify of <B> waits for Amend: Amend in the commit message view runs it, and Abort in Changes undoes it.*). `MODIFY_TITLE` is *Modify Commit* with no menu ellipsis, also in the guard's *Cannot Modify Commit during rebase* (6); the message view's CSS hides every `[hidden]` part, Commit's caret included, over its own `display` (2). Failed on the code before: no `modify.ts`; four of the cases failed on faabb0b1, the others on 7676f557.

<a id="it-rwr-005"></a>
## IT-RWR-005 — Modify Commit stops with the commit staged, Amend replays the rest

**Where:** `tests/integration/default/modify-commit.test.ts:18` · **Covers:** REQ-RWR-005

Cancel while the check before the rebase hangs: a rebase that a second git started meanwhile stays open, and nothing is said when the check ends (red on e6370013: it said *Modify Commit was not started: …* after the Cancel. The other rebase stayed open there too, because a review ticket lets a recovery step run only after a step failed). A file that is staged while the question of the Amend is open stops the Amend, and the Modify waits. **Abort** of a Modify with changes set aside puts them back one time. A Modify with changes set aside is aborted in a terminal and another rebase stops before the extension looks: the entry is named and kept, and the other rebase's Continue does not put it back. On a branch `work` (main is protected), with commits A, B, C. Modify Commit… on B: HEAD is B's parent, b.txt is staged, the message view shows *B*'s message with Amend ticked and locked (`modifying`), and the Changes header reads *Modifying <B> · …*, *1 later commit will be replayed onto it*. Changing b.txt, staging it and Commit from the view: the history is C, the new message, A; the amended commit has B's author and date; *Modified <B> and replayed 1 later commit.*; the draft typed before is back. Nothing staged: *Nothing is staged. Drop <B> instead?*, Drop Commit gives C, A. A file changed but not staged at Amend: the 4 A modal, then the file is back as ` M` after the replay and no stash is left. Abort from the header puts the branch back on C and lets the message view go. A later commit that conflicts with the amended one: the header reads *Replay stopped at <C> (1 of 1): C* over the Conflicts section, and Abort puts the branch back on C. The first commit is refused with its own sentence and no rebase starts. Git-safety cases: with a file left out of the amend and a conflicting replay, Abort puts the file back and leaves no stash; while a Modify waits, Commit and Push, Commit (No Verify), Commit Empty and Commit and Force Push each refuse with *A Modify of <B> waits for Amend*, HEAD and the parent's message unchanged, and Amend then still runs; with a submodule's file changed and an untracked file added inside it during the Modify, Amend runs with no modal (which replaced N2's refusal): the history is C, *B amended*, S, the amended commit holds `b2`, the submodule's `status` is still ` M f`, `?? new.txt`, and nothing is set aside; on db38bf5c Amend was refused (*sub is a submodule with changes*). With only a submodule's file changed, Modify Commit… is not offered Stash and Continue (git's rebase leaves submodules out of its clean-tree check): it starts, b.txt is staged, no stash is made and the submodule's change is as it was. On ee80c1bb it offered Stash and Continue, set nothing aside and did not start (S1's case, which had replaced asking for ever). The re-review's cases: a replay stopped with a file set aside, then `git rebase --abort` in a terminal and a commit command (which reads the mark) before anything settles: the file is back, no stash is left and the message view lets go. With review mode at *some*: the stage page declined, the stopped rebase is aborted with no page of its own and `work` is on C again; the set-aside failing (an unreadable file) and the `reset --soft HEAD^` page declined, the rebase is still in progress, HEAD is the amend commit and the warning reads *Amend stopped half way*. While a Modify waits, Changes has no Continue Rebase row and its header shows the pencil; Continue from the palette and Continue Rebase from the operation list each say *A Modify of <B> waits for Amend: …*, and HEAD, the rebase and the staged b.txt are unchanged; a conflicting replay shows no *stopped* toast, its header is the pencil, and Accept Yours reads *Accept Yours (work (rewritten) · <head>)*. ast173's NB1: with the directory of a submodule added before B removed (` D sub`), Amend runs with no modal, the history is C, *B amended*, S and ` D sub` is as it was (on e1193533 Amend was refused, *sub is a submodule with changes*). NB3: Modify of B, older than the commit S that adds `sub`, on a clean tree (`?? sub/` on B's parent): Amend asks nothing, no stash entry exists at any point, and the history is C, S, *B amended*, A (on e1193533 it asked to set `sub/` aside). In the `multiRoot` label (`tests/integration/multi-root/modify-commit.test.ts`), a Modify in the second of three repositories is amended there and the first repository's HEAD is unchanged.

<a id="ut-rwr-064"></a>
## UT-RWR-064 — Modify and Drop of a pushed commit warn; the rest refuse

**Where:** `tools/rewrite-pushed.test.mjs:13` · **Covers:** REQ-RWR-064

6 B. On a commit already on the upstream the guard allows Modify and Drop with `pushed: true` and refuses every other action in `REWRITE_ACTIONS` with *is already on the upstream*; a protected branch, an operation in progress and a merge commit still refuse first. `pushedWarning` gives the modal's title *d7184cd0 is already on origin/main.* and the mockup's sentence as its detail, for Modify (*Modifying it rewrites it and the 2 commits after it; …*) and Drop (*Dropping it rewrites the 1 commit after it; …*) (4). `rewrittenSincePush` takes a rejection for the branch's own rewrite only when the remote-tracking tip is in the branch's reflog and no longer contained in it; a remote that moved on, a contained tip, no tip or no reflog are ordinary rejections. Failed on the code before: no `warnsWhenPushed`, every rewrite of a pushed commit refused.

<a id="it-rwr-064"></a>
## IT-RWR-064 — a pushed commit is modified or dropped after a warning

**Where:** `tests/integration/default/rewrite-pushed.test.ts:15` · **Covers:** REQ-RWR-064

On a branch `work` with A, B, C pushed to the fixture's `origin`. Modify Commit… on B asks *<B> is already on origin/work.* with the detail *Modifying it rewrites it and the 1 commit after it; …*; Cancel starts nothing; Modify Anyway starts the Modify, and after Amend the notification reads *Modified <B> and replayed 1 later commit. … work and origin/work have diverged; publish with a force push.* with **Force Push…** first; nothing was pushed. A plain Push then is rejected with *work was rewritten here after it was pushed, so origin/work still has the old commits. Updating would bring them back; …*, offering only *Force push anyway*. With `confirmDropCommits` off, Drop Commits on B still asks *<B> is already on origin/work.* with the detail *Dropping it rewrites the 1 commit after it; …*; Drop Anyway leaves C, A and offers Force Push…. Interactively Rebase from Here… on B is still refused (*is already on the upstream*). With a fetch refspec that puts the remote branch under another name, the rejected Push still says that the branch was rewritten here.

<a id="ut-rwr-010"></a>
## UT-RWR-010 — four reset modes, each stating its consequence

**Where:** `tools/rewrite-undo.test.mjs:21` · **Covers:** REQ-RWR-010

The reset modes are exactly Soft, Mixed, Hard, Keep, each with a consequence string longer than 20 characters. Soft, Mixed and Hard consequences match the verified reference wording word for word. Only Hard is marked destructive (Keep refuses rather than discards, so a second prompt for it would only train click-through). The Hard warning names what is discarded and the target. Argument lists put the target straight after the mode and a bare `--` after it (a target that is also a path is not ambiguous, GI N1 of piv), without `--end-of-options` (git 2.25 to 2.29 refuse it on `reset`, UT-CI-003); an unknown mode throws.

<a id="ut-rwr-011"></a>
## UT-RWR-011 — reset records where HEAD was

**Where:** `tools/rewrite-undo.test.mjs:64` · **Covers:** REQ-RWR-011

Prior HEAD is read with `rev-parse --verify --end-of-options HEAD`; without `--verify` git echoes the flag and exits 0, and the flag would be stored as a SHA (found twice in the project). The reset notification must contain both the target and the prior SHA.

<a id="ut-rwr-020"></a>
## UT-RWR-020 — amend for HEAD, a non-interactive rebase for anything older

**Where:** `tools/rewrite-reword.test.mjs:25` · **Covers:** REQ-RWR-020

Reword plan shapes. HEAD: one step, `commit --amend --file=- --cleanup=verbatim`, message on stdin. Older commit: `checkout --detach`, amend, `rebase --onto HEAD <commit> <branch>`. The older plan carries recovery commands (`rebase --abort`, `checkout --force <branch>`) for the window where HEAD is detached; the amend plan has none. No `-m` ever appears, and a command to read the existing message exists so Undo can restore it. The replay takes `--no-update-refs` when git knows it (`replayArgs`), and not otherwise; it is always `--no-autostash`, in every replay plan (reword, squash, both partial plans).

```mermaid
flowchart LR
  A["Reword plan"] --> B{"Commit is HEAD?"}
  B -->|"yes"| C["commit --amend"]
  B -->|"no"| D["checkout --detach"]
  D --> E["commit --amend"]
  E --> F["rebase --onto HEAD commit branch"]
  D -.->|"on failure"| G["rebase --abort, checkout --force branch"]
```

<a id="ut-rwr-021"></a>
## UT-RWR-021 — reword refuses on a protected branch, naming both

**Where:** `tools/rewrite-reword.test.mjs:83` · **Covers:** REQ-RWR-021

The refusal equals the verified wording `Cannot edit selected commit(s): commit abc1234 was pushed to protected branch 'main'` and names both commit and branch. An unprotected branch is allowed (control). An older commit on a detached HEAD is refused; HEAD itself on a detached HEAD is allowed because an amend needs no branch.

<a id="ut-rwr-022"></a>
## UT-RWR-022 — a reword can be undone

**Where:** `tools/rewrite-reword.test.mjs:108` · **Covers:** REQ-RWR-022

Notification buttons are exactly `Undo` and `Edit again`, and the notification text names the commit. This only tests the strings; the Undo behaviour itself has no test.

<a id="ut-rwr-023"></a>
## UT-RWR-023 — the initial commit is confirmed separately

**Where:** `tools/rewrite-reword.test.mjs:117` · **Covers:** REQ-RWR-023

One assertion: the prompt constant is `Are you sure you want to edit the initial commit?`. Nothing tests that the prompt is actually shown for a root commit.

<a id="ut-rwr-030"></a>
## UT-RWR-030 — which messages survive is what tells the three apart

**Where:** `tools/rewrite-reword.test.mjs:124` · **Covers:** REQ-RWR-030

Message composition for the three fold commands, plus the plan. Squash keeps all three subjects joined by blank lines (`first\n\nsecond\n\nthird`); empty messages are dropped. Fixup yields the target's message alone. Squash Into keeps both, target first. The prompt is `Edit message for squashed commit`. The squash plan is detach at newest, `reset --soft <oldest>^`, one commit, `rebase --onto HEAD <newest> <branch>`. Its replay takes `--no-update-refs` when git knows it (N2 of the drp re-check).

<a id="ut-rwr-031"></a>
## UT-RWR-031 — the selection is validated, and the failing commit is named

**Where:** `tools/rewrite-reword.test.mjs:189` · **Covers:** REQ-RWR-031

A valid selection passes (control). A commit off the branch is reported as `Commit <hash> is not in the current branch`; a merge as `Commit <hash> has 2 parents`; a commit that is both reports the branch problem first; no branch gives the verified `Could not find HEAD branch...` text; an empty selection is refused. The failing commit is always named, not counted.

<a id="ut-rwr-041"></a>
## UT-RWR-041 — the seven actions, and the verbs they produce; a verb the editor does not offer never reaches the todo

**Where:** `tools/rebase-todo.test.mjs:20`, `tools/rebase-todo.test.mjs:92` · **Covers:** REQ-RWR-041

Two blocks. Labels are Pick, Reword, Edit, Squash, Fixup, Drop, Update Ref with Pick the default. Every action produces its git todo verb; update-ref rows carry a ref and no commit; git's single-letter aliases parse; verbs the editor does not offer (`exec`, `break`, `label`, `merge`) are not turned into rows but kept as comments, and listed in `unrepresented` so the editor refuses the plan instead of writing it back without them; `label`, `reset` and `merge` rows (`rebase.rebaseMerges`) are listed, comments are not. `fixup -C <hash>` and `fixup -c <hash>` (an `amend!` commit under autosquash) parse as a fixup row with the flag, not with `-C` as its hash; written back unchanged they are git's own lines, and a row set to Reword becomes `reword <hash>`. `rewordOverridden` names a Reword row whose fixup or squash group holds such a row (the amend! message would replace the new one), and only then. Second block: only the seven ids pass `isTodoAction` (`PICK`, null, numbers fail), and building a todo with an action like `exec touch /tmp/x #` throws, because `exec` is run by git through a shell.

<a id="ut-rwr-042"></a>
## UT-RWR-042 — reordering, and the order is the todo order

**Where:** `tools/rebase-todo.test.mjs:122` · **Covers:** REQ-RWR-042

On a real captured todo, moving the bottom row to the top makes the first todo line that commit. Out-of-range or no-op moves leave the list unchanged. An update-ref row moves like any other row, so a branch marker stays with its commits.

<a id="ut-rwr-043"></a>
## UT-RWR-043 — what is shown is what git receives

**Where:** `tools/rebase-todo.test.mjs:147` · **Covers:** REQ-RWR-043

Parsing git's own todo and rebuilding it with no change gives the same instructions. Drop rows are written as `drop <hash>` rather than deleted, so the shown todo is the todo git reads. The output ends in a newline; an empty plan builds an empty string.

<a id="ut-rwr-044"></a>
## UT-RWR-044 — Reset restores Pick, in the original order

**Where:** `tools/rebase-todo.test.mjs:172` · **Covers:** REQ-RWR-044

After a move, the reset plan has every commit row on Pick in the original order, and an update-ref row stays an update-ref (`pick refs/heads/main` is not valid).

<a id="ut-rwr-045"></a>
## UT-RWR-045 — an edited plan is confirmed before it is discarded

**Where:** `tools/rebase-todo.test.mjs:190` · **Covers:** REQ-RWR-045

`isDefaultPlan` is true for an untouched plan and false after a move or after changing actions. The verified strings are asserted: `Entered commit message will be lost`, `Rebasing Commits`, columns Action/Hash/Subject, `Start Rebasing`, `View Git Commands`, `Reset`. The discard dialog itself is not tested here.

<a id="ut-rwr-046"></a>
## UT-RWR-046 — the noop situation is explained before it happens

**Where:** `tools/rebase-todo.test.mjs:210` · **Covers:** REQ-RWR-046

A todo whose only instruction is `noop` is detected as noop; a normal todo is not. The prompt text states the consequence (`reset the current branch to the base branch`).

<a id="ut-rwr-047"></a>
## UT-RWR-047 — the environment that points git at our helper

**Where:** `tools/rebase-todo.test.mjs:224` · **Covers:** REQ-RWR-047

The sequence editor and the commit editor point at the same helper, `ELECTRON_RUN_AS_NODE` is `1`, and the working directory is passed. Paths are single-quoted with the POSIX escape so spaces and quotes survive `sh -c`. Queued messages are NUL-separated, each after the hash of its `reword` row. `rebase -i --end-of-options <base>` is built without `--update-refs` unless asked, so a user's `rebase.updateRefs=false` is not overridden.

<a id="ut-rwr-050"></a>
## UT-RWR-050 — extracting selected changes, as a plan

**Where:** `tools/rewrite-reword.test.mjs:239` · **Covers:** REQ-RWR-050, REQ-RWR-051

Argument lists of the extract plan: detach, soft reset to the commit's parent, unstage exactly the selection, commit the rest with the kept message, `add` the selection, commit with the extracted message, `rebase --onto HEAD`. `--end-of-options` is deliberately absent on `add` (git rejects it there) and on reset and checkout (git 2.25 to 2.29 reject it there, UT-CI-003). Messages go on stdin. The plan has the same recovery as other plans, and the extracted message names the files. On a root commit (`orphan` set) the detach and soft reset become one `checkout --no-overwrite-ignore --orphan <branch> <commit> --`, `branch -D` ends the plan, the recovery adds the checkout back and the deletion, and no argument names `<commit>^` (failed before the change: the plan still reset to `<commit>^`). Added because the real-git test is in a tier the default check does not run. Both partial plans' replay takes `--no-update-refs` when git knows it (N2 of the drp re-check).

<a id="ut-rwr-051"></a>
## UT-RWR-051 — dropping selected changes needs both checkout and clean

**Where:** `tools/rewrite-reword.test.mjs:317` · **Covers:** REQ-RWR-051

The drop plan restores the selected files the commit modified with `checkout -- <them>` and removes the ones it added (`added`, which are untracked after the pivot) with `clean -f -- <them>`, each command given only its own files: a selection of a modified `f.txt` and an added `n.txt` gives `checkout -- f.txt` and `clean … -- n.txt`, a modified-only one no `clean`, an added-only one no `checkout`. No step tolerates failure, so a restore that failed stops the plan before the replay (until then one `checkout` of the whole selection was allowed to fail, and failed as a whole on the added file, which these cases fail on). On a root commit the drop plan starts on an orphan branch, as the extract plan does, removes the root's added file with `clean` and deletes the branch at the end. `withChangesBelow` adds to a selection the files the commit changed under a selected path (`p` selected brings `p/q`, which its `reset -- p` resets too; NB-a), and leaves a path the commit did not change; `inTheWay` keeps every entry of the listing of the plan's paths (an untracked directory keeps its `/`, so it is named as one) and, of the listing of the directories a checkout needs (`leadingDirectories`), only an entry that is one of them, a file or symlink, not an untracked directory to write into; both partial plans carry a `restore` that puts the commit back. It writes only the plan's own paths and never runs `reset --hard`: `reset --no-quiet <commit> --`, then for the drop plan `clean -f -q` of the selected paths the commit has no entry for (`missing`) and `checkout --no-recurse-submodules <commit> -- <the others>`, the orphan one followed by the way back and the branch's deletion; its `own` names the commit, its parent (none on a root), the paths, and whether the restore writes them (the extract plan's does not: the mixed reset alone). `hiddenEdits` names, of `ls-files -v` entries, those with a lower-case tag (assume-unchanged) or `S`/`s` (skip-worktree), not `H` or `M`. On 7b0f151d the restore cases fail (a mixed then a hard reset, no `own`) and `hiddenEdits` does not exist.

<a id="ut-rwr-060"></a>
## UT-RWR-060 — one predicate, consulted by every rewriting command

**Where:** `tools/rewrite-guard.test.mjs:41` · **Covers:** REQ-RWR-060

A truth table over the guard. `guardAllows` and Drop's check before its confirmation read the guard's context from one place, `guardContext`. All seven actions are allowed on an unprotected, unpushed current commit. Making the branch `main` protected refuses all seven with `main is protected` in one change. Patterns match (`release/*`), a pushed commit is refused even if unlisted, the in-progress operation is reported before protection, all four operations are refused with `Cannot Fixup… during <op>`, bisect is not. A dirty tree gives a stash remedy only for actions needing a clean tree (Reword is exempt). Off-branch is refused only where required (Undo yes, Fixup no); merge commits only for Fixup (Drop allows). With a merge above the commit, the six actions that replay the commits above it (Drop, Reword, Extract or Drop Selected Changes, Squash, Fixup, Interactive Rebase) are refused naming the merge; Reword of HEAD, Undo and Reset are not. Every message names the refused action. A structural check confirms guard.ts is where protection and operation state are decided. The project's N3 on log160: `onHeadArgs` is `merge-base --is-ancestor --end-of-options <hash> HEAD`, `guardAllows` passes its answer as `onCurrentBranch` (no longer a hard-coded `true`), `pushUpTo` asks it before its review, and Interactive Rebase, Edit Commit Message, Drop, Modify and Undo refuse a commit off the branch with *Commit <hash> is not in the current branch*. Failed on the code before: `onCurrentBranch: true` in `guardAllows`, no check in `pushUpTo`.

```mermaid
flowchart TD
  A["mayRewrite"] --> B{"Operation in progress?"}
  B -->|"yes"| R1["Cannot action during op"]
  B -->|"no"| C{"Dirty and needs clean tree?"}
  C -->|"yes"| R2["Refuse with stash remedy"]
  C -->|"no"| D{"Protected branch?"}
  D -->|"yes"| R3["Refuse: protected"]
  D -->|"no"| E{"Already on upstream?"}
  E -->|"yes"| R4["Refuse: pushed"]
  E -->|"no"| F{"Off branch or merge, where it matters?"}
  F -->|"yes"| R5["Refuse"]
  F -->|"no"| OK["Allowed"]
```

<a id="ut-rwr-061"></a>
## UT-RWR-061 — the operation gate is on the action, not the repository alone

**Where:** `tools/rewrite-guard.test.mjs:287` · **Covers:** REQ-RWR-061

A read-only action (`Copy Revision Number`) is allowed during merge, rebase, cherry-pick and revert; the same states still refuse Drop (the control). This came from a bug where the Log menu showed `Cannot Copy Revision Number during rebase`.

<a id="ut-rwr-062"></a>
## UT-RWR-062 — a dirty tree is always offered Stash and Continue, which keeps the staging

**Where:** `tools/rewrite-guard.test.mjs:309` · **Covers:** REQ-RWR-062

With a dirty tree, Interactive Rebase and Drop Commits are refused with the stash remedy (`<action> needs a clean working tree.`) under `rebase.autoStash` on and off alike (13A: git's autostash brings the changes back all unstaged). The control: on a clean tree both are allowed. The dirty probe: exactly Drop, Interactive Rebase and Modify carry `viaRebase`, and their probe is `REBASE_STATUS_ARGS`, `status --porcelain=v2 -z --untracked-files=no --ignore-submodules=none`, with `SUBMODULE_RECURSE_ARGS` (`config --bool --get submodule.recurse`), while `trackedStatusArgs`, for the others, has no `--ignore-submodules`. `rebaseDirt`, on the measured v2 lines: a submodule's own change and an unstaged pointer are clean, a file and a rename are dirty, unreadable is dirty; a staged pointer (`M.`, a path with a space), a staged removal (`D.`) and a typechange (`.T`) are dirty and named in `pointers`; with `submodule.recurse` a submodule's own change is dirty. `submodulePointerStaged` reads *Drop Commits was not started: sub is a submodule whose pointer is staged or which a file replaced. A rebase would stop on it, and a stash cannot set it aside. Commit or unstage the submodule pointer first.* Before 13A an interactive rebase was allowed with autostash on; that case failed on 58c1aa88.

<a id="ut-rwr-063"></a>
## UT-RWR-063 — recovery points, and a Restore that refuses to clobber

**Where:** `tools/rewrite-guard.test.mjs:200` · **Covers:** REQ-RWR-063

Snapshot format `refs/heads/<name> <sha>` per line is parsed (the format was measured, an earlier NUL-based one was wrong). Only refs that moved are restored. Restore for a side branch is one compare-and-swap `update-ref <ref> <old> <current>`; for the checked-out branch it is that swap followed by the keep-changes two-tree merge `read-tree -m -u <current> <old>`, never `reset --hard`; a detached HEAD is swapped with `--no-deref`. The offer text names the branch and short SHA or `2 branches`, the button is `Restore`, and a refusal says the ref `has moved` and `Nothing was changed`. D3: before it moves the checked-out branch back, Restore lists the commits leaving it (`log <old>..<current>` after `--end-of-options`) and asks, naming the branch, the target's short id and the count (none, one, several); once HEAD is on another branch or detached, it refuses and says where HEAD is. The log reads one past the 10 it lists, so 11 lines say *More than 10 commits*, not *11* (red first).

<a id="it-rwr-001"></a>
## IT-RWR-001 — rewriting commands from the palette use the Log's selection, or say why not

**Where:** `tests/integration/default/rewrite-entry.test.ts:64` · **Covers:** REQ-RWR-001 (the file tags REQ-RWR-001 and REQ-RWR-060; REQ-RWR-001's own three-titles claim is in [UT-RWR-001](#ut-rwr-001))

Run in a real host against the default repository. Three cases. With nothing selected in the Log (HEAD is selected through the graph's select message and the selection then emptied, as Escape empties it, and the Log must have no lead commit left; on the code before it kept HEAD, and the case passed only when no earlier file had selected a row), Undo Commit, Edit Commit Message and Interactive Rebase are run as the Command Palette runs them (no argument); each must show the information message `Select a commit in the Log first.` and nothing else. Extract Selected Changes and Drop Selected Changes with no commit and no files must show the message about selecting files in a commit's changed files in the Log. Last, on a branch `work` with two commits, the newest is selected in the Log through the graph's own select message and Undo Commit is run with no argument: HEAD must move back to the parent. The dialogs are replaced by recorders, so the test reads what the extension said and what git shows. Before, all five did nothing and said nothing.

```mermaid
flowchart TD
  A["Run command with no argument"] --> B{"Log has a selected commit?"}
  B -->|"no"| C["Information: Select a commit in the Log first"]
  B -->|"yes"| D["Command acts on that commit"]
  E["Extract or Drop Selected Changes with no commit or files"] --> F["Information: select files in the Log"]
```

<a id="it-rwr-002"></a>
## IT-RWR-002 — Undo, Drop and Reset do what they say to a real repository

**Where:** `tests/integration/default/rewrite-undo.test.ts:23`, `tests/integration/default/rewrite-safety.test.ts:1367` · **Covers:** REQ-RWR-002 (the file also tags REQ-RWR-004, 010, 011)

Runs the argument builders against real git on a repository with five extra commits. Undo of the tip removes the commit, leaves its file as an unstaged change, contents unchanged. The Undo refusal text for a non-tip commit names Drop Commits and Revert Commit (control: the tip is allowed). Drop of the middle two commits leaves `c5 c2 c1` and HEAD on the same branch. The prior HEAD read before a hard reset is a SHA (not the flag) and a reset back to it restores HEAD exactly. All four reset modes run and move HEAD. `--keep` refuses when the dirty file is in the reset range and keeps an unrelated dirty file.

A second block (`tests/integration/default/rewrite-safety.test.ts`): Undo Commit of a root commit on an orphan branch `solo` deletes the branch and must first keep the commit under `refs/gongjubao/undo/<ms>-<commit>` (dated, so the kept-ref sweep lets it go after 30 days); Restore must be offered, must bring `solo` back at that commit with `s.txt` tracked again, and must then delete the kept ref (review 6). On main the branch and its reflog went, the commit was reachable from nothing, and no Restore was offered.

```mermaid
flowchart LR
  A["Fixture: 5 commits"] --> B["Undo tip: unstaged, file intact"]
  A --> C["Drop middle run: c5 c2 c1"]
  A --> D["Read prior HEAD, reset hard, reset back"]
  A --> E["Run soft, mixed, hard, keep"]
  A --> F["keep refuses on dirty file in range"]
```

<a id="it-rwr-020"></a>
## IT-RWR-020 — reword and squash rebuild history without disturbing the rest

**Where:** `tests/integration/default/rewrite-reword.test.ts:17` · **Covers:** REQ-RWR-020 (the file also tags REQ-RWR-030)

Executes reword and squash plans, stdin included, with git config isolated. Reword of HEAD amends and stays on `main`. Reword of the third-from-HEAD commit keeps the commit count, every tree hash identical, and changes only that subject; HEAD ends attached. After running only the detach step, the recovery commands put HEAD back on `main`. Squash of three commits gives one commit with all three subjects in its message and all three files in its tree. Fixup keeps only the target's message.

A second block (`tests/integration/default/rewrite-safety.test.ts`, W4 of the audit of area (a)): reword B of A, B, C on `work`, commit N, then click the notification's Undo. B gets its message back and the history reads N, C, B, A. On main the Undo, which counted the commit's distance from the tip at click time, gave C the message `B`.

```mermaid
flowchart LR
  A["4 commits r1..r4"] --> B["Reword HEAD"]
  A --> C["Reword third from HEAD"]
  A --> D["Run detach then recovery"]
  A --> E["Squash r1..r3"]
  A --> F["Fixup r2 into r1"]
  C --> G["Trees identical, one subject changed"]
```

<a id="it-rwr-047"></a>
## IT-RWR-047 — git drives our helper, and our helper drives the rebase

**Where:** `tests/integration/default/rebase-sequencer.test.ts:24` · **Covers:** REQ-RWR-047 (the file also tags REQ-RWR-041, REQ-RWR-040)

Runs in the extension host against real git and the bundled `out/rebase-helper.js`. The helper runs under the host's own interpreter with `ELECTRON_RUN_AS_NODE` and replaces git's todo with ours; given a file with no queued instructions it leaves it alone (control). Then end-to-end: git's own todo for the last four commits has four rows; moving the bottom row to the top changes history to `s3 s2 s1 s4`; dropping two non-adjacent commits leaves `s3 s1`; a Reword row takes its message from the helper with no editor; with Squash on the second row and Reword on the third, the third gets its message and the squashed commit keeps git's combined message (on main the squash took the reword's message and the third commit kept its old one, since the helper handed out messages in call order and git opens the editor for the squash group too); with `--update-refs` git inserts an update-ref row and a dependent branch moves, which a cherry-pick loop would not do. Without the flag no update-ref rows exist.

```mermaid
flowchart TD
  A["Four commits"] --> B["Capture git's own todo"]
  B --> C["Edit plan: reorder, drop, reword"]
  C --> D["Helper writes todo and messages"]
  D --> E["git rebase -i with helper env"]
  E --> F["Check log order, subjects, dependent branch"]
```

<a id="it-rwr-050"></a>
## IT-RWR-050 — extract and drop selected changes

**Where:** `tests/integration/default/rebase-sequencer.test.ts:224` · **Covers:** REQ-RWR-050 (the file also tags REQ-RWR-051)

A commit that modifies `keep.txt` and adds `new.txt`, followed by another commit. Extracting `new.txt` gives `after`, `extracted new.txt`, `target`; the two commits together reproduce the original tree and HEAD stays on `main`. Dropping the added file removes it from the commit (only `clean` can), keeps the modified file with its change and leaves a clean working tree. Dropping the modified file restores the parent version and keeps the added file. On a root commit adding `a.txt` and `b.txt` on an orphan branch `lone`, with a commit after it: extracting `a.txt` gives `after`, `root (a.txt)`, `root`, the kept part still the root and adding `b.txt` only, the two together the original tree, HEAD on `lone`, no orphan branch left and a clean tree; dropping `a.txt` leaves a root adding only `b.txt` (both failed before the change: `git reset --soft … <root>^`). This describe is where REQ-RWR-051's behaviour is actually exercised.

<a id="it-rwr-051"></a>
## IT-RWR-051 — Drop Selected Changes of a modified and an added file drops both, whatever rebase.autoStash says

**Where:** `tests/integration/default/rewrite-safety.test.ts:681` · **Covers:** REQ-RWR-051

Shipped behaviour. On a branch `work`: A, B (f.txt `one`), C (f.txt `two`, adds n.txt and c.txt), D. Drop Selected Changes of C's f.txt and n.txt, once with `rebase.autoStash=false` and once with `true`: HEAD is back on `work`, the history is D, C, B, C has f.txt `one`, no n.txt and its c.txt, the working tree is clean and *Drop Selected Changes: 2 removed from <C>.* is said. On e1193533 the one `checkout -- f.txt n.txt` failed as a whole, so f.txt kept `two` unstaged into the replay: with autostash off the replay refused and HEAD stayed detached, with it on the drop finished and ` M f.txt` was left. The plan-level cases are in IT-RWR-050 and UT-RWR-051.

A second describe, *IT-RWR-051 — Drop Selected Changes never writes over an untracked or ignored file, and finishes or goes back*. B1 (the single-file form shipped; dms widened it to mixed selections), twelve rows, each A, C, D on `work` and the user's files made at the tip before Drop Selected Changes of C runs: an untracked file `g` where C deleted `g`, alone and with C's added `n.txt`; an untracked directory `g/` (`g/mine`, `g/deep/mine2`) there, alone and mixed; an ignored `g/mine.log` there, alone and mixed; an ignored `g.log` where C deleted the force-added `g.log`; C replaced the file `g` by `g/h` and the user has `g/mine` (selection `g`, and `g` with `g/h`) or an ignored `g/mine.log`; C replaced the symlink `s` by `s/y` and the user has `s/mine` (selection `s`, `s/y`); C deleted `p/q` and the user has a file `p`, where the checkout needs the directory. Each asserts the user's files are as they were, HEAD on `work` at D, *Drop Selected Changes was not started: untracked or ignored files that no commit keeps are where it would write or remove the commit's files: <names>. Move them out of the way first.* said, and no confirmation asked. A file `sub` that C replaced by a submodule, with `sub/mine` in its checkout: refused with *… sub is the checkout of a repository of its own (a submodule) …*, `sub/mine` kept. Extract Selected Changes of C's deleted `g` with `g/mine` there is refused the same way, and `g/mine` is not committed. NB-a: C replaced the directory `p` (`p/q`) by a file or a symlink `p`, and only `p` is selected: it finishes (*1 removed*), HEAD on `work`, C keeps `c.txt` and has `p/q` back, the tree clean. NB-b: C added `nd/x.txt` and `nd` is read-only, so `clean` cannot remove it: HEAD is back on `work` at D, the tree clean, *Drop Selected Changes stopped: … Permission denied* said and nothing about a detached HEAD. On dae327f4's src all 17 fail (the user's files gone or the read failing on the directory that replaced `p`, the extract finished and committed `g/mine`, NB-a stopped with *cannot rebase: You have unstaged changes*, NB-b left HEAD detached).

A third describe, *IT-RWR-051 — Drop and Extract Selected Changes keep a change they do not own, and every hidden edit*. B2: on `work` A, B (f.txt `1`), C (f.txt `2`, adds n.txt and c.txt), D, E (f.txt `3`, n.txt `n3`), and a pre-commit hook that appends to a.txt, a file the plan never names, and fails (what a user saving a.txt while a slow hook runs does): Drop Selected Changes of C's f.txt stops at the commit, the way back refuses, a.txt keeps the appended line, `work` is at E, HEAD is at C (review 3: the mixed reset still runs) and *Drop Selected Changes stopped, and HEAD is still detached at <C>: could not check work out again (…), and putting <C>'s files back would write over what changed while it ran: a.txt. … To go back, click the commit in the status bar and choose work, once your files are as you want them.* is said, with *The selected files now hold the version before <C>, as far as the drop got, so committing everything here would commit the drop.* before the way back (review 4); Extract of C's n.txt goes back to `work` at E with a.txt's edit uncommitted (` M a.txt`) and only *… stopped: lint failed.* said. Review 3: a hook that stages an edit of a.txt makes it stop with nothing run (*… would unstage what was staged while it ran: a.txt …*, the edit still staged); a hook that makes f.txt executable makes it stop, the bit kept; C replaced the directory `p` (`p/q`) by a file (the hook saves `p/mine.txt`) or a symlink (an ignored `p/mine.log`), or replaced the submodule `sub` by a file or deleted it (the hook saves `sub/mine.txt`): the file is kept and the stop names it; with `submodule.recurse` on and C moving `sub` from S1 to S2, an edit the hook makes in `sub/s.txt` is kept. Review 4: C replaced the file `g` by `g/h`, or the file `sub` by a submodule (not checked out), the selection is that path and the hook does nothing but fail (FTD0): the commit is put back and HEAD is on `work` at the tip, the tree clean (on 6305edf5's src both stop at the commit naming the path). B adds `nd/g` and `nd/k`, C deletes `nd/g` and changes f.txt, E changes f.txt and c.txt, and the hook makes `nd` read-only (STEPFAIL): Drop Selected Changes of `nd/g` and f.txt stops at the restore's `clean`, HEAD at C, `nd/g` still there and f.txt still B's (the checkout after it did not run), and *… and putting <C> back stopped at git clean (…). work is where it was, and nothing outside the selected files was written. The selected files the restore did not reach still hold the version before <C>, …* is said. C is the root commit of `lone` (c.txt, keep.txt, n.txt), D, E (keep.txt), and the hook appends to c.txt (ORPH1): Drop Selected Changes of n.txt stops on `gongjubao-partial-<C>`, c.txt's edit kept, saying *HEAD is on the temporary branch gongjubao-partial-<C> at <C>* and *… choose lone, once your files are as you want them; then the branch gongjubao-partial-<C> can be deleted.* a.txt flagged `--assume-unchanged` with a local edit and a read-only `nd`, so `clean` cannot remove C's added `nd/x.txt`: the commit is put back, HEAD on `work` at D, and the edit is kept. B3 (shipped behaviour): on A, B (f.txt `1`), C (f.txt `2`), D, so that the pivot's checkout leaves f.txt alone, f.txt flagged `--assume-unchanged`, then `--skip-worktree`, with a local edit; Drop and Extract of C's f.txt are refused before anything runs with *<action> was not started: git does not show local changes to f.txt (marked assume-unchanged or skip-worktree, or outside the sparse checkout), and it would write over them or commit them. …*, the edit on disk and in no commit. Item 4: B adds the submodule `sub`, C replaces it by a file, D makes it a submodule again, and `sub/mine` is in its checkout: Drop Selected Changes of C's `sub` is refused (*… sub is the checkout of a repository of its own (a submodule) …*), `sub/mine` kept. Item 3: the user makes a file `g` where C deleted `g` while the confirmation is open: refused (*… files: g. …*), `g` kept. Item 6: an empty directory where C deleted `g` is not in the way: the drop finishes (*1 removed*) and `g` is back as the parent has it; Extract of C's `g`, a file C replaced by `g/h`, with an ignored `g/mine.log` there finishes (*1 moved to a new commit*), the history D, C extracted, C, and `g/mine.log` kept and not committed. In the second describe, Extract of C's deleted `g` with `g/mine` there is refused, naming `g/`, and `g/mine` is not committed; NB-a's confirmation and result count and name the file under the selection (*Remove 2 files' changes … Besides the selected files, this removes the commit's changes to p/q, under a selected path.*, *2 removed from <C> (p/q, under a selected path).*).

<a id="it-rwr-060"></a>
## IT-RWR-060 — Reset is guarded for every mode but Soft, before it asks anything

**Where:** `tests/integration/default/rewrite-entry.test.ts:102` · **Covers:** REQ-RWR-060 (Reset only; the other six actions are in [UT-RWR-060](#ut-rwr-060))

On a branch `work` with two commits, pushed to the remote so the older commit is already on the upstream. Two cases, with the mode picker answered by the test. Soft: Reset Current Branch to Here on the parent must go through and move HEAD to it. Hard: the same reset must be refused with HEAD unchanged, no `git reset` observed on the executor, and no warning that asks to confirm `Reset Hard` or names discarded work (a refusal message naming pushed or protected is allowed). Before, Soft was refused too, and Hard asked to confirm before the refusal. In `tests/integration/default/rewrite-safety.test.ts`: on a branch `work`, Interactively Rebase from Here, Edit Commit Message, Drop Commits and Modify Commit run as from the palette on S2, a commit of the branch `side`, each refuse with *Commit <S2> is not in the current branch*; HEAD, `work`, `side` stay where they were and no rebase starts. Failed on the code before: none of the four said anything within 15 s. With `a.txt` changed and Stash and Continue answered, the three that reach the guard (all but Drop Commits, which checks the selection first) refuse the same way without offering Stash and Continue, make no stash entry and leave `a.txt` as it was (on e1193533 they offered it, stashed, refused and popped).

A second block (`tests/integration/default/rewrite-safety.test.ts`): on `work` with A, B, C, then a side branch merged above C (E, M). Edit Commit Message of B, Squash of B and C, and Interactively Rebase from B are each refused with a message that says the commits after it include a merge, HEAD unchanged and the merge still there. On main the first two flattened M (a plain `rebase --onto` leaves merges out) and the interactive rebase opened its editor on a plan without M. Drop Commits of B, every modal answered yes, is refused the same way and never asks *Do you want to drop…* (on e1193533 the confirmation came first).

```mermaid
flowchart TD
  A["Pushed branch, reset to parent"] --> B{"Mode"}
  B -->|"Soft"| C["Not guarded: HEAD moves"]
  B -->|"Hard"| D{"Guard allows?"}
  D -->|"no, pushed"| E["Refused: no confirmation asked, no git reset"]
```

<a id="it-rwr-063"></a>
## IT-RWR-063 — Restore keeps work made since, asks, and moves only the branch it recorded

**Where:** `tests/integration/default/rewrite-safety.test.ts:1250` · **Covers:** REQ-RWR-011, REQ-RWR-063

The notification's button is held until an edit has been made, and each case then awaits the Restore the extension chains on that answer, to its end (rwrflake: waiting only for the branch to move let a case end while the Restore still ran `update-index` and `read-tree`, and the next case's reset timed out): Restore after Undo Commit, and Restore previous HEAD after a mixed reset, must each move the branch back and keep the edit, after a confirmation naming the branch; Restore previous HEAD after the user switched to `other` and committed must refuse ("HEAD is now other") and leave `other` where it was. On main all three ran `reset --hard`: the edits were lost and `other` was reset. The review of rewritesafe added two: Restore after Undo Commit with a commit `N` made since must refuse ("has moved since") and keep `N` committed (review 1; at dedab36 the compare-and-swap took the click-time sha and `N` was lost from the index and disk), and Restore after Undo Commit of a change to the tracked `a.txt` must put the commit back with a clean tree (review 5; at dedab36 it always refused, "not uptodate").

<a id="it-rwr-062"></a>
## IT-RWR-062 — the guard and the rebase it runs agree with git about a dirty tree

**Where:** `tests/integration/default/rewrite-dirty.test.ts:22` · **Covers:** REQ-RWR-062

Two commits then an uncommitted edit. With autostash false, git rejects `git rebase -i HEAD~1` and the guard also refuses with a stash remedy. With autostash true (13A), `d.txt` staged and changed again (`MM`): the extension's own Interactive Rebase, Drop and Rebase dialog arguments (`rebaseArgs`, `dropRangeArgs` and the dialog's `rebaseArgs`, all `--no-autostash`; the dialog's since 16A) are refused by git (`cannot rebase`) and leave `MM`; the control, a plain `git rebase -i HEAD~1`, is accepted and leaves ` M` (git's autostash lost the staging), and the guard offers to stash for both actions. On 58c1aa88 the arguments were accepted and the guard allowed.

A second block (`tests/integration/default/rewrite-safety.test.ts`) drives the commands on a branch `work` with `rebase.autoStash` set per case: Edit Commit Message of an older commit with an unstaged change elsewhere, Drop Selected Changes of an older commit with an unstaged change elsewhere, and Squash with a dirty tree under `rebase.autoStash=true` are each refused, the work and the history unchanged; all three lost the work on main, whose failed steps were recovered with `checkout --force`. Drop Selected Changes on HEAD with the selected `x.txt` changed is refused and the work kept (on main `reset`, `checkout` and `clean -f` deleted it). A failing pre-commit hook on a clean tree leaves HEAD back on `work` (an ordinary checkout) with an untracked file kept. Staged work: Edit Commit Message on HEAD with `s.txt` staged rewords only, the commit keeps its one file and `s.txt` stays staged; Edit Commit Message of an older commit, Squash and Extract Selected Changes with `s.txt` staged are each refused, the history and the staged file unchanged; Extract Selected Changes on HEAD with the selected `x.txt` changed but unstaged is refused, the change still unstaged. On main four of them committed the staged or unstaged work; the Squash case is refused there too (main's guard already wants a clean tree for a squash with `rebase.autoStash` off). Rewording `B`, which added `.env`, after `C` deleted and ignored it, must keep the local ignored `.env` and leave HEAD on `work` (review 4; at dedab36 the detach overwrote it and the replay deleted it).

A third block in `rewrite-safety.test.ts` answers **Stash and Continue**. Drop Commits that stops on a conflict with a staged, an unstaged and an untracked change set aside: the stop's warning says that Continue puts them back, and after the conflict is resolved **Continue** ends the rebase with the split back exactly and no entry left (on 8e538486 the entry stayed). **Abort** of the same stopped Drop puts the split back exactly too (on bcf0f827 the entry stayed). Edit Commit Message of an older commit with an unstaged change to `a.txt`: the history is reworded, `a.txt` has the change again, no `GongJuBao: set aside before` entry is left, and `Restored your changes to a.txt.` was said. Drop Commits of the commit that added `x.txt`, with `x.txt` changed: the drop runs, the change cannot go back (modify/delete), the entry `On work: GongJuBao: set aside before Drop Commits` is kept and the warning names its commit. Both failed on 101ae7cb, which stashed with no name and never put it back. This block runs with `rebase.autoStash=true`, as a user's config may have it, and four cases with a staged `a.txt`, an unstaged `c.txt` and an untracked `u.txt` each assert that `<action> needs a clean working tree.` was said and that the split is back exactly (`M a.txt`, ` M c.txt`, `?? u.txt`): Drop Commits, and Interactive Rebase with a plan from the stubbed rebase editor, each run and leave no entry; Interactive Rebase closed without a plan leaves HEAD and the split as they were and no entry; Interactive Rebase whose plan stops on a modify/delete conflict keeps the entry `On work: GongJuBao: set aside before Interactively Rebase from Here` and names it, and after `rebase --abort` and `stash apply --index <sha>` the split is back. On 58c1aa88 the first, second and fourth were not offered Stash and Continue and git's autostash put `a.txt` back unstaged. Three more, with only a submodule's own file changed, answer Stash and Continue up to five times. Drop Commits and Interactive Rebase (as IT-RWR-005 has it for Modify) are not offered it and say nothing of a stash: the history is `add sub`, A, no stash entry is made and the submodule's change is as it was; on ee80c1bb both were offered it and stopped with *set nothing aside*. Edit Commit Message of the older commit, which is not a rebase: offered once, it says `Stash and Continue set nothing aside: git made no stash entry, as for changes inside a submodule. Edit Commit Message was not started.`, starts nothing, and leaves HEAD, the stash list and the submodule's change as they were. A submodule case: Drop Commits and Interactive Rebase of C, a commit after `add sub`, with the submodule's change committed inside it and its pointer staged (`M sub`), each say *<action> was not started: sub is a submodule whose pointer is staged or which a file replaced. …*, are not offered Stash and Continue, start no rebase, leave HEAD, the stash list and `M sub` as they were; Drop Commits of X, older than `add sub`, with a file in the submodule's place (` T sub`) is refused the same way, the file kept. On db38bf5c the rebase started and stopped at its first pick. Drop Commits with `submodule.recurse=true` and only the submodule's file changed: offered once, *set nothing aside*, not started; on db38bf5c it dropped. The Drop Commits case with the staged/unstaged/untracked split also asserts *Restored your changes to a.txt, c.txt, u.txt.*, the names now read from the entry's commits With a pre-commit hook that appends to `x.txt`, which D changes later, Squash of B and C does not finish: `work` is still at D, no `autostash` entry, no conflicted path, the hook's change still in `x.txt` (on e1193533 it said *finished* with `UU x.txt` and git's own `autostash` entry). The same with `b.txt` changed and Stash and Continue: HEAD stays detached on the fold (git cannot check `work` out over the hook's change), `b.txt` is not popped onto it, the entry `On work: GongJuBao: set aside before Squash Commits` is kept and *Squash Commits stopped with HEAD detached, so your changes set aside before it were not put back: they are in the stash <sha>. Check work out again, then restore them from that stash.* is said. A hook that makes `d.txt`, which D adds: the replay stops and `rebase --abort` cannot undo it; the rebase is still in progress, `work` is at D, and the warning is *Squash Commits stopped, and its rebase is still in progress: … Continue or Abort the rebase from the header in Changes.* (on e1193533 it named only the detached HEAD). A hook that renames `work` to `work2` during Squash of B and C, with `b.txt` changed and Stash and Continue: *Squash Commits stopped with HEAD detached, and the branch work it started on no longer exists (renamed or deleted), so your changes set aside before it were not put back: they are in the stash <sha>. Check out the branch they belong on, then restore them from that stash.*, and nothing says to check `work` out again (dae327f4 did).

```mermaid
flowchart LR
  A["Dirty tree"] --> B["Set rebase.autoStash"]
  B --> C["Run git rebase -i"]
  B --> D["Ask mayRewrite"]
  C --> E{"Same answer?"}
  D --> E
```

<a id="it-rwr-063"></a>
## IT-RWR-063 — a recovery point restores, and refuses to clobber

**Where:** `tests/integration/default/rewrite-guard.test.ts:13` · **Covers:** REQ-RWR-063

Snapshot of every branch from real git marks `main` as checked out and `side` as not. After a hard reset, exactly one branch is reported moved, and restoring it returns the branch, HEAD and a clean working tree (update-ref alone would leave staged changes). If the ref moved again after the snapshot, `update-ref` with the stale expected value fails and the branch does not move.

```mermaid
flowchart LR
  A["Snapshot"] --> B["reset --hard HEAD~1"]
  B --> C["movedRefs: one"]
  C --> D["Restore: update-ref then reset --hard"]
  D --> E["Branch back, tree clean"]
  A --> F["Commit again"]
  F --> G["Restore with stale value fails, branch unchanged"]
```

<a id="e2e-rwr-040"></a>
## E2E-RWR-040 — the interactive rebase editor

**Where:** `tests/ui/rebase-editor.test.js:59` · **Covers:** REQ-RWR-040 (the file tags REQ-TST-030, REQ-TST-031; E2E-RWR-042 is the traced ID and is not implemented)

UI test through the real VS Code window. On a branch `work` with three commits, right-click `work two` in the Log and pick *Interactively Rebase from Here…* from VS Code's menu by keyboard; the `Rebasing Commits` tab opens. Checks: the table has headers Action, Hash, Subject and two rows (`work two`, `work three`), each offering Pick, Reword, Edit, Squash, Fixup, Drop; every row is draggable and focusable; Alt+Down on a focused row reorders to `work three`, `work two`; a dispatched drag/drop moves the row back. Drag is simulated with DOM events because WebDriver cannot perform HTML5 drag-and-drop. The cleanup answers the discard dialog and aborts any rebase.

```mermaid
flowchart TD
  A["Branch work with 3 commits"] --> B["Right-click commit in Log"]
  B --> C["Click Interactively Rebase"]
  C --> D["Rebasing Commits tab opens"]
  D --> E["Check headers, rows, actions"]
  E --> F["Alt+Down reorders"]
  F --> G["Dispatched drop reorders back"]
```

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| IT-RWR-003 | REQ-RWR-003 | Undo Commit is disabled on a pushed commit on a protected branch with a tooltip naming it and recommending Revert |
| IT-RWR-005 | REQ-RWR-004 | Detached-HEAD drop confirmation message |
| IT-RWR-010 | REQ-RWR-010 | Reset dialog offers the four modes against real git |
| IT-RWR-011 | REQ-RWR-010 | Selecting Hard shows the loss warning before the operation runs |
| IT-RWR-012 | REQ-RWR-011 | After a hard reset the notification names the prior SHA and Restore previous HEAD returns HEAD exactly |
| IT-RWR-021 | REQ-RWR-020 | Second scenario listed for REQ-RWR-020; the spec names no distinct case, so unclear (traceability lists it beside IT-RWR-020) |
| IT-RWR-022 | REQ-RWR-021 | Reword refused on a protected branch, naming commit and branch, end to end |
| IT-RWR-023 | REQ-RWR-022 | Reword notification offers Undo and Edit again and Undo restores the old message |
| IT-RWR-024 | REQ-RWR-023 | Rewording the root commit asks for its own confirmation |
| IT-RWR-030 | REQ-RWR-030 | Squash of three commits against real git through the command |
| IT-RWR-031 | REQ-RWR-030 | Fixup and Squash Into against real git through the command |
| IT-RWR-032 | REQ-RWR-031 | Squash/fixup of an invalid selection names the failing commit end to end |
| IT-RWR-040 | REQ-RWR-040 | The editor lists exactly the commits after the chosen base (partly shown by IT-RWR-047 and E2E-RWR-040) |
| IT-RWR-041 | REQ-RWR-041 | Every row action produces its todo verb through a real rebase |
| IT-RWR-043 | REQ-RWR-043 | The todo shown by View Git Commands equals the bytes git receives |
| IT-RWR-044 | REQ-RWR-044 | Reset in the editor returns every row to Pick in the original order |
| IT-RWR-048 | REQ-RWR-047 | Editor drives git rebase -i via GIT_SEQUENCE_EDITOR (the helper test IT-RWR-047 covers this behaviour under a different ID) |
| (partly IT-RWR-060) | REQ-RWR-060 | Adding a branch to the protected list disables all seven actions in the running extension. [IT-RWR-060](#it-rwr-060) covers only Reset, not the other six |
| IT-RWR-061 | REQ-RWR-061 | No rewrite starts during merge, rebase, cherry-pick or revert in a real repository |
| E2E-RWR-042 | REQ-RWR-042 | Reordering by drag and by keyboard in the UI (E2E-RWR-040 does exactly this under another ID) |

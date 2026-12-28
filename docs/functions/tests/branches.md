# Branches, tags, remotes and worktrees — tests

Back to [the reference](../REFERENCE.md#branches-tags-remotes-and-worktrees).

<a id="e2e-brn-001"></a>
## E2E-BRN-001 — the branches popup

**Where:** `tests/ui/branches-popup.test.js:52` · **Covers:** REQ-BRN-001

Drives the real VS Code window (vscode-extension-tester) against the `scratch` workspace after adding `feature/alpha`, `feature/beta` and `hotfix/urgent`. Checks, in order: the status bar branch widget is drawn and reads `main` (it is how the popup is opened); the popup opens titled `Branches — <repository>`; the separators drawn in the DOM are exactly `Current Branch`, `Local Branches`, `Remote Branches` in that order (Recent, Favourites and Tags are empty and omitted); typing `hotfix/urgent` leaves one row; choosing `feature/alpha` opens a second pick titled `feature/alpha` that contains `Checkout feature/alpha`, `Merge into Current` and `Delete`. The added branches are deleted afterwards even if a test fails.

```mermaid
flowchart LR
  A["Click status bar branch widget"] --> B["Popup opens, title names repository"]
  B --> C["Separators match expected sections in order"]
  B --> D["Type hotfix/urgent, one row left"]
  D --> E["Enter on feature/alpha"]
  E --> F["Actions pick titled feature/alpha with named actions"]
```

<a id="it-brn-001"></a>
## IT-BRN-001 — the branches popup opens

**Where:** `tests/integration/default/branches.test.ts:19` · **Covers:** REQ-BRN-001

Tier 2 (VS Code test host). A repository with `feature/a`, `feature/b`, `hotfix`, a tag `v1.0` and a remote-tracking `origin/main` is prepared. One test checks the fixture really has that shape (the control). The other runs `gongjubao.showBranches` without awaiting it and confirms HEAD, `git status --porcelain` and the current branch are unchanged, then closes the quick pick. The guarantee is only that opening the popup does not throw and does not modify the repository; the sections and actions themselves are not asserted here (the quick pick is never answered in the host). A third drives Switch Branch with the picker stubbed to choose `feature/b`, the second branch listed, and requires `git branch --show-current` to be `feature/b`: before d9152df every name after the first began with a newline and the switch stayed on `main`.

<a id="it-brn-030"></a>
## IT-BRN-030 — the branch argument lists, against real git

**Where:** `tests/integration/default/branches.test.ts:121` · **Covers:** REQ-BRN-030 (the Tests line that lists it); the block's own `@covers` is REQ-BRN-001, REQ-BRN-030, REQ-BRN-040. Until 2026-10-08 this block was titled IT-BRN-002 and traced to REQ-BRN-002 (search and filter), which it does not test

Runs three argument lists the extension builds against real git: the popup's `for-each-ref` (NUL comes from `%00` in the format, because `for-each-ref` has no `-z`), the tag list, and the merged probe (`--merged=refs/heads/main` with the commit attached; it replaced the `--no-merged` probe in prn201). Each must succeed and return what the product parses: branches and tags are listed, no branch name contains a newline, and a branch with an extra commit is the only one reported as not merged into `main` (with a merged branch as the control). It guards the failure mode where git rejects the arguments and the executor returns an empty list, which made the popup, tag list and unmerged warning silently report "nothing". It does not test filtering as you type (REQ-BRN-002), and it does not drive the View Commits offer of REQ-BRN-030; it checks that git accepts the merged probe's argument list, and still runs the two `--no-merged` spellings as a record of the old defect.

<a id="it-brn-020"></a>
## IT-BRN-020 — checking out a remote branch

**Where:** `tests/integration/default/branch-actions.test.ts:67` · **Covers:** REQ-BRN-020

A bare remote gets a branch `shared` that no local clone has seen; the clone fetches. Control: `origin/shared` exists and no local `shared` does. Action: run `gongjubao.checkoutBranch` with `origin/shared`. Must hold: `git rev-parse --abbrev-ref shared@{upstream}` is `origin/shared`, HEAD is `shared`, and the working tree is clean. Three cases cover a local `shared` that exists and differs (auditfix3, b3), the dialogs answered by replacing `showWarningMessage`. On `shared` with a commit `origin/shared` lacks, Reset to Remote leaves HEAD on `shared` at `origin/shared` (`reset --keep`; before, `branch --force` was refused and nothing was said). With a local change to a file the reset would change, nothing moves and the error is exactly "Could not reset shared to origin/shared: error: Entry 'local.txt' not uptodate. Cannot merge.", git's first line rather than its last. With `shared` checked out in another worktree, the first message is the worktree one, not the diverged question. The Check Out Existing answer is not tested.

```mermaid
flowchart LR
  A["Branch exists only on remote"] --> B["checkoutBranch origin/shared"]
  B --> C["Local shared tracks origin/shared"]
  C --> D["HEAD is shared, tree clean"]
```

<a id="it-brn-031"></a>
## IT-BRN-031 — nothing here is unrecoverable

**Where:** `tests/integration/default/branch-actions.test.ts:180` · **Covers:** REQ-BRN-031 (traced); the file also claims REQ-BRN-032

Three checks done with plain git, not through the product's dialogs. (1) A branch deleted with `git branch -D` is recreated at the SHA read beforehand and points at the identical commit. (2) After a hard reset that discards a commit, the discarded commit is still in the reflog in the format the recovery view reads, with a `reset: moving to` entry, and a branch can be created at it. (3) A pinned git behaviour: `git rev-parse --end-of-options <ref>` echoes the flag on stdout, so a SHA read that way is not a SHA, whereas `--verify` prints only the SHA. The product's `resolveRef` now uses `--verify`, so (3) documents why, rather than a live defect. None of these drive the Restore notification or the Recover command themselves, except one (gifix): with a tag `doomed` at `main` and a branch `doomed` one commit ahead, Delete Branch, answered *Delete Anyway* and *Restore*, names the branch's own commit and puts the branch back there. It failed on d28053fc (main c1afd7b8 has the same source) one step earlier: the unmerged probe read `heads/doomed` beside the tag, so nothing asked and `branch -d` refused; past that, the SHA was read with `rev-parse doomed`, the tag's.

A second block does drive the delete: `rel-1.0` tracks `origin/rel-1.0`, and the bare remote also has a tag `rel-1.0`. Delete Branch, answered *Delete Tracked Branch* and *Delete on Remote*, must delete the remote's `refs/heads/rel-1.0` and leave its tag where it was. It failed on main, which pushed `--delete origin rel-1.0` unqualified. One more (b4): with `origin/HEAD` set to `origin/main`, deleting `mirror-b4` (tracking `origin/main`) and picking Delete Tracked Branch shows the `origin/HEAD` refusal and asks nothing; `main` stays at the remote. It failed on a961c294 (the modal was asked).

```mermaid
flowchart LR
  A["Create and delete branch"] --> B["Recreate at saved SHA"]
  B --> C["Same SHA"]
  D["Commit, then reset --hard"] --> E["Reflog still holds the commit"]
  E --> F["Branch at that commit"]
```

<a id="it-brn-034"></a>
## IT-BRN-034 — deleting a remote branch

**Where:** `tests/integration/default/ref-chip.test.ts:120` · **Covers:** REQ-BRN-033

Against the real `origin` of the scratch workspace. Test 1: push `HEAD` as `gone`, fetch, create local `tracks-gone` tracking it, stub the warning modal to answer `Delete on Remote`, run `gongjubao.deleteRemoteBranch` with `{name: 'origin/gone', kind: 'remoteBranch'}`. Must hold: `origin/gone` disappears from `git branch -r` with no prune, it is gone from the bare remote, the local `tracks-gone` is untouched, and the confirmation text names `origin`, `gone` and `tracks-gone`. Test 2: after `git remote set-head origin -a`, deleting `origin/main` shows an error mentioning `origin/HEAD`, never asks for confirmation, and leaves `origin/main` in place. (One assertion message in test 1 reads "the local branch was deleted too" but the check asserts the opposite; see notes.) Two more (c5): a remote `teamr` on the same bare repository fetching `+refs/heads/*:refs/remotes/teamr/team/*`; deleting `teamr/team/foo` asks `Delete foo on teamr?` and deletes the remote's `foo`, leaving its `team/foo` (the decoy a name split would delete); and with no `origin/HEAD` recorded, the modal's detail says `origin has no recorded default branch here`. Both failed on a961c294.

```mermaid
flowchart LR
  A["deleteRemoteBranch origin/gone"] --> B["Modal names remote and orphaned local branch"]
  B -->|"Delete on Remote"| C["Gone on remote and in remote-tracking refs"]
  D["deleteRemoteBranch origin/main"] --> E["Default branch: error naming origin/HEAD"]
  E --> F["No confirmation, nothing deleted"]
```

<a id="it-brn-040"></a>
## IT-BRN-040 — tags, remotes and worktrees

**Where:** `tests/integration/default/manage.test.ts:17` · **Covers:** REQ-BRN-040 (traced); the file also claims REQ-BRN-041, 050, 060

Checks git's own state around these features in a real repository, mostly by running git directly: an annotated tag (`-a -m`) and a lightweight tag are different object types; deleting a tag locally leaves it on the remote (`ls-remote` still shows it); `git remote -v` lists both fetch and push lines; a worktree added for `wt-branch` appears in `git worktree list --porcelain` with its `branch refs/heads/wt-branch` (then `gongjubao.refreshWorktrees` is run, without asserting the view's content); a worktree whose directory is removed reports `prunable`. Paths are compared the way git prints them on Windows. The guarantee is about the git behaviour the features rely on, not about the dialogs.

<a id="it-brn-041"></a>
## IT-BRN-041 — Manage Tags deletes a tag locally

**Where:** `tests/integration/default/manage.test.ts:164` (the branch-area commands block) · **Covers:** REQ-BRN-041

Tag `v-cmd` exists. **Manage Tags** with the tag picked and the action declined leaves it (the control); with **Delete Locally** picked, `git tag --list v-cmd` is empty. Pushing and deleting on a remote are not driven here.

A second block in `tests/integration/default/manage.test.ts` : Delete Locally on an annotated tag says `Deleted the tag v-f6 (<commit>).` with **Undo**, keeps the tag object under `refs/gongjubao/tag/<ms>-<object>`, and Undo brings back the same tag object; when a tag of that name was made before the click, it is left and `A tag v-f6 was made since, so the deleted one was not restored.` is said (on 9ebbf3ff the refusal was not said). A tag the remote lacks is pushed without a question. A tag the remote has at another commit asks `Replace the tag v-f6 on origin?` with the detail naming both commits and **Replace Tag**; declined, the remote's tag stays (the control); answered, it is replaced. All three failed on 101ae7cb, which deleted with no message and refused the replacing push.

<a id="it-brn-050"></a>
## IT-BRN-050 — Manage Remotes adds, lists, renames, edits and removes a remote

**Where:** `tests/integration/default/manage.test.ts:188` (the branch-area commands block) · **Covers:** REQ-BRN-050

On a remote of its own, `upstream-cmd`, never `origin`, and with ordinary `https://example.com/…` URLs only (which URLs are refused is another case's subject). Five cases, each reading `git remote` back: **Add a remote…** with the URL not given adds nothing (the control), with it `git remote get-url upstream-cmd` is that URL; the list shows the fetch URL as the row's description and, once a push URL differs, *pushes to <url>* as its detail (none on `origin`, whose URLs are the same); **Rename** with no new name keeps it (the control), with `renamed-cmd` the old name is gone and the new one has the URL; **Edit URL** with nothing given leaves the URL (the control), with a new one both URLs follow it, then **Edit push URL** changes only the push URL; a URL with a password is in the box with `***`, and an edit of its path keeps the password; **Remove Remote** asks *Remove the remote upstream-cmd? Branches tracking it lose their upstream.*, declined it keeps the remote (the control), confirmed the remote is gone and `origin` stays. A command that did nothing fails each case on its answered half.

<a id="it-brn-051"></a>
## IT-BRN-051 — Prune Remote removes only what the remote no longer has, when confirmed

**Where:** `tests/integration/default/manage.test.ts:269` (the branch-area commands block) · **Covers:** REQ-BRN-051

`gone-x` is pushed to the fixture's bare remote, fetched, then deleted inside the bare repository, so `origin/gone-x` is stale. **Prune Remote** with the confirmation declined keeps it (the control); with **Prune** chosen, `git branch -r` no longer lists it.

<a id="it-brn-052"></a>
## IT-BRN-052 — Delete Merged and Gone Branches offers only those, names what is lost, and restores

**Where:** `tests/integration/default/manage.test.ts:294` (the branch-area commands block) · **Covers:** REQ-BRN-052

against the scratch repository and its bare origin. Four branches: `done-cmd` at the current branch (merged), `gone-merged-cmd` merged and pushed with an upstream, `gone-own-cmd` with a commit of its own and pushed, `open-cmd` with a commit of its own and no upstream. Both pushed branches are then deleted inside the bare repository and `git fetch --prune` makes them `[gone]`. The pick offers exactly `done-cmd` and `gone-merged-cmd` (picked) and `gone-own-cmd` (not picked, *upstream gone, not merged*), never `open-cmd` or the current branch. With all three picked and the question declined, no tip changes (the control); the question names each branch with its short tip, offers **View Commits** and **Delete Anyway**, and the lost commit's short hash and subject. Picking the two merged ones and **Delete** deletes them and keeps the other two; the notification names `done-cmd` with its tip. Then a commit lands on `gone-own-cmd` while its question is open (the stub makes it before answering **Delete Anyway**): the branch keeps the late commit and the error says *gone-own-cmd was not deleted: it moved to <short sha> after the question. Delete it again…*; with `git branch -D` it was deleted with that commit. Picking `gone-own-cmd` alone again asks in the single delete's words, now with 2 commits and the late one named; **Delete Anyway** deletes it and its `[branch]` section (both checked at the notification), the notification is the single delete's *Deleted gone-own-cmd, which was at <short sha>.*, and **Restore** puts it back at the same commit with its upstream and its description. It failed first: the command did not exist; the race and the restored settings failed on db945534.

re-review (each case red on fffe3c40): `alias-cmd`, a symbolic ref to `own-cmd` (a branch with a commit of its own), deleted with Delete, goes alone and the notification says *a symbolic ref to own-cmd. own-cmd stays.*; Delete on `own-cmd` with the alias on it asks about its 1 commit, and declined keeps it; the clean-up offers `done-cmd` (the control) and never `head-alias-cmd`, a symbolic ref to the current branch; `-lead-cmd` is not deleted, with *git branch cannot create* in the error. The restore case also checks that a bare `rebase` key comes back true. The last re-review (each red on 10993821): the question for `own-cmd` names *alias-cmd will point nowhere until you restore own-cmd* after a blank line and offers **View Commits**; with only `refs/tags/symtag-cmd` (symbolic) pointing to `own-cmd`, Delete still asks about its commit; `dangl-cmd`, a symbolic ref to a branch that does not exist, is deleted as a ref with *which does not exist* in the notification. IT-BRN-086 (in `tests/integration/default/branch-list.test.ts`): Delete on the rows `it-brn-alias` (a symbolic ref to `it-brn-a`) and `it-brn-c` names the alias as a symbolic ref in the question, lists it as `it-brn-alias → it-brn-a` in Restore All's notification with the sentence saying what the arrow marks, and Restore All brings it back as a symbolic ref.

A second case: `held-cmd`, checked out in a linked worktree, is not offered while `done-cmd` at the same commit is (the control). With a bisect started there from `held-cmd` and the worktree's HEAD then detached, Delete on `held-cmd` refuses (*the worktree at <path> has it checked out…*) and keeps it; after `git bisect reset` and a detached HEAD again, the same Delete goes (the control).

<a id="it-brn-061"></a>
## IT-BRN-061 — Create makes the worktree with its nested repositories at the branch

**Where:** `tests/integration/default/worktree-create.test.ts` · **Covers:** REQ-BRN-061

acceptance (1) and (4), through the runner the page uses (`createWorktree` on the extension's API), on a repository of its own in a temporary folder shaped like the mockup: `src` with `app/core`, `app/ui`, `docs`, a submodule `lib/proto` and a plain nested repository `vendor/sdk` (ignored in src) cloned from a bare origin that has `feature/x`. A new branch `feature/x` from `main`, full checkout, both nested repositories kept: every command succeeds; the worktree is on `feature/x`; its `vendor/sdk` is a worktree of the nested repository (in that repository's `git worktree list`) on `feature/x` tracking `origin/feature/x`, and the outcome says *tracking*; its `lib/proto` is at the commit `src` records; `app/core/a` is there. The submodule's local URL is allowed by tier 2's own global git config, not by the product. Watched failing first: `createWorktree is not a function`. A second case, in `tests/integration/default/manage.test.ts` (the branch-area commands block): **New Worktree** handed `wt-cmd` opens the page (a tab *Create a worktree of scratch*), and closing the tab makes no directory and no worktree record. Another group: the branch gives the submodule another name and another address, a second local repository, and the configuration has an address for the first name only. Without an answer, and with a no, `lib/proto` is not cloned, the outcome says `declined`, the configuration gets no address, and the other steps are done. With a yes, the clone comes from the address of the question. An address that changes while the question is open stops the clone. A submodule with its address in the configuration is cloned without a question. Change Sparse Folders asks the same way. The question has the address without its password and with a hidden character made visible. An address that can hide its host, such as `https://other.example?:a/@h.example/r`, gives no question and no clone. The host in the question is the one that git asks: a proxy in the test's own process and a script in the place of ssh note it for each form of an address. A remote in the user's own configuration with the name that the clone gives its remote changes the address of the question and of the clone. One with the address as its name changes neither. Before Create, the page has the step that writes the address, with the name and the address that Create then writes. The name of that remote comes from the user's own configuration, and not from the one of the repository, as in the clone. For three submodules, git reads `.gitmodules` one time and the configuration one time. Without a remote, a relative address follows the folder of the new worktree. git has no program for a scheme in upper case, such as `HTTPS://`, so the question refuses it. The question refuses the forms in which git takes the host from brackets in the user or in the path, or gives ssh the port as a part of the host. For 2000 accepted addresses made at random, always the same ones, `git fetch-pack --diag-url` names the same host and connects to nothing.

<a id="it-brn-064"></a>
## IT-BRN-064 — a nested repository gets its own branch, else one tracking origin, else a new one, and says which

**Where:** `tests/integration/default/worktree-create.test.ts` · **Covers:** REQ-BRN-061

Acceptance (2), on the same fixture with only `vendor/sdk` kept, four runs: a branch `mine` the nested repository has locally gives *local*; `feature/x`, which only its origin has, gives *tracking*; `nobody-has-it` gives *new*, the nested worktree on that new branch, and the outcome carries the nested repository's short HEAD for its result row; and `release`, which the nested repository's own checkout has (switched to it), gives *detached*, `--detach` at that commit, since git refuses a branch in two worktrees (measured). Watched failing first: `createWorktree is not a function`.

<a id="it-brn-065"></a>
## IT-BRN-065 — a submodule that cannot be cloned is reported; the worktree and the other nested repositories are kept

**Where:** `tests/integration/default/worktree-create.test.ts` · **Covers:** REQ-BRN-061

Acceptance (3), first half: the submodule's source folder is moved away, so its URL no longer answers. The submodule step fails with git's cause, *repository '…/proto' does not exist* (without its `fatal: `; before, the retry's last line *Failed to clone 'lib/proto' a second time, aborting*, which this case now refuses), and the command to retry (`submodule update --init -- lib/proto`); `vendor/sdk` is still made; the worktree's `README` and `vendor/sdk/f` are there, nothing rolled back. Remove This Worktree…, the second half, is the page's (E2E-BRN-064) and Delete's (IT-BRN-067). Watched failing first: `createWorktree is not a function`. A second case: the branch has a symbolic link to a folder outside at `vendor`. `vendor/sdk` is not made, the outcome names the link, the folder outside stays empty, and `lib/proto` is still made. Not on Windows. The outcome says `notStarted`, so the page offers no command to run again.

<a id="it-brn-066"></a>
## IT-BRN-066 — a sparse worktree holds the checked folders, and a later sparse-checkout keeps its nested worktree

**Where:** `tests/integration/default/worktree-create.test.ts` · **Covers:** REQ-BRN-064

REQ-BRN-064's acceptance (1), and the project's A with its guard, on IT-BRN-061's fixture (with a `tests` folder besides): Create with `app/core`, `app/ui` and `docs` checked and both nested repositories kept. Every command succeeds; the worktree has `app/core/a`, `app/ui/b`, `docs/d`, `README`, `.gitignore`, `vendor/sdk/f` and `lib/proto/p.proto`, and not `tests/t`; `vendor/v` comes along, since cone mode takes the files of every folder on the way to one in the set (the page's *on the way* box); `sparse-checkout list` is `app/core app/ui docs vendor/sdk`, the submodule's path not in it (B); the main checkout's status is unchanged and it is not sparse. Then a change and a new file in the nested `vendor/sdk`, which git does not know is there, survive `git sparse-checkout reapply`. The control, last: the same set without `vendor/sdk` deletes `vendor/sdk/new.txt`, as measured on git 2.56, so the test could fail. Not red first: written after the plan it runs (UT-BRN-064, red first), and the control stands in for it.

<a id="it-brn-067"></a>
## IT-BRN-067 — Delete and Prune take the nested repositories' worktree records with the worktree

**Where:** `tests/integration/default/worktree-create.test.ts` · **Covers:** REQ-BRN-065

in the `default` workspace: two plain nested repositories `nest067/sdk` and `nest067/gen` made in scratch (ignored through `info/exclude`), and a worktree made by Create (the extension's `createWorktree`) with both; the control is that each nested repository's `git worktree list` has a record of its nested worktree. Delete Worktree on the row: answered Cancel, everything stays; answered **Delete Worktree**, the worktree is gone and neither nested repository keeps a record (acceptance (1), (2); passed at once, since deletenest already removes a nested worktree in its own repository first). Prune after the folder was deleted by hand: the confirmation's detail names each nested record (`<path> — the record in the nested repository <root>`), and after **Prune** neither the worktree's record nor the nested ones are left (acceptance (3)). Watched failing first: `nest067/sdk keeps a record`. The run prints `Error: Unexpected SIGPIPE` from the extension host after the Prune case and still passes; not investigated.

Six cases, each watched failing on the code before the fix (the fix set aside, the cases run, the fix put back). **Prune leaves another gone record** of a nested repository (one made by hand outside the worktree, its folder deleted too) while it drops the one of the worktree pruned here (red: *another gone record of the nested repository was pruned too*, since Prune ran `git worktree prune` there; now `worktree remove --force <gone path>` per record, which git 2.56 takes). **Delete removes a worktree whose checkout never finished**: `worktree add --no-checkout`, its status every file a staged deletion (the control), is removed forced and the confirmation says *Its checkout never finished* (red: refused as having uncommitted changes). **Delete** and **Prune keep the commit of a detached nested worktree**: in `nest067/sdk`'s worktree, `checkout --detach` and a commit only it has; after Delete, or after the folder is deleted by hand and Prune, `for-each-ref --contains` in the nested repository finds a ref holding it and the confirmation names its short hash (probe p3, red: *the commit is not named*). A second block, *Delete and Prune keep a worktree's submodule work*, adds a submodule `nest067s/proto` to scratch (a commit reset in `afterEach`) and a plain `git worktree add` with it set up: with a commit in the submodule (the control: its repository is under `.git/worktrees/<id>/modules/`) and the folder deleted by hand, **Prune** names `nest067s/proto` and the commit is still in that store (read with `--work-tree` named, since git refuses to `chdir` to the gone one); with only a stash in the submodule (the control: its status clean), **Delete** refuses and names the stash (probes p8 and p10d, red: the store was pruned, the worktree deleted). The re-review of 3716ad9e added three, each watched failing first: **Prune keeps a store git cannot read** (its `objects` made unreadable, the control: `rev-list` fails there) and names it *could not be read* (probe p12c, red: the read counted as nothing and the store was pruned); **Prune keeps the submodule work of a record git lists no worktree for** (its `gitdir` file deleted, a second gone worktree so Prune has one to list; the control: `worktree list` does not name it) and names the record and `nest067s/proto` (probe p12d, red: skipped, then deleted by `worktree prune`); **Delete refuses a worktree whose submodule's submodule holds a commit on no remote**: `nest067s/proto` gets a submodule `inner` with a commit only it has, then both bumps are committed and proto's commits faked pushed (the controls: the inner store is under `…/modules/nest067s/proto/modules/inner`, the worktree is clean, proto has nothing on no remote) and Delete names `nest067s/proto/inner: 1 commit on no remote` (probe p12f, red: the worktree was deleted with it). The third check of fe4c13d4 added three more, red first: **Delete refuses a worktree whose stale submodule store holds a commit on no remote** (a commit in `nest067s/proto`, then `deinit -f`, the `.gitmodules` section renamed to `proto2` and committed, `update --init`; the controls: the checkout now uses another store, the old one still has the commit) and names `nest067s/proto: 1 commit on no remote` (G; red: skipped by its name, deleted); **Prune takes a live worktree with a relative record as live** (`worktree add --relative-paths` with a commit in its submodule, the control: its `gitdir` file is relative) and names neither it nor its record (E; red: called a record git lists no worktree for, its work in the way); **Prune does not name a locked record without its gitdir file** (the control: `worktree prune --dry-run --verbose` names the other gone record, not this one) (D; red: named as one Prune deletes).

Delete refuses a worktree whose folder is gone when its submodule has a commit on no remote. The message names the submodule, and the commit stays.

<a id="it-brn-063"></a>
## IT-BRN-063 — Prune Worktrees removes the record of a deleted directory, when confirmed

**Where:** `tests/integration/default/manage.test.ts:559` (the branch-area commands block) · **Covers:** REQ-BRN-063

A worktree is added and its directory deleted, so `git worktree list --porcelain` reports it prunable. **Prune Worktrees** with the confirmation declined leaves the record (the control); with **Prune** chosen the record is gone.

<a id="it-brn-033"></a>
## IT-BRN-033 — Recover Lost Commits puts a branch on a commit only the reflog knows

**Where:** `tests/integration/default/manage.test.ts:575` (the branch-area commands block) · **Covers:** REQ-BRN-032

A commit is made and then dropped with `git reset --hard HEAD~1`, so no branch contains it. **Recover Lost Commits** with that reflog entry picked and the name box cancelled creates nothing (the control). The entry of a reflog message `reset: [Show it](command:…)` gives a prompt in which this is text and no link. With the name `recovered`, `recovered` points at the lost commit.

<a id="it-brn-060"></a>
## IT-BRN-060 — the Worktrees view lists git worktrees, nested repositories folded into theirs

**Where:** `tests/integration/nested/worktrees.test.ts` · **Covers:** REQ-BRN-060

in the `nestedRepos` workspace (folders `app`, with the nested `vendor/sdk`, and `docs`), with a linked worktree of app (`wtpath1`, branch `it-060-app`) and one made by hand in the nested sdk (`sdk-wt`); the view's tree is read through the extension's `worktrees` API. First case: the headings are app and docs, in that order, and no row is the sdk or its worktree; app's rows are app and `wtpath1`, docs' row is docs. Second case: app's row reads `app` / `<branch> · this window`, its tooltip names its full path and `with vendor/sdk (nested repository)`; `wtpath1` reads `wtpath1` / `it-060-app`, its tooltip names its path and no nested repository (it was made without one). Both were watched failing on the old view, which had three headings, sdk one of them with `sdk-wt` under it, and rows labelled by branch. The other two cases are kept from the multi-root version: Open Worktree and Delete Worktree match a row's context value and not a heading's; a row carries no `command`, selecting it (`worktreesTree.reveal` with `select`; the view no longer redraws for a refresh that read the same list and the same open folders, with the open folders compared too, so the focus that worked around the lost click is gone) scopes the window and opens nothing, **Open Worktree** on the row asks for its folder with `forceNewWindow: true` and on a heading for nothing; **Delete Worktree** on the row, the confirmation answered, removes `wtpath1` without a repository picker. A fifth case (moved here from the multi-root version): a second refresh that reads the same worktrees fires no `onDidChangeTreeData`, and one after `git worktree lock` fires exactly one (the control). Each redraw makes VS Code forget the element behind a row's handle until the tree has fetched again, and a selection in that gap reached the extension as an empty one, so the window was not scoped; it was red on the view that redrew on every refresh, and the selection case timed out on that view 1 of 2 runs in `multiRoot` and 4 of 10 in `nestedRepos`. Removing the same set once is the unit test [UT-BRN-060](#ut-brn-060).

```mermaid
flowchart TD
  A["Add a linked worktree to repository 2"] --> B["Refresh the view"]
  B --> C{"One heading per repository?"}
  C --> D{"Row under repository 2 only?"}
  D --> E["Run Delete Worktree with the row"]
  E --> F{"Picker asked?"}
  F -->|"no"| G{"Directory gone?"}
```

<a id="ut-brn-001"></a>
## UT-BRN-001 — the sections, in the order the requirement fixes (and reading the refs)

**Where:** `tools/branches.test.mjs:32`, `tools/branches.test.mjs:89` · **Covers:** REQ-BRN-001

Two describe blocks of pure unit tests over the popup's data layer. Sections: the order is exactly Current, Recent, Favourites, Local, Remote, Tags and every section has a label; a section with nothing in it is omitted; a branch appears in one section only (Recent and Favourites take it out of Local); the order holds when the middle sections are empty; a ref is sorted by its full ref name, so `origin/main` is remote because of `refs/remotes/` and `feature/origin/main` stays local. One test in this block also checks that Recent and Tags can be hidden independently (REQ-BRN-004's toggles). Reading the refs: the `for-each-ref` argument list asks for heads, remotes and tags in one invocation with every field the popup shows; real records parse into name, full ref, upstream, short hash, current flag and track text; the empty trailing record is ignored, and (since d9152df) a record preceded by the newline `for-each-ref` prints after each `%00` parses to the bare name, not `\nname`. The `-z` flag is deliberately not asserted (git's `for-each-ref` rejects it); whether git accepts the list is [IT-BRN-030](#it-brn-030).

<a id="ut-brn-002"></a>
## UT-BRN-002 — search

**Where:** `tools/branches.test.mjs:157` · **Covers:** REQ-BRN-002

Pure unit test of the text a popup row can be found by (`rowDescription` in `src/core/branches/popup.ts`; two cases). The popup's quick pick searches label, description and detail (`matchOnDescription`, `matchOnDetail`), so what a row says is what it can be found by. First case: a branch tracking `origin/main` with hash `a1b2c3d` and a `2 incoming` summary has the description `a1b2c3d  → origin/main  2 incoming`, so typing the upstream finds it. Second case (the control): a branch with no upstream has only its hash, with no arrow. Until 2026-10-09 this block tested `matchesFilter` (name, upstream, empty query), a matcher nothing called; it was deleted because the picker does its own matching. It tests the description text, not typing into the real quick pick.

<a id="ut-brn-003"></a>
## UT-BRN-003 — favourites

**Where:** `tools/branches.test.mjs:172` · **Covers:** REQ-BRN-003

Pure unit test of how favourites shape the sections. A favourite moves into a Favourites section that sorts above Local; with the favourites-only option the list is reduced to Current and Favourites (no Local, no tags); a remote branch or a tag named in the favourites list never produces a Favourites section. Persistence per repository is not tested here (see the planned IT-BRN-003 below).

<a id="ut-brn-004"></a>
## UT-BRN-004 — grouping by prefix

**Where:** `tools/branches.test.mjs:197` · **Covers:** REQ-BRN-004

Pure unit test of `groupByPrefix`. `feature/a`, `feature/b`, `main` gives one `feature` node holding `a` and `b`, with `main` left at the root; a prefix carrying one branch is not collapsed; deeper prefixes nest (`feature/ui`, `feature/api`); a flat list stays flat.

<a id="it-brn-005"></a>
## IT-BRN-005 — Pull into and Update act on the branch that was picked

**Where:** `tests/integration/default/branch-pull.test.ts:18` · **Covers:** REQ-BRN-005

Real VS Code against the scratch repository and its remote. A branch `feature` is pushed with two commits and the local `feature` is moved one back, so the remote is one ahead, while `main` stays checked out. The branches popup is driven through its real command: its branch list (a `createQuickPick`) is replaced by a stand-in that accepts the `feature` row, and the actions list is answered with the action's id. **Update** moves `feature` to the remote's commit while `main` and `HEAD` stay where they were, so nothing was checked out. **Pull into main Using Merge** leaves `main` containing the remote `feature` commit. **Checkout and Rebase onto Current** on `feature`, with `main` one commit ahead of where `feature` left it (the control: `main` is not an ancestor of `feature`), leaves HEAD on `feature` with `main` its ancestor (auditfix3: a review's lead that the rebase went onto `feature` itself; the case passed on that code, so it stays as the guard). Before the fix both ran a bare `git pull` on `main`, so both cases failed. A third case (pullsafe): the bare remote advertises `refs/heads/--upload-pack=<script>` on a commit of its own, an ordinary fetch brings it in as a remote-tracking ref (the control), and Pull into Using Rebase on that row must not run the script (no marker file) and pulls the ref itself (FETCH_HEAD is its tip). A fourth: the remote advertises `refs/heads/+main` on a commit `main` does not have; Pull into Using Merge from `origin/+main` leaves FETCH_HEAD at `+main`'s tip, where `pull origin +main` force-fetched `main`. Before the fix both ran a bare `git pull` on `main`, so both cases failed. A third case (pullsafe): the bare remote advertises `refs/heads/--upload-pack=<script>` on a commit of its own, an ordinary fetch brings it in as a remote-tracking ref (the control), and Pull into Using Rebase on that row must not run the script (no marker file) and pulls the ref itself (FETCH_HEAD is its tip). A fourth: the remote advertises `refs/heads/+main` on a commit `main` does not have; Pull into Using Merge from `origin/+main` leaves FETCH_HEAD at `+main`'s tip, where `pull origin +main` force-fetched `main`. Three more: with `feature` checked out in a linked worktree, Update shows *feature is checked out in another worktree (&lt;path&gt;), so Update cannot move it here.* and `feature` stays put (the control); with remote `teamr` fetching `+refs/heads/*:refs/remotes/teamr/team/*` and `feature` tracking `teamr/team/feature`, Update fast-forwards `feature` from the remote's `feature`; with `main` as its upstream, Update says `feature tracks the local branch main…` and moves nothing. All three failed on a961c294. A further case: with `*.log` excluded, `feature` tracking `x.log` and an ignored local `x.log` holding `precious`, **Checkout and Rebase onto Current** on `feature` is refused (its checkout is `checkoutArgs`'s, with `--no-overwrite-ignore`): `x.log` still holds `precious` and HEAD stays on `main`. It failed before: its own `switch` overwrote `x.log`. A last case: Checkout and Rebase on `-r/x`, a remote-tracking ref of a remote named `-r`, shows an error naming it (*begins with "-"*) and leaves HEAD on `main` where it was; it was an unhandled throw from `checkoutArgs` before. Five more (hostcov), on the two rows no case reached: **Compare with Current** on `feature`, one commit above `main` that adds a file, opens Compare Versions on the two hashes (its `diff --name-status` names both) and says nothing; with `feature` at `main`'s commit it says *feature and main are the same commit* and runs no diff; from a ref chip whose ref `gone` does not exist it says *Could not resolve gone or main* and runs no diff. **New Worktree** with the path `<tmp>/feature tree` typed with spaces around it adds a worktree there with `feature` checked out at its commit; Escape on the path adds none (the control). With four defects planted in `popup.ts` (the branch compared with itself, the same-commit and unresolved checks skipped, the branch left out of `worktree add`) the four cases failed and the control passed.

```mermaid
flowchart LR
  A["feature behind origin/feature, main checked out"] --> B["Branches popup: feature"]
  B -->|"Update"| C["feature = origin/feature, main and HEAD unchanged"]
  B -->|"Pull into main Using Merge"| D["main contains origin/feature"]
```

<a id="ut-brn-005"></a>
## UT-BRN-005 — the action set

**Where:** `tools/branches.test.mjs:228`, `tools/branches.test.mjs:304` · **Covers:** REQ-BRN-005; the second block's own `@covers` says REQ-BRN-004, which looks like a typo

The first block covers Pull into and Update: "Pull into {0} Using Merge" names the branch the pull lands on (`Pull into main Using Merge`); the pull's source is a remote branch itself or a local branch's upstream, and the arguments are `pull --no-rebase|--rebase --end-of-options <remote> <branch>`, or nothing when there is no source; Pull into is offered on a remote branch but not in detached HEAD; Update on another branch is `fetch --end-of-options <remote> refs/heads/<b>:refs/heads/<local>` and on the current one `pull --ff-only`; Update is not offered on a remote branch, and Push… (that label) is offered on the local, current, favourites and recent sections and not on a remote branch (psh229). With pullsafe, the branch goes as `refs/heads/<branch>`, so `origin/--upload-pack=/tmp/x` and `origin/+main` pull those refs; a remote whose name begins with `-` gives no argv and `pullIntoOptionLike` names it, for the error the popup shows. A remote ref is split by the repository's known remotes, longest first (`remoteBranchOf`): with remotes `origin`, `team` and `team/a`, `team/a/main` is remote `team/a`, branch `main` (on main it was `team` + `a/main`); `team/x` stays `team` + `x` (the control), and a name under no known remote gives no argv.

The second block is the per-branch action table. The ids are exactly the 15 rows of the requirement, in order (checkout, new branch, checkout and rebase, compare, diff with working tree, rebase current onto, merge into current, pull using merge, pull using rebase, rename, update, delete, push, show in log, new worktree). Labels with a placeholder take the real branch name (`New Branch from feature/x…`, `Checkout feature/x`, never "Selected"); labels without a name keep the specified wording (`Checkout and Rebase onto Current`, `Rebase Current onto Selected`, `Merge into Current`, `Show Diff with Working Tree`); a label with no placeholder (`Update`) is left alone. The table contains `Show in VCS Log`, but the UI layer filters it out (`src/branches/popup.ts:253`), which is why the reference says the popup does not offer it. `updateArgs` takes git's own split of the upstream (`%(upstream:remotename)\t%(upstream:remoteref)`, c13): `origin\trefs/heads/foo` fetches the remote's `foo` whatever `%(upstream:short)` reads, `team/a\trefs/heads/main` is remote `team/a`, `.` (a local upstream) gives `{ local }`, and an empty line gives null.

<a id="ut-brn-006"></a>
## UT-BRN-006 — enablement reflects reality

**Where:** `tools/branches.test.mjs:337` · **Covers:** REQ-BRN-006

Pure unit test of which actions are enabled and why not. Rebase is disabled in a detached HEAD with `Rebase is not possible in the detached HEAD state`; Update is disabled with no upstream (`Tracked branch is not configured for feature/x`), enabled once one exists, and disabled for a branch held by another worktree (naming its path); Delete is refused for the current branch (`The branch you are on cannot be deleted`) and for a protected branch; merge and rebase onto the branch you are on are disabled; a local-only action (Rename) is disabled on a tag with a reason containing `local branches only` instead of being hidden. A final loop asserts that every disabled action, in three situations, carries a reason.

<a id="ut-brn-007"></a>
## UT-BRN-007 — incoming and outgoing

**Where:** `tools/branches.test.mjs:398` · **Covers:** REQ-BRN-007

Pure unit tests of `parseTrack`, `describeTracking` and `lastFetchLabel`, using real `%(upstream:track)` output. `[ahead 1, behind 2]`, `[ahead 1]`, `[gone]` and empty are read correctly; no upstream is distinguished from an upstream with nothing to report; a diverged branch shows `3 incoming` and `2 outgoing`; a branch of a never-fetched repository says `never fetched` and contains no `0`; counts from a repository that has never fetched are qualified as possibly not fetched; `up to date` appears only after a fetch; an untracked branch has no text; a gone upstream is named. The fetch line is `Last fetch: never` or `Last fetch: 2026-09-02T08:30:00Z`.

<a id="it-brn-010"></a>
## IT-BRN-010 — every New Branch argument list creates the branch

**Where:** `tests/integration/default/branch-actions.test.ts:410` · **Covers:** REQ-BRN-010

Every form `createArgs` builds (check out, overwrite and check out, check out from a start point with no tracking, create, overwrite, create from a start point) is run against the scratch repository, and each branch must exist at `main`; the overwrite-and-check-out form must leave that branch checked out; a name beginning with `-` must be refused by git as a branch name, never read as an option. On the old code `checkout -b --end-of-options <name>` failed every time.

A second block in `tests/integration/default/manage.test.ts` (F12 of the git-operations audit) drives New Branch with Overwrite picked (the name box, `withBranchName`'s stand-in, takes `f12`, which exists: the box says so and lets it through to Overwrite). A branch `f12` two commits ahead of the start point: the modal is `Move the branch f12 to <start>?`, its detail names the tip and lists the two subjects only it has, **Move Branch** is offered; declined, `f12` stays (the control); answered, it moves and the old tip is kept under `refs/gongjubao/branch/<ms>-<sha>`. A branch whose commits are all on other branches gets the other detail. Two more: after Move Branch, `Moved the branch f12 to <start>.` is said with **Undo**, and Undo puts `f12` back at its old tip; when `f12` was moved again before the click, it stays and `The branch f12 has moved since, so it was not put back.` is said. Both failed on 9ebbf3ff, which said nothing after the move. Both failed on 101ae7cb, which moved the branch without asking. One more: with `f12` existing, the options step offers Overwrite unpicked, and Enter on the step as it opens asks nothing and leaves `f12` at its tip (red with Overwrite preselected, a mutation not committed). In the F12 block, one more: `f12` overwritten with Check out picked, so it is the current branch at the start point when Undo is clicked (the control); Undo puts it back at its old tip, still checked out, with a clean status.

<a id="ut-brn-010"></a>
## UT-BRN-010 — creating a branch

**Where:** `tools/branch-actions.test.mjs:172` · **Covers:** REQ-BRN-010 (one test also covers REQ-BRN-013)

Pure unit test of `createArgs`, `createTitle` and `unsetUpstreamArgs`. By default the command is `branch --end-of-options <name>` (no checkout); with checkout it is `switch -c`; overwrite is `--force` for `branch` and `-C` (not `-c`) for switch; tracking adds `--track` or `--no-track` and is absent when neither was asked; `branch --unset-upstream` has its own argument list; a start point (`v1.0`) is appended and the title reads `Create Branch from v1.0` (or `New Branch` with none); options are terminated before a name that looks like one (`--upload-pack=/tmp/x`). The dialog itself (steps, option multi-select, per-root errors) is not driven here.

One more case: `overwriteDetail` for no commits lost, one (singular), and seven (five subjects, then `… and 2 more`).

<a id="ut-brn-011"></a>
## UT-BRN-011 — branch name validation, one message per condition

**Where:** `tools/branch-actions.test.mjs:32` · **Covers:** REQ-BRN-011

Pure unit test of `isValidBranchName` and `branchNameProblem`. A table of 19 names, each checked against `git check-ref-format --branch` on git 2.55, must agree (`feature/x`, `über/ä` valid; trailing `/`, `..`, leading `-`, space, backslash, `~^:?*[`, leading `.`, `.lock`, `@{`, trailing `.`, `//` invalid). Empty and whitespace ask for a name, `HEAD` is reserved (valid for the plain format check, so it is its own rule), the six conditions render six distinct sentences, the file/directory collision is caught both ways (`feature` against `feature/x` and the reverse), and a clean name returns no problem.

<a id="ut-brn-012"></a>
## UT-BRN-012 — prefix suggestions

**Where:** `tools/branch-actions.test.mjs:148` · **Covers:** REQ-BRN-012

Pure unit test of `suggestPrefixes`. From `feature/a`, `feature/b`, `bugfix/one`, `main` it offers `feature/` and not `bugfix/` (only one branch); typing `fe` narrows to `feature/`, an unmatched string gives nothing, and a prefix already typed in full is not suggested again.

<a id="ut-brn-014"></a>
## UT-BRN-014 — the typed name made one git takes

**Where:** `tools/branch-actions.test.mjs:96` · **Covers:** REQ-BRN-014

Pure unit test of `fixBranchName` over the table in `tools/fixtures/branch-name-fixes.json`: 30 rows of the typed text, the box while typing and the name on Enter. A space becomes `-` (`my feature`), every other refused character `_` (`fix: crash?` → `fix_-crash_`, `~^:?*[\`, a tab, DEL), `..` and `//` fold, `@{` becomes `@_`, a leading space or `/` is dropped, a leading `-` and a component's leading `.` become `_`, `.lock` before a `/` becomes `_lock`; `feature/`, `trail.`, `end.lock` and `x.lock./` stay while typing and become `feature`, `trail`, `end_lock` and `x_lock` on Enter; `@`, `über/ä` and `feature/x` are left alone. Every accepted name passes `isValidBranchName`, and the function leaves its own answers as they are, so it can run on every key. The table was checked with `git check-ref-format --branch` on 2.56 and 2.25 (every accepted name taken, every changed typed text refused); IT-BRN-014 asks git again. It failed first (60 cases: the function did not exist). brn012 (E2E-BRN-012 lost keys once: `e2e-my branch: x` showed `e2e-my--x`): `nameBoxWrite` is put through a model of the box and the extension, where the box reports each value 0 to 10 keys late and a write lands one key after it is made, as VS Code's QuickPick does (a programmatic `value` replaces the box and is reported back). For each typed text of the table the box ends as a slow typist's does. The control: the old rewrite, made from each value alone, in the same model at a lag of 3 ends `e2e-my-bra_-x`.

<a id="ut-brn-020"></a>
## UT-BRN-020 — checking out

**Where:** `tools/branch-actions.test.mjs:216` · **Covers:** REQ-BRN-020; the block's `@covers` also names REQ-BRN-023 and REQ-BRN-024

Pure unit test of the checkout helpers. A remote branch becomes `switch -c foo --track --end-of-options origin/foo` (not a detached checkout of the remote ref); the local name a remote ref would take is worked out against the known remotes (`upstream/feature/x` is `feature/x`, a bare `main` gives none); a differing local branch produces a two-choice question that names both the local and the remote branch instead of resetting; a tag gets a detached-HEAD warning offering `Create a Branch Here` (REQ-BRN-023); the worktree conflict message reads `Branch 'feature/x' is already checked out in a worktree at: <path>` (REQ-BRN-024); the holding worktree is found in real `git worktree list --porcelain` output, and a detached worktree, which has no `branch` line, holds nothing. The real remote checkout is [IT-BRN-020](#it-brn-020).

<a id="it-brn-022"></a>
## IT-BRN-022 — Smart Checkout restores its own stash, not one made during the checkout

**Where:** `tests/integration/default/stash-identity.test.ts:91` · **Covers:** REQ-BRN-021, REQ-BRN-022

A post-checkout hook stashes a file of its own while Smart Checkout runs. After Smart Checkout of `other` with `f.txt` changed, the branch is `other`, the hook's stash is still listed and its file did not come back. On the old code the pop took `stash@{0}`, the hook's.

<a id="it-brn-023"></a>
## IT-BRN-023 — Force Checkout keeps a backup of every local change

**Where:** `tests/integration/default/stash-identity.test.ts:130` · **Covers:** REQ-BRN-021

With `a.txt` in the way, `b.txt` changed, `c.txt` staged and `u.txt` untracked, Force Checkout (*Discard and Check Out*) must check out `other` and leave a stash holding all four (`^2` the staged file, `^3` the untracked one), named by its commit in the message. On the old code `checkout --force` discarded them all.

<a id="it-brn-035"></a>
## IT-BRN-035 — Force Checkout keeps an ignored file the target tracks

**Where:** `tests/integration/default/stash-identity.test.ts:457` · **Covers:** REQ-BRN-021

The review of stashsha. An ignored `cfg.local` that the target branch tracks, which the checkout overwrites without asking, must be in a backup stash (`stash push --all` with exactly the paths `ls-files -o -i --exclude-standard` and `ls-tree -r <target>` share); it failed on 263cce4.

<a id="e2e-brn-021"></a>
## E2E-BRN-021 — the local-changes dialog: its commands, Smart first, and Show Files

**Where:** `tests/ui/local-changes-dialog.test.js:58` · **Covers:** REQ-BRN-021

Drives the real window against the `scratch` workspace: `sw-other` changes twelve files that are also changed locally, and **Switch Branch** to `sw-other` is refused. The modal's message is the one sentence *Your local changes to 12 files would be overwritten by checkout.*; its detail names the first five files and `…and 7 more (Show Files)`, then *Smart Checkout stashes them, switches, and restores them:* with the `$ git stash push`, `$ git switch --no-overwrite-ignore --end-of-options sw-other` and `$ git stash pop --index --end-of-options <that stash>` lines, and no *Git Checkout Problem*; **Smart Checkout** is the one default (not secondary) button and has focus (on Linux VS Code draws it last, on the right); **Force Checkout** and **Show Files (12)…** are there; dismissing the modal leaves the branch, the index and the local changes as they were. It saves shots of the modal in three themes to `.vscode-test/screenshots/brn021-dialog-*.png`. On the commit before its cases failed: no Show Files button. Since C, Show Files on a branch switch opens the switch page, and its cases moved to [E2E-BRN-025](#e2e-brn-025) (the file list, a file's diff); Pull's Show Files keeps the list.

```mermaid
flowchart LR
  A["Switch Branch: sw-other"] --> B{"refused: local changes"}
  B --> C["modal: files, Smart's commands"]
  C -->|"Show Files (12)…"| D["list: Back + 12 files"]
  D -->|"a file"| E["its diff; the list stays"]
  E --> D
  D -->|"Back / Escape"| C
  C -->|"Cancel"| F["nothing changed"]
```

<a id="e2e-brn-022"></a>
## E2E-BRN-022 — a branch switch shows the busy bar while git is still switching

**Where:** `tests/ui/checkout-busy.test.js:41` · **Covers:** REQ-LOG-130

. The views' busy bar (DESIGN §8.1, native views) covered the refresh after a switch, not the `git switch` itself, which on a large repository is the long wait. A `post-checkout` hook in the scratch repository marks while it runs and holds the switch for 8 s. **GongJuBao: Switch Branch** to `held-switch`; once the hook has started and 3 s later (past the 300 ms clock and any refresh the file watcher starts), with the hook still running, the Repositories view's progress bar must read busy, and not busy within 20 s after the hook ends; the branch is then `held-switch`. The busy check is E2E-GIT-042's, whose control shows it can read true. It failed on the code before the change (no bar while git ran). Enter is pressed once the picker has filtered to `held-switch` alone.

<a id="it-brn-021"></a>
## IT-BRN-021 — a checkout never overwrites an ignored file the target tracks

**Where:** `tests/integration/default/branch-switch.test.ts:179`, `tests/integration/default/branch-switch.test.ts:239`, `tests/integration/default/pull-file-list.test.ts:16` (three blocks with this ID) · **Covers:** REQ-BRN-021

`git switch` overwrites an ignored file the target tracks with exit 0 and no message (git 2.56, checked by hand), and Smart's `--include-untracked` stash leaves ignored files out. `*.log` is ignored, `other` tracks `x.log`, and `x.log` is here as an ignored file holding `precious`. First case, a plain Checkout with nothing else in the way: the switch (now with `--no-overwrite-ignore`) is refused, the modal is answered **Smart Checkout**, and afterwards the branch is `other`, `x.log` is the target's, a stash named `gongjubao: switch other backup (ignored files)` holds `precious` in its untracked tree (`stash@{n}^3:x.log`), and an information message names that stash's commit. Second case, the same with `f.txt` also in the way: the same, and `f.txt` carries both the target's change and the local one (Smart's own stash popped). Both failed before the fix with no stash for the ignored file: the first because the plain switch overwrote `x.log` at once, the second because Smart's stash left it out and its switch overwrote it.

Second block: Checkout Tag or Revision with `f.txt` typed, while `f.txt` has a local change, shows an error naming it (*not a branch, tag or commit*), spawns no checkout and leaves the change and HEAD as they were; before the fix `checkout --no-overwrite-ignore f.txt` ran with exit 0 and the change was gone. The control types the tag `v1`: HEAD is detached at it and the local change is carried along.

Third block (hostcov) B: Pull's local-changes dialog. `origin/main` is one commit ahead and changes `f.txt`, which has a local change. The modal offers *Smart Pull*, *Force Pull* and *Show Files (1)…* and is answered with Show Files. The list (a `createQuickPick`, replaced by a stand-in that accepts `f.txt`'s row and then Back) is titled *… origin/main against your files* and holds Back and `f.txt` (no folder). Accepting `f.txt` opens its diff (a tab named for it), Back asks the same question again, and dismissing that pulls nothing: HEAD, the index and the local change stay. Red with the diff call removed (no tab within 10 s) and with the modal not asked again after Back.

A checkout while the user has an operation open: `main`, `side` and the tag `v1` change the same line, and a rebase or a merge of `side` stops on it with the resolution staged. git checks out a tag at that time, and only says that f.txt is in the way. Smart Checkout, Force Checkout and the switch page are refused: HEAD and the index stay the same, the stash list is empty, the operation is still open, and the message names it. The three are refused also when the merge is opened while the question is answered. git itself refuses a branch. During a bisect, Smart Checkout of the tag works as before.

<a id="it-brn-028"></a>
## IT-BRN-028 — Smart Checkout shows its commands, switches with git switch and keeps the changes

**Where:** `tests/integration/default/branch-switch.test.ts:77` · **Covers:** REQ-BRN-021

A. With `f.txt` changed locally and on `other`, the dialog's first button is **Smart Checkout**; its message is *Your local changes to 1 file would be overwritten by checkout.* and its detail lists `f.txt`, *Smart Checkout stashes them, switches, and restores them:* and the three commands after `$ ` (`git stash push --include-untracked -m …`, `git switch --no-overwrite-ignore --end-of-options other`, `git stash pop --index …`), with no *Git Checkout Problem*; the extension spawns `switch --no-overwrite-ignore --end-of-options other` twice (the refused one, then Smart's) and never `checkout`; afterwards the branch is `other`, `f.txt` still holds the local change and the stash list is as the case found it (an entry an earlier case left is not this one's: IT-SHV-002's failed it in every 0.11.7 release half). It failed before the change (no commands in the text).

<a id="it-brn-029"></a>
## IT-BRN-029 — Force Checkout is a second step that names the loss, then switches

**Where:** `tests/integration/default/branch-switch.test.ts:106` · **Covers:** REQ-BRN-021

A. With `f.txt` in the way, Force Checkout asks a second time, and that confirmation names the loss (*Discard your local changes…*); answered, the extension switches with `switch --no-overwrite-ignore --end-of-options other`, the branch's `f.txt` is in place and the local one is in `stash@{0}`. Declining the confirmation (the control, which passed before the change too) leaves the branch, the file and the stash list as they were.

<a id="it-brn-024"></a>
## IT-BRN-024 — Don't Checkout leaves everything alone

**Where:** `tests/integration/default/branch-switch.test.ts:133` · **Covers:** REQ-BRN-021

With `f.txt` in the way, the dialog is dismissed. One dialog and no error are shown; the only branch change spawned is the refused `switch --no-overwrite-ignore --end-of-options other`, nothing is stashed, and the branch, `f.txt` and the stash list are as they were. It failed before the change, which spawned `checkout`.

<a id="ut-brn-021"></a>
## UT-BRN-021 — smart checkout and the plain and forcing checkouts

**Where:** `tools/branch-actions.test.mjs:269`, `tools/branch-actions.test.mjs:423` · **Covers:** REQ-BRN-021; the second block's `@covers` says REQ-BRN-030, REQ-BRN-031, which does not match what it tests

Two describe blocks of pure unit tests (the second also holds that every `checkoutArgs` argv, and `createArgs`'s switch, carries `--no-overwrite-ignore`). First, the local-changes question: it is the same three-way prompt the pull flow uses, with no title, the buttons `Smart Checkout`, `Force Checkout`, `Don't Checkout`, the one-sentence message `Your local changes to 1 file would be overwritten by checkout.`, a detail that lists the files and, given the commands Smart runs, `Smart Checkout stashes them, switches, and restores them:` with each command after `$ ` (only the files without them); the buttons read back as `smart`, `force`, and `cancel` when dismissed. Second, the checkout argument list: a branch is `switch --no-overwrite-ignore --end-of-options <b>`, a tag or a hash `checkout --no-guess <ref> --` (no terminator: git 2.25 to 2.29 read it as a path, UT-CI-003; the trailing `--` makes a name that is only a path "invalid reference" instead of overwriting that file's changes, GI B1 of piv), a ref beginning with `-` refused there and terminated under `switch`; `--force` appears only when asked and also works with a tracking checkout; options are terminated before a ref that reads as an option; names with spaces and non-ASCII characters pass through unchanged; `localNameFor` returns nothing for `originals/foo`, for no remotes, and for an empty ref. The stash-and-pop sequence itself is not run here.

<a id="ut-brn-030"></a>
## UT-BRN-030 — deleting a branch, and undoing it

**Where:** `tools/branch-actions.test.mjs:295` · **Covers:** REQ-BRN-030; the block's `@covers` also names REQ-BRN-031

Pure unit test of the delete helpers. The merged probe is `branch --format=%(refname) --merged=refs/heads/<into>` with the commit attached to the flag (a detached flag swallows the next token; this was a defect of the old `--no-merged` probe), `HEAD` when detached, and `refs/heads/HEAD` for a branch named HEAD; what a delete loses is `lostCommitsArgs` (`--exclude=<name> --branches`, B1 and N4), which replaced `--no-merged` and `<into>..<branch>`; the confirmation text counts the commits and says they become `unreachable`, singular for one; the delete itself is UT-BRN-052's compare-and-swap `update-ref -d`, no longer `branch -d` or `-D`; the notification message contains the SHA (so the branch can be recovered by hand) and offers `Restore`, and `Delete Tracked Branch` only when an upstream existed; restore is `branch --end-of-options <name> <sha>`. Whether git accepts the probe is [IT-BRN-030](#it-brn-030); the Restore notification is not driven here.

```mermaid
flowchart LR
  A["Read SHA, upstream"] --> B["Ask git: unmerged?"]
  B -->|"yes"| C["Warn with commit count"]
  B -->|"no"| D["branch -d"]
  C -->|"Delete Anyway"| E["branch -D"]
  D --> F["Notification with SHA and Restore"]
  E --> F
  F --> G["branch name sha"]
```

<a id="ut-brn-032"></a>
## UT-BRN-032 — reflog recovery (and the reflog parser on awkward input)

**Where:** `tools/branch-actions.test.mjs:344`, `tools/branch-actions.test.mjs:498` · **Covers:** REQ-BRN-032

Two describe blocks, pure unit tests of `reflogArgs`, `parseReflog`, `recoveryPoints`, `describeReflogEntry`. First block: the git arguments use `--date=iso-strict` and `%H`, never the non-existent `%gI`; real records parse to hash, message and timestamp; entries are numbered `HEAD@{0}`, `HEAD@{1}` by position; a record with no parseable date has `at: null`; reset/amend entries are ranked before checkouts with nothing dropped; a row shows short hash, message and ISO time. Second block (awkward input): empty input, the empty trailing value, an entry that was cut short or has no object ID (dropped), a message that copies a record (whole), an empty message, an invalid date (null, formatting does not throw), and ranking never removes entries.

<a id="ut-brn-033"></a>
## UT-BRN-033 — deleting a branch on the remote

**Where:** `tools/branch-manage.test.mjs:84` · **Covers:** REQ-BRN-033

Pure unit test of the remote-branch delete helpers. The argv is `push --force-with-lease=refs/heads/<branch>:<commit> --delete --end-of-options <remote> refs/heads/<branch>` with no prune, and an empty commit when none is known; `remoteBranchOf` splits by known remotes, longest first (so `origin/mirror/main` with remotes `origin` and `origin/mirror` is `origin/mirror` plus `main`), and returns null for unknown or bare names; `isRemoteDefaultBranch` is true when `origin/HEAD` points at the branch (including a trailing newline) and false when there is no recorded HEAD; the refusal sentence and the confirmation (names both halves, `There is no restore for this one.`, and singular/plural text for local branches left tracking a gone branch) are rendered exactly; `orphanedBy` lists the local branches tracking the deleted one. `remoteRefFor` (c5) inverts the fetch refspecs: the standard one, a `team/*` destination (`origin/team/foo` is `refs/heads/foo`), a one-branch refspec, a negative or tag refspec (null), another remote (null), and the first matching refspec in order.

<a id="ut-brn-040"></a>
## UT-BRN-040 — creating a tag, reading the tag list (and the tag and worktree parsers on awkward input)

**Where:** `tools/branch-manage.test.mjs:32`, `tools/branch-manage.test.mjs:174`, `tools/branch-manage.test.mjs:535` · **Covers:** REQ-BRN-040; the block at line 157 has `@covers` REQ-BRN-033, which does not match what it tests

Three describe blocks of pure unit tests. Tag creation: no message is a lightweight tag (`tag --end-of-options v1`, no `--annotate`); a message adds `--annotate` and the text; whitespace-only counts as no message; a commit argument is the last argument; `--force` appears only when asked; options are terminated before a name that looks like a flag. Reading the tag list: the `for-each-ref` list asks only for `refs/tags` with the object type and subject fields, with NUL after each value; `tag` object type is annotated and `commit` is lightweight; a lightweight tag's message is empty, not the commit subject. Parsers on awkward input: empty input; the newline after the last value; a message that copies a record stays whole; a row whose type is no object type is left out; tag names with spaces and non-ASCII; multi-word annotations kept while a lightweight tag's commit subject is dropped; empty worktree list; preamble lines before any `worktree` header ignored; bare `prunable` gets a reason of `prunable`; paths with spaces and non-ASCII kept; locked with and without a reason; `worktree prune` really prunes by default and only lists with the dry-run option; `worktree remove` adds `--force` only when asked; options are terminated before a path that looks like one.

<a id="ut-brn-041"></a>
## UT-BRN-041 — deleting and pushing tags

**Where:** `tools/branch-manage.test.mjs:67` · **Covers:** REQ-BRN-041

Pure unit test of the tag delete and push argument lists. A local delete is `tag --delete --end-of-options <tag>` and never mentions a push; a remote delete is a separate command, `push --force-with-lease=refs/tags/<tag>:<object> --delete --end-of-options <remote> refs/tags/<tag>`, by full ref so a branch and a tag of the same name are not confused; a push is `push --end-of-options <remote> refs/tags/<tag>`. The Tags command and its confirmations are not driven.

<a id="ut-brn-050"></a>
## UT-BRN-050 — remotes

**Where:** `tools/branch-manage.test.mjs:211` · **Covers:** REQ-BRN-050

Pure unit test of `parseRemotes` and the remote-management argument lists. Real `git remote -v` output is read with the fetch and push URLs kept apart, since they can differ; a URL with spaces is kept whole; empty or non-remote lines give no remotes. The add and set-URL (fetch and `--push`) commands terminate options with `--end-of-options`; rename and remove go without it (a usage error on git 2.25 to 2.29); all three refuse a name that begins with `-`.

<a id="ut-brn-052"></a>
## UT-BRN-052 — which branches Delete Merged and Gone Branches offers

**Where:** `tools/branch-list.test.mjs:286` · **Covers:** REQ-BRN-052

Pure unit test of `cleanupListArgs`, `mergedProbeArgs`, `cleanupCandidates` and `cleanupDetail`. The listing is one `for-each-ref` with NUL after each value over `refs/heads/` and `refs/remotes/`, so the path of a worktree that copies a row adds no branch; the merged probe names the branch by its ref (`--merged=refs/heads/main`, or `HEAD` when detached). From a fixture listing, the candidates are a merged branch, a gone merged one and a gone unmerged one; the current branch, a branch another worktree holds, a branch with commits of its own and a live upstream, and a merged `main` tracking `origin/main` (what `refs/remotes/origin/HEAD` points at) are not. The control: without the remote `HEAD`, the merged `main` is offered. Each row's detail says *merged into main*, *upstream gone, merged into main* or *upstream gone, not merged into main: its own commits become unreachable*. Both prune and the new command are in the title bar's `4_cleanup` group, and the new command in the Command Palette. Only a merged branch with no live upstream is ticked, not with HEAD detached and not `master` or `init.defaultBranch` (N1 to N3); `-lead`, `HEAD`, a worktree's branch and the one `up/HEAD` names are not offered, with a control without them; the argv of the ground-truth lost commits (`--exclude=<name> --branches --tags --remotes`), the compare-and-swap delete, the config read, section removal and `--end-of-options` restore; `branchConfigOf` keeps a dotted name's keys and not a longer name's; `heldBranches` reads a checked-out `HEAD`, a rebase's `head-name`, `BISECT_START` by name (not a bisect started detached, a hash) and the refs of `rebase-merge/update-refs`. The re-review: `deleteRefArgs` carries `--no-deref`; `symbolicHeads` and `aliasesOf` read which branches are symbolic and what points where, the lost-commit argv excludes the aliases, a symbolic ref is deleted and restored with `symbolic-ref`, the clean-up never offers one, and the question and notification name it; a bare key is kept as `true`; a detached HEAD's rows say so. A block of UT-BRN-086 checks the several-branch question: each branch *at* its tip, an unmerged one's lost commits (ten named, *and 2 more*), and one branch asked in the single delete's words.

<a id="ut-brn-051"></a>
## UT-BRN-051 — pruning remote-tracking branches

**Where:** `tools/branch-manage.test.mjs:261` · **Covers:** REQ-BRN-051

Pure unit test of the prune helpers. The listing command carries `--dry-run` and the real prune does not; the dry-run parser extracts `origin/doomed` from the `[would prune]` line in real stdout; output with only the `Pruning`/`URL:` header, or empty output, yields nothing (the header is not mistaken for a result). The confirm-then-prune dialog is not driven.

```mermaid
flowchart LR
  A["prune --dry-run"] --> B["Parse would-prune lines"]
  B -->|"some"| C["Show list, ask"]
  B -->|"none"| D["Nothing to prune"]
  C -->|"Prune"| E["prune for real"]
```

<a id="it-brn-068"></a>
## IT-BRN-068 — one workspace folder: the Worktrees view is a flat list

**Where:** `tests/integration/default/worktrees-flat.test.ts` · **Covers:** REQ-BRN-060

REQ-BRN-060's acceptance (1), in the one-folder `default` workspace: with linked worktrees `wtpath1` (`feature/ASDF-000`) and `wtpath2` (`bugfix/FDAS-1234`) the view's top level is exactly three rows and no heading, `scratch` / `main · this window`, `wtpath1` / `feature/ASDF-000`, `wtpath2` / `bugfix/FDAS-1234`. Watched failing on 54e3cb7a (the view before the change), whose rows were labelled by branch with the path as the description.

A second case: a refresh whose `git worktree list` answer is held back, `wtpath2` removed after that answer, and a second refresh. After both, `wtpath2` has no row. Red first: the reads ran side by side, and the older one put its list over the newer one's.

<a id="ut-brn-069"></a>
## UT-BRN-069 — Change Sparse Folders: the commands from the ticked folders, and the guard on what leaves the disk

**Where:** `tools/sparse-change.test.mjs:14` · **Covers:** REQ-BRN-069

A worktree form with a submodule, a plain nested repository there already and one not there. Nothing changed: no command and the tally *No change*. A folder joining a sparse worktree: `sparse-checkout add --end-of-options app/core` and *1 folder added*. A folder leaving: `sparse-checkout set --cone` with the nested repository there kept in the set, the note naming what leaves. A full worktree: `set` even with the same folders, *Made sparse with 2 folders*. Ticking the nested repositories: the plain one listed in an `add`, the submodule's `submodule update --init`, the plain one's `worktree add --track -b` from its own root; detached, none is added. What stays on the disk in cone mode (top-level files, files directly in a folder on the way to a set folder, all under one) and what does not (`app/build/`, `node_modules/`, `docsx/`). From a `status -z` record list, the files with work in them that would leave: modified, untracked and ignored, without the submodule and the kept nested repository; and the control, a nested repository not kept is named. The skip-worktree entries of an `ls-files -v -z` list (`S`, and `s` with assume-unchanged too), not `H` or `h` (gifix). Red first: the module did not exist.

<a id="it-brn-069"></a>
## IT-BRN-069 — Change Sparse Folders: add, remove, make sparse, add a nested repository, and refuse to delete work

**Where:** `tests/integration/default/worktree-create.test.ts:854` · **Covers:** REQ-BRN-069

IT-BRN-061's repository, through what the page runs (`sparseState`, `changeSparse`). The command itself on the main checkout's row (the workspace repository) says *The main checkout stays full* and opens no page (red with that refusal taken out: the page opened and the case timed out). A full worktree made by Create, with unsaved work in its nested `vendor/sdk`, made sparse with `docs`: git then lists `docs` and `vendor/sdk`, `app` is gone, the top-level files, the nested work and the submodule stay, and the main checkout is not sparse. A sparse worktree with `docs`: adding `app/core` runs `sparse-checkout add` and checks it out, `app/ui` staying out; removing `docs` takes it off the disk and ticking `vendor/sdk` makes it a worktree of the nested repository on `feature/x`. A modified, an untracked and an ignored file under `app`, which is to leave: refused with the three named, the set and the ignored file untouched; with them gone the same Apply runs. Red with the guard disabled: the third case failed (the ignored file was deleted). Two more (gifix): a full worktree with a skip-worktree `app/core/a` holding edits (git status shows nothing) made sparse with `docs` is refused naming it, the file and the full checkout kept; with the bit cleared and the edit undone the same Apply runs. A worktree set with `--no-cone` patterns is refused with `(the worktree has non-cone sparse patterns)`, `core.sparseCheckoutCone` stays `false` and the patterns stay; the command on its row says it is not cone mode and opens no page; with `core.sparseCheckoutCone=true` set over those patterns (half-flipped, as the old failure left it) Apply is refused the same way and the patterns stay. Both failed on d28053fc (main c1afd7b8 has the same source).

<a id="e2e-brn-069"></a>
## E2E-BRN-069 — Change Sparse Folders… on a worktree row, not on the main checkout's; ticking a folder adds it

**Where:** `tests/ui/worktree-page.test.js:298` · **Covers:** REQ-BRN-069

A case of E2E-BRN-064's suite, on the worktree its Create made (`app/core`, `app/ui`, `docs` and `vendor/sdk`). In the Worktrees view, the main checkout's context menu has Delete Worktree and no *Change Sparse Folders…*; the new worktree's has it, and it opens the page: no path field, `app` partial, `docs` on, `tests` off, `vendor/sdk` on and disabled (there already), `tools/gen` off, Apply off with nothing to change. Clicking `tests` turns Apply on, the tally reads *1 folder added* and the one command is `sparse-checkout add --end-of-options tests`; Ctrl+Enter applies it, `tests/t.txt` is checked out and git lists the set with `tests` in it. Shots `brn069-page` in three themes (not committed).

<a id="ut-brn-060"></a>
## UT-BRN-060 — worktrees

**Where:** `tools/branch-manage.test.mjs:288` · **Covers:** REQ-BRN-060 (the block's `@covers` also names REQ-BRN-061 for the add argument list only, and REQ-BRN-063)

Pure unit test of `parseWorktrees` and the worktree argument lists, on real `git worktree list --porcelain` output with a main, a detached prunable and a locked worktree. Paths and branches are read (`main`, `feature/x`); a detached worktree has no branch and a prunable reason; a locked worktree is marked locked and not prunable; a listing without a trailing blank line still yields its worktree; the commands are `worktree add --end-of-options <path> <branch>`, remove with `--force` only when asked, prune with `--dry-run` on request, and list with `--porcelain`. Creating a worktree through the command (REQ-BRN-061's acceptance) is not tested, as the source comment says. A further case, for `distinctWorktreeGroups`: of two open repositories that report the same `git worktree list` (a main checkout and its linked worktree) only the first is kept, keyed on the main worktree's path, and an unrelated third repository is kept; the expected roots are `/w/app` and `/w/sdk`. Two more, red first on `worktreeTops is not a function`: `worktreeTops` keeps only the repositories no other one contains (`/w/app`, `/w/docs`, `/w/application`, the last not inside `/w/app` for sharing a prefix) and files the rest under the one they are in, a submodule as such (`vendor/sdk`, `lib/proto`, `vendor/sdk/deep`); `worktreeDescription` reads `bugfix/FDAS-1234`, `aaaaaaa detached · this window`, `bugfix/FDAS-1234 · locked · prunable — gone`, and `worktreeTooltip` names the path, the branch (or *detached*) and what the worktree carries (`with vendor/sdk and tools/gen (nested repositories)`, `and lib/proto (submodule)`), one message per paragraph so each is translated (red first, it returned one string), three paths as a list (`vendor/sdk, tools/gen, and x`). Windows roots (backslashes, a drive letter in either case) file a nested repository the same.

<a id="it-brn-050"></a>
## IT-BRN-050 — Manage Remotes refuses a URL Clone refuses

**Where:** `tests/integration/default/branch-actions.test.ts:17` · **Covers:** REQ-BRN-050

With the quick picks and input boxes answered by the test. The control: *Add a remote…* with `f28` and `/tmp/f28.git` adds it, read back with `git remote get-url`. Then `fd::3` and `  --upload-pack=…` are refused on add (no remote `f28b`), and `fd::3` on *Edit URL* and `-x` on *Edit push URL* are refused (both URLs still `/tmp/f28.git`); four errors, Clone's own texts. Rename and Remove are not tested here. It failed on cf380fcb, which added and set each of them.

<a id="it-brn-062"></a>
## IT-BRN-062 — deleting or pruning a worktree says what is lost

**Where:** `tests/integration/default/stash-identity.test.ts:177` · **Covers:** REQ-BRN-062, REQ-BRN-063

B8 and B9 of the same review. Deleting a detached worktree with an ignored `secret.env` and a commit only it has: the confirmation's detail names the ignored file and the commit, and nothing is deleted while the dialog is unanswered. Pruning the record of a deleted worktree that was on a commit no branch holds: the detail names that commit. Both failed on the old code, which named neither. Two more (the review of the fix): answered *Prune*, and answered *Delete Worktree*, the commit only that worktree had is kept under `refs/gongjubao/pruned/<ms>-<commit>` or `refs/gongjubao/removed/<ms>-<commit>` (read back with `for-each-ref`; dated since backupref); when git refuses the delete (the worktree locked behind the view's back), no `removed` ref is left for it, and the message says so; both failed on 263cce4, which named the commit and let it go. One more: a worktree with an untracked `notes.txt` is not offered for deletion; the warning names its path and says git will not delete a worktree with uncommitted changes or untracked files, nothing says the changes "are lost", and `notes.txt` is still there. It failed on cf380fcb, whose modal said "Uncommitted changes in it are lost" (git 2.56 refuses such a worktree without `--force`; only ignored files go with it, measured). Six more (deletenest, shipped data loss), each in a linked worktree on a branch of its own: (a) a worktree of another repository in an ignored `ign/`, with ` M f` and `?? new.txt`, answered *Delete Worktree*: not deleted, the warning names `ign/` as a worktree of that repository with 2 changes, never as an ignored file; a clean one is refused before the question until its repository is trusted, and is then removed in its own repository first and leaves no prunable record there; a repository of its own in `ign/` with 2 changes and 1 commit on no remote is named with both, kept when declined and deleted when confirmed; (b) an untracked repository is refused, named as a repository with 2 changes; (c) a submodule with a change is refused, named as a submodule with 1 change; a clean submodule is named and deleted when confirmed (git refuses a worktree holding a submodule without `--force`). Red on 5cb7d298: (a) said only *1 ignored file is deleted: ign/* and deleted the nested worktree's changes; the clean one left its record prunable; the clean submodule ended in git's refusal. GI B1 of reviewfix (git 2.56): a detached worktree whose only commit added a file in a folder it may then not write (mode 555) is deleted; git deletes the worktree's record, fails on the folder and exits 255, so the ref kept for its commit stays and a warning names the worktree and the ref (red first on 26881ab1: the ref was dropped, the commit left unreachable). A locked worktree, still listed, still leaves no ref.

<a id="ut-brn-062"></a>
## UT-BRN-062 — the worktree this window has open is never deleted

**Where:** `tools/branch-manage.test.mjs:394` · **Covers:** REQ-BRN-062

Pure unit test of `worktreeRemovalProblem`. The worktree whose path is the window's folder is refused with a message containing `this window has open` (git itself would remove a linked worktree you are standing in); a trailing slash on the path is the same directory; a locked worktree is refused with a message mentioning `locked`; any other worktree gives no problem. Three more (deletenest), on `worktreeLosses`, `nestedKind`, `nestedCandidates` and `nestedRefusal`: a nested repository in an ignored folder is named as a repository with its changes and commits on no remote (*ign/ is a repository with 2 changes and 1 commit on no remote.*), a nested worktree as a worktree of its repository, and neither as an ignored file, while an ignored folder that only holds one (`vendor/`) still is; a `.git` file pointing into `…/worktrees/<name>` is a worktree, a `.git` directory or any other pointer a repository of its own, a gitlink a submodule; only the directories the status names whole (`!! ign/`, `?? unt/`) are searched; a nested worktree with changes, a submodule with a change or a commit on no remote, and a repository of its own with changes beside a submodule (which needs `--force`) stop the delete, clean ones do not. Written after the change, not red first (IT-BRN-067's cases were): a submodule holding only a stash stops the delete and its line says *It holds 1 stash.*; a detached nested worktree's commit is named with the ref that keeps it in its own repository. After its re-review (also written after the change, IT-BRN-067's were red first): a submodule git could not read stops the delete and is said to be unread (*… could not be read, so what it would lose is unknown.*), and `lossySubmoduleLine` with no counts says the same of a store. A worktree path with 200 000 slashes inside gives its answer at once.

<a id="ut-brn-064"></a>
## UT-BRN-064 — the commands Create runs, from the form

**Where:** `tools/worktree-create.test.mjs` · **Covers:** REQ-BRN-064, REQ-BRN-061

Pure unit test of `createPlan`, `sparseSetArgs`, `branchSource`, `nestedAddArgs` and `shown` (`src/core/branches/worktree-create.ts`), on the mockup's form: a new branch `feature/ASDF-001` from `main`, the folders `app/core`, `app/ui` and `docs`, the submodule `lib/proto`, the nested repositories `vendor/sdk` (origin has the branch) and `tools/gen` (nobody has it), and `vendor/old-lib` unchecked. The commands, as the page shows them, are `git worktree add --no-checkout -b feature/ASDF-001 --end-of-options <path> main`, `git -C <path> sparse-checkout set --cone --end-of-options app/core app/ui docs vendor/sdk tools/gen`, `git -C <path> checkout`, `git -C <path> submodule update --init -- lib/proto`, then each nested repository's `worktree add` run in its own root (`--track -b … origin/feature/ASDF-001` for `vendor/sdk`, `-b … HEAD` for `tools/gen`); `old-lib` is named nowhere. Below git 2.35 (2.25, 2.34) and with no version, `sparseUnavailable` gives *Sparse checkout needs git 2.35 or later; this is git …*, and `runCreate` and `runChange` (`src/branches/worktree-create.ts`, on a stub git) refuse a sparse form with it and run no git command; a full checkout runs, and 2.35 runs the one `set --cone`. `retryCommands`: after a failed worktree step, it and every step after it; a failed nested repository only itself. The cone set lists every nested repository kept (a later `sparse-checkout reapply` deletes an ignored nested worktree outside the cone, its unsaved work with it), once, and never a submodule (B), and its comment says why; with only a submodule the comment is the plain one. Full checkout runs no sparse step and an existing branch is checked out, not made. The order: a local branch, a local branch checked out in the nested repository's own folder (since git refuses it with "is already used by worktree", measured), one tracking `origin/<branch>`, a new one from HEAD. An argument the shell would split is quoted whole. Watched failing first: the module did not exist (moved aside, the import failed). Four more cases for the page (red first: `folderTree is not a function`): the mockup's tree from the tracked folders and the nested repositories (two levels, `tools/` made for `tools/gen`, nested ones never folders); the boxes (`app` partial, `lib` and `tools` on the way, `vendor` partial with `old-lib` off); Space on a folder (a parent takes its subtree, unchecking a child of a checked parent keeps its siblings, the cone folds a checked parent's children); the code box's numbered comments, the left-out line, the set's words, the tally and the default path. Three more (red first: 4 failed, `browsedPath is not a function` among them): the tally drops a zero part (*1 folder · 1 nested repository*, *3 folders · 1 submodule*, *Full checkout*) and says *1 failure* and *1 folder*; each result row says what the repository got, with its commit; Browse…'s folder gets the `<repo>-<branch>` name inside it, and the page's `browse` and `console` messages are taken, an unknown kind not; and `failureReason` (`src/core/git/delimited.ts`, used by every caller that reports a failed command) names git's first `fatal:` or `error:` line, measured on a submodule clone whose URL is gone (*fatal: repository … does not exist*, where the last line is the retry's *… a second time, aborting*) and a checkout refused over local changes (not *Aborting*), with the last line still the answer when git wrote neither (a hook's word) and *git exited 128* for nothing; a `remote: error:` line is not git's. Red first (1 and then 2 failed): the reason is said without its `fatal: ` or `error: `, a line ending in `:` takes the indented lines under it (*… overwritten by checkout: a.txt, b/c.txt*), five at most and then *…*; and the cone step's comment names the parents whose own files also come along (*Only the checked folders and the files directly in app, vendor, and tools; …*), the plain comment when a set has none. A step that a check stopped before git ran gives no command to run again. A submodule whose address only the commit has gets the step that writes the address before its clone, without the password. When the address is refused, the page shows neither step. That step is not copied when its address has a password, because a paste would write `***` into the configuration. `gitReason` cuts the periods and spaces at the end of the reason only, and reads a run of 200 000 periods one time.

<a id="ut-brn-070"></a>
## UT-BRN-070 — acting on every root

**Where:** `tools/branch-manage.test.mjs:484` · **Covers:** REQ-BRN-070

Pure unit test of the divergence helpers. Roots all on `main` are not diverged; one root elsewhere is; a detached root counts as diverged. The warning contains `Branches have diverged` and lists each root as `<label>: <branch>` (`app: detached` for a detached one). The setting description reads `…in all 3 roots with a single action` and mentions the behavior of the push dialog. These are helpers only: the reference notes that no command calls them yet, so the divergence modal is not reachable and not tested end to end.

<a id="ut-brn-071"></a>
## UT-BRN-071 — resolving what a branch action was invoked on

**Where:** `tools/toolwindow.test.mjs:496` · **Covers:** REQ-BRN-071

Pure unit test of `invocationTargets`, which turns whatever a branch command was invoked with into repositories. A Repositories row `{root}` is an absolute root; a changed-file row is its workspace-relative repository (kept as a different kind, since both can be the same string and `''` is the workspace root); several files of one repository are one target; a selection spanning repositories keeps each, in order; unrecognised values (hash strings, null, numbers, empty objects) give nothing.

```mermaid
flowchart LR
  A["Selected rows or arguments"] --> B["Repositories row: root"]
  A --> C["Changed file: workspace path of repository"]
  A --> D["Anything else: ignored"]
  B --> E["Deduplicated list of targets"]
  C --> E
```

<a id="it-brn-071"></a>
## IT-BRN-071 — New Branch… on a Changes folder row branches that folder's repository

**Where:** `tests/integration/nested/folder-row-branch.test.ts:17` · **Covers:** REQ-BRN-071

in the `nestedRepos` label (three repositories: `app`, `sdk` nested in it, `docs`). A file of `sdk` is changed and the Changes view's folder row holding it is handed to New Branch… as the row menu hands it (the row and the selection of that row). The control: the row carries no entry of its own. The branch must be created in `sdk` only, without the `Create the branch in` pick, and `app` and `docs` keep their branches. It failed first on the old code, which found no repository in a folder row and asked which (`["Create the branch in"]`). The name box is `withBranchName`'s stand-in; the options step is answered with none picked. Not covered: a selection spanning two repositories, which REQ-BRN-071's acceptance names.

```mermaid
flowchart LR
  A["Folder row, no entry"] --> B["Its first file's entry"]
  B --> C["The repository it belongs to"]
  C --> D["Branch created there only"]
```

<a id="ut-brn-025"></a>
## UT-BRN-025 — the switch page: groups, defaults and the commands the choices run

**Where:** `tools/switch-page.test.mjs:28` · **Covers:** REQ-BRN-025

C, pure unit test of `src/core/branches/switch-page.ts`. Five changed files, three of which the target changes: `switchFiles` lists all five, the three in the way first, and the defaults are Smart in the way and Keep local elsewhere. `pageGroups` (smartign) puts two ignored files the target tracks in the way after the three, at indices 5 and 6, past the files' choices, and leaves the groups as they were with none. Keep local cannot be chosen for a file in the way, and a plan with it there throws naming the file. With mixed choices the plan is the Force files' backup stash (`stash push --include-untracked -m <backup> --:(literal)…`), the Smart files' stash, the switch, and the restore (`stash pop --index --end-of-options`, its stash found by identity at run time); a step no file needs is left out. What the page shows is `git` and each step's argv word for word, shell-quoted as the modal's commands (`displayWords`), so that each word read back as a shell would is the argv's (`'gongjubao: update …'`, `':(literal)src/parser.ts'`), the restore ending in the placeholder *<step N’s stash>*, marked as one; moving a file from Smart to Force moves its `:(literal)` path from the Smart stash to the backup stash. Each step's comment counts the choices (*The 3 Smart files, set aside to come back after the switch*); a file's diff is hunks with three lines of context, the target's lines first; and the page's messages are taken only with a nonce, a file index and a choice the page offers. Ignored files the target tracks go first to a stash of their own (`stash push --all -m … --:(literal)…`), whatever the choices, with the restore's placeholder renumbered; with none, no such step. It failed first (the module did not exist).

<a id="e2e-brn-012"></a>
## E2E-BRN-012 — New Branch: typing is the name, the prefixes are suggestions

**Where:** `tests/ui/new-branch-typed.test.js:41` · **Covers:** REQ-BRN-012

in a rendered window with real keys. The scratch repository gets `bugfix/e2e-a`, `bugfix/e2e-b`, `feature/e2e-a` and `feature/e2e-b`, so both prefixes are offered. New Branch… is run from the Command Palette and keys are typed into its first box, Enter at once: `typed-name` and Enter must open the options step titled `New Branch typed-name`, and Enter there creates and checks out `typed-name`. `fix` and Enter, while `bugfix/` (which contains `fix`) is offered, creates `fix`, not a prefix, in four rounds: with rows rebuilt on every key, an Enter right after `fix` reached a list without the typed name and took `bugfix/` (1 of 2 runs), and `fea`, Down, Enter took `fea`; the rows are fixed now. A case that failed leaves its box open; the next one closes it first. The control that prefixes are still suggestions: `e2e-typed`, Down twice (`bugfix/`, `feature/`), Enter puts `feature/e2e-typed` in the box, and once it shows there (the extension puts it, a round trip away; keys typed before it were lost, `feature/yped`) Enter goes on to create it. The first case failed on the old code, whose prefix pick closed on Enter with a name that matched no item.

```mermaid
flowchart LR
  A["New Branch…"] --> B["Type a name, Enter"]
  B --> C["Options step: Enter"]
  C --> D["Branch created, checked out"]
  A --> E["Type a name, Down to a prefix, Enter"]
  E --> F["The prefix in front of the name"]
  F --> B
```

<a id="e2e-brn-014"></a>
## E2E-BRN-014 — New Branch: the box fixes the name as it is typed

**Where:** `tests/ui/new-branch-typed.test.js:99` · **Covers:** REQ-BRN-014

In the same rendered window as E2E-BRN-012, with real keys sent at the driver's full speed: `e2e-my branch: x` must show as `e2e-my-branch_-x` in New Branch's box, and Enter on it opens the options step for that name and creates and checks it out (no key lost to the rewrite, which reaches the box a round trip after the key: `nameBoxWrite` puts back the keys a write replaced). `e2e-trail.` stays `e2e-trail.` in the box while typing, and Enter creates `e2e-trail`.

<a id="it-brn-014"></a>
## IT-BRN-014 — git takes every fixed branch name

**Where:** `tests/integration/default/branch-name-fix.test.ts:16` · **Covers:** REQ-BRN-014

Tier 1 may not spawn git, so the table of UT-BRN-014 is put to git here: for each row, `fixBranchName` on Enter gives the table's answer, `git check-ref-format --branch` takes it, and the control, git refuses each typed text that the function changes, so no row rewrites a name git would have taken as it is.

<a id="e2e-brn-064"></a>
## E2E-BRN-064 — the Create Worktree page: sparse by folder, with the nested repositories

**Where:** `tests/ui/worktree-page.test.js` · **Covers:** REQ-BRN-064, REQ-BRN-060

in the real window, on the `scratch` workspace given folders `app/{core,ui,legacy}`, `docs`, `tests` and two plain nested repositories `vendor/sdk` and `tools/gen`, ignored through `info/exclude`. **New Worktree…** from the palette opens the page: a `role="tree"` named *Folders to check out* lists `app`, `docs`, `src`, `tests`, `tools` with `tools/gen`, `vendor` with `vendor/sdk`, each nested one badged *nested repository*; sparse is the first state, so no row is `aria-disabled`; one Tab stop; Create is off with no branch named, nothing is said in red yet and the *Existing* line is greyed (shots `brn064-open`); with Existing chosen, New's name field takes `disabledForeground` with its line (red first, the field kept the input colour); Ctrl+Enter then says *Name the branch.* Then a new branch `feature/e2e-064`, and with no folder checked Create is off with *Check a folder, or choose Full checkout.*; **Browse…** opens VS Code's folder dialog (the simple one, the tests' setting), once it lists its first folder the temporary folder put in as one change, as a paste is (typed a key at a time, the dialog's inline completion of each segment left it listing `/tmp` with the whole path in the box: 1 run in 8 on the review's tip, then 1 in 1 once the typing waited for the listing), and, once the dialog lists it (a `browse-here` folder in it) with no row active, Enter (before that, Enter navigates or opens the active row: 1 run in 7 lost it), and the path becomes `<that folder>/scratch-feature-e2e-064`; the branch typed again as `feature/e2e-064-n2` makes it `…-n2` and back (before, Browse… froze the path); then by keyboard alone Right (opens app), Down, Space, Down, Down, Space, Left (to app), Left (closes it), Down (docs), Space, End, Up, Up (tools/gen), Space: app reads `mixed`, docs `true`, `tools/gen` `false`, vendor `true` with *— needed for vendor/sdk* (acceptance (2), (3), (6)); the tally *3 folders · 1 nested repository*; the commands are exactly `worktree add --no-checkout -b …`, `sparse-checkout set --cone --end-of-options app/core app/ui docs vendor/sdk`, `checkout` and vendor/sdk's `worktree add -b … HEAD`, with *tools/gen is unchecked: not created* last (5); no sideways scroll; nothing made yet. Full checkout drops the two sparse steps and leaves only the nested rows on (4). Ctrl+Enter, back on sparse: the result lists `scratch` (*New branch feature/e2e-064 from main; 3 folders checked out*) and `vendor/sdk` (*Branch feature/e2e-064 created from its HEAD (<its short HEAD>)*), both *Done*, no banner, and offers Remove This Worktree… and Open in New Window; the worktree has the checked folders and vendor/sdk on the branch, not `app/legacy`, `tests` or `tools/gen`; the main checkout's status is clean. Escape closes the page, and the Worktrees view in the Git panel lists `scratch` and `scratch-feature-e2e-064`, nothing for the nested repositories (REQ-BRN-060). Last, with `tools/gen`'s HEAD pointed at a branch with no commit: a second worktree with `docs` checked reads *Created, with 1 failure*, `tools/gen`'s row *Failed* with *invalid reference: HEAD* (git's reason without its `fatal: `) and **Show Git Console**, the other rows done and their files kept; the link shows the Git console in the panel, and its view filtered to *invalid reference* has the line (filtered, since Monaco draws only the lines on screen and the rescan's commands follow). The link re-appends the failed command's entry at the end, where the console opens: the console's own entries carry the executor's `-c` settings before the args, and matching on the args alone found nothing, so it opened at the rescan's commands (3 runs red on the unfiltered check, then green). Shots in three themes: `brn064-open`, `brn064-sparse`, `brn064-commands`, `brn064-full`, `brn064-result`, `brn064-view`, `brn064-failed`. Not red first: the page was built before this test; its failures on the way (stale views overtaking newer ones, the form redrawn under the caret) were fixed in the page. With a submodule whose address only the commit has: Create asks *Clone the submodule lib/asked?* over the page, with the address on a line of its own and the focus on Cancel. Enter leaves it out, and its row says *Not cloned*, *Its address was not accepted*. Right and Enter clone it. The tally is *Created* in both cases. The page lists the step that writes the address. A character that turns the direction of the text is visible in the question. A relative address in that step follows the branch and the path of the form. The page reads git for one state of the form at a time, and only for the latest one, so fast typing makes no queue.

<a id="e2e-brn-025"></a>
## E2E-BRN-025 — local changes in the way of a branch switch, as a page

**Where:** `tests/ui/switch-page.test.js:188` · **Covers:** REQ-BRN-025

C, the real window against the `scratch` workspace: twelve files changed locally, nine of which `sw-other` changes, and an ignored `swp/keep.log` that `sw-other` tracks. **Switch Branch** to `sw-other` is refused and the modal's **Show Files (10)…** (git names the nine and, with `--no-overwrite-ignore`, `keep.log`) opens a tab *Switch to sw-other*. The page lists *In the way (10)* and *Not in the way (3)*: the ten are the nine and a row for `keep.log` marked *ignored*, with no radio group and no status letter, and the text *Set aside (step 1), then replaced*, whole (not cut, at full width and at 480 px), its tooltip and accessible name *Set aside in the ignored-files stash (step 1), then replaced by sw-other’s version*, ending where the radio groups end; the lead reads *sw-other changes 9 of the 12 files you have changed, and 1 ignored file it tracks. …* (red first on the short text); the shots `brn025-ignored-diff-{dark,light,hc}` show the ignored row clicked, its diff and its note; a click on it shows its diff (`theirs` beside `mine`) like any other row (smartign: red first, the page listed nine against the modal's ten); each in-the-way row's radio group reads Smart (checked), Keep local (`aria-disabled`), Force, the others Keep local; the tally is *12 files: 9 Smart · 3 Keep local · 0 Force · 1 ignored, set aside*; the radio group is named *What happens to swp/file-01.txt*; the command box shows, scrolled into view, step 1 drawn word for word as the plan's argv, shell-quoted (`$ git stash push --all -m 'gongjubao: switch sw-other backup (ignored files)' -- ':(literal)swp/keep.log'`, which read back as a shell would is the argv; its comment *1. The 1 ignored file sw-other tracks…*), the Smart stash with the files' `:(literal)` paths, the switch and the restore with *<step 2’s stash>*; nothing has run. A file's name shows `sw-other`'s version and *Your copy* side by side, beside the list, and the page stays. The title takes focus on open and draws no ring; each row has a 14 px file glyph in the folder's colour; the discs are named *Cancel (Escape)* and *Apply (Ctrl+Enter)*. Each group has one Tab stop; from its checked radio, ArrowRight chooses Force (past the disabled Keep local), the focus follows, the tally and the commands follow (the file moves to the `force switch sw-other backup` stash) and the Force note appears, the review page's warning note (a 16 px icon in the warning colour, a 2 px left border in it, `git stash apply` as code); ArrowRight again wraps to Smart, ArrowLeft back to Force. Ctrl+Enter (Apply) then asks *Discard your local changes to 1 file and switch?* naming the file and the backup stash, with **Discard and Switch**; its Cancel returns to the page with Force still chosen, no switch and no stash. A group's *all: Force* sets all nine in the way to Force (the backup stash names the nine, no Smart stash), and *all:* links set them back. In high contrast the chosen option has a 2 px inset ring and weight 600 where an unchosen one has neither, a chosen Force the ring in the warning colour. In Light Modern the ignored badge's 1 px edge is at least 1.5:1 against the page (the badge colour; the panel border it had was 1.26:1, swpolish: red first). With the editor itself 480 px wide (the side bar's sash dragged; Electron's driver cannot resize the window) the list is over an inline diff, the toolbar spans the page with the tally at its left, nothing scrolls sideways, and the commands break only between arguments (each a box of its own; one shorter than 40 characters never breaks inside). Escape closes the page, the modal does not come back, and the branch, the stash list, the local change and the ignored file are as they were. At both widths the code box's Copy button covers none of the box's text (each text run's line boxes against the button's box), and the control, the box without the right padding kept for the button, does cover text, so the check can fail; the commands' shots are scrolled to below the sticky toolbar so the box's top edge shows, by scrolling the page's own document: a `scrollIntoView` also scrolled the workbench's webview overlay by 5 px, which put the frame's top, the discs, under the tabs in every later shot (a clipped `brn025-ignored-diff`); before those shots no `.webview-overlay-content` is scrolled (swpolish: red first, 5 px). It saves shots of the page, the commands, the diff, Force, the confirmation, 480 px and its commands in three themes to `.vscode-test/screenshots/brn025-*.png`. It failed first with the page not wired (6 of 6: the page did not open); the design fixes failed first against the page before them (the title's ring, the note, Ctrl+Enter, the high-contrast ring, the tally's place); the *all:* case passed there, coverage of what was built.

<a id="it-brn-036"></a>
## IT-BRN-036 — the switch page's mixed choices: Smart kept, Keep local untouched, Force backed up

**Where:** `tests/integration/default/switch-page.test.ts:94` · **Covers:** REQ-BRN-025

C, tier 2. `other` changes a.txt and b.txt, both changed locally; c.txt is changed locally only. Checkout on `other` is refused, the modal's **Show Files (2)…** opens the page, and the test answers the page's `open` in its place (Smart, Force, Keep local) and the Force confirmation with **Discard and Switch**. The page was given the three files, the two in the way first, with the defaults Smart, Smart, Keep local; what ran after the refused switch is, word for word, the commands the page showed (the restore's stash, a placeholder on the page, resolved at run time); the confirmation said *Discard your local changes to 1 file and switch?*. Afterwards the branch is `other`, a.txt has `other`'s change and the local one, b.txt is `other`'s version, c.txt is as it was, and one stash is left, `gongjubao: force switch other backup`, holding b.txt's local change and no other file. A second case answers the page's Copy: the clipboard holds one plain line per command and no comments, each the shown words joined by spaces and, read back as a shell would, the argv; the restore's line has `STASH_OF_STEP_2` in the place of `<step 2’s stash>`, which pasted would be a redirection. A third case gives Copy a word that is not safe to paste: the clipboard stays as it was, and one warning names the word. It failed first, with the page not wired: Show Files fell back to the quick list and the case timed out. With a branch named `--output=marker`, on the remote too, the checkout of the remote one is refused by the name of the local one, and no file with the name `marker:a.txt` is there after it. A word with a hidden secret is refused in the same way, with a reason of its own. A hidden character of the branch name is its code in the title and the texts of the page.

<a id="it-brn-038"></a>
## IT-BRN-038 — the switch page keeps what git would lose: ignored files the target tracks, a restore that conflicts

**Where:** `tests/integration/default/switch-page.test.ts:214` · **Covers:** REQ-BRN-025

C, tier 2, IT-BRN-036's fixture with `*.log` ignored. (1) `other` tracks x.log, and x.log is here as an ignored file (`precious`): `git switch` overwrites it without a word (git 2.56, checked by hand), and no `--include-untracked` stash holds it. The page was given x.log as an ignored row apart from the three files and their choices; its view reads *In the way (3)* and *3 files: 1 Smart · 1 Keep local · 1 Force · 1 ignored, set aside*, the row `x.log`, no status letter, in the way (smartign). After an Apply with Smart, Force and Keep local, the branch is `other` and x.log is `other`'s, and a stash *gongjubao: switch other backup (ignored files)* holds x.log, and only it, with `precious` in its untracked tree (`stash^3`). It failed first: no such stash, the copy was gone. (2) a.txt's local change is on the line `other` changes: after an Apply with Smart, the switch happens, a warning names the stash (*…your changes are still in … git stash apply …*), and the Smart stash is kept with the change in it. This case passed first: the page reuses Smart Checkout's restore; it is the page's coverage of it.

<a id="it-brn-037"></a>
## IT-BRN-037 — the switch page's Cancel changes nothing

**Where:** `tests/integration/default/switch-page.test.ts:252` · **Covers:** REQ-BRN-025

C, tier 2, the fixture of IT-BRN-036. Cancel on the page: only the refused switch ran; the branch, the three files and the stash list are as they were. A Force Apply whose confirmation (*Discard your local changes to 2 files and switch?*) is declined runs nothing either. It failed first as IT-BRN-036 did.

<a id="it-brn-070"></a>
## IT-BRN-070 — branch operations act on every root with branchOperationsOnAllRoots on

**Where:** `tests/integration/multi-root/all-roots.test.ts:119` · **Covers:** REQ-BRN-070

Multi-root workspace, three repositories on `main`, a branch `dev` in each, driven through the branches popup with its quick picks answered. The control: with the setting off, **Checkout** moves only the repository picked. With `gongjubao.branchOperationsOnAllRoots` on, the same checkout moves all three and shows no warning; **Merge into Current** merges `dev` into `main` in all three. With the second repository moved to `other`, the checkout shows one warning naming `Branches have diverged` and `other`; declining moves nothing (not a subset), and **Act on Every Root Anyway** moves all three. Wired 2026-10-09: the setting was read by nothing.

A question of the second repository is about a file or a branch that changes while it is open. Checkout and New Branch then do nothing there or in the third repository. The message names the first repository, where the action was done.

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| IT-BRN-003 | REQ-BRN-003 | Favourites persist per repository, sort above the rest and the favourites-only filter works (the pure sections logic is [UT-BRN-003](#ut-brn-003)) |
| IT-BRN-004 | REQ-BRN-004 | Prefix grouping and the Recent/Tags toggles in the real popup |
| E2E-BRN-005 | REQ-BRN-005 | The menu reading `New Branch from 'feature/x'…` in the rendered UI |
| IT-BRN-006 | REQ-BRN-006 | Disabled actions with a reason, e.g. rebase in detached HEAD, in a running popup |
| IT-BRN-007 | REQ-BRN-007 | Ahead/behind and the not-fetched state on real branches |
| IT-BRN-010 | REQ-BRN-010 | The New Branch controls all present and working. Mentioned only in a comment at `tools/branch-actions.test.mjs:6` ("IT-BRN-010…033 drive dialogs … belong to tiers 2 and 3"); no test exists |
| IT-BRN-011 | REQ-BRN-011 | Live validation in the real input box |
| IT-BRN-013 | REQ-BRN-013 | Creating from a commit, tag or branch with the title naming the start |
| IT-BRN-021 | REQ-BRN-020 | Existing differing local branch prompts instead of being reset |
| IT-BRN-025 | REQ-BRN-022 | Conflicting smart checkout leaves the stash entry and names it |
| IT-BRN-026 | REQ-BRN-023 | Checking out a tag warns about detached HEAD first |
| IT-BRN-027 | REQ-BRN-024 | Worktree conflict dialog names the worktree and offers to open it |
| IT-BRN-032 | REQ-BRN-031 | Restore notification stays available in the Notifications view |
| IT-BRN-042 | REQ-BRN-041 | Remote tag delete needs its own confirmation naming the remote |
| IT-BRN-062 | REQ-BRN-062 | Deleting the current worktree is refused |

<a id="ut-brn-080"></a>
## UT-BRN-080 — the Branches view's sections and what a row says

**Where:** `tools/branch-list.test.mjs:29` · **Covers:** REQ-BRN-080

Pure unit tests of `src/core/branches/list.ts`. Local lists the checked-out branch first, then by name, and leaves out remote-tracking refs. Each remote gets its own section by the full ref, the longest remote name first (`team/a/x` goes to remote `team/a`, not `team`), without `origin/HEAD`. A local row's description: `↓2 ↑1 → origin/a`, `→ origin/a`, `no upstream`, `→ origin/a gone`, and the worktree's folder first (`wtpath1 no upstream`). Its accessible name says *checked out here*, *2 incoming, 1 outgoing*, *upstream gone*, *checked out in worktree wtpath1*. The remote section's description reads `fetched 12 min ago · 5`, `fetched 3 h ago · 5`, `never fetched · 0`.

<a id="ut-brn-081"></a>
## UT-BRN-081 — what the server has now, against the last fetch

**Where:** `tools/branch-list.test.mjs:71` · **Covers:** REQ-BRN-081

The listing asks `git ls-remote --heads --end-of-options origin` and nothing else; git's output parses to branch names and hashes, tags left out. Against the fetched refs each branch is *same* (the full hash starts with the short one), *moved*, *not fetched*, and a fetched branch the server lacks is *deleted*; their words are *same as fetched*, *moved to eeee000*, *not fetched*, *deleted on the server*.

<a id="ut-brn-082"></a>
## UT-BRN-082 — the selection replaces the Log's branch filter

**Where:** `tools/branch-list.test.mjs:100` · **Covers:** REQ-BRN-082

Full refs, as the Log's own branch picker sets them: a local row filters by `refs/heads/<name>` (so a local branch named `origin/main` is not the remote one), an origin row by `refs/remotes/origin/main`, a fetched server row by `refs/remotes/origin/<name>`; a selection of several sets all of them. A server branch never fetched sets nothing: alone the answer is `null` (the filter is left as it was), beside a local row only the local one is set; it has no revision to compare either.

An emptied selection gives `[]`, which clears the filter (before, Escape left the Log filtered); a selection of rows that are no branch still sets nothing. Red first: `logFilterFor([])` was `null`.

<a id="ut-brn-083"></a>
## UT-BRN-083 — the new commands' arguments

**Where:** `tools/branch-list.test.mjs:126` · **Covers:** REQ-BRN-083

Fetch This Branch runs `git fetch --end-of-options origin +refs/heads/feature/x:refs/remotes/origin/feature/x`, forced as `remote.<r>.fetch` is, so a force-pushed branch is not refused (gifix; red on c1afd7b8); a branch named `+evil` still has `+refs/heads/` leading the refspec, so it stays a name. Copy Branch Names copies one name per line. A second block (psh229; red on c9b15a58): the row menu offers Push on the current branch and, with one row selected, on a local or worktree branch row, never on a remote or server row.

<a id="it-brn-080"></a>
## IT-BRN-080 — Local, the prefix folder, origin's copies and an upstream gone

**Where:** `tests/integration/default/branch-list.test.ts:32` · **Covers:** REQ-BRN-080

Tier 2 over the default repository and its bare remote. With one repository the top level is the sections (Local, origin, Remote), no heading. Local starts with the checked-out branch (`check` icon); `feature/a` and `feature/b` fold under a `feature` folder; a branch whose upstream was deleted at the remote and pruned reads `→ origin/gone-x gone` with the `git-branch` icon, the *gone* FileDecoration in `list.warningForeground` (REQ-BRN-085; the checked-out branch has none) and *upstream gone* in its accessible name. The origin section lists `main`, not `HEAD`, described `fetched … · N`. A hidden character of a branch name is its code in the row, its folder, its tooltip and its label. The row keeps the name. A question in the popup shows each hidden character of a name, and a notification keeps ordinary text.

A second case: with the scope set to the repository's workspace path, as a selection in Repositories sets it, Local is still listed. Red first: the view matched the scope's workspace paths against filesystem roots and listed nothing.

A third case: a refresh whose `for-each-ref` answer is held back, `feature/a` made after that answer, and a second refresh. After both, Local lists `feature/a`. Red first: the reads ran side by side, and the older one put its list over the newer one's.

<a id="it-brn-081"></a>
## IT-BRN-081 — opening Remote asks the server once; a failure retries

**Where:** `tests/integration/default/branch-list.test.ts:143` · **Covers:** REQ-BRN-081

Reading the refs asks the server nothing; with the view focused and its sections closed, opening the section (`reveal` with `expand`: VS Code then asks for its rows, and that is when the view asks the server) runs exactly `git ls-remote --heads --end-of-options origin` (read from the executor's records with `subcommandOf`). At the server `moved` moved, `new` appeared and `old` went after the fetch: the rows read *same as fetched* (main), *moved to <8 hex>*, *not fetched*, *deleted on the server*. With the remote's URL pointing nowhere, asking again shows the failure row, a *Last listed* row and the earlier rows; the failure row's command, with the URL restored, asks once and lists again. Control (on the first version, which asked from the expand event): with that handler disabled the case timed out waiting for the `ls-remote`.

<a id="it-brn-082"></a>
## IT-BRN-082 — a click sets the Log's branch filter

**Where:** `tests/integration/default/branch-list.test.ts:196` · **Covers:** REQ-BRN-082

Selecting the `feature/a` row as a click does (`reveal` with `select`) calls the Log's `filterByBranch` with exactly `['refs/heads/feature/a']`. Control: with the selection handler disabled the case times out.

Then Escape (`list.clear` on the focused view) empties the selection, and the Log's branch filter is set to `[]`, cleared.

<a id="it-brn-083"></a>
## IT-BRN-083 — Fetch This Branch, Copy Branch Names, the three-branch compare

**Where:** `tests/integration/default/branch-list.test.ts:223` · **Covers:** REQ-BRN-083

A branch made only at the server reads *not fetched*; Fetch This Branch on its row makes `refs/remotes/origin/new` at the server's hash and the row reads *same as fetched*. Three local branches holding three versions of one file: Copy Branch Name with the three selected puts `it-brn-a\nit-brn-b\nit-brn-c` on the clipboard; Compare Selected Branches calls the three-pane view's `show` with that file, the three refs as ours, base and theirs, the branch names as the column titles and the repository's root. A second case: Rename (`gongjubao.branchList.rename`) on `it-brn-old`, its input box answered `it-brn-renamed`, renames the branch; Fetch and Checkout on a server-only `next` leaves `next` checked out tracking `origin/next`. IT-BRN-080 refreshes through Refresh Branches and IT-BRN-081 asks again through Ask the Server Again on the section. A third case (psh229): `gongjubao.push` on the Local row of `it-brn-push`, a branch not checked out with a commit its upstream lacks, the review answered Push, moves the remote's `it-brn-push` and not its `main`, and changes no local branch, HEAD, index or working tree. Red on c9b15a58: *Pushed main to origin.*

<a id="ut-brn-084"></a>
## UT-BRN-084 — the title bar: Fetch and Search, the rest under …

**Where:** `tools/branch-list.test.mjs:156` · **Covers:** REQ-BRN-084

Reads `package.json`: the view's title bar (`navigation`) holds exactly Fetch and Search Branches; under `…` are Refresh Branches, Ask the Server Again, New Branch…, Group by Prefix (shown when `!config.gongjubao.branches.groupByPrefix`) and Do Not Group by Prefix (shown when it is on); the setting defaults to `true`.

<a id="ut-brn-085"></a>
## UT-BRN-085 — a detached HEAD in words

**Where:** `tools/branch-list.test.mjs:175` · **Covers:** REQ-BRN-085

`detachedWords('abc1234')` reads *detached HEAD at abc1234, checked out here*.

<a id="ut-brn-086"></a>
## UT-BRN-086 — a command on a row inside the selection acts on the selection

**Where:** `tools/branch-list.test.mjs:182` · **Covers:** REQ-BRN-086

`actedOn` returns the selection when the clicked row is in it (by key, so a fresh object for the same row counts), the row alone when it is not, the row when there is no selection, and the selection when there is no row (a key). `fetchBranchArgs('origin', ['a', 'b'])` is one fetch with both refspecs. In `package.json`, Update, Fetch This Branch, Copy Branch Name(s), Compare Selected Branches, Delete and Delete on Remote are offered with several selected; every other row command of the view except Pull, Push, Fetch and Ask the Server Again carries `!listMultiSelection`. `deleteManyConfirmation` asks `Delete 2 branches?` with `Delete` for merged branches, and for three with two unmerged says how many have commits no other branch has, marks each unmerged line with its count and offers `Delete Anyway`; `deleteManyNotification` reads `Deleted 2 branches: a (at 1111111), b (at 2222222).` with `Restore All`; `remoteDeleteManyPrompt` lists `origin/x1` and `origin/x2 — leaves x2 and mine tracking a branch that is gone`. The menu case and the three several-branch cases were red first (the helpers did not exist; Delete carried `!listMultiSelection`).

<a id="ut-brn-087"></a>
## UT-BRN-087 — Copy Branch Name in the Repositories view and on the Log's branch chips

**Where:** `tools/branch-list.test.mjs:254` · **Covers:** REQ-BRN-087

`branchNameToCopy` names a repository's checked-out branch, its unborn branch, and nothing when detached; a branch chip (`head`, `localBranch`, `remoteBranch`) by the name it shows (`origin/main`), a tag nothing. The three branch chips' menus offer `gongjubao.copyBranchName` and the tag's does not; `invocationFor` lets a chip's row through with its `{ name, kind }`. In `package.json` the command is on the Repositories view's item menu and hidden from the palette. Red before the change.

<a id="it-brn-084"></a>
## IT-BRN-084 — Search Branches; Group by Prefix; Ask the Server Again from the title

**Where:** `tests/integration/default/branch-list.test.ts:358`, `tests/integration/default/branch-list.test.ts:392` · **Covers:** REQ-BRN-084

With `feature/a` and `feature/b` folded and every section collapsed, `gongjubao.branchList.search` (the quick pick stubbed to choose `feature/b`) offers `feature/b` and `origin/main`, selects the folded row (label `b`), filters the Log to `refs/heads/feature/b`, and runs no `ls-remote`. Do Not Group by Prefix sets the setting to `false` and Local lists `feature/a` flat; Group by Prefix brings the folder back (the setting reset after). `gongjubao.branchList.refreshRemote` with no row runs exactly `ls-remote --heads --end-of-options origin`.

<a id="it-brn-085"></a>
## IT-BRN-085 — a detached HEAD row, drawn when HEAD moves

**Where:** `tests/integration/default/branch-list.test.ts:423` · **Covers:** REQ-BRN-085

The control: on a branch, Local starts with no detached row. After `git checkout --detach` and a rescan, with no Refresh of the view, Local starts with a row labelled with the short hash, `git-commit` icon, accessible name *detached HEAD at <hash>, checked out here*, and no row has the `check` icon. IT-BRN-080 checks the *gone* decoration: the pruned branch's row has a `resourceUri` whose decoration is `list.warningForeground` with *gone* in its tooltip, its icon is `git-branch`, and the checked-out branch's row has none.

<a id="it-brn-086"></a>
## IT-BRN-086 — Fetch This Branch and Update act on the whole selection

**Where:** `tests/integration/default/branch-list.test.ts:441` · **Covers:** REQ-BRN-086

Fetch This Branch invoked on the second of two selected server branches (`x1`, `x2`, never fetched) runs one `git fetch` and makes both remote-tracking refs at the server's hashes. `u1` and `u2` track `origin/u1` and `origin/u2`, which the server moved one commit ahead; Update invoked on the first of the two selected fast-forwards both. Red before the change: only `x2` was fetched.

A second case: `it-brn-a` at `main` and `it-brn-b` one commit ahead of it, both selected; Delete on `it-brn-b` asks one modal whose detail lists `it-brn-a at <tip>`, `it-brn-b at <tip> — not merged: 1 commit no other branch has` and that commit's short hash and subject, both are gone when the notification comes, and its **Restore All** puts both back at their SHAs. Then `x1` and `x2`, fetched into Remote and both selected: Delete on Remote asks one modal listing `origin/x1` and `origin/x2` and deletes both on the remote. No error is shown. Red before the change: the modal was it-brn-b's own, without `it-brn-a`.

<a id="it-brn-087"></a>
## IT-BRN-087 — Copy Branch Name on a Repositories row and a Log branch chip

**Where:** `tests/integration/default/branch-list.test.ts:570` · **Covers:** REQ-BRN-087

With `it-brn-a` checked out and the clipboard set to *before* (the control), `gongjubao.copyBranchName` handed the repository, as the Repositories tree hands its element, copies `it-brn-a`; handed a chip's `{ name: 'origin/main', kind: 'remoteBranch' }` it copies `origin/main`; a tag chip leaves the clipboard alone. Red on dde0c476: the command was not registered.

<a id="ut-brn-088"></a>
## UT-BRN-088 — Branches and Worktrees as pages that choose and unchoose

**Where:** `tools/tree-pages.test.mjs:14` · **Covers:** REQ-BRN-088

`choose` chooses an unchosen row alone and unchooses a chosen one; with Ctrl it adds a row or removes only that one; in Worktrees (`single`) it keeps one at most. `visibleRows` walks any tree through its own `getChildren`, a closed row's children unseen. `rowArguments` hands a command the row and the rows it acts on from the page whose webview the menu came from, passes another page's row (Changes) and a plain node through. `package.json` declares both views webviews, with none of their row entries left on `view/item/context` and the tree's `when` clauses (`!listMultiSelection` too) on `webview/context`; `tree.css` shades a chosen row with a 16 % `charts.blue` tint, a 3 px bar and a bold label, and no funnel. Red before the change: the module did not exist.

<a id="it-brn-088"></a>
## IT-BRN-088 — a click chooses a branch and a second unchooses it; a row's menu gets the row

**Where:** `tests/integration/default/tree-pages.test.ts:21` · **Covers:** REQ-BRN-088

With `it-088-a` and `it-088-b`, the Branches page is told `choose` and draws both rows choosable and Local not (the control). The page's `select` messages, as a click, a Ctrl+click, a second click and a last second click send them, filter the Log to `it-088-a`, then both, then `it-088-b`, then nothing. `gongjubao.branchList.copyName` run with a row's webview context copies `it-088-a`, and with both chosen, run on one of them, copies both names.

<a id="e2e-brn-080"></a>
## E2E-BRN-080 — the Branches view in a real window

**Where:** `tests/ui/branch-list.test.js:40` · **Covers:** REQ-BRN-080, REQ-BRN-083

Tier 3 over the scratch workspace. Branches made with git outside the view (`e2e-brn-solo`, `e2e-brn/x`, `e2e-brn/y`) appear in the Branches pane (it follows the repository's ref changes; before that it did not, which this case caught); Local's first row is the checked-out branch and its accessible name says *checked out here*; the two `e2e-brn/` branches fold under an `e2e-brn` folder row. A right-click on `e2e-brn-solo` opens VS Code's menu with Checkout Branch…, Show Diff with Working Tree and Copy Branch Name, and no *Compare with Local*. Measured: Checkout Branch…, New Branch…, Checkout and Rebase onto Current, Update, Rebase Current onto Selected, Merge into Current, Compare with Current, Show Diff with Working Tree, Copy Branch Name, Rename Branch…, Delete Branch.

<a id="e2e-brn-088"></a>
## E2E-BRN-088 — a click chooses a branch and shades it; a second click, Ctrl+click and Escape

**Where:** `tests/ui/branch-list.test.js:79` · **Covers:** REQ-BRN-088

Tier 3 over the scratch workspace, on the Branches page. The control: `e2e-brn-solo` not chosen. A click chooses it (`aria-selected`), and the row is drawn shaded: a background unlike the unchosen row's, an inset bar, a label of weight 600 or more. A second click unchooses it; a click and a Ctrl+click on `x` choose both; Escape on the page unchooses every row. E2E-BRN-080's right-click menu and E2E-BRN-083's Worktrees pick are read on the pages too. A server held by an upload-pack that waits for a file to go shows *Asking origin…* with its glyph turning (`tree-spin`) and the Branches pane's progress bar running; with the file gone, both go. A second case shoots, in Dark, Light and High Contrast, one branch chosen (`brn088-one`), two chosen with the focus on an unchosen row (`brn088-several`) and the workspace's worktree chosen (`brn088-worktree`), where the Log pane's header description names it (REQ-LOG-135) until a second click unchooses it. A third case, in High Contrast, reads a row both chosen and focused: its outline is `list.focusOutline` (the chosen edge is a shadow), and the ring goes when the focus moves to Worktrees or to the native Repositories view (`brn088-chosen-focused-hc`).

<a id="e2e-brn-083"></a>
## E2E-BRN-083 — the Branches view follows a selection in Repositories or Worktrees

**Where:** `tests/ui/branch-list.test.js:137` · **Covers:** REQ-BRN-080

A real window, the Git panel. A click on the repository's row in Repositories leaves Branches listing Local with the checked-out branch first; with the workspace checked out on `e2e-151`, a click on its row in Worktrees lists Local with `e2e-151` first. Each selection is cleared again with Ctrl+click. Both were red before the fix: Branches went empty on either click.

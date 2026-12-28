## Branches, tags, remotes and worktrees

**Requirements:** REQ-BRN-001, REQ-BRN-002, REQ-BRN-003, REQ-BRN-004, REQ-BRN-005, REQ-BRN-006, REQ-BRN-007, REQ-BRN-010, REQ-BRN-011, REQ-BRN-012, REQ-BRN-013, REQ-BRN-014, REQ-BRN-020, REQ-BRN-021, REQ-BRN-022, REQ-BRN-023, REQ-BRN-024, REQ-BRN-025, REQ-BRN-030, REQ-BRN-031, REQ-BRN-032, REQ-BRN-033, REQ-BRN-040, REQ-BRN-041, REQ-BRN-050, REQ-BRN-051, REQ-BRN-052, REQ-BRN-060, REQ-BRN-061, REQ-BRN-062, REQ-BRN-063, REQ-BRN-064, REQ-BRN-065, REQ-BRN-069, REQ-BRN-070, REQ-BRN-071, REQ-BRN-080, REQ-BRN-081, REQ-BRN-082, REQ-BRN-083, REQ-BRN-084, REQ-BRN-085, REQ-BRN-086, REQ-BRN-087, REQ-BRN-088

**Tests:** E2E-BRN-001, IT-BRN-001, IT-BRN-030, IT-BRN-050, IT-BRN-020, IT-BRN-028, IT-BRN-029, IT-BRN-035, IT-BRN-024, E2E-BRN-021, E2E-BRN-022, IT-BRN-031, IT-BRN-034, IT-BRN-040, UT-BRN-001, UT-BRN-002, UT-BRN-003, UT-BRN-004, UT-BRN-005, IT-BRN-005, UT-BRN-006, UT-BRN-007, UT-BRN-010, UT-BRN-011, UT-BRN-012, E2E-BRN-012, UT-BRN-014, IT-BRN-014, E2E-BRN-014, UT-BRN-020, UT-BRN-021, UT-BRN-030, UT-BRN-032, UT-BRN-033, UT-BRN-040, UT-BRN-041, UT-BRN-050, UT-BRN-051, IT-BRN-052, UT-BRN-052, IT-BRN-060, UT-BRN-060, UT-BRN-062, UT-BRN-070, UT-BRN-071, IT-BRN-071, UT-BRN-025, IT-BRN-036, IT-BRN-037, IT-BRN-038, E2E-BRN-025, IT-BRN-070, IT-BRN-010, IT-BRN-022, IT-BRN-023, IT-BRN-062, UT-BRN-080, UT-BRN-081, UT-BRN-082, UT-BRN-083, UT-BRN-084, UT-BRN-085, UT-BRN-086, UT-BRN-087, UT-BRN-088, IT-BRN-080, IT-BRN-081, IT-BRN-082, IT-BRN-083, IT-BRN-084, IT-BRN-085, IT-BRN-086, IT-BRN-087, IT-BRN-088, E2E-BRN-080, E2E-BRN-083, E2E-BRN-088, UT-BRN-069, IT-BRN-069, E2E-BRN-069

Everything you do with refs: pick and act on a branch, create one, check one out, delete one (and get it back), tag commits, manage remotes, and manage linked worktrees. Almost every action is a quick pick, an input box or a question, not a form. A question covers the Branches or Worktrees view when the action started there, and is VS Code's modal dialog in each other case (REQ-NTF-021). Almost every destructive step names what it will destroy before it runs. Source: `src/branches/*.ts` (UI) over `src/core/branches/*.ts` (pure logic).

### The branches popup

Reach it with **Branches…** (Command Palette; the Repositories view title bar and a repository row's context menu; the Explorer "Git" submenu; clicking the branch in the status bar). In a multi-root workspace you can open it for one repository from that repository's row. The picker title is `Branches — <repository>` and the placeholder shows `Last fetch: <ISO time>` (from `FETCH_HEAD`) or `Last fetch: never`.

Sections, in this fixed order, with empty ones omitted: **Current Branch**, **Recent** (from the reflog, up to 10, most recently checked out first), **Favourites**, **Local Branches**, **Remote Branches**, **Tags**. A branch appears once: Recent and Favourites take branches out of Local.

| Feature | Behaviour |
|---|---|
| Filter | The picker searches each row's label (the name), description and detail. A row's description is the short hash, then `→ <upstream>` when the branch tracks one, then the ahead/behind summary (e.g. `a1b2c3d  → origin/main  2 incoming`), so typing the upstream's name (`origin/main`) finds the branch that tracks it (UT-BRN-002) |
| Favourites | Star button on local branch rows; kept per repository in extension storage; title-bar toggle shows favourites only |
| Group by prefix | Title-bar toggle; inside Local and Remote, two or more branches sharing a `prefix/` get a `prefix/` separator and an indented list; a prefix with one branch stays flat |
| Show/Hide tags | Title-bar toggle |
| Row text | `<short hash>  <tracking summary>`, and `tracks <upstream>` as detail |
| Tracking summary | `N incoming`, `N outgoing`, `upstream is gone`, `up to date`; if the repository has never fetched: `never fetched, so incoming commits are unknown` (never "0") |

The toggles (favourites only, grouping, tags) are remembered while the extension host runs, not per repository.

Choosing a row opens a second quick pick titled with the branch name, with these actions. Labels contain the real branch name. An action that cannot run is shown with a `circle-slash` icon and the reason as detail; choosing it shows the reason as a warning instead of running.

| Action | What it does | Disabled when |
|---|---|---|
| Checkout `<b>` | The checkout flow below | checked out in another worktree (see Notes) |
| New Branch from `<b>`… | New Branch dialog starting at that ref | same |
| Checkout and Rebase onto Current | `git switch --no-overwrite-ignore <b>` (a remote branch: `git checkout --no-overwrite-ignore <b>`) then `git rebase <previous branch>` | detached HEAD; selecting the current branch |
| Compare with Current | Lists the files that differ between the two branches in the Changes view's **Compared** section and opens the first (`Compare Versions` on both hashes); says so if both are the same commit | never |
| Show Diff with Working Tree | Runs the file-versus-branch compare (still asks for a file) | never |
| Rebase Current onto Selected | Rebase flow of the Merge/rebase area | detached HEAD; selecting the current branch |
| Merge into Current | Merge flow of the Merge/rebase area | detached HEAD; selecting the current branch |
| Pull into `<current>` Using Merge / Using Rebase (the label names the branch you are on) | `git pull --no-rebase` / `--rebase <remote> refs/heads/<branch>`, the remote found among the repository's remotes, longest name first (`team/a/main` is remote `team/a`): the picked branch's remote counterpart (a remote branch itself, or a local branch's upstream) is integrated into the current branch | detached HEAD; a local branch with no upstream |
| Rename Branch `<b>` | Input box, then `git branch -m` | tag or remote row; protected branch |
| Update (local branches only) | on the current branch `git pull --ff-only`; on another branch `git fetch <remote> <remote's ref>:<branch>`, which moves it to its upstream **without a checkout** and refuses unless that is a fast-forward. The remote and its ref are git's own (`%(upstream:remotename)`, `%(upstream:remoteref)`), so a non-default fetch refspec is followed; an upstream that is a local branch is said (*&lt;branch&gt; tracks the local branch &lt;upstream&gt;, so Update has nothing to fetch.…*) (c13) | no upstream; checked out in another worktree (read from `git worktree list`, c13) |
| Delete | The delete flow below | it is the current branch; protected by `gongjubao.protectedBranches` |
| Push… (local branches only) | `Push` of **that** branch in this repository: its review, its upstream, `refs/heads/<b>:refs/heads/<target>` | tag or remote row |
| New Worktree… | The Create Worktree page with `<b>` as the existing branch | never |

`Show in VCS Log` is part of the specified action set but is not offered by the code.

The same action ids back the ten branch/tag chips in the Log, so Delete from a chip is the same delete flow.

### Creating a branch

**New Branch…** (Command Palette; `Ctrl+Alt+N` with the keymap profile; Repositories view title and row menu; Explorer "Git" submenu; right-click a changed file or folder in Changes). The popup's "New Branch from" and the Log's chips start it from a branch, tag or commit and the title says which: `Create Branch from <ref>`.

Steps:

1. In a multi-root workspace with no repository given: pick **Root** (each root, or `All`). Invoked from changed files, or a folder row of them, the repositories those files belong to are used without asking (a folder row by its first file).
2. Type the name in one box, and Enter goes on with it. The prefixes at least two branches share are rows under the typed name's row; one arrowed to and picked with Enter is put in front of the typed text (replacing a prefix already there), and the box stays open. Validation runs on every keystroke, before any git command, its message as the box's prompt, one per condition: empty (`Specify name for the new branch`), `HEAD is a reserved keyword`, `Branch name X is not valid`, `Branch name X already exists`, `Branch name X conflicts with remote branch with the same name`, `Branch name X conflicts with local branch directory with the same name`. What git would refuse is fixed as it is typed (REQ-BRN-014): a space becomes `-`, every other refused character `_`, `..` and `//` one character, a leading `-` or a component's leading `.` `_`; a trailing `.` or `/` and a trailing `.lock` stay while typing, the prompt saying `Will be created as X`, and are fixed on Enter. Keys typed while a rewrite is on its way to the box are kept: the rewrite replaces what the box holds when it lands, so the keys typed at the end after the text it was made from are written back after it. Enter on a refused name keeps the box open; an existing name is said and goes on, for the next step's Overwrite (the input box before refused it, so Overwrite could not be reached).
3. Multi-select the options: **Check out after creating** (preselected), **Set tracking branch**, **Unset upstream branch**, **Overwrite an existing branch of this name**. Choosing both tracking options is refused.
4. The branch is created in each chosen root; a root that refuses gets its own error naming the root.

Without checkout it is `git branch`; with checkout `git switch -c`; overwrite is `-C` / `--force`. Overwriting a branch that exists in that repository and is not already at the start point asks first: `Move the branch <name> to <start>?`, the detail naming its tip and subject and, when some of its commits are on no other branch, up to five of their subjects (`… and <n> more`); **Move Branch** keeps the old tip under `refs/gongjubao/branch/<ms>-<sha>` and moves it, then says `Moved the branch <name> to <start>.` with **Undo**. Undo puts the old tip back only while the branch is still where the move put it (`reset --keep` when it is checked out here, `branch --force` otherwise, which git refuses for a branch checked out in another worktree); otherwise `The branch <name> has moved since, so it was not put back.`

### Checking out

| Command | Access |
|---|---|
| **Checkout Branch…** (`gongjubao.checkoutBranch`) | Not in the Command Palette since DESIGN.md D9 B (Switch Branch is the palette's branch picker); callers that pass a ref, such as the Log's branch chip, check that ref out; without one it asks like the next row |
| **Checkout Tag or Revision…** | Command Palette; Repositories view title and row menu. Prompt: `Enter reference (branch, tag) name or commit hash:` |
| **Switch Branch** | The inline button on a Repositories row, and Changes file menu: a quick pick of local and remote branches; typing a valid new name adds `Create branch <name>` at the top |

What the checkout does, in order. A local branch is changed with `git switch` (`git switch -c <b> --track <remote>/<b>` for a remote branch); a tag or a hash with `git checkout`, which stays for revisions and files.

1. **Worktree conflict.** If another worktree has the branch checked out (for a remote branch `origin/foo`, the local `foo`), a question names that path (`Branch 'x' is already checked out in a worktree at: …`) with **Open That Worktree** (new window). Git refuses this checkout, so there is no button for it.
2. **Remote branch.** `origin/foo` with no local `foo` creates `foo` tracking `origin/foo`. If `foo` exists at a different commit you are asked: **Check Out Existing** or **Reset to Remote** (which moves the local branch, losing what only it has: `git branch --force`, or `git reset --keep` when `foo` is the branch you are on, which refuses rather than lose a local change the move would overwrite). If git refuses the reset, nothing is checked out and the error reads "Could not reset foo to origin/foo: <git's first line>.", with **Show Git Console** when git said more.
3. **Tag or hash.** Anything that is not a local branch gets a detached-HEAD warning with **Create a Branch Here** (starts New Branch) or **Check Out Detached**.
4. **Local changes in the way.** While a merge, a rebase, a cherry-pick or a revert is open, nothing is set aside and nothing is checked out, because the changes can be its resolution: *Could not check out v1: a rebase is in progress, and local changes are in the way. Finish or abort it first. Nothing was set aside.* A bisect does not stop a checkout. If git reports files that would be overwritten, a modal says *Your local changes to N files would be overwritten by checkout.* and, under it, names the first 5 (*…and N more (Show Files)*), then *Smart Checkout stashes them, switches, and restores them:* and each command it runs after `$ ` (`git stash push --include-untracked -m '…'`, `git switch --no-overwrite-ignore --end-of-options <b>`, `git stash pop --index --end-of-options <that stash>`), before anything runs, with **Show Files (N)…**, which lists every file (not only the five the modal names) in a list that stays open while each file opens its diff, the target against your copy, and whose **Back** or Escape returns to the same modal, **Smart Checkout** (the default button, with focus) (stash, check out, pop that stash, found again by its commit, with `--index` so staged changes stay staged; where git cannot restore the staging, or an untracked file is in the way, the entry is kept and a warning with **Show Stash** and **Drop Stash** says what did not come back), An ignored file the target tracks counts as in the way: every switch and checkout carries `--no-overwrite-ignore`, because without it git overwrites such a file with exit 0 and no message (git 2.56); The switch page (**Show Files (N)…**) lists each such file in its *in the way* group, marked *ignored*, with no choice or status letter and the text *Set aside (step 1), then replaced* (the whole sentence its tooltip), named in the page's lead, and counts it apart in its tally. Smart Checkout and Force Checkout first put those files in a stash of their own (`git stash push --all -m 'gongjubao: switch <ref> backup (ignored files)' --:(literal)<path>…`, shown first in the modal when there are any), which stays, and the closing message names it by its commit. **Force Checkout** (asks a second time, then puts every local change, staged, unstaged and untracked, in a backup stash, and any ignored file the target tracks in a second one, and runs an ordinary checkout; the message names the stash by its commit and `git stash apply <commit>`), or cancel. If the stash push fails, nothing is checked out and the error gives git's reason, ends "Nothing was checked out." and offers **Show Git Console**; when git made the entry before it failed (git 2.25 and 2.29 on a typechange), it adds "The stash <commit> was made all the same and may hold your changes staged; check the stash and the staged files before you check out again." and **Show Stash**, for Smart Checkout and Force Checkout alike. If popping the stash conflicts after a smart checkout, a warning starts "Uncommitted changes that were saved before checkout have conflicts with files from `<ref>`", names the stash by its commit and the `git stash apply <commit>` to run; nothing is lost, and **Resolve Conflicts…** uses the same sentence.

### Deleting a branch and recovering

**Delete** (branch popup, or a Log branch chip; **Delete Branch** and **Rename Branch** in the Command Palette with no ref given just open the branches popup):

1. The extension records the branch's SHA and upstream and asks git whether it has commits no other branch has (relative to the current branch).
2. If it does (or the check itself failed), a question says `X has N commits that no other branch has.` with the first ten shown, **View Commits** (opens the full list in a text document and cancels the delete) and **Delete Anyway**.
3. It deletes (safe delete, or force when unmerged was confirmed).
4. A notification `Deleted X, which was at <sha>.` offers **Restore** (recreates the branch at that SHA) and, for a tracking branch, **Delete Tracked Branch**, which asks again (`Everyone else loses it too.`) and runs `git push --delete` with a lease on the last known commit of the remote branch. When somebody else pushed to it after the last fetch, or no commit of it is known, git refuses, and the message says to fetch first. It is refused, before asking, when the upstream is what `<remote>/HEAD` points to, with Delete Branch on Remote's refusal (b4).

**Delete Branch on Remote…** (Log chip on a remote branch; from the palette with no ref it does nothing): works on a remote branch you never had locally. Refused up front if the branch is what `<remote>/HEAD` points to. The remote's branch is found by inverting `remote.<remote>.fetch`, so under `+refs/heads/*:refs/remotes/origin/team/*` the row `origin/team/foo` deletes the remote's `foo`; a row no refspec maps to a branch is refused as naming no remote branch (c5). When no `<remote>/HEAD` is recorded, the modal's detail says so: *&lt;remote&gt; has no recorded default branch here, so it was not checked whether this is it. git remote set-head &lt;remote&gt; --auto records it.* The modal names the remote, says `There is no restore for this one.`, and lists local branches that will be left tracking a gone branch. One `git push --delete` for each branch, with a lease on the last known commit; no prune afterwards. When somebody else pushed to the branch after the last fetch, git refuses, and the message says to fetch first.

**Recover Lost Commits…** (Repositories view title bar, Command Palette): lists the last 200 reflog entries, reset/rebase/amend tips first and checkouts below, each with short hash, message and timestamp. Pick one, name a branch, and it is created at that commit.

### Tags

| Command | Access | What it does |
|---|---|---|
| **New Tag…** | Command Palette; Explorer "Git" submenu | Name, then an optional message. A non-empty message makes an annotated tag; empty is lightweight. Starts at the commit passed in (from a commit row), otherwise HEAD |
| **Tags…** | Command Palette | Lists tags (annotated or lightweight, with message), then **Push to a Remote**, **Delete Locally**, or **Delete on a Remote** (modal naming the remote). Delete Locally keeps the tag's object under `refs/gongjubao/tag/<ms>-<sha>` and says `Deleted the tag <name> (<commit>).` with **Undo**, which puts the same tag back unless a tag of that name was made since (`A tag <name> was made since, so the deleted one was not restored.`). Push asks only when the remote has a different tag of that name: `Replace the tag <name> on <remote>?`, detail `It points to <old> there and will point to <new>.`, **Replace Tag** pushes with `--force-with-lease` on the tag the remote had. Delete on a Remote deletes only a tag that is the same as the local one |
| **Delete Tag** / **Push Tag** | Log tag chip (with no chip they open Tags…) | Local delete with no prompt; push to the only remote or a chosen one |

Deleting a tag locally never touches the remote.

### Remotes

**Manage Remotes…** (Command Palette; repository row context menu; Explorer "Git" submenu): lists remotes with the fetch URL (and the push URL when different) and `Add a remote…`. Per remote: **Edit URL**, **Edit push URL**, **Rename**, **Remove Remote** (modal, notes that tracking branches lose their upstream). A URL with a password or a token is shown with `***` in its place, also in the box of Edit; when `***` stays there, git gets what it stands for. A URL typed for Add or Edit that starts with `-`, or uses the `fd::` transport, is refused with Clone's own messages; `ext::` is left to git, which refuses it unless `protocol.ext.allow` allows it.

**Prune Remote-Tracking Branches…** (Branches view title bar `…`): picks the remote if several, lists what a dry-run prune would remove (`git remote prune --dry-run --end-of-options <remote>`), and prunes only on **Prune** (`git remote prune --end-of-options <remote>`).

**Delete Merged and Gone Branches…** (Branches view title bar `…`, Command Palette; REQ-BRN-052): one `git for-each-ref` reads every local branch with its tip, upstream, `[gone]` state and worktree, and the remotes' `HEAD` pointers; `git branch --merged=refs/heads/<current>` reads which are merged into the current branch. A multi-select pick offers the branches whose upstream is gone and those merged into the current branch, each with its short tip and why: never the current branch, one another worktree has checked out, one tracking a remote's default branch, a symbolic branch, or a name `git branch` cannot make again (`-lead`, `HEAD`). With HEAD detached the rows say *merged into the detached HEAD, not into a branch*. Only a merged branch with no live upstream is ticked already, and not with HEAD detached or for `main`, `master` or `init.defaultBranch` (`git config --get init.defaultBranch`). The picked branches go to the several-branch delete's one modal question, for one branch too: each branch with its full tip hash, and the commits that become unreachable, ten named (`git for-each-ref --format=%(refname)%00%(symref)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype) refs/heads/ refs/tags/ refs/remotes/`, then `git log --format=%H%x1f%s -z --stdin --end-of-options <sha>` with `^<commit>` on stdin for every non-symbolic ref but the branch: what no other branch, tag or remote-tracking branch has; a symbolic ref holds nothing of its own, and a detached HEAD does not count). With any such commit the button is **Delete Anyway**.

**How a local branch is deleted** (Delete, Delete on several rows, and this): just before the delete the branch is refused, and the user told why, when a worktree holds it (the error names the worktree's path; each git directory's `HEAD`, `rebase-merge/head-name`, `rebase-apply/head-name`, `BISECT_START`), when it moved since it was read, or when it would now lose a commit the question did not name (the same `git log` again). Its `branch.<name>.*` settings are read (`git config --local --null --list`; a key with no value is kept as `true`), the ref is deleted only at the commit shown (`git update-ref --no-deref -d refs/heads/<name> <sha>`), and its section removed (`git config --remove-section branch.<name>`). A symbolic branch (`git for-each-ref --format=%(refname)%00%(symref) refs/heads/`) is deleted as the ref alone (`git symbolic-ref --delete refs/heads/<name>`), named *a symbolic ref to <target>*, and restored with `git symbolic-ref` only where nothing of that name is; the symbolic branches pointing to a branch hold none of its commits, are named in its question (*will point nowhere until restored*), and a worktree on one of them holds it. One branch's target is read with `git symbolic-ref -q refs/heads/<name>`, so a symbolic branch whose target is gone is deleted as a ref too. Restore All lists a symbolic ref as `<name> → <target>` and says the arrow marks a symbolic ref (one sentence, so it can be translated). A worktree's `rebase-merge/update-refs` holds what it lists. A name `git branch` cannot make again (`-lead`, `HEAD`) is not deleted. One notification names every tip and offers **Restore All** (`git branch --end-of-options <name> <sha>`, then `git config --add --end-of-options <key> <value>` for each saved setting).

```mermaid
flowchart TD
  A["Delete Merged and Gone Branches…"] --> B["for-each-ref and branch --merged"]
  B --> C{"Any gone or merged?"}
  C -- "no" --> D["Says so"]
  C -- "yes" --> E["Pick: merged ones picked"]
  E --> F["One question: each tip, the commits lost"]
  F -- "declined" --> G["No ref changes"]
  F -- "Delete / Delete Anyway" --> H{"Held, moved, or loses more?"}
  H -- "yes" --> J["Not deleted; says why"]
  H -- "no" --> K["update-ref -d at the named commit"]
  K --> I["Notification: every tip, Restore All (one branch: Restore)"]
```

### Worktrees

The **Worktrees** view lists git worktrees: what `git worktree list` reports for each top-level repository. A row is the worktree's folder name, with its branch (or `<hash> detached`) as the description, then `this window` on a folder open in this window, `locked` and `prunable — <reason>` (`main · this window`); the tooltip has the full path, the branch and the nested repositories the worktree carries (`with vendor/sdk and tools/gen (nested repositories)`, `and lib/proto (submodule)`). A nested repository, a submodule or a plain repository inside another one's folder, never gets a heading or a row, nor do its worktrees, hand-made ones included: it belongs to the worktree it is in. **Open Worktree** (the row's context menu) opens it in a new window. Clicking a row, or Space or Enter on it, chooses it and does nothing else; doing it again unchooses it, as Escape does. The chosen row is shaded, with a bar on its left edge and a bold label, whether the view has focus or not. It scopes the Changes and the Log to the row's repository (REQ-LOG-106), by its workspace path, so they keep what they show when it is the repository they already show, and the Log's header names the worktree while it scopes the window (*LOG gongjubao-api*, REQ-LOG-135). The view only re-runs `git worktree list` when something that feeds it changed.

**Several folders.** With one top-level repository the view is a flat list. With several, each is a heading (its name, its root in the tooltip, a repository icon, expanded) with its worktrees under it. Every repository is read; until 2026-10-08 only the first was. Repositories that share one set of worktrees, such as a main checkout and one of its linked worktrees both open, are listed once, keyed on the main worktree's path. **Search Worktrees** hides a heading with no matching row. Each row carries its repository's root, so **Delete Worktree** acts in that repository and does not ask which one. Selecting a heading scopes the other views to that repository; selecting a row scopes to the row's path, as before. **Open Worktree** and **Delete Worktree** are offered on rows only: a heading's context value is `worktreeRepository`, and both menus match `worktree` or `worktree.prunable`. If either command is nevertheless run with something that has no `path` (such as a heading), Delete does nothing.

| Action | Access |
|---|---|
| New Worktree… | Worktrees title bar, Command Palette; also from the branch popup's action |
| Refresh Worktrees | Worktrees title bar |
| Search Worktrees | Worktrees title bar, Command Palette: substring of path or branch |
| Delete Worktree | Right-click a worktree row, not a repository heading (acts in the row's own repository) |
| Change Sparse Folders… | Right-click a linked worktree's row, a full-checkout one too; not the main checkout's, which stays full (REQ-BRN-069) |
| Prune Worktrees… | Worktrees title bar overflow, Command Palette |

**New Worktree** opens the Create Worktree page (REQ-BRN-061, REQ-BRN-064), a webview editor: the branch, existing or new from a ref (new from the current branch by default, the branch the popup named as the existing one); the path (default `<repo>-<branch with / as ->`, beside the repository; it must not exist yet), or **Browse…** for the folder it goes in, which keeps the `<repo>-<branch>` name inside it, still following the branch until Path is typed in; *Only the folders checked below* (git's cone mode, the default; with no folder checked Create is off: *Check a folder, or choose Full checkout.*; below git 2.35 the option is disabled, Full checkout is chosen and the hint says *Sparse checkout needs git 2.35 or later; this is git …*) or *Full checkout*; the branch line not chosen is greyed, and what keeps Create off is said once the form is edited or Create is tried, not at the opening; and a tree with checkboxes of the folders HEAD tracks, two levels deep, with the repositories inside the main checkout, found on disk as Delete finds them, badged *submodule* or *nested repository* and checked. A folder checked takes its subtree, a parent with some below is partial, a folder on the way to a nested repository kept reads *— needed for …*; unchecking a nested repository leaves it out under either choice. The tree is a WAI-ARIA tree (arrows, Home/End, Space, Left/Right); Escape is Cancel, Ctrl+Enter Create. Below, *What Create runs*: every command, numbered, from the same plan Create runs (`createPlan`), and a line saying what Create writes to the shared `.git/config` (`extensions.worktreeConfig` for a sparse checkout, `submodule.<name>.active` and `.url`): `worktree add` (with `--no-checkout` for sparse), `sparse-checkout set --cone` with the checked folders and every plain nested repository kept (its comment names the parents whose own files come along, as cone mode takes them) (a later sparse-checkout would otherwise delete it, unsaved work and all, measured on git 2.56; submodule paths stay out), `checkout`, then `submodule update --init -- <path>` for each submodule and, in each plain nested repository, `worktree add` on the branch: its own branch, else `--track -b` from `origin/<branch>`, else `-b` from its HEAD, and `--detach` at the branch when its own checkout has it. Create runs them with one row per repository (*Running* with its icon turning and, from 10 s, the waiting bar; *Waiting*; *Done* with what it got, *Branch <b> created from its HEAD (3f2a9c1)*, *… tracking origin/<b>*, *On its own branch …*, *Detached at …*, *Cloned at …*; *Failed* with git's cause, its first `fatal:` or `error:` line without that word (a line ending in `:` with the indented lines under it, five at most), and **Show Git Console**, which shows that command's entry, re-appended when later commands are after it); the tally counts only what there is (*3 folders · 1 nested repository*, *Created, with 1 failure*); a step on the worktree that fails stops the rest, a nested one that fails is reported and the rest run, and nothing is rolled back: the banner names what failed and the command to retry, and the toolbar offers **Remove This Worktree…** (Delete Worktree's confirmation) and **Open in New Window**. A submodule with no address in the user's git configuration is cloned only after a question over the page. The question shows the address that git connects to. The answer Cancel, the default, leaves the submodule out, and its row says *Not cloned*. An address with a form that can hide the host, for example with a `?` before an `@`, is refused without a question. After **Clone**, the page writes that address to `submodule.<name>.url`, so that git clones from it and from no other. This step is in the list of the commands. The address stays in the configuration that all worktrees of the repository share, also when the clone fails. An address that changed while the question was open is not cloned. When the address has a password, **Copy** copies no command and says why: the page hides the password, so the command is not complete. A nested repository with a symbolic link on the way to its folder, or with files in the folder, is not made. Cancel while it runs stops after the running step. Delete refuses the worktree the window has open (`This is the worktree this window has open…`) and a locked worktree. A worktree with uncommitted changes or untracked files is not offered for deletion either (`… so git will not delete it. Commit, stash or remove them first.`), since git refuses it without `--force`; otherwise it confirms (`Delete the worktree at <path>?`, the detail listing the ignored files that go with it) and runs `git worktree remove` without `--force`. A checkout that never finished (an empty index, every file a staged deletion: Create stopped after `--no-checkout`) is removed with `--force`, the confirmation saying *Its checkout never finished: no file is in it.* A repository inside the worktree is named as one in that detail, never as an ignored file (`ign/ is a repository with 2 changes and 1 commit on no remote.`, `… is a worktree of the repository at <path> with N changes.`, `… is a submodule with …`): a nested worktree with changes, or a submodule with changes, commits on no remote (any ref but the stash) or stashes (*It holds 1 stash.*), stops the delete (`The worktree at <path> holds repositories whose work would be lost with it, so it is not deleted. …`); a clean nested worktree is removed in its own repository first, a detached one's commit on no branch or tag kept there under `refs/gongjubao/removed/…` and named (*Commit <hash> in <path> is on no branch or tag. It is kept as …*); a clean submodule goes with the worktree, removed with `--force`, which git needs for it (deletenest). Prune lists the records whose directories are gone and removes them on **Prune**; a nested repository in the main checkout with a record of a worktree inside one of them (made by Create) is named too (`<path> — the record in the nested repository <root>`) and its record removed after (`git worktree remove --force <gone path>` there, record by record, so its other gone records stay; a detached one's commit on no branch or tag kept first under `refs/gongjubao/pruned/…`; REQ-BRN-065). A gone worktree's submodules keep their repositories under its record (`<common>/worktrees/<id>/modules/`); while one holds commits on no remote or stashes, or git cannot read it (*submodule <name> could not be read, so what it would lose is unknown*), Prune does nothing and says so, naming each with its store (`Not pruned: the records of worktrees that no longer exist hold their submodules' repositories, …`). Every record but a live or locked worktree's (its `gitdir` file read relative to the record when `--relative-paths` wrote it so, and a record with a `locked` file left alone whether or not that file is there) is one `git worktree prune` deletes, so one git lists no worktree for (its `gitdir` file missing) is read the same way, named by its record directory, and listed in the confirmation (*<record> — a record git lists no worktree for; Prune deletes it too*). Delete reads its own record's stores the same way, a submodule's own submodules included, all but the one each checkout's `.git` points to (read through the checkout; a store is named by the submodule's `.gitmodules` name, not its path, so an old store left by a rename is read too), and refuses while one holds work; a nested repository git cannot read stops it too (*… is a submodule that could not be read, so what it would lose is unknown.*).

**Change Sparse Folders…** (REQ-BRN-069) opens the same page on a linked worktree, sparse or full, without the branch and path. The main checkout is the exception, on purpose: its row has no entry and the command refuses it with a message, since making it sparse would take the user's own files off the disk in the window they work in. The page shows the folder tree ticked as the worktree's cone set is now (`git sparse-checkout list`), or with every top-level folder for a full checkout; folders set by hand deeper than two levels are kept as they are and named in the code box. A nested repository already in the worktree is shown on and cannot be unticked (Delete Worktree… removes it); one not there is unticked, and ticking it adds it as Create does, none while the worktree is detached. **Apply** (Ctrl+Enter) runs `sparse-checkout add` when folders only join, `sparse-checkout set --cone` when one leaves or a full worktree is made sparse (after a *Make Sparse* question over the page), the plain nested repositories kept listed in the set, then the nested repositories ticked. Below git 2.35 Apply is off and the page's lead says *Sparse checkout needs git 2.35 or later; this is git …*; `runCreate` and `runChange` also refuse a sparse form there without running git. Apply is refused, the files named, while a file that would leave the disk is modified, staged, untracked, ignored or skip-worktree (git deletes an ignored one without a word, and a skip-worktree one with its edits when a full worktree is made sparse, measured on git 2.56; git status shows neither the bit nor the edits, so `git ls-files -v` is read too); submodules stay and are not counted. A worktree with non-cone sparse patterns is refused with a sentence and no page. Source: `src/core/branches/sparse-change.ts` (the plan, the guard), `src/branches/worktree-page.ts` (`change`), `src/branches/worktree-create.ts` (`sparseState`, `workLeaving`, `runChange`), the page `src/webview/worktree-page.ts` in its `change` mode.

### The Branches view

The **Branches** view sits below Repositories (placement B; DESIGN.md §11.2). It lists the branches of the repository selected in Repositories (or, through its repository); with none or several selected, each repository is a heading with its sections under it. The view's description names the repository it lists; it follows ref changes made anywhere (a terminal, a fetch). Source: `src/branches/branch-list.ts` over `src/core/branches/list.ts`.

- **Local**: the checked-out branch first (`check` icon, label highlighted), or, with HEAD detached, a `git-commit` row with the short hash (*detached HEAD*; New Branch From… starts from it), then the others by name. The view redraws when HEAD moves, a checkout or a detach made anywhere. The description is `↓incoming ↑outgoing → upstream`, `→ upstream gone` (the label in the warning colour, a FileDecoration, the tooltip saying the upstream was deleted and pruned) or `no upstream`. A branch out in another worktree starts its description with that worktree's folder and has the `folder-opened` icon: Checkout is not offered on it, Open Worktree is.
- **One section per remote** (`origin`, `cloud` icon, closed): the remote-tracking refs of the last fetch, described `fetched 12 min ago · 5` (from `FETCH_HEAD`); `origin/HEAD` is left out.
- **Remote** per remote (`globe` icon, closed): what the server has now. Opening it runs `git ls-remote --heads --end-of-options <remote>` once, with the view's progress bar and an *Asking origin…* row; **Ask the Server Again** on the section asks again; nothing polls. Each branch reads *same as fetched*, *moved to <hash>* (modified colour), *not fetched* (untracked colour) or *deleted on the server* (a fetched branch the server no longer has). A failure is one row in the error colour with git's first line; clicking it retries, and an earlier answer stays under *Last listed <time>*.

Names that share a first segment with another branch fold under a `folder` row; **Group by Prefix** / **Do Not Group by Prefix** under the title bar's `…` turn that on and off (the setting `gongjubao.branches.groupByPrefix`, on by default). Every row's accessible name says in words what its icon and colour show (*checked out here*, *2 incoming, 1 outgoing*, *upstream gone*, *checked out in worktree wtpath1*, *not fetched*).

**Choosing sets the Log's filter**. The view is a page on the tree page the Changes view uses. A click, Space or Enter on a branch chooses it, alone; on a chosen branch it unchooses it. Ctrl+click and Ctrl+Space add or remove one, Shift extends, the arrow keys move only the focus, and Escape unchooses them all; a section or a folder opens and closes instead, and a right-click acts on its row without changing the choice. A chosen row is shaded, with a bar on its left edge and a bold label, whether the view has focus or not; the keyboard focus is only the focus ring. What is chosen replaces the Log's branch filter with exactly those branches (`gongjubao.filterByBranch`), as full refs like the Log's branch picker: `refs/heads/<name>`, `refs/remotes/origin/<name>`, and a server row by its remote-tracking ref once fetched. A server branch never fetched sets nothing. Unchoosing every branch clears the branch filter.

**Row actions** are the commands the branches popup and the Log's ref chips run, in the row's repository, grouped switch, sync, apply, compare, edit: Checkout, Open Worktree, New Branch From…, Checkout and Rebase onto Current, Pull (the current branch), Push (the current branch, or the right-clicked local branch: that branch), Update, Fetch, Rebase Current onto Selected, Merge into Current, Compare with Current, Show Diff with Working Tree (on an origin row this is *Diff to local*: origin/X against the working tree), Rename…, Delete, Delete on Remote…. New ones:

| Action | Access | git |
|---|---|---|
| Copy Branch Name(s) | Row menu; `Ctrl+C` in the view | none (one name per line) |
| Copy Branch Name | A repository's menu in the Repositories view (its checked-out branch); a branch chip's menu in the Log, `origin/main` as the chip shows it | none |
| Rename… | Row menu on a local branch; `F2` in the view | `git branch -m` (the popup's Rename) |
| Fetch This Branch | Row menu on a Remote row | `git fetch --end-of-options <remote> +refs/heads/X:refs/remotes/<remote>/X` |
| Fetch and Checkout | Row menu on a Remote row | that fetch, then Checkout of `<remote>/X` |
| Compare Selected Branches | Row menu with two or three rows selected | two: the two-commit comparison; three: the three-pane view of a file that differs between them (left, base, right in selection order) |
| Fetch, Search Branches | View title bar | `git fetch`; none (a picker over every branch shown, a Remote section only once asked; the pick is revealed and selected, so the Log filters to it) |
| Refresh Branches, Ask the Server Again, New Branch…, Group by Prefix | View title bar, under `…` | `git for-each-ref`; `git ls-remote` for every remote of the repositories shown; the New Branch dialog; none |

**On a selection.** A command invoked on a row inside a multi-selection acts on the whole selection where that makes sense: Copy Branch Name(s), Compare Selected Branches, Fetch This Branch (one `git fetch` per remote with every selected branch's refspec) and Update (each selected branch in turn). Delete and Delete on Remote… act on every selected row of their kind (local branches, remote branches) and ask once: one modal lists the branches, each `<name> at <full tip hash>` and an unmerged local branch marked `— not merged: N commits no other branch has` with those commits below it, ten named (the button is then **Delete Anyway**), and after the deletes one notification `Deleted N branches: a (at <sha>), …` offers **Restore All**, which puts every one back at its SHA. Delete Tracked Branch is not offered for several. Delete on Remote's modal lists each `remote/branch` with the local branches it leaves tracking a branch that is gone; a branch that is its remote's default is refused by name and left out. A selection spanning repositories asks once per repository. The single-row commands (Checkout, Open Worktree, New Branch From…, Checkout and Rebase, Fetch and Checkout, Rebase onto, Merge into Current, Compare with Current, Show Diff with Working Tree, Rename…) are not offered with several selected. A row outside the selection acts on itself alone.

```mermaid
flowchart LR
  A["Select in Repositories"] --> B["Branches lists that repository"]
  B --> C["Local / origin / Remote"]
  C -->|"open Remote"| D["git ls-remote --heads"]
  D --> E["same / moved / not fetched / deleted"]
  C -->|"select rows"| F["Log filter = the selection"]
  C -->|"right-click"| G["popup and chip commands"]
```

### All roots at once

With `gongjubao.branchOperationsOnAllRoots` on (default off) and more than one repository open, **Checkout**, **New Branch**, **Merge into Current** and **Rebase Current onto Selected** from the branches popup and the ref chips act on every repository. When the repositories are on different branches a modal `Branches have diverged…` lists each one's branch and offers **Act on Every Root Anyway**; dismissing it acts on none, never a subset. A merge or rebase across repositories runs one at a time and stops at the first that stops (a conflict, a refusal, a cancel), then says which were not started. A hash or tag checked out from the Log stays in its own repository. Aborting a rebase that stopped after others succeeded offers to roll those back (see Rebase in the merge section).

### Workflow

```mermaid
flowchart TD
  A["Branches popup"] --> B["Pick a branch row"]
  B --> C["Branch actions list for that branch"]
  C --> D{"Action enabled?"}
  D -->|"no"| E["Warning showing the reason"]
  D -->|"yes"| F["Run the action"]
  F --> G["Checkout"]
  F --> H["New branch"]
  F --> I["Delete"]
  F --> J["Merge, rebase, pull, push, rename"]
```

```mermaid
flowchart TD
  A["Checkout a ref"] --> B{"Held by another worktree?"}
  B -->|"yes"| C["Open that worktree or cancel"]
  B -->|"no"| D{"Remote branch?"}
  D -->|"no local copy"| E["Create local branch tracking remote"]
  D -->|"local differs"| F["Check out existing or Reset to Remote"]
  D -->|"not a remote ref"| G{"Tag or hash?"}
  G -->|"yes"| H["Detached HEAD warning"]
  G -->|"no"| I["git checkout"]
  E --> I
  F --> I
  H --> I
  I --> J{"Local changes in the way?"}
  J -->|"no"| K["Done"]
  J -->|"yes"| L["Smart, Force or cancel"]
  L -->|"smart"| M["Stash, checkout, pop stash"]
  L -->|"force"| N["Confirm, backup stash, then checkout"]
  M --> O{"Pop conflicts?"}
  O -->|"yes"| P["Warning names the stash entry"]
```

```mermaid
flowchart TD
  A["Delete branch"] --> B["Read SHA, upstream, unmerged status"]
  B --> C{"Unmerged commits?"}
  C -->|"yes"| D["Modal: View Commits or Delete Anyway"]
  C -->|"no"| E["git branch -d"]
  D -->|"Delete Anyway"| F["git branch -D"]
  D -->|"View Commits or cancel"| G["Stop"]
  E --> H["Notification: Restore"]
  F --> H
  H -->|"Restore"| I["Recreate branch at saved SHA"]
  H -->|"Delete Tracked Branch"| J["Second confirmation, git push --delete"]
```

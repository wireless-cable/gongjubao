## Editor integration

**Requirements:** REQ-EDT-001, REQ-EDT-002, REQ-EDT-003, REQ-EDT-004, REQ-EDT-005, REQ-EDT-006, REQ-EDT-007, REQ-EDT-010, REQ-EDT-011, REQ-EDT-012, REQ-EDT-013, REQ-EDT-020, REQ-EDT-021, REQ-EDT-022, REQ-EDT-030, REQ-EDT-031, REQ-EDT-032, REQ-EDT-040, REQ-EDT-041, REQ-EDT-050, REQ-EDT-051, REQ-EDT-055, REQ-EDT-056, REQ-EDT-057, REQ-EDT-058, REQ-EDT-052, REQ-EDT-053, REQ-EDT-054, REQ-EDT-060

**Tests:** IT-EDT-011, UT-EDT-002, UT-EDT-003, UT-EDT-004, IT-EDT-003, IT-EDT-006, IT-EDT-007, UT-EDT-007, UT-EDT-010, UT-EDT-011, UT-EDT-012, UT-EDT-020, UT-EDT-021, UT-EDT-022, UT-EDT-030, IT-EDT-030, UT-EDT-031, IT-EDT-031, IT-EDT-032, UT-EDT-032, UT-EDT-040, IT-EDT-040, E2E-EDT-040, UT-EDT-041, IT-EDT-041, UT-EDT-050, UT-EDT-055, UT-EDT-056, UT-EDT-057, UT-EDT-058, IT-EDT-058, UT-EDT-051, IT-EDT-052, UT-EDT-053, IT-EDT-053, UT-EDT-054, IT-EDT-054, IT-EDT-013, UT-EDT-060, IT-EDT-060

What GongJuBao puts into the editor itself and the places around it: the change markers in the gutter and the actions on one change, the status-bar items, file badges in the Explorer, the ignore actions, the **Git** submenus on the editor and on the Explorer, and the links that open a file on its remote host. Everything here is about one file or one change at a time. Whole-file commit, rollback and history live in their own areas.

### Gutter change markers

The gutter marks added, modified and deleted lines through VS Code's own quick-diff mechanism (`src/gutter/quick-diff.ts`). GongJuBao only tells VS Code what to compare against, and VS Code draws and themes the markers.

- **Compared against the index, not HEAD.** The gutter shows what is not yet staged. A change you have staged loses its marker.
- **Only where VS Code's Git draws none**. VS Code's built-in Git already marks the gutter against the index, so while it runs GongJuBao registers nothing. Its own source is created only when `git.enabled` is off (the setting is the only signal: asking whether `vscode.git` is installed is what REQ-ARC-003 forbids, so with that extension disabled and the setting on there are no markers), and it then appears in Source Control's Repositories as *GongJuBao gutter markers*: the stable API reaches a quick-diff provider only through a source control, which VS Code lists. Turning `git.enabled` back on removes it.
- **Two known limits of that rule** (REQ-EDT-001). With the built-in Git extension disabled but `git.enabled` on, the gutter has no markers from GongJuBao. With the built-in Git on, the inline change widget shows the built-in Git's *Stage* and *Revert*, so the rollback of a staged change (REQ-EDT-006/007) is not offered there; it stays in the Git submenu, the line numbers' menu and the Command Palette.
- That source creates no resource groups and no commit box, so it does not duplicate the Changes view.
- Nested repositories: the file is resolved to the innermost repository containing it.
- A hollow marker for staged changes (REQ-EDT-005) is not built. IT-EDT-001 covers which provider marks the gutter and what it compares against; no automated test reads the drawn markers themselves.

### Actions on one change

Four actions act on a single hunk and nothing else. Reach them from the Git submenu of the editor context menu, from the context menu of the line numbers, or from the Command Palette.

| Action | What it does |
|---|---|
| **Stage This Change** | Stages the change under the caret, or exactly the change the inline widget is on. `Ctrl+Alt+A` in the editor. |
| **Rollback This Change** | Reverts the change(s) under the caret or selection after a modal confirmation that names the lines and the file ("Roll back lines 12–15 in a.txt?", a replaced line named by its new number; "the 2 removed lines after line 11", or "the removed first line", only for a deletion), and refused while the editor has unsaved changes (its line numbers are the buffer's, git's are the file's): each run of consecutive changed lines the caret or selection touches, not the whole git hunk, so a neighbouring edit git merged into the same hunk stays. `Ctrl+Alt+Z` in the editor. |
| **Show Diff for This Change** | Opens the index-versus-working-file diff for the file. It opens the whole file's diff, not only the hunk. |
| **Copy Previous Content** | Copies the hunk's context and removed lines (what the hunk replaced) to the clipboard and says "Previous content copied" in the status bar for 3 seconds. |

- **Staged changes are reachable.** Rollback and Copy Previous Content first look at the unstaged diff, then fall back to `git diff HEAD`. A staged change is rolled back out of the index and the working tree in one act (`git apply --reverse --index`), and the confirmation says so: "It is staged, so this removes it from the index and reverts the file in one act."
- **Rollback is never silent.** It is a modal. If you cancel, nothing changes. A selection or caret that covers no change answers "The selection covers no change." and does nothing.
- **Inline change widget.** Clicking a marker opens VS Code's inline widget, which carries **Stage This Change** and **Rollback This Change** (contributed on `scm/change/title`, and only on GongJuBao's own markers). The widget passes the exact line range of its change, so only those lines are staged, even when git merges neighbouring edits into one hunk. An out-of-range widget index does nothing rather than acting on a different change.
- **Files with a filter.** Stage, Unstage and Rollback This Change, and Stage Selected Lines, refuse a file that has a `filter` in `.gitattributes`; Apply This Hunk, Revert This Hunk and the actions on the selected lines of a commit do too, and a change whose text is not UTF-8. A message says why. Act on the whole file.
- **Selection staging.** **Stage Selected Lines** (`Ctrl+Alt+Shift+A` in the editor) stages only the selected lines. It is described in the commit area; it is in the same menus.

### Moving between changes

**Next Change** (`Ctrl+Alt+Shift+Down`) and **Previous Change** (`Ctrl+Alt+Shift+Up`) move the caret to the start of the next or previous unstaged hunk and reveal it. Both wrap around at the ends, so stepping never seems to stall. With no unstaged changes the message is "No unstaged changes in this file." The caret lands on the first line of the hunk, which includes three lines of context before the edit.

```mermaid
flowchart TD
  A["Caret in a changed file"] --> B["Gutter compares file with the index"]
  B --> C{"Which action"}
  C -->|"Next or Previous Change"| D["Caret jumps to the next hunk, wrapping at the end"]
  C -->|"Stage This Change"| E["git apply --cached for that hunk only"]
  C -->|"Copy Previous Content"| F["Replaced text goes to the clipboard"]
  C -->|"Rollback This Change"| G{"Unstaged diff has the hunk"}
  G -->|"yes"| H["Modal confirmation"]
  G -->|"no, try git diff HEAD"| I{"Staged hunk found"}
  I -->|"no"| J["The selection covers no change"]
  I -->|"yes"| K["Modal confirmation says it also unstages"]
  H -->|"Rollback"| L["git apply --reverse"]
  K -->|"Rollback"| M["git apply --reverse --index"]
  H -->|"cancel"| N["Nothing changed"]
  K -->|"cancel"| N
```

### Status bar

Two items, on the left, both following the active file's repository (or the only repository when there is one; with several repositories and no active file they use the first one).

| Item | Shows | Click |
|---|---|---|
| Branch | `$(git-branch) main`, with `↓behind ↑ahead` when an upstream exists and the counts are not both zero. In detached HEAD: `$(git-commit) a1b2c3d (detached)`. An unborn branch shows its name. | Opens **Branches…** |
| Operation | Appears only while a merge, rebase, cherry-pick, revert or bisect is in progress, with a warning background: `Rebasing — 1 conflicted file`. Hidden otherwise. | Opens **Show Actions for Operation in Progress** |

- **Branch tooltip:** repository label, then `Tracking <upstream>` with "N incoming commits" and "N outgoing commits" (zero is shown as zero, plural), or "No upstream branch — tracking is unknown.", or the detached-HEAD warning. The last line is "Last fetch: never this session" or a relative time such as "5 minutes ago". It starts at "never this session" and follows every successful fetch of any repository, manual or automatic: the fetcher fires `onDidFetch` after each repository whose `git fetch` exits 0, and `extension.ts` calls `StatusBar.noteFetch()` on it. A failed or cancelled fetch leaves the time as it was. The time is session-wide, not per repository.
- **Operation tooltip:** "<repo> is mid-<operation>." and "Available: Continue Rebase · Skip Commit · Abort Rebase" (the list depends on the state; a state with no actions says "No continue or abort action applies.").
- **Show Actions for Operation in Progress** lists the continue, skip and abort actions for the first repository that is mid-operation, runs the one you pick, then rescans. With no operation in progress it says "No operation is in progress."
- Work nobody started shows no progress: the automatic fetch, and the refreshes the repository watchers run, show nothing; a failed automatic fetch is logged in the output channel. Other background work shows in the status bar through VS Code's own window progress: the commit index, blame and History loads. Work the user started and can cancel (fetch, push, update, rewrite, merge, rebase, cherry-pick) shows cancellable notification progress.

### Explorer file badges

A file decoration provider (shared with the changes tree) puts the same badge and colour vocabulary on files in the Explorer and on editor tabs. A modified and an untracked file have different badges and colours. Directories that contain changes show a propagated indicator (set in the provider; no test checks it, see UT-EDT-021). Ignored files get the "ignored" colour and a distinct badge and do not propagate to their parents, and they are never shown as untracked.

### Ignore a file

**Add to.gitignore…** and **Add to.git/info/exclude…** write one anchored pattern for each selected file. The first goes in the committed `.gitignore` at the repository root; the second in the checkout-private `.git/info/exclude`. For one file outside the root folder, Add to.gitignore… first asks which `.gitignore` takes it (REQ-EDT-060): each existing one from the file's folder up to the root, nearest first, then a new one at the root and in the file's folder where none exists (marked *new*); the pattern is then shown as before, relative to the chosen file's folder (`a/b/x.log` into `a/.gitignore` is `/b/x.log`). A file at the root, and a selection of several files, go to the root `.gitignore` without asking.

- **Reach it:** the Git submenu of the editor context menu (only while the active file is untracked), the Git submenu of the Explorer context menu (always offered), right-click in the Changes view, or the Command Palette (acts on the active editor).
- **Pattern:** anchored to the repository root with a leading `/` (`/build/out.log`), a trailing `/` for directories, with `\ * ? [ ]` and a trailing space escaped so git reads the name literally.
- **You see the line first.** For one file an input box shows the exact pattern, editable, naming the target file and who will see it ("committed, so everyone who clones this repository gets it" or "private to this checkout, and never committed"). An empty pattern is refused. For several files a modal lists all patterns and asks "Add N patterns to .gitignore?". Cancelling writes nothing.
- **A name with a line break is refused.** An ignore file has no way to write one, and the rest of the name would be a rule of its own, for example `!.env`. A message names the file with the break as `\n`; the other files of the selection are added.
- **Tracked files are refused.** Git ignores the ignore files for tracked paths, so the action shows a modal explaining this and giving the fix: "`git rm --cached <path>`". In the editor menu the entries are hidden for tracked files. In the Explorer they are offered and refuse at the point of use, because Explorer menus cannot ask a path's git status.
- **Selection can span repositories:** each repository's patterns go to that repository's own file; files outside any tracked repository are reported and skipped.
- After writing, the ignore file opens at the new line. A pattern already present is not added again ("Already in .gitignore."). Line endings follow the file (CRLF stays CRLF). The status is rescanned so badges update.
- Refused in an untrusted workspace, because it writes without going through git.

```mermaid
flowchart TD
  A["Add to .gitignore or .git/info/exclude"] --> B["Collect selection, or active editor"]
  B --> C{"Tracked by git"}
  C -->|"yes"| D["Modal: git rm --cached explanation"]
  C -->|"no"| E["Derive anchored pattern"]
  D --> F{"Any untracked files left"}
  F -->|"no"| Z["Stop"]
  F -->|"yes"| E
  E --> G{"One pattern or several"}
  G -->|"one"| H["Input box with editable pattern"]
  G -->|"several"| I["Modal listing all patterns"]
  H -->|"cancel"| Z
  I -->|"cancel"| Z
  H --> J["Append to the ignore file, skipping duplicates"]
  I --> J
  J --> K["Open the file at the new line and rescan"]
```

### Git submenus

**Editor context menu.** One **Git** submenu on the editor (shown when a repository exists). Groups, in order:

| Group | Entries |
|---|---|
| History | Show History; Show History for Selection (when text is selected) |
| Compare | Show Diff; Compare with Branch or Tag…; Compare with Revision; Compare with Clipboard (selection) |
| Change | Stage This Change; Stage Selected Lines (selection); Rollback This Change; Show Diff for This Change; Copy Previous Content; Apply This Hunk / Revert This Hunk (only in an GongJuBao diff, direction decides which) |
| Revert | Rollback |
| Ignore | Add to .gitignore…; Add to .git/info/exclude… (untracked file only) |
| Remote | Open on Remote; Copy Link to Remote |

**Line-number gutter menu.** Right-click a line number: GongJuBao: Blame / GongJuBao: Hide Blame and the two copy actions (when annotations are shown), then the change actions (Rollback This Change, Show Diff for This Change, Copy Previous Content, Stage This Change, Stage Selected Lines). It does not offer Show History for Selection.

**Explorer context menu.** A separate **Git** submenu (not the editor's, which holds actions the Explorer cannot run). It has 22 entries in 9 groups:

| Group | Entries |
|---|---|
| File | Stage |
| Inspect | Blame, Show Diff, Compare with Revision, Compare with Branch or Tag…, Show History |
| Undo | Rollback |
| Sync | Push…, Pull…, Fetch |
| Apply | Merge…, Rebase… |
| Refs | Branches…, New Branch…, New Tag… |
| Stash | Stash Changes…, Show Git Stash |
| Remotes | Manage Remotes…, Open on Remote, Copy Link to Remote |
| Ignore | Add to .gitignore…, Add to .git/info/exclude… |

Four rows of the specification's table are absent because there is no command behind them: Commit File…, Show Current Revision, Reset HEAD… and Clone…. A missing command is omitted, not greyed out. Update Project and Fetch All Remotes are deliberately not in this menu because they are every-repository operations.

**Stage** stages the file, or each changed file in the folder, also in a repository that the filter of the Changes view leaves out. A folder does not stage its files with a conflict. A file with conflict markers asks first (REQ-CNF-036). When nothing is staged, a message gives the reason: no unstaged changes, only conflicts, or changes that are hidden from Changes.

**Repository scope.** Repository-level rows (Push, Pull, Fetch, Merge, Rebase, Branches, New Branch, New Tag, Stash Changes, Show Git Stash, Manage Remotes: eleven) act on the innermost repository containing the clicked file, never on the first repository or on all of them. A branch created from a file in a nested repository appears there and nowhere else. VS Code cannot change a submenu label after load, so the repository is named in the dialog the row opens instead.

### Open on remote

**Open on Remote** opens the current file in the browser, and **Copy Link to Remote** copies the link. Both are in the Git submenus of the editor and the Explorer, in the Changes view context menu, and in the Command Palette.

- **Permanent link:** the revision in the URL is the HEAD commit hash, not the branch name.
- **Selection:** if the target is the file open in the active editor and text is selected, the URL carries the line range; a selection in a different file is not carried over. Shapes: GitHub `blob/<sha>/<path>#L10-L20`, GitLab `-/blob/<sha>/<path>#L10-20`, Bitbucket `src/<sha>/<path>#lines-10:20`, Azure DevOps `?path=…&version=GC<sha>&line=…`.
- **Remote used:** `origin`, or the first remote when there is no `origin`. Both `https://…` and `git@host:owner/repo.git` forms are read.
- **Hosts:** recognised by hostname only: github.com, gitlab.com, bitbucket.org, dev.azure.com and `*.visualstudio.com`, plus their subdomains. A self-hosted server is named in `gongjubao.openOnRemote.hosts` (REQ-EDT-055): its URL, with any context path, mapped to its forge, one link shape each, at the commit; a remote on that hostname (https or ssh, any port) opens there, and this is checked before the public hostnames.

  | Kind | Link |
  |---|---|
  | `bitbucketServer` (Server, Data Center) | `projects/<KEY>/repos/<slug>/browse/<path>?at=<sha>#38-45,57-58,66`: the key upper-case, every selection, one line as `#66`, a `~user` repository under `users/<user>` |
  | `bitbucketCloud` | `<workspace>/<repo>/src/<sha>/<path>#lines-10:20` |
  | `github` (Enterprise Server) | `<owner>/<repo>/blob/<sha>/<path>#L10-L20` |
  | `gitlab` (self-managed) | `<group>/<repo>/-/blob/<sha>/<path>#L10-20` |
  | `azureDevOps` (Server, TFS) | `<collection>/<project>/_git/<repo>?path=/<path>&version=GC<sha>&line=10&lineEnd=20…` |
  | `gitea` (Gitea, Forgejo) | `<owner>/<repo>/src/commit/<sha>/<path>#L10-L20` |

  Every kind but Bitbucket Server links only the first selection. Any other host needs the `gongjubao.openOnRemote.template` setting, with `{revision}`, `{path}`, `{startLine}` and `{endLine}` placeholders. With no known host and no template the command shows "Open on Remote does not know the host for … Set gongjubao.openOnRemote.template to a URL template for it." and produces nothing: it never guesses a URL. The remote URL in that message is shown without its user and password. An scp-like remote (`git@host:path`) whose host is not a plain hostname (`#`, `?`, `\`, a second `@`) is not read at all.
- **No remote:** the commands are not offered. The context key `gongjubao.hasRemote` is true when any repository has a remote, and Open on Remote and Copy Link to Remote require it in the Command Palette, the editor **Git** submenu and the Explorer **Git** submenu. The key is recomputed on each repository refresh from `repository.remotes`, which is read from the `[remote "…"]` sections of `<common git dir>/config` with no git process; `.git/config` is a watched file, so `git remote add` or `remove` in a terminal changes what is offered without a reload. The **Changes** view context menu is not gated by the key. Where a command still runs without a remote (the Changes view, or another repository in a multi-root workspace has one), it says "This repository has no remote to open."
- **Limits:** in a multi-root workspace the key means "any repository has a remote", so a file in a remote-less repository is still offered the entries and gets the message after the click. In a linked worktree the remotes are read from the main repository's config but the watcher watches the worktree's own git directory, so a remote change shows on the next refresh rather than at once.
- **Only web links are opened or copied.** A URL (template output included) that is not http or https is neither opened nor copied: "The link was not opened or copied: <url> is not http or https.".
- **Escaped paths:** each path segment of an scp-like remote (`git@host:o r/x.git`) is escaped as the `https://` spelling already is, so a space, `?` or `#` stays in the path.

```mermaid
flowchart TD
  A["Open on Remote or Copy Link to Remote"] --> B["Resolve the file, then its repository"]
  B --> C{"Remote exists"}
  C -->|"no"| D["No remote to open message"]
  C -->|"yes"| E["Read origin URL, or first remote"]
  E --> F{"Known host"}
  F -->|"yes"| G["Build URL from HEAD sha, path and optional range"]
  F -->|"no"| H{"Template configured"}
  H -->|"yes"| G
  H -->|"no"| I["Warning: unknown host, set the template"]
  G --> J{"Open or Copy"}
  J -->|"Open"| K{"http or https"}
  K -->|"yes"| L["Open in browser"]
  K -->|"no"| M["Refused to open the link"]
  J -->|"Copy"| N["URL on clipboard, Link copied"]
```

### Open a commit on remote

**Open Commit on Remote** opens a commit's page in the browser, and **Copy Commit Link** copies the link (REQ-EDT-056). They are in the Log's commit menu (Open group, one commit selected), the History's row menu, the blame hover, the blame line-number menu and the Command Palette (the Log's selected commit). Every menu entry needs `gongjubao.hasRemote`.

- **Same remote, same hosts:** the remote, the host detection and `gongjubao.openOnRemote.hosts` are those of *Open on remote* above (`remoteLocation` in `src/core/history/remote-url.ts`). The repository is the commit's own: the clicked file's, else the Log's.

  | Host | Link |
  |---|---|
  | GitHub, Gitea / Forgejo, Azure DevOps | `<repository>/commit/<sha>` |
  | GitLab | `<repository>/-/commit/<sha>` |
  | Bitbucket Cloud | `<workspace>/<repo>/commits/<sha>` |
  | Bitbucket Server, Data Center | `projects/<KEY>/repos/<slug>/commits/<sha>`, a `~user` repository under `users/<user>` |

- **Unknown host:** the file template cannot name a commit page, so a second setting, `gongjubao.openOnRemote.commitTemplate`, is used, with `{revision}` (the full hash). With none, the command shows "Open on Remote does not know the host for … Set gongjubao.openOnRemote.commitTemplate to a URL template for it." and builds nothing.
- **Not on the remote yet:** when no ref under `refs/remotes/<remote>/` contains the commit (`git for-each-ref --count=1 --contains=<sha>`), a warning says "<short sha> is not on <remote> yet, so its page may not exist there." with **Open Anyway** or **Copy Anyway**; without that choice nothing is opened or copied.
- An uncommitted line in the blame line-number menu shows "This line is not committed yet" in the status bar.

```mermaid
flowchart TD
  A["Open Commit on Remote or Copy Commit Link"] --> B["The commit's repository, its remote"]
  B --> C{"Known host"}
  C -->|"yes"| E["Commit link for that host"]
  C -->|"no"| D{"Commit template set"}
  D -->|"yes"| E
  D -->|"no"| F["Warning: unknown host, set the commit template"]
  E --> G{"A ref of the remote contains it"}
  G -->|"yes"| H["Open in browser, or copy"]
  G -->|"no"| I{"Open Anyway or Copy Anyway"}
  I -->|"chosen"| H
  I -->|"dismissed"| J["Nothing happens"]
```

### Open pull request

**Open Pull Request** (REQ-EDT-057) opens the pull request a commit came from. It is on a Log commit (one selected, with a remote), on a History row, on a blamed line's line-number menu, and in the Command Palette, where it takes the blamed commit at the caret, else the Log's selection. The host comes from the same detection and `gongjubao.openOnRemote.hosts` as Open on Remote (`remoteLocation`); an unknown host gets the same warning, and a page that is not http or https is refused as Open Commit on Remote refuses it (`linkRefusal`).

1. **Offline, from git**, in this order. The commit's parents and message are read (`git log -1 --format=%P%n%B --end-of-options <sha>`; the commit is named by its full object id). (a) A merge commit's own merge form counts first. (b) Else the remote's default branch is resolved (`refs/remotes/<remote>/HEAD`, with `git rev-parse --verify --end-of-options`; `git clone` sets it, `git remote set-head <remote> --auto` sets it later; without it this step is skipped, since no branch name is assumed), and `git rev-list --ancestry-path --parents --end-of-options <sha>..<tip>` lists the commits between. From the tip the first parents are followed while they contain the commit; the last one reached is the merge that brought it, unless its first parent is the commit itself (a direct commit, a fast-forward, or the merge itself). That merge's merge form counts, and nothing else: an issue reference `Fix` in a commit merged by `#20` opens `#20`. (c) Only when no merge brought it, the commit's own squash form ("Title (#N)") or subject form counts. Only the detected host's own forms count (GitHub, Gitea, GitLab's last "See merge request" line with this project's path, Bitbucket Cloud, Bitbucket Server, Azure DevOps).
2. **The host's API**, only when a token is set for the remote's https origin and the workspace is trusted: Bitbucket Server and Data Center (`/rest/api/1.0/projects/{key}/repos/{slug}/commits/{sha}/pull-requests`, Bearer), GitLab (`/api/v4/projects/{path}/repository/commits/{sha}/merge_requests`, Bearer) and Gitea (`token`). GitHub and Bitbucket Cloud have their API on another origin, and Azure DevOps has no such GET, so those three find their pull request offline only. **Set Pull Request Token for This Host…** asks for the token in a password box and keeps it in VS Code's secret storage, keyed by the origin (the one exception to REQ-SYN-040); **Clear Pull Request Token for This Host** removes it. An http origin is refused. The request has no redirects and stops after 10 seconds; only positive integer numbers are read from the answer, and the page is built from the number. A title is shown on one line, without control characters, bidirectional marks or `$(`. A project path with an empty or dot segment, escaped or not, gets no request. Several pull requests are offered in a quick pick.
3. **Nothing found:** "No pull request was found for <sha>." with **Open Commit on Remote**.

```mermaid
flowchart TD
  A["Open Pull Request"] --> B{"Known host"}
  B -->|"no"| C["Warning: unknown host"]
  B -->|"yes"| D{"A merge commit with its own merge form"}
  D -->|"yes"| P["Open the pull request page"]
  D -->|"no"| E{"A merge brought it into the default branch"}
  E -->|"yes"| F{"Merge form in that merge's message"}
  F -->|"yes"| P
  E -->|"no"| S{"The commit's own squash or subject form"}
  S -->|"yes"| P
  F -->|"no"| G{"Token for this https origin"}
  S -->|"no"| G
  G -->|"no"| N["No pull request found, offer the commit page"]
  G -->|"yes"| H["Ask the host's API"]
  H -->|"one"| P
  H -->|"several"| Q["Quick pick"] --> P
  H -->|"none"| N
  H -->|"error"| W["Warning without the token"]
```

### A branch on its remote

**Open Branch on Remote** and **Open or Create Pull Request** (REQ-EDT-058) are on a Repositories row (its checked-out branch) and on a branch chip in the Log (a local branch, HEAD or a remote branch). A local branch stands for its upstream's branch (`git for-each-ref --format=%(upstream:remotename)%00%(upstream:remoteref) --end-of-options refs/heads/<branch>`); a remote branch chip for itself, its remote being the longest remote name it starts with. The remote's URL goes through the same host detection and `gongjubao.openOnRemote.hosts` as Open on Remote. A Repositories row offers both items only when its branch has an upstream on a known host (the row's context ends in `:linkable`, before `:shallow`); a Log chip offers them while any open repository has a remote on a known host (`gongjubao.remoteLinkable`, read from each repository's `config` with its remotes, `url.<base>.insteadOf` not applied), and a chip whose branch has no upstream says *"<branch> has no upstream branch, so it has no page on a remote."* and opens nothing.

- **Open Branch on Remote** opens the branch's page: GitHub `tree/<branch>`, GitLab `-/tree/<branch>`, Bitbucket Cloud `branch/<branch>`, Bitbucket Server `browse?at=refs/heads/<branch>`, Azure DevOps `?version=GB<branch>`, Gitea `src/branch/<branch>`.
- **Open or Create Pull Request** looks for the branch's pull request as Open Pull Request does for a commit, for the remote's tip of the branch (`refs/remotes/<remote>/<branch>`): offline from the merge that brought it into the default branch, then, with a token, from the host's API (Bitbucket Server, GitLab, Gitea). Found: that pull request opens. Not found, or the tip was never fetched: the page that creates one opens, against the default branch where the host needs it (`git symbolic-ref -q --short refs/remotes/<remote>/HEAD`): GitHub `compare/<base>...<branch>?expand=1`, GitLab `-/merge_requests/new?merge_request[source_branch]=<branch>`, Bitbucket Cloud `pull-requests/new?source=<branch>`, Bitbucket Server `pull-requests?create&sourceBranch=refs/heads/<branch>`, Azure DevOps `pullrequestcreate?sourceRef=<branch>`, Gitea `compare/<base>...<branch>`. An open pull request on GitHub, Bitbucket Cloud or Azure DevOps, or on any host without a token, is not found here; those hosts' create pages show the existing one (unverified against a live server). All link shapes are each host's own, unverified against a live server.

```mermaid
flowchart TD
  A["Open or Create Pull Request"] --> B{"Upstream on a known host"}
  B -->|"no"| X["Say why, open nothing"]
  B -->|"yes"| C{"Remote tip fetched"}
  C -->|"no"| N["Open the create page"]
  C -->|"yes"| D{"Found offline, or by the host's API with a token"}
  D -->|"yes"| P["Open the pull request"]
  D -->|"no"| N
```

# Git for VS Code — Requirements Specification: 29. Usability requirements

Section 29 of [REQUIREMENTS.md](../../REQUIREMENTS.md), moved here whole. Numbers and requirement IDs are as they were; a link to another section goes back to REQUIREMENTS.md. Renumber with `gawk -v first=29 -f tools/renumber.awk docs/requirements/field-batches.md`.

## 29. Usability requirements

Each part below holds the requirements written from reports of use, with what each report turned out to be.

### 29.1 Comparison entry points, history selection, and the diff window

**Scheduled into P5, not after it.** [REQ-DEL-006](../../REQUIREMENTS.md#281-rules) forbids pulling later-phase work
forward, and the first draft of this section put these four packages in a new P6 — which made
fixing one of them a violation the moment it was asked for. The phase assignment was the
mistake, not the request: field remediation joins the phase that is current, which is what
happened after v0.1.0 when `WP-1.9` and `WP-1.10` were added to P1 rather than queued behind
it. None of these packages depends on anything in P5, so nothing about the dependency ordering
REQ-DEL-006 exists to protect is weakened by placing them there.

Reported against v0.2.0 in one session. Every root cause below was traced in the code before
the requirement was written, and the diagnosis is recorded with it — a requirement whose
cause is already known is a requirement whose fix can be checked.

#### 29.1.1 Comparison commands that do nothing

> **REQ-DIF-040 (MUST)** — A comparison invoked from the log compares *that* commit
> **Observed (v0.2.0):** *"in git log, right clicking a file and selecting diff to local,
> does nothing"* and *"right klicking on a git log and compare with local does nothing"*.
> **Cause (traced):** `gongjubao.compareWithLocal` and its neighbours call
> `compareAgainst(node, HEAD)`, which resolves its target through `activeFile` — a changes-view
> tree node, or failing that the **active text editor**. A commit hash and a path from the log
> match neither, so the command returns having done nothing. It also compares `HEAD` against
> the working tree, which is not what "compare this commit with local" means. This is the same
> defect class as WP-3.7's `showDiff`: a command whose contract is one thing, reused where a
> different thing was meant.
> **Requirement:** Comparison commands invoked from the log or the history view MUST compare
> the **selected commit's** version of the file against the requested side, not HEAD's, and
> MUST resolve their target from the invoking surface rather than from the active editor.
> **Acceptance:** Right-clicking a file under a commit five commits back and choosing Compare
> with Local opens a diff whose left side is that commit's content, not HEAD's.
> **Tests:** `UT-DIF-040`, `IT-DIF-040`

> **REQ-DIF-041 (MUST)** — A command that cannot act says so
> **Observed (v0.2.0):** three separate commands reported as *"does nothing"*.
> **Cause (traced):** each is written `if (!target) return;` — a silent return on the path
> where the target could not be resolved.
> **Requirement:** A command that cannot determine what to act on MUST say what it needed and
> could not find. Silently returning is not an acceptable outcome for any user-invoked command.
> **Rationale:** a command that fails visibly is a bug report; a command that does nothing is a
> user who concludes the extension is broken and stops using the feature.
> **Acceptance:** Invoking any comparison command with nothing selected produces a message
> naming what it wanted.
> **Tests:** `UT-DIF-041`

#### 29.1.2 History

> **REQ-HIS-025 (MUST)** — History for a file that is no longer there
> **Observed (v0.2.0):** *"show history in the same window fails with 'the file is not in a
> repository the window knows about'. I expect to see the file's history, even if it doesn't
> exist locally anymore."*
> **Cause (traced):** `RepositoryManager.locate` returns `undefined` for any URI whose scheme
> is not `file`, and for any path its resolver does not own — which includes a deleted file and
> every revision URI this extension itself produces.
> **Cause, corrected while building it — half of the above is wrong.** `locate`
> resolves through `PathResolver`, which matches by **path prefix** and never asks the disk, so
> a *deleted* file was already resolvable: a test driving that case passes with and without the
> fix, which is what its control showed. The clause that genuinely could not work is the second
> one — a scheme that is not `file`, which is every `gongjubao-rev:` URI this extension
> mints, so browsing a repository at a revision and asking a file there for its history was the
> half that failed. `IT-HIS-025` drives that, and its control turns it red.
> **Requirement:** Show History MUST work for a path that no longer exists in the working tree,
> and for a path addressed by one of this extension's own revision URIs. Resolution MUST be by
> repository root and path, not by the file's presence on disk.
> **Acceptance:** Deleting a tracked file and asking for its history lists the commits that
> touched it, including the deletion.
> **Tests:** `UT-HIS-025`, `IT-HIS-025`

> **REQ-HIS-026 (MUST)** — Selecting a revision shows that revision's diff
> **Observed (v0.2.0):** *"selecting one history should open the diff of that commit for that
> file (currently it just throws an error message)"*.
> **Cause (traced):** the tree item's `command` is `showFileAtRevision`, which opens the file's
> *content* at that revision rather than its diff — and it resolves the repository as
> `manager.all[0]`, so in a multi-root workspace it asks the wrong repository for the blob and
> fails.
> The two above are real and neither explains the thrown error in a *single-root* workspace,
> which is where it was reported. `RevisionFileSystem.uriFor` encoded the repository root as
> **base64url in the URI authority**, and an authority is case-insensitive: VS Code lower-cases
> it on parse, so the value came back folded and decoded to noise. `parse` then found a root
> `known()` had never heard of and threw `FileNotFound`, which the workbench showed as
> *"Unable to resolve nonexistent file"*. Reproduced and then fixed by encoding the root as
> **hex**, whose alphabet is already lower-case and so survives the folding. Every URI this
> extension minted for a revision was affected, which includes
> [REQ-HIS-020](../../REQUIREMENTS.md#93-browsing-a-repository-at-a-revision)'s browse-at-revision folder — not
> only the history row this was reported through.
> **Requirement:** Activating a revision in the History view MUST open the diff of that commit
> for that file — the commit against its parent. The file's content at that revision MUST remain
> available as a separate action.
> **Superseded in part, 2026-09-08, by [REQ-HIS-032](#2933-history-as-an-accordion).** *Where*
> that diff appears is no longer this requirement's to say: REQ-HIS-032 requires it to expand
> **inline beneath the row** rather than open as an editor. The second clause stands unchanged —
> the file's content at a revision remains a separate action — and so does the cause note above,
> which is why the row threw.
> **Acceptance:** Activating a revision row for a file opens that commit's diff for that
> file, against its parent, in a single-root and in a multi-root workspace; the file's
> content at that revision is still available as a separate action.
> **Tests:** `IT-HIS-026`, `UT-HIS-026`

> **REQ-HIS-027 (MUST)** — Two revisions compare against each other
> **Observed (v0.2.0):** *"when in the history view, I want to select 2 history states and
> make a diff between them"*.
> **Cause (traced):** the History view is created without `canSelectMany`, so a second entry
> cannot be selected at all.
> **Requirement:** The History view MUST support selecting two revisions and comparing them,
> matching the log's Compare Versions.
> **Acceptance:** Selecting the first and fifth entries and choosing Compare Versions diffs the
> file between those two commits.
> **Tests:** `IT-HIS-027`

> **REQ-HIS-028 (MUST)** — A command acts on the repository it was invoked from
> **Cause (traced):** `showFileAtRevision` and `showRepositoryAtRevision` both begin
> `const repository = manager.all[0]`, which is correct only in a single-repository workspace.
> **Requirement:** No command may assume the first repository. The repository MUST come from the
> surface the command was invoked from.
> **Acceptance:** In a two-repository workspace, a command invoked on the second repository's
> commit acts on the second repository.
> **Tests:** `UT-HIS-028`, `IT-HIS-028`

> **REQ-HIS-029 (SHOULD)** — Leaving a browsed revision
> **Observed (v0.2.0):** *"what does 'show repository at revision' do? what should it do?"*
> **Answer, for the record:** it adds a read-only virtual workspace folder rooted at that
> commit's tree, so the repository can be browsed in the Explorer as it was then
> ([REQ-HIS-020](../../REQUIREMENTS.md#93-browsing-a-repository-at-a-revision)). The question is itself the finding:
> the folder appears with no explanation and no way back.
> **Requirement:** The folder of a commit opened in its own window MUST name the commit, and the
> Worktrees view MUST be able to delete it.
> **Tests:** `IT-HIS-029`

#### 29.1.3 The log's details pane

> **REQ-LOG-111 (MUST)** — Closing the details pane returns its space
> **Observed (v0.2.0):** *"unselecting a previously selected commit removes the details,
> good, but it doesn't remove the space taken by the details window and the log is still
> squished with a big empty black space now on the right side."*
> **Cause (traced):** `body[data-details='closed'] #scroller { right: 0 }` and
> `body[data-preview='right'] #scroller { right: 40% }` have **identical specificity**, and the
> preview rule is declared later, so it wins. The pane hides — that rule is uncontested — and
> the scroller keeps its 40% margin. WP-3.7 fixed the pane and not the gap it left.
> **Requirement:** Closing the details pane MUST return its space to the log, in every preview
> placement.
> **Acceptance:** With the preview on the right, deselecting the commit leaves no reserved
> width; the same holds for the bottom placement.
> **Tests:** `UT-LOG-111`

#### 29.1.4 Reviewing a change as a whole

> **REQ-DIF-042 (MUST)** — Multi-file comparisons list their files in the Changes view
> **Observed (v0.2.0):** *"when diffing multiple files, like diffing with local of a commit
> or diffing commits or branches, I want […] a diff window to be opened, with the files
> affected in an explorer in that window, so when i click on them, I see the difference."*
> **Owner note, superseding the review window:** Compare with Local from the Log
> opened the multi-file editor, every file stacked in the old-style diff. Wanted instead: the
> files in the Changes pane, and one file open in the side-by-side diff.
> REQ-DIF-114 moves the list from a section of the Changes view to
> a root of its own in the Compare view, labelled with both sides, stacked and listed again on every refresh, with
> its close action on the root; the first file still opens, a single file still opens alone, and the Changes view's
> section goes.
> **Requirement:** Every comparison that affects more than one file (Compare with Local or
> Compare Before with Local on a commit, Compare Versions on two commits, Compare with Branch or
> Revision from a ref) MUST list its files as a section at the top of the Changes view, labelled
> with the command and both sides, as the same folder tree the other sections use, with each
> file's status. It MUST open the first file in the diff viewer (REQ-DIF-070), and a click on a
> row MUST show that file in the same tab, asking first when the working-tree column has unsaved
> edits (REQ-DIF-072). Its rows MUST NOT carry a checkbox and MUST NOT be staged, unstaged or
> rolled back. The section MUST have a close action, and the next multi-file comparison
> replaces it. A comparison affecting one file opens that diff with no list. The History
> section follows the file the comparison shows (REQ-HIS-022). It does not open the multi-file
> editor; REQ-DIF-005's `vscode.changes` remains for Update Project's View Commits.
> **Acceptance:** Comparing a commit that touched four files with local lists four files in the
> Changes view and opens one diff tab, and no multi-file editor; clicking another row shows that
> file in the tab.
> **Tests:** `IT-DIF-042`

> **REQ-DIF-043 (SHOULD)** — Applying part of a reviewed change
> **Observed (v0.2.0):** *"I want to be able to cherry pick the changes done in that file if
> I want to by using a right klick"*.
> **Requirement:** From a diff opened for review, the user SHOULD be able to apply or revert an
> individual hunk into the working tree, from the context menu, without applying the rest.
> **Rationale:** this is what the reference implementation's diff gutter arrows do, and it is the difference between
> reading a change and taking part of it.
> **Constraint:** the working-tree side is the only side that may be written. A hunk applied
> from a historical diff MUST land as an unstaged working-tree change, never as a commit.
> **Acceptance:** Applying one hunk of a three-hunk file leaves the other two unapplied. With
> the caret in the diff's left pane, in a file whose sides number differently, the hunk
> containing that left-hand line is the one applied.
> **Tests:** `UT-DIF-043`, `IT-DIF-043`

### 29.2 Views that reload, title bars that are words, and where the panels live

**Scheduled into P5, for the reason [§29.1](#291-comparison-entry-points-history-selection-and-the-diff-window)
gives.** Field remediation joins the phase that is current; none of these packages depends on
anything in P5.

Reported against v0.2.0 in one session, and every cause below was traced in the code before
its requirement was written. Two of them turned out to be **one** cause with four symptoms,
which is why they are one package and not four.

#### 29.2.1 Views that reload when nothing has changed

> **REQ-GIT-037 (MUST)** — A change notification means something changed
> **Observed (v0.2.0):** *"I see 'Repositories' and 'Worktrees' window (re-)loading all the
> time, by a visual indicator"*, and *"commit window also seems to continously reloading"*.
> **Cause (traced):** `RepositoryManager` ends every refresh cycle with
> `this.changed.fire(this.all)` — twice, once in `rescan` and once in the debounced state
> refresher — and **neither compares the new state with the old**. The manager watches the
> whole workspace (`**`) plus the git directory, so any save anywhere schedules a refresh, the
> refresh always fires, and every subscriber repaints. `RepositoriesView`, `WorktreesView` and
> `ChangesView` each subscribe and each re-render unconditionally; that is one cause and four
> visible symptoms, the fourth being the log, which refreshes on the same event while visible.
> **Requirement:** The repository change event MUST be emitted only when the observable state
> of at least one repository differs from the state last published, compared by value. A
> refresh cycle that produces state equal to the previous state MUST emit nothing.
> **Acceptance:** With the workspace idle, saving a file whose git status is unchanged — an
> already-modified file edited again and saved to identical content — produces no event and no
> view repaints. Changing a file's status, HEAD, or the repository set does produce one.
> **Note:** this is about *notification*, not about polling. The refresh itself may still run;
> what may not happen is telling four views that nothing happened.
> **Tests:** `UT-GIT-037`, `IT-GIT-037`

> **REQ-TW-014 (MUST)** — A view re-queries git only when its answer could have changed
> **Observed (v0.2.0):** the same report. Worktrees is the worst case and needs its own rule.
> **Cause (traced):** `WorktreesView`'s constructor subscribes to `repositories.onDidChange`
> and its handler runs `git worktree list` and fires `onDidChangeTreeData` **every time** —
> so a save in the working tree spawns a git process for a list that cannot have changed.
> [REQ-GIT-037](#2921-views-that-reload-when-nothing-has-changed) alone would not fix this: a
> genuine status change is still no reason to re-enumerate worktrees.
> **Requirement:** A view whose contents come from a git query MUST NOT re-run that query on a
> repository change event that cannot affect its answer. The worktree list MUST be re-read only
> on worktree creation, removal, prune or lock, on movement of a worktree's HEAD, on the
> repository set changing, and on explicit refresh.
> **Acceptance:** With the Worktrees view open, saving a file spawns no `git worktree` process;
> `git worktree add` in a terminal makes the new worktree appear.
> **Tests:** `UT-TW-014`, `IT-TW-014`

#### 29.2.2 Title bars that are words rather than buttons

> **REQ-TW-015 (MUST)** — Every title-bar action is an icon with a tooltip
> **Observed (v0.2.0):** *"Worktree window needs real Icon-buttons with tooltips and not big
> words"*, *"Repositories Window needs real Icon-buttons with tooltips not big words. it's
> currently not readable"*, and *"The commit window needs buttons with tooltips like the
> others"*.
> **Cause (traced):** of the 42 commands contributed to these three views' menus, **40 declare
> no `icon`**. VS Code renders a `navigation`-group action with no icon as its title text, so
> the title bars fill with words and overflow. The two that do have icons are the two that look
> right.
> **Requirement:** Every command contributed to a view title bar's `navigation` group MUST
> declare an `icon`, and its `title` MUST be the text a user reads on hover. Actions that are
> not primary MUST be placed in a non-`navigation` group so they fall into the overflow menu
> rather than competing for the title bar's width.
> **Acceptance:** The Repositories, Worktrees and Commit title bars render icons only, with no
> word visible, and every icon has a hover tooltip naming its action.
> **Constraint:** the icon must be a codicon reference, so it inherits the theme
> ([REQ-A11Y-010](../../REQUIREMENTS.md#212-theming)) rather than shipping a bitmap per theme.
> **Tests:** `UT-TW-015`, (planned) `E2E-TW-015`

#### 29.2.3 The repository row

> **REQ-TW-016 (MUST)** — Repository actions are reachable from the repository
> **Observed (v0.2.0):** *"right klicking on a repository in the Repositories window shall
> give me a menu with repository actions, such as pull, push, rebase, merge, fetch, …"*.
> **Cause (traced):** `view/item/context` contributes entries for `gongjubao.changes` and
> `gongjubao.worktrees` and **nothing at all** for `gongjubao.repositories`. The operations
> exist and are contributed to the view *title*, where they act on the scope rather than on the
> row under the cursor.
> **Requirement:** Right-clicking a repository row MUST offer that repository's operations —
> Fetch, Pull, Push, Force Push, Update Project, Merge, Rebase, Branches, New Branch, Checkout
> Revision — and each MUST act on **the repository under the cursor**, not on the current scope
> filter and not on the first repository in the list.
> **Acceptance:** With three repositories and no scope filter, right-clicking the second and
> choosing Fetch fetches the second and leaves the other two untouched.
> **Tests:** `IT-TW-016`, (planned) `E2E-TW-016`, `UT-TW-016`

> **REQ-TW-017 (MUST)** — The branch on a repository row is a control, not a label
> **Observed (v0.2.0):** *"the branch information in the Repositories tab shall be a dropdown
> box, where I can switch branches by selecting exiting branches or by typing in an existing or
> a new branch"*.
> **Platform constraint, verified:** a `TreeItem` cannot host a combo box; `TreeItem` exposes
> label, description, icon, tooltip and one `command` — checked against the `@types/vscode`
> typings. The control this requirement describes is therefore a quick pick, which is the
> workbench's own answer to the same need and is what [REQ-BRN-010](../../REQUIREMENTS.md#11-branches-tags-remotes-and-worktrees)
> already uses.
> **Requirement:** Activating the branch portion of a repository row MUST open a picker listing
> that repository's local and remote branches, filtering as the user types, checking out the
> selected branch. When the typed text matches no existing branch the picker MUST offer to
> create a branch of that name from the current HEAD, and MUST say that is what it will do.
> **Acceptance:** Typing the name of an existing branch and pressing Enter checks it out;
> typing a name that does not exist offers `Create branch <name>` and creates it.
> **Tests:** `UT-TW-017`, `E2E-TW-017`, (planned) `IT-TW-017`

#### 29.2.4 Where the containers and views live

> **REQ-TW-018 (MUST)** — The default arrangement is the extension's job, not the user's
> **Observed (v0.2.0):** *"the default view for the Git tab, should be in the lower panel,
> with log being in the middle, then worktrees and repositories on the left side and those two
> on top of each other"*, and, on whether the user should have to arrange it:
> *"I'd prefer if the extension does it for you"*.
> **Platform note, verified in a running host:** the public typings expose no view-layout API —
> no `moveView`, no `setViewLocation`, no sizing call, and `window` offers only `createTreeView`
> and `registerWebviewViewProvider`. The **command surface does**: a probe of
> `vscode.commands.getCommands(true)` in an Extension Development Host found `vscode.moveViews`,
> `views.moveViewUp` / `Down` / `Left` / `Right`, `workbench.action.resetViewLocations` and a
> generated `<viewId>.resetViewLocation` per contributed view. `vscode.moveViews` resolved when
> invoked with `{ viewIds, destinationId }`. What that probe establishes is that the commands
> exist and accept the call — **not** that the resulting arrangement is the one drawn below,
> which is this package's first job to determine.
> **Corrected 2026-09-08, before `WP-5.13` closed, against a measurement rather than a
> guess.** The first draft required "the Log occupying the centre and Repositories and
> Worktrees to its left", meaning the two small views stacked in one column. **A panel
> container cannot do that.** Read out of a running window with the container open, the three
> views render as three *equal side-by-side columns* — `x` 348 / 712 / 1076, identical `y` and
> height — ordered by the manifest's declaration order. Stacking was then attempted rather
> than assumed: focusing a view and invoking `views.moveViewUp` left the geometry
> **byte-identical**. No command in the host stacks panel views; dragging one onto another is
> the only way, and VS Code remembers it afterwards. The requirement below is what the
> platform permits; the stacking is named as the one part it does not.
> **Requirement:** The Git container MUST default to the bottom Panel, and its views MUST be
> ordered Repositories, Log from the left. Worktrees MUST NOT be one of them: it is contributed
> to its own Activity Bar container. The extension MUST open the container
> itself on first activation in a profile — a panel container starts closed, so a manifest
> declaration alone leaves the user seeing nothing — and MUST NOT re-impose the arrangement
> afterwards: a user who rearranges the views keeps their arrangement across restarts. A
> command MUST restore the default arrangement on demand, and MUST restore **only this
> extension's** views.
> **Amended after the arrangement was measured in a window, not before.** This requirement
> first put three views in the panel — Repositories, Worktrees, Log — and the panel divides its
> width equally, so the log came out **365 px wide**. A commit graph in a third of a panel is
> unreadable, and no command in the host stacks two of the three into one column. Worktrees is
> the one that leaves: a worktree list is a vertical list and suits a full-height side bar,
> which is where it now has its own container, and Repositories and Log take half the panel
> each. The clause below about stacking is kept because it is still true of the two that remain.
> **Acceptance:** A clean profile activates and shows the Git container as a tab in the Panel,
> open, with Repositories then Log left to right and no user action, and a separate Worktrees
> container in the Activity Bar. Moving a view and restarting leaves it moved. Invoking the
> restore command returns it.
> **Not required, because the platform does not allow it:** Repositories and Log stacked
> in a single column. That remains a drag the user performs once, and the documentation says
> so rather than the extension pretending to have done it.
> **Supersedes:** [REQ-TW-001](../../REQUIREMENTS.md#52-container-layout)'s acceptance clause, which required both
> containers to appear in the Activity Bar. See its entry.
> **Tests:** (planned) `IT-TW-018`, (planned) `E2E-TW-018`, `UT-TW-018`

> **REQ-TW-019 (MUST)** — History belongs to the Commit container
> **Observed (v0.2.0):** *"The history view shall move to the commit tab at but below the
> commit window"* — confirmed against the alternative in the same session, the user choosing
> the Commit container over the Git panel's right-hand column.
> **Requirement:** The History view MUST be contributed to the Commit container, ordered below
> the changes view. It MUST NOT appear in the Git container.
> **Acceptance:** The Commit container shows the commit view above the History view; the Git
> container shows Repositories and Log and no History.
> **Note:** there is one History view, not two. It is file history — the commits touching a
> file, a directory or a line range ([REQ-HIS-001](../../REQUIREMENTS.md#9-file-history-and-selection-history),
> [REQ-HIS-006](../../REQUIREMENTS.md#9-file-history-and-selection-history),
> [REQ-HIS-010](../../REQUIREMENTS.md#9-file-history-and-selection-history)) — and `HistoryView` already shares one
> surface between those resolutions deliberately.
> **Tests:** (planned) `IT-TW-019`

#### 29.2.5 Following a file from a commit into its history

> **REQ-HIS-030 (MUST)** — A file chosen inside a commit opens that file's history
> **Observed (v0.2.0):** *"when selecting a commit in the log window and then selecting one of
> the files in the changelog, I want the file history also to open for the file in the history
> tab"*.
> **Requirement:** Selecting a file in the log's changed-files list MUST re-target the History
> view to that file's full history and MUST reveal it. Because History lives in the Commit
> container ([REQ-TW-019](#2924-where-the-containers-and-views-live)) and the log lives in the
> Panel, revealing it MUST open the Commit container: a command that silently updates a view the
> user cannot see is indistinguishable from one that did nothing, which is the defect class
> [REQ-DIF-041](#2911-comparison-commands-that-do-nothing) exists for.
> **Scope:** the file's **whole** history, not truncated at the selected commit.
> `History Up to Here` ([REQ-HIS-007](../../REQUIREMENTS.md#9-file-history-and-selection-history)) remains the
> separate, explicit command for the truncated form.
> **Acceptance:** Selecting a commit, then a file under it, shows that file's history in the
> Commit container with the Commit container revealed.
> **Tests:** `IT-HIS-030`, (planned) `E2E-HIS-030`

### 29.3 The two containers as one, the log's missing actions, and the projects to test against

Reported against v0.2.0 after §29.2 shipped, in one session. Scheduled into P5 for the
reason [§29.1](#291-comparison-entry-points-history-selection-and-the-diff-window)
gives: field remediation joins the phase that is current.

Three of these are defects the reporter met while using the batch-5 result, one is a behaviour
the new layout made necessary, one is test infrastructure, and one is a rule about which
repositories the log shows.

#### 29.3.1 The two containers behave as one tool window

> **REQ-TW-020 (MUST)** — Opening Commit opens Git, and Reset Layout restores both
> **Observed (v0.2.0):** *"make the git and the commit view always open together. opening
> one, opens the other and changing one changes the other to where it was before"*, and, on
> what closing means: *"closing (selecting a different tab/extension) closes the other to
> which tab/extension was previously selected"*.
> **Why it is one requirement and not two:** [REQ-TW-018](#2924-where-the-containers-and-views-live)
> put the Git container in the Panel and left Commit in the Activity Bar, so the pair that
> The reference implementation presents as one VCS surface is now split across two chromes the workbench treats as
> unrelated. Opening one and finding the other absent is the cost of that split, and this is
> the requirement that pays it.
> **Changed:** *"opening "Commit" also opens "Git", opening "Git" doesn't
> open "Commit", a toggle setting, also prominent at first start lets you decouple entirely"*. This replaces
> "revealing either container reveals the other".
> **Requirement:** Revealing the Commit container MUST reveal the Git container, and revealing the Git
> container MUST NOT reveal the Commit container. A boolean setting `gongjubao.openGitWithCommit`
> (default `true`) MUST turn the link off when it is `false`, so that neither container reveals the other;
> a change of the setting MUST apply without a reload. The setting MUST be under *Start here* on the
> welcome page (REQ-SET-042). **Reset Layout** MUST
> restore *both* halves to their declared homes, not one of them, so a pair the user has pulled
> apart can be put back in one action.
>
> **The closing half is withdrawn, and the reason is a defect it caused.** This requirement
> carried it in two forms — first "hide only a chrome we revealed", then "hide the other half
> while it is showing" — and the second was built. It destroys the log. Any hiding of one
> container closes the other, and nothing distinguishes *"the user selected a different tab"*
> from *"this container stopped being visible"*: `TreeView.visible` is false either way and no
> API says which. So collapsing the Side Bar closes the Git panel, and a webview closed that
> way is disposed rather than hidden — `retainContextWhenHidden` is deliberately off
> ([REQ-ARC-033](../../REQUIREMENTS.md#33-webview-contract)).
>
> **Measured.** Tier 3 went from 26 passing / 13 failing to **11 passing / 0 failing** on the
> same two suites with the hide action removed and nothing else changed, and the run took 13 s
> instead of two minutes. The failures were seven `before` and `after` hooks pointing at files
> that had nothing wrong with them; the log's own DOM read back `filterText: null` and
> `toolbar: null` moments after the same test had focused that very field, because the webview
> had been disposed underneath it.
>
> What the report asked for — *"opening one, opens the other"* — is the revealing half,
> and that stands. The closing half needs the workbench to say **why** a view went away, and it
> does not.
>
> **Two of the three clauses the report asked for cannot be built, and that was measured
> rather than argued.** Both failures have the same cause: the workbench tells an extension
> whether its own views are *visible*, and nothing else about where they are or what sits
> beside them.
>
> *"changing one changes the other to where it was before"* — **relocation cannot be observed
> or performed.** `@types/vscode` contains no `ViewContainer`, no `viewLocation` and no
> `onDidChangeViewLocation`; `TreeView` exposes `visible` and `onDidChangeVisibility` and no
> position of any kind. So a user dragging the Git container to the Secondary Side Bar is
> invisible to this extension. Nor could it follow if it knew: read out of a running host, the
> commands that move things between chromes move a **whole chrome** —
> `movePanelToSecondarySideBar`, `moveSecondarySideBarToPanel`, `moveSidePanelToPanel`,
> `moveSideBarLeft`/`Right` — while the two that move a single container,
> `workbench.action.moveView` and `moveFocusedView`, both open a quick pick and wait for the
> user. There is no non-interactive "put this container in that chrome". What is left that is
> real is the reset, which is why the clause above is a reset clause.
>
> *"closes the other to which tab/extension was previously selected"* — **the
> previously-selected container cannot be read**, which is why the clause was narrowed before
> it was withdrawn above. Read out of a running host:
> `vscode.window`'s members are `state`, `tabGroups`, `activeBrowserTab` and the editor-facing
> rest — `tabGroups` is *editor* tabs, and there is no `activeViewContainer` and no
> `onDidChangeActiveViewContainer`. The workbench keeps the answer in a context key, and no
> command returns a context key's **value**: `getContextKeyInfo` exists and returns the
> *schema* — key, type, description — while `_getContextKeyInfo` and `vscode.getContext` are
> not commands at all, and `workbench.action.inspectContextKeys` is a mouse-driven overlay.
> `previousSideBarView` cycles by declaration order, not by history, so it is not a substitute.
> What is readable is this extension's own views, through `TreeView.visible` and
> `WebviewView.visible`. So the extension can know that its half stopped being shown, and can
> know which chrome it opened itself; it cannot know what the user was looking at before.
> Hiding what we opened is the largest honest subset, and it is also what the reference implementation does — a
> tool window that closes closes, it does not reveal a different one.
> **Acceptance:** Opening Commit from the Activity Bar opens the Git panel, and opening the
> Git panel leaves Commit closed. With `gongjubao.openGitWithCommit` set to `false`, opening Commit
> leaves the Git panel as it was. The setting is under *Start here*. Hiding either leaves the other alone — a collapsed Side Bar must
> not take the log with it. **GongJuBao: Reset Layout** puts both halves back in one action,
> from wherever the user has dragged them.
> **Constraint:** the arranging commands are the ones REQ-TW-018 names and are **not** in the
> typings; each is invoked defensively and a missing one degrades to "the pair is not linked"
> rather than to a broken activation.
> **Tests:** `UT-TW-020`, `E2E-TW-020`

> **REQ-TW-021 (MUST)** — The log shows the repositories that are selected
> **Observed (v0.2.0):** *"selecting repositories in the repositories window, should show me
> the git graph of that repository. if it's not selected, it should not be shown. default is,
> all are selected"*.
> **Requirement:** The Repositories view MUST support selecting more than one row, and the log
> MUST show commits from exactly the selected repositories. With nothing selected the default
> MUST be every repository, not none: an empty log on first open is indistinguishable from a
> broken one.
> **Relationship to [REQ-TW-004](../../REQUIREMENTS.md#52-container-layout):** that requirement forbids making the
> user pick a repository *before anything is shown*, and this does not change it — the default
> is still every repository combined. What it adds is that the selection is a filter the user
> can narrow, which REQ-TW-004 explicitly permits ("a scope filter narrowing to one repository
> MAY be offered").
> **Acceptance:** With three repositories and none selected, the log shows all three. Selecting
> two shows those two and no commit from the third. Clearing the selection restores all three.
> **Tests:** `UT-TW-021`, `IT-TW-021`

#### 29.3.2 The log and history rows that do nothing, or the wrong thing

> **REQ-HIS-031 (MAY)** — *Withdrawn as a duplicate of [REQ-HIS-026](#2912-history)*
> **Withdrawn 2026-09-08, hours after it was added, by the author who added it.** It read:
> *"Activating a revision row in the History view MUST open that revision's change for the
> file the view is showing."* The reporter's note — *"klicking on items in the History window
> should open that change item. currently it only produces an error"* — is the same report
> [§29.1](#2912-history) already carries as *"selecting one history should open the diff of that commit for
> that file (currently it just throws an error message)"*, and `REQ-HIS-026` already requires
> it, already traces it, and is already owned by `WP-5.7`.
> **Why it was written anyway, since that is the useful part:** the batch was recorded from
> the reporter's notes without first searching the specification for the behaviour each note
> described. `WP-3.8` recorded exactly this lesson about the settings catalogue — *"before
> adding a row, search [the setting catalogue](../../REQUIREMENTS.md#192-the-setting-catalogue) for the setting"* — and it applies to requirements as a whole.
> Nothing is deleted: this id was published, so it is demoted to the one level the parser
> treats as non-binding and says where the real requirement lives.
> **What survived it:** the *cause*, which was traced while acting on this and which
> `REQ-HIS-026` had recorded only partly. See that requirement's amended note.
> **Tests:** none. `IT-HIS-026` covers the behaviour.

> **REQ-LOG-112 (MUST)** — A file under a commit offers its own revision actions
> **Observed (v0.2.0):** *"when selecting a file in the log, I can't select 'revert this
> files changes' or 'open file at this revision'"*.
> **Requirement:** The context menu on a file under a commit in the log MUST offer **Revert
> this file's changes** — applying the reverse of that commit's change to that path in the
> working tree — and **Open file at this revision**, opening that path's content as of that
> commit read-only.
> **Constraint:** the revert writes the working tree and nothing else. It MUST NOT commit, and
> it MUST refuse with a message when the path has local modifications that the reverse patch
> would overwrite, rather than discarding them.
> **Acceptance:** Right-clicking a file under a commit offers Revert this file's changes and
> Open file at this revision. Revert applies the reverse change to the working tree only and
> creates no commit; if the path has local changes the patch would overwrite, it refuses
> with a message and the file is unchanged. Open file shows the content at that commit,
> read-only.
> **Tests:** (planned) `UT-LOG-112`, `IT-LOG-112`

> **REQ-LOG-113 (MUST)** — The graph never covers a control
> **Observed (v0.2.0):** *"the log window has some text or hash field, half transparent,
> which can't be reached, because the graph uses the space. make the graph a bit smaller so the
> inputs can be used"*.
> **Requirement:** The lane canvas MUST NOT overlap any focusable control. Its width MUST be
> the width the layout reports for the drawn lanes, and the row's controls MUST begin after it.
> A control that is visible but not clickable is worse than one that is absent, because the
> user cannot tell which it is.
> **Acceptance:** Every focusable element in a log row returns a hit test to itself at its own
> centre point, with no canvas above it.
> **Tests:** (planned) `UT-LOG-113`, `E2E-LOG-113`

#### 29.3.3 History as an accordion

> **REQ-HIS-032 (MUST)** — A revision expands its diff in place
> **Observed (v0.2.0):** *"I want more a history what [the reference implementation] has. when I click on one
> change, it should expand in a diff style view below the selected history element and in that,
> I shall be able to right click and select, cherry pick change or revert change. when I select
> lines the same for lines. clicking on the history element again, this diff shall close again.
> clicking on a different history element, the selected one shrinks back again and the other one
> expands with it's diff view"*.
> **Requirement:** Activating a revision row MUST expand a diff of that commit against its
> parent, for the file the view is showing, **inline directly beneath that row**. Activating the
> same row again MUST collapse it. Activating a different row MUST collapse the open one and
> expand the new one, so at most one is open. Within the expanded diff, a context menu MUST
> offer **Cherry-pick this change** and **Revert this change**, acting on the whole commit's
> change to that file; with lines selected, the same two actions MUST act on the selected lines
> alone.
> **Architectural consequence, and it is the whole cost of this requirement.** A `TreeItem`
> cannot do this. Checked against the `@types/vscode` typings: a row carries a label, an id, an
> icon, a description, a `resourceUri`, a tooltip, one `command`, a collapsible state, a
> `contextValue`, accessibility information and a checkbox — and **no content**. There is no way
> to put a diff with selectable lines inside one. So the History view becomes a **webview**,
> which is the second time [REQ-ARC-010](../../REQUIREMENTS.md#31-verified-platform-limits)'s exception is taken and the reason is
> the same shape as the first: the graph is a webview because a tree cannot draw a line between
> two rows; history becomes one because a tree cannot hold a document inside a row.
> `src/history/view.ts` records the opposite conclusion — *"A tree rather than a webview: rows,
> no edges, so REQ-ARC-010's reason for the graph being a webview does not apply here"* — and
> that reasoning was correct for the view it described and is overtaken by this.
> **What the change costs, stated so it is not discovered late:** the native tree gives keyboard
> navigation, screen-reader semantics, theming and context menus for free, and a webview gives
> none of them. [REQ-A11Y-001](../../REQUIREMENTS.md#211-accessibility) and [REQ-A11Y-003](../../REQUIREMENTS.md#211-accessibility) apply to
> the replacement in full, and this project has already spent a package finding out what a
> hand-built webview menu gets wrong about focus.
> **Relationship to [REQ-DIF-043](#2914-reviewing-a-change-as-a-whole):** the line-level half is
> the same operation that requirement describes — applying or reverting part of a change into
> the working tree — and MUST reuse it rather than grow a second implementation. Its constraint
> carries over: the working tree is the only side that may be written, and a partial apply lands
> as an unstaged change, never as a commit.
> **Acceptance:** With three revisions listed, clicking the second expands its diff below it;
> clicking it again collapses it; clicking the third collapses the second and expands the third.
> Selecting two lines in an expanded diff and choosing Revert leaves the rest of the file
> untouched.
> **Tests:** `UT-HIS-032`, `IT-HIS-032`, `E2E-HIS-032`

#### 29.3.4 Something to test against

> **REQ-TST-053 (SHOULD)** — Manual test projects, generated rather than described
> **Observed (v0.2.0):** *"create 3 test projects in ~/Projects/testprojects/ where I can
> test the plugin"*, with the shapes stated below.
> **Requirement:** A generator SHOULD build three workspaces outside the repository, each
> answering a different question, and SHOULD be re-runnable so a workspace can be discarded and
> rebuilt rather than repaired:
>
> | project | shape | answers |
> |---|---|---|
> | `braided` | 10 branches, merging back once and repeatedly, parallel and not, with merge commits and at least 100 commits carrying real changes | cherry-pick, revert, the graph's lane drawing |
> | `swarm` | 300 nested repositories; each 100 branches of at least 10 commits merging into main and into each other, at least 10 000 commits on main, at least 100 tags, ref patterns `feature/KEY234-*`, `release/M230-*`, `bugfix/KISS08-*`, `test`, `test2`, `KEA324-*`; two workspace roots, the second holding 3 inner repositories of the same shape | scale, discovery, fan-out, the branch picker |
> | `upstream` | a clone of `torvalds/linux` | a real history nobody designed for this extension |
> | `enclosed` | one repository whose *working tree* holds 60 more, two levels down, in a tree of 24 961 directories | nested discovery, the host status filter, attribution of a file to the inner repository |
>
> **`enclosed` was added from a report of use, and `swarm` is why it had to be.**
> `swarm`'s 300 repositories are nested in *directories* — their common parents are ordinary
> folders — so nothing in it exercises [REQ-GIT-006](../../REQUIREMENTS.md#41-repository-discovery)'s actual case: a
> repository inside **another repository's working tree**, which git reports to the host as
> untracked content and [REQ-GIT-032](../../REQUIREMENTS.md#44-nested-repositories-and-the-unified-working-set) must filter back out. Its
> directory count is deliberately past 20 000, the walk ceiling that turned out to be the
> cause of a reported defect, because a small fixture would have proved nothing about either report. Measured:
> **7.0 s and 250 MB**, against `swarm`'s minutes and gigabytes.
>
> **Measured before it was specified**, because a fixture nobody can afford is a fixture nobody
> builds — and then **corrected against the real generator**, which is the more useful half.
> The figure written here first was 1.6 s and 15 MB per repository, giving about 8 minutes and
> 4.4 GB for 300. That came from a probe using `perfStream`, which builds a linear history with
> no merges and no tags; the generator this requirement actually needs builds 11 053 commits,
> 101 branches, 53 merges and 100 tags. Measured on it: **3.1 s and 9 MB** per repository, and
> then on the finished build rather than extrapolated from one repository: **958 s and 2 606 MB**
> for all 303, so 16 minutes and 2.6 GB — slower than the estimate and smaller.
> A third of that difference was a defect in the generator rather than a bad estimate, and it
> is worth recording: giving every commit its own path left **10 001 files at HEAD**, and
> `fastImport` ends with `git reset --hard`, so each repository checked out ten thousand files
> and took 25 s. Paths are reused now — 501 files at HEAD, which is also what a repository of
> that age really looks like. `git fast-import` is what makes any of it affordable; a
> per-commit `git commit` would take hours.
> **Constraint:** these are **not** test fixtures for any automated tier. They are for a person
> driving the extension by hand, they live outside the repository, and nothing in `npm run
> check` or the labelled runners may depend on them.
> A fifth project, `conflicts`, is a repository stopped mid-merge
> with one of each conflict type (`npm run conflict-repo`), rebuilt from nothing on every run,
> for driving the conflict surfaces by hand.
> **Tests:** none. A generator whose output is inspected by a human is not something an, `UT-TST-053`
> assertion can stand in for, and pretending otherwise would put a green tick on an unread
> result. Its *shape* claims are checkable, and `UT-TST-053` asserts the catalogue it is
> generated from matches the table above.

### 29.4 The graph takes the whole row

Reported against v0.2.0 while driving the `swarm` and `upstream` projects `REQ-TST-053`
generates, which is what these two are about: at the scale those workspaces have, the log stops
being readable, and neither defect is visible in a repository with four branches.

Both were **measured before they were written down**, on the generated fixtures and in a running
window, and one of the two measurements changed what the requirement could ask for.

#### 29.4.1 The graph column

> **REQ-LOG-114 (MUST)** — The graph is a column with a bottom, and it scrolls
> **Observed (v0.2.0):** *"the log view needs to be usable. meaning if the branches are too
> many, a horizontal scrollbar must appear so we can scroll to see the branches"*, and, on what
> must survive: *"I want graph, commit message header, tags/branch, visible at all times, this
> means that the graph shall not be able to push all other information away … if the graph gets
> too big, a horizontal scrollbar must appear for the graph, while the other parts stay visible
> as is"*.
>
> **Measured, on the three generated projects.** The lanes are not laid out — `REQ-ARC-034`
> keeps them on a canvas — and each row instead carries `padding-left` of
> `(lanes + 1) x LANE_WIDTH`, with `LANE_WIDTH` 14. Running the real `layout()` over each
> fixture's first commits:
>
> | project | commits laid out | lanes | `padding-left` |
> |---|---|---|---|
> | `braided` | 151 | 3 | 56 px |
> | `swarm` (one repository) | 500 | 27 | 392 px |
> | `upstream` (`torvalds/linux`) | 500 | **51** | **728 px** |
>
> The Log pane measured **427 px** wide in a window whose panel is 852 px — read out of a
> running host, not estimated. So on a real history the graph alone asks for 728 px of a 427 px
> pane: the subject, the ref chips, the author and the date are pushed entirely off the right
> edge, and `#scroller` is `overflow-x: hidden`, so **there is no scrollbar to bring any of it
> back**. That is both halves of the report, and they are one defect.
>
> **Requirement:** The graph MUST occupy a column of bounded width, and the row's text — ref
> chips and subject — MUST keep a stated minimum width that the graph cannot take. When the
> lanes need more than the column has, the graph column MUST scroll horizontally, and that
> scrolling MUST NOT move the text columns: the subject and the refs stay where they are while
> the lanes move under them. Vertical scrolling stays shared, so a lane and its row never
> separate.
> **Acceptance:** With `upstream` open, every visible row shows its subject and its ref chips,
> and the graph has a horizontal scrollbar that reaches lane 51. Scrolling it moves the lanes
> and leaves the subjects in place. With `braided` open, whose three lanes fit, no horizontal
> scrollbar appears and the graph column is no wider than its lanes need.
> **Relationship to [REQ-LOG-109](../../REQUIREMENTS.md#610-loading-and-indexing):** that requirement
> made the subject the last column to lose space *to the author and date*, which are flex
> siblings. The graph is not a sibling — it is padding on the row — so it was never subject to
> that rule and takes its width before any of them. This is the same principle applied to the
> one thing REQ-LOG-109 could not see.
> **Constraint:** the lanes are painted on one canvas positioned against the scroller
> (REQ-ARC-034), so a graph column that scrolls on its own axis means the canvas and the rows
> no longer share a coordinate origin. That is the work, and it is why this is not a stylesheet
> change.
> **Tests:** `UT-LOG-114`, `E2E-LOG-114`

#### 29.4.2 The Repositories pane

> **REQ-TW-022 (MUST)** — Repositories takes the smallest share of the panel it can
> **Observed (v0.2.0):** *"I want Repositories to be a much smaller window, like 1/8th of the
> whole panel"*.
> **Requirement:** The Repositories view MUST NOT take an equal share of the Git panel with the
> Log. It MUST declare the smallest initial width the workbench will honour, so the Log has the
> rest, and the user MUST still be able to drag the divider afterwards — [REQ-TW-018](#2924-where-the-containers-and-views-live)'s
> rule that a user who rearranges keeps their arrangement is unchanged by this.
>
> **The eighth is not reachable, and that was measured rather than assumed.** `contributes.views[].initialSize`
> exists — read out of the running host's own schema, which describes it as behaving "like the
> css 'flex' property", setting "the initial size when the view is first shown", and being
> "only respected when the same extension owns both the view and the view container". Both are
> ours, so it applies. Measured in a window with an 852 px panel:
>
> | `initialSize` (Repositories : Log) | Repositories | Log |
> |---|---|---|
> | none | 426 px | 427 px |
> | 1 : 7 | **222 px** | 631 px |
> | 1 : 50 | **222 px** | 631 px |
>
> Raising the ratio sevenfold moved nothing, so 222 px is a **floor the workbench imposes**, not
> a proportion this extension chose. An eighth of that panel is 106 px and cannot be asked for.
> What the requirement can ask for is the floor, which is 26% of that panel rather than 12.5% —
> a little over a quarter, and roughly half of what it takes today.
> **Settled while building it, and not the way the note expected.** The open question was
> whether 222 px is a fixed minimum or scales with the panel — and it turned out not to matter,
> because nothing in this extension encodes it. The manifest asks for a *share* and the
> workbench decides the pixels, so 222 never appears in the source and no test asserts it:
> `E2E-TW-022` asserts the Log is more than half again as wide as Repositories, which is true
> at any panel width and is exactly what "not equal halves" means. (Attempting the second
> measurement is worth recording anyway: the Electron driver cannot resize the window —
> `Browser.getWindowForTarget` is not a command in this Chrome — and closing the side bar to
> widen the panel took the panel with it.)
> **Acceptance:** On a clean profile the Git panel opens with Repositories visibly narrower than
> the Log, not equal to it. Dragging the divider and restarting keeps the dragged width.
> **Tests:** `UT-TW-022`, `E2E-TW-022`

### 29.5 A three-millisecond query behind an eighteen-second one

Reported against v0.2.0 while driving `upstream` — the `torvalds/linux` clone `REQ-TST-053`
generates, **1 482 131 commits**. Both reports are about waiting, and the measurements say the
waiting is not where it looks like it is.

The reporter's route: open `upstream`, select commit `45a5f7285f83` in the log, then select its
`M MAINTAINERS` row. That opens the file at the change *and* the file's history, which is what
[REQ-HIS-030](#2925-following-a-file-from-a-commit-into-its-history) asks for and is correct.
What follows is not.

**Measured on that repository, on the reporter's own commit, before anything was written here:**

| what | time |
|---|---|
| `git show --no-patch --format=…` — everything the details pane shows | **3 ms** |
| `git diff <commit>^ <commit> -- MAINTAINERS` — the change itself | **12 ms** |
| `git log --follow -- MAINTAINERS` — the file's history, unbounded | **17 658–18 246 ms** |
| the same history bounded to its first 1 000 revisions | **338 ms** |

So the report's premise is worth correcting, because it changes the fix: **the change is not
big.** `45a5f7285f83` is one file and two inserted lines, and its diff is 12 ms. What is big is
`MAINTAINERS`' *history* — 12 786 revisions found by walking all 1.48 million commits, producing
1.97 MB of output over eighteen seconds. Everything the reporter waited for was waiting behind
that walk, and the two things they wanted first cost 15 ms between them.

#### 29.5.1 What the user asked for first is what finishes first

> **REQ-PERF-012 (MUST)** — Opening a change outranks the history beside it
> **Observed (v0.2.0):** *"the change is sooooo big, that clicking at these changes will have
> a lot of 'loading' being displayed. I expect the opening of a change to get priority in
> resolving so it will be displayed as soon as possible."*
>
> **Measured.** Selecting a changed file starts two pieces of work, and their costs differ by
> three orders of magnitude: the diff is **12 ms** and the history is **17.7 s**. The user is
> looking at the diff. Nothing about the ordering today says so — both are started, and the
> reporter watched "loading" until the slower one was done.
>
> Two causes were found, and only the first is about ordering:
>
> - **The history is requested unbounded.** `historyArgs` accepts a `limit` and
>   `HistoryView.load` does not pass one, so every file history is `git log --follow` over the
>   whole repository. Bounded to 1 000 revisions the same query is **338 ms** — 52× faster for
>   a first screen nobody can scroll past.
>   **Corrected while implementing:** that 338 ms was measured with a *different command* —
>   `git log --max-count=1000 -- MAINTAINERS`, with no `--follow` and no `--name-status`, and
>   `--follow` is most of the cost. With the arguments this view actually sends the bounded
>   query is **1 222 ms** at 1 000 and **664 ms** at 500, against **17 197 ms** unbounded:
>   roughly 1.2 ms a revision, so the bound is a straight choice of how long the first screen
>   may take. It is **500**, which is 26× and meets the acceptance below; 1 000 would not.
> - **The stream is re-parsed from the beginning on every chunk.** `onStdout` appends to a
>   buffer and calls `parseHistory(buffer)` on the whole of it, so a 1.97 MB stream arriving in
>   64 KB chunks parses **32 MB** rather than 2 MB. That is quadratic in the stream length, it
>   runs on the extension-host main thread, and it is therefore also a
>   [REQ-PERF-008](../../REQUIREMENTS.md#22-performance-and-scale) violation on any file with a long history.
>
> **Requirement:** When one interaction starts several pieces of work, the surface the user
> acted on MUST be served first, and MUST NOT be delayed by work for another surface. Opening a
> change MUST NOT wait on history, blame, containment or any other query started by the same
> interaction. Work that fills a *secondary* surface MUST be startable after the primary one has
> painted, and MUST be cancellable when the user moves on.
> **Requirement:** A history query that backs a first screen MUST be bounded, and MUST extend on
> demand rather than walking the whole repository to fill a viewport.
> **Requirement:** A streamed parse MUST be incremental. Re-parsing accumulated output on each
> chunk is forbidden — it is quadratic in the stream length and it blocks the thread the
> webview's own messages arrive on.
> **Acceptance:** With `upstream` open and `45a5f7285f83` selected, choosing `M MAINTAINERS`
> paints the diff before the history has finished, and the history arrives afterwards without
> the diff having waited. The first history screen is bounded and arrives in under a second.
> **Constraint:** the bound MUST NOT make the history *look* complete when it is not — see
> [REQ-LOG-102](../../REQUIREMENTS.md#610-loading-and-indexing)'s rule that a partial answer is never presented as a whole one.
> **Tests:** `UT-PERF-012`, (planned) `IT-PERF-012`, (planned) `IT-HIS-012`
>
> **Unverified, and named rather than guessed at:** the reporter also saw the *details pane*
> take about ten seconds to open on first selecting the commit. The git work behind that pane is
> **3 ms**, so whatever those ten seconds are, they are not the query — and it has not been
> reproduced from outside a running host. Finding it belongs to this requirement's package and
> is to be measured in a host before anything is changed, in the way
> [REQ-PERF-007](../../REQUIREMENTS.md#22-performance-and-scale)'s phase split was.

#### 29.5.2 Waiting has a shape

> **REQ-NTF-013 (MUST)** — One waiting pattern, everywhere the first data is slow
> the animation starts at **300 ms**, not 1.5 s,
> the same clock as every other wait (REQ-LOG-130, section 29.18;
> [docs/DESIGN.md](../DESIGN.md) section 8.1: *"same as everything else. harmonize them"*). The first row of
> the table below is amended; the report is quoted as it was given.
> **Observed (v0.2.0):** *"if it takes longer than 1.5 seconds to fetch the data, a loading
> animation must be displayed. If it's longer than 10 seconds, in addition a loading bar must be
> displayed. the loading bar should load randomly between 2% and 95% within a timeframe of 10sec
> to 1min and then stay at 95% until it's loaded. it's to give the 'impression' of working so
> the user doesn't get frustrated. The randomness of the loading bars is to avoid them being too
> obviously fake. The same loading pattern should be everywhere where we take longer to load the
> first information in."*
>
> **Requirement:** Every surface that fetches its *first* content MUST follow one pattern, and
> the same one:
>
> | elapsed | what is shown |
> |---|---|
> | 0 – 300 ms | nothing — no spinner, no skeleton, no flicker |
> | 300 ms + | an indeterminate loading animation |
> | 10 000 ms + | the animation **and** a progress bar |
>
> The bar MUST start at **2%**, MUST advance monotonically to **95%**, MUST take a duration
> drawn per-operation from **10 s to 60 s** to get there, and MUST then hold at 95% until the
> content actually arrives. On arrival it MUST complete and disappear; it MUST NOT jump
> backwards, and it MUST NOT reset if the same surface refetches.
>
> The advance MUST be **randomised** — both the total duration and the shape of the curve
> between the endpoints — so that two waits do not look alike. That randomisation MUST be
> **seeded per operation and reproducible from that seed**, because a curve nothing can predict
> is a curve nothing can test.
>
> **This bar is not a measurement, and the requirement is explicit that it is not.** It reports
> nothing about how much work is done, because nothing here knows: `git log --follow` gives no
> total until it ends. It exists to say *the extension is still working*, which is true. So it
> MUST NOT be captioned with a percentage, an ETA, a count, or any other number the user could
> read as a fact. The thresholds are what keep it honest: a wait short enough to notice never
> gets a bar at all.
>
> **Constraint — [REQ-A11Y-006](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation) reduced motion.** A
> deliberately slow-moving bar is exactly what `prefers-reduced-motion` exists to suppress. With
> it set, the animation and the bar MUST both be replaced by a static, non-animated indication
> that work is in progress.
> **Constraint — [REQ-A11Y-003](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation) screen readers.** A
> screen reader MUST NOT be given the invented percentage: a `progressbar` role with an
> `aria-valuenow` that is fiction is a lie told to the user who has least other evidence. The
> region MUST be `aria-busy` and announce that content is loading, once, without a number.
> **Constraint:** cancellation, where the operation has it, MUST stay reachable throughout —
> [REQ-NTF-012](../../REQUIREMENTS.md#202-progress) is unaffected by any of this.
> **Relationship to [REQ-NTF-010](../../REQUIREMENTS.md#202-progress):** that requirement is about *operations the
> user started* — a fetch, a push — which report through `ProgressLocation` and can be
> cancelled. This is about *content a surface is waiting for*, which has no notification and no
> cancel button, and where the previous behaviour was an unchanging empty pane. The 500 ms
> threshold there and the 300 ms threshold here are separate clocks: this one is the clock every wait
> inside a view shares (REQ-LOG-130), so an empty pane and a refreshing one start their animation at the
> same moment.
> **Acceptance:** A surface whose content arrives in under 300 ms shows no loading state at
> all. One that takes 3 s shows the animation and no bar. One that takes 30 s shows both, with
> the bar between 2% and 95% throughout and at 95% by the end. Two waits of the same length
> produce different curves. The same seed produces the same curve twice.
> **Tests:** `UT-NTF-013`, (planned) `IT-NTF-013`, (planned) `E2E-NTF-013`

### 29.6 The menu on a changed file, and the commands nobody has clicked

Reported against v0.2.0 on `upstream`. Six observations, and the most useful result is a
**negative** one: five of them could not be reproduced through the extension's own commands,
which moves the search rather than ending it.

**What was established, with evidence.** Every comparison the Changes menu offers was invoked
on the reporter's own repository, in the state they left it — `MAINTAINERS` modified, unstaged,
928 KB, 30 195 lines — across **eight routes**: with one argument and with two (the item and the
selection, as a tree context menu passes them); with the file already open in an editor; and
with nothing closed between commands, so a document reaching the platform twice would have
somewhere to collide. All seven commands opened the correct pair of versions, in 56–464 ms.
`IT-CMT-022` is that sweep, kept.

So the commands resolve the right target and ask for the right diff. What has **never** been
exercised is the click itself — the menu, in a real window — and that is where the search goes
next.

#### 29.6.1 What clicking a changed file should do

> **REQ-CMT-025 (MUST)** — A changed file opens its diff, and the source is the menu entry
> **Observed (v0.2.0):** *"I expect that when I select the file in the commit window, to go
> directly to the diff, where I then can select which changes and/or lines to stage for the
> commit"*, and *"instead of show diff, I expect a 'show source' entry in the right click
> menu"*.
> **Requirement:** Selecting a file in the Commit tool window MUST open the comparison of that
> file's two relevant versions — index against working tree for an unstaged row, HEAD against
> index for a staged one — and MUST NOT open the file's source. The context menu MUST offer
> **Show Source** to open the file itself; the entry currently spelled **Show Diff** becomes
> redundant on the default click and is removed from that menu.
> **Correction, on the label only.** The entry that opens the file already exists and is
> **Show Local Version** — `Git.Stage.Show.Local`, whose title
> [REQ-CMT-022](../../REQUIREMENTS.md#73-the-staging-area) records as **verified** wording of the reference implementation, unlike
> *Add to Index* in [REQ-CMT-026](#2961-what-clicking-a-changed-file-should-do). Renaming it to
> *Show Source* would step away from a string this project has evidence for, to add a second
> command doing what one already does. So the affordance the report asks for is delivered by
> **promoting that entry to the top of the menu**, where "show source" would have gone, and the
> verified label stays. If the reporter prefers their wording over the reference implementation's here, it is one
> line of `package.nls.json` and this note records that it was a decision.
> **Rationale:** the diff is where [REQ-CMT-030](../../REQUIREMENTS.md#74-partial-commit)'s hunk and line selection
> happens, so it is the surface the Commit window exists to reach. Opening the source instead
> puts one extra click between the user and the only thing they came here to do.
> **Constraint:** the row's checkbox stays a checkbox — clicking the *label* opens the diff,
> and clicking the box stages, as [REQ-CMT-024](../../REQUIREMENTS.md#73-the-staging-area) already requires.
> **Conflicted rows:** selecting a conflicted file MUST open the three-way
> merge view ([REQ-CNF-040](../../REQUIREMENTS.md#155-the-three-way-merge-view-the-default)), never a two-way diff: resolving is the
> only thing to do with it, and conflict resolution happens in that view.
> **Acceptance:** Clicking `MAINTAINERS` under Unstaged opens `index ↔ working`, not the file;
> clicking it under Staged opens `HEAD ↔ index`. The menu on that row opens with the
> file-opening entry first and carries no **Show Diff**. Clicking a conflicted row opens
> `Merge <file>`.
> **Tests:** (planned) `UT-CMT-025`, (planned) `IT-CMT-025`, (planned) `E2E-CMT-025`

> **REQ-CMT-026 (MUST)** — Staging entries say what they stage
> **Observed (v0.2.0):** *"then there are entries. Add to index, remove from index. what
> should these do?"* — asked by a reporter who uses the reference implementation daily.
> **Measured, and more carefully than the first draft of this requirement managed.**
> [REQ-CMT-021](../../REQUIREMENTS.md#73-the-staging-area) records the action **ids** as verified — `Git.Stage.Add`,
> `Git.Stage.Reset` — and gives **titles** only for `Git.Stage.Add.All` (*Stage All*) and
> `Git.Stage.Add.Tracked` (*Stage All Tracked*). So the strings *Add to Index* and *Remove
> from Index* are **unrecorded**: they are not in this specification and not in
> [Appendix B](../../REQUIREMENTS.md#31-appendix-b--verified-string-glossary), and nothing here can say whether
> they were transcribed from the reference implementation's staging area or written by hand. This requirement's
> first draft said flatly that they were invented; that went further than the evidence, and
> `src/core/changes/staging.ts` carried the opposite overclaim — a comment calling all five
> labels verified. Both are corrected.
> What is not in doubt is the report: a reporter who uses the reference implementation daily read them and asked
> what they do.
> **Requirement:** Every entry that moves a file between the staged and unstaged sections MUST
> be labelled in the vocabulary the rest of this extension uses for that operation, and the
> label MUST name the effect rather than the mechanism. **Stage** and **Unstage** are that
> vocabulary — the commands are `gongjubao.stage` and `gongjubao.unstage`, the sections are
> Staged and Unstaged, and [REQ-CMT-021](../../REQUIREMENTS.md#73-the-staging-area) names them so.
> **Constraint:** [REQ-A11Y-022](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation) forbids translating
> git's own vocabulary, and *index* is git's word — so it may still appear in a tooltip or a
> console line. What it may not do is be the only word a menu entry offers.
> **The tension is real and is recorded rather than resolved away.** This project's premise is
> matching the reference implementation's verified strings, and this is a step away from a string that *might* be
> one. It is taken because the string was never verified, because the person it was meant to
> serve could not read it, and because **Staged** and **Unstaged** are already the names of the
> sections those actions move files between — so the menu now uses one vocabulary rather than
> two. Reversing it is one line of `package.nls.json`.
> **Acceptance:** The Changes menu reads **Stage** and **Unstage**, and no contributed title
> contains "Index" without also naming the effect.
> **Tests:** `UT-CMT-026`

#### 29.6.2 A revert that happened and did not show

> **REQ-HIS-033 (MUST)** — Reverting from history refreshes what it changed
> **Observed (v0.2.0):** *"I clicked into one history of MAINTAINERS and used 'revert this
> change'. I didn't see the change reverted … then I selected the commit for staging and
> unselected it. clicking the file in 'changes' opens the MAINTAINERS file and now I can see
> the change."*
> **Requirement:** An action that writes to the working tree from the History view MUST refresh
> every surface that shows the result, before it reports success — the Changes tree, the
> editor's gutter and any open comparison of that file. A user MUST NOT have to touch an
> unrelated control to see that their action happened.
> **Rationale:** the write worked. What failed was the report of it, and a version-control tool
> whose destructive actions appear to do nothing is one people repeat until they do damage.
> **Constraint:** [REQ-GIT-012](../../REQUIREMENTS.md#42-state-model-and-refresh) debounces refreshes on a `.git` watch, which is
> what makes this a *deliberate* refresh rather than a wait for one — a debounce measured for
> throughput is not a substitute for confirming an action the user just took.
> **Acceptance:** Revert a change from a file's history and the Changes tree shows that file as
> modified without any further interaction.
> **Tests:** `IT-HIS-033`

#### 29.6.3 The commands nobody has clicked

> **REQ-TST-054 (MUST)** — Every command a user can reach is exercised
> **Observed (v0.2.0):** *"go through all the generated options of buttons and behaviour that
> has been created, create tests wherever sensible and possible and test the other ones manually
> and note down what is not working"*.
> **Measured, and this is the number the requirement exists for:** the manifest contributes
> **144 commands**. All 144 are registered — so no menu entry can fail with "command not found".
> **98** appear in a menu, and **48 of those 98 are named by no test in any tier.** More than
> half of what a user can click has never been invoked by anything but a user.
> **Requirement:** Every contributed command that appears in a menu, a title bar or the command
> palette MUST be exercised by at least one test that invokes it and asserts an observable
> effect. A test that merely asserts the command is registered does not satisfy this — that is
> already true of all 144 and told nobody anything.
> **Requirement:** A gate MUST report the commands that are reachable and unexercised, and MUST
> fail when that set grows. The set may shrink without ceremony; it may not grow silently.
> **Constraint:** some commands cannot be driven from tier 2 because they open a picker and wait
> — those belong to tier 3, and the gate MUST NOT be satisfiable by excluding them. A command
> that is hard to test is the one most likely to be broken.
> **Acceptance:** `npm run check` prints the reachable-and-unexercised count, and fails on a
> command added to a menu without a test.
> **Tests:** `CI-TST-054`, `IT-CMT-080`, `IT-SHV-021`, `UT-TST-054`

> **REQ-TST-055 (SHOULD)** — A stress pass at field scale
> **Observed (v0.4.0):** *"On a huge repo (90000 directories, nested aso.), spam the views,
> logs, actions and record the results. Everything should be snappy and nothing would
> block/lock up the extension or vscode."*
> **Requirement:** A tier-2 label SHOULD open a workspace of **at least 90 000 directories with
> repositories inside another repository's working tree**, drive discovery, the changes tree,
> the log, the scope and a refresh **concurrently**, and record what it measures.
> **The workspace MUST also be slow to answer, not merely large.** Asked for in the same batch:
> *"you need a big repo, that always takes a while to load/answer. Like one with a lot of binary
> blobs inside, so you can actually press functions while other function are still running."* A
> directory count alone does not give that — the walk is slow and every git command over it is
> not — so the fixture carries **200 incompressible 2 MB blobs across ten commits**, and the
> pass drives a blame of one of them while a rescan and a log page are in flight. Each
> interaction SHOULD leave an unrelated command answering within **1 s**, and a stall past
> [REQ-PERF-008](../../REQUIREMENTS.md#22-performance-and-scale)'s 50 ms SHOULD be reported as a finding rather than
> tolerated silently. No `git` process may outlive the pass
> ([REQ-ARC-025](../../REQUIREMENTS.md#32-process-architecture)).
> **The numbers are the deliverable**, so the suite MUST print them whether or not it passes: a
> pass that reports nothing cannot tell anybody the walk got slower.
> **Measured on the first run** — 97 333 directories, 61 repositories, and three findings, each
> filed as its own issue:
>
> | | |
> |---|---|
> | repositories discovered, of 61 | **34** — the default `repositories.maxDirectories` is 50 000 |
> | rescan, wall time | 1 950 ms |
> | rescan, worst event-loop stall | **436 ms**, against REQ-PERF-008's 50 |
> | ten rounds of every surface at once | 16.2 s, worst unrelated-command latency **510 ms** |
> | log, first page and five more | 1 031 ms, worst stall **174 ms** |
> | git processes left behind | 0 |
>
> **After the binary was added** — 1.6 GB, 50 s to build, and the concurrency it exists for:
> blaming a 2 MB blob while a rescan and a log page run costs **2.1 s** and leaves an unrelated
> command answering in **228 ms**.
>
> **Constraint:** the workspace MUST live outside the repository, beside `large` under
> `XDG_CACHE_HOME`, and MUST be built only for the label that opens it — `vsce` walks every path
> before ignoring it, and 90 000 more inside the tree would be paid for by every `check:package`.
> **Acceptance:** `npx vscode-test --label stress` prints the table above and fails when an
> unrelated command waits longer than a second.
> **Tests:** `IT-TST-055`

> **REQ-GIT-039 (MUST)** — A ceiling that stops a walk must offer the way past it
> **Observed (v0.4.0), from the stress pass:** discovery over a 97 498-directory monorepo
> holding 61 repositories found **34**. The walk spent its 50 000-directory budget and stopped,
> and 27 repositories were not there.
> **This is the [discovery ceiling](../../REQUIREMENTS.md#41-repository-discovery) a second time.** That fix
> made the walk *say* it had stopped — which answers *"the extension is silent"* and does not
> answer *"half my repositories are missing"*. A log line naming a setting is a log line nobody
> reads.
> **Requirement:** The default for `repositories.maxDirectories` MUST be a number an ordinary
> monorepo does not reach; **200 000**, against the 97 498 measured. The ceiling stays, because
> discovery is not a search engine and a pathological tree must not hang the host — and because
> [REQ-PERF-008](../../REQUIREMENTS.md#22-performance-and-scale)'s walk now yields, a longer walk no longer holds the
> extension host while it runs.
> **Requirement:** When a walk *does* stop at the ceiling, the extension MUST offer to raise it
> for that workspace, naming how far it got and what it would write. The offer MUST be made at
> most **once per workspace per session**, whichever way it is answered, because a rescan runs
> on every `.git` change. It MUST NOT be made for a depth cut, which raising the budget cannot
> fix.
> **Constraint:** the raise is written to the **workspace**, not the user's settings — the tree
> that needs a bigger budget is this one — and the message MUST say so before the click, since
> it creates `.vscode/settings.json` where there may have been none.
> **Acceptance:** On the stress workspace, discovery finds **61 of 61** repositories with the
> default, and `IT-TST-055` asserts that number rather than printing it.
> **Tests:** `UT-GIT-039`, `IT-TST-055`

#### 29.6.4 Two commits cannot be selected, so nothing that needs two can be reached

> **REQ-LOG-116 (MUST)** — The log selects more than one commit
> **Observed (v0.2.0):** *"I never can use 'compare versions' in the log window, because the
> log doesn't let me select more than 1 line. It should let me select one and right click to get
> this option. also it should be possible to select 2 by pressing ctrl and clicking and then
> right klicking to select compare versions option."*
> **Measured, and the chain is complete except for one link:**
>
> | piece | state |
> |---|---|
> | `COMMIT_MENU` carries **Compare Versions**, `selection: 'two'` | present |
> | `selectionMode()` returns `{ kind: 'compare', left, right }` for two hashes | present |
> | `offersCompareVersions()` returns true for exactly that mode | present |
> | `gongjubao.compareVersions` is registered and mapped to `Vcs.Log.CompareRevisions` | present |
> | the `select` protocol message carries `hash: string \| null` | **one hash** |
> | the webview holds `let selected: string \| null` | **one selection** |
>
> So the entry is drawn, the rule that governs it is right, and the command behind it works —
> and the menu item is **permanently disabled**, because nothing can ever put two hashes in
> front of it. `offersCompareVersions` is unreachable code reached by nothing.
> **Requirement:** The log MUST support selecting more than one commit: `Ctrl`/`Cmd`-click
> toggles a row into and out of the selection, `Shift`-click extends a range from the last
> anchor, and a plain click replaces the selection with one row. The row menu MUST act on the
> whole selection, and every entry MUST be enabled or disabled against it — which is what
> `MenuItem.selection` already describes and nothing has been able to exercise.
> **Constraint — [REQ-A11Y-001](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation) and
> [REQ-A11Y-003](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation).** A multi-select grid MUST be
> operable from the keyboard — `Shift`+arrow extends, `Ctrl`+`Space` toggles — and MUST declare
> `aria-multiselectable`, with `aria-selected` on every row rather than only the focused one.
> Adding mouse multi-select without the keyboard equivalent would make a feature reachable only
> by pointer, which REQ-A11Y-001 forbids.
> **Constraint:** the protocol's `select` message changes shape, from one hash to a list. The
> webview is not trusted input ([REQ-ARC-030](../../REQUIREMENTS.md#33-webview-contract)), so the list MUST be bounded and
> shape-checked at the seam exactly as the single hash is today.
> **Acceptance:** Click a commit, `Ctrl`-click a second, right-click: **Compare Versions** is
> enabled and opens the comparison of those two. With one selected it is disabled and says why.
> `Shift`-click selects the range between.
> **Tests:** `UT-LOG-116`, `IT-LOG-116`, (planned) `E2E-LOG-116`

> **REQ-LOG-117 (MUST)** — Two selected commits show what differs between them
> **Observed (v0.2.0):** *"when I select 2 commits, I expect in the details popover to show
> the diff in files between these 2 commits."*
> **Measured:** `details()` computes its file list from `[primary]` whenever the selection is
> not `many` — and for a two-commit selection `primary` is the *right* commit alone. So two
> selected commits would show one commit's changed files, which is neither commit's answer to
> the question being asked.
> **Requirement:** With exactly two commits selected, the details pane MUST list the files that
> differ **between** them — `git diff <left> <right> --name-status` — and MUST say which two it
> is comparing. Selecting a file there MUST open that comparison, not either commit's own diff.
> **Relationship to [REQ-LOG-053](../../REQUIREMENTS.md#65-commit-details-pane):** that requirement governs *more than two*, where
> there is no single pair to diff and the union of their files is the honest answer. Two is the
> case where a diff exists, and this is that case.
> **Constraint:** the two commits need not be ancestor and descendant. `git diff A B` is
> symmetric about the working question — what changed from A to B — and MUST NOT be presented as
> "the commits between them", which is a different query and a different answer.
> **Acceptance:** Select two commits ten apart: the pane lists the files differing between them,
> names both, and clicking one opens that file's comparison across the pair.
> **Tests:** (planned) `UT-LOG-117`, (planned) `IT-LOG-117`

#### 29.6.5 Reaching blame, and reading it

> **REQ-BLM-020 (MUST)** — Blame is reachable from the line numbers
> **Observed (v0.2.0):** *"I expect when right clicking the line numbers, to get an option to
> toggle GongJuBao Blame."*
> **Measured:** `editor/lineNumber/context` exists in the running workbench and this extension
> already contributes four entries to it — Rollback This Change, Show Diff for This Change,
> Copy Previous Content, Stage This Change. Blame is not among them, and `gongjubao.annotate`
> is reachable only from the palette and the editor submenu.
> **Requirement:** The line-number context menu MUST carry an entry that toggles this
> extension's annotations, named so it cannot be mistaken for VS Code's own or another
> extension's, and it MUST read as a toggle — naming the state it moves to.
> **Acceptance:** Right-click a line number in a tracked file: the menu offers **GongJuBao: Blame**
> when annotations are off and **GongJuBao: Hide Blame** when they are on (where other
> extensions' entries sit beside ours the entry names us; everywhere else it is *Blame*, DESIGN.md
> D10 B; *Annotate with GongJuBao* and *Hide Annotations* before).
> **Tests:** (planned) `UT-BLM-020`, `E2E-BLM-020`, `IT-BLM-020`

> **REQ-BLM-021 (MUST)** — One annotation per run of lines, not one per line
> **Observed (v0.2.0):** *"gongjubao blame needs to be more concise. 2 lines with the same
> change shall only display the first one, and then with an graphical indicator to until the
> last one it belongs to."*
> **Requirement:** Consecutive lines attributed to the same commit MUST carry the annotation
> **once**, on the first line of the run, and the remaining lines of that run MUST show that
> they belong to it by the annotation column's own **continuous background band**, in the
> annotation's colour family: no text, no gap between one line and the next, one uniform
> colour for the whole run, ending where the next annotation starts. The band MUST be visually
> distinct from an annotation and MUST NOT be a repeat of it.
> the continuation indicator is no longer a
> glyph; it is the band above.
> **Constraint:** the band is drawn in the annotation **column**. In
> `blame.presentation: pane` the annotations are a text document, where no band can be drawn,
> so the pane keeps `│` inside a run and `╵` on its last line; the report was about the
> column.
> **Rationale:** a file whose last change touched two hundred consecutive lines currently
> repeats the same name and date two hundred times, which is two hundred lines of noise
> obscuring the one boundary that carries information — where one commit's work stops and
> another's starts.
> **Constraint:** the run is defined by the commit, not by the annotation text — two commits by
> the same author on the same day render identically and are still two runs.
> **Constraint:** [REQ-BLM-002](../../REQUIREMENTS.md#101-core)'s uniform width is unaffected: the annotation column
> keeps one width, and the continuation band occupies it.
> **Acceptance:** A file whose first fifty lines came from one commit shows that commit's
> annotation on line 1, and lines 2–50 carry the band and no text, with no visible break
> between them, in one colour; the band ends where the next commit's annotation begins.
> **Tests:** `UT-BLM-021`, `E2E-BLM-021`, (planned) `IT-BLM-021`

> **REQ-BLM-022 (MUST)** — An author is one colour, and it is the theme's
> **Observed (v0.2.0):** *"each Author name shall be a different color, use theme color
> palletes for this. each Author with the same name shall be the same color."*
> **Requirement:** Each author MUST be rendered in a colour drawn from the extension's
> contributed palette, and the same author MUST always get the same colour — within a file,
> across files, and between sessions. The mapping MUST be a pure function of the author's
> identity, so nothing needs to be stored and two windows agree without talking.
> **Constraint:** [REQ-A11Y-010](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation) allows no literal
> colours, so the palette is contributed colour ids and nothing else. `LANE_COLOUR_IDS` already
> is such a palette, six wide, and is the thing to reuse rather than a second one beside it.
> **Constraint:** [REQ-A11Y-004](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation) — colour may not be
> the only carrier. The author's name is present in full beside the colour, so the colour is
> reinforcement; it MUST NOT become the only way to tell two authors apart.
> **Constraint:** more authors than colours is the normal case, so the mapping collides by
> design. It MUST collide *stably* rather than reassigning, and the requirement does not claim
> two colours mean two authors.
> **Acceptance:** Blame the same file twice and every author keeps their colour. Two files
> sharing an author show that author in the same colour. Switching theme restyles without a
> reload, per [REQ-A11Y-011](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation).
> **Tests:** `UT-BLM-022`, (planned) `IT-BLM-022`

> **REQ-BLM-023 (MUST)** — The annotation shows the name and the date; the rest is on hover
> **Observed (v0.2.0):** *"in the GongJuBao blame, don't show the hash by default. make this
> configurable in the config. Same with the time. Show the time and hash when you hover over the
> name and date."*
> **Requirement:** The annotation MUST show the author and the date by default, and MUST NOT
> show the commit hash or the time of day. Two settings MUST govern them —
> `blame.showHash` and `blame.showTime`, both booleans defaulting to `false` — and both MUST
> take effect without a reload. The hover over an annotation MUST carry the full commit
> identity whatever the settings say: the hash, the time, the author, the committer and the
> subject.
> **Rationale:** the annotation column is subtracted from the width of the code beside it, so
> everything in it is paid for by the text the user came to read. A hash nobody reads costs
> eight characters on every line.
> **Acceptance:** With the defaults, no annotation contains a hash or a time. Hovering shows
> both. Turning `blame.showHash` on adds it to every annotation without a reload.
> **Tests:** `UT-BLM-023`, `IT-BLM-023`, `IT-BLM-005`

> **REQ-BLM-024 (MUST)** — The annotation's own actions include copying what it identifies
> **Observed (v0.2.0):** *"get an option to copy the commit details or the hash when right
> clicking the blame section in a line."*
> **Requirement:** Copying the hash and copying the commit details MUST both be reachable from
> the line an annotation is on. [REQ-BLM-010](../../REQUIREMENTS.md#102-interaction) already requires **Copy Revision
> Number** among the annotation's actions; **Copy Commit Details** joins it, and both MUST be
> reachable without first opening the commit anywhere else.
> **Constraint, and it changes what can be delivered:** the annotation is a `before` decoration
> attached to the first character of the line — it is *not* an element, and VS Code contributes
> no context menu to a decoration. A right-click on the annotation text therefore opens the
> **editor's** context menu, not the annotation's. So these entries live in the editor and
> line-number menus, gated on annotations being visible, and act on the line under the cursor.
> That is an approximation of what was asked for, and it is the closest the platform allows. (The README
> disclosure of [REQ-PKG-031](../../REQUIREMENTS.md#244-first-run-experience) that was to say so is withdrawn,
> 2026-12-06.)
> **Acceptance:** With annotations shown, the line-number menu offers **Copy Revision Number**
> and **Copy Commit Details**, both acting on the annotated line, and both work on a line whose
> commit is a boundary commit.
> **Tests:** (planned) `UT-BLM-024`, (planned) `E2E-BLM-024`, `IT-BLM-020`, `IT-BLM-024`

#### 29.6.6 Signed commits, seen at a glance

> **REQ-LOG-115 (MUST)** — A signature is visible without opening anything
> **Observed (v0.2.0):** *"when a commit is signed. put a small lock next to the hash, do the
> same in the Log window, and also make a slight green tint in the background of signed commits
> and slight red tint in unsigned commits (in the log window only)."*
> **Requirement:** A commit whose signature verifies MUST carry a lock indicator beside its
> hash, in the log and in blame's hover. The log MUST additionally tint the row's background:
> a signed row toward the theme's success colour, an unsigned one toward its error colour, both
> slight enough that the row's text keeps
> [REQ-A11Y-005](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation)'s contrast.
> **Constraint — [REQ-A11Y-004](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation).** The tint may not
> be the only carrier: the lock is what says "signed", and the tint reinforces it. A user who
> cannot distinguish the two tints loses nothing that the lock does not still tell them.
> **Constraint — a signature has more than two states.** `git log %G?` reports good, bad,
> unknown-key, expired, revoked and *none*, and collapsing six into two would call a **bad**
> signature "unsigned" — which is the one case where saying nothing is dangerous. So: the lock
> is shown only for a verified-good signature, a bad or revoked signature gets its own
> indicator and the error tint, and *unsigned* is the ordinary case.
> **Open question, and it is the reporter's to settle:** tinting every unsigned commit red
> means most repositories render almost entirely red, since most commits everywhere are
> unsigned — which is a warning that stops being read on the first screen. This requirement
> therefore ships the tint **behind a setting, `log.signatureTint`, defaulting to off**, with
> the lock always on. If the reporter wants it on by default, that is a one-line change to the
> catalogue and this note records that it was a decision rather than an oversight.
> **Acceptance:** In the log, a signed commit shows a lock beside its hash. With
> `log.signatureTint` on, signed rows are tinted toward success and unsigned toward error, and
> every row's subject still meets contrast. A commit with a bad signature is never shown as
> merely unsigned.
> Reported: *"in the log window the
> hashes should be aligned, so the lock shall be after the hash, so all is always in line."* So in the log the lock,
> and every other signature mark, MUST come **after** the hash, inside the Hash column, so that every hash starts at
> the same x (REQ-LOG-020).
> **Tests:** `UT-LOG-115`, `IT-LOG-115`, `E2E-LOG-115`, `IT-PERF-114`

#### 29.6.7 What could not be reproduced, and is therefore still open

> **REQ-DIF-044 (MUST)** — The comparison a user asks for opens, or says why
> **Observed (v0.2.0):** *"when I right click in the Commit window on the MAINTAINERS file and
> select 'show diff' I get an unexpected error"* and *"when unstaged, show staged version also
> creates an unexpected error"*.
> **Not reproduced, across eight routes** — see this section's preamble for exactly which, and
> `IT-CMT-022` for the sweep that runs them. The commands open the correct documents on the
> reporter's own repository in the reported state. The remaining difference is the click.
> **Requirement:** No comparison this extension offers may fail with an unhandled error. Where
> a comparison cannot be produced — a document the platform already holds under another
> spelling, a revision that does not resolve, a file too large to diff — the extension MUST
> report which comparison failed and why, in its own words, and MUST leave what was on screen
> alone.
> **Constraint:** this supersedes nothing and removes nothing; it is the guard that turns the
> class of failure the reporter met into a message rather than a stack trace, whether or not
> the underlying cause is found first.
> **Note:** the `ModelService: Cannot add model because it already exists!` failure recorded
> against `IT-DIF-001` since WP-1.9 is the same class and is now on its **ninth** unreproduced
> route. It stays recorded rather than closed.
> **Acceptance:** Every comparison command, tried on a deleted file, an unresolvable
> revision and a file above the size limit, either opens or reports which comparison failed
> and why; no unhandled-error notification appears and what was on screen stays.
> **Tests:** (planned) `IT-DIF-044`, (planned) `E2E-DIF-044`, `UT-DIF-044`


### 29.7 The hunk menu that does not know which way the change goes

Reported against v0.2.0, driving the log. One observation, and establishing what already
exists changed what it asks for.

**The reporter's route:** select two commits in the log, invoke **Compare Versions**
([REQ-DIF-042](#2914-reviewing-a-change-as-a-whole)), and right-click a changed block in the diff that
opens.

**What is already there, verified in the manifest and the source before anything was written
here.** `gongjubao.applyHunk` and `gongjubao.revertHunk` exist, are registered in
`extension.ts`, and are contributed to `editor/context` through the **Git** submenu
(`gongjubao.git`, group `3_change`), gated on `resourceScheme == gongjubao-git` — which is
the scheme both sides of a two-commit comparison carry. `applyHunkFromDiff` takes the hunk
under the cursor, builds a one-hunk patch from it, and runs `git apply --check` before
`git apply`, so a working tree that has moved on is refused rather than half-patched.

So the affordance the report asks for is **present and reachable**, and three things about it
are wrong:

1. **Both directions are always offered.** *Apply This Hunk* and *Revert This Hunk* appear
   together on every hunk, in every comparison, regardless of whether the change is already in
   this branch. The user is asked to work out which one their situation calls for — which is
   the decision the report says the tool should be making.
2. **A change that is already applied is reported in git's words, not in the user's.** The
   refusal path prints `lastLine(stderr)` — *"error: patch does not apply"* — which is true and
   says nothing about the reason the reporter cares about.
3. **They are two clicks deep, under a submenu labelled `Git`.** Enough on its own to explain a
   report that reads as "I expect to see an option", written by someone looking at a menu that
   has one.

#### 29.7.1 The direction the comparison implies

> **REQ-DIF-045 (MUST)** — A hunk is offered the one action its position in history allows
> **Observed (v0.2.0):** *"now when right clicking on a green/red block, I expect to see an
> option for 'revert this change' (if this change is from behind my current HEAD) and an option
> for 'apply this change' for commits ahead or in a different branch than where my current HEAD
> is"*.
> **Requirement:** In a comparison between two revisions, the hunk context menu MUST offer
> **Revert This Hunk** when the change is already in `HEAD`'s history, and **Apply This Hunk**
> when it is not. The action that does not apply MUST NOT be shown.
> **How the side is decided, and it is not "the commit".** A two-commit comparison has no single
> source commit — a hunk is the difference between two trees. The deciding revision is the
> comparison's **right-hand side**, the one whose content the green lines come from: if that
> revision is an ancestor of `HEAD` (`git merge-base --is-ancestor <right> HEAD`), its changes
> are already in this branch and the sensible action is to take one back out; if it is not an
> ancestor — a commit ahead of `HEAD`, or a tip on another branch — its changes are not here yet
> and the sensible action is to bring one in.
> **Amended at the entry-point sweep: the pair must run oldest → newest.** "The side the green
> lines come from" only answers this requirement's question when the comparison is ordered that
> way, and two entry points took the order a person clicked in instead — `Compare Versions` over
> two hand-picked revisions, and the history view's own two-revision compare. Given the newer
> revision first, the rule read the *older* one as the right-hand side and offered **Apply This
> Hunk** for content the working tree already held. Every comparison built from history MUST
> therefore put the older revision on the left, decided by `git merge-base --is-ancestor`; where
> neither is the other's ancestor — two tips of diverged branches — the given order stands.
> **And the menu's sides MUST be read in the multi-file editor too, wherever one still opens.**
> No comparison command opens it since [REQ-DIF-042](#2914-reviewing-a-change-as-a-whole)
> moved the file list into the Changes view, but Update Project's *View Commits* does
> ([REQ-DIF-005](../../REQUIREMENTS.md#81-reuse-the-native-diff-editor)): a `TabInputTextMultiDiff`, whose rows each
> hold their own pair. Reading only `TabInputTextDiff` left that editor with no sides at all,
> so it offered both actions and neither worked.
> **Constraint — what decides the menu is a context key, not the commit.** `editor/context` is
> evaluated against `when` clauses, which cannot see a hunk. The direction MUST therefore be
> published as a context key, recomputed when the active comparison changes; one
> `merge-base --is-ancestor` per comparison, not per hunk, so the cost does not scale with the
> size of the diff.
> **Withdrawn, and the reason is recorded rather than the constraint quietly dropped.** This
> requirement first asked for both actions to be reachable without opening a submenu, on the
> strength of a report written by someone who had the menu open and did not find them. That
> contradicts [REQ-EDT-040](../../REQUIREMENTS.md#175-editor-context-menu), which requires the editor context menu
> to carry **a single Git submenu** rather than a row of loose entries, and which `IT-EDT-040`
> asserts. Implementing it broke that test, which is the gate doing its job. The existing
> requirement wins: a menu that grows an entry per feature is the thing REQ-EDT-040 exists to
> prevent, and one report of a missed entry does not outweigh it. What this requirement
> delivers instead is that only **one** of the two is ever in that submenu, so the entry that
> is there is the one that applies — which removes the choice the report was really about.
> **Acceptance:** With `HEAD` on `main`: comparing two commits both on `main` offers *Revert
> This Hunk* and not *Apply This Hunk*; comparing `main` against a commit on a branch not merged
> into `HEAD` offers *Apply This Hunk* and not *Revert This Hunk*. A comparison whose right-hand
> side is the working tree or the index offers both, as before. Both resolve without a per-hunk
> git call.
> **Tests:** `UT-DIF-045`, `IT-DIF-045`, `E2E-DIF-045`

#### 29.7.2 A change that is already where it is going

> **REQ-DIF-046 (MUST)** — Already applied is said in those words
> **Observed (v0.2.0):** *"Once a change has been applied/reverted, this option should be
> grayed out for this change, or thow an information box telling us 'this change was already
> applied/reverted'"*.
> **Requirement:** When the offered action cannot be carried out because the working tree
> already holds the result, the extension MUST say so — *"This change is already applied."* or
> *"This change is already reverted."* — as an information message, and MUST NOT surface git's
> `patch does not apply` for this case. A refusal with any other cause keeps git's own wording,
> which names the file and the line.
> **How the two are told apart.** The state is read from git rather than remembered: the forward
> patch is offered to `git apply --check` and the reverse to `git apply --check -R`. Forward
> fails and reverse succeeds — the change is already in the tree. Both fail — the file has moved
> on for some other reason, and that is the case that keeps git's words. This is the check
> `applyHunkFromDiff` already runs; what is new is running the other one before choosing what to
> say.
> **On greying out, which the report offers as the alternative.** Disabling the entry instead is
> possible and is **not** required here: it needs the per-hunk state before the menu opens,
> which means a `git apply --check` for the hunk under the cursor on every cursor movement.
> [REQ-PERF-012](#2951-what-the-user-asked-for-first-is-what-finishes-first) is the precedent
> for not spending that on something the user has not asked for yet. The message is produced on
> invocation, where the check is already being run and costs nothing extra.
> **Acceptance:** Apply a hunk, then invoke the same action on it again: an information message
> naming it as already applied, and no error. Edit the file so the hunk no longer fits, then
> invoke it: git's own message, not this one.
> **Tests:** `UT-DIF-046`, `IT-DIF-046`

### 29.8 Five reports against v0.3.0, and three of them are already built

Reported within two hours of the v0.3.0 release. **Each was traced
into the code before anything was written here, and that changed what three of them ask
for**: the substance already exists and is reachable from nowhere, which is a different
package from building it.

Two more reports are not here. One did not reproduce — the Settings editor adds the item and
persists it, which `E2E-SET-001` now asserts with the reporter's own glob — and the other's cause was
named by its own diagnostic and fixed under the requirements it already had.

#### 29.8.1 Blame that does not sit in the text

> **REQ-BLM-025 (SHOULD)** — Annotations outside the line's own text
> **Observed (v0.3.0):** *"annotate with gongjubao should annotate like the 'Just Blame:
> Toggle git blame' extension. and not inline with the code if possible. and each user shall
> have a different color if possible"*.
> **What is already built, and it answers half the report.**
> [REQ-BLM-003](../../REQUIREMENTS.md#101-core)'s `blame.colorMode` already offers `author`, which gives every
> author their own colour from `authorColour(email)`; the default is `order`, by recency. The
> second half of the report is a setting away, and the first half is not.
> **Why "like Just Blame" cannot deliver the first half.** That extension renders with a
> `before` attachment carrying `margin: '0 0.5em 0 0'` — read from its `BlameManager`, not
> assumed — which is the same technique [REQ-BLM-002](../../REQUIREMENTS.md#101-core) mandates here and pushes the
> code right exactly as ours does. Copying it changes the column's *content*, never its
> position.
> **Requirement:** The extension SHOULD offer at least one annotation mode that leaves the
> line's own text where it is, and the mode in use MUST be a setting rather than a rebuild.
> `blame.colorMode: author` SHOULD be reachable from the same place, so "a colour per author"
> is not a search through the whole settings list.
> **Constraint — the platform bounds this and the bound must be measured, not assumed.**
> VS Code offers no text gutter: `gutterIconPath` takes an image and the gutter's width is
> not controllable, being sized by the line-number column. Whether a date and an author fit
> there legibly MUST be established in a running window **before** either route is committed
> to. The alternative that certainly fits is a second, scroll-synchronised pane driven by
> `onDidChangeTextEditorVisibleRanges`, which costs an editor group.
> **Acceptance:** With the chosen mode on, a line's first character sits at the same column
> as with annotations off, and `blame.colorMode: author` gives two authors two colours.
> **Tests:** `UT-BLM-025`, `IT-BLM-025`, `E2E-BLM-025`

#### 29.8.2 The Commit container's icon

> **REQ-PKG-027 (SHOULD)** — The activity bar icon is the product's own
> **Observed (v0.3.0):** *"the checkmark is not a fun icon for the commit tab. make an icon
> which is based on the gongjubao logo"*.
> **Requirement:** The `gongjubao-commit` view container SHOULD carry an icon derived from
> the extension's own logo rather than the `$(check)` codicon it borrows today, so the
> container is identifiable at a glance among the built-in ones.
> **Constraint:** [REQ-PKG-002](../../REQUIREMENTS.md#241-manifest) forbids SVG for the
> *extension* icon and in `README.md`, `CHANGELOG.md` and the manifest badges. A view
> container icon is neither, but `vsce package` is the arbiter and MUST be run before the
> asset is committed to. The icon MUST read at 24 px in both the light and dark themes, which
> a photograph-like PNG of a logo does not.
> **Acceptance:** `vsce package` succeeds and `tools/check-vsix.mjs` still reports a file list
> matching the snapshot, with the icon among it.
> **Tests:** `UT-PKG-027`

#### 29.8.3 Filtering the log by more than one thing at a time

> **REQ-LOG-118 (SHOULD)** — Pickers for the filters that already combine
> **Observed (v0.3.0):** *"you should be able to filter for git branches, matching regex or
> exact name … multiple strings to match … a drop down list with checkboxes, so you can select
> multiple ones. The same thing should be able for users … Then you need to be able to select
> changes within a time frame which you can provide using a date-time-picker. all these
> options need to have icons in the Log window. all these filters have to work on top of each
> other, not exclusively"*.
> **What is already built.** `LogFilters` carries `branches`, `excluded`, `users`, `since`,
> `until`, `paths`, `text` with `regex` and `matchCase`, and
> [REQ-LOG-030](../../REQUIREMENTS.md#63-filters) already requires them to combine **conjunctively** — the last
> sentence of the report is the behaviour the extension has. What is missing is the way in:
> `gongjubao.filterByBranch` and the text field are the whole of the surface.
> **Requirement:** Each filter dimension SHOULD be settable from the Log window's own toolbar,
> with an icon per dimension, and each picker SHOULD accept **more than one** value:
> branches and users as a multi-select list with checkboxes, dates as a range. Branches SHOULD
> be offered newest-activity first and users alphabetically, because that is the order in
> which either is looked for.
> **Constraint — what the platform gives and what it does not.** `showQuickPick` with
> `canPickMany` is a checkbox list and is the multi-select this asks for. **There is no
> date-time picker in the VS Code API**: a date range is an input box, and the requirement is
> met by accepting what `git log --since` accepts — including `2 weeks ago` — and saying so,
> not by drawing a calendar in a webview.
> **Acceptance:** Selecting two branches and two authors and a date range shows commits
> matching all three conditions, and removing one chip leaves the other two in force.
> **Tests:** `UT-LOG-118`, `IT-LOG-118`, (planned) `E2E-LOG-118`

#### 29.8.4 Sixty-nine settings, and the three anyone changes

> **REQ-SET-013 (SHOULD)** — The settings a user reaches for come first
> **Observed (v0.3.0):** *"the settings are very detailed. there are a lot of options! to be
> user friendly, add the ones that are most likely to be changed at the top very prominent and
> hide the others under an extended options collapsible if possible"*.
> **Requirement:** The manifest SHOULD present its settings in more than one group, with the
> commonly changed ones first and the rest behind a later, plainly named group, so the
> Settings editor's own table of contents does the work.
> **Constraint — the shape the platform actually offers.** VS Code has **no collapsible
> "advanced" section**. What `contributes.configuration` accepts is an *array* of groups, each
> with its own `title` and `order`, rendered as separate entries in the settings tree. That is
> the mechanism, and the requirement is met by it rather than by anything resembling the
> report's wording. Changing the shape MUST NOT change any setting's id, type, default or
> scope: [REQ-SET-010](../../REQUIREMENTS.md#191-contribution-rules)'s catalogue is the contract, and
> `tools/manifest.mjs` reads `contributes.configuration.properties` as a single object today,
> so the gates move with the manifest or the move is not made.
> **Acceptance:** Every id in [the setting catalogue](../../REQUIREMENTS.md#192-the-setting-catalogue) still resolves with its declared type, default and scope,
> and the Settings editor lists the groups in the declared order.
> the groups are by area, not common and advanced: Review,
> Repositories, Commit, Push and Update, Fetch, Branches, Log, History, Blame, Diff, Merge, External Tools, each a
> table-of-contents entry of its own; "the settings a user reaches for" are on the welcome page's *Start here*
> (REQ-SET-042). The setting ids, types, defaults and scopes do not change.
> `openOnRemote.*` leave
> Log for a group of their own, **Open on Remote**, after History.
> **Tests:** `UT-SET-013`

#### 29.8.5 Opening a file on its remote

> **REQ-EDT-052 (MUST)** — The remote commands are reachable
> **Observed (v0.3.0):** *"when selecting a file by right click or when selecting some code
> in the editor window, there should be an option to 'Show on remote' … Either the file, or
> the file and showing explicitly the selected lines. This option should be possible for
> Github/Gitlab/Bitbucket (onpremis and cloud)"*.
> **This asks for something that is already built.** `gongjubao.openOnRemote` and
> `gongjubao.copyLinkToRemote` are registered, and `core/history/remote-url.ts` resolves
> GitHub, GitLab, Bitbucket and Azure DevOps — cloud and self-hosted alike, because the origin
> is taken from the remote rather than matched against a list of public hostnames — and builds
> a line-range fragment from the selection ([REQ-EDT-050](../../REQUIREMENTS.md#175-editor-context-menu)).
> **What is wrong is that nothing can reach them.** Neither command appears in any menu, and
> neither has a `commandPalette` entry, so the only way to invoke either is programmatically.
> **Requirement:** Both commands MUST appear in the editor context menu and on a file in the
> Explorer and the changes tree, through the single **Git** submenu
> [REQ-EDT-040](../../REQUIREMENTS.md#175-editor-context-menu) requires, and MUST be gated so they are absent where
> the file has no remote — [REQ-EDT-051](../../REQUIREMENTS.md#175-editor-context-menu) already forbids guessing
> one.
> **Acceptance:** Right-clicking a tracked file with a GitHub `origin` offers *Open on Remote*;
> selecting lines first produces a URL carrying that range.
> **Tests:** `IT-EDT-052`, (planned) `E2E-EDT-052`

### 29.9 Three more against v0.3.0, and one of them may already be fixed

Three reports. **The third is not specified here on purpose**: the most likely cause is
the discovery ceiling's, and a requirement written before that is ruled out would be a requirement for a
defect that no longer exists. See its package's `Found` entry.

#### 29.9.1 The Repositories view has no order

> **REQ-TW-023 (SHOULD)** — Repositories are listed in a stable, readable order
> **Observed (v0.3.0):** *"repositories need to be ordered by name in the Repositories
> window in the Git tab"*.
> **Requirement:** The Repositories view SHOULD list its rows ordered by the label it shows,
> compared with the user's locale, so the order is the one a reader would put them in.
> **Constraint — order by what is displayed, not by what is stored.** The registry is already
> sorted by absolute path and the view shows `identity.label`, which is the workspace-relative
> identity ([REQ-GIT-031](../../REQUIREMENTS.md#44-nested-repositories-and-the-unified-working-set)) and not the path — so sorting the registry
> harder would not move a single row. The rows reach the view in *discovery walk* order today,
> which is neither.
> **Acceptance:** With repositories labelled `zebra`, `alpha` and `Mango`, the view lists
> `alpha`, `Mango`, `zebra`, and the order survives a rescan.
> **Tests:** `UT-TW-023`

#### 29.9.2 Which repository a changed file belongs to

> **REQ-GIT-038 (SHOULD)** — Repository identity is visible without hovering — **superseded 2026-12-12, by
> [REQ-CMT-102](#2939-repository-roots-in-the-changes-view)**
> **Observed (v0.3.0):** *"the commit entries are already tree based, but they currently
> don't reflect to which Repository each item belongs to"*.
> **What it said:** where a workspace has changes in more than one repository, each row of the
> changes tree SHOULD show its repository without a hover, as a decoration and never as a
> level; with changes in one repository, no row is decorated. The text on each file row
> showed the name twice (*workspace · workspace*), because the row's description and its
> repository badge both added it.
> **Superseded by:** a later decision: the repository is a root row, with
> one repository too (REQ-CMT-102), so a file row carries no repository name and no badge.
> **The id is kept, not deleted:** the unit test `UT-CMT-076` names it. Nothing here governs;
> REQ-CMT-102 carries the obligation.
> **Tests:** `UT-CMT-076`: it tests that the badge is gone and a file row carries no repository name.

#### 29.9.3 Branching from where the changes are

> **REQ-BRN-071 (SHOULD)** — Branch actions reach the repositories a change belongs to
> **Observed (v0.3.0):** *"make it possible to change a branch/create a new branch, for the
> changes belonging to these repositories. also this needs an visual indicator for which
> branch is currently used"*.
> **What is already there.** `gongjubao.createBranch` and `gongjubao.switchBranch` exist
> and take a repository, and the Repositories view already shows each row's current branch in
> its description. Neither is reachable from the changes tree, which is where a user looking at
> their changes is.
> **Requirement:** From a row in the changes tree, it SHOULD be possible to create a branch in,
> or switch the branch of, the repository that row belongs to — dispatched by content in the
> sense [REQ-GIT-034](../../REQUIREMENTS.md#44-nested-repositories-and-the-unified-working-set) already requires, so a selection spanning two
> repositories acts on both and says so before it does. The current branch SHOULD be visible
> from that surface too, so the action is taken with it in view.
> **Constraint:** switching a branch with uncommitted changes is
> [REQ-BRN-021](../../REQUIREMENTS.md#113-checkout)'s territory and its answer stands — this adds a way in, not a
> second policy.
> **Acceptance:** With changes in two repositories selected, *Create Branch* offers to create
> in both, names both before doing it, and the result is two branches.
> **Tests:** `UT-BRN-071`, `IT-BRN-071` (a folder row)

#### 29.9.4 A restored editor keeps its history

> **REQ-HIS-034 (MUST)** — Following survives the repositories arriving late
> **Observed (v0.3.0):** *"when reloading the developer window, or closing and opening
> vscode, the already opened files will not show the file history"*.
> **The cause, traced before this was written.** `HistoryView.followActive` resolves the
> active editor through `RepositoryManager.locate`, which answers `undefined` until discovery
> has produced a repository — and on a reload the view resolves and follows while the first
> scan is still running. The following tab is then set to *nothing*, and the only things that
> call `followActive` again are a change of active editor and a change of the view's own
> visibility. Neither happens: the editor VS Code restored is already active and does not
> change, so the history stays empty until the user switches to another file and back.
> **Requirement:** A view that follows the active editor MUST re-resolve it when the set of
> repositories changes, so a file open before discovery finished is followed once it can be.
> This MUST NOT re-run the walk for a view nobody is looking at:
> [REQ-HIS-022](../../REQUIREMENTS.md#93-browsing-a-repository-at-a-revision)'s guards stand, and the re-resolution is
> subject to them.
> **Acceptance:** Open a file's history, reload the window, and the restored editor's history
> is shown without touching another editor first.
> **Tests:** `UT-HIS-034`, (planned) `IT-HIS-034`

### 29.10 Verification as the host sees it

#### 29.10.1 The badge a hosting service shows

> **REQ-LOG-119 (SHOULD)** — Signature verification as the remote reports it
> **Observed (v0.3.5):** *"For verification of signatures, you should be able to use the
> same services as open on remote, gitlab, github, bitbucket. Use the same setting if
> possible"*.
> **What shipped instead, and why it is not this.** REQ-LOG-118's filter asks **git**, which
> answers offline, on a private repository, with no account and no rate limit — but its
> "verified" means *this machine trusts the signing key*, which is a different claim from the
> badge a hosting service shows. The reporter chose local first with host verification as its
> own package, once the costs below were established.
> **Measured before this was written, because it decides whether the feature is possible:**
>
> | host | how verification is available | one page of 1 000 rows |
> |---|---|---|
> | GitHub | `verification` object on each entry of list-commits | ~10 requests |
> | GitLab | only `GET /projects/:id/repository/commits/:sha/signature` | **1 000 requests** |
> | Bitbucket Cloud | no documented per-commit verification API | not possible |
> | Azure DevOps | **not checked** — must be, before it is promised |
>
> **Requirement:** Where the remote is a host whose API can answer it, a commit's verification
> state as *that host* reports it SHOULD be available, and MUST be distinguishable from git's
> own answer rather than merged into it — they disagree, and a badge claiming the host verified
> something it did not is worse than no badge.
> **Constraint — this would be the extension's first network call, ever.** There are zero
> runtime dependencies and no HTTP client in `src/`; all network today is the git binary using
> the user's own credentials, and [REQ-SYN-002](../../REQUIREMENTS.md#121-fetch) already forbids
> prompting for them. So it MUST be off unless asked for, MUST NOT run in an untrusted
> workspace, MUST NOT block a page of log on a request, and MUST degrade to git's own answer
> when offline, rate-limited or unauthenticated.
> **On "the same setting":** there is none to reuse. The host is *derived* from the remote URL
> by `parseRemote`, which is what makes self-hosted instances work, and that derivation is what
> this shares with [REQ-EDT-050](../../REQUIREMENTS.md#175-editor-context-menu). Authentication is the part with no
> precedent: VS Code has a built-in GitHub provider, and none for GitLab or Bitbucket.
> **Acceptance:** With a GitHub remote and a commit the host reports as verified, the log says
> so and says it is the host's answer; with the network unavailable, the log falls back to
> git's answer and no request is retried per row.
> **Tests:** `UT-LOG-119`, `IT-LOG-119`

#### 29.10.2 The keys git checks a signature against

> **REQ-LOG-137 (SHOULD)** — git checks signatures against keys that the settings name
> a setting for SSH allowed signers (a path or the lines). A
> setting for GPG public key files, in a private keyring of the extension. In a remote session, the companion reads
> key files on the local computer.
> **Background:** git checks an SSH signature against `gpg.ssh.allowedSignersFile` and a GPG signature against the
> GPG keyring, on the machine where git runs. In WSL, a container or over SSH, that is the remote machine. Measured
> on git 2.56: without an allowed-signers file, `%G?` gives `N` for an SSH-signed commit. Thus the Log shows it as
> unsigned. A GPG-signed commit whose key is not in the keyring gives `E`.
> **Requirement:** `gongjubao.signatures.allowedSigners` (string, default empty) SHOULD take a path to an
> allowed-signers file or the allowed-signers lines. `gongjubao.signatures.gpgKeyFiles` (string array, default empty,
> at most 16) SHOULD take paths to GPG public key files. Both are `restricted` and `machine` scope.
> - The extension MUST give the keys to git only for its own reads that check a signature. Such a read has a `%G`
>   format or `--show-signature` among its options, before `--end-of-options` or `--`. The extension MUST NOT give
>   the keys to a command that changes the repository. It MUST NOT write the git config of the user or `~/.gnupg`.
> - SSH: the extension MUST write one allowed-signers file in its storage. The file MUST hold the allowed signers
>   of the user (the global `gpg.ssh.allowedSignersFile`, when set and readable), then the keys of the setting.
>   git MUST get it as `-c gpg.ssh.allowedSignersFile=<file>`.
> - GPG: the extension MUST import the public keys into a keyring in its storage, and MUST NOT start an agent. It
>   MUST trust only those keys. git MUST check a signature with the keyring of the user first. Only for a commit
>   that gives `E` MUST it ask again with the private keyring (`GNUPGHOME=<keyring>`). The other answers of the
>   user (`G`, `U`, `B`, `X`, `Y`, `R`) stand.
> - The extension MUST read a path on the machine where git runs, and `~` MUST be the home on that machine. It
>   MUST read only an absolute path, never a UNC or device path on Windows. It MUST read only a regular file of
>   1 MiB or less, and a FIFO MUST NOT block. It MUST use only key content. Key content is allowed-signers lines,
>   or GPG public key data. Each allowed-signers line that is not blank or a comment MUST have a key. The packet types
>   of OpenPGP that it MUST accept are: public key, public subkey, user ID, user attribute, signature, trust and
>   marker. It MUST refuse a file with a packet of a different type. Text MUST NOT be before or after the armour. The extension MUST remove a UTF-8 byte order mark. It MUST NOT
>   use a UTF-16 file, and the log MUST tell the encoding. The log MUST tell a path that it cannot read.
> - In a remote session, files on the local computer MUST come only from two settings of the companion:
>   `gongjubaoCompanion.allowedSignersFile` and `gongjubaoCompanion.gpgKeyFiles`. Their scope is
>   `application`, and they are not synced. The companion MUST use only the value that the user sets, not a
>   default. The companion MUST NOT read a path from the settings of GongJuBao. A remote machine or a
>   repository can write them. The companion MUST send only key content. The remote side MUST check the
>   answer. It MUST use only entries for paths that the settings of the companion name, and MUST use the content
>   only as key data.
> - The extension MUST build the file and the keyring only in a trusted workspace. It MUST build them at start,
>   when the user trusts the workspace, and when a setting changes. It MUST NOT add a process per row. Each build MUST go into a new folder, and
>   MUST replace the previous one only when it is complete. The extension MUST remove the copy of a key file after
>   the import. A build MUST remove each build folder that no window touched for 10 minutes.
> - A batch that git cannot answer because of one commit MUST NOT lose the answers for the other commits.
> - With both settings empty, the argv and the environment of each read MUST be as before this requirement.
> - A file with several keys trusts each key in it. A `cert-authority` line trusts each certificate of that CA.
>   git does not compare the principal with the committer.
> **Acceptance:** an SSH-signed commit and a GPG-signed commit whose keys git does not know: `%G?` gives `N` and
> `E`. With the allowed-signers path, or the same lines, the SSH commit gives `G`. A commit signed by a key in the
> allowed-signers file of the user stays `G`. With the public key file in `gpgKeyFiles`, the GPG commit gives `G`,
> and the keyring of the user does not change. In a remote session, with the two settings of the companion, the
> companion sends the files and both commits give `G`. The companion does not read a path from the settings of
> GongJuBao.
> **Tests:** `UT-LOG-137`, `IT-LOG-137`

### 29.11 Four reports against v0.5.0, and two of them are one bug

Reported against the v0.5.0 pre-release, on a workspace of sixty-one
repositories that takes minutes to index. **Two of the four were traced to the same shape of
mistake and are separated here anyway**, because they are separate promises: one is about a
view that answers nothing, the other about a command that declines in silence.

#### 29.11.1 The followed file names its own repository

> **REQ-HIS-035 (MUST)** — Following a file carries the repository it was found in
> **Observed (v0.5.0):** *"the history window never posts any history anymore. was working
> in 0.4.0 … I see no error message in Output -> GongJuBao and no fatal in Output ->
> GongJuBao Git Console"*.
> **Traced, and it is not a regression in the history view — nothing in it changed between
> the two releases.** What changed is the *number of repositories the walk finds*:
> [REQ-GIT-039](#2963-the-commands-nobody-has-clicked)'s raised ceiling took
> that workspace from a handful to sixty-one. `followActive` resolves the active editor through
> `locate`, which answers with the repository, and then records only the **path**;
> `HistoryView.repository()` therefore falls back to
> [REQ-HIS-028](#2912-history)'s rule — *the one this view was pointed
> at, and with several and nothing to go on, none* — and `load()` returns at its first guard.
> With one repository in the window the fallback is right and the defect is invisible, which is
> exactly what "was working in 0.4.0" records.
> **Requirement:** Where a surface resolves a file to a repository, that repository MUST be the
> one the subsequent query runs in. Following the active editor MUST NOT fall back to inferring
> the repository from the window, and a history that cannot run MUST NOT render as an empty
> one — an empty list is the answer *"this file has no history"*, which is a different and
> untrue claim.
> **Acceptance:** In a window with two repositories, opening a tracked file in either one shows
> that file's history in the following tab.
> **Tests:** `IT-HIS-035`

#### 29.11.2 A command that cannot run says so

> **REQ-BLM-028 (MUST)** — Annotate reports why it did nothing
> **Observed (v0.5.0):** *"when loading the Repos (which takes time) requesting annotate with
> GongJuBao does nothing … and here it's just stuck, nothing happens"*.
> **Traced:** `BlameAnnotations.annotate` opens with `locate(...)` and `if (!target) return`.
> Before discovery has finished there is no repository to locate the file in, so the command
> completes successfully having done nothing, and the progress indicator it runs inside
> appears and vanishes within a frame.
> **Requirement:** A blame that cannot run MUST say which of the two reasons stopped it — the
> repositories are still being discovered, or this file is in none of them — and the first
> MUST be distinguishable from the second, because one is worth waiting out and the other is
> not. The manager MUST expose whether a discovery walk is in flight for this to be able to
> tell them apart.
> **Acceptance:** Invoking **Blame** on a file outside every repository
> shows a message naming that reason; invoking it during a walk names the walk.
> **Tests:** `UT-BLM-028`, (planned) `IT-BLM-028`

#### 29.11.3 One document's annotations are its own

> **REQ-BLM-027 (MUST)** — Clearing one file's blame leaves another's alone
> **Observed (v0.5.0):** *"when checking annotate with [the reference implementation], sometimes it just apears for
> a very short time and then is gone (but then I have to hide it to be able to annotate
> again)"*.
> **Traced:** the decoration types live in one map for the whole extension, and both `clear`
> and `render` dispose **all** of them. Annotating a second file, or clearing the first, erases
> every annotation on screen while each document's cached blame survives — so
> [REQ-BLM-020](#2965-reaching-blame-and-reading-it)'s context key still says the file is annotated, the next toggle
> clears rather than draws, and the user has to press it twice. The same map also loses a
> decoration type without disposing it whenever two documents produce the same appearance key,
> which is a leak of a platform resource.
> **Requirement:** Annotation state MUST be per document. Clearing or re-rendering one
> document's annotations MUST NOT dispose another's, and `isAnnotated` MUST agree with what is
> on screen for every document, not only the most recent one.
> **Acceptance:** With two files annotated, clearing one leaves the other's annotations drawn
> and its toggle still clears rather than redraws.
> **Tests:** (planned) `IT-BLM-027`

#### 29.11.4 The column is a column, and the people in it are told apart

> **REQ-BLM-026 (SHOULD)** — The annotation column aligns, and is bounded
> **Observed (v0.5.0):** *"it should be the name is left aligned, and the date/time should be
> right aligned with a maximum width of 40 characters. Also, they are all grey. Each user
> should have a nice bright and diffrent color assigned for each file (randomly assigned in the
> file)"*.
> **Requirement:** The annotation SHOULD lay the identity out flush left and the moment flush
> right within one column, so the dates line up under each other rather than trailing whatever
> length a name happened to be. The column SHOULD be no wider than **40 characters** and no
> wider than it needs to be, since every character of it is subtracted from the code beside it;
> where both halves cannot fit, the **name** gives way and the date does not.
> **And the colours:** annotations SHOULD be coloured by author by default rather than by
> recency — a gradient of one hue is the *"all grey"* of the report — and two authors in one
> file SHOULD NOT share a colour while a colour remains unused.
> [REQ-BLM-022](#2965-reaching-blame-and-reading-it)'s stable-per-author rule still holds where it can: the stable hash
> chooses, and the file resolves ties.
> **Constraint:** [REQ-A11Y-010](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation) allows no literal
> colours, so "bright" means the theme's own palette — the six contributed `LANE_COLOUR_IDS` —
> and not a colour picked here. Past six authors in one file the palette is exhausted and the
> wheel turns; the name is written beside the colour, which is what
> [REQ-A11Y-004](../../REQUIREMENTS.md#21-accessibility-theming-and-localisation) requires of anything colour
> carries.
> **Acceptance:** In a file with two authors and long names, the dates share a column, no row
> exceeds 40 characters of annotation, and the two authors render in two different colours.
> **Tests:** `UT-BLM-026`, `IT-BLM-026`
### 29.12 The stress pass finds its own — a process is not free, and nothing counted them

Not reported from the field. Found by `REQ-TST-055`'s stress pass, which is what it exists for,
and it is the cause of two findings already filed as *unattributed* stalls.

#### 29.12.1 The number of git invocations is a budget

> **REQ-PERF-013 (MUST)** — A surface's git processes are counted, not assumed
> **Measured on the 91 573-directory, 61-repository workspace**, with `child_process.spawn`
> timed around its *synchronous* half — the part that runs on the extension host's main thread
> before the child exists:
>
> | | |
> |---|---|
> | git invocations in one pass | **5 598** |
> | main thread spent inside `spawn` | **27 247 ms** |
> | per invocation | **4.9 ms** average, 15 ms worst |
>
> `RepositoryManager.refreshState` was **4 320** of those: five invocations per repository —
> `status`, `symbolic-ref HEAD`, `rev-parse --verify HEAD`, `rev-parse --is-shallow-repository`
> and `rev-parse --is-bare-repository` — on **every** rescan, and a rescan runs on every `.git`
> change. `mapWithConcurrency` did not bound it and could not: it bounds how many
> *repositories* refresh at once, and the five went out together inside one `Promise.all`.
> **What it is not, each ruled out by measurement rather than by argument:** the discovery walk
> (10–11 ms slices, and **0 ms** of stall when run on its own, which is REQ-PERF-008's yielding
> doing exactly what it promised), garbage collection (2–5 ms), `parseStatus` (never past
> 20 ms), the NUL splitter (never past 20 ms), and `readDirectory` (**zero** calls past 20 ms
> over 91 573 directories).
> **Requirement — two halves, and the second is the one no caller could provide.**
> **Each surface:** the number of git processes it starts MUST be bounded by what it needs, and
> MUST NOT be the number of repositories multiplied by the number of facts wanted. An answer
> already present in output the extension has asked for MUST NOT be asked for again in a
> process of its own — [REQ-GIT-010](../../REQUIREMENTS.md#42-state-model-and-refresh)'s *"exactly one `git status` per
> refresh cycle"* is this rule for one command, and this generalises it.
> **And globally:** the number of processes started in **one turn of the event loop** MUST be
> capped where the processes are started, not by each caller separately. Every caller already
> bounds itself and none can see the others: measured on the first rescan of the 61-repository
> workspace, the refresh's processes and the log indexer's first build landed in the same turn
> — about **305** of them and **353 ms** of blocked host — with every bound involved being
> respected. A cap that lives in the executor is the only one that counts what is happening.
> **Constraint — assert the count and the stall, never the wall time.** A wall-clock budget on
> a machine of unknown load is a flaky test. *"A refresh runs one git process"* is a fact about
> the code that a tier-2 observer reads exactly, and a burst's event-loop stall is what a user
> feels; both regress, and neither is a throughput number.
> **Acceptance:** Refreshing one repository's state runs exactly one git process, a rescan of
> *n* repositories runs *n*, and sixty concurrent commands do not block the host past
> REQ-PERF-008's budget.
> **Tests:** `IT-PERF-013`, `IT-TST-055`, `IT-PERF-113`, `IT-PERF-115`

### 29.13 The log that rebuilds itself in front of you

#### 29.13.1 The rows that were there are shown again while the new ones are fetched

> **REQ-LOG-120 (SHOULD)** — Reopening the log paints what it last drew
> **Observed (v0.5.0):** *"in the Git tab, the Log window always recreates the graph from
> scratch when opening the window. That's fine, but I want the old one here visible in an
> instant. maybe with a visual indicator for that it's currently updating"*.
> **Why it happens, and it is a decision rather than an oversight.**
> [REQ-ARC-033](../../REQUIREMENTS.md#33-webview-contract) deliberately does not set `retainContextWhenHidden`: that
> option holds the whole DOM of a long history in memory for a view nobody is looking at, and
> REQ-PERF-003 budgets 250 MB for everything. So the webview is torn down each time the view
> is hidden and its script starts again with nothing — and then waits on `git log`, which is
> **1.2–1.4 s** on the 250 000-commit reference repository.
> **The rows, however, are still in the extension.** Nothing about REQ-ARC-033 says the
> *extension host* must forget them, and it is the webview's DOM that the option was about.
> **Requirement:** On reopening, the log SHOULD paint the first page it last drew before
> asking git for a new one, and MUST say that what is on screen is being refreshed. The cached
> page MUST NOT be painted when it is about a different repository scope than the one now in
> view — a wrong answer shown instantly is worse than a right one shown in a second — and it
> MUST NOT be paged from: the paging cursor is back at zero, and a request for "the next page"
> against a position the view is not at is [REQ-LOG-100](../../REQUIREMENTS.md#610-loading-and-indexing)'s defect returning.
> **Constraint — the refresh never hides the rows to announce that they exist.** A first load
> ([REQ-NTF-013](#2952-waiting-has-a-shape)) says *nothing is here yet*; this says *what is here is a
> moment old*, over rows the user is already reading. The refresh therefore uses the **stale-content
> variant** of the one `WaitingIndicator` ([docs/DESIGN.md](../DESIGN.md) section 8.1): the rows stay
> visible and usable (selection, keys, clicks), the *Updating…* badge shows at once, and from 300 ms
> the rows are dimmed under the overlay; nothing is drawn in their place.
> REQ-LOG-130 and DESIGN.md section 8.1 supersede
> the earlier sentence *"'updating' is not 'loading', and they MUST NOT share an indicator"*: both now go
> through one indicator, in its two variants. The intent above is unchanged.
> **Acceptance:** Hide the log view and show it again: the rows that were there appear in the
> same frame, with an indicator that they are being refreshed, and are replaced when git
> answers.
> **Tests:** `IT-LOG-120`, `IT-PERF-116`

#### 29.13.2 An annotated document keeps its annotations through the editors it is shown in

> **REQ-BLM-029 (MUST)** — Annotations follow the document, not the editor instance
> **Observed (v0.6.0):** *"when annotating a file, then opening another file (which is not
> annotated and that's fine), then closing this new file, the first file will be without
> annotations again … but through vscode, I can only 'disable the annotations'"*.
> **Not [REQ-BLM-027](#29113-one-documents-annotations-are-its-own) returning, and the
> measurement is what says so.** A probe following those three steps in a running host
> reported `stillAnnotated=true`, `drawn=1` and `sameEditorObject=false`: the blame was
> cached, the decoration types were alive and undisposed, the context key was correct — and
> the `TextEditor` object for the file was **a different one** from the one that had been
> decorated.
> **`setDecorations` binds ranges to a *(decoration type, editor instance)* pair**, not to a
> document, and VS Code hands out a new editor for a file whenever the tab layout changes
> around it. Nothing in this extension listened for that, so the association was simply lost —
> and because the context key was still right, the only action the UI offered for a file
> showing no annotations was *Hide Annotations*.
> **Requirement:** While a document is annotated, **every** visible editor showing it MUST
> carry the annotations, including an editor that appears after they were drawn — except that
> an annotation started from a diff editor belongs to the diff: it is drawn only on diff editors
> of the document (a diff tab's side or a row of the review window) and is cleared when the last
> diff tab showing it closes.
> `gongjubao.blameVisible` MUST follow the editor in front: it MUST NOT say annotated for an
> editor that carries no annotations — a context key that disagrees with the screen offers the
> user the opposite of the action they want.
> **Constraint — re-establish, do not rebuild.** The event fires on every tab change, and the
> types, their ranges and the blame behind them are already in hand. Recomputing a page of
> annotations there would put `git blame`'s cost on a keystroke. And the types MUST be applied
> to every editor showing the document rather than to the one that triggered the work: the same
> file open in a split is two editors, and decorating one only is REQ-BLM-027's mistake one
> level down.
> **Acceptance:** Annotate a file, open a second file in its own tab, close it: the first
> file's annotations are still drawn. With the same file open in a split, annotating in one
> pane (for a plain editor) draws in both. Annotating in a diff, or in a row of the review
> window, draws nothing on a plain editor of the file beside it, and the file reopened after
> the diff closes is not annotated.
> **Tests:** `IT-BLM-029`

#### 29.13.3 Work nobody is waiting for waits

> **REQ-PERF-014 (MUST)** — Background git yields to foreground git
> **Observed (v0.6.1):** *"I have huge repos which run log indexing, blocking show/hide
> gongjubao annotations. these indexing jobs should never block these things, maybe
> automatically write the git graph? and don't let the indexing block other steps"*, and then
> *"These huge repos take 5+ minutes to index … It eventually works. After the indexing
> finished. Which is not a good user experience"*.
> **Measured first, because the numbers decide what the fix has to be.** One full index build
> of the 250 000-commit reference repository, timed from inside:
>
> | | |
> |---|---|
> | `parseIndexStream` | 50 calls, **155 ms** total, 6 ms worst |
> | `save` | 5 calls, **528 ms** total, 190 ms worst |
> | event-loop gaps over 30 ms | 10, **1 286 ms** total, 252 ms worst |
> | build wall time | ~60 s |
>
> **So one build is not the problem, and [IT-PERF-008](../../REQUIREMENTS.md#22-performance-and-scale) was right to pass.**
> `maintainIndex` fanned out through `mapWithConcurrency`, which ran **eight** builds at once;
> eight full-history walks of repositories that each take five minutes is a saturated machine,
> and `git blame` — what *Annotate* runs — was competing with them for it. Nothing was
> deadlocked, which is exactly why it finished the moment indexing did.
> **Requirement:** An invocation nobody is waiting for MUST NOT start while one somebody *is*
> waiting for is in flight, and the extension MUST NOT run more than one repository's index
> build at a time. Background work MUST be **deferred**, never cancelled or throttled: a task
> with no deadline is owed a gap and nothing else.
> **Constraint — starvation is the intended behaviour, and deadlock is not.** A background task
> that never runs because the user never stops working has cost them nothing, so no fairness
> floor is wanted. What must hold is that the wait always ends: it is released by the last
> foreground command to finish, and every foreground command finishes.
> **On "maybe automatically write the git graph":**
> [REQ-PERF-011](../../REQUIREMENTS.md#22-performance-and-scale)'s `log.commitGraph` already does, and it is a different
> lever — a commit-graph makes each walk cheaper, and eight cheaper walks still saturate a
> machine somebody is trying to use.
> **Acceptance:** With a foreground command running, a background invocation has not started;
> when the foreground one finishes, it does. With nothing in the foreground, it starts at once.
> **Tests:** `UT-PERF-014`

### 29.14 The menu rows that can only be read

Found by auditing the two webview menus against the command registry rather than by reading
them: **twelve of their rows name a command this build never registers.** They are not
absent, which would be honest — they render greyed with REQ-LOG-091's own phrasing, *"{0} is
not available in this build yet"*, and there is no way from inside the product to learn that
ten of the twelve are ref-chip rows whose work is already built and unreachable.

Measured on `main` at v0.6.3, by matching every `id` in `src/core/log/commit-menu.ts` against
`register(TextEditor)?Command` across `src/`:

| Menu | Row | Names | Behaviour written where |
|---|---|---|---|
| Commit | Push All up to Here… | `gongjubao.pushUpToCommit` | **nowhere** |
| Commit | Add Commits to Remote Branch… | `gongjubao.addCommitsToRemoteBranch` | **nowhere** |
| Ref chip | Checkout and Rebase onto Current | `gongjubao.checkoutAndRebase` | `BranchPopup.run`, `checkoutAndRebase` |
| Ref chip | Show Diff with Working Tree | `gongjubao.showDiffWithWorkingTree` | `BranchPopup.run`, `diffWithWorkingTree` |
| Ref chip | Rebase Current onto Selected | `gongjubao.rebaseOnto` | REQ-APL-010…013 |
| Ref chip | Merge into Current | `gongjubao.mergeIntoCurrent` | REQ-APL-001…003 |
| Ref chip | Update | `gongjubao.update` | `BranchPopup.run`, `update` |
| Ref chip | Rename | `gongjubao.renameBranch` | `BranchPopup.run`, `rename` |
| Ref chip | Delete | `gongjubao.deleteBranch` | REQ-BRN-030…031 |
| Ref chip | Delete on Remote… | `gongjubao.deleteRemoteBranch` | **nowhere** |
| Ref chip | Delete Tag | `gongjubao.deleteTag` | REQ-BRN-041 |
| Ref chip | Push Tag | `gongjubao.pushTag` | REQ-BRN-041 |

**Nine of the twelve get no requirement of their own, and that is the finding rather than an
omission.** Their behaviour is already required — by REQ-LOG-092 for the menu, and by [branches, tags, remotes and worktrees](../../REQUIREMENTS.md#11-branches-tags-remotes-and-worktrees) and
[Applying changes: merge, rebase, cherry-pick, revert](../../REQUIREMENTS.md#13-applying-changes-merge-rebase-cherry-pick-revert) for what each action does — and `BranchPopup.run` already implements all of them against a
`BranchRef`. They are defects against requirements already in force, and this plan's rule is
that a defect against an existing requirement gets no new requirement.

What is *not* written anywhere is the part that makes the nine fixable: a command reached from
a chip is given a ref, and must not ask again which one. `BranchPopup` reaches `push` and
`compareWithBranch` today by `executeCommand` with no argument, and both then open their own
picker — which is the wrong answer for a menu the user opened *on* `origin/main`. That is
REQ-LOG-121. The remaining three have no behaviour written at all, and are REQ-SYN-038,
REQ-SYN-039 and REQ-BRN-033.

**Every git mechanism named below was run against git 2.55 before it was written here**, on a
four-commit repository with a bare remote. The transcripts are in each requirement.

#### 29.14.1 A chip's action runs on the chip's ref

> **REQ-LOG-121 (MUST)** — A menu row resolves to a command, and the command is told which ref
> **Audit (v0.6.3):** twelve rows across `COMMIT_MENU`, `LOCAL_BRANCH_ACTIONS`,
> `REMOTE_BRANCH_ACTIONS` and `TAG_ACTIONS` name commands nothing registers.
> **Requirement:** Every row in a webview menu MUST name a command the manifest contributes and
> the extension registers. A row that cannot be honoured MUST be **absent**, as
> [REQ-CMD-010](../../REQUIREMENTS.md#181-command-surface) already requires of the branches popup — *"an action
> nothing implements yet is omitted, not shown disabled"* — and as `BranchPopup` already does
> for `showInLog`. Greying is for a state the user can change; it is not a way to ship a stub.
> **Requirement:** A command invoked from a ref chip MUST receive that ref and act on it. It
> MUST NOT open a picker asking which branch, remote or tag was meant. The ten ref-chip rows of
> [REQ-LOG-092](../../REQUIREMENTS.md#69-commit-context-menu) therefore take the same `BranchRef` the branches popup
> passes to `BranchPopup.run`, and the two surfaces MUST reach one implementation: a second
> copy of *Delete* that does not offer REQ-BRN-031's restore is the failure this forbids.
> **Constraint:** the commands stay invocable with no argument, because the command palette and
> the keymap reach them that way. Absent a ref they behave as they do today — ask. The
> requirement is that a ref, when given, is honoured, not that the picker is removed.
> **Acceptance:** A gate reads every menu table in `src/core/log/commit-menu.ts` and fails when
> a row names a command `package.json` does not contribute; the known-missing list may shrink
> without ceremony and may not grow. Right-clicking the `origin/main` chip and choosing *Merge
> into Current* merges `origin/main` with no further question.
> **Tests:** `UT-LOG-121`, `IT-LOG-121`

#### 29.14.2 Publishing part of a branch, and publishing onto one nobody checked out

> **REQ-SYN-038 (MUST)** — Push All up to Here…
> **Reference implementation:** `Git.PushUpToCommit`, verified label `Push All up to Here…`
> ([REQ-LOG-090](../../REQUIREMENTS.md#69-commit-context-menu)'s Publish group).
> **Requirement:** The command MUST push the selected commit and its ancestors to the current
> branch's push target, leaving every later commit unpushed and the local branch where it is.
> The mechanism is git's own, measured rather than described:
>
> ```console
> $ git push origin 07a5386:refs/heads/main
> To ../remote.git
>    07d2649..07a5386  07a5386 -> main
> $ git log --oneline origin/main
> 07a5386 c3
> e619bb3 c2
> 07d2649 c1
> ```
>
> The local `main` stayed at `c4`, and the remote-tracking ref moved to `c3` without a fetch.
> **Requirement:** It MUST reuse [REQ-SYN-030](../../REQUIREMENTS.md#124-push)'s review surface and show exactly the
> commits being sent — the ancestors of the selected commit that the target lacks, never the
> whole branch. [REQ-SYN-033](../../REQUIREMENTS.md#124-push)'s protected patterns, [REQ-SYN-036](../../REQUIREMENTS.md#124-push)'s
> rejection handling and the Git console record apply unchanged; this adds a ref, not a second
> push path.
> **Constraint — the failure is the common case and MUST be named before it happens.** Pushing
> a commit *behind* the target is rejected, measured:
>
> ```console
> $ git push origin e619bb3:refs/heads/main
> error: failed to push some refs to '../remote.git'
> hint: Updates were rejected because the tip of your current branch is behind
> ```
>
> The item MUST therefore be disabled, with [REQ-LOG-091](../../REQUIREMENTS.md#69-commit-context-menu)'s stated
> reason, when the selected commit is already an ancestor of the target — there is nothing to
> send — and when it is not an ancestor of the current branch, where the push would be a
> different branch's history under this one's name.
> **Acceptance:** With four unpushed commits, choosing the row on the second sends two and
> leaves two; the log shows the remote chip on the second commit. Choosing it on an
> already-pushed commit offers nothing to confirm and says why.
> **Tests:** `UT-SYN-038`, `IT-SYN-043`

> **REQ-SYN-039 (MUST)** — Add Commits to Remote Branch…
> **Reference implementation:** `Git.AddCommitToRemoteBranch`, verified label `Add Commits to Remote Branch…`.
> **Requirement:** The command MUST put the selected commits on a remote branch chosen from the
> known remote refs **without checking that branch out and without touching the working tree**.
> The whole mechanism, run end to end on git 2.55:
>
> ```console
> $ git worktree add -q --detach /tmp/probe/tmp origin/feature
> $ git -C /tmp/probe/tmp cherry-pick 07a5386 6b73f51
> [detached HEAD a39e8b8] c4
> $ git -C /tmp/probe/tmp push origin HEAD:refs/heads/feature
> To ../remote.git
>    07d2649..a39e8b8  HEAD -> feature
> $ git worktree remove /tmp/probe/tmp
> $ git rev-parse --short HEAD && git status --porcelain
> 6b73f51                       # unmoved, and nothing to report
> ```
>
> **Requirement:** The commits that arrive are **copies with new hashes** — `c3` went from
> `07a5386` to `512da5f` above — and the confirmation MUST say so before the push. A user who
> reads *"add commits"* as *"move my commits"* will later find the originals still on their
> branch and will not know which of the two pairs is the one that matters.
> **Constraint — a conflict cancels the operation and leaves nothing behind.** Measured on a
> remote branch that had diverged: the cherry-pick stops, and `git cherry-pick --abort`
> followed by `git worktree remove` both exit 0 and the user's repository is untouched — no
> `--force` needed, no half-written temporary worktree. The command MUST do exactly that and
> report which commit would not apply. It MUST NOT offer to resolve the conflict in the
> temporary worktree: a merge the user cannot see into a branch they have not checked out is
> [REQ-CNF-001](../../REQUIREMENTS.md#151-the-conflicts-list)'s conflicts list with none of its context.
> **Constraint:** the temporary worktree MUST be created under the extension's own storage, not
> beside the repository, and MUST be removed on every exit path including cancellation. It is
> the only structure in this specification that can outlive its command, and
> [REQ-BRN-063](../../REQUIREMENTS.md#117-worktrees)'s pruning is a repair, not a licence.
> **Acceptance:** Two commits chosen against `origin/feature` appear on it in order, the local
> branch and working tree are unchanged, and `git worktree list` names one worktree afterwards.
> A conflicting commit leaves `git worktree list` naming one worktree and the remote branch
> where it was.
> **Tests:** `UT-SYN-039`, `IT-SYN-044`

#### 29.14.3 Deleting a branch that is not ours to delete

> **REQ-BRN-033 (MUST)** — Delete a remote branch
> **Reference implementation:** the remote-branch action set's `Delete`, which acts on the remote.
> **Audit (v0.6.3):** `REMOTE_BRANCH_ACTIONS` offers `Delete on Remote…` and nothing
> implements it. [REQ-BRN-031](../../REQUIREMENTS.md#114-deleting-branches) offers remote deletion only as a
> follow-up to deleting the local branch, so a remote branch with no local counterpart — which
> is every remote branch the user has not checked out — cannot be deleted at all.
> **Requirement:** Deleting a remote branch MUST use git's own deletion, which removes the
> remote-tracking ref in the same operation:
>
> ```console
> $ git push origin --delete topic
> To ../remote.git
>  - [deleted]         topic
> $ git branch -r
>   origin/HEAD -> origin/main
>   origin/main
> ```
>
> No separate prune is needed and none MUST be issued; `origin/topic` was gone from
> `git branch -r` immediately afterwards.
> **Requirement:** It MUST require its own confirmation naming **both the remote and the
> branch**, in the shape [REQ-BRN-041](../../REQUIREMENTS.md#115-tags) already fixes for a tag —
> *"Everyone who has fetched it keeps their copy, and everyone who has not will never see it"*
> — because unlike a local delete this has no [REQ-BRN-031](../../REQUIREMENTS.md#114-deleting-branches) restore
> behind it. Any local branch tracking it MUST be left alone, and the confirmation MUST say
> which local branches will be left with a gone upstream.
> **Requirement:** Delete on Remote MUST refuse when somebody else pushed to the branch after the last fetch, or when this
> repository does not know the commit of the branch. The message MUST tell the user to fetch first. This applies to each way
> to delete a remote branch.
> **Constraint:** the remote's default branch — the one `refs/remotes/<remote>/HEAD` points at
> — MUST be refused rather than confirmed. Servers reject it anyway; refusing before the
> network call turns a raw server error into a sentence.
> **Acceptance:** Deleting `origin/topic` removes it from the remote and from `git branch -r`,
> and a local `topic` tracking it still exists afterwards. Deleting `origin/main` is refused
> and names the reason.
> **Tests:** `UT-BRN-033`, `IT-BRN-034`

### 29.15 Staging where the change is, and a menu that knows which repository it is in

Five asks against v0.6.3, from screenshots of the reference implementation. Two of them turn
on a platform limit that was measured rather than assumed, and the measurement changes what
the requirement can say — so it is stated first.

**Measured against VS Code 1.136.1**, by reading the menu registry out of
`resources/app/out/vs/workbench/workbench.desktop.main.js`:

```js
{key:"diffEditor/gutter/hunk",      id:A.DiffEditorHunkToolbar,
 proposed:"contribDiffEditorGutterToolBarMenus"},
{key:"diffEditor/gutter/selection", id:A.DiffEditorSelectionToolbar,
 proposed:"contribDiffEditorGutterToolBarMenus"}
```

The `+` an extension would need to draw in a diff editor's gutter is a **proposed-API menu
id**, which [REQ-ARC-011](../../REQUIREMENTS.md#32-process-architecture) forbids outright and
[REQ-PKG-026](../../REQUIREMENTS.md#243-distribution) forbids declaring. It is the same finding [verified platform limits](../../REQUIREMENTS.md#31-verified-platform-limits) already
records for the timeline, the SCM history provider and the merge editor, and it is recorded
the same way rather than worked around.

#### 29.15.1 Staging the change from inside the diff

> **REQ-DIF-047 (MUST)** — The diff stages the change it is showing
> **Observed (v0.6.3):** *"I want to be able to accept the changes to be staged like in this
> screenshot"* — the reference implementation's commit diff, which carries a checkbox per
> difference and a *"1 difference, 0 included"* counter above it.
> **DP3 (DESIGN.md D2 A) — amended:** the lens that rolls a hunk back says *Rollback* (it said *Discard*), the word of its command, Rollback This Change.
> **Requirement:** Every difference shown in a working-tree diff MUST carry a control that
> stages it, and one that rolls it back, reachable without leaving the diff. The commands exist —
> `gongjubao.stageChange` and `gongjubao.stageSelectedRanges`, built for
> [REQ-CMT-030…031](../../REQUIREMENTS.md#74-partial-commit) — so this requirement is about *reaching* them, and it
> MUST NOT introduce a second way to build a partial patch.
> **Constraint — the gutter toolbar is not available, and the substitute is named rather than
> the requirement quietly weakened.** Both gutter menu ids are proposed (measured above). The
> stable surfaces are a **CodeLens per hunk** on the modified side, which `diffEditor.codeLens`
> already governs, and the `editor/lineNumber/context` entry this manifest already contributes.
> The lens is the primary affordance; the context menu is what keeps it reachable with
> `diffEditor.codeLens` off.
> **Requirement — there is no second inclusion model, and this is the design decision the
> batch turns on.** The reference implementation's checkbox means *included in this commit*,
> which is a state beside the index. This extension's answer to *what will be committed* is
> [REQ-CMT-023](../../REQUIREMENTS.md#73-the-staging-area)'s: **the index is the model**. So the control stages, and
> what the counter reports is *staged*, not *included* — `N changes · M staged`. A checkbox
> holding a third state between the working tree and the index would be a second answer to a
> question git already answers, and the two would disagree the first time anything else staged
> a file.
> **Acceptance:** In a diff of the working tree against the index, each hunk shows a lens that
> stages exactly that hunk and leaves the others in the working tree, and the header lens count
> moves by one. With a selection inside a hunk, the lens stages exactly the selected lines
> ([REQ-CMT-031](../../REQUIREMENTS.md#74-partial-commit)).
> **Tests:** `UT-DIF-047` (the lens positions and their counts, pure), `IT-DIF-047`

> **REQ-DIF-048 (SHOULD)** — The alignment this editor cannot draw, stated rather than promised
> **Observed (v0.6.3):** *"I prefer the line resolution of the first screenshot, that uses a
> line and then expands the line and not like in the 2nd screenshot, where added lines in one
> will have empty lines in the other."*
> **The whole of the native diff editor's rendering surface was read before this was written**,
> from the same bundle: `diagonalFill`, `renderIndicators`, `renderMarginRevertIcon`,
> `renderSideBySide`, `renderSideBySideInlineBreakpoint`, `useInlineViewWhenSpaceIsLimited`,
> `hideUnchangedRegions.{enabled,contextLineCount,minimumLineCount,revealLineCount}`,
> `experimental.{collapseUnchangedRegions,showEmptyDecorations,showMoves,useTrueInlineView}`,
> `ignoreTrimWhitespace`, `codeLens`, `diffAlgorithm`, `maxComputationTime`, `maxFileSize`,
> `wordWrap`. **None of them removes the filler.** `diagonalFill` removes the *hatching* over
> the gap and leaves the gap; `hideUnchangedRegions` collapses regions that are **unchanged**,
> which is the opposite end of the problem.
> **So the reference implementation's alignment is not reachable without replacing the diff
> editor**, and [REQ-DIF-001](../../REQUIREMENTS.md#81-reuse-the-native-diff-editor) is a MUST that says not to. It
> is not traded away for a filler line: the native editor is what brings syntax highlighting,
> folding, find, accessibility and theming, and a webview diff would owe all five back before
> it drew its first row.
> **Correction, WP-5.42 — `diffEditor.diagonalFill` is a theme colour, not a setting.** The
> paragraph above lists it among the settings that were read, and it is not one.
> `registerColor("diffEditor.diagonalFill", {dark:"#cccccc33", light:"#22222233", …})` is its
> **only** occurrence in the 1.136.1 bundle, and `workspace.getConfiguration('diffEditor')`
> does not carry the key — both measured, the second from inside the extension host. So
> `"diffEditor.diagonalFill": false` in `settings.json` does nothing at all, and a user who
> followed this requirement as first written would have set a key nothing reads. The colour is
> reached through `workbench.colorCustomizations`, and the requirement below says so. The
> conclusion is unchanged: the *hatching* can be removed and the *gap* cannot.
> **Requirement:** The extension SHOULD make its diffs read as close to the preference as the
> platform allows, by **documenting** in the walkthrough
> ([REQ-PKG-021](../../REQUIREMENTS.md#244-first-run-experience)) the two things that most change how its diffs
> read: the setting `diffEditor.hideUnchangedRegions.enabled: true`, and the colour
> customisation `"workbench.colorCustomizations": { "diffEditor.diagonalFill": "#00000000" }`.
> The documentation MUST say which of the two is a setting and which is a colour, because that
> is the fact this requirement got wrong. It MUST NOT write either into the user's
> configuration unasked: they govern every diff in the editor, not only this extension's.
> **This requirement is revisited when the obstacle moves**, on the REQ-ARC-041 precedent: a
> canary asserts that no `diffEditor.*` setting names a gap, filler or alignment control, and
> that `diagonalFill` is still absent from the configuration registry. When either goes red,
> the real requirement becomes writable.
> **Acceptance:** The walkthrough names both, says which is which, and says what each does.
> The canary passes today against 1.136.1 and is the thing that will report the day it should
> not. **Unverified:** that a transparent `diffEditor.diagonalFill` visibly removes the
> hatching. It is a registered colour and an override is how a colour is changed, but proving
> the pixels needs a sideloaded install driven by hand.
> **Tests:** `IT-DIF-048`

#### 29.15.2 The merged version goes in the middle

> **REQ-CNF-019 (MUST)** — The result is the centre pane, and each side has an arrow into it
> **N7 — amended:** the centre between the two sides with an arrow from each into it stands (it is the reference view); the base is the **Base | Merged** toggle above the centre, not a fourth column; the side order is reversed: your branch LEFT, incoming RIGHT (REQ-CNF-040); the pane names *Your version* / *Changes from server* are replaced by REQ-CNF-040's headings.
> **Observed (v0.6.3):** *"where left and right would be theirs and ours and in the middle
> the merged version, where I then can with arrow, merge the changes into the current
> version."*
> **This supersedes [REQ-CNF-010](../../REQUIREMENTS.md#152-the-merge-views-counts-actions-and-exit-guards)'s arrangement in part, and
> nothing else about it.** REQ-CNF-010 puts *Base version* between *Your version* and *Changes
> from server* and the result below, which is what `MergeEditor` renders today: three panes in
> a row and a fourth region under them. The base is the pane a user reads least and it is
> sitting where the pane they edit should be.
> the incoming side is on the **left** and the local side on
> the **right**, with *Result* between: *Changes from server* (incoming) left, *Your version*
> (local) right. This reverses the order the report above asked for and
> [REQ-CNF-040](../../REQUIREMENTS.md#155-the-three-way-merge-view-the-default) follows it.
> **Requirement:** The merge view MUST place the **result** between the two sides: *Changes
> from server* (incoming) left, *Result* centre, *Your version* (local) right. The result MUST remain the only
> editable pane ([REQ-CNF-010](../../REQUIREMENTS.md#152-the-merge-views-counts-actions-and-exit-guards)). *Base version* MUST remain
> reachable — it is read from index stage 1 and is the only thing that explains a conflict git
> could not resolve — as a pane the user toggles, not one that occupies the centre by default.
> **Requirement:** Each chunk MUST carry an arrow on the side it comes from, pointing inward,
> that applies that side's text to the result at that chunk. The arrow is an affordance for
> [REQ-CNF-012](../../REQUIREMENTS.md#152-the-merge-views-counts-actions-and-exit-guards)'s `Resolve using Left` and `Resolve using
> Right`, which are already built and already reversible; it MUST call them and MUST NOT
> implement a second path into the result.
> **Constraint:** the arrows point **into the centre from both sides**, so direction is
> unambiguous at a glance. An arrow that could mean either way is worse than a labelled button,
> which is the failure [REQ-DIF-045](#2971-the-direction-the-comparison-implies) already
> records for the hunk menu in a two-revision comparison.
> **Acceptance:** With one conflict, clicking the left arrow puts *Changes from server*'s (incoming) text in the
> centre pane, the counter falls by one, and `Reset` restores the conflict. The base pane is
> absent until toggled and shows index stage 1 when it is.
> **Tests:** `E2E-CNF-040`, `IT-CNF-040` (both claim REQ-CNF-019 through @covers; UT-CNF-019, IT-CNF-022 and E2E-CNF-019 were deleted with the old view)

#### 29.15.3 What Pull does when nobody opens the dialog

> **REQ-SYN-042 (MUST)** — The pull button's default is rebase, with an autostash
> **Observed (v0.6.3):** *"the pull button should be `--autostash --rebase --fast-forward` by
> default"*.
> **Two thirds of that was measured before it was written, and one third of it does not exist
> as asked.** On git 2.55, with a diverged local branch:
>
> ```console
> $ git pull --rebase --ff-only
> hint: Diverging branches can't be fast-forwarded, you need to either:
> hint: 	git merge --no-ff
> ```
>
> `--ff-only` **wins over** `--rebase` and refuses the pull outright, so the two cannot both be
> defaults. `--ff` alongside `--rebase` is accepted and is a no-op — a rebase already
> fast-forwards where it can — so the third flag is **not sent**, and this requirement says so
> rather than passing a flag that does nothing and looks like it does something.
> **`--autostash` is the flag that earns its place**, and its control was watched failing:
>
> ```console
> $ git -c rebase.autoStash=false pull --rebase          # dirty working tree
> error: cannot pull with rebase: You have unstaged changes.
> error: Please commit or stash them.
> $ git -c rebase.autoStash=false pull --rebase --autostash
> Created autostash: 72d0a6b
> Rebasing (1/1)Applied autostash.
> Successfully rebased and updated refs/heads/main.
> ```
>
> The tree was dirty afterwards, as it was before, and `git stash list` was empty — nothing
> left behind.
> **Requirement:** Pull MUST default to `--rebase --autostash`. `autostash` MUST join
> [REQ-SYN-010](../../REQUIREMENTS.md#122-pull)'s option list with its own prose description, since it is currently
> absent from it and cannot be turned off by a user who wants it off. `ffOnly` MUST declare
> `rebase` a conflict in both directions, which the option table already states and which the
> measurement above is the evidence for.
> **Constraint — the default is the extension's, and the user's git config outranks it.** This
> machine's own `~/.gitconfig` already carries `pull.rebase = true` and `rebase.autoStash =
> true`, which is how the first probe of this came back *"Created autostash"* without the flag
> being passed. So the setting MUST offer a value that **sends nothing** and defers to
> `pull.rebase`, `branch.<name>.rebase` and `rebase.autoStash` — the same `branchDefault`
> reasoning [REQ-SYN-021](../../REQUIREMENTS.md#123-update-project) already fixes for Update Project, where *saying
> nothing is exactly what defers*. A user who has configured their own answer must not have it
> overridden by a default they never saw.
> **Acceptance:** With no options chosen, the Git console shows `pull --progress --rebase
> --autostash`. With the setting at `branchDefault` it shows `pull --progress` and nothing
> more. Choosing `ffOnly` and `rebase` together is refused by name before git is reached.
> **Tests:** `UT-SYN-042`, `IT-SYN-045`

#### 29.15.4 The Explorer's Git menu, in the repository the file belongs to

> **REQ-EDT-053 (MUST)** — The Explorer's Git submenu carries the whole menu
> **Observed (v0.6.3):** *"in the explorer view, when I click on any file with a right click,
> in the Git submenu from gongjubao, I want an option to have the full git menu options
> available"*.
> **Audit:** `gongjubao.explorerGit` contributes **five** entries — Add to `.gitignore`, Add
> to exclude, Show History, Open on Remote, Copy Link to Remote. The reference implementation's
> same submenu carries twenty-two, in seven groups.
> **Correction, WP-5.45:** this audit said "every one of them is a command this build already
> registers", and that is wrong for four — *Commit File…*, *Show Current Revision*, *Reset
> HEAD…* and *Clone…* are not registered at all, counted against the manifest's 151 ids. Each
> is a feature package rather than a manifest line, so those four rows are **absent** under the
> constraint below, and `EXPLORER_GIT_ABSENT` in `core/commands/explorer-git.ts` names them
> with the reason. `IT-EDT-053` fails the day one of them is built, so the row is owed rather
> than forgotten.
> **Requirement:** The Explorer's Git submenu MUST offer at least the following, in this
> grouping, with the verified labels and bindings:

| Group | Items | Verified binding |
|---|---|---|
| File | Commit File…, Add | `Ctrl+Alt+A` for Add |
| Inspect | Annotate with Git Blame, Show Diff, Compare with Revision…, Compare with Branch or Tag…, Show History, Show Current Revision | `Ctrl+D` for Show Diff |
| Undo | Rollback… | `Ctrl+Alt+Z` |
| Sync | Push…, Pull…, Fetch | `Ctrl+Shift+K` for Push |
| Apply | Merge…, Rebase… | — |
| Refs | Branches…, New Branch…, New Tag…, Reset HEAD… | ``Ctrl+Shift+` `` for Branches, `Ctrl+Alt+N` for New Branch |
| Stash | Stash Changes…, Unstash Changes… | — |
| Remotes | Manage Remotes…, Clone… | — |

> **Constraint:** an entry whose command this build does not register MUST be **absent**, not
> greyed — [REQ-LOG-121](#29141-a-chips-action-runs-on-the-chips-ref) settles that for menus in
> general and it is not relaxed here. An entry meaningless for the clicked resource MUST be
> hidden by its `when` clause rather than failing on click: *Add* on a tracked, unmodified file
> and *Unstash Changes…* with an empty stash list are both `when`-clause work.
> **Acceptance:** Right-clicking a tracked file offers every row above whose command is
> registered; the menu-id gate still accepts only the ids
> [REQ-CMD-011](../../REQUIREMENTS.md#181-command-surface) and [REQ-CMD-013](../../REQUIREMENTS.md#182-menu-structure) name, because a
> submenu is not a new id.
> **Tests:** `UT-EDT-053` (the table against the manifest), `IT-EDT-053`

> **REQ-EDT-054 (MUST)** — A menu opened on a file acts on that file's repository
> **Observed (v0.6.3):** *"for example to create a branch, this then would in a monorepo with
> subrepos create a branch in that repo, which the file belongs to, but not in any other."*
> **Requirement:** Every repository-level command invoked from the Explorer's Git submenu MUST
> act on the **innermost repository containing the clicked file**, and on no other.
> [REQ-GIT-031](../../REQUIREMENTS.md#44-nested-repositories-and-the-unified-working-set)'s resolver already answers
> which one that is; this requirement is that the answer is *used*, and that a command reached
> this way does not fall through to
> [REQ-GIT-034](../../REQUIREMENTS.md#44-nested-repositories-and-the-unified-working-set)'s fan-out across every
> root or to "the first repository" — which is what `BranchManagement.target` does today when
> it is called without one.
> **Correction, WP-5.45 — a submenu cannot name anything that changes.** VS Code reads a
> submenu's `label` once, when the contribution is registered: the `submenus` extension point's
> handler takes `i.label` off the manifest in `setHandler`, measured in the 1.136.1 bundle, and
> no API changes a submenu's label or a command's title afterwards. So "readable before the
> click" is not buildable as written, and the substitute is named rather than the requirement
> quietly dropped: the scope is readable **after the click and before the act** — every dialog
> these rows open already titles itself, and when nothing said which repository, the command
> asks by name instead of guessing. The reasoning the requirement gives is unchanged and is why
> the guess was removed: a branch created in the wrong repository of a monorepo is silent,
> survives review, and is found later by someone else.
> **Requirement:** The submenu's rows MUST make the repository they act on readable without
> the user inferring it from the outcome — by naming it in the dialog the row opens, and by
> asking rather than choosing when no repository was named.
> **Constraint:** commands that are genuinely workspace-wide keep their scope and MUST say so —
> *Update Project* is [REQ-SYN-020](../../REQUIREMENTS.md#123-update-project)'s every-repository operation by
> definition, and scoping it to one file's repository would break a requirement in force. Such
> an entry is either absent from this submenu or labelled with its scope.
> **Acceptance:** In a workspace whose outer repository contains an inner one, *New Branch…* on
> a file inside the inner repository creates the branch there and leaves the outer repository's
> ref list unchanged. The `nestedRepos` label ([REQ-TST-020](../../REQUIREMENTS.md#233-tier-2--integration)) is the
> fixture; the assertion is on both repositories, because asserting only the inner one would
> pass while the command branched both.
> **Tests:** `UT-EDT-054`, `IT-EDT-054`

### 29.16 Two artifacts from one source, and staging what is selected

Three decisions taken 2026-09-17, after [§29.15](#2915-staging-where-the-change-is-and-a-menu-that-knows-which-repository-it-is-in) reported that the affordance asked for was
behind a proposed API: *"then we create 2 versions, built from the same code, one with the APIs
enabled, and one without. and we test always both, as both shall be working"*, *"make `--rebase
--autostash`, ignore `-ff`"*, and *"no, I want to stage by selection"*.

**The premise was checked before the batch was written, and one requirement in force is wrong
about it.** [REQ-ARC-011](../../REQUIREMENTS.md#32-process-architecture)'s rationale reads *"Proposed APIs work only
in Insiders with `--enable-proposed-api`"*. The flag is in **stable** VS Code 1.136.1:

```console
$ code --version
1.136.1
$ code --help | grep proposed
  --enable-proposed-api <ext-id>      Enables proposed API features for
```

And VS Code's own message says the same — nls string 22753, read out of
`resources/app/out/nls.messages.json`:

> *"{0} is a proposed menu identifier. It requires `package.json#enabledApiProposals: ["{1}"]`
> and is only available when running out of dev **or with the following command line switch:
> --enable-proposed-api {2}**"*

So a sideloaded build works in the editor the user already runs, which is what makes two
variants worth having rather than a development curiosity.

**What happens without the proposal was read from the enforcement itself**, not inferred from
behaviour — `workbench.desktop.main.js`, the menu contribution handler:

```js
if (n.proposed && !vc(o.description, n.proposed)) { t.error(…); continue; }
```

The contribution is **skipped with an error against the extension**, and the rest of the
extension loads normally. That is the shape of the parity rule below: a proposed menu can only
ever be an extra way in, because the build that lacks it keeps everything else.

**And `vsce package` does not object**, measured on `@vscode/vsce` 3.9.2 with a throwaway
manifest carrying `enabledApiProposals` and a `diffEditor/gutter/hunk` contribution:

```console
$ vsce package --no-dependencies -o probe.vsix
 DONE  Packaged: probe.vsix (6 files, 1.75 KB)
```

**Unverified:** that `vsce publish` refuses the same manifest. It needs Marketplace credentials
this project does not have, and `vsce publish` has no dry run
([`tools/check-vsix.mjs`](../../tools/check-vsix.mjs) records that finding). The rule below
therefore keeps the published artifact clean by construction rather than by trusting a refusal.

#### 29.16.1 Two artifacts, one source tree

> **REQ-ARC-014 (MAY)** — *Withdrawn — the proposed-API variant is retired ([REQ-DIF-076](../../REQUIREMENTS.md#86-the-side-by-side-diff-the-default-viewer))*
> **Withdrawn 2026-10-09, on the user's decision of 2026-10-08:** *"drop the proposed variant once the
> diff ships"* — the side-by-side diff stages, unstages and discards by block in the stable build, so
> the gutter toolbars this served are not needed. **Level is `MAY` so nothing here governs**; the
> text below is what it read.
> *Was:* **MUST** — Two build variants, and the proposed API is additive only
> *"we create 2 versions, built from the same code, one with the APIs
> enabled, and one without. and we test always both, as both shall be working."*
> **This supersedes [REQ-ARC-011](../../REQUIREMENTS.md#32-process-architecture) in part, and the part matters.**
> REQ-ARC-011 stays in force for the **committed manifest and the published artifact**: its
> lint rule, its forbidden identifier list and its reasoning about the Marketplace are all
> unchanged, and its `enabledApiProposals` ban is exactly what keeps the stable variant
> publishable. What is superseded is the implication that no artifact this project builds may
> ever carry the key. Its rationale line is also **wrong on a checked fact** — the flag is in
> stable, not only Insiders — and that is recorded here rather than edited into it.
> **Requirement:** The build MUST produce two artifacts from one source tree:
>
> | Variant | `enabledApiProposals` | Proposed menu ids | Distribution |
> |---|---|---|---|
> | **stable** | absent | absent | Marketplace, and the default of every script |
> | **proposed** | `contribDiffEditorGutterToolBarMenus` | `diffEditor/gutter/hunk`, `diffEditor/gutter/selection` | sideloaded `.vsix`, run with `--enable-proposed-api` |
>
> **Requirement — parity, and it is the rule the whole arrangement rests on.** Every capability
> MUST exist in both variants. A proposed API may add a **way in** to something the stable
> variant already does, and MUST NOT be the only path to any behaviour. Concretely: the gutter
> toolbars of [REQ-DIF-049](#29162-staging-what-is-selected) are a second route to
> `gongjubao.stageSelectedRanges`, which both variants register and both reach by other
> means. A feature only the proposed variant has would make *"both shall be working"*
> unfalsifiable, because there would be nothing to compare.
> **Constraint — one extension id, and the variants swap rather than coexist.** Decided
> 2026-09-17. Both variants MUST publish under the same `publisher.name`, `wireless-cable.gongjubao`,
> so only one can be installed at a time and sideloading the proposed `.vsix` replaces the stable
> one. Separate ids would let both be installed together, and both would then register the same
> command ids, view containers and settings namespace against one host. The test runners get
> their own extension directories, so [REQ-TST-056](#29161-two-artifacts-one-source-tree)'s *both,
> every time* is unaffected by this: it is about two runs, not two installations.
> **Constraint:** the committed `package.json` MUST remain the stable variant's, byte for byte.
> `vsce package` reads the manifest from disk and has no override flag, so the proposed build
> writes the two keys, packages, and restores — in a `finally`, so a failed package does not
> leave the tree carrying a manifest REQ-ARC-011 forbids. A gate MUST assert the manifest is
> unchanged after a proposed build, because "we always remember to restore it" is how a
> forbidden key reaches a release.
> **Acceptance:** `npm run build` and `npm run build -- --proposed` from the same commit
> produce two `.vsix` files differing only in the manifest's two keys; `git status` is clean
> after both.
> *Tests (retired with it):* `UT-ARC-014`, `CI-ARC-014`

> **REQ-CMD-014 (MAY)** — *Withdrawn — the proposed-API variant is retired ([REQ-DIF-076](../../REQUIREMENTS.md#86-the-side-by-side-diff-the-default-viewer))*
> **Withdrawn 2026-10-09, on the user's decision of 2026-10-08:** *"drop the proposed variant once the
> diff ships"* — the side-by-side diff stages, unstages and discards by block in the stable build, so
> the gutter toolbars this served are not needed. **Level is `MAY` so nothing here governs**; the
> text below is what it read.
> *Was:* **MUST** — The two diff gutter toolbars join the permitted menu ids
> **Requirement:** `diffEditor/gutter/hunk` and `diffEditor/gutter/selection` MUST be accepted
> alongside the ids [REQ-CMD-011](../../REQUIREMENTS.md#181-command-surface) and
> [REQ-CMD-013](../../REQUIREMENTS.md#182-menu-structure) name — appended, as REQ-CMD-013 was, so the original
> list stays readable as what was specified before the extension was ever run. They MUST appear
> **only** in the proposed variant's manifest, and only for actions that stage or discard the
> change or selection the toolbar sits on.
> **Constraint:** the menu-id gate reads the committed manifest, where these two never appear.
> It MUST therefore also read the **generated** manifest, or it would check the one file that
> cannot contain them and report a pass that means nothing — [REQ-TST-054](#2963-the-commands-nobody-has-clicked)'s
> lesson about a gate that asserts only what is already true.
> **Acceptance:** The gate accepts both ids in the proposed manifest, rejects them in the
> committed one, and still rejects an id named by no requirement in either.
> *Tests (retired with it):* `UT-CMD-014`

> **REQ-PKG-028 (MUST)** — Each variant is packaged, snapshotted and told apart
> **Requirement:** *Withdrawn 2026-10-09 with [REQ-ARC-014](#29161-two-artifacts-one-source-tree), see the Decision below:* [REQ-PKG-001…005](../../REQUIREMENTS.md#241-manifest)'s packaging gate MUST run for **both**
> variants, so a `.vscodeignore` mistake in one is not hidden by the other passing.
> **Corrected while building `WP-5.46`:** this first asked for *"each against its own committed
> file-list snapshot"*, and a second snapshot would be byte-identical to the first — the variant
> differs only in the *contents* of `package.json`, never in which files are packaged. Two
> copies of one list is a place for them to disagree with nothing to arbitrate. So: **one
> snapshot, and the gate asserts the two variants produce the same list**, which is the stronger
> claim and the one that catches a `.vscodeignore` rule that fires for only one of them.
> **Requirement:** The stable `.vsix` MUST be asserted to contain **neither** the
> `enabledApiProposals` key nor either proposed menu id, by reading the packaged manifest out
> of the archive rather than the tree it was built from. [REQ-PKG-026](../../REQUIREMENTS.md#243-distribution) says
> the key must not be in the manifest; this is the assertion that the artifact actually shipped
> without it, which is a different claim and the one a user is affected by.
> **Requirement:** *Withdrawn 2026-10-09 with [REQ-ARC-014](#29161-two-artifacts-one-source-tree), see the Decision below:* The two artifacts MUST be distinguishable without opening them — the
> proposed variant carries a distinct filename suffix and a manifest description naming the
> flag it needs to run. A user who sideloads the wrong one gets an extension whose gutter
> toolbars silently do not appear, and nothing in the UI would say why.
> **Constraint:** only the **stable** variant may be published
> ([REQ-PKG-026](../../REQUIREMENTS.md#243-distribution)), and the release process MUST NOT be able to publish the
> other by choosing the wrong file. Unverified whether `vsce publish` would refuse it — see the
> note above — so the gate is on our side of that line.
> **Acceptance:** *Withdrawn 2026-10-09 with [REQ-ARC-014](#29161-two-artifacts-one-source-tree), see the Decision below:* `npm run check:package` covers both variants; unpacking the stable `.vsix`
> finds no `enabledApiProposals`; the release step names the stable artifact explicitly rather
> than globbing.
> One artifact. The clauses about a second variant were withdrawn with
> [REQ-ARC-014](#29161-two-artifacts-one-source-tree); what stands is that the packaged manifest,
> read out of the `.vsix`, carries neither `enabledApiProposals` nor a proposed menu id.
> **Tests:** `UT-PKG-028`, `CI-PKG-028`

> **REQ-TST-056 (MAY)** — *Withdrawn — the proposed-API variant is retired ([REQ-DIF-076](../../REQUIREMENTS.md#86-the-side-by-side-diff-the-default-viewer))*
> **Withdrawn 2026-10-09, on the user's decision of 2026-10-08:** *"drop the proposed variant once the
> diff ships"* — the side-by-side diff stages, unstages and discards by block in the stable build, so
> the gutter toolbars this served are not needed. **Level is `MAY` so nothing here governs**; the
> text below is what it read.
> *Was:* **MUST** — Both variants are tested, every time
> *"we test always both, as both shall be working."*
> **Requirement:** The tier-2 and tier-3 suites MUST run against both variants on every
> invocation of those tiers and every CI run
> ([REQ-CI-001…005](../../REQUIREMENTS.md#25-continuous-integration-and-release)). **Corrected while building
> `WP-5.46`:** this first read *"on every `npm run check`"*, which was written without reading
> what that script runs — `check` is tier 1 plus the gates, and tier 2 is `npm run
> test:integration`, invoked separately. What `npm run check` MUST cover for both variants is
> the **packaging** gate of [REQ-PKG-028](#29161-two-artifacts-one-source-tree), which is the
> part that can ship a wrong artifact. The
> proposed variant's runner MUST pass `--enable-proposed-api <publisher>.<name>`; without it
> the variant under test degrades to the stable one and the run proves nothing — the control
> problem [REQ-TST-024](../../REQUIREMENTS.md#233-tier-2--integration) exists for.
> **Requirement:** The suite MUST contain at least one case per variant that **fails if the
> variant is wrong**: in the proposed variant, that the gutter toolbar contributions are live;
> in the stable variant, that they are absent **and** that staging by selection still works
> without them. A suite that passes under either build is not testing two builds.
> **Constraint:** running everything twice doubles the slowest gate in the project. Tier 1 is
> pure and variant-independent ([REQ-TST-001](../../REQUIREMENTS.md#232-tier-1--unit)) and MUST NOT be duplicated —
> only the tiers that launch an editor. Where a tier-3 flow is duplicated, the proposed
> variant's run MAY be limited to the flows that touch a proposed contribution, provided the
> limitation is recorded and the stable variant runs everything.
> **Acceptance:** `npm run check` reports two variant runs and fails when the proposed variant
> is launched without the flag. Deleting the proposed menu contributions turns the proposed
> variant's case red and leaves the stable variant's green.
> *Tests (retired with it):* `IT-TST-056`, `CI-TST-056`

> **REQ-TST-057 (MUST)** — The functionality reference is held to the code
> *"Always keep this documentation up to date, create a guard rail
> for this."*
> **Requirement:** `docs/functions/` MUST describe every command the manifest contributes,
> every test ID used as a test title, and every requirement in this document, and its links
> MUST resolve. `docs/functions/REFERENCE.md` is generated from `docs/functions/_parts/` and
> MUST equal what the parts assemble to. `npm run check` MUST fail when any of this drifts.
> **Rationale:** a reference nobody is made to update stops being true without anybody
> noticing, and a wrong reference is worse than none.
> **Acceptance:** adding a command, a test ID or a requirement without documenting it, or
> editing `REFERENCE.md` by hand, turns `npm run check:docs` red.
> **Tests:** `UT-TST-057`

> **REQ-TST-058 (SHOULD)** — Test output is read as failures and a summary
> **Rationale:** a developer read every
> line of a tier-2 label or `npm run check` to find one failure.
> **Requirement:** The repository SHOULD offer a filter that runs a test or gate command and
> prints only its failures (each with its test name and assertion) and its summaries, exits
> with the command's own code, and keeps the whole output in a file it names. A failed run
> whose failure the filter does not recognise MUST print its tail rather than nothing. A
> `PreToolUse` hook MAY apply it to bare test commands; a command that redirects or pipes its
> output, or carries `--raw`, MUST run unfiltered.
> **Acceptance:** one failing vitest case and one failing tier-2 case each come through the
> filter with the test's name and its assertion, and the run's summary; the filter's exit code
> is the command's own and the whole output is in the file it names; a failure in a shape the
> filter does not know comes through as the run's last 40 lines; a command that redirects or
> pipes its output, or carries `--raw`, runs unfiltered.
> **Tests:** `UT-TST-058`

> **REQ-TST-060 (SHOULD)** — A generated map says which file holds which export
> **Rationale:** finding an export, a setting's reader or a requirement's
> implementation cost a grep per question, or a graph query that came back truncated.
> **Requirement:** `node tools/map.mjs` SHOULD write `docs/map/INDEX.md`, one line per directory
> of `src/` with its file count and purpose, and `docs/map/<dir>.md`, one section per file with the
> file's header sentence, every exported function, class, value and type with its signature and
> first doc line, the settings keys it reads and the requirement IDs it names. The map MUST be
> generated, never edited by hand, and `npm run check:map` (part of `npm run check`) MUST fail when
> it is stale, missing a directory or describing one that is gone.
> **Acceptance:** after a new exported function with a doc line is added to a file in `src/`,
> `check:map` fails until `npm run map` is run, and the directory file then lists the function with
> its signature and doc line; an edit to a map file by hand fails `check:map`; a new directory under
> `src/` with no map file, and a map file whose directory is gone, each fail `check:map`;
> `npm run check` runs `check:map`.
> **Tests:** `UT-TST-060`, `CI-TST-060`

> **REQ-TST-062 (SHOULD)** — Each release carries its test report
> a test-report page with KPIs; no GitHub Pages: the HTML
> report is attached to the release, a Markdown summary (tables and mermaid charts) goes into the release notes, and
> the README links to the releases. Nothing generated is committed.
> **Requirement:** Tier 1 MUST write vitest's JSON beside its usual output, and every tier 2 label and tier 3 window
> MUST write mocha's results as JSON through a reporter that is the spec reporter, so their printed output is
> unchanged; all go to `test-results/` (or `GONGJUBAO_RESULTS`), which is not tracked. `tools/test-report.mjs`
> MUST turn them into one self-contained HTML page (nothing loaded from elsewhere, git's text escaped) and a
> Markdown summary: test cases per tier and per gate part with passed, failed and pending; test IDs and cases per
> area (from `docs/functions/tests/<area>.md`); time per tier, gate part and suite and the slowest cases; tier 1's
> coverage, for `src/` and `src/core/`, saying that tiers 2 and 3 measure none; every failure; and, under the
> failures, every pending case by part with the reason its skip gave, or *no reason given*.
> Every skip in a test file MUST name its reason — `skipBecause(this, reason)` in tiers 2
> and 3, `ctx.task.meta.skipReason` in tier 1 — and `check:tiers` MUST fail on one that does not. A release MUST
> install the dev environment before tier 1, so no case skips there for want of it. `tools/release-local.mjs`
> MUST write both to `dist/` after tier 3 on every run, without gating, and with `--publish` MUST attach the page
> to the release and put the summary in its notes, or say in the notes that there is none.
> **Acceptance:** a results directory with a vitest file, a tier 2 and a tier 3 file gives the counts, areas,
> times, coverage and failures above; the Markdown holds the tables and a mermaid pie for time per gate part and
> for cases per area, with a `|` in a title escaped; the page holds no `<script>`, `<link>`, `@import` or `url(`;
> the reporter run over a passing, failing and skipped case prints the spec reporter's counts and writes the three
> states; a tier 3 window is given the reporter with `-m`; the release notes end with the summary; a pending case
> carries its skip's reason from vitest's meta, from a mocha case or from its suite when a hook skipped, and the
> report lists it, with *no reason given* when there is none; each bare form of skip is rejected by file and line
> and a skip that says why is accepted.
> **Tests:** `UT-TST-062`, `UT-TST-062b`

> **REQ-TST-063 (SHOULD)** — One copy of the tests' VS Code builds for every checkout
> the disk filled with a VS Code per worktree (about 2.5 GB each: the
> tier 2 build and extest's build with its archive); one shared copy, designed and written now, measured once the
> machine is free, landed alone with a full gate.
> **Requirement:** tier 2 MUST run each label it selects on the build for that label's version in a shared cache
> (`GONGJUBAO_TEST_CACHE`, else `~/.cache/gongjubao-test`), downloaded there once by `@vscode/test-electron`;
> tier 3 MUST download extest's VS Code and ChromeDriver once into the cache and link them into the run's own
> storage, whose settings, logs and crash reports stay the run's. A download MUST happen under a lock, so two
> checkouts starting together download once, and a lock whose process is gone MUST be taken over.
> `GONGJUBAO_TEST_CACHE=off` MUST keep everything in the checkout, as before.
> **Acceptance:** two runs of the extest download into one cache run its steps once and leave both storages with
> links to the build and none to their settings; two lock holders run one after the other; a dead holder's lock
> is taken, a live one's waited for; `off` links nothing.
> **Tests:** `UT-TST-063`

> **REQ-TST-064 (SHOULD)** — A dependency report, read-only
> **Requirement:** `npm run deps` SHOULD report, without changing a file and with read requests only: the in-range
> updates of `npm outdated` (wanted above current) and, apart, its major updates (latest major above current
> major); the count of `npm audit` findings by severity, and each high or critical package with its fix; and each
> GitHub Actions pin `uses: owner/repo@<sha> # vX.Y.Z` in the workflows whose tag differs from that action's
> latest release. `@types/vscode` MUST NOT be reported as an update above the major.minor of the minimum VS Code of
> `engines.vscode`; such a version MUST be reported as held, with the reason. That minimum MUST be the lowest of
> `package.json` and `companion/package.json`, and the report MUST name the manifest that sets it; when the two
> differ, the report MUST say so as a finding. The report MUST cover the companion: "no dependencies" when it has
> none; with dependencies, the same outdated and audit report for `companion/` from its own lockfile, or, without a
> lockfile, a finding and no npm run there. When `gh` or the network fails, the
> report MUST give a note for each action not checked. `@types/node` MUST be held the same way above the major of
> the `engines.node` minimum, and a version outside the peer range of an installed package MUST be held, with the
> package and range as the reason. When `node_modules` does not match the lockfile, the report MUST say so in one
> line that tells to run `npm ci`, report nothing else and exit 1. Otherwise it MUST exit 0 whatever it finds;
> `--json` gives the same data as JSON.
> The report MUST give the `npm audit` findings of `tools/dev-env` from its lockfile, also when `tools/dev-env` is
> not installed. When `npm outdated` or `npm audit` fails, the report MUST say that the check did not run, with the
> reason, and MUST NOT give a count of 0.
> A version or an action release younger than 3 days MUST NOT be reported as an update. `min-release-age=3` MUST stand
> in the `.npmrc` of each folder with a lockfile, so that npm does not install such a version either.
> **Acceptance:** fixtures give an in-range update and a major update apart; an `@types/vscode` above the minimum
> is held and is no update, one at or below it is an update; audit counts and the high and critical list with
> their fixes; a SHA pin with a tag comment is read, a tag-only pin is not; a companion with no dependencies, one
> with dependencies and no lockfile, differing engines, and the hold taken from the lower engine; an `@types/node`
> above the `engines.node` major and a version outside a peer range are held; a `node_modules` that differs from
> the lockfile in either direction is found, one that matches is not.
> **Tests:** `UT-TST-064`

> **REQ-TST-065 (MUST)** — The tests run with the upcoming git
> *"we should make sure that we can work with upcoming versions of git"*
> **Requirement:** The tier 2 label `insiders` MUST run with the upcoming git. This is the newest commit of the branch
> `next` of `https://github.com/git/git`. It MUST have the breaking changes (`WITH_BREAKING_CHANGES`), so that it behaves
> as Git 3.0 will. The extension under test, the tests and the builder of their repositories MUST all use this git. The run
> MUST fail when the extension or the tests use another one. The label MUST NOT set a default of git by name. The build
> MUST happen once for each commit, in the shared test cache under its lock. It MUST NOT change the system. The output
> MUST name the git that ran. Without a network, or when the build fails, the label MUST run with the git of the
> system. One line MUST then say so and give the reason. The label is a signal and not a gate (REQ-CI-002). A red case
> there is an item before the next release. The other labels MUST keep the git of the system.
> **Acceptance:** Two runs on one commit build it one time. A new commit causes a new build. A listing without a commit
> for `next`, no network and a failed build each give the git of the system with the reason. A run whose PATH lost the
> upcoming git fails and names the git that it found.
> **Tests:** `UT-TST-065`

#### 29.16.2 Staging what is selected

> **REQ-DIF-049 (MUST)** — Staging is by selection, in both variants
> *"no, I want to stage by selection"* — answering both halves of
> the question [§29.15](#29151-staging-the-change-from-inside-the-diff) asked. The reference
> implementation's per-difference checkbox is **not** wanted, and the primary gesture is a
> selection rather than a whole hunk.
> **This supersedes [REQ-DIF-047](#29151-staging-the-change-from-inside-the-diff)'s choice of
> primary affordance, and nothing else in it.** REQ-DIF-047's obligations stand unchanged: a
> control that stages and one that discards, reachable without leaving the diff; no second
> inclusion model beside the index; the counter reading `N changes · M staged`. What is
> superseded is its line making the per-hunk CodeLens the primary way in.
> **Requirement:** Selecting lines in a working-tree diff MUST offer to stage **exactly the
> selected lines**, splitting the hunk where the selection does
> ([REQ-CMT-031](../../REQUIREMENTS.md#74-partial-commit)). With no selection, the gesture MUST fall back to the
> hunk under the caret and MUST say which it acted on, so an empty selection never quietly
> stages more than the user pointed at.
> **Requirement:** The gesture MUST be reachable in the **stable** variant, where no gutter
> toolbar exists: through `editor/lineNumber/context`, which this manifest already contributes,
> through the command palette, and through a keybinding. In the **proposed** variant
> `diffEditor/gutter/selection` adds a toolbar beside the selection and
> `diffEditor/gutter/hunk` one beside the hunk — both calling the same commands
> ([REQ-ARC-014](#29161-two-artifacts-one-source-tree)'s parity rule).
> **Constraint:** the patch construction is [REQ-CMT-030…032](../../REQUIREMENTS.md#74-partial-commit)'s, already
> built and already fault-injected for atomicity. This requirement MUST NOT add a second way to
> build a partial patch; a selection that stages correctly but through its own code path would
> lose REQ-CMT-032's guarantee that a failure leaves the working tree byte-identical.
> **Acceptance:** Selecting two of five added lines inside one hunk and invoking the gesture
> stages exactly those two; the other three remain in the working tree and the hunk is split in
> the index. The same selection stages identically in both variants, by their respective
> routes.
> There is one build; the proposed variant's gutter-toolbar route went
> with it ([REQ-DIF-076](../../REQUIREMENTS.md#86-the-side-by-side-diff-the-default-viewer)). The stable routes stand, and
> the side-by-side view adds its block arrows.
> **Tests:** `UT-DIF-049`, `IT-DIF-049`

#### 29.16.3 The pull default, confirmed

> **No new requirement.** *"make `--rebase --autostash`, ignore `-ff`"* is
> [REQ-SYN-042](#29153-what-pull-does-when-nobody-opens-the-dialog) as already written — it
> defaults to `--rebase --autostash` and states that `--ff` is **not sent**, because a rebase
> already fast-forwards where it can and the flag would be inert. Recorded here so the decision
> is visible in the batch that took it, and so nobody writes it a second time.

### 29.17 Review mode

The decisions, recorded as R1 to R8 in
[docs/DESIGN.md](../DESIGN.md): the setting `gongjubao.reviewMode` is `none` (the default), `some` or
`all`, in the user's own settings only; stash is never reviewed; no dry run of a remote-changing step; Apply
re-runs the plan and compares; hooks never run in a dry run but are named; the existing confirmations stay;
choices made in a dry run are replayed, not asked again; first focus on the page title, Escape cancels,
Ctrl+Enter continues.

> **REQ-RVW-001 (MUST)** — The review page shows each command as it would run
> **Requirement:** The review page MUST show every step of a plan in a form that the shells of the system
> read as the same words; on Windows PowerShell, cmd and Git Bash. A command with no such form MUST NOT be
> copied, and a message says why. The step has the executable by its basename, each argument that is not plain
> quoted, every control, format, bidi or line-separator character drawn as a visible escape, and every
> credential (a URL's password or token, an `Authorization` header, the argument after `--token`) masked. Its input is shown
> as at most 64 KiB with its full size and sha256; its environment is shown.
> **Acceptance:** an argument with a space, a quote, `$(…)` or an empty argument is shown quoted; a
> right-to-left override in an argument is visible as an escape and not raw; a push URL with a token shows
> no token.
> the page shows the command line, the same on every step.
> **Tests:** `UT-RVW-001`

> **REQ-RVW-002 (MUST)** — The page can only answer yes or no
> **Requirement:** The page MUST receive text only and MUST be able to send only the messages the host
> declares (ready, a decision with plan id and nonce, a link by index, a copy by step). Nothing it sends
> becomes an argument. The host MUST take one decision per plan; a second, a later or a stale message is
> refused.
> **Acceptance:** a message of any other shape, a decision with the wrong nonce and a second decision are
> each refused and change nothing.
> **Tests:** `UT-RVW-002`

> **REQ-RVW-003 (MUST)** — Continue runs exactly the plan shown, or nothing
> **Requirement:** The gate MUST fail closed. Before a reviewed command is spawned, the executor MUST
> verify it against the approved step for an exact match of executable, arguments, folder, standard input
> (by sha256) and environment, and MUST claim each step once and in order: a repeated claim, a skipped step
> and a recovery step before a step failed are refused with exit 128 and nothing is spawned. A step git
> refused on another program's `index.lock` may be claimed once more. A reviewed command that must run
> unattended is exempt only by a declaration at its call site (`EXEMPT.<name>`): the timer's fetch, the
> commit-graph write, the backup refs (the copies under `refs/gongjubao/` made before a delete, a move or a
> replace that is itself reviewed, and their letting go) and the rebase plan capture, counted by `check:architecture`
> against `tests/review-exemptions.baseline`; an exemption written any other way fails the check. A way
> out of an operation (`--abort`, `--quit`) is never reviewed.
> **Acceptance:** a different executable, one argument more or less, another folder, other input or a
> changed environment variable is refused; a ticket used twice is refused; a command given a different
> argument array after the page opened runs as shown or not at all; an exemption added without a baseline
> entry fails `npm run check`.
> what runs is what was shown.
> **Tests:** `UT-RVW-003`, `UT-RVW-007`

> **REQ-RVW-004 (MUST)** — Which commands are reviewed, and that each is described
> **Requirement:** At `some` the review MUST cover the history-changing writes (pull, merge, rebase,
> cherry-pick, revert, reset, amend and other rewrites, branch and tag delete, force operations), commit,
> checkout and rollback, and every write that is not named anywhere; at `all` it MUST also cover staging;
> stash, fetch and status are never reviewed, at any level, except a fetch whose refspec stores into a local
> branch or tag (anything but `refs/remotes/`) or that prunes tags (`--prune-tags`), which moves or deletes those
> refs and is reviewed as a write; what the configuration makes a plain fetch write is not seen. A read that only
> previews (`remote prune --dry-run`) is not reviewed. Which commands are reviewed MUST be one list,
> failing closed (an unknown or missing subcommand counts as a write, and a write run with read intent is
> still reviewed). Every reviewed command MUST be shown with a title and what it does, with a link to
> git's documentation where one exists; a command with no description of its own gets a generic one.
> **Acceptance:** at `some` a merge, a push of any refspec, `update-ref` and `checkout -B` are reviewed
> and `add` is not; at `all` `add` is too; `stash push` is not at either; `log` and `rev-parse` never are; the
> branch popup's Update of a branch not checked out asks once, Prune Remote asks once (not for its preview) and
> Delete Tag asks once (not for its copy under `refs/gongjubao/tag/`).
> **Field check:** before, that Update moved the branch with no page, Prune Remote
> showed a page for its preview and Delete Tag one for its copy (IT-RVW-004, red on da3d3311).
> none, some and all; stash is never reviewed.
> **Tests:** `UT-RVW-004`, `UT-RVW-006`, `IT-RVW-004`

> **REQ-RVW-005 (MUST)** — A plan is not applied to a repository that moved
> **Requirement:** When Continue is pressed the repository MUST be read again, and when HEAD, a ref, a
> started operation, the index, or the status or content of a changed file differs from what the page
> showed, the page MUST say what moved and wait for Continue once more.
> the note MUST name the references that changed, each
> by its full name (for example `refs/remotes/origin/main`), and no reference is exempted: a reference moved by
> a fetch, by another git tool or by a linked worktree counts like any other. Naming them changes nothing about
> when Continue must be pressed again; it says why.
> a remote-tracking reference (`refs/remotes/…`) that was
> added, moved or removed while the page was open (a fetch by GongJuBao, by VS Code's `git.autofetch` or by
> another extension) MUST NOT count as a change, unless the reviewed plan may read it. A plan may read it when
> a word of a step's arguments, environment or input names it (`origin/x`, `remotes/origin/x`,
> `refs/remotes/origin/x`, `origin` for `origin/HEAD`, or `x` where no local branch or tag `x` exists, as checkout
> guesses it), and it may read every one when a step uses `@{u}`, `@{upstream}`, `@{push}`, `-` or `@{-N}`, is
> run by another program than git, or is a git command that may read one it does not name (anything but add,
> am, apply, checkout, switch, restore, commit, stash, reset, cherry-pick, revert, tag, rm, mv, clean,
> update-ref, symbolic-ref, update-index, read-tree, write-tree, commit-tree, hash-object, notes, config,
> sparse-checkout: so pull, push, fetch, rebase, merge, branch and the rest always count). HEAD, local branches,
> tags, the stash, every other reference, the index, the operation and the files count as before.
> Hooks are not counted: they are the user's own programs and may read any
> reference, but a fetch could land a moment after Continue just as well, so counting them would not protect
> the step.
> `FETCH_HEAD` is not a reference under `refs/` and was never read.
> **Acceptance:** an edit made to an already modified file while the page is open is named and nothing
> runs on the first Continue; a remote-tracking reference updated while the page is open is named in the note
> by its full name when the plan reads it, and a fetch that moves only references the plan does not read lets
> the first Continue run.
> **Tests:** `UT-RVW-005`, `IT-RVW-005`, `IT-RVW-021`

> **REQ-RVW-006 (MUST)** — The setting, and the review page: keys and first focus
> **Requirement:** `gongjubao.reviewMode` MUST be `none` (the default), `some` or `all`, with machine
> scope so a repository's `.vscode/settings.json` cannot turn it off; any other value reads as `none`.
> **Set Review Mode…** MUST offer None, Some and All, each with the setting's own description and the
> current one marked, and MUST write the choice to the user settings; while the level is `some` or `all`
> a status-bar item MUST show it (`Review: Some`, `Review: All`), open the same choice, and follow the
> setting when it changes.
> At `some` or `all` a reviewed command MUST open a tab *Review: <title>* that holds the command until it is
> answered. The page MUST show a toolbar with **Cancel**, **Dry Run** (see
> [REQ-RVW-008](#2917-review-mode)) and **Continue** (the primary), the title, what the command
> does, the repository, the files and references it names, and each step. The title MUST have focus when the
> page opens, so a stray Enter confirms nothing; Tab from the title MUST NOT reach Continue before the
> page's own content; **Escape** and closing the tab MUST be Cancel and run nothing; **Ctrl+Enter**
> (⌘+Enter on macOS) MUST be Continue. The operation's own cancel while the page is open MUST close the
> page and cancel. The existing confirmation dialogs stay, and the page is the last gate.
> **Acceptance:** at `none` an empty commit runs and no tab opens; at `some` the same commit opens one tab
> and HEAD does not move; Escape leaves HEAD where it was; Ctrl+Enter runs exactly the command shown;
> choosing Some in Set Review Mode… puts `some` in the user settings and the status bar reads
> *Review: Some*, and choosing None hides the item.
> off by default, user settings only,
> dialogs kept.
> **Tests:** `IT-RVW-006`, `E2E-RVW-006`, `UT-RVW-016`, `E2E-RVW-020`

> **REQ-RVW-007 (MUST)** — An operation of several steps is reviewed as one plan
> **Requirement:** An operation that runs several git commands MUST build its plan before the first one
> runs and show it on one page: Pull, Smart Pull and Force Pull; Rollback (one page per repository);
> Commit, and Commit and Push when the push follows the commit without the push dialog (one page per
> repository); Checkout, Smart Checkout and Force Checkout; Add Commits to Remote Branch; and the history
> rewrites (Edit Commit Message, Squash Commits, Fixup, Squash Into, Drop Commits, Extract Selected Changes,
> Drop Selected Changes, Interactive Rebase). The page MUST list every step in order, each with a heading
> that says what it does, and name the operation's title, what it does, how, the expected result, the
> references it moves, the remote and its URL when a step reaches one, and the hooks this repository has
> that the steps may run. What runs only after a step failed (a rewrite's `git rebase --abort` and the
> checkout back onto its branch, the removal of Add Commits' temporary worktree) MUST be listed as the
> plan's recovery. Every command of the operation MUST run on that page's one ticket, its recovery
> included, so no command of it is asked about on a page of its own. A command that git's answer decides
> (the choice after a refusal over local changes, a stash pop) is not on the page: a choice leads to a new
> page, and the stash pop, which no level reviews, is said in the description. Cancel MUST run nothing of
> the operation; in a loop over repositories it stops there and names the repositories not done. At level
> `none`, and in an untrusted workspace, no page MUST be shown and the page's own reads (the remote's
> URL, the hooks folder) MUST NOT be made, so the operation spawns what it did before review mode.
> **Acceptance:** at level `some`, each operation above asks exactly once (Smart Pull and Smart Checkout
> once more after the refused command's own page) and every step runs on that ticket; a reword whose third
> step fails runs `git rebase --abort` and the checkout back without another page, and HEAD is on the
> branch again; at level `none` each spawns exactly the writes it spawned before; untrusted, no page is
> shown and nothing moves.
> **Tests:** `IT-RVW-007`

> **REQ-RVW-008 (MUST)** — A dry run happens in an isolated copy
> **Requirement:** For a plan that can be tried locally, the page MUST offer **Dry Run**, and a dry run
> MUST run every step on a copy of the repository and never on the repository itself. The copy is the git
> directory without its object store (objects are borrowed read-only through `objects/info/alternates`, so
> nothing the dry run creates reaches the real store) and the tracked and untracked files (ignored files
> are left out, and the page says so), placed under the extension's global storage and never under a
> workspace folder. Every step's folder is moved into the copy and a step that cannot be moved refuses
> the dry run. Hooks MUST NOT run in the copy: `core.hooksPath` is pointed away and persisted in the copy's
> own config, so git run by hand in the copy does not run them either. Signing is off in the copy and LFS
> files are pointers. The page MUST name the hooks the real run would run and say how large the copy
> will be before it is made, and the copy MUST be cancellable while it is made.
> **Acceptance:** after a dry run that commits and merges, the real repository's refs, index, working tree
> and config are byte-identical to before, the copy's history is present through the borrowed objects, an
> untracked file is in the copy and an ignored one is not, and a `pre-commit` hook that writes a marker
> file never writes it.
> hooks never run in a dry run; they are named.
> **Tests:** `UT-RVW-008`, `IT-RVW-008`, `IT-RVW-020`

> **REQ-RVW-009 (MUST)** — A dry run has no network
> **Requirement:** The copy MUST NOT be able to reach any remote, by any transport including a local
> path: every remote URL in the copy's config is replaced by a blocked one, `GIT_ALLOW_PROTOCOL=none`
> and no credential helper, askpass or ssh command are set, and an include or `-c` option cannot undo this.
> A step that reaches a remote (fetch, the fetch half of a pull) MUST be skipped in the dry run and shown as
> skipped, described from local references. A plan with a push or another remote-changing step MUST offer
> no **Dry Run** button at all, and no tooltip about it.
> **Acceptance:** a plan containing a push shows no Dry Run; a fetch in a dry-run plan is shown as skipped
> and the remote's refs are unchanged; git run in the copy against `origin` fails without contacting it.
> no dry run on push or other remote-changing actions.
> **Tests:** `UT-RVW-009`, `IT-RVW-009`

> **REQ-RVW-010 (MUST)** — A dry run refuses what it cannot contain
> **Requirement:** A dry run MUST be refused, with the reason on the page and nothing copied, for an
> untrusted workspace, a repository with linked worktrees, submodules or a nested or bare layout, a git
> directory containing a symbolic link or `core.worktree`, a `commondir` file, a reference store at a path of
> its own, a configuration that includes a file of the working tree, a git that does not read its
> configuration from the environment, a storage that is a link, a step that is not
> one of the commands a dry run is for, and a step whose arguments or options name a path outside the copy
> or move or configure git. A step in the copy MUST NOT leave the copy through a tracked link. A rebase
> continued in the copy MUST NOT run a command the plan did not: an `exec` line the copy's todo gained
> stops it and is named. Each git command in the copy, reads too, MUST have the isolation. The dry run MUST
> stop when a step switches on a program that the copy did not have, and MUST fail when its result cannot be
> read. The message of a commit MUST NOT add a command to a rebase. The comment marker of a repository MUST NOT
> add a command to a rebase.
> **Acceptance:** each case above produces a refusal that says why, and writes nothing outside the copy.
> **Tests:** `UT-RVW-010`, `IT-RVW-010`

> **REQ-RVW-011 (MUST)** — The dry run's result page
> **Requirement:** After a dry run the page MUST show each step as run (exit code, duration, the end of
> stderr), with **Cancel** and **Apply** in place of Dry Run and Continue, the hooks not run, and the copy:
> links to open a file of the copy, to open the copy in a new window, to reveal it in the file manager and
> to compare a file with the real one. It MUST say that git commands typed by hand in the copy are not
> isolated like the dry run itself (hooks and remotes stay blocked in its config, but the commands run
> with the user's own environment and any path they name), and that a copy opened in a window stays in
> Restricted Mode. Git console entries for the dry run MUST be marked as such.
> **Acceptance:** after a merge dry run, the page lists the steps as run, the links open the copy, the
> note is present, and Cancel leaves the repository as it was and removes the copy.
> links to the sandbox; cancel and apply in the result view.
> **Tests:** `IT-RVW-011`, `E2E-RVW-011`

> **REQ-RVW-012 (MUST)** — Apply re-runs the plan and compares
> **Requirement:** **Apply** MUST NOT copy the copy back. It MUST check that the repository did not move
> since the plan was made (as [REQ-RVW-005](#2917-review-mode)), and if it did show what moved
> with Review again and Cancel and run nothing. Otherwise it MUST run the same plan, through the same
> gate and tickets, on the real repository, and compare the outcome (HEAD, refs, index and working tree)
> with the dry run's. Where the real run may differ (a fetch brings commits, hooks run) the page MUST say
> so beside Apply. An outcome that could not be read MUST NOT compare as equal. At most two pages are shown
> for a plan: the plan and, when a recorded choice is replayed, Apply's plan.
> **Acceptance:** with nothing moved, the real merge ends as the dry run did and the real repository was
> untouched until Apply; after an edit in between, Apply runs nothing and says what moved.
> Apply runs the steps again and compares.
> **Tests:** `UT-RVW-012`, `IT-RVW-012`, `E2E-RVW-012`

> **REQ-RVW-013 (MUST)** — A difference after Apply is an error page
> **Requirement:** When the real run ends otherwise than the dry run, the result page MUST be an error
> page that says what differs and where, and shows debug information for a report (the plan, each step's
> exit code and output, both outcomes). What ran stays as it ran; nothing is undone. Closing it with
> Escape MUST leave it so.
> **Acceptance:** a real merge that ends differently from its dry run shows the differing paths and the
> debug block, and the feature reports what ran.
> an error page with debug details.
> **Tests:** `IT-RVW-013`, `E2E-RVW-013`

> **REQ-RVW-014 (MUST)** — "Don't ask again": choices made in a dry run are replayed
> **Requirement:** A choice made inside a plan during a dry run, such as resolving a conflict by hand in
> the copy, MUST be recorded (per path and stage, content, deletion or mode), and Apply MUST replay it
> when the real run stops on the same conflicts, stage for stage, then continue to the end without asking
> again; the replay (blob writes, index updates, the continuation) is added to Apply's plan and shown on
> its page. A conflict other than the recorded ones MUST NOT be resolved by the replay and MUST be named. A
> resolution by deletion removes the file from disk too and an executable resolution stays executable;
> a step that would run a command the plan did not (a gained `exec`) is not continued. There is no list of
> actions to skip; the setting is the switch.
> **Acceptance:** a conflict resolved in the copy is resolved the same way in the real merge, which is then
> committed; a different conflict is left and named.
> "don't ask again" means recorded resolutions are replayed.
> **Tests:** `UT-RVW-014`, `IT-RVW-014`, `E2E-RVW-014`

> **REQ-RVW-015 (MUST)** — The copy is kept while in use and swept after 24 hours
> **Requirement:** The copy MUST be removed on Cancel, on Apply and when the page is disposed, unless the
> user opened it in a window or the file manager; then it MUST be kept, and the page says it is swept at
> the next activation when older than 24 hours. The sweep MUST remove only entries of the sandbox folder
> older than that and MUST NOT follow a link.
> **Acceptance:** a copy older than a day is gone after activation and a newer one stays; a sandbox folder
> that is a link is not entered.
> **Tests:** `IT-RVW-015`

### 29.18 Reports of 2026-10-28 to 2026-10-30

> **Status of this section:** a block with no DRAFT status line is a requirement like any other; a block that
> still says **DRAFT** is not yet approved. Reports that are defects against a requirement already
> written are not new requirements except where marked: they get a failing test. Every Tests entry not
> yet built is `(planned)`.

> **REQ-CMT-080 (SHOULD)** — The Changes tree opens expanded
> approved.
> **Observed:** *"Commit, Changes should be expanded by default; only if one
> folder has more than 100 changes inside it should fold and have a (192) for example right next to it."*
> **Requirement:** The Changes tree MUST show every section and folder expanded when it is first built and
> after a refresh that keeps the user's own expansion; a folder that holds more than 100 changed files
> (counted over all its descendants) MUST be collapsed and MUST show its count beside its name. A folder the
> user expanded or collapsed keeps that state until the repository changes. *Built:* "until the repository changes" is read as VS Code's own
> memory of a row's expansion, kept per row id across refreshes; a folder's id changes when it crosses 100 changes,
> so it then starts folded again.
> **Acceptance:** with 12 changed files in three folders all are visible without a click; a folder with 192
> changes is collapsed and reads `(192)`; expanding it keeps it expanded across a refresh.
> **Tests:** `UT-CMT-085`, `IT-CMT-085`
> **Numbering:** `IT-CMT-080` is taken, by *amend and sign-off are toggles on the message*
> (REQ-CMT-044, REQ-CMT-045; `tests/integration/default/editor-commands.test.ts`), so this requirement's tests are
> numbered 085.

> **REQ-CMT-081 (SHOULD)** — A change row shows its status and offers its actions on hover
> On the mockup
> (`docs/design/mockups/commit-rows.html`) the file-type icons of the icon theme, as in the
> Explorer, and for an untracked file a **Delete** (trash) action beside Stage, asking first; the status letter
> once, at the right end, approved.
> **Observed:** *"I want like in the real source control window … icons
> additionally to the checkboxes. I want revert button on hover visible and (un)stage button also."* The
> screenshot is not readable from the text; *the real source control window* is read as VS Code's own.
> **Requirement:** Each file row of the Changes tree MUST show its checkbox, then the file-type icon of the
> user's icon theme (the row's `resourceUri`, no `iconPath`: the Explorer's icon for that file), and its status
> letter once, at the right end, in the status colour (the file decoration; not repeated in the description).
> On hover or keyboard focus the row MUST show inline actions as icons with their command titles as tooltips:
> an unstaged file **Rollback** (`$(discard)`), **Stash…** (`$(archive)`) and **Stage** (`$(add)`); a staged file
> **Rollback** and **Unstage** (`$(remove)`); an unversioned file **Delete…** (`$(trash)`) and **Stage**; a folder or
> section row the same for its descendants. **Delete…** MUST ask before it acts, as the Explorer's Delete does,
> and move the file to the trash; it is also in the row's context menu. Where the file system has no trash (a WSL
> or SSH window), it MUST ask once more, over the view as REQ-NTF-021 tells or modal, whether to delete the files the trash refused
> permanently, and delete them only on **Delete Permanently**; declined, every file stays.
> **Acceptance:** hovering an unstaged modified file shows Rollback, Stash… and Stage, and Stage moves it to
> Staged; hovering an unversioned file shows Delete… and Stage, and Delete… asks before the file goes; a `.ts`
> row shows the same icon as the Explorer does for it; the letter appears once per row.
> **Tests:** `UT-CMT-081`, `IT-CMT-081`, `E2E-CMT-081`

> **REQ-CMT-082 (MAY)** — Hide a file or folder from the Changes tree
> the hide list is stored **per repository in `.git/info/`**
> (private to that clone, never committed), and hidden changes are **not** included in Commit All: only what
> is shown is committed.
> **Observed:** *"I want to be able to hide folders, so any changes will not
> appear in this window. The hide, unhide, shall be editable and accessible through an icon in this window. To
> hide a file/folder, right-click on an item and select hide."*
> **Requirement:** A **Hide** entry on a row's context menu MUST add its path to the repository's hidden list,
> kept in a file under that repository's `.git/info/` (never in the working tree, a setting or a commit);
> hidden paths MUST NOT appear in the Changes tree or its counts, and a title-bar icon MUST open the list for
> editing and unhiding. **Commit All MUST leave hidden changes out** (a hidden change is neither staged nor
> committed by it) **and MUST say how many it leaves out** in the same place that it names what it commits (the
> confirmation or the notification, for example *3 hidden changes not committed*), so nothing is skipped
> silently; the tree also says how many changes are hidden.
> **Acceptance:** hiding a folder removes it and its count; the title-bar icon lists it and unhide brings it back;
> with 2 visible and 3 hidden changes Commit All commits the 2 and says 3 hidden changes were left out; the
> hidden list is in `.git/info/` and `git status` shows no new file for it.
> **Tests:** `UT-CMT-082`, `IT-CMT-082`, `E2E-CMT-082`

> **REQ-CMT-083 (SHOULD)** — Stash from a row, and Stash All from the title bar
> *"D. stash action on each row, repository/folder or file,
> and A."* A stash action on every row of the Changes tree, and a Stash button in the Changes title bar that
> stashes everything (the issue's options A and B combined, the row action reaching down to a single file).
> **Requirement:** Each row of the Changes tree MUST offer a **Stash** action (on hover as an inline icon and in
> its context menu): on a repository row it stashes that repository's changes, on a folder row the changes under
> that folder (`git stash push -- <paths>`), on a file row that file. The Changes title bar MUST carry a **Stash
> All** button that stashes every changed repository's changes and **offers `--include-untracked`** (a choice in
> the prompt, with the git option named as [REQ-APL-041](#2918-reports-of-2026-10-28-to-2026-10-30)
> does for the rebase). Each stash asks for a message (default: the branch and the time) and the result says
> what was stashed and where it is (`stash@{0}`).
> **Acceptance:** stashing one file leaves the others changed; Stash All with `--include-untracked` leaves a
> clean tree including the untracked files; in a multi-root workspace Stash All stashes each repository with
> changes.
> **Tests:** `UT-CMT-083`, `IT-CMT-083`

> **REQ-CMT-084 (SHOULD)** — Where the commit message box lives
> a short, always-typeable message view docked directly
> under Changes and above History in the Commit container. (B1, the Source Control input, is
> not chosen.)
> **Observed:** the box should be below the files and above the History,
> always typeable.
> **Why a view:** a native tree view can show plain text above its rows but no input, so the message is a small
> view under Changes. VS Code gives every view a header the user can collapse it
> with, and an extension cannot turn that off: the view
> opens expanded and stays so unless the user collapses it, and the extension never reopens it against them.
> **Requirement:** the Commit container MUST hold, in this order, Changes, a **message view** and History. The
> message view MUST be a small typeable commit message editor that opens expanded, is never collapsed or reopened
> by the extension, and keeps its text across a refresh; Commit uses it. Its field MUST fill the view (at least
> three lines; a shorter view scrolls), with one row under it: Amend and Sign-off on the left, the subject length
> and Commit, a split button (REQ-CMT-050), at the right end. [REQ-CMT-002](../../REQUIREMENTS.md#71-layout) is amended
> from "above the changes tree" to "between Changes and History".
> **Acceptance:** the Commit container shows Changes, the message view and History in that order; the message
> view is expanded when the container first opens; typing a message and refreshing keeps it.
> **Tests:** `IT-CMT-084`, (planned) `E2E-CMT-084`

> **REQ-EDT-060 (SHOULD)** — Add to `.gitignore` chooses which `.gitignore`
> approved.
> **Observed:** *"when add to.gitignore in the commit/changes window, I want
> to be able to select any of the .gitignores in the path or to create a new one at root or at current
> location."*
> **Requirement:** [REQ-EDT-030](../../REQUIREMENTS.md#174-gitignore)'s action MUST, when more than one target
> is possible, offer a pick of: each existing `.gitignore` from the file's folder up to the repository root,
> and a new `.gitignore` at the root and in the file's folder; the pattern is shown as before and is written
> relative to the chosen file's folder.
> **Acceptance:** for `a/b/x.log` with `a/.gitignore` and the root one, the pick lists both (the nearest first)
> and a new `a/b/.gitignore` (a new one is offered only where none exists); choosing `a/.gitignore` writes the
> anchored `/b/x.log`, as REQ-EDT-030 writes its patterns. *(Corrected 2026-11-02 to match the build, the
> project's decision: the draft listed "the two new locations", but a new root `.gitignore` cannot be offered
> beside an existing one, and wrote `b/x.log` unanchored.)*
> **Tests:** `UT-EDT-060`, `IT-EDT-060`

> **REQ-APL-040 (SHOULD)** — Rebase proposes the remote default branch
> approved.
> **Observed:** *"for rebasing, the default branch to select should be the
> repository's default branch and it should be the origin version of this."*
> **Requirement:** [REQ-APL-010](../../REQUIREMENTS.md#132-rebase)'s dialog MUST preselect the remote-tracking default branch
> (`origin/HEAD`'s target, for example `origin/main`) as the new base, falling back to the upstream and then to
> no preselection, and MUST NOT preselect the local branch of that name.
> **Acceptance:** in a clone whose default is `main`, Rebase opens with `origin/main` chosen.
> **Tests:** (planned) `UT-APL-040`

> **REQ-APL-041 (SHOULD)** — The rebase options say which git option they are
> approved. Choice A: the git option is the grey text to the right of each row, for example `Edit commits before rebasing --interactive`. The dialog is the *Add Rebase Options* quick pick.
> **Observed:** *"I want to know which git option this would be, like
> --autostash."*
> **Requirement:** Every option of the rebase dialog, and every automatic behaviour it adds (autostash among
> them), MUST show the git option it passes in its label or tooltip.
> **Acceptance:** the autostash choice reads or hovers as `--autostash`.
> the dialog's rebase always passes `--no-autostash`,
> whatever `rebase.autoStash` says, and the hint names it. With uncommitted changes the dialog offers *Stash and
> Continue*, as Interactive Rebase and Drop Commits do (REQ-RWR-062), and puts the changes back with what was staged
> still staged; git's own autostash brings them back all unstaged (measured, git 2.56).
> When the rebase stops, the entry MUST be remembered by its commit for that repository and that rebase. The Continue
> that ends the rebase MUST put it back with what was staged still staged, and drop it. When it does not fit, the entry
> stays and the message names it. The message at the stop MUST say that the changes come back. An Abort MUST put the
> entry back in the same way. A Skip that ends the rebase restores nothing and names the entry.
> **Tests:** `UT-APL-041`, `IT-APL-041`

> **REQ-RVW-020 (MUST)** — Continue answers at once
> **Status:** DRAFT.
> **Observed:** *"clicking on continue in dry run mode seems unresponsive. It
> should immediately change the webview to let the user know it is processing."*
> **Requirement:** Pressing Continue or Apply on the review page MUST change the page in the same frame
> (buttons disabled, a running state shown as [REQ-RVW-008](#2917-review-mode)'s running page does)
> before the host starts any work, and the page MUST NOT accept a second press.
> **Acceptance:** the first paint after the click shows the running state, with no step started yet.
> **Test mapping:** `E2E-RVW-020` and `IT-RVW-020` are being built on branch `rvwbusy` under
> [REQ-RVW-006](#2917-review-mode) and REQ-RVW-008 as a stopgap, so the report is covered
> before this draft is decided; they move to REQ-RVW-020 when it is approved.
> **Tests:** (planned) `E2E-RVW-020`, (planned) `IT-RVW-020` (on `rvwbusy`, stopgap, see the mapping above)

> **REQ-RVW-021 (SHOULD)** — The review page uses the width it has
> The mockup (`docs/design/mockups/review-width.html`),
> variant B: running prose spans the window too, no reading measure.
> **Requirement:** The review page MUST NOT cap its content width on a wide window: step boxes, command boxes,
> notes, file lists, the expected result and running prose MUST use the editor's width, with no reading measure;
> a command wraps inside its box, and a step's effects wrap under its title on a narrow page.
> **Acceptance:** at 2 560 px the content spans the window; at 480 px nothing overlaps (as the present page).
> **Tests:** `E2E-RVW-021`

> **REQ-RVW-022 (SHOULD)** — Cancel and Continue are coloured and large enough to see
> The mockup (`docs/design/mockups/review-buttons.html`),
> variant A: the labels stay on the review page.
> **Requirement:** The Cancel, Dry Run and Continue icons MUST be at least 20 px, in distinct theme colours
> (not colour alone: the label stays), with high-contrast theme values.
> **Acceptance:** in dark, light and high contrast the three are told apart without reading the labels.
> **Tests:** `E2E-RVW-022`

> **REQ-RVW-023 (SHOULD)** — The command boxes are syntax-highlighted
> approved.
> **Requirement:** The code boxes of the review page MUST colour the command line (executable, options,
> values, paths) with theme colours only ([REQ-ARC-032](../../REQUIREMENTS.md#33-webview-contract)),
> without changing the text copied or the characters drawn by [REQ-RVW-001](#2917-review-mode).
> **Acceptance:** a command's option and value render in different token colours; the copied text is unchanged.
> **Tests:** `UT-RVW-023`

> **REQ-RVW-024 (SHOULD)** — The files of a plan are a list that folds
> The mockup (`docs/design/mockups/review-files.html`).
> **Observed:** *"files in the review mode can be a very cluttered long
> string. It should be a list of files, clickable, and foldable, folded if more than 5 files."*
> **Requirement:** The files a step names MUST be a list, one per row, each opening its diff when activated;
> a list of more than 5 files MUST start folded with its count.
> **Acceptance:** 3 files are listed open; 12 show `12 files` folded and unfold on activation.
> **Tests:** `UT-RVW-024`, `E2E-RVW-024`

> **REQ-RVW-025 (SHOULD)** — A one-command page says its own expected result
> **Observed:** *"a lot of functions, like git add -- file/path have then
> expected results like that [the generic text] … I expect some description what is happening. go through all
> the possible steps and define expected results."*
> **Planned:** every reviewed command gets its own expected result, built
> from its arguments (the paths and refs it names); the documentation agent words the sentences per command.
> **Requirement:** The review page of a command without a plan of its own (tier A) MUST show an expected result
> chosen by the command's subcommand and options and filled from the paths and refs it names, up to three paths
> by name and the rest counted. A command or an option no sentence was written for MUST keep the generic text,
> which says the result is not described.
> **Acceptance:** `git add -- src/a.ts b.md` reads that the index has the current content of src/a.ts and b.md;
> five paths read as three named and 2 more; `git notes add -m x` and an unknown command keep the generic text.
> **Tests:** `UT-RVW-025`

> **REQ-SET-040 (SHOULD)** — The welcome page sets the review mode
> approved.
> **Requirement:** The welcome page of [REQ-SET-020](../../REQUIREMENTS.md#88-gongjubaos-views-everywhere-in-vs-code)
> MUST hold a control for `gongjubao.reviewMode` (None, Some, All, each with the setting's description) that
> writes the user setting as it is changed, like its other controls.
> **Acceptance:** choosing Some on the page puts `some` in the user settings and the status bar follows.
> **Tests:** (planned) `IT-SET-040`

> **REQ-SET-041 (SHOULD)** — The welcome page opens after an update, never after a re-enable
> never open the page on a re-enable: it opens only on first install
> (REQ-SET-020) and on a new version. This supersedes the re-enable part of the rule below, and with it the
> re-enable clauses of REQ-SET-020 and REQ-SET-042.
> after **every** version change, patches and pre-releases
> included; this replaces the minor-or-major rule below. Whether an update opens it is the page's own box
> ([REQ-SET-042](#2918-reports-of-2026-10-28-to-2026-10-30)).
> after an update that changes the minor or major version
> (not a patch, not a pre-release) and after every re-enable; REQ-SET-020's "MUST NOT open again" is amended.
> **Observed:** *"the welcome screen shall be displayed on every update and
> every time the extension is enabled (when it was disabled before)."*
> **Requirement:** the page MUST open on the first activation after the extension's version changed (any part:
> 0.11.5 to 0.11.6, 0.12.0, 0.13.0 or 1.0.0, a pre-release or a downgrade) while REQ-SET-042's box is ticked, and
> MUST NOT open on any other activation: not after the extension was disabled and enabled again, not after Restart
> Extensions, and not when VS Code starts the extension host again after it stopped or died. The version last
> shown is kept in the extension's own state, not in a setting.
> **Acceptance:** from 0.11.5, updating to 0.12.0 opens the page once and a second activation does not;
> updating to 0.11.6 opens it too; further starts at the version already shown (a re-enable, a restarted host),
> local or remote, open nothing.
> Reported: *"the GongJuBao settings window is opened again, but it was
> already shown once"*, after a remote extension host died of OOM and VS Code started a new one in the same window,
> the same `env.sessionId`, which the rule below took for a re-enable. So there is no re-enable detection at
> all. The session record below is removed; the page's slim *enabled again* banner went with it.
> **Re-enable, as built until 2026-11-20:** VS
> Code tells an extension nothing that marks a re-enable, so "after the extension was disabled and enabled again" was
> detected as a second activation in the same window session (`env.sessionId`, recorded in the window's own state). This also opens the page after **Restart
> Extensions**, but not after Reload Window, which starts a new session (measured on VS Code
> 1.138 and 1.144); a disable over a window close (a new session) is not detected.
> **Per side:** VS Code keeps an extension's global state once per profile, shared by the
> local window and every remote one, while each side runs its own install (for example on Windows and in
> WSL). The version last shown and REQ-SET-043's recorded defaults and marks are therefore kept per side: the
> local one under the plain key, a remote one under the key with `@` and `env.remoteName` (`@wsl`), so one side's start
> is never taken for the other's update. A side's first start after this rule has nothing recorded and does not open
> the page. Two remotes of one kind (two SSH hosts) still share a key.
> **Tests:** `UT-SET-041`, `IT-SET-041`

> **REQ-LOG-130 (MUST)** — Loading is always visible
> keep the content; when a load takes longer than **300 ms**,
> dim the view and overlay an animation: the *Updating…* badge alone was not noticeable
> (*"this one was not obvious"*). This amends [docs/DESIGN.md](../DESIGN.md) section 8 for every view.
> **Observed:** *"when I switch branch on the huge monorepo, then select
> files/commits in log, it looks like everything is stuck. But in reality it is loading. The user should never
> question if something is working; if it is loading, make it visually like this (suggestion: dim the whole log
> window and overlay a loading animation. This can be done for every loading animation we have.)"*
> **Requirement:** While the log, its details or its changed-files pane waits on git, the region MUST keep
> its content and show the *Updating…* badge at once; when the load has lasted longer than **300 ms** the
> region MUST be dimmed and carry an overlaid loading animation that is not content, and both clear when the
> data is in. A load that ends within 300 ms MUST NOT dim or animate (no flicker on quick refreshes). The
> same behaviour MUST serve every webview and tree view that loads, through the shared waiting indicator of
> [docs/DESIGN.md](../DESIGN.md) section 8. The animation respects reduced motion (a static indicator) and the
> overlay does not take focus from the keyboard.
> **Acceptance:** after a branch switch on a repository where the log takes 5 s, the old rows stay, the badge
> shows at once, and from 300 ms the region is dimmed with the animation until the rows are in; a 100 ms
> refresh never dims.
> progress shows only for work the user started: a refresh the
> repository watchers run unasked (an edit outside VS Code, a ref an automatic fetch moved) shows no bar; one an
> operation of the user's waits on, and a branch switch, keep it. A Log reload nobody asked for keeps the user's
> place: as many rows as were shown, the row at the top of the view where it was, the selection.
> **Tests:** `UT-LOG-130`, `IT-LOG-130` (the tree views' progress bars, none for a watcher's refresh), `UT-LOG-130b` (the Log's three regions), `E2E-LOG-130` (the Log's three regions), `E2E-BRN-022` (the views' bar while git switches)

> **REQ-LOG-131 (SHOULD)** — The log's context menu is the same as every other menu
> approved. Choice A: on the newest unpushed commit, *Push All up to Here…* reads **Push**; further down it keeps its name.
> screenshot-less reading is [docs/DESIGN.md](../DESIGN.md) section 7.4 (one menu component).
> the Log's menu is VS Code's own context menu (see
> [REQ-CMD-012](../../REQUIREMENTS.md#182-menu-structure)), which is what "the same as every other menu" now means.
> **Requirement:** Right-click in the log MUST open VS Code's own context menu (`webview/context`, its look, keys
> and group separators); on the newest commit of a branch not yet on its remote the menu MUST offer **Push** (to
> its upstream, or the push dialog when it has none).
> **Acceptance:** the menu is VS Code's, opened by right-click, the Menu key and `Shift+F10`; Push is on the
> unpushed tip and absent on a pushed one.
> **Tests:** `UT-LOG-131`, `E2E-LOG-131`

> **REQ-LOG-132 (SHOULD)** — A commit's files are boxed and coloured by status
> On the mockup (`docs/design/mockups/log-files.html`)
> the name, not the letter, goes in the box: the file name in a bordered box in the status colour,
> the letter after it in grey, the box itself the link, and a rename as two boxes with → between them. The redrawn
> mockup approved.
> **Observed:** *"In commit details you have M A D and filenames all without
> colors or bordered boxes. It should be more visually appealing and obvious that these things are
> clickable."*
> **Requirement:** In the details pane each changed file's name MUST sit in a bordered box drawn in its status
> colour (`gitDecoration.modifiedResourceForeground`, `addedResourceForeground`, `deletedResourceForeground`,
> `renamedResourceForeground`: border, text and a light tint), and the box MUST be the link that opens the file
> (as the row does today), showing a pointer and an underline with a stronger tint on hover and the focus
> outline on keyboard focus. The status letter (M, A, D, R; never the raw `R100`) MUST follow the box in
> `descriptionForeground`, so colour is never the only cue. A deleted file's name is not struck through (inside
> the box the line hurt reading; the box colour and the D carry it). A rename MUST show two boxes, the old name (dashed, not a link) and the new name, with → between them.
> **Acceptance:** each box is drawn in its own status's colour as the theme gives it; M, A and D rows differ in box
> colour, and every row in the grey letter after the box. R is told by its letter and its two boxes, not by colour:
> Default Dark Modern gives `renamedResourceForeground` the same value as `addedResourceForeground` (both
> `rgb(115, 201, 145)`, measured in E2E-LOG-132, 2026-11-02). Hovering a box
> shows a pointer and an underline; Tab reaches each file box once, and Enter opens it; a rename reads
> `[old] → [new] R`.
> **Tests:** `UT-LOG-132`, `E2E-LOG-132`

> **REQ-LOG-133 (SHOULD)** — Compare the repository with its remote
> approved. Choice C: it always asks which remote branch, with the branch's upstream preselected.
> **Observed:** *"a compare with remote button in the repositories view and
> in the git log view to diff all repository against the remote."*
> **Requirement:** A **Compare with Remote** action on a repository row and in the log toolbar MUST open the
> changed-files comparison of the repository's HEAD against its upstream (or the remote branch the user picks, the upstream preselected), as
> [REQ-HIS-027](../../REQUIREMENTS.md#92-show-history-for-selection)'s two-revision compare does, in the
> repository the row belongs to.
> **Acceptance:** on a branch two commits ahead the action lists the files those commits change.
> **Tests:** `IT-LOG-133`

> **REQ-DIF-100 (SHOULD)** — The changed words stand out; the rest of a changed line is quiet
> **Amended in part by [REQ-DIF-123](#2936-diff-blocks-are-continuous-rounded-and-in-vs-codes-diff-colours):** the changed characters take the theme's text colour over their side's line colour, as VS Code's diff; the contrast of 1.5 is no longer asked.
> approved.
> **Observed:** *"when a line has one word different then the whole line
> shall be shown as modified (this is good) but the actual change shall be highlighted (more contrast,
> brighter) and the parts that are the same shall have more dull background."*
> **Requirement:** In a replaced block the whole line MUST keep the block's background, the characters that
> differ ([REQ-DIF-057](../../REQUIREMENTS.md#85-the-three-pane-comparison)) MUST use a clearly
> stronger background than the line, and the unchanged text of the line MUST be duller than the changed
> characters in every theme including high contrast. Colours come from the theme.
> **Acceptance:** the contrast ratio between the changed characters and the rest of their line is at least
> 1.5 in dark and light.
> **Tests:** `UT-DIF-100`, `E2E-DIF-105` (the contrast, in the two-column diff)

> **REQ-DIF-101 (SHOULD)** — The diff toolbar is icons with tooltips
> approved. Choice B: icons only on every webview toolbar (diff, three-pane, merge, rebase plan). This supersedes D4 A; see [docs/DESIGN.md](../DESIGN.md) section 7.1.
> **Requirement:** Every control of the diff toolbar MUST be an icon with a tooltip naming it
> ([REQ-TW-015](#2922-title-bars-that-are-words-rather-than-buttons)'s rule for webviews), with
> a toggled state shown and keyboard focus.
> **Acceptance:** no word is visible in the toolbar; each icon's tooltip names its action.
> **Built:** the text of a `.tw-toolbar` button is not drawn (three-way.css), every icon button carries an `aria-label`; the review and rebase plan page gets it through the same stylesheet.
> **Tests:** `UT-DIF-101`, `E2E-DIF-101`

> **REQ-DIF-102 (SHOULD)** — Ctrl+F searches within the diff and merge tabs
> Reported as *"ctrl+f"*: pressing
> Ctrl+F in a diff or merge tab does nothing. Read as the report it is: the key MUST search the tab.
> **Requirement:** In every diff and merge tab of the extension (the two-way and three-way comparison, the
> merge view, a conflicted file's tab) **Ctrl+F** (Cmd+F on macOS) MUST open a find box that searches the text
> of the pane that has focus (the focused column, or the result column of a merge), with next and previous
> match, the match count, case sensitivity and Esc to close; it MUST NOT search another tab or panel.
> The key is registered like the tab's other keys ([REQ-DIF-055](../../REQUIREMENTS.md#85-the-three-pane-comparison)'s
> conflict check applies to it).
> **Acceptance:** in a diff tab Ctrl+F opens the box, typing a word highlights its matches in the focused
> column and Enter goes to the next; Esc closes it and returns the focus to the text.
> the box is VS Code's find widget
> (DESIGN.md §11.1, mockup `find-widget.html`). One widget per page, floating 4 px under the searched column's
> heading and 16 px from its right edge; Ctrl+F in another column moves it there with its query and options. The
> find field is named after the column (*Find in Merged*), and holds **Match Case** (Alt+C), **Match Whole Word**
> (Alt+W) and **Use Regular Expression** (Alt+R), toggle buttons with `aria-pressed`. Enter / F3 next, Shift+Enter /
> Shift+F3 previous; Escape closes and gives the focus back to the text. The count reads `2 of 8`, `8 results` before
> a match is chosen, `No results` in `errorForeground` with Previous and Next off; it is `aria-live` and reads
> *2 of 8 found for 'token'*. An invalid regular expression sets the field's border to `inputValidation.errorBorder`,
> `aria-invalid` and the engine's message under the field. Up and Down (and Alt+Up/Alt+Down) in a field step through
> its history, find and replace kept apart, kept **per workspace**, at most 50 each. These keys belong to
> the widget and are not contributed commands; CodeMirror's own search keys (its `searchKeymap`) are taken out, so
> F3 and the rest run the widget alone. Tab walks the widget and leaves it at either end.
> **Tests:** `UT-DIF-102`, `E2E-DIF-102` (the two-column diff, the three-pane view and the merge view; the keys with the focus in the text and in the find field)

> **REQ-DIF-103 (SHOULD)** — Stage blocks and lines by checkbox in the diff from the Commit panel
> **Observed:** *"one checkbox on the right, or multiple checkboxes on hover if I
> select one line … nothing is really staged until the focus of that window changes … staging/checking does NOT
> change the other side."*
> 1A HEAD on the
> left, the checkboxes show what is staged; 2A → stays on the left edge of the band as "Revert this block", ← and
> Shift-click go, in this diff only (the three-pane compare and diffs opened elsewhere keep today's arrows); 3A
> staged on focus loss and on close, with a dot on each changed box and the line "Staged when you leave this
> window" until then; 4A line mode stays until the diff closes, the block's box shows ✓, empty or – from its
> lines; 5 Space toggles the caret's block and goes on to the next change not staged (REQ-DIF-127), Ctrl+Space the
> caret line's box (turning on line mode).
> the working tree column stays editable as in every side-by-side
> diff (typing, undo, Ctrl+S); Space and Ctrl+Space toggle boxes only while the caret is in HEAD's column, which is
> read-only and takes a caret; in the working tree column Space types. Only saved text is staged: while a checked
> block has unsaved edits it is not staged and the toolbar says "Save to stage your edits".
> **Settled:** unchecking a staged block or line unstages it; a block
> staged and then edited again shows partly checked, with the hover text "Staged differently from what you see;
> check to stage what you see.", and checking it overwrites the index's version of that block (the version it
> replaces is kept under `refs/gongjubao/backup/`); every box is reachable from the keyboard and named for a
> screen reader. A deleted line's box sits on the band at the deleted line's row; in block mode the block's box
> covers it. "From the Commit panel" is everything that runs Show Diff on a changed working-tree file: the Changes
> row (click, Ctrl+D) and Show Diff from the editor; Show Diff in New Window, the gutter, Compare and the
> three-pane view keep Index ↔ Working Tree.
> *"If I open a window from commit changes, I
> expect the staging view."* Every diff opened from the Changes view is this view: Show Diff for This Change (the
> gutter and the editor's Git submenu) opens it at the change under the caret, Show Diff in New Window opens it
> after splitting the editor, and a staged row's click opens it too (before, HEAD ↔ Staged), its staged blocks
> checked, unchecking one unstages it. With `gongjubao.diff.viewer: native` these keep VS Code's diff of before
> (Staged ↔ Working Tree; a staged row HEAD ↔ Staged). Compare with Staged Version and Compare with Local Version
> keep Staged ↔ Working Tree with both arrows, the explicit index ↔ file comparison and the one place to copy the
> staged text back into the file; their tooltips say what each does to git: → *Revert to the staged text*, ←
> *Stage this block* (each still followed by the Shift and Ctrl hints). Compare with HEAD Version keeps HEAD ↔
> Staged, and the tab that follows a staged file (REQ-DIF-092) starts from it alone now. The three-pane view keeps
> its arrows.
> *"use option A
> from the mockup"*: the line boxes sit in the block box's column at the band's right edge, and the block's box
> moves up one row to head them, beside the line above the block; it scrolls with that row (the cost the mockup
> named). A removed-lines block's box heads its first removed line's box the same way. Before, the line boxes were
> 20 px left of the block's box, which shared the first line's row.
> **Requirement:** A diff opened from the Commit panel on a changed file MUST compare HEAD (left) with the working
> tree (right), and MUST carry, for each changed block, one checkbox on the right edge of the band between the
> texts, where ← is today, one row above the block's first line, checked when the block is staged. Hovering a line
> of a block MUST show a checkbox beside that line, in the block's checkbox's column; clicking it MUST turn the block into one checkbox per line, with only that line checked, and the
> block's checkbox then shows checked, unchecked or partly checked from its lines. Checking or unchecking MUST NOT
> change either text: the left stays HEAD, the right the working tree. What is checked MUST be written to the index
> when the diff loses focus or closes, and until then each changed box and the page say it is not staged yet. A
> block or line staged earlier MUST show checked when the diff opens again, a block with some lines staged in line
> mode. Every checkbox MUST be reachable from the keyboard and named for a screen reader. The working tree column
> MUST stay editable, and what is staged MUST be the saved text: a checked block with unsaved edits MUST NOT be
> staged until it is saved, and the page MUST say so.
> **Acceptance:** with a 5-line block, checking the block and leaving the window stages all five lines and HEAD's
> text is unchanged; hovering line 38 and clicking its box shows five line boxes with only 38 checked, and leaving
> the window stages line 38 alone; reopening shows the block partly checked with line 38 checked; Space in HEAD's
> column toggles the block's box, Ctrl+Space the line's, in the working tree column Space types, and Ctrl+S saves; an unsaved edit in a checked block
> is not staged on leaving, and is once saved. Every box of a block is in one column, 4 px from the band's right
> edge, each line's box on its line's row and the block's box on the row above; a block on the file's first line
> keeps its box whole and apart from that line's box.
> *"when staging, opening a new diff waits for the staging to finish, the commit window to update and only then will the new diff window open. expected: these things work independently. stages can be queued, and diffs can be opened even if stages are being processed"* The boxes' write when the
> diff shows another file MUST NOT hold that file up: it MUST open while the write and the refresh after it run, and
> MUST keep its own texts when that refresh of the file before it ends. A diff of the same file MUST read the index only
> once the write is done. Acceptance: with `git update-index` held, Show Diff on another file reads and shows it; once
> released, the tab still shows that file; reopening the same file reads its index after the write (IT-DIF-103).
> *"the checkboxes for stashed lines don't update, only after closing the diff
> and opening again"* ("stashed" means staged). An open diff that reads the index MUST draw it again after every change
> of the index, whatever made the change: + and − in the Changes view, the boxes of another diff, a git command outside
> VS Code, a commit. The same applies to the HEAD | Staged | Local view (REQ-DIF-092), also when the status letters of
> the file do not change (MM before and after). A boxes' write that is pending or running MUST NOT be read before it is
> done. Acceptance: a diff with one block staged and one not; + on its row checks every box; `git
> reset` outside unchecks them; `git add` outside checks them again, without the diff being opened again (IT-DIF-103).
> **Tests:** `UT-DIF-103` (lines to index text, the arrows' tooltips), `IT-DIF-103` (the host's half, the routes), `E2E-DIF-103`

> **REQ-DIF-105 (SHOULD)** — Removed red, changed blue, added green, from the theme
> **Amended in part by [REQ-DIF-123](#2936-diff-blocks-are-continuous-rounded-and-in-vs-codes-diff-colours):** in the two-column diff and the merge view a changed line takes its side's line colour (removed on the older side, inserted on the newer), not the modified colour at 22 %; the three-pane view keeps it.
> *"when something is removed, it should be "red" as the main
> color, for something changed, "blue?", for something added "green". these colors should also follow the
> themes used in vscode. same is for merge view."* The designer's mockup (`docs/design/mockups/diff-colours.html`)
> approved with both answers A: a conflict takes VS Code's merge-editor orange, and the merge view's sides are
> tinted by kind, the column headings telling the sides apart.
> **Amends:** [REQ-DIF-051](../../REQUIREMENTS.md#85-the-three-pane-comparison) (an insert and a
> delete no longer share one colour; a conflict is no longer red), and through it
> [REQ-DIF-071](../../REQUIREMENTS.md#86-the-side-by-side-diff-the-default-viewer);
> [REQ-CNF-040](../../REQUIREMENTS.md#155-the-three-way-merge-view-the-default) (the `CONFLICT` box is orange, not
> red) and [REQ-CNF-041](../../REQUIREMENTS.md#155-the-three-way-merge-view-the-default) (a side is tinted by kind,
> not in the side's colour; a conflict is outlined in orange). REQ-CNF-042…044 are unchanged.
> **Requirement:** In the two-column diff, the three-pane view and the merge view, a block MUST be coloured by
> its kind, every colour a theme variable ([REQ-ARC-032](../../REQUIREMENTS.md#3-platform-constraints-and-architecture)):
>
> | kind | line background | 3 px bar at the line's left edge | changed characters | band fill / outline | insertion line |
> |---|---|---|---|---|---|
> | removed (only on the left, older side) | `diffEditor.removedLineBackground` | `editorGutter.deletedBackground` | — | removed line background / deleted gutter colour | deleted gutter colour |
> | changed (replace) | `editorGutter.modifiedBackground` at 22 % | `editorGutter.modifiedBackground` | older side `diffEditor.removedTextBackground`, newer side `diffEditor.insertedTextBackground`; in high contrast a 1 px dashed `diffEditor.removedTextBorder` / `insertedTextBorder` | modified gutter colour at 35 % / modified gutter colour | — |
> | added (only on the right, newer side) | `diffEditor.insertedLineBackground` | `editorGutter.addedBackground` | — | inserted line background / added gutter colour | added gutter colour |
> | conflict (merge view, and the three-pane view's conflicts) | `mergeEditor.conflict.unhandledFocused.border` at 14 % | the same colour | — | the same colour at 22 % / the same colour | — |
>
> The insertion line is drawn on the side that lacks the lines, in the colour of the kind. The change map
> ([REQ-DIF-059](../../REQUIREMENTS.md#85-the-three-pane-comparison)) adds a removed mark in
> `editorOverviewRuler.deletedForeground`. In the merge view each side is compared with the merged column as
> today: lines only on a side are *added*, a replaced line is *changed* with its differing characters in the
> inserted text colour, and lines only in the merged column get the side's insertion line in the *removed*
> colour; the side colours (`merge.currentHeaderBackground`, `merge.incomingHeaderBackground`) are no longer
> used for tints. The `CONFLICT` box takes the conflict colour for its border and background and
> `editorWarning.foreground` for its title. The colours are independent of
> staging: a checkbox never changes a
> block's colour. High contrast themes set none of the four diff backgrounds; the bar, the band outline and the
> text borders carry the kind there. The kind is never shown by colour alone: the band's shape (a wedge to an
> insertion line) and the insertion line tell an insert from a delete.
> **Acceptance:** in a two-column diff with one removed, one changed and one added block, in Dark Modern the
> removed lines' background is the theme's `diffEditor.removedLineBackground` (rgba(255, 0, 0, 0.2)) with a
> #F85149 bar, the changed lines carry a #0078D4 bar with the changed characters in the removed and inserted text
> colours, and the added lines' background is `diffEditor.insertedLineBackground` with a #2EA043 bar; switching
> to Light Modern and to Dark High Contrast changes every one of them to that theme's value without a reload. In
> the merge view a conflict's box border is `mergeEditor.conflict.unhandledFocused.border` and a side's one-sided
> addition has the added bar.
> **Tests:** `UT-DIF-105`, `E2E-DIF-105` (the two-column diff), `E2E-CNF-046` (the merge view)

> **REQ-DIF-106 (SHOULD)** — Add Selection to Chat from the side-by-side diff
> the side-by-side view is a webview, so chat's own chip does not see
> its selection; the view offers *Add Selection to Chat* itself. Measured: `workbench.action.chat.open` with
> `attachFiles` and a plain 1-based IRange gives the chip `README.md:2-5` even while the view is active; a
> `vscode.Range` loses the range.
> **Requirement:** While chat is available (the command `workbench.action.chat.open` exists; the context key
> `gongjubao.chatAvailable`), the side-by-side diff MUST offer *Add Selection to Chat* as a toolbar icon, an entry in
> VS Code's own right-click menu on a column's text ([REQ-CMD-012](../../REQUIREMENTS.md#181-command-surface)), a key
> (`Ctrl+Alt+Shift+C`, macOS `Cmd+Alt+Shift+C`, bound by no VS Code default) and a Command Palette entry; none of
> them while chat is not available. It MUST run `workbench.action.chat.open` with
> `{attachFiles: [{uri, range}]}`: `uri` the working-tree file, `range` a plain object
> `{startLineNumber, startColumn: 1, endLineNumber, endColumn}`, 1-based, covering the selected lines whole. A
> selection in the column that is not the working tree is moved to the working tree's lines: unchanged lines by
> the blocks above them, an end inside a changed block to that block's extent on the working-tree side. When only
> lines the working tree deleted are selected, or the comparison has no working-tree column, the whole file is
> attached (no `range`). A caret with no selection attaches its line.
> **Acceptance:** with the working tree one line longer at the top, selecting the working tree's lines 2–5
> attaches the file with `{2, 1, 5, <line 5's length + 1>}`; selecting the staged column's lines 2–3 attaches the
> working tree's 3–4.
> **Tests:** `UT-DIF-106` (the mapping and the arguments, core), `IT-DIF-106` (the command's call, the key's clash check), `E2E-DIF-107` (a selection by keys, the chip, the button and the menu)

> **REQ-DIF-110 (SHOULD)** — Replace in the find widget, only where the text can change
> the find widget has replace (DESIGN.md §11.1).
> **Requirement:** In a column whose text can change (the working tree's column of the two-column diff, Merged in
> the merge view) the widget MUST offer **Toggle Replace** (Ctrl+H opens find with it), a replace field holding
> **Preserve Case** (Alt+P), **Replace** (Ctrl+Shift+1, the current match, then the next) and **Replace All**
> (Ctrl+Alt+Enter, one undo step). With Use Regular Expression on, `$1`… and `$&` in the replacement take the
> match's groups. In a read-only column Toggle Replace MUST be hidden, not shown off, and Ctrl+H MUST open find and
> say once *Replace is off: <column> is read-only.* In Merged, Replace All MUST leave matches inside a conflict
> that is still open and say how many it left.
> **Acceptance:** in the working tree's column Replace All of `needle` by `pin` changes every match and Ctrl+Z
> brings them all back; in HEAD's column Ctrl+H opens find with no Toggle Replace and the note; in Merged with one
> match inside an open conflict, Replace All changes the others and says one was left.
> **Tests:** `UT-DIF-110`, `E2E-DIF-110`

> **REQ-DIF-111 (SHOULD)** — Find in Selection
> add Find in Selection (Alt+L).
> **Requirement:** The widget MUST have a **Find in Selection** toggle after Next (Alt+L, `aria-pressed`). Turning it
> on takes the column's selection as the range (an empty selection: the caret's line), drawn in
> `editor.findRangeHighlightBackground`; the range stays when the caret moves, follows edits, and limits the
> matches, the count, the change map's ticks and Replace All. Ctrl+F neither seeds the query from a selection over
> several lines nor turns it on; moving the widget to another column turns it off.
> **Acceptance:** with lines 1–10 selected and the toggle on, `needle` (on lines 5, 20 and 35) counts 1; the toggle
> off counts 3.
> **Tests:** `UT-DIF-111`, `E2E-DIF-110` (Find in Selection by real keys)

> **REQ-DIF-112 (SHOULD)** — The matches on the change map
> mark the matches on the change map strip.
> **Requirement:** While the widget is open, each match of the searched column MUST be a 2 px tick in
> `editorOverviewRuler.findMatchForeground` over the strip's right 5 px; the current match spans the strip, 4 px,
> outlined in `foreground`. Every column has its own change map (4A, owner 2026-11-15; before it a
> column with no map got a strip of its own while the widget was in it), so the ticks go on the searched column's.
> The strip stays `aria-hidden`; the ticks go when the widget closes.
> **Acceptance:** three matches give three ticks on the searched column's strip and the current one is the wide
> one; in the two-column diff's HEAD column the ticks are on its own change map, which stays on Escape.
> **Tests:** `E2E-DIF-110` (the ticks in the working tree's change map and in HEAD's)

> **REQ-DIF-107 (SHOULD)** — Word wrap in the diff and merge tabs, and Alt+Z
> Alt+Z is a session override for the three tab kinds
> together that never writes `editor.wordWrap`; `editor.wordWrapColumn` and `bounded` are honoured; per-language
> overrides are read for each file shown. Measured: a plain Alt+Z in any of the three tabs did nothing
> (no wrap, no setting written, the text editor behind not toggled).
> **Requirement:** The side-by-side diff, the three-pane compare and the merge view MUST wrap as
> `getConfiguration('editor', <the shown file's document>)` gives `wordWrap` and `wordWrapColumn` (so `[lang]` settings
> apply): `on` at the column's width, `wordWrapColumn` at N characters, `bounded` at the smaller of the two, `off` not
> at all. **Alt+Z** (*Toggle Word Wrap*, a keybinding with `activeWebviewPanelId` naming one of the three panels)
> MUST turn the active tab's wrapping the other way in every open tab of the three kinds at once: on wraps as the
> setting says, or at the width where it is `off`; off wraps nothing. The override MUST NOT be written to any
> settings, lasts until the window reloads, and a change to `editor.wordWrap` or `editor.wordWrapColumn` (any
> scope) MUST drop it. On a change each column keeps the line in its middle; the bands, the scroll sync, the staging
> boxes and the three-pane syntax colours follow the lines as drawn; the key types nothing into an editable column.
> **Acceptance:** in the side-by-side diff Alt+Z wraps a 600-character line to several rows in both columns with the
> line in the middle kept and level in both, line 3's band from HEAD's line 3 to the working tree's as drawn, and no
> `editor.wordWrap` written; a three-pane tab opened afterwards is wrapped and colours its lines in view far down;
> with `[plaintext]` `wordWrapColumn` at 20, a plain-text file's 21-character line takes two rows and a JavaScript
> file does not wrap.
> **Tests:** `UT-DIF-107`, `IT-DIF-107`, `E2E-DIF-108`

> **REQ-SET-042 (SHOULD)** — The welcome page starts with Start here, and a box says whether an update opens it
> The settings-page design
> (`docs/design/mockups/settings-page.html`): a box **Open this page after updates**, on by default (1B); install and
> re-enable always open the page; **Start here** at the top (4A).
> **Requirement:** The welcome page's banner MUST hold a box *Open this page after updates*, ticked unless the user
> unticked it, kept in the extension's own global state (not a setting). While it is unticked an update MUST NOT open
> the page; a first install still does, a re-enable never does ([REQ-SET-041](#2918-reports-of-2026-10-28-to-2026-10-30)).
> The page's settings MUST begin under a heading **Start here**, holding the five settings of REQ-SET-020
> and REQ-SET-040, and `openGitWithCommit` (REQ-TW-020). The page accepts only a boolean for the box.
> **Acceptance:** the box is ticked on a new install; unticked, an update to 0.12.0 opens nothing and neither does a
> re-enable; ticked again, the next update opens it; the box's state survives closing and reopening the page;
> *Start here* is the first heading above the settings.
> **Tests:** `IT-SET-041`, `E2E-SET-042`

> **REQ-SET-043 (SHOULD)** — GongJuBao Settings: every setting on one page
> *"A and C, C is what should be displayed on every
> re-enable or update or install"*; the proposal accepted: the welcome page becomes **GongJuBao Settings**, the page
> of `docs/design/mockups/settings-page.html`. The project's scope: every setting from the
> extension's own list; search, the table of contents and the Modified and New filters; editing every type in place
> (the two external-tool lists open settings.json); the value in effect and where it comes from, with scope chips;
> the *New in* and *Default changed* marks; *GongJuBao: Open Settings*. The mockup's gear menu is not in it.
> **Requirement:** The page MUST list every setting of the running extension's `contributes.configuration`, in its
> groups and order, after *Start here* (REQ-SET-042) and *Shortcuts* (REQ-SET-020), each with VS Code's title for it
> (`Log › Indexing: Max Commits`), its description, a scope chip (*This machine* for `machine`, *Per folder* for
> `resource`) and a control by type: a checkbox, a list, a text field, a number field that refuses what is not a
> number, a *None (null)* box where the type allows `null`, an item list with Add Item and Remove Item for a string
> array, a box per choice for an array of choices, and *Edit in settings.json* for an array of objects. A change
> MUST be written at once to the storage tab shown (User, Workspace with a folder open, Remote in a remote window),
> and only a value of the setting's declared type is written (REQ-ARC-030). Each row MUST say where its value comes
> from: *Default*, *Modified in <tab>*, the value in effect and its tab where another overrides it, and the other tabs
> that set it; a modified row has a Reset. A machine setting cannot be set on Workspace, and in a remote window is
> set on the Remote tab only, the User tab saying so with a link to it. Search MUST match every word of the query in
> the title, the id or the description and count the matches; *Modified* shows the rows set on the tab, *New* the
> rows marked. After an update the page MUST mark a setting new since the version last seen (*New in <version>*) and
> a changed default (*Default changed: a → b*), against the defaults recorded at that version; the marks stay until
> the next update; an install marks nothing. *GongJuBao: Open Settings* opens the page (it replaces *Open Welcome*).
> **Acceptance:** the page has a row for each of the declared settings; each control type writes to User and a reset
> takes it away; a word in a number field is refused with a message and nothing written; a workspace value shows on
> User as the value in effect; `reviewMode` cannot be written to the workspace; searching *fetch* lists the fetch
> settings with a count, *graphql* says nothing matches; after 0.11.5 → 0.12.0 with a setting added and a default
> changed, both are marked, and still are when the page is opened on demand.
> **Not covered:** the mockup's gear menu (Copy Setting ID, Copy Setting as JSON), a folder's value in a multi-root
> workspace, and a number's range (no setting declares one).
> every number setting
> declares a `minimum` (and `parallelSyncJobs` its `maximum`), and the page refuses a number outside that range with
> *Value must be {0} or more* (or *or less*), writing nothing, as VS Code's Settings editor flags it.
> **Tests:** `UT-SET-043`, `IT-SET-043`, `E2E-SET-043`

> **REQ-BLM-032 (SHOULD)** — The blame name is centred where both sides agree and are level, and sits towards its side elsewhere
> The mockup (`docs/design/mockups/blame-sides.html`) is
> approved with seven answers: 1 the columns move
> inwards; 2 *"centered only where the lines are level, or at least one line from the same user/change are at the
> same level, otherwise switch to left and right labeling"*, no slanted band; 3 *Not Committed Yet* only where the
> change is ([REQ-BLM-033](#2918-reports-of-2026-10-28-to-2026-10-30)); 4 a side with no
> blame leaves its column out; 5 the narrow width as proposed; 6 keyboard and mouse; 7 the three-pane compare too,
> the merge view's base not. Extends [REQ-BLM-030](../../REQUIREMENTS.md#103-blame-in-a-comparison-and-in-the-merge-view)
> (amended 2026-10-30 so that the Staged column also shows blame).
> **Design request:** *"if blame differs, make the name align to that side, if
> blame is for both, center the text in the column."*
> **Requirement:** In a comparison with blame on (REQ-BLM-030), each pair of neighbouring sides has one blame
> strip between their texts: the left side's blame column, the link band, the right side's blame column, in that
> order, so both columns sit **inwards**, beside the link band. The three-pane compare has two strips (HEAD |
> Staged and Staged | Working Tree) by the same rule; the merge view's base is not covered.
> - **Shared and level: one name, centred.** A run of equal lines that both sides blame to the same commit is
>   *shared*. Where the run's lines on the two sides are drawn at the same height on at least one row, the name
>   MUST be drawn once, centred across the whole strip, on the first such row **in view**, and the run's band
>   MUST be straight (no slant); the run's rows that are not level keep the band in their own column, without a
>   second name.
> - **Otherwise: one name per side.** A line whose commit differs between the sides, a line one side does not
>   have, and a shared run that is level on no row in view MUST show the name in its own column, on the run's
>   first line in view, aligned towards that side's text (the left column's to the left, the right column's to
>   the right).
> - **In view:** a run whose first row is scrolled out of view keeps its name at the top of its visible part,
>   so a band in view is never unnamed.
> - **A side with no blame** (a conflict stage, the merge result) MUST leave its column out; the other side's
>   names stay in their column, aligned towards their text.
> - **Width:** the strip takes what its names need, but at most **30 % of the diff's width**. Past that the
>   date MUST go first (it stays in the hover), then names are shortened with an ellipsis down to 8 characters
>   per column, and only then does the strip pass 30 % and the text columns give up width; a centred name is
>   shortened last. Names keep 4 px clear of the link band's copy arrows,
  a centred one included. In the three-pane compare the **two strips together** take at most 30 % of the
  compare's width (each at most 15 %), so the three texts keep the same 70 % as the two texts of a diff
 .
> - **Keyboard and mouse:** a click on a name shows its commit, as today. The names take no focus; the caret is
>   the selection:
>   - While a side's editor has focus, the strip's cell at the caret's line on that side MUST be outlined in
>     `--vscode-focusBorder`: its own column's cell, or the whole strip's row where the line belongs to a
>     centred run, band-only rows included; the outline follows the caret and goes when the editor loses focus.
>   - A key MUST show the commit of the caret's line (proposed *Alt+Enter*, subject to
>     [REQ-DIF-055](../../REQUIREMENTS.md#85-the-three-pane-comparison)'s conflict check), scoped to
>     the diff, and write *"<author>, <date>: <subject>"* into the page's one live region (DESIGN §8.1); on a
>     line not committed yet it opens nothing and writes *"This line is not in a commit yet"*; with blame off
>     it writes *"Blame is off"*, and on a side with no blame *"This side has no blame"*. Nothing is written
>     on a caret move.
>   - The Blame toggle's tooltip names the key, read from its binding.
>   - The three-pane compare (no caret) and the merge view are not covered by this bullet.
> Line alignment, link bands and scrolling stay as REQ-BLM-030 has them.
> **Acceptance:** a commit's diff against its parent shows the shared, level lines' author once, centred; a
> changed line shows the old author against the left text and the new one against the right; after a
> two-line insertion, a shared run of four lines is centred on its two level rows, and a shared one-line run
> two rows apart shows its name in each column; scrolled into the middle of a long shared run, its name is at
> the top of the run's visible part. A conflict stage's column is absent. At about 1100 px the strip is at most
> 30 % of the diff; at 560 px the dates are gone before any text column narrows. In the two-column diff, the caret's line has an outlined cell while its editor has focus, and the key opens its
> commit. The three-pane compare shows two strips by the same rule.
> **Tests:** `UT-BLM-032` (the strip's labels, core), `E2E-BLM-032` (the side-by-side diff's strip)

> **REQ-BLM-033 (SHOULD)** — A line not committed yet reads "Not Committed Yet", on the side where the change is
> approved: lines that are staged or changed but not committed
> read **Not Committed Yet**, as `git blame` itself says, instead of a blank.
> *"not committed where the change is (right I
> guess)"*: shown on the right (newer) side only, never centred.
> **Requirement:** In a blame strip of a comparison (REQ-BLM-030, REQ-BLM-032), a line of the **right** column
> that belongs to no commit yet MUST read *Not Committed Yet* in the column's colours, in italics, with no author
> band, and on hover say the line is not in a commit; it is never centred, even where the left side's line is
> uncommitted too. In the **left** column an uncommitted line is left blank (its hover still says it is not
> committed), unless the right side has no blame (REQ-BLM-032), when the left column shows it. In the
> three-pane compare the Staged column is the right column of the first strip and the left column of the
> second, so a staged line reads *Not Committed Yet* once, in the first strip. Where the column is too narrow
> for the three words it reads *Not Committed*, whole, with no ellipsis; it is never cut further: below that
> the column keeps the width of *Not Committed* (as a name keeps 8 characters), since a cut such as
> *Not Com…* reads as a cut name.
> **Acceptance:** in Staged ↔ Working Tree, a staged line unchanged since reads *Not Committed Yet* once, in the
> working tree's column, and the Staged column is blank on it; an edited, unstaged line reads *Not Committed
> Yet* in the working tree's column with its committed author in the Staged column; committed lines show their
> author as before.
> **Tests:** `UT-BLM-033` (the rows and the strip, core), `IT-BLM-033` (the host marks the lines)

> **REQ-TW-031 (SHOULD)** — Worktrees is a view beside Repositories
> approved. Choice A: Worktrees is a column beside Repositories, which can be folded or dragged elsewhere.
> **Observed:** *"What is the worktrees at the left? How about making it a
> tab where also the repositories are?"*
> **Requirement:** The Worktrees view MUST be a view of the Git panel container, beside Repositories, and its
> own activity-bar container and icon MUST be removed. A user who had moved the view keeps their arrangement
> ([REQ-TW-018](#2924-where-the-containers-and-views-live)).
> **Acceptance:** the activity bar has one fewer icon; Worktrees is a column beside Repositories.
> **Built:** the view is the second column of the Git panel (`initialSize` 1, between Repositories' 1 and the Log's 7: the Log is 649 px wide in a 1440 px window, 871 px before); a view the user had moved stays where they put it after the update (measured, E2E-TW-031), and Reset Layout puts it back here.
> **Release:** E2E-TW-031's update case MUST run in every release run, from the previous release (the newest release tag below the version) to the run's own package; a previous `.vsix` that cannot be obtained MUST fail the run, not skip the case.
> **Tests:** `UT-TW-031`, `E2E-TW-031`

> **REQ-CNF-050 (MUST)** — A refused Continue says why and offers the way on
> D1 **B**, D2 **B**, D3 **yes** (below).
> **Observed:** *"it was the not staged files. This really needs a better
> workflow, so as if one file is finished, the next one is opened."*
> **Cause (measured, git 2.56):** `git rebase --continue` refuses while any tracked file has unstaged changes,
> even with every conflict staged, and its message names no file; merge, cherry-pick and revert continue in the
> same state. The check runs before git and is read-only (`git status --porcelain=v2`, landed in 39f580f5).
> Before git 2.98, a difference only in line endings under `core.autocrlf` counts as a change.
> **Requirement:**
> 1. **Continue by itself (D1 B).** When Save and Stage has staged the last conflict of an operation, the
>    operation MUST continue without a click (*Continue Rebase*, *Continue Merge*, *Continue Cherry-Pick*,
>    *Continue Revert*, as [REQ-CNF-033](../../REQUIREMENTS.md#154-conflicts-from-operations-other-than-merge)
>    words them), unless something blocks it: files with unstaged changes (2), a new conflict (the walk of
>    REQ-CNF-033 goes on), or a failure (shown with git's last line, the *Continue* row staying).
> 2. **A refusal over unstaged changes (D2 B).** When Continue cannot run because tracked files have unstaged
>    changes, nothing is run and the message MUST name the files (their names shown escaped, none of git's
>    "mark them as resolved" line) and offer three actions: **Stage and Continue** (they go into the commit
>    being replayed), **Show Changes** (opens the Changes tree on them), and **Stash and Continue** (keeps
>    them out of the commit; the restore may conflict, and then the changes stay recoverable in the stash and
>    the message says where, as [REQ-BRN-022](../../REQUIREMENTS.md#113-checkout) requires of Smart Checkout). A refusal that git
>    makes all the same is recognised on stdout and gets the same message.
>    **Restore at the end.** When that Continue stops before the operation's end,
>    the stash entry (by its commit, never by position) MUST be remembered for that repository and that operation,
>    and the Continue that finally ends it (the automatic one after the last Save and Stage, or a manual one) MUST
>    restore it with the same all-or-nothing restore and say so; changes that do not fit stay in the entry, named.
>    An entry no longer in the stash list (dropped or popped since) is passed over without a message. An Abort
>    restores nothing (it goes back to where the operation started) and names the kept entry; an operation ended
>    any other way (a terminal, Skip) restores nothing, and a window reload keeps the entry.
> 3. An unreadable workspace folder MUST NOT be the reported cause when git's reason is something else.
> **Acceptance:** with a rebase whose last conflict is staged and no other change, the rebase continues without
> a click; with one unstaged unrelated file, nothing is run, the message names the file and offers the three
> actions, and each does what it says (Stage and Continue includes the file in the replayed commit; Stash
> and Continue leaves it out and back in the working tree afterwards, also when the operation stops at a later
> conflict first and ends with a later Continue).
> **Tests:** `UT-CNF-050`, `IT-CNF-050` (landed, 39f580f5: the refusal, the file names, no command run), `IT-CNF-055` (the copied restore, pasted), `IT-CNF-052` (cnfauto: the three actions and the automatic continue; branch `cnfrestore`: the restore at the end, the entry dropped meanwhile, Abort)

> **REQ-CNF-051 (SHOULD)** — A multi-commit operation runs through while nothing needs the user
> the multi-step jobs run straight through, as
> REQ-CNF-050 does for one step, until a real conflict or a refusal like REQ-CNF-050's.
> **Correction:** the reported stop was not a rebase Continue. The
> screenshots show the review page of Smart Checkout and its note *"The repository changed while this page was
> open. Check the steps again, then Continue."*: the second Continue was the drift check of
> [REQ-RVW-005](#2917-review-mode), a reference having moved between showing the
> steps and running them. This requirement concerns the rebase's own steps, which run through since `cnfnext`;
> what moved is for REQ-RVW-005 to name.
> **Observed:** *"it stops in the middle with change notifications and then
> I have to click continue again. I expect that the work just works through as long as there is no manual
> merge conflict to resolve."*
> **Requirement:** An operation of several steps (rebase of several commits, a run across repositories) MUST
> proceed from step to step without a stop for a notification and MUST stop only on a conflict that needs the
> user (a conflict, or the refusal of [REQ-CNF-050](#2918-reports-of-2026-10-28-to-2026-10-30)
> over unstaged changes, with its three actions), a failure, or the end; progress is shown meanwhile.
> **Acceptance:** a five-commit rebase with no conflict ends without a click after the first Continue.
> **Tests:** `IT-CNF-051` (branch `cnfauto`)

> **REQ-DIF-104 (SHOULD)** — A title-bar button switches a diff or a merge between VS Code's editor and this extension's view
> *"1 A, 2 B, 3 A, 4 A"*: the click changes only this tab (the
> settings keep their values); a merge with unsaved resolution work asks *Discard and Switch* / *Cancel*; the
> three-pane compare has no button; VS Code's merge editor is reached through the built-in Git extension's
> `git.openMergeEditor`, the button hidden while that extension is off.
> the merge view's button is always shown; with the built-in Git
> off, a click says why and offers the `git.enabled` setting. A conflict row of Changes offers *Open in VS Code's
> Merge Editor* in its menu (amends the 2026-11-02 *hidden while that extension is off*).
> **Observed:** *"button on the top right for switching between the vscode
> version of the diff and merge views and [the reference implementation's] ones"*.
> **Today:** `gongjubao.diff.viewer` (`side-by-side` | `native`, window scope) chooses where the comparisons this
> extension opens go; `gongjubao.diff.everywhere` replaces the text diffs anything else opens with the side-by-side
> view ([REQ-DIF-090](../../REQUIREMENTS.md#88-gongjubaos-views-everywhere-in-vs-code)), and does nothing while `diff.viewer` is
> `native`; `gongjubao.merge.everywhere` replaces VS Code's merge editor, whoever opened it, with this extension's
> merge view ([REQ-DIF-091](../../REQUIREMENTS.md#88-gongjubaos-views-everywhere-in-vs-code)), reverting it first. No setting makes
> this extension open VS Code's merge editor: its own merges always open in its merge view, because the merge
> editor's command is `_open.mergeEditor`, which [REQ-ARC-012](../../REQUIREMENTS.md#31-verified-platform-limits)
> rules out. No button switches a tab from one kind to the other.
> **Requirement:**
> 1. The editor title bar MUST carry a switch button, icon `$(arrow-swap)` and a tooltip naming the destination,
>    on these tabs and no others:
>
>    | tab | when clause | the button opens |
>    |---|---|---|
>    | Side-by-side diff | `activeWebviewPanelId == 'gongjubao.sideBySideDiff'` | the same two documents in VS Code's diff editor (*Switch to VS Code's Diff Editor*) |
>    | VS Code's text diff, whoever opened it | `isInDiffEditor && resourceScheme != untitled` | the same two documents in the side-by-side view (*Switch to the Side-by-Side View*): two revisions of a repository's file as [REQ-DIF-070](../../REQUIREMENTS.md#86-the-side-by-side-diff-the-default-viewer) shows them (block arrows staging and rolling back), anything else as REQ-DIF-090 shows any two documents |
>    | this extension's merge view | `activeWebviewPanelId == 'gongjubao.mergeEditor'` | the same file in VS Code's merge editor (*Switch to VS Code's Merge Editor*), through the built-in Git extension's `git.openMergeEditor`; with `git.enabled` off it MUST say so and offer *Open Setting* instead, and with that extension not running say that, the merge view kept |
>    | VS Code's merge editor | `isMergeEditor` | the same file in this extension's merge view (*Switch to GongJuBao's Merge View*) |
>
>    The three-pane compare ([REQ-DIF-030](../../REQUIREMENTS.md#84-three-way-comparison)) has no
>    button: VS Code has no three-version compare to switch to.
> 2. The switch MUST open the same comparison (the same two revisions or documents, the same file, the same left
>    and right) in the tab group the old tab was in, close the old tab, and SHOULD keep the first visible line.
> 3. A tab opened by a switch MUST stay what the user switched it to: `diff.everywhere` and `merge.everywhere` MUST
>    NOT take it over again (as REQ-DIF-090 already leaves this extension's own native diffs alone).
> 4. The switch MUST NOT lose typed text. Unsaved edits in the working-tree column of the side-by-side view are carried
>    into the working file's document, unsaved; unsaved edits in VS Code's diff editor are kept by its document and
>    shown by the side-by-side view. A merge with unsaved resolution work, in either kind, MUST ask before switching
>    (*Discard and Switch*, *Cancel*), never discard it silently.
> 5. The switch changes only this tab; the settings keep their values.
> 6. A conflict row of Changes (REQ-CNF-034) MUST offer *Open in VS Code's Merge Editor* in its right-click menu,
>    through the same command and with the same answer while the built-in Git is off.
> **Acceptance:** a file's Staged ↔ Local comparison in the side-by-side view switches to VS Code's diff editor with
> the index on the left and the file on the right, in the same group, the side-by-side tab gone; switching back shows it
> side-by-side again with its arrows; a diff of two untitled documents has no button; a conflicted file's merge view
> switches to VS Code's merge editor and stays there with `merge.everywhere` on; with unsaved resolution work the
> switch asks first and Cancel keeps the work.
> **Constraints:** `git.openMergeEditor(uri)` is the built-in Git extension's command (read in VS Code 1.138's
> `extensions/git/dist/main.js`: it takes the file's Uri and needs the file in one of that extension's repositories;
> the Command Palette hides it). It is not underscore-prefixed, so REQ-ARC-012 allows it, but it carries no
> compatibility promise either, and it is not there while the user has turned the built-in Git extension off
> ([REQ-ARC-002](../../REQUIREMENTS.md#23-relationship-to-existing-extensions)): the button is then hidden.
> **Tests:** (planned) `UT-DIF-104`, (planned) `IT-DIF-104`, (planned) `E2E-DIF-104`

> **REQ-BRN-080 (SHOULD)** — A Branches view below Repositories
> **Observed:** a branch list with the actions the reference implementation's branches popup has.
> sections Local / origin / Remote; placement B, its own native view below
> Repositories, for the selected repository, one heading per repository when none or several are selected.
> Mockup: `docs/design/mockups/branch-list.html`; DESIGN.md §11.2.
> **Requirement:** A view *Branches* MUST list the branches of the repository selected in Repositories (or, through
> its repository, in Worktrees), or, with none or several selected, each repository under its own heading. Each repository MUST have *Local* (the checked-out
> branch first, with the `check` icon and a highlighted label), one section per remote with its remote-tracking refs
> (`cloud`, described `fetched <age> · <count>`, `<remote>/HEAD` left out) and one *Remote* section per remote
> (REQ-BRN-081). Names sharing a first segment with another branch fold under a `folder` row (REQ-BRN-004's rule).
> A local row's description is `↓incoming ↑outgoing → upstream`, `→ upstream gone` or `no upstream`, with the
> folder of another worktree that has the branch out first (`folder-opened` icon; Checkout is not offered, Open
> Worktree is). An upstream that is gone colours the label `list.warningForeground` (REQ-BRN-085). Every row's
> accessible name says in words what its icon and colour show (*checked out here*, *2 incoming, 1 outgoing*,
> *upstream gone*, *checked out in worktree wtpath1*, *not fetched*).
> **Acceptance:** with `main` checked out, `feature/a` and `feature/b` local, `origin/main` fetched: Local lists
> main (check) then a `feature` folder with a and b; the origin section lists `main`; a branch whose upstream was
> pruned reads `→ origin/x gone`. Selecting the repository in Repositories, or the workspace in Worktrees while it is
> on another branch, lists that repository with its checked-out branch first.
> **Tests:** `UT-BRN-080`, `IT-BRN-080`, `E2E-BRN-083`

> **REQ-BRN-081 (SHOULD)** — The Remote section asks the server when it is opened, never by polling
> `git ls-remote` when the section is opened and on Refresh, never polling,
> with the drawn states (loading, listed, failed with Retry, offline keeping the last listing).
> **Requirement:** The *Remote* section MUST start closed and unasked. Opening it MUST run `git ls-remote --heads
> --end-of-options <remote>` once, with the view's progress bar and an *Asking <remote>…* row while it runs; Ask
> the Server Again on the section asks again; nothing polls. Each server branch MUST be marked against the last
> fetch: *same as fetched*, *moved to <hash>* (modified colour), *not fetched* (untracked colour), and a fetched
> branch the server no longer has *deleted on the server*. A failure MUST be one row in the error colour with
> git's first line that retries when clicked, and a failure after an earlier answer keeps that answer under a
> *Last listed <time>* row.
> **Acceptance:** opening Remote for a remote with branches main (fetched, same), moved (fetched, moved on the
> server) and new (not fetched), and a fetched old the server has deleted, lists the four with those states; with
> the remote's URL pointing nowhere, opening it shows the failure row and Retry asks again.
> **Tests:** `UT-BRN-081`, `IT-BRN-081`

> **REQ-BRN-082 (SHOULD)** — Selecting branches sets the Log's branch filter
> a click or a multi-selection replaces the Log's branch filter.
> **Requirement:** Selecting rows in Branches (a click, Enter, Ctrl/Shift+click) MUST replace the Log's branch
> filter with exactly the selected branches (REQ-LOG-118's several values), as full refs like the Log's branch
> picker: a local row by `refs/heads/<name>`, a remote-tracking row by `refs/remotes/<remote>/<name>`, a server row
> by its remote-tracking ref when it was fetched. A server
> branch never fetched MUST set nothing. Emptying the selection (Escape) MUST clear the branch filter.
> **Acceptance:** selecting `feature/a` filters the Log to it; adding `origin/main` to the selection filters to
> both; selecting only a server branch never fetched leaves the filter as it was; Escape then clears it.
> **Tests:** `UT-BRN-082`, `IT-BRN-082`

> **REQ-BRN-083 (SHOULD)** — The rows' actions are the branches popup's, and five new ones
> 2 A, *Compare Three Branches* with 3 selected opens the three-pane compare of
> the three tips; 3 B, *Diff to local* on an origin row compares origin/X with the working tree (Show Diff with
> Working Tree), so the mockup's *Compare with Local X* is not offered.
> **Requirement:** A row's context menu MUST reuse the commands the branches popup and the Log's ref chips run, in
> the groups switch, sync, apply, compare, edit, acting in the row's repository: Checkout (not on the current
> branch nor one out in another worktree), Open Worktree, New Branch From…, Checkout and Rebase onto Current, Pull
> (current branch), Push (current branch, or the row's local branch: that branch), Update, Fetch, Rebase Current onto Selected, Merge into Current, Compare with Current,
> Show Diff with Working Tree, Rename…, Delete, Delete on Remote…. New: **Copy Branch Name(s)** (`Ctrl+C` in the
> view, one name per line), **Rename…** on `F2` (a local branch), **Fetch This Branch** (`git fetch
> --end-of-options <remote> +refs/heads/X:refs/remotes/<remote>/X`, forced as `remote.<r>.fetch` is, so a branch
> force-pushed on the server is still fetched), **Fetch and Checkout** (that fetch, then
> Checkout of `<remote>/X`), and **Compare Selected Branches**: two selected rows open the two-commit comparison,
> three the three-pane view of a file that differs between them (left, middle as base, right in selection order).
> Every write goes through review (REQ-RVW).
> **Acceptance:** Copy on two selected rows copies `a\nb`; Fetch This Branch on a server branch never fetched makes
> its remote-tracking ref and marks it *same as fetched*; Compare Selected Branches on three rows opens the
> three-pane view with their names as the column titles.
> **Tests:** `UT-BRN-083`, `IT-BRN-083`, `E2E-BRN-080`

> **REQ-BLM-034 (SHOULD)** — Ignore a revision in blame from the Log and the History
> *"keep it in the history and update the annotations to
> ignore the ignored commits"*; an ignored revision is appended to the ignore-revs file, with *Ignore for this
> session* beside it; revisions in the file are marked "ignored by blame" in the Log and History and shown as usual.
> **Requirement:** A Log row (for its selection) and a History row MUST offer *Ignore in Blame: Add to Ignore-Revs
> File* and *Ignore in Blame for This Session*. The first appends each commit's full hash, one per line, to the file
> blame reads (REQ-BLM-006): git's `blame.ignoreRevsFile` when it is set, `.git-blame-ignore-revs` at the root
> otherwise, created when missing; what the file held is kept byte for byte, its line endings followed, and a hash
> it already lists (as git reads it: up to `#`, trimmed) is not written again. A file outside the repository, in
> `.git`, or reached through a symbolic link that leaves the repository is refused, with nothing written. A link that
> leads nowhere is refused. Blame does not use a file that a link takes out. The
> second adds the commits to REQ-BLM-011's session list. Either way, every annotated editor on screen MUST be blamed
> again at once, and the commit stays in both lists. **Consistency:** every blame the extension runs, the side-by-side, three-pane and
> merge views' strips (REQ-BLM-030/031) as well as the editor's annotations, MUST pass the same ignore-revs file and
> the same session list, the session list being the window's, and a strip on screen MUST be blamed again when the
> file is written by this action, the session list changes or a `blame.*` argument setting changes. While blame uses the file (always, draft), a Log and a History row
> whose commit the file lists MUST read *ignored by blame* before its subject and in its accessible name.
> **Acceptance:** a reformat commit's line is annotated with the reformat; *Add to Ignore-Revs File* on its History
> row creates `.git-blame-ignore-revs` holding its full hash, the annotation on screen names the commit before, and
> the Log and History rows are marked; a second time writes nothing and says it is already there; a file with a
> comment and CRLF keeps both; `blame.ignoreRevsFile` naming a file in the repository is written to, one outside it
> is refused; for the session, nothing is written and Restore Hidden Revisions brings the reformat back; a side-by-side
> column, a three-pane column and a merge view's side column name the reformat, then the commit before after
> *Ignore for This Session*, the reformat again after Restore Hidden Revisions, and the commit before after *Add to
> Ignore-Revs File*; no code outside `src/core/blame/` builds a blame command, and both callers of the argument
> builders take their options from one function.
> **Tests:** `UT-BLM-034`, `IT-BLM-034`, `E2E-BLM-034`

> **REQ-BRN-084 (SHOULD)** — The title bar: Fetch and Search Branches, the rest under `…`
> **Design (DESIGN.md §11.2, placement B):** "Title bar of (B): Fetch, Collapse All, Search Branches; the rest
> under `…`."
> **Requirement:** The Branches view's title bar MUST show Fetch, Search Branches and Collapse All; under `…`
> Refresh Branches, Ask the Server Again (every remote of the repositories shown, `git ls-remote --heads`), New
> Branch… and Group by Prefix / Do Not Group by Prefix (the setting `gongjubao.branches.groupByPrefix`, default on;
> off lists every branch by its full name). Search Branches MUST offer every branch row of the repositories shown,
> folded or in a closed section, and a Remote section's rows only once it has been asked, asking no server; the pick
> is revealed and selected, so the Log filters to it (REQ-BRN-082).
> **Acceptance:** with `feature/a` and `feature/b` folded and the sections closed, Search offers `feature/b` and
> `origin/main`; picking `feature/b` selects its row and filters the Log to `refs/heads/feature/b`, with no
> `ls-remote` run; Do Not Group by Prefix lists `feature/a` flat, Group by Prefix folds it again; Ask the Server Again
> from the title runs one `ls-remote` for origin.
> **Tests:** `UT-BRN-084`, `IT-BRN-084`

> **REQ-BRN-085 (SHOULD)** — A detached HEAD row, and *gone* as a decoration
> **Design (DESIGN.md §11.2):** "detached HEAD a `git-commit` row with the short hash"; "Upstream gone: label
> and a *gone* decoration in `list.warningForeground` (a FileDecoration)".
> **Requirement:** With HEAD detached, Local MUST start with a `git-commit` row labelled with HEAD's short hash,
> described *detached HEAD*, read out *detached HEAD at <hash>, checked out here*, offering New Branch From… at that
> commit. The view MUST redraw when HEAD moves (a checkout or a detach made anywhere), without a Refresh. A branch
> whose upstream is gone MUST carry a FileDecoration in `list.warningForeground` on its label (tooltip *upstream
> gone*) and the `git-branch` icon.
> **Acceptance:** `git checkout --detach` and a rescan (no Refresh) put the hash row first, `git-commit`, with no row
> marked `check`; a pruned upstream's row has the decoration and a branch with its upstream none.
> **Tests:** `UT-BRN-085`, `IT-BRN-085`, `IT-BRN-080`

> **REQ-BRN-086 (SHOULD)** — A command on a row inside the selection acts on the selection
> **Design (DESIGN.md §11.2):** row commands "act on the selection when the clicked row is in it".
> **Requirement:** A command invoked from the context menu of a row inside a multi-selection MUST act on the whole
> selection where it can: Copy Branch Name(s), Compare Selected Branches, Fetch This Branch (one `git fetch` per
> remote with every selected branch's refspec) and Update (each branch in turn). Delete and Delete on Remote… MUST
> act on every selected row of their kind and ask once: one modal listing
> the branches with the unmerged ones marked, and for local branches one Restore for the lot. A row outside the
> selection acts on itself alone. Commands that act on one branch (Checkout, Open Worktree, New Branch From…,
> Checkout and Rebase, Fetch and Checkout, Rebase onto, Merge into Current, Compare with Current, Show Diff with
> Working Tree, Rename…) MUST NOT be offered with several rows selected.
> **Acceptance:** Fetch This Branch on two selected server branches runs one fetch and makes both remote-tracking
> refs; Update on two selected local branches behind their upstream fast-forwards both; Delete on two selected local
> branches, one unmerged, asks once naming both and marking the unmerged one, and Restore All puts both back; Delete
> on Remote on two selected remote branches asks once and deletes both on the remote.
> **Tests:** `UT-BRN-086`, `IT-BRN-086`

> **REQ-BRN-087 (SHOULD)** — Copy Branch Name in the Repositories view and the Log
> *"I want to easily copy branch name when right clicking on repositories in the
> repositories view and the log view"*.
> **Requirement:** A repository's context menu in the Repositories view SHOULD offer *Copy Branch Name*, copying the
> branch it has checked out (the unborn branch's name in a repository with no commit yet); detached, it copies nothing
> and says *No branch is checked out*. A branch chip's menu in the Log (the current branch's, a local and a
> remote-tracking branch's) SHOULD offer it too, copying the name as the chip shows it (`origin/main`); a tag's MUST NOT.
> **Acceptance:** with `x` checked out, Copy Branch Name on the repository copies `x`; on the `origin/main` chip it copies
> `origin/main`.
> **Tests:** `UT-BRN-087`, `IT-BRN-087`

> **REQ-BRN-088 (MUST)** — Branches and Worktrees choose and unchoose, and show what is chosen
> *"once selects, and again unselects"*, with the
> chosen rows on *"a different shade background like in C view"*.
> **Requirement:** The Branches and Worktrees views MUST be drawn as pages on the tree page the Changes view uses
> (REQ-CMT-090), their rows, words, menus and commands the trees' own. A click, Space or Enter on a row MUST choose it,
> and on a chosen row MUST unchoose it; Ctrl+click and Ctrl+Space MUST add or remove one row in Branches, Shift MUST
> extend, and Escape MUST unchoose every row. Arrow keys MUST move only the focus. What is chosen is what Branches
> filters the Log by (REQ-BRN-082) and what Worktrees scopes the window to (REQ-LOG-106), at most one worktree. A
> chosen row MUST be shaded, with a bar on its left edge and a bold label, whether the view has focus or not, and with
> no funnel icon; the keyboard focus MUST be only the focus ring. A section, a folder or a repository heading in
> Branches cannot be chosen: a click opens or closes it.
> **Acceptance:** a click on `feature/a` filters the Log to it and shades the row; a second click clears both;
> Ctrl+click on `main` adds it; Escape clears every choice; a right-click acts on the row without changing the choice.
> **Tests:** `UT-BRN-088`, `IT-BRN-088`, `E2E-BRN-088`

> **REQ-LOG-135 (SHOULD)** — The Log's header names the worktree that scopes the window
> **Requirement:** While a worktree chosen in Worktrees (REQ-BRN-088) scopes the window, the Log's header MUST name it
> (*LOG gongjubao-api*), ahead of any notice it shows (REQ-GIT-005). Unchosen, or replaced by a Repositories pick,
> the name MUST go.
> **Acceptance:** choosing the `gongjubao-api` worktree puts `gongjubao-api` in the Log's header; unchoosing it
> removes it.
> **Tests:** `IT-LOG-135`, `E2E-BRN-088`

> **REQ-BRN-069 (SHOULD)** — Change the sparse folders of a worktree
> *"in the worktrees, we need a way to add more folders to a
> sparce checkout … a rightclick to a menu option, opening a window similar to the worktree creation page"*; 1 B,
> folders can be added and removed, removing one refused, naming the files, while it has uncommitted or untracked
> changes; 2 A, nested repositories in an added folder are handled as Create Worktree does; 3 A, a full-checkout
> worktree gets the entry too, and Apply makes it sparse after a confirmation.
> **Requirement:** A linked worktree's row in the Worktrees view SHOULD offer *Change Sparse Folders…*, a full-checkout
> one included. The main working tree's row MUST NOT, and the command MUST refuse it with a message and no
> page: it stays full, as REQ-BRN-064 keeps it. 3 A is read as the linked worktrees': making the main checkout sparse
> would take the user's own files off the disk in the window they work in. It opens REQ-BRN-064's page without the branch and path: the folder tree
> ticked as the worktree's cone set is now, or every top-level folder for a full checkout, folders set by hand deeper
> than the tree's two levels kept as they are; each nested repository already in the worktree shown on and not
> unticked; one not there unticked, and ticking it adds it as Create does (a plain one a worktree of its own
> repository on the worktree's branch, a submodule `submodule update --init`, with the question of REQ-BRN-061 and,
> before it, the `git config` step that writes the accepted address), none added while the worktree is
> detached. The page shows the exact commands **Apply** runs: `sparse-checkout add` when folders only join a sparse
> worktree, `sparse-checkout set --cone` when one leaves or a full worktree is made sparse, with the plain nested
> repositories kept listed in the set (REQ-BRN-064's reason). A full worktree is made sparse only after a
> confirmation that the rest leaves the disk. Apply MUST be refused, naming the files, while any file it would take
> off the disk is modified, staged, untracked or ignored: measured on git 2.56, narrowing leaves a modified file in
> place but deletes an ignored one without a word, so "untracked" here is read to include ignored
> files. A skip-worktree file on the disk counts too: git status does not show it, and making a full worktree
> sparse deleted one with its edits (measured on git 2.56). Submodules outside the cone stay where they are and are
> not counted. A worktree whose sparse patterns are not cone mode (`core.sparseCheckoutCone` not `true`, or a listed line
> starting `/` or `!`) is refused
> with a sentence and no page: `set --cone` with its patterns failed and left it in cone mode. **Cancel** changes
> nothing.
> **Acceptance:** (1) A full worktree made sparse with `docs` keeps `docs` and the top-level files, its nested
> worktree with its unsaved work and its submodule, and the main checkout stays full. (2) On a sparse worktree, adding
> `app/core` runs `sparse-checkout add` and checks it out; removing `docs` takes it off the disk; ticking `vendor/sdk`
> adds it on the worktree's branch. (3) A modified, an untracked and an ignored file in a folder being removed are
> named, nothing runs, and with them gone the same Apply runs. (4) The main checkout's row has no entry. (5) The
> commands shown equal the argv run.
> **Tests:** `UT-BRN-069`, `IT-BRN-069`, `E2E-BRN-069`

> **REQ-LOG-134 (SHOULD)** — A compact graph: long links as arrows, lanes packed, the current branch whole in column 0
> 1 A (long links collapse to arrows), 2 A (a *Compact* text toggle after Match Case, on by default), 3 B (N = 6)
> with *the current branch does not collapse*, then A (HEAD's first-parent chain, pinned to column 0), 5 A (Collapse
> Linear Branches stays its own toggle).
> **Requirement:** With `gongjubao.log.compactGraph` on (default `true`), a parent link whose two commits are more
> than 6 rows apart MUST be drawn as its first and its last segment only, each ending in an arrowhead pointing at the
> other end, in its lane's colour; a link to a parent not loaded keeps its first segment and its arrow. Each row MUST
> number the lanes it still draws from the left. HEAD's first-parent chain (`git log --first-parent HEAD`, as loaded)
> MUST never collapse, MUST be drawn in column 0 on every row and a little heavier; the selected commits' own links
> MUST never collapse. A click on an arrow MUST select and reveal the commit at the link's other end, as a hash in a
> message does (REQ-LOG-052); Go to Parent / Child Commit do the same from the keyboard. The Log toolbar MUST show a
> *Compact* toggle after Match Case, past a separator, pressed while the setting is on, and the palette MUST offer
> *Log: Toggle Compact Graph*; a change is announced once (*Compact graph on* / *off*). After a checkout the reload it
> already causes moves column 0 to the new HEAD's chain, keeping the selection and the top row. Off,
> the graph is drawn as before and `log.longEdges` keeps its meaning.
> **Acceptance:** a side branch whose one commit's parent is nine rows down is drawn as two arrows, the rows between
> indented to one lane; a link of six rows is drawn whole; with HEAD on that side commit its line is column 0 on every
> row; with it selected its link is drawn whole; a click on the upper arrow selects the parent; Compact off draws the
> lane again; the command flips the setting.
> **Tests:** `UT-LOG-134`, `IT-LOG-134`, `E2E-LOG-134`

> **REQ-LOG-139 (SHOULD)** — The compact graph draws at most 5 columns; the rest share one grey bundle
> 1 row, 2 fixed, 3 A (a grey bundle with stacked arrowheads), 4 A (a click lists the other ends); DESIGN.md §11.13.
> **Requirement:** With `gongjubao.log.compactGraph` on, a row MUST draw at most 5 columns. In a row of W > 5 packed
> columns with the node in column c: c ≤ 3 keeps columns 0 to 3 and draws every column from 4 up in column 4, the
> *bundle*; c ≥ 4 keeps columns 0 to 2, draws the node in column 3 and every other column from 3 up in the bundle. The
> node and HEAD's first-parent line MUST never be in the bundle. A segment's top MUST use its row's map and its bottom
> the next row's. The segments of a row that land on the same pair of drawn columns MUST be one line: a single one as
> before; n ≥ 2 in `descriptionForeground`, `min(1.5 × √n, 6)` px wide with round caps. The arrows of a row in the
> bundle that point one way MUST be one stack: a single one as before; n ≥ 2 a 4 px stub as wide as the bundle, then
> `min(n, 3)` arrowheads 8 px wide and 3.5 px long, 3 px apart, in `descriptionForeground`. The graph column MUST be
> at most 5 lanes wide (REQ-LOG-114). With the pointer on the bundle's column of a row that has one, that row's bundle
> lines, its stacks and the bundle lines from the row above MUST be drawn in `focusBorder`, and the row's tooltip MUST
> say *n links to <subject> grouped · click to choose one*, where n is the distinct commits at the far ends of the
> bundle's arrows (the lanes in the bundle when it has no arrow) and <subject> the commit the grouped links share at
> this end (the row below for upward arrows, above for downward ones; for lines alone, the parent they all lead to);
> *n links grouped* only when they share none, as when a row's two stacks end at different commits. A click on a
> stack, where an arrow's click lands (REQ-LOG-134), MUST go to the commit when all its arrows point at one, and
> otherwise MUST open a drawn menu at the pointer (`role="menu"`, named *Links to <subject>* after the commit the
> stack's links share at this end): a title line *n links to <subject> · go to* (n the distinct commits listed) that
> is not an item, then one item per commit at the far ends in row order, at most 8, each a dot in the lane's
> colour, the subject and the short hash, named *Go to <subject>, <short hash>*; with more than 8, a separator and
> *Show N more…* (N the rest), which MUST open a Quick Pick of every commit (label the subject, description the short
> hash, the same order; subjects without `$(` icons or control marks; at most 1 000, the placeholder saying how many
> of how many when cut). The first item MUST have the focus; Up and Down wrap, Home and End, Enter or Space choose,
> Escape and Tab close and give the focus back to the row and keep the Log's selection, a click anywhere outside the
> menu (the same row included) closes it. Choosing a commit MUST select and
> reveal it as an arrow's click does. The canvas stays hidden from screen readers and the bundle is not a tab stop.
> With the setting off the graph MUST be drawn as before.
> **Acceptance:** 24 branches off one commit: no row draws past column 4 and the column is at most 5 lanes and its
> margin; the bundle's arrowheads are `descriptionForeground`, `focusBorder` under the pointer with the tooltip; a
> click on the stack opens the menu with 8 items and *Show N more…*, whose keys work; an item and the Quick Pick each
> select their commit. A row of 5 columns or fewer is drawn as before.
> **Tests:** `UT-LOG-139`, `IT-LOG-139`, `E2E-LOG-139`

> **REQ-LOG-140 (SHOULD)** — The Repository column can be hidden from the Log's column menu
> 5 A (the column menu); DESIGN.md §11.13.
> **Requirement:** With more than one repository, the Log's column menu (a click on a header title, and the header's
> right-click menu) MUST list **Repository** first, before Author, Date and Hash, as a checkbox item ticked while the
> column shows (the right-click menu as *Show* or *Hide Repository Column*). `gongjubao.log.hiddenColumns` MUST accept
> `repository`; the item MUST toggle it as for the other columns. While hidden, the Log MUST draw no Repository column
> or header, and the row's accessible name MUST keep *in <name>*. *Reset Column Order and Widths* MUST NOT change what
> is hidden. With one repository the item MUST NOT be listed.
> **Acceptance:** with three repositories the menu lists Repository, Author, Date, Hash, all ticked; hidden, no cell
> and no header, the label says *in app*, the item unticked; a reset keeps it hidden; the item shows it again; with
> one repository the menu begins with Author.
> **Tests:** `UT-LOG-140`, `IT-LOG-140`, `E2E-LOG-140`

> **REQ-DIF-113 (SHOULD)** — The user's editor keys in the diff and merge tabs
> the full set of editing keys at once,
> taken from what the user's Keyboard Shortcuts bind to VS Code's own commands, updated live; the three-pane view
> drops the side-by-side view's Ctrl+D/Ctrl+E.
> **Requirement:** In the CodeMirror columns of the side-by-side diff and the merge view, Select All, Undo, Redo, Go to
> Top/Bottom (and with Shift, selecting), Delete Line, Add Selection to Next Find Match, Copy and Move Line Up/Down,
> Insert Line Above/Below, Indent/Outdent Line and Toggle Line Comment MUST run on the keys VS Code's default
> keybindings and the user's `keybindings.json` (default profile) give `editor.action.selectAll`, `undo`, `redo`,
> `cursorTop`, `cursorBottom`, `cursorTopSelect`, `cursorBottomSelect`, `editor.action.deleteLines`,
> `editor.action.addSelectionToNextFindMatch`, `editor.action.copyLinesUpAction`/`DownAction`,
> `editor.action.moveLinesUpAction`/`DownAction`, `editor.action.insertLineBefore`/`After`,
> `editor.action.indentLines`/`outdentLines` and `editor.action.commentLine`, a `when` not applied; the user's
> binding wins a key shared with a default; a key this extension's own commands hold stays theirs (Alt+Up/Down
> stay Previous/Next Change unless the user removed those; only ours whose `when` can hold in a tab count, so Show
> Diff's Ctrl+D in the Changes view takes nothing); a key the user's file gives, without `when`, to another
> command is left to it; chords and scan-code keys are left to VS Code. Each key is handled once: VS Code MUST NOT
> act on it again (no second undo, no select-all of the page). A change to `keybindings.json` applies to the open
> tabs. Toggle Line Comment uses the file's language's comment tokens. In the three-pane view Ctrl+D and Ctrl+E do
> nothing of ours, and the Go to Top/Bottom keys scroll the focused pane to the top or bottom.
> **Acceptance:** with Delete Line moved to Ctrl+Y and removed from Ctrl+Shift+K, Ctrl+Y deletes the caret's line in
> the working tree's column, Ctrl+Shift+K does not, one Ctrl+Z restores it and nothing else changes; Ctrl+A
> selects the column and not its heading; Ctrl+/ comments a JavaScript line; Ctrl+D twice selects two matches; Alt+Down
> moves no line; a binding added to the file while the tab is open works; the three-pane view's Ctrl+End reaches the
> bottom and Ctrl+D does not move it.
> **Tests:** `UT-DIF-113`, `E2E-DIF-113`

> **REQ-DIF-114 (SHOULD)** — Compare with a branch or tag in a Compare view of its own
> 1 B its own view, 2 B stacked, 3 C its own tree/list
> toggle, 4 B untracked files left out, 5 A a single file opens its diff, 6 A the shared webview tree.
> **Requirement:** Compare with Branch or Tag… on a folder, on the repository, or from a ref (Branches, Compare with
> Current, Compare with Remote, the Log) MUST open a comparison of the ref with the working tree in the
> `gongjubao.compare` view, under Changes in the Commit container, always there and reading *No comparisons*
> while none is open, so that opening and closing one leaves the container's other views their sizes (amended,
> owner, 2026-11-10, option A: a view shown by a `when` made the Message view grow from 120 to 249 px when it
> went). Its files MUST be `git diff --name-status -M <ref> -- [<folder>]`'s, so untracked files
> are left out. Each comparison is a root row, newest on top, labelled `<ref> ↔ Working Tree` with the folder and the
> count as its description, carrying Change Ref… and Close, and Widen to Repository when it is narrowed to a folder;
> the same ref and folder again MUST focus the open root, not add one. The rows MUST be drawn by the shared webview
> tree with the Changes page's rules: a file's name in its status colour and its letter at the right, R with
> the old name, D struck through and opening the ref against an empty side; no checkboxes. The view's title bar MUST
> carry its own View as Tree / View as List, Collapse All and Close All. A root MUST be listed again on the same
> refresh as the Changes view. On a single file the command MUST keep opening its diff directly. The Changes view's
> Compared section (REQ-DIF-042) goes.
> **Acceptance:** from the Explorer on a folder, a root narrowed to it lists a modified, a deleted and a renamed file
> and no untracked one; a second ref stacks above it; the first ref again focuses it; Change Ref… and Close act on
> one root, and the view reads *No comparisons* after the last, with the Message view still its first size; an edit in the working tree shows on the next refresh; a file opens its
> side-by-side diff; on a single file the diff opens with no root.
> **Tests:** `UT-DIF-114`, `IT-DIF-114`, `E2E-DIF-114`

> **REQ-DIF-115 (SHOULD)** — The keybinding notice names only a binding that can take the key
> a stock window
> announced four "conflicts", all VS Code's own bindings, which can never run where ours is active; the notice is
> REQ-DIF-055's, and what it may count is this.
> **Requirement:** REQ-DIF-055's conflict check (the startup notice and the welcome page's list) MUST count only the
> bindings that can take one of our keys where ours is active: the user's `keybindings.json` and the keybindings
> other, non-built-in extensions contribute, each read in the platform's key (`linux`/`mac`/`win`, else `key`).
> VS Code's own and its built-in extensions' bindings rank below an extension's (`keybindingsRegistry.ts`) and MUST
> NOT be counted. VS Code's defaults stay read for what they decide: the editor commands' keys (REQ-DIF-113) and
> the keys the welcome page offers.
> **Acceptance:** a stock window has no conflict; another extension's binding on the Log's Ctrl+F5, contributed for
> the platform, is one; a user's binding on Alt+Down is one; a built-in extension's binding is none.
> **Tests:** `UT-DIF-055`, `IT-DIF-055`

> **REQ-DIF-116 (SHOULD)** — Select All and copy in a read-only column take that column's text
> **Observed:** in a read-only diff column (`src/views/tree-page.ts @ cd8b9b3
> (read-only)`) Ctrl+A selected everything on the page except the text: the line numbers, the gutter, the title and
> the scrollbar. *"It should select all the text of that column."*
> **Requirement:** every read-only column of the two-column diff, the merge view and the three-pane view MUST take
> the focus on a click and from the keyboard, without becoming editable: typing, paste, undo and Save MUST NOT change
> it, and it MUST say it is read-only to a screen reader (`aria-readonly`). Select All (Ctrl+A, or the keys the
> user's Keyboard Shortcuts give it, REQ-DIF-113) in such a column MUST select exactly that column's text, and Copy
> MUST copy that text without line numbers, gutter or title. Select All with the focus elsewhere on the page and not
> in a text field MUST select the text of the column that had the focus last (the diff: else the right column; the
> merge view: else Merged; the three-pane view: the middle pane), and the page DOM MUST NOT be selected: the key is
> stopped before VS Code's frame, which would answer it with `document.execCommand('selectAll')`. REQ-DIF-103's
> Space stays HEAD's in a staging diff only.
> **Acceptance:** in Index ↔ Working Tree, a click in the Index column and Ctrl+A select its text and nothing else,
> VS Code runs no Select All after it, Ctrl+C copies that text; `x`, Backspace and Enter there change nothing; with a
> toolbar button focused, Ctrl+A selects the Index column's text again. In the merge view the same holds for Yours and
> Theirs, in the three-pane view for a pane, whose copy holds no line numbers.
> **Tests:** `UT-DIF-116`, `E2E-DIF-116`

> **REQ-DIF-117 (SHOULD)** — A read-only column is tinted
> **Observed:** *"make read-only columns obviously read-only with a background
> tint."* Until then a read-only column was marked only by *(read-only)* after its title, on the same background as
> the working tree's.
> **Requirement:** the extension MUST contribute the theme colour `gongjubao.readOnlyBackground` (`contributes.colors`,
> so a theme or `workbench.colorCustomizations` can override it) with the defaults dark `#ffffff08`, light `#00000008`
> and transparent in both high-contrast kinds. Every read-only column MUST show it over the editor background, under
> its text and its line numbers: in the two-column diff every column but the working tree's (HEAD's too while it
> takes Space, REQ-DIF-103), in the merge view the read-only columns, in the three-pane view every pane headed
> *(read-only)*. Selection, the active line, the diff colours and the find marks MUST paint over it. In high
> contrast a dashed `contrastBorder` edge MUST mark the column instead, given way to the focus outline while the
> column has the focus. The *(read-only)* title stays. The colour is set like any theme colour, in
> `workbench.colorCustomizations` (`"gongjubao.readOnlyBackground"`); it is not in the Settings editor.
> **Acceptance:** in Default Dark Modern, Default Light Modern and Default High Contrast, Index ↔ Working Tree: the
> Index column's text area and gutter carry the contributed colour over the editor background, the working tree's
> carry none; in high contrast the Index column has the dashed edge in `contrastBorder`.
> **Tests:** `UT-DIF-117`, `E2E-DIF-117`

> **REQ-DIF-108 (SHOULD)** — A changed block's lines are compared with the lines they became
> **Amended in part by [REQ-DIF-123](#2936-diff-blocks-are-continuous-rounded-and-in-vs-codes-diff-colours):** the rest of a changed line takes its side's line colour, not a quiet blue, and a line in no pair is coloured as a whole line.
> approved ("ok").
> **Observed:** *"I have a block, first line got deleted, next 3 lanes got shifted
> left (whitespace change), in those lines one variable is being replaced. What I expect, the whole block is shown as
> diff. What actually changed (whitespaces and variables) should be in the colors as now, all things that actually
> didn't change, should be shown in "less aggressive" change color."* Each line of a changed block was compared with
> the other side's line at the same offset, so after the deleted first line every line met its neighbour and nearly
> all of it was marked.
> **Requirement:** in the two-column diff and the merge view, each line of a replaced block MUST be compared with the
> line it became on the other side: the lines are paired in order by likeness (the share of their non-whitespace
> text that is kept, at least one half), and a line in no pair was deleted or added. In a paired line only what
> changed MUST take the strong text colour of [REQ-DIF-100](#2918-reports-of-2026-10-28-to-2026-10-30):
> each changed whitespace run whole (indentation counts) and each changed word, a word replaced by one word narrowed
> to the characters that differ; the text between two changes stays unmarked. A line in no pair is marked whole. The
> rest of every line of the block keeps the block's quiet line colour, in every theme. A block of more than 2 500
> line pairs MAY keep the pairing by offset.
> **Acceptance:** the sample block (`    // add each price` deleted above `for (const item of items) {`, `sum +=
> item.price;` and `}`, each shifted two columns left with `item` renamed `entry`): in Default Dark Modern, Default
> Light Modern and Default High Contrast the marks on the new side are `  ` and `entry`, `    ` and `entry`, `  `; on
> the old side the deleted line whole, then `    ` and `item`, `      ` and `item`, `    `.
> **Tests:** `UT-DIF-108`, `E2E-DIF-108`

### 29.19 The Changes view as a webview

> **REQ-CMT-090 (SHOULD)** — The Changes view is a webview page that keeps everything the tree did
> 1 B, the Changes view is rebuilt as a webview; 4, the right-click
> menu survives with the same entries.
> **Requirement:** `gongjubao.changes` MUST be a webview view drawing the rows the Changes tree model gives
> (`ChangesView`: sections, folders with single-child chains collapsed, flat mode, group by repository, the
> Compared section and its close action, the conflict action rows, the *n hidden* description, the ignored
> files when shown), each row's label, description, tooltip, status letter in its colour and file or folder
> icon. It MUST keep: the checkboxes (REQ-CMT-012, REQ-CMT-023, optimistic with the view's progress bar); a
> click or Enter opening what the tree's click opened (REQ-CMT-010, the merge editor on a conflicted row, the
> comparison on a compared row); the inline actions of REQ-CMT-081 on hover and keyboard focus; the context
> menu, through VS Code's `webview/context` menu (which joins REQ-CMD-011's permitted ids) over each row's
> `data-vscode-context`, with the same groups, entries and `when` clauses as the tree's `view/item/context`;
> multi-selection with Ctrl/Shift+click and Shift+arrows, every command acting on the selection (REQ-CMT-015);
> a tree's keys (arrows, Home/End, PageUp/PageDown, Left/Right to close, open or move, Space ticks, Ctrl+A,
> type to jump); an ARIA tree for a screen reader (`role=tree`/`treeitem`, level, position, expanded,
> selected, `aria-checked` including `mixed`); the three empty states the tree's welcome content showed
> (scanning, no repository with Initialize and Clone, clean with Show Git Tool Window); and
> `gongjubao.changes.focus`, the title bar, the keybindings and the linked visibility of the Commit
> container. The tree had no drag and drop, so the page has none.
> **Acceptance:** each item above has a test; a command run from a row's menu with two rows selected acts on both.
> the checkboxes are not kept: no row draws one
> ([REQ-CMT-096](#2924-changes-refining)). Space still stages or unstages the focused row as ticking did,
> and `aria-checked` still says what it would change.
> **Tests:** `UT-CMT-090`, `UT-CMT-081`, `IT-CMT-090`, `E2E-CMT-090`

> **REQ-CMT-091 (SHOULD)** — Staged sits on a tinted band, divided from what follows
> a colour tint and a thin line.
> **Requirement:** The rows of the Staged section MUST sit on a band tinted with
> `gitDecoration.addedResourceForeground`, and a thin line in that colour MUST separate Staged from the section
> after it. The tint MUST be no stronger than keeps every text a Staged row draws at 4.5:1 where it reads at 4.5:1
> off the band (WCAG 1.4.3), up to 14 %.
> **Acceptance:** with staged and unstaged changes, every Staged row has the band and the first row after Staged
> has the line; with nothing staged there is no band and no line; in each built-in theme the band keeps the
> foreground, the description and the added, modified, deleted and renamed colours at 4.5:1 where the side bar does.
> *every text a Staged row
> draws* is the texts the Staged rows shown now draw on the band: the foreground, the description and the status
> colours of those rows (a partly staged row lies on its own band, REQ-CMT-096, and does not count). The strength MUST
> follow them as files are staged and unstaged, without moving any row (REQ-CMT-097): with only modified files staged
> the band is as strong as the modified colour allows, and staging a file whose colour sits near 4.5:1 (deleted in
> Default High Contrast, added in Default Light Modern) fades it back. This replaces the acceptance's *added, modified,
> deleted and renamed* (an over-constraint: the band was 1 % in Default Light Modern
> and Default High Contrast whatever was staged). With nothing staged there is no band, so its strength is moot.
> **Acceptance (amended):** in each built-in theme the band keeps every text the Staged rows draw at 4.5:1 where the side bar
> does; with only a modified file staged it is 14 % in Default Light Modern and Default High Contrast; in Default High
> Contrast a deleted file staged takes it to 1 %, and unstaging it brings 14 % back.
> **Tests:** `UT-CMT-090`, `UT-CMT-091`, `E2E-CMT-090`, `E2E-CMT-091`

> **REQ-CMT-092 (SHOULD)** — ✓ staged, – partly staged, and a partly staged file once
> 3, ✓ for staged and – for partly staged; the follow-up B, a
> partly staged file shows once, under Staged, with –. This amends
> [REQ-CMT-024](../../REQUIREMENTS.md#73-the-staging-area): its *empty box where a third would be* was the native
> tree's limit, and the page draws the third state.
> **Requirement:** A file's box MUST show ✓ when all its changes are staged and – when it is staged and changed
> again; a folder or section shows ✓ when all its files are ✓, empty when none is, – otherwise. A partly staged
> file MUST show once, under Staged, with –; it no longer shows under Unstaged. Its row MUST offer both Stage and
> Unstage (inline and in the menu); ticking it stages the rest (✓), unticking it unstages it; a click opens Show
> Diff, which shows the part not staged as well as the staged part. **Rollback** on it MUST ask *Discard Unstaged
> Changes Only* (the default, first) or *Discard All Changes* (A): the first puts
> the working tree back to the index and keeps what is staged, the second puts both back to HEAD; dismissing it
> discards nothing. The first keeps the staged part of the partly staged files only. When a file of the selection is
> staged whole, the confirmation MUST say that its staged changes go, with the number of such files. In the question of [REQ-NTF-021](#2944-a-confirmation-inside-its-view) these are the two choices
> *Unstaged changes only* (the default, first) and *All changes*, in the same question as the confirmation.
> **Acceptance:** a file staged and then edited shows once, under Staged, with –; ticking it stages the edit and
> shows ✓.
> ✓ and – are no longer drawn in a box: a partly staged file is
> shown by its band, its mark and its hover ([REQ-CMT-096](#2924-changes-refining)); ✓, – and empty stay what Space does on the row
> and what `aria-checked` says (`true`, `mixed`, `false`). Ticking is now the row's + (or Space), unticking its −.
> **Tests:** `UT-CMT-090`, `UT-CMT-020`, `IT-CMT-023`, `IT-CMT-060`, `UT-NTF-021`, `IT-NTF-021`,
> `E2E-NTF-021`

> **REQ-CMT-093 (SHOULD)** — The Changes page draws the user's file icon theme
> icons from the user's file icon theme, as REQ-CMT-081 asked of the
> tree, with codicon-like glyphs when there is none.
> **Requirement:** The page MUST draw each file and folder row with the icon the theme in `workbench.iconTheme`
> gives it, read from the extension that contributes the theme and resolved as VS Code resolves it: a file by
> `fileNames`, then `fileExtensions` longest first, then `languageIds` (the language the extensions contribute
> for its name), then `file`; a folder by `folderNames`/`folderNamesExpanded`, then `folder`/`folderExpanded`;
> the theme's `light` or `highContrast` section first in such a colour theme. Image icons (`iconPath`) and font
> icons (`fontCharacter` with the theme's `fonts`) MUST travel inside the page's messages: an image as a
> data URI, a font as an `@font-face` of its bytes. The page MUST follow a change of icon theme, colour theme or
> installed extensions, and draw its own file and folder glyphs when the setting is empty or `null`, or the theme
> cannot be read.
> in a remote session (WSL) the theme is installed on the
> local side, where GongJuBao cannot read it; the page MUST then take it from the GongJuBao Companion
> (REQ-ARC-045), drawing its own glyph for a row until that row's icon has come, and this side's theme when the
> companion has none or lacks the icon commands.
> **Acceptance:** with a fixture theme, `rows.test.ts` takes the `test.ts` icon, `rows.ts` the light theme's `ts`
> icon in a light colour theme, `README.md` its file-name icon, `notes.md` the `markdown` language's; with the
> setting `null` the page draws its own glyph.
> **Tests:** `UT-CMT-093`, `IT-CMT-093`, `IT-ARC-045`

### 29.20 Generate's menu, and a Generate that says why

> **REQ-CMT-094 (SHOULD)** — Generate never ends in silence, and offers Select Model and Default Prompt beside it
> "I clicked on ai comment generator and it did nothing for me. I
> selected the first model and now don't know how to select a different one. There should be an indicator at the
> right side of the generate with ai button inside the comment window with options, for now, with: Select model,
> Default prompt."
> **Requirement:** [REQ-CMT-048](../../REQUIREMENTS.md)'s Generate MUST end in the generated text, the earlier text
> after Cancel or a dismissed model pick, or a line under the field saying why: an answer that is empty once
> cleaned MUST keep the text and name the model that gave nothing, and a failure while the models are read MUST be
> said as any other failure is. Generate MUST be a split button as Commit's (REQ-CMT-084), in the
> field action's look: the sparkle, a rule and a caret (**More Generate Actions**) whose menu opens downward with
> **Select Model…**, the quick pick of every model offered with the kept one marked current (kept where it was,
> VS Code's global state), and **Default Prompt…**, which opens the setting `gongjubao.commitMessagePrompt`:
> the instruction the model is given before the change, the built-in one while it is empty (its reset is the
> Settings editor's own). Select Model with no model offered MUST say so.
> **Acceptance:** an answer of blanks and an empty code fence keeps `mine` and says "Test Model gave no message";
> a model source that throws says "Could not generate the commit message: …"; Select Model… twice, the second
> pick is marked current; Default Prompt… opens Settings on `@id:gongjubao.commitMessagePrompt`, and with the
> setting set the request starts with it and lacks the built-in instruction, and with it cleared starts with the
> built-in one again; the caret sits at the sparkle's right and its menu opens below it with the two items.
> **Tests:** `UT-CMT-048`, `IT-CMT-048`, `E2E-CMT-084`

### 29.21 A reviewed commit's hooks, run on Resume

> **REQ-CMT-095 (SHOULD)** — In review mode, a commit's hooks run on Resume, and Continue waits for their outcome
> "if on review mode, on commits, first tell that the githooks will
> run, then press resume, after the githooks ran, you display in the page success or failure or the githooks and
> disable the continue button if it failed, otherwise, let the user choose to continue or cancel the commit. this
> should only be available if there are githooks that are being executed in this project." The project approved
>: the step only for the hooks that run before the commit; the files the hooks changed listed after
> Resume, and Continue commits the index as they left it; below git 2.36 the commit unchanged.
> **Hook order (measured on git 2.56, each hook logging its arguments, `GIT_INDEX_FILE`, `GIT_EDITOR`, its folder and
> `$0`):** `git commit` runs pre-commit, then `prepare-commit-msg <COMMIT_EDITMSG> message`, then
> `commit-msg <COMMIT_EDITMSG>`, each with `GIT_INDEX_FILE` at the index and `GIT_EDITOR=:`, the message already
> carrying `--signoff`'s trailer; then reference-transaction, then post-commit. `commit --no-verify` skips pre-commit
> and commit-msg but still runs prepare-commit-msg (a hook appending a line put it in the message twice), and
> `-c hook.<event>.enabled=false` stops only the hooks configured in git's config, not a file in the hooks folder.
> **Requirement:** with review mode on, git 2.36 or later, and pre-commit, prepare-commit-msg or commit-msg in the
> repository's hooks folder (`core.hooksPath` included), the commit's page MUST first say which hooks run before
> the commit, with **Resume** in the toolbar and Continue off until they ran. Resume MUST run all three events once any
> of them has a hook file (their hooks configured in git's config with them), in git's
> order with git's arguments and environment (`git hook run --ignore-missing`, the message written to git's
> `COMMIT_EDITMSG` first, the sign-off trailer in it when the commit signs off), each once, on the plan's own
> ticket; the first that fails ends the run and the rest are shown skipped. The page MUST then show each hook's
> outcome with its output, what the hooks changed in the repository (the fingerprint taken again, which Continue
> then checks against) and the message as they left it. After a failure Continue MUST stay off with a tooltip
> saying why and only Cancel answers; after a pass Continue commits the index and message as the hooks left them,
> running none of them again, and every other hook (post-commit, reference-transaction…) exactly once, as
> git would, through one-line wrappers in a temporary hooks folder (`$0` the hook's own path; a git run inside one
> does not see the commit's `-c` overrides) that is removed after the commit whatever its outcome, and on a cancel.
> Continue MUST commit only the message the page shows: a message file changed after Resume is shown again, with a
> note, before a Continue commits it. Resume MUST run the hooks once however often it arrives, and Cancel MUST be
> refused while they run (they cannot be stopped part-way); a Resume that
> cannot run them (git's message file not writable) ends failed with the error shown, so Cancel answers. Without those hooks, below git 2.36, at review level none and
> for Commit Without Hooks the commit runs as it did. A commit whose hooks run on Resume offers no dry run.
> **Acceptance:** a prepare-commit-msg hook appending a line leaves it in the commit once; a post-commit that sources
> `$(dirname "$0")/lib.sh` finds it; a failing pre-commit shows its output, commit-msg skipped, Continue refused
> and nothing committed; the wrappers' folder is gone after a commit, a failed commit and a cancel; a file the
> pre-commit wrote is listed; with no hooks the page has no hooks step.
> **Tests:** `UT-CMT-095`, `IT-CMT-095`, `E2E-CMT-095`

### 29.22 The tree pages at thousands of rows

> **REQ-PERF-015 (MUST)** — The tree pages draw in time linear in their rows, keep no history, and answer a key without redrawing every row
> **Found by:** the efficiency and memory review of 2026-11-10, over the shared tree pages (Changes,
> Branches and Worktrees, Compare). **Measured:** a Changes draw took 122 ms at 1 000 changed files,
> 1.2 s at 5 000 and 18.7 s at 20 000, because each file row's tree item counted the repositories over every
> changed file; one checkbox click drew three times. The host kept the last 50 posted messages, 112 MB at 5 000
> files. The page put back every row on every key.
> **Requirement:** the repositories with changes MUST be counted once per refresh, not per row; a draw MUST read
> each node's tree item once. A page MUST keep only the message it posted last, and MUST NOT draw while it is not
> shown (it draws when it shows, or when a command reads its rows). The message MUST carry the row actions once, by
> `viewItem`, not on every row, and no row's menu context (the page builds it). A checkbox click MUST NOT refresh again after
> git's own publish refreshed. Past 200 rows the page MUST draw only the rows in view and 30 either side, and a
> key or click that moves the focus or the selection MUST change those on the rows' elements, not draw rows again.
> **Acceptance:** on `medium` with every folder open, one Changes draw of 5 000 changed files under 240 ms and under
> 8 times the draw of 1 000; 50 draws of 5 000 hold under 20 MB more host heap; in a rendered window with 5 000
> rows, each of 20 ArrowDown presses under 16 ms and under 2 000 elements in the page.
> **The draw budget, set from a measurement:** the review's 100 ms was not reachable by
> these fixes. A profile of five draws at 5 000 files (1 362 ms) put 820 ms (60 %) in VS Code's
> `webview.postMessage` serialising a 7.7 MB rows message, about 1 KB a row, of which the row actions were 2.1 MB and
> the menu context 1.3 MB. So the actions go once a message by `viewItem` and the page builds each row's context
> from its id and `viewItem` (`rowContext`); the draw then measured 176, 186 and 187 ms in three runs. The budget is
> 240 ms, that median plus about 30 %; the ratio under 8 stays the guard against a square. Sending only the
> host-side slice near the view is a follow-up.
> **Tests:** `IT-PERF-015`, `E2E-PERF-015`


### 29.23 Conflicting files, the operation header and Modify Commit

> **REQ-CNF-034 (SHOULD)** — The conflicted files are a Conflicts section at the top of Changes, each row with its type and actions
> a *Conflicts (n)* section at the top of Changes; the design is
> DESIGN.md §11.8 and the mockup `conflict-list.html`.
> **Approved** (12): the number and the text as written.
> Accept Yours, Accept Theirs, Keep Modified and Keep Deleted on
> the last conflicted file do not continue the operation; the header then shows Continue (REQ-CNF-033's row).
> **Requirement:** While git reports unmerged paths, the Changes view MUST show them in a section of their own,
> *Conflicts (n)*, above Staged; they MUST NOT be listed in Unstaged. Each row MUST show the conflict type in
> REQ-CNF-002's words as its description and in its screen-reader name, and MUST offer on hover and keyboard focus,
> and in its right-click menu: for a content conflict (both modified, both added, add/modify) *Open Three-Way Merge*,
> *Accept Yours* and *Accept Theirs* (REQ-CNF-003); for a conflict with a deleted side *Keep Modified* and *Keep
> Deleted*, each taking for every selected file the side git holds the file on, or the deletion, and leaving a file
> without a deleted side as it is, with a message. The Accept icons point at the column their side has in the merge
> view (`merge.incomingSide`). Every one acts on the selection when the row is in it. A click on a content conflict
> opens the merge view as before; on one with a deleted side it opens the Resolve Conflicts list of REQ-CNF-001. The
> section is gone once nothing is unmerged. Stash, the section's Stage and *Compare Three Versions* are not offered on
> these rows.
> **Acceptance:** a merge conflicting in two edited files and one deleted by them, with an ordinary change elsewhere:
> Conflicts (3) is the first section, the change alone is in Unstaged, the rows read *both modified* and *deleted by
> them*; Accept Theirs from one of two selected rows stages theirs for both; Keep Modified on the deleted one keeps
> ours, Keep Deleted stages the deletion; the section is gone after the last.
> **Tests:** `UT-CNF-034`, `IT-CNF-034`

> **REQ-CNF-035 (SHOULD)** — An operation header at the top of Changes says what is in progress and offers Abort
> a header in Changes with an Abort button; DESIGN.md §11.8.
> **Approved** (12): the number and the text as written.
> **Requirement:** While a merge, rebase, cherry-pick or revert is in progress in a repository, the Changes view MUST
> show as its first row a header in REQ-CNF-030's operation words: *Merging <other> into <branch>*, *Rebasing
> <branch> onto <onto>* with git's step (*2 of 5*), *Cherry-picking <commit> · <subject>*, *Reverting <commit> ·
> <subject>*; for a rebase this extension started for Modify Commit or Drop Commits, *Modifying …* or *Dropping …*
> with the replay's state (REQ-RWR-005). The header MUST carry an **Abort…** button, shown without hover, that runs
> the status bar's Abort with its confirmation and kept copies; Enter on it opens the operation's actions. Skip
> stays in the status bar's actions only. With one repository in an operation, the Accept Yours and Accept Theirs
> row actions MUST name the ref and commit they take (REQ-CNF-004).
> **Acceptance:** a cherry-pick stopped on a conflict shows *Cherry-picking <hash> · <subject>* first; its Abort…
> asks the existing confirmation, and once confirmed the cherry-pick is aborted and the header is gone; a rebase
> stopped on the first of two commits reads *Rebasing topic onto main*, *1 of 2*.
> **Tests:** `UT-CNF-035`, `IT-CNF-035`

> **REQ-RWR-005 (SHOULD)** — Modify Commit… stops with a commit's changes staged and replays the later commits after Amend
> Modify Commit in the Log; changes not staged at Amend are
> set aside and put back after the replay; nothing staged offers to drop the commit; DESIGN.md §11.8.
> **Approved** (12): the number and the text as written.
> **Requirement:** The Log's Rewrite group MUST offer **Modify Commit…** after Edit Commit Message…, for one commit
> on the current branch. It MUST run `git rebase -i <commit>^` with git's own plan, its first row (the commit)
> turned to `edit`, then `git reset --soft HEAD^`, so HEAD is the commit's parent, every change of the commit is
> staged and the working tree is unchanged. Until it ends, the commit message view MUST show the commit's message
> with Amend ticked and locked, its button reading **Amend** with no push menu, and Amend Last Commit / Stop Amending
> hidden; the Changes header says *Modifying …* (REQ-CNF-035). Amend (the button, or Commit) MUST refuse while HEAD
> is no longer the parent; with nothing staged MUST offer *Drop Commit*; with changes not staged or untracked
> files MUST name them and offer *Amend and Keep Them for Later*, which sets them aside as a stash and puts them back
> once the replay ends, or says where they are if it stops; it then commits the staged changes with the
> commit's author and date and the view's message, and runs `git rebase --continue`. A conflicting replay shows the
> Conflicts section; Abort undoes the whole Modify. Done: *Modified <commit> and replayed N later commits.* with
> Restore (REQ-RWR-063). Refusals come from the one guard (REQ-RWR-060), with Drop's flags plus `refusesMerges`;
> the first commit and a detached HEAD are refused with their own sentences. The rebase MUST NOT take git config
> that changes the plan or the tree: `--no-autosquash`, `--no-autostash` (a dirty tree is offered Stash and Continue
> whatever `rebase.autoStash` says) and `--no-update-refs` where git has it; a plan whose later rows are not all
> `pick` is not run. While a Modify waits, every other commit command MUST refuse; Amend acts on the repository the
> Modify is in. Changes set aside at Amend MUST be put back when the replay ends, also after a conflict and an Abort;
> a submodule with changes is refused before anything is committed.
> **Acceptance:** on a branch with A, B, C, Modify Commit… on B stages B's changes on A; changed, staged and amended,
> the branch reads A, B′, C with B's author and date; nothing staged and Drop Commit gives A, C; a file left
> unstaged is back unstaged after the replay, no stash left; Abort puts the branch back on C.
> **Tests:** `UT-RWR-005`, `IT-RWR-005`

> **REQ-RWR-064 (SHOULD)** — Modify and Drop of a pushed commit go on after a warning, and offer the force push
> for Modify and Drop only, a pushed commit is a warning, not a
> refusal; DESIGN.md §11.8. Amends REQ-RWR-060's pushed rule for these two and REQ-RWR-004's confirmation.
> **Approved** (12): the number and the text as written.
> **Requirement:** The one guard (REQ-RWR-060) MUST keep refusing every rewrite of a commit on the upstream except
> those whose action is marked `warnsWhenPushed`, Modify Commit… and Drop Commits; for them it MUST answer allowed
> with a mark, after the protected-branch and in-progress rules, which still refuse. Before anything runs, VS Code's
> modal MUST say *<commit> is already on <upstream>. Modifying it rewrites it and the N commits after it (Dropping it
> rewrites the N commits after it); publishing the result needs a force push to <upstream>, which overwrites what
> the remote has and breaks anyone who has already pulled it.* with *Modify Anyway* / *Drop Anyway*; for Drop it
> replaces REQ-RWR-004's confirmation and is shown with `confirmDropCommits` off. For a range, the oldest commit is
> the one checked. The done notification MUST add *<branch> and <upstream> have diverged; publish with a force
> push.* and offer **Force Push…** (`gongjubao.forcePush`, REQ-SYN-033/035); nothing pushes by itself. A plain
> Push of the rewritten branch rejected while the upstream is still at the rewritten commits MUST NOT offer *Update
> and Retry* (measured with git 2.56: a merge pull merges the old commits back, a rebase pull leaves the remote's
> history in place of the rewrite), and says why; only *Force push anyway* is offered. *(draft: the
> clause on `autoUpdateIfPushRejected` is removed with the setting.)*
> **Acceptance:** on `work` pushed with A, B, C: Modify Commit… on B asks the warning, Cancel starts nothing, Modify
> Anyway and Amend give A, B′, C, the notification offers Force Push…, nothing is pushed; a plain Push is rejected
> without Update and Retry; Drop Commits on B asks the warning with `confirmDropCommits` off; Interactively Rebase
> from Here… on B is still refused.
> **Tests:** `UT-RWR-064`, `IT-RWR-064`

> **REQ-CNF-036 (SHOULD)** — Staging a conflicted file that still has conflict markers asks first
> staging a file that still has conflict markers warns first.
> **Approved**.
> **Requirement:** When a file git reports unmerged is staged from Changes, by its own box or by **Stage** on its
> row or a selection, and its working file still holds one or more conflict blocks (`<<<<<<<` … `>>>>>>>` lines as
> git writes them, the merge view's own test), a question MUST come first (over the view as REQ-NTF-021 tells, else the modal dialog): *README.md still has 2
> conflicts. Stage it anyway?* (one block: *1 conflict*; several files: *3 files still have conflicts: a, b and c.
> Stage them anyway?*), with **Stage Anyway** and **Open in Merge View**. Stage Anyway stages every asked file as
> it is; Open in Merge View opens the first in the merge view and stages nothing; Cancel stages nothing. A
> conflicted file without blocks, and a file that is not conflicted, is staged without asking.
> **Acceptance:** a merge conflicting in `one.txt` and `two.txt`: ticking `one.txt` asks *one.txt still has 1
> conflict. Stage it anyway?*; declined, it stays unmerged; Stage Anyway stages it with its markers; Stage on
> both asks once and Open in Merge View opens the merge view with both still unmerged; `one.txt` rewritten
> without markers is staged without a question.
> **Tests:** `UT-CNF-036`, `IT-CNF-036`

### 29.24 Changes refining

> **REQ-CMT-096 (SHOULD)** — No box on a Changes row; a partly staged file on a band of its own, with a mark and a hover
> **Owner:** *"let's remove the checkboxes, the + already works for this, make not
> completely staged files have a different background color (like yellow), hover says (partly staged)"*; on the
> first build: *"the tint now, is green for staged, so the same kinda tint, just different color (and the hover and a
> small icon next to it for the color blinds)"*, and *"I am talking about changes window, not diff window"*.
> **Approved**, with those answers. The rows while git still works: **approved** 2026-12-20, *"All
> default"*: a file staged and changed again waits for the status, and the boxes of a comparison get only the direct
> read of their repository.
> **Requirement:** In the Changes view (the Commit container's Changes page; not the diff, whose blocks keep their
> boxes), no row MUST draw a checkbox (this amends REQ-CMT-090 and REQ-CMT-092; in
> [REQUIREMENTS.md](../../REQUIREMENTS.md#73-the-staging-area), REQ-CMT-023 and REQ-CMT-024). A row's inline **+**
> (Stage) and **−** (Unstage) of REQ-CMT-081 stage and unstage it, and MUST do what the box did around git: the rows
> drawn as asked at once, the view's progress bar while git works, the index read again after. **Space** on the
> focused row MUST still stage or unstage it as ticking did (empty and – stage, ✓ unstages), and `aria-checked` MUST
> still say which. A file staged and changed again (a partly staged file, REQ-CMT-092) MUST sit on Staged's band of
> [REQ-CMT-091](#2919-the-changes-view-as-a-webview) in the theme's `gitDecoration.modifiedResourceForeground`
> instead of its added colour, by the same rule: as strong, up to 14 %, as keeps every text the row draws at 4.5:1
> where it reads at 4.5:1 off the band (the foreground, the description, the mark and the row's own status colour; so
> a modified row's band is 14 % in Dark Modern, Light Modern, High Contrast and High Contrast Light, and a row whose
> status colour is already near that ratio is as faint as Staged's: an added one in Light Modern 1 %). A small mark (a half-filled circle) in that colour MUST sit beside
> its status letter, at 3:1 on the band (WCAG 1.4.11), so the colour is not the only sign. Its hover MUST say *(partly
> staged)* after its status (`Modified (partly staged)`), the mark's hover being the row's, and its screen-reader name
> *partly staged*. A folder or section is never drawn so.
> Stage, Unstage, Stage All, Stash, Rollback and Delete… MUST show their result in the rows of the Changes view at
> once, while git still works; for an action that asks a question, after the answer. These rows are for display
> only: Commit, Stash, Rollback and Delete… MUST wait until the action under way is done, and then work on what git
> reports. A status that started before the command MUST NOT bring the old rows back; the first status that started
> after it MUST replace the expected rows. When git refuses, or the user cancels, the rows MUST go back at once,
> with the usual message. A file whose result the last status does not tell (staged and changed again, a conflict, a
> submodule, a rename or a possible rename) MUST stay as git last reported it. After such an action, and after a
> stage from a comparison or the editor, only the repository concerned MUST be read again.
> **Acceptance:** a file staged and changed again: no row of the Changes view has a box; that row's band is not
> Staged's, it has the mark and its hover says *Modified (partly staged)*; a fully staged or an unstaged file has
> neither; in Default Dark Modern, Default Light Modern, Default High Contrast and Default High Contrast Light its texts
> keep 4.5:1 and the mark 3:1; its + stages the rest and band and mark go; a folder's + and − stage and unstage every
> file under it, drawn as asked while a slow git works.
> With `git add` held, + moves the row to Staged while `git status` still reports ` M`; a status that lands
> meanwhile does not move it back; a refused `git add` puts it back; Commit pressed meanwhile commits the file. With
> `git stash push` or `git restore` held, the row is gone after the question is answered.
> **Tests:** `UT-CMT-096`, `IT-CMT-096`, `E2E-CMT-096`, `E2E-CMT-012`

### 29.25 Staging keeps the place in the list

> **REQ-CMT-097 (SHOULD)** — Staging or unstaging a row does not move the rows in view, now or on the next click
> **Owner:** *"after staging, don't move up in the changes window — when staging, I don't
> want the window to jump while I'm going through what I want to stage, especially if the list is longer than the
> window. I want to scroll down, stage, it stages above (out of view even) and I can continue at the scrolled down
> position without the list of files jumping or the window jumping."*; then *"this seems to be, after staging when I
> click into the window again, then it jumps"*.
> **Requirement:** In the Changes view, when the rows change under the user (a row staged or unstaged by +, −, Space or
> a menu, so that its row leaves its section and a row appears in another, above or below), the rows in view MUST stay
> where they are on screen: the page scrolls by what was added or removed above them, the rows below a row that left
> close its gap, and at the very end of the list, where there is nothing below to close it, the end stays in place. The
> focused row, when its row is gone, MUST become the next row still there (at the end, the one before), selected if
> the gone one was, so that Space goes on down the list. Focusing the page with no focused row (a click into it, Tab)
> MUST take the first row in view, never scroll. A reveal the host asks for (the host's own selection) still scrolls to
> its row. When the user closes or opens a folder (a click on its arrow, Left or Right), that folder MUST stay where it
> is on screen. A redraw MUST NOT scroll to the selected row unless that row was in view before the redraw.
> **Acceptance:** forty changed files, the page scrolled near the end: + on a row in view stages it into a new Staged
> section above; the rows in view above it stay where they were, those below move up one row. Space on the fourth row
> in view does the same and the focus is then on the row after it. A row clicked, its + clicked, the focus taken to the
> editor and a row of the page clicked: nothing in view moves and the page does not scroll. With the selected row out
> of view, closing and opening a folder in view, and a refresh, do not change the folder's place or the scroll position.
> **Tests:** `UT-CMT-097`, `E2E-CMT-097`

### 29.26 Agent checkpoints are hidden in the Log

> **REQ-LOG-136 (SHOULD)** — The Log does not show VS Code's agent checkpoint commits unless asked
> approved, this text included (*"Ok"*). The Log only, History's *All Branches* unchanged (1A);
> the setting is `gongjubao.log.showAgentCheckpoints` (2A); the older `refs/sessions/*/checkpoints/*` hidden too
> (3B); `refs/stash` unchanged (4A).
> **Observed:** *"agent session should be hidden by default"*, with a screenshot of two Log
> rows *Agent host session bf229ac5-… - turn 18 start* and *… - turn 18*.
> **Background:** VS Code's agent host (1.133 and later) keeps a checkpoint of every chat turn as
> `refs/agents/<session>/checkpoints/turn/<n>`, or `refs/agents/chats/<key>/checkpoints/turn/<n>` for a peer chat. The
> commits are made by `git commit-tree`: a parentless *baseline checkpoint*, then a *turn N start* and a *turn N* commit
> per turn; no branch, tag or HEAD reaches them (`src/vs/platform/agentHost/common/agentHostCheckpointService.ts` and
> `node/agentHostCheckpointService.ts` in microsoft/vscode). The chat extension before it wrote
> `refs/sessions/<id>/checkpoints/turn/<n>`, which the agent host adopts and deletes. `git log --all` shows them;
> `--branches` does not.
> **Requirement:** By default the Log MUST NOT walk the refs that match `refs/agents/*` or
> `refs/sessions/*/checkpoints/*` (git's `--exclude` patterns, where `*` also matches `/`): a commit that only they
> reach MUST NOT be a row, MUST NOT be found by a filter, and MUST NOT be in the commit index (REQ-LOG-101). A commit
> that any other ref also reaches MUST stay, and every other ref, other refs under `refs/sessions/` included, MUST be
> walked as before (`refs/stash`: REQ-LOG-141). History's *All Branches* scope (REQ-HIS-003) is not changed. The setting
> `gongjubao.log.showAgentCheckpoints` (boolean, default `false`) MUST walk them again, and a change of it MUST
> reload a visible Log without a refresh. The walk MUST cost no extra git process (REQ-PERF-001).
> **Acceptance:** a repository with a baseline, a *turn 1 start* and a *turn 1* commit under `refs/agents/`, one agent
> ref on `main`'s tip, a `refs/sessions/<id>/checkpoints/turn/1` and a `refs/sessions/x`, each of the last two on a
> commit only it reaches: the Log draws the rows it drew before the refs existed plus `refs/sessions/x`'s commit, and a
> text filter for *Agent host session* finds nothing; with the setting on, it draws five rows more than before, and
> the filter finds three.
> **Tests:** `UT-LOG-136`, `IT-LOG-136`

### 29.27 A running commit or push is visible while it runs

> **REQ-TW-032 (MUST)** — The Git console shows a commit or push while it runs, and its notification leads there
> option A: stream the live output of a running git command into the
> Git console, with a link to it and the elapsed seconds on the notification.
> **Observed:** *"I want to see what a git push/commit does. Some hooks might hang and I have
> no idea why. I just amended a commit and pushed force with lease and it hanged for minutes at pushing."* The console
> wrote a command only once it had ended, so a command that hung was nowhere to be seen.
> **Requirement:** For every mutating git command the Git console MUST write, while it runs:
> - when it is queued behind another command of its repository: the command line, then
>   *"→ waiting for git <first words of the command ahead>"*; if it is cancelled before its turn,
>   *"[git <subcommand>] → cancelled while waiting"*;
> - when it starts: the command line, then *"→ running…"*; after a wait, only
>   *"[git <subcommand>] → running… (waited <duration>)"*;
> - its stderr (git's progress, every hook's output) as it arrives, and its stdout too when no caller reads it
>   (`commit`'s summary), each line indented and named by its command (`[git push]`, and its repository as well while
>   two commands run at once). A read's stdout, which is for a parser, MUST NOT be written.
> The command line MUST be written once. Its end MUST be one tagged line, *"[git push] → exit 0 in 4.1s"* (and the
> held-output line of REQ-ARC-025 when it applies); the full entry of REQ-TW-010 MUST stay in the console's buffer,
> for Copy and reveal. A repository's reads that succeed while one of its mutations runs MUST be written after that
> mutation's end, and as soon as 1000 are held (the console's retention); a read that fails MUST be written at once.
When the console stops following an executor, its open runs MUST end with *"→ no longer followed"* and what they held
MUST be written. A line that git redraws with a carriage return
> (`--progress`) MUST be written only at its latest value, at most once a second, and the console MUST be written at
> most every 250 ms. The command line and the lines MUST be redacted a line at a time (REQ-GIT-023); a line with no
end yet is written, redacted as one line, after 1 s without output (a prompt), and no trace
> variable is set (REQ-GIT-020). Reads stay end-only.
> The progress notifications of git commands — Commit (with Amend), Commit and Push, Push, Fetch, Pull, Update
> Project, the history rewrites, Apply, Unshallow, Scalar and Clone — MUST show the seconds the command has run, as
> *"12s"*, brought up to date every 5 s and with each new message, and a *Show Git Console* link that opens the Git
> console, at the end of the message.
> Commit's notification MUST offer Cancel. A Cancel before the commit starts, also while it waits in the
> repository's queue or while HEAD is read in its turn, MUST make no commit, MUST NOT start git, and MUST report none,
> whatever the command ahead did to HEAD. A Cancel while the commit runs (the review page's gated commit, whose
> `-c` settings come first, included) MUST send SIGINT to its process group, as Ctrl+C at the command line does, so its hooks can
> clean up, and MUST NOT send SIGKILL until 10 s later; if SIGKILL is sent, Commit MUST say that the hooks were
> killed and that the user should check the working tree and run `git stash list`. A commit whose HEAD moved before
> the Cancel took effect is reported as made; Commit and Push then MUST NOT push it, nor open the push dialog, and its
> row MUST say *"not pushed: Commit was cancelled"* as a committed row, not as a failure.
> **Acceptance:** a pre-push hook that prints *step one*, sleeps 3 s and prints *step two*: *step one* is in the
> console while the push runs and *step two* is not yet; after the push the entry ends with *exit 0* and *step one*
> is there once. A mutation queued behind a push says *→ waiting for git push …*, then *[git tag] → running… (waited
> …)*, and its command line is written once. Every message of the Push notification has one link, *Show Git
> Console*, at its end, and one says at least *1s* while a silent hook sleeps 6 s; Commit's notification is
> cancellable and says *Committing… — Ns · Show Git Console*. A commit cancelled while it waits behind a command that
> moves HEAD reports no commit and keeps its message; one cancelled in a slow post-commit hook is kept and not
> pushed; a pre-commit hook that ignores SIGINT is killed after 10 s, not sooner, and Commit says so.
> **Tests:** `UT-TW-032`, `IT-TW-032`, `E2E-TW-032`

### 29.28 Diff and merge writes show that they run

> 1C, the view's own write shows a busy indicator and turns the
> view's write controls off until the host has finished; 2B, every open diff or merge view of a repository turns
> its write controls off while another GongJuBao git command runs there; 3B, the full rescan after a write
> stays.
> **Observed:** *"diffs and merges need more feedback"*. A Save, Save and Stage or an arrow
> into the index gave no sign that it ran, and the rescan after it takes about 2.6 s in a workspace of 61
> repositories. A second press in that time was dropped without a word (merge view) or ran again (the side-by-side view's Ctrl+S),
> and a second arrow into the index was built from the index column before the first arrow and overwrote it.

> **REQ-DIF-118 (MUST)** — A diff or merge view shows its own write, and refuses a second press while it runs
> **Requirement:** In the two-column diff and in the merge view, a press of a write control MUST show the page's
> inline waiting indicator (DESIGN §8.1) with a label that names the step (*Saving…*, *Staging…*, *Refreshing…*,
> localised), from the press until the host has written, rescanned and drawn the page again. The indicator MUST move
> no toolbar control, its ring MUST keep its place before it shows, and its bar (from 10 s) MUST NOT make the toolbar
> taller. The write controls are: Save, Save and Stage, the save menu and Ctrl+S in the
> merge view; Ctrl+S, each arrow and Apply All whose target is the index, and the stage boxes in the diff. While the
> indicator shows, they MUST be off as DESIGN §8.1 says (`aria-disabled`, focus and Tab position kept, activation
> dropped, 70 %), with the tooltip and `aria-description` in §8.1's shape *<State>: <what to wait for>* (*Saving: wait
> for the save to finish*). A press of one MUST be refused and MUST NOT be queued, because its text was built from
> the page as it was before the running write. The reason MUST be read out through the page's live region once as
> the busy period starts, and again on each refused press. The page MUST go busy on the press, and MUST follow the
> host's busy and idle messages, also when the host refused the press. The host MUST refuse such a press too,
> including a Save that arrives while the merge view adopts a save made in VS Code. Reading, scrolling, navigation
> and typing stay live. The stage boxes' own write on focus loss is not a press: it waits for the write before it.
> **Acceptance:** an arrow into the index sent while the first arrow's rescan runs leaves the first arrow's
> index, and the same arrow sent again after it applies to the new index; a second Ctrl+S in the diff while the
> first one is written writes once; Save and Stage in the merge view posts *Saving…*, *Staging…*, *Refreshing…*;
> a Save while a VS Code save is adopted is refused with the state; no toolbar control moves when the indicator or
> its bar shows.
> **Tests:** `UT-DIF-118`, `IT-DIF-118`, `E2E-DIF-118`

> **REQ-DIF-119 (MUST)** — Another git command that can change the index or the working tree turns a view's writes off
> **Requirement:** The executor's per-repository queue MUST tell when a repository's lock rises and when it has
> stayed lower for 50 ms. The lock counts only queued jobs that can change the index, the working tree or HEAD:
> every mutating command (`intent: 'mutate'`) and every planned job (`runPlanned`), except a fetch, a push, a
> remote, a tag, a note, an object write (`hash-object -w`) and the update of a kept ref under `refs/gongjubao/`,
> which lock nothing. A command that can change only the index or HEAD and runs no hook (an add, a mixed reset,
> `--cached` and `--staged` forms) locks the index; any other locks the working tree, a commit among them, because
> its hooks may rewrite files. Global options before the subcommand (`-c k=v`) MUST NOT change the classification.
> A job cancelled while it waits in the queue MUST stop locking at once, not when the job ahead of it ends. A read is never queued, so a read MUST NOT turn controls off. While
> a repository is locked, every open diff or merge view of that repository that has a write control MUST turn its
> write controls (REQ-DIF-118) off at once, with the reason *Waiting: another git command runs in <repository>*
> (localised) in their tooltip and `aria-description`, and a press of one MUST be refused. Its indicator MUST show
> only *Waiting…*, from 300 ms, and the reason MUST be read out once as it shows. The diff's Ctrl+S, a plain write of
> the working file, MUST stay on while only the index is locked. A view with no write control (a commit against a
> commit) MUST NOT lock or say anything. A view's own commands lock too; when the view's own write ends, the view
> MUST be idle unless the queue still holds a job that locks.
> **Acceptance:** with a job held in the repository's queue, the open diff posts the reason and refuses an arrow
> into the index; a `git status` changes nothing; a held fetch changes nothing; a held add refuses an arrow but not
> Ctrl+S; a comparison of two commits posts no reason; once the job ends, the view is idle, and an arrow then writes
> the index and leaves the view idle; the merge view refuses Save under a lock, marked refused; a commit queued
> behind a held fetch refuses Ctrl+S, and once cancelled the view is idle while the fetch still runs.
> **Tests:** `UT-DIF-119`, `IT-DIF-119`, `E2E-DIF-118`

> **REQ-CNF-053 (SHOULD)** — The continue after the last merged file shows in the status bar
> **Requirement:** When Save and Stage of the last conflicted file closes the merge view and starts the
> operation's continue (REQ-CNF-050), VS Code's status bar MUST show a progress item (`ProgressLocation.Window`)
> titled *Continuing <the operation> in <repository>…* while git's continue runs and the repositories are rescanned
> after it, from 300 ms after git started (REQ-LOG-130: a quicker continue shows nothing). It MUST NOT show while a
> review page or a question to the user (the unstaged files' refusal, REQ-CNF-050) waits for an answer, and it MUST
> end before the continue's failure is said. In review mode, when the review page's Apply runs the continue, the
> item does not show: the page itself shows Apply as busy until it ends (REQ-RVW-006), and a second progress for the
> same command would say the same thing twice.
> **Acceptance:** a `merge --continue` held 600 ms by a hook shows the item once, titled *Continuing the merge in …*,
> and the merge ends; a continue that fails shows the item and ends it before *Could not continue*; a rebase whose
> continue asks about an unstaged file shows no item while the question waits 600 ms.
> **Tests:** `IT-CNF-053`

> **REQ-DIF-120 (MUST)** — Save in the diff is the Save of VS Code, with the save participants that the settings turn on
> **Requirement:** The Save of the diff (the Save control and Ctrl+S) MUST save the working column through the
> document of the file in VS Code (`TextDocument.save`). Thus the save participants of VS Code run as for a save in
> the text editor. These participants are `editor.formatOnSave` (with its language overrides and
> `editor.formatOnSaveMode`), `editor.codeActionsOnSave`, `files.trimTrailingWhitespace`, `files.insertFinalNewline`
> and `files.trimFinalNewlines`. VS Code applies its own time limit (`files.participants.timeout`). A formatter that
> fails MUST NOT stop the save. After the save, the working column MUST show the file as saved. When an editor shows
> the file, that editor MUST hold the saved text, with no unsaved changes. When that editor holds unsaved text that
> the view did not show at the press, the host MUST ask the user before Save replaces it. The host MUST also ask when
> that text was typed while the save waited. VS Code can hold an old text of the file for a short time after a change
> on disk. The host MUST compare the texts in the encoding of the document, without a byte order mark and with one
> kind of line end. When the document does not hold the text on disk after 3 s, the host MUST NOT save the document.
> The host then writes the file as before, with no participants. The saved file MUST have one byte order mark at
> most. The document gives the file one kind of line end, as Ctrl+S in VS Code does. When VS Code does not save the
> document, the host MUST show the document in an editor and say that its text is not saved.
> **Acceptance:** Turn on `[plaintext]` `editor.formatOnSave`, `files.trimTrailingWhitespace` and
> `files.insertFinalNewline`, and register a plaintext formatter. Save writes the formatted text, trimmed, with a
> final newline. The working column shows that text. With the settings off, Save writes the text with no change. A
> formatter that throws does not stop the other participants. An editor with unsaved text that the diff shows has
> the saved text after Save, with no unsaved changes. Unsaved text that the diff does not show, also typed during the
> wait, gives the question, and with no answer nothing is written. A file with a byte order mark is saved with no wait,
> through the participants, with one mark. A save that VS Code refuses shows the document and the message.
> **Tests:** `IT-DIF-120`

> **REQ-CNF-054 (MUST)** — The Save of the merge view is the Save of VS Code when no conflict is left
> **Requirement:** In the merge view, Save and Save and Stage (also by Ctrl+S) MUST save through the document of the
> file in VS Code, as REQ-DIF-120 says, when the merged text has no conflict and no stray marker line. Save and Stage
> MUST stage the file as saved. The question of REQ-DIF-120 about unsaved text in the editor of the file applies; the
> merge view never shows that text. After a Save, the merged column MUST show the file as saved, compared with `\n`
> line ends and no byte order mark. This MUST NOT replace an
> edit that the user made after the press. When the merged text has conflict markers, the host MUST write the text
> with no change and with no participants. A formatter can change or break the markers.
> **Acceptance:** Turn on the settings of REQ-DIF-120. Save writes the formatted text and sends that text to the
> page. Save and Stage stages the formatted text. A Save with a conflict left writes the text with its markers and
> blanks, with no change. With the settings off, Save writes the resolved text with no change. With the file open
> and dirty in a text tab, Save asks, and with no answer writes nothing. A CRLF file keeps CRLF, and the page gets no
> text. In the window, with
> `files.trimTrailingWhitespace` on, Save removes the blanks typed at the end of a line from the file and from the
> merged column.
> **Tests:** `IT-CNF-054`, `E2E-CNF-054`

### 29.29 Open File from a Changes row and from the diff

> **Observed:** *"I want a go to source button in the commit changes view for each
> file, an icon just like staging or revert. I also want a button on the top right corner of a diff of a file, next to
> the switch to vscode's diff button."*
> approved, REQ-CMT-098 and REQ-DIF-121, with the icons as shown; the
> row icon's tooltip is *Open File*, the same words as the button of the diff.

> **REQ-CMT-098 (SHOULD)** — A file row of the Changes view opens its file from an icon
> **Requirement:** In the Changes view, a file row MUST show the icon **Open File** (`go-to-file`) when the
> file is in the working tree. The icon MUST be the first inline action of REQ-CMT-081, before Rollback and Stage.
> VS Code's Source Control also puts its Open File first. A click MUST open the working-tree file in a text editor, as
> the menu entry Show Local Version of the row does. These rows show the icon: a changed, added, renamed, copied,
> staged, partly staged, unversioned, ignored or conflicted file. These rows MUST NOT show it: a file that is not in
> the working tree (staged as deleted, or deleted from the disk), a delete/modify conflict, a folder, a section and
> the operation header.
> **Acceptance:** The row of a modified file shows Open File, then Rollback, Stash… and Stage. A click on
> Open File opens the file in a text editor. The rows of a staged file and of an unversioned file show it
> first too. A file that `git rm` deleted and a file deleted from the disk show no such icon.
> **Tests:** `UT-CMT-098`, `IT-CMT-098`, `E2E-CMT-098`

> **REQ-DIF-121 (SHOULD)** — The two-column diff opens its working-tree file from its title bar
> **Requirement:** The editor title bar of the side-by-side diff MUST show **Open File** (`$(go-to-file)`) left of
> *Switch to VS Code's Diff Editor* (REQ-DIF-104). It MUST show only while a column of the diff is a working-tree file
> that exists. The context key `gongjubao.diffWorkingFile` holds this state. The tab sets it each time it draws or
> reads its texts again. A diff of two commits, a diff of HEAD and the index, and a diff of a deleted working-tree
> file MUST NOT show the button. A click MUST open the working-tree file in a text editor of the group of the diff.
> The editor MUST NOT be a preview, and the diff MUST stay open. The cursor MUST go to the line of the last selection
> or cursor of the diff. A line in the other column MUST move to the lines of the working tree, as Add Selection to
> Chat moves it (REQ-DIF-106). With no selection, the cursor MUST go to the first line that the working-tree column
> shows. The cursor line MUST be in view. The Command Palette MUST offer the command only while the
> button shows. VS Code's own diff editor MUST NOT get this button. The built-in Git extension already shows its Open
> File there (`git.openFile`, group `navigation`, for a `file` or `git` document).
> **Acceptance:** A diff of a changed file shows Open File left of the switch button. The working tree has one line
> more at the top than HEAD. The cursor is on line 41 of the HEAD column. A click opens the file with the cursor on
> line 42, in view. With no cursor and line 21 at the top of the column, the cursor is on line 21. The tab is not a
> preview. A diff of two commits and a diff of a file deleted from the disk do not show the button.
> **Tests:** `UT-DIF-121`, `IT-DIF-121`, `E2E-DIF-121`

### 29.30 Stage the rest of a Staged folder

> **Observed:** *"for staged commits with changes, which I can stage the diff again
> with + need also to be able to be staged in a group. so the folders containing changed files need also the + icon to
> stage the files below fully."*
> approved, REQ-CMT-099, this text included.

> **REQ-CMT-099 (SHOULD)** — A Staged folder with a partly staged file stages the rest from its + icon
> **Requirement:** In the Changes view, a folder row and the section row of Staged MUST show the Stage icon (+) when a
> partly staged file (REQ-CMT-092) is below them, at any depth. Their context value is `directory.staged.partial` or
> `section.staged.partial`. The row MUST also show Rollback and Unstage, as a Staged folder does, and its menu MUST
> offer Stage and Unstage. Stage on such a row MUST stage the working-tree changes of each partly staged file below it,
> so that the file is fully staged. Stage MUST NOT run `git add` on a fully staged file below it: a staged deletion makes
> `git add` fail (`pathspec did not match`), and the other files would then stay partly staged. A Staged folder without
> a partly staged file MUST NOT show the Stage icon. Conflicted files are in the Conflicts section, never under Staged.
> Untracked files are in Unversioned, whose folders show Stage already (REQ-CMT-021).
> **Acceptance:** `deep/one/a.txt` is partly staged, `deep/one/b.txt` is fully staged and `deep/gone.txt` is staged as
> deleted. The row of `deep` under Staged shows +, Rollback and Unstage. A click on + makes `a.txt` fully staged. `b.txt`
> stays staged and `gone.txt` stays staged as deleted. The row of `deep` then shows no +. The Staged section row does
> the same.
> **Tests:** `UT-CMT-099`, `IT-CMT-099`, `E2E-CMT-099`

### 29.31 A filtered view says so

> **Observed:** *"when a view is filtered, I want a visual indicator like a color
> tint at the whole header, and a different color by filter type in log."*
> approved, REQ-TW-033, this text included.

> **REQ-TW-033 (SHOULD)** — A filtered view tints its header and says its filter in words
> **Requirement:** These views can be filtered: the Log (its filters of REQ-LOG-030: branch, user, date, path, text
> and signature), Changes (Filter by Conflicted File, REQ-CNF-005, and a repository scope, REQ-LOG-106), Branches (a
> repository scope) and Repositories (its search, REQ-TW-013). A scope is a filter only while it leaves an open
> repository out.
> While the Log is filtered, its toolbar and its column header MUST be tinted at 22 %. With filters of one type, the tint
> MUST be the colour of that type. With filters of two or more types, the tint MUST be the filtered colour. Each filter
> chip MUST show the colour of its type, as its border and as its fill at 22 %.
> While Changes or Branches is filtered, the page MUST show a strip above its rows. The strip MUST be tinted with the
> filtered colour at 22 % and MUST say the filter in words (*Filtered: conflicted files only*, *Filtered: api*).
> Repositories is a native tree, which an extension cannot tint: its search MUST show as the message of the tree
> (*Filtered: name contains api*).
> When Filter by Conflicted File hides every change, the empty Changes page MUST say so (*No conflicted files. The
> filter hides 3 changed files.*), not that there are no changes. It MUST offer *Show All Changes*, which turns the
> filter off.
> The colours MUST be contributed theme colours with defaults for dark, light, high contrast and high contrast light:
> `gongjubao.filteredView` and `gongjubao.logFilterBranch`, `…User`, `…Date`, `…Path`, `…Text`, `…Signature`.
> A screen reader MUST get the filter state as text: the name of the Log toolbar (*Log filters. Filtered: by
> robert.meier*), the name of the tree of Changes and Branches (*Changes, Filtered: …*), and the live region of the page
> when the filter changes.
> **Acceptance:** A Log filtered by user has a purple-tinted toolbar and column header and a purple chip. A second
> filter by branch adds a green chip and changes the tint to the filtered colour. Filter by Conflicted File shows the
> strip *Filtered: conflicted files only* above the Changes rows, and no strip after it is off. With one changed file
> and no conflict, the page says *No conflicted files. The filter hides 1 changed file.*, and *Show All Changes* shows it. A scope over every
> repository shows no strip.
> **Tests:** `UT-TW-033`, `IT-TW-033`, `E2E-TW-033`

### 29.32 The staging diff shows all changes or only the unstaged ones

> **Observed:** *"diff in staged needs 2 modes: diff of the new changes that are not staged yet;
> diff of everything; flip between them with an icon next to the show blame beside column button"*
> approved, REQ-DIF-122, this text included.

> **REQ-DIF-122 (SHOULD)** — The staging diff toggles between all changes and the changes not staged yet
> **Requirement:** The diff that REQ-DIF-103 opens from the Changes view MUST have a toggle **Unstaged Changes Only**
> in its toolbar, an icon right after the Blame toggle (REQ-BLM-030). Not pressed (the default, the view of before):
> HEAD ↔ Working Tree with the checkboxes. Pressed: Index ↔ Working Tree, only the changes not staged yet, with the
> arrows of Compare with Staged Version (← stages a block, → reverts it to the staged text) and no checkboxes. The
> tooltip MUST say what a click shows. The toggle MUST stage nothing; boxes pending when it is clicked are written first,
> as when the diff shows another file. The choice MUST stay with the tab: another file shown in the same tab keeps it,
> and a new tab starts not pressed, as Blame does. No setting keeps it. Other diffs (Compare with Staged Version, HEAD ↔
> Staged, two commits) MUST NOT show the toggle.
> **Acceptance:** A file with lines 6–7 staged and lines 8–10 not opens HEAD ↔ Working Tree with the boxes and the
> toggle not pressed, right after Blame. A click shows Index ↔ Working Tree with only lines 8–10 as a change, both
> arrows, no boxes, the toggle pressed. Another file shown in that tab shows Index ↔ Working Tree too. A second click
> shows HEAD ↔ Working Tree with the boxes. The index is unchanged. A new tab opens HEAD ↔ Working Tree.
> **Tests:** `IT-DIF-122`, `E2E-DIF-122`

### 29.33 A pull with rebase over several repositories is one run

> **Observed:** *"pull --rebase --autostash should be parallel. Then when there is a merge
> conflict, all conflicts are shown and have to be solved before continue. Canceling reverts all branches to where it
> was before."*
> approved, REQ-SYN-014, this text included.

> **REQ-SYN-014 (SHOULD)** — A pull with rebase over several repositories is one run, continued or cancelled as one
> **Requirement:** Pull All Repositories with a pull that rebases, and Update Project with the update method Rebase
> (which then pulls with `--autostash` and makes no stash entry of its own), MUST run as one run, side by side as
> REQ-SYN-013 says. Before any repository starts, the run MUST record for each its branch, its commit, its upstream, a
> snapshot of its uncommitted work (index and working tree) and its stash list. A repository that rebases cleanly
> finishes; one that hits a conflict MUST stay stopped in its rebase. When all are done, one message MUST list every
> stopped repository with its conflicted files, and offer Resolve Conflicts, Continue and Cancel. Continue MUST run
> only when no stopped repository has a conflicted file left, and then MUST continue every stopped rebase. Cancel,
> while the pulls run or with conflicts open, MUST put every repository back: abort a stopped rebase, move a finished
> branch back to its recorded commit and give back the recorded index and working tree. Before a branch or the files
> move, the new tip and the work found MUST be held by kept refs (`refs/gongjubao/backup/`), and the branch MUST move
> only from the tip the pull left (compare-and-swap). A repository that is not as the run left it (another branch,
> a later commit, changed files, an untracked file going back would overwrite) MUST be left as it is and named with the
> reason. A repository in an operation of its own, or whose uncommitted changes cannot be recorded, MUST NOT be pulled,
> and the run MUST NOT continue or abort a rebase it did not start. Going back MUST NOT reset a submodule's work.
> Before Cancel aborts a stopped rebase, it MUST keep a copy of each regular file that was edited after the stop, and the message at the end MUST name the repositories where edits were discarded. When a copy cannot be kept, Cancel MUST leave that repository stopped and name it with the reason.
> **Acceptance:** Three repositories with uncommitted work (staged, unstaged, untracked), one rebasing cleanly and two
> on a conflict: the pulls run at least two at once; one message names both conflicts; Continue runs nothing while
> either is left, and continues both once both are resolved. Cancel gives every repository its branch, commit, index,
> working tree, untracked file and stash list back, read with git, and the clean one's rebased tip is held by a kept ref.
> **Tests:** `UT-SYN-014`, `IT-SYN-014`

### 29.34 A branch on its remote, its pull request, and the count of changes

> **Observed:** *"right clicking on a branch in repositories or the log window shall have the
> option to open that branch on remote; open (if existing) or create a PR on remote"*
> **Observed:** *"the icon on the left side needs a small indicator number with changes, just
> like vscode already does"*
> approved, REQ-EDT-058 and REQ-CMT-100, this text included.

> **REQ-EDT-058 (SHOULD)** — A branch opens on its remote, with its pull request or the page that creates one
> **Requirement:** A Repositories row and a Log branch chip MUST offer **Open Branch on Remote** and **Open or Create
> Pull Request** for a branch on a host whose pages are known (the hosts and `gongjubao.openOnRemote.hosts` of
> REQ-EDT-050). A local branch MUST stand for its upstream's branch; with no upstream nothing opens and the reason is
> shown. A Repositories row MUST NOT offer them when its branch has no upstream on a known host; a Log chip MUST NOT
> when no open repository has a remote on a known host. Open or Create Pull Request MUST open the branch's pull request
> when it is found as REQ-EDT-057 finds one for the remote's tip of the branch, and otherwise the host's page that
> creates one from the branch. No URL is guessed for an unknown host.
> **Acceptance:** With a remote on github.com and a branch tracking it, the row offers both; Open Branch on Remote opens
> `…/tree/<branch>`, Open or Create Pull Request `…/compare/<default>...<branch>?expand=1`. A branch with no upstream
> opens nothing and says why. A row tracking a remote on an unknown host offers neither.
> **Tests:** `UT-EDT-058`, `IT-EDT-058`

> **REQ-CMT-100 (SHOULD)** — The Commit icon shows the number of changes
> **Requirement:** The Commit container's icon on the activity bar MUST show the number of changes across the open
> repositories, counted as VS Code's Source Control counts its own (`git.countBadge: all`: staged and working-tree
> changes each, a conflict once, untracked files, no ignored files), also while the container is closed, and MUST
> show nothing at 0.
> **Acceptance:** With the container closed, an untracked file raises the number by one and its deletion takes it
> back; a file staged and changed again counts 2; no changes show no number.
> **Tests:** `UT-CMT-100`, `IT-CMT-100`, `E2E-CMT-100`

### 29.35 A filter removed keeps the selected commit in view

> **Observed:** *"if I search for some commit with a filter, select this commit then remove the
> filter, the log window should scroll down to where this commit is. also, this commit should stay selected"*
> approved, REQ-LOG-138, this text included.

> **REQ-LOG-138 (SHOULD)** — A filter removed keeps the selected commit selected and in view
> **Requirement:** When a change of the Log's filters only removes conditions, so that the Log lists every commit it
> listed before (a chip closed, Reset filters, the text field emptied, a picker left with nothing chosen, one of two
> date bounds removed, an excluded ref taken out, a value added to the author, ref, path or signature picker, whose
> values are a union), the commit selected before MUST stay selected, and the Log MUST scroll it into
> view. When the commit is further down than the loaded rows, the Log MUST load rows until it is loaded. A commit the
> unfiltered Log does not list stays unselected, with no message. Any other change MUST keep the selection
> only when the commit is in the first loaded rows, and MUST NOT load further rows for it. The selected row MUST be the
> grid's tab stop and MUST have `aria-selected` true. The keyboard focus MUST move to it when the focus was in the grid
> or on no element, and MUST NOT move out of a text field. A multi-selection that contains the commit MUST stay as it is.
> **Acceptance:** In 200 commits, filter to one about 170 rows down by its subject and click it. Empty the text field:
> all rows show, that commit is the one selected row, in view, the tab stop and focused. Again with the chip closed. With
> a page size of 2 and the commit seven back, each way of removing the filter, one date bound included, loads it and selects it, and an author
> filter that leaves it out selects nothing and shows no message.
> **Tests:** `UT-LOG-138`, `IT-LOG-138`, `E2E-LOG-138`

### 29.36 Diff blocks are continuous, rounded and in VS Code's diff colours

> **Observed:** *"here you see a lot of lines, with background in-between. I expect the green from one line to go
> continuously to the next green line, so I don't see the background inbetween. I also want the corners to be more
> smooth, so a rounded corner"*, and *"I want the same colors to be used in our view and in the original vscode
> view"*. A line in no pair of a changed block was marked by an inline mark, which paints only the font's height: a
> stack of them showed a 3.59 px strip of the line colour between each two lines. Approved, REQ-DIF-123, with item 4.

> **REQ-DIF-123 (SHOULD)** — Diff blocks continuous, rounded, in VS Code's diff colours
> **Amends:** [REQ-DIF-105](#2918-reports-of-2026-10-28-to-2026-10-30) (in the two-column diff and the merge view
> a changed line is no longer blue), [REQ-DIF-100](#2918-reports-of-2026-10-28-to-2026-10-30) and
> [REQ-DIF-108](#2918-reports-of-2026-10-28-to-2026-10-30) (the strong marks are no longer laid over the
> gutter colour at 50 %, and their contrast with the line is the theme's; the rest of a changed line takes its
> side's line colour, not a quiet blue), and REQ-DIF-058's readability target (3:1 on a diff highlight, not 4.5:1).
> **Observed (items 2 and 4):** *"the highlights also needs rounded corners"*; the corners are per block of colour,
> never per line. In VS Code's own diff of the same file the brackets were yellow, pink and blue (bracket pair
> colourization), and the tokens on changed lines were closer to the theme's own colours (*"mute them a bit more"*).
> **Requirement:** in the two-column diff and the merge view:
> 1. Each coloured line MUST be painted over the full height of its line. Consecutive lines of one block form one
>    continuous area with no editor background between them. This holds for the line colour, for the strong colour
>    of a line marked whole, and for strong marks on adjacent lines that overlap in columns.
> 2. A block MUST have rounded corners with a 4 px radius, only at the top of its first line and the bottom of its
>    last line. Changed-character highlights that touch from one line to the next (a line marked whole, or marks
>    that overlap on screen) MUST be drawn as one shape: its fill the union of the highlights, with no gap; every
>    corner of its outline rounded with 4 px, a step's outer corner inward and its inner corner outward (a fillet),
>    so a staircase of highlights of different widths reads as one smooth area; and in high contrast one closed
>    1 px dashed border along the whole outline, with no open edge and none where two lines meet. A highlight that
>    touches none is rounded on all four corners. The three-pane view keeps its colours and gets the line blocks of
>    items 1 and 2 only.
> 3. The colours MUST be the theme's variables, as VS Code's diff editor uses them:
>
>    | what | older side | newer side |
>    |---|---|---|
>    | a line of a removed, added or changed block | `diffEditor.removedLineBackground`, fallback `removedTextBackground` | `diffEditor.insertedLineBackground`, fallback `insertedTextBackground` |
>    | changed characters, and a line in no pair (whole line) | `diffEditor.removedTextBackground` over the line colour | `diffEditor.insertedTextBackground` over the line colour |
>    | high contrast | 1 px dashed `diffEditor.removedTextBorder` | 1 px dashed `diffEditor.insertedTextBorder` |
>
>    In the merge view the side columns follow the same table, with the kinds they have today (a side against the
>    merged text is the newer side). The 3 px bar, the bands, the insertion lines and the conflict orange are
>    unchanged; there are no `+`/`-` signs and no gutter colour. The cursor's line highlight does not paint over a
>    block.
> 4. The syntax colours of the text MUST be the same as in VS Code's own editor for the same file and theme,
>    in all three views. Brackets MUST take bracket pair colourization as the editor does: each bracket the
>    theme's `editorBracketHighlight.foreground1` to `foreground6` by nesting level (the unset and transparent ones
>    left out, the rest repeated), a closing bracket that closes nothing open `editorBracketHighlight.unexpectedBracket.foreground`;
>    the language's pairs from its language configuration (`colorizedBracketPairs`, else `brackets`); brackets in
>    comments, strings and regular expressions skipped; following `editor.bracketPairColorization.enabled` and
>    `independentColorPoolPerBracketType`. Text no token rule colours takes `editor.foreground`, as in the editor.
>    On a diff highlight a token is moved only as far as REQ-DIF-058's readability target, 3:1.
> **Acceptance:** in Default Dark Modern, Default Light Modern and Default High Contrast, a two-column diff with a
> changed block (one paired line and three lines in no pair) and an added block of three lines: between each two
> adjacent coloured lines the gap is 0 px; the lines' computed backgrounds equal the theme's `--vscode-diffEditor-*`
> values; the first line has a 4 px radius on its top corners, the last line on its bottom corners, and the lines
> between have none. The `1` of `total = 1;` and the three lines in no pair under it are one shape (the step
> where the `1` meets the line under it bent outward); the lone changed `0` on the older side is rounded on all four
> corners. In REQ-DIF-108's case (a deleted comment over a re-indented block whose variable was renamed), in the
> two-column diff and in the merge view: at every point along each highlight's edge, an edge no other highlight
> continues across is the outline (filled inside, not outside) and one that another continues across is filled on
> both sides with no outline; a corner with nothing beyond it is not filled at its tip; a step's inner corner is
> filled just outside both highlights; every outline is a closed path. An unchanged line `console.log({ b: [1, (2)] });` draws `(`, `{`, `[`, `(` in
> the theme's bracket colours 1, 2, 3, 1 (Dark Modern: #FFD700, #DA70D6, #179FFF), and `.` and `;` in
> `editor.foreground`; with `independentColorPoolPerBracketType` the brackets are 1, 1, 1, 2, and with colourization
> off they take their token colour. In Dark Modern, `const` (#569CD6) on an added line keeps its colour (3.77:1).
> **Tests:** `UT-DIF-123`, `E2E-DIF-123`

### 29.37 The Log names a repository once per run, and keeps it in view

> **Observed:** *"make there be one workspace per section and just extend the colored bar until the next repository
> is different, then the color should change"*, *"the color should match the color in the Repositories window"* and
> *"the repository name shall scroll with you on top while scrolling down on big lists with the same repository as to
> stay visible"*. Every row of the Repository column repeated its repository's name, each with its own short bar.

> **REQ-TW-034 (SHOULD)** — The Log's Repository column names a repository once per run of its rows
> **Requirement:** In the Log's Repository column (REQ-TW-005), a row in the same repository as the row above it MUST
> NOT show the name; the first row of each run of consecutive rows from one repository MUST show it. The bar MUST be
> the row's full height, so a run has one unbroken bar, and it MUST have the colour of the repository's icon in the
> Repositories view (one palette for both). When the first row of the run at the top of the list is above the top, the
> run's name MUST stay at the top of the list, over the Repository column, until the run's last row leaves the top,
> moving up with that row. Every row's accessible name MUST still name its repository, and the pinned name is hidden
> from screen readers.
> **Acceptance:** 120 rows: 50 in `app`, 10 in `gongjubao-sdk`, 60 in `docs`. At the top, only rows 0, 50 and 60
> show a name; every bar is the row's height with no gap to the next, in the computed colour of the slot's
> `charts.*` token; every row's label says *in <name>*. Scrolled to row 10.5, `app` is at the list's top over the
> column and no row under it shows a name; at row 49.5 it is half a row above the top and row 50 shows
> `gongjubao-sdk`; at row 50 nothing is pinned; at row 52 `gongjubao-sdk` is pinned at the top.
> **Tests:** `UT-TW-034`, `E2E-TW-034`

### 29.38 Compare a file with another worktree's copy

> **Observed:** *"comparing items should also have an option to compare with worktrees — need not only a compare with
> branch, but also a compare with worktree version"*. Compare with Branch or Tag… reads a committed revision; a file's
> uncommitted state in another worktree of the repository could not be compared.

> **REQ-DIF-124 (SHOULD)** — Compare with Worktree… compares a file with its copy in another worktree
> **Requirement:** Compare with Worktree… MUST be offered on a file wherever Compare with Branch or Tag… is (the
> Command Palette, the editor's and the Explorer's Git submenu, a file row of the Changes view), directly after it in
> the menus, and not on a folder. It MUST list the repository's worktrees from `git worktree list --porcelain`, with
> `-z` from git 2.36 so that a path keeps a newline or a trailing space, in a quick pick, each by its folder name, its
> branch (or short hash, detached) and its full path, leaving out the worktree the file is in, a bare repository, a
> prunable worktree and a folder with no `.git` entry (a submodule's git directory). A listing git fails or refuses
> MUST give an error message, not *no other worktree*. The chosen worktree's file on disk, uncommitted changes
> included, MUST open read-only on the left against this working tree's file on the right, in the side-by-side view
> unless `gongjubao.diff.viewer` is `native` or the file is not text; a save from the right-hand side is confined to
> this repository, as Compare with Branch or Tag…'s. In VS Code's own diff the left side is a copy read when the
> diff opens and does not follow later edits; a binary file, or one over `diffEditor.maxFileSize`, is not read and
> VS Code is given the file itself, and a file that cannot be read MUST give the extension's own error message. Both sides MUST be regular files. A symbolic link is
> compared by its target path, as git does. With no other worktree the command MUST say so and show no picker; a file that is not there in the chosen
> worktree or in this one, or a worktree folder that has gone, MUST say which with no diff, the worktree's folder name
> first; paths with spaces MUST work. The command MUST change nothing in the repository: refs, reflog, index,
> worktree records and config.
> **Acceptance:** with no other worktree, the command says *This repository has no other worktree to compare with.*;
> with a detached worktree in `other tree` whose `top.ts` has an uncommitted edit, the picker offers only it,
> detached, with its full path, and the side-by-side view shows its `top.ts` left and this one's right; with
> `diff.viewer` `native` the left is a read-only document with that text; a file only here, or a FIFO in its place
> there, says *The worktree other tree has no file …*; a worktree in `nl⏎worktree /etc` is offered as that one path
> and `/etc` is not; a `git worktree list` that exits 128 gives *Could not list the worktrees of …*; with the
> worktree's folder deleted, the command says there is no other worktree and its record is still there; refs,
> reflog, staged entries, worktree records and admin files and config are the same after as before; with `native`, a
> binary file and one over a 0.001 MB `diffEditor.maxFileSize` open as the file itself, and an unreadable one gives
> *Could not read …*.
> **Tests:** `UT-DIF-124`, `IT-DIF-124`

> **REQ-DIF-125 (SHOULD)** — Compare with Worktree… on a folder lists what differs from the same folder of another worktree
> **Observed:** folders were asked for too, after REQ-DIF-124 compared one file.
> **Requirement:** Compare with Worktree… on a folder (an Explorer folder, a folder or section of the Changes view) or
> on the repository MUST, after the REQ-DIF-124 picker, open a root of the Compare view (REQ-DIF-114) labelled
> `<worktree folder name> ↔ Local`, with the folder and count as its description, listing the files that differ
> between that folder in the chosen worktree and in this one, both as they are on disk. Each side's files are git's
> tracked and untracked ones, ignored ones left out (`git ls-files -c -o --exclude-standard -z -- [<folder>]`, run in
> that side's worktree), regular files only; a file only in the other worktree is
> deleted (D), only here added (A), on both with different contents modified (M); files with the same contents are
> not listed. Opening a row MUST open REQ-DIF-124's comparison of that file, the side the file is not on empty. The
> root MUST be listed again on a refresh of its repository, one listing at a time; a refresh that fails keeps the last
> listing. A listing git fails MUST give git's failure notification (with Show details in console) and no root; a side
> over 20 000 files MUST give the warning *Compare with Worktree was not started: {0} has {1} files, more than {2}.
> Compare a smaller folder.* and list nothing; Widen to Repository that cannot list MUST say the same and keep the
> root. The root MUST offer Close and, narrowed to a folder, Widen to Repository, but not Change Ref…. The command MUST
> change nothing in the repository.
> A submodule is one path, and is not compared (skipped).
> A symbolic link is compared by its target path, as git does.
> An edit in the other worktree shows at this repository's next refresh: no watcher covers that tree.
> **Acceptance:** with `src/ui` holding same.ts, kept.ts (edited there) and gone.ts (deleted here), theirs.ts
> untracked there, new.ts untracked here and x.log ignored here, the root reads `other tree ↔ Local | src/ui · 4
> files` and lists gone.ts and theirs.ts deleted, kept.ts modified, new.ts added; rows open side by side as
> theirs ↔ ours, gone.ts with an empty right and new.ts with an empty left; from the repository's root top.ts is
> listed too; an edit to same.ts here lists it on the next refresh, an edit there on the next refresh of this
> repository and not of another; a `ls-files` that exits 128 gives *Could not list the files in … fatal: refused* and
> no root, and on Widen to Repository the same message with the root kept; refs, reflog, staged entries,
> worktree records and admin files and config are unchanged.
> **Tests:** `UT-DIF-125`, `IT-DIF-125`

### 29.39 Repository roots in the Changes view

> **Observed:** the Changes view shows no repository, and on a file row the name showed twice
> (*workspace · workspace*). Decided 2026-12-12: *"B (and A, toggleable through the ... menu in the changes window)"*,
> *"D2 (make sure that wherever we use the colors for repositories and branches, that we are consistent in the color
> used)"*, a root with one repository too, *"yes"* to the counts, *"yes, and also on B"* to the colour bar and the
> pinned root, and no root for a repository without changes.

> **REQ-CMT-101 (MUST)** — The Changes view has two layouts, switched in its `…` menu
> **Requirement:** The Changes view MUST offer two layouts, switched by two entries of its `…` (view title) menu, the
> current one marked. **Sections first** (B) MUST list the sections Staged, Unstaged and Unversioned Files (and
> Ignored Files, and the Compared section, as they are today) at the top level, and under each section a root row
> (REQ-CMT-102) for each repository that has rows in it, the rows of that section and repository below the root.
> **Repository first** (A) MUST list a root row for each repository at the top level, and under it that repository's own
> sections, each with its own rows. The layout MUST be kept across restarts and be the same for every window of the
> workspace. The default layout MUST be Sections first (B); the groups of directories, the folding of
> REQ-CMT-080 and every row action MUST work the same in both layouts. A row action on a root or on a section under a
> root MUST apply to the files under it only, as REQ-CMT-099 does for a folder. The counts of a section
> (`Staged (n)`) MUST stay the counts over every repository in B, and over the root's repository in A.
> **Acceptance:** With changes in two repositories, B lists Staged, Unstaged, Unversioned at the top, each holding two
> roots; A lists two roots, each holding its own sections; choosing the other entry in the `…` menu switches at once,
> keeps the selection and the folding of rows that exist in both, and is the layout again after a reload. No setting
> `changes.groupByRepository` exists. Stage on a root in A stages that repository's unstaged files and no other's.
> **Tests:** `UT-CMT-101`, `IT-CMT-101`, `E2E-CMT-101`

> **REQ-CMT-102 (MUST)** — A repository with changes is a root row, in the Changes view, with one repository too
> **Supersedes:** [REQ-GIT-038](#2992-which-repository-a-changed-file-belongs-to). **Amends:** REQ-GIT-033, REQ-CMT-010.
> **Requirement:** A repository that has at least one row in the Changes view MUST be drawn as a root row (in B, once
> under each section that holds rows of it), also when it is the only open repository. A repository with no changes
> MUST have no root. The root MUST show, in this order: the repository's icon, its name drawn in the repository's
> colour (REQ-CMT-103), its current branch (or the detached-HEAD or operation state the Repositories view shows) in the
> description colour, `↓n` for the commits behind its upstream and `↑n` for the commits ahead (each only when not 0),
> and at the right the number of changes under the root. A root MUST be open when first drawn, MAY be folded by its
> chevron or by Left, and the fold MUST be kept per root across refreshes. A file row, a folder row and a section row
> MUST NOT carry the repository's name or a repository badge in its text; the root says it (a file row's tooltip keeps
> its *Repository:* line, DESIGN.md §11.12). A
> screen reader MUST read a root as a tree item with its name, branch, behind and ahead counts and change count, and a
> file row's level and position as under any parent.
> **Acceptance:** With one repository `app` on `main`, 2 behind, 1 ahead, 5 changes: one root `app (main) ↓2 ↑1 5`, the
> name in the computed colour of the repository's slot, and no file row says `app`. A second repository with no changes
> has no root. With a repository whose upstream matches its HEAD, no arrows show. A row's accessible name does not
> contain the repository name; its root's does.
> **Tests:** `UT-CMT-102`, `IT-CMT-102`, `E2E-CMT-102`

> **REQ-CMT-103 (MUST)** — A repository and a branch have one colour, the same wherever it is drawn
> **Requirement:** The colour of a repository MUST be one value for the repository (the colour of its icon in the
> Repositories view, the palette of REQ-TW-034), and a view MUST draw a repository in that value wherever it names
> one: the Repositories view (icon and name), the Log's Repository column (bar and name), the Changes view's root rows,
> bars and pinned root, and the repository rows of Branches and Worktrees with more than one repository. A branch has
> one colour for its kind (checked out, local, remote, tag), drawn only on a Log chip (DESIGN.md §5); elsewhere a
> branch name is in the text or description colour. The graph's lane colours are by lane, not by repository or
> branch. A colour MUST be taken from the one function that gives it, not repeated in a view. Where a colour used for
> text does not reach 4.5:1 against the background (a light theme), the text MUST still be drawn in that colour and a
> non-colour cue (the icon, the bar) MUST carry the identity as well.
> **Acceptance:** For two repositories in the Repositories view, the Log and the Changes view in Dark Modern, Light Modern
> and High Contrast, the computed colour of a repository's icon, its Log bar and name, its Changes root name and its
> Changes bar is the same string. Changing the palette in one place changes all.
> **Tests:** `UT-CMT-103`, `E2E-CMT-103`

> **REQ-CMT-104 (SHOULD)** — A colour bar runs down a root's rows
> **Requirement:** In both layouts, a bar in the repository's colour (REQ-CMT-103) MUST run down the left edge of a root
> row and of every row below it up to the next root, the row's full height, so that a root and its rows have one
> unbroken bar and a run of one repository never has a gap. The bar MUST be as wide as the Log's Repository bar
> (REQ-TW-034), MUST NOT shift the rows' indentation, and MUST be hidden from a screen reader.
> **Acceptance:** In A and in B, each root and all rows under it, in every section, show a bar whose computed colour is
> that of the repository's slot; the bar has no gap from the root to its last row; a row's left padding is the same as
> without the bar.
> **Tests:** `UT-CMT-104`, `E2E-CMT-104`

> **REQ-CMT-105 (SHOULD)** — A root stays at the top while its rows scroll
> **Requirement:** In both layouts, when a root row is above the top of the list and at least one of its rows is in
> view, the root MUST stay pinned at the top of the list, over the rows, until its last row leaves the top, moving up with
> that row. In B the section of the top row is pinned above its root (at most two pinned rows); in A only the root is
> pinned. A pinned row MUST NOT hide the row it pins for. The pinned root MUST keep its actions, its fold and its colours, MUST be hidden from a screen reader (the real
> root is read), and a click on it MUST scroll to the real root and focus it.
> **Acceptance:** In A with 120 rows under `app` then 30 under `docs`: at row 10.5 `app` is at the top, at row 119.5 it
> is half a row above the top and `docs` shows from row 120; in B the same with the root under Unstaged. A click on the
> pinned root focuses the real one.
> **Tests:** `E2E-CMT-105`

### 29.40 Links in the text of a comparison

> **Observed:** a link in a comparison is underlined, and Ctrl+click on it did not open it.

> **REQ-DIF-126 (SHOULD)** — Links in the text of a comparison open
> **Requirement:** In the side-by-side, three-pane and merge views, Ctrl+click (Cmd+click on macOS) on an http or
> https link in the text SHOULD open the whole link in the browser, with the same question as VS Code asks for a link
> in its own editor. While the key is held over a link, the pointer is a hand. A click without the key, and Ctrl+click
> on other text, keep their behaviour. The extension MUST check the address again and MUST open no scheme other than
> http and https.
> **Acceptance:** in each of the three views, Ctrl+click on `https://` text raises VS Code's question with the whole
> address, and no cursor is added; a click without the key, and Ctrl+click on other text, raise no question. A page
> message with `command:`, `file:`, `vscode:`, `javascript:`, `data:`, `mailto:`, `ftp:` or `ssh:` opens nothing.
> **Tests:** `UT-DIF-126`, `IT-DIF-126`, `E2E-DIF-126`

### 29.41 A file filter in the Changes view

> **REQ-CMT-106 (MUST)** — The Changes view has a file filter
> **Requirement:** The Changes view MUST have a file filter, opened by an icon in its title bar and by Ctrl+F (Cmd+F on macOS) while the focus is in the view. A pattern without a slash MUST match a file or folder name at any depth. A pattern with a slash MUST match the path from the repository root. Text without `*`, `?` or `[` MUST match as a part of the path. A comma separates patterns. Case does not count.
>
> The filter MUST apply to each section and keep the folders. The view MUST show the number of shown files against all files, and the number of hidden staged files.
>
> An action on a row, Stage All and Stash All MUST take only the shown files. While a filter is on, the name of Stash All MUST be **Stash All (Filtered)**, in its menu, on its title button and in its question, on the Changes tab and on the Stashes tab. Without a filter it MUST be **Stash All**. Commit MUST take all that is staged. Resolve Conflicts MUST use all conflicted files.
>
> Escape MUST clear the filter, close the field and give the focus to the list. The filter MUST stay on over a refresh and MUST NOT be kept over a window reload.
> **Acceptance:** with two staged, two changed and two unversioned files, a `.lst` and a `.java` of each, `*.lst`
> shows three files and *Filtered: 3 of 6 files, 1 staged file hidden*; Stage All stages only the `.lst` files and
> says that 2 files were left; Commit commits both staged files. A renamed file shows for its old name too.
> **Tests:** `UT-CMT-106`, `IT-CMT-106`, `E2E-CMT-106`

### 29.42 Always Take Incoming

> **REQ-CMT-110 (MUST)** — A file, a folder or a pattern can be marked Always Take Incoming
> **Requirement:** The user MUST be able to mark a file, a folder or a pattern in the Changes view with **Always Take Incoming**. The mark MUST be kept for this repository on this computer only, and never in a commit. A marked file MUST have a sign in the list, and the same menu MUST remove the mark.
> **Acceptance:** after **Always Take Incoming** on a file row, the row has the sign and the screen reader hears *always
> takes incoming*, `git status` is as before, and the mark is one line in `<git common dir>/info/gongjubao-take-incoming`.
> The row's menu then has **Stop Always Taking Incoming** in the same place, which takes the line out. A marked folder
> and a pattern `*.lock` give the sign to each file that they cover.
> **Tests:** `UT-CMT-110`, `IT-CMT-110`, `E2E-CMT-110`

> **REQ-SYN-043 (MUST)** — A marked file takes the incoming version when git cannot combine the changes
> **Requirement:** When an update, pull, merge or rebase, also one that the user starts, brings a change to a marked file, and changes of the user that are not committed conflict with it, the extension MUST take the incoming version of that file without a question. When git can combine both changes, the extension MUST keep both. A conflict between commits MUST stay a normal conflict.
> **Acceptance:** with an upstream change to the same line, Update Project in each method, Pull, Merge and Rebase leave a
> marked file with the upstream version, nothing unmerged, and no stash entry. With changes to different lines the file
> has both, and no copy is made. A file without the mark in the same update stays a conflict, and the stash entry stays.
> A rewrite of the user's own commits and Smart Checkout take nothing.
> A rebase that stops on two commits stops as before, also in a marked file; after Abort the local change is back.
> **Tests:** `IT-SYN-046`

> **REQ-SYN-044 (MUST)** — A copy of each local version that gives way
> **Requirement:** Before it drops a local version, the extension MUST keep a copy of it. The message at the end MUST name each such file and MUST offer the copy.
> **Acceptance:** after the take, one ref under `refs/gongjubao/backup/` gives back the local version, the staged one and
> an untracked one too. The message names each file, and **Show Your Version** opens the local version beside the new one.
> When the ref cannot be made, no file changes: the conflict and the stash entry stay.
> **Tests:** `IT-SYN-046`, `UT-CMT-110`

### 29.43 The stash entries are not in the Log

> **REQ-LOG-141 (MUST)** — The Log does not show the stash entries
> **Requirement:** When the Stashes tab (REQ-SHV-009) is available, the Log MUST NOT show the stash entries.
> **Acceptance:** with a stash that has an index commit and an unversioned files commit, the Log shows the rows it showed
> before the stash, and a text filter for the stash's message finds nothing. A stash commit that a branch or tag also
> reaches is a row. History's *All Branches* scope (REQ-HIS-003) is not changed. The walk costs no extra git process.
> **Tests:** `UT-LOG-141`, `IT-LOG-141`

### 29.44 A confirmation inside its view

> **REQ-NTF-021 (MUST)** — A confirmation inside the view where the action started
> **Requirement:** When an action of this list starts in the Changes view and the tab with its rows shows, the confirmation MUST
> cover the rows of that view:
> - The tab Changes:
>   - Rollback.
>   - Delete of unversioned files.
>   - Stage of files with conflict markers.
>   - Accept Yours, Accept Theirs, Keep Modified and Keep Deleted, over a file that changed after the conflict.
>   - Abort and Skip of the operation row.
>   - Each question before a commit.
> - The tab Stashes: Drop Stash, Clear All Stashes, and Apply Selected Files over partly staged files.
>
> The same applies to an action of this list that starts in the Branches view or the Worktrees view while that view shows. A
> start from the title bar of the view, a key or the Command Palette is a start in the view:
> - The Branches view:
>   - Checkout of a remote branch whose local branch is at another commit.
>   - Checkout of a branch that a worktree has, and of a tag or a revision.
>   - Checkout over local changes, with the second question of Force Checkout.
>   - New Branch over a branch that exists.
>   - Delete of branches, of remote branches, and of a tag on a remote. Delete Merged and Gone Branches.
>   - A push that replaces a tag. Remove Remote. Prune of remote-tracking branches.
>   - The warning that the repositories are on different branches.
>   - Rebase of commits on a protected branch, and Rebase over local changes.
>   - Force Push. Pull over local changes, with the second question of Force Pull.
> - The Worktrees view: Delete Worktree and Prune Worktrees, with the messages that they refuse.
>
> The same applies to an action of this list that starts in the Log or in the History view while that view shows. A key that acts
> on the selected commit is a start in the Log:
> - The Log:
>   - Undo Commit, Drop Commits, Modify Commit, Reset, Edit Commit Message, the actions that squash commits, and Interactive
>     Rebase, with Stash and Continue and the warning about commits that are pushed.
>   - Restore and Force Push from the message after one of these actions.
>   - Drop Selected Changes. Revert and Apply of the changes to a file.
>   - Add Commits to Remote Branch, and Force Push after a rejected Push All up to Here.
>   - Each action of a branch label or a tag label that asks over the Branches view.
> - The History view: Get Version, and Revert and Apply of the changes to a file.
>
> A question of these pages in the editor covers its page:
> - The rebase editor: the cancel of a Reword, and the discard of a changed plan with **Escape**. When the user closes the tab, the
>   question is the modal dialog, because there is no page.
> - The page of a branch switch: the replacement of local changes.
> - The pages of a worktree: Make Sparse, Remove This Worktree, and Clone of a submodule whose address only the commit names.
> - The merge view: the exit with work that is not saved (**Cancel**, **Escape**, or another file for the view), a text with conflict
>   markers, a file that was edited after git wrote the conflict, and Switch to VS Code's Merge Editor. When the user closes the
>   tab, the question is the modal dialog. When the edited file is not the file in the view, the question is also the modal dialog.
> - The side-by-side comparison: another file for the tab while it has unsaved edits.
> - The save of the merge view or of the comparison, when the editor of the file has other unsaved text.
>
> Another requirement can name a modal dialog for one of these actions. Then this requirement gives its form.
>
> The tabs of the view MUST stay in sight, unless the view is very low. In each other case the confirmation MUST be the
> modal dialog of VS Code. Such cases are:
> - A hidden view, or the other tab.
> - An action from the Explorer menu or the editor menu.
> - Abort and Skip from the status bar.
> - The Resolve Conflicts list.
> - Questions about VS Code's own editors: Switch to GongJuBao's Merge View, and Revert This Hunk.
> - The question after an external merge tool.
>
> A commit can start from the title bar of the view, a key, the Command Palette, or the Commit button of the Message view. Its
> questions cover the Changes view in each of these cases, while the tab Changes shows.
>
> When the window has more than one repository, the question of an action on commits MUST name the repository. When it is about
> several, it MUST name each of them.
> For each action other than Rollback, the two forms MUST have the same words and the same result. A sentence that is too
> long for a title becomes a title and a text over the view. A list of more than 500 names shows the first 500, and the
> text MUST then give the full number and tell that the action is for all of them. No other confirmation covers a view.
> When something that such a question is about changes while it is open, the action MUST NOT run. A message MUST tell this.
> This applies to the files with their content, the index, HEAD, the operation in progress and the commit message. When a
> commit amends, it applies also to a push of the amended commit. For a question about branches, remotes or worktrees it applies to:
> - The commit of the branch or the tag, and the upstream of the branch.
> - HEAD and the operation in progress.
> - The URL of the remote.
> - For a worktree, also its changes, its ignored files and its lock.
>
> For a question about commits it applies to:
> - HEAD, its branch and the operation in progress.
> - The upstream, and the commits of the branch that it has. A fetch that brings other commits does not stop the action.
> - For Reset Hard, also each change of a tracked file, and what is on disk at a path that the commit writes over. Another
>   untracked file does not stop it. For Pull over local changes, also the files in the way.
> - For a rebase that the user edits first, the editor counts as a question.
> - For Force Push, the commit of the branch, the last known commit of the remote branch, and the URL of the remote. A first known
>   commit of the remote branch is also a change.
> - For Add Commits to Remote Branch, the last known commit of the remote branch.
> - For a rebase, also the branch that the user selected, and each branch that the edited plan moves.
>
> For a question of the merge view or the comparison it applies to:
> - The text and the decisions in the merge view.
> - For a save, the unsaved text of the editor, the file on disk, and the conflict in the index.
>
> When git cannot read the commits that a Force Push drops, the push MUST NOT start. When the commit of the remote branch is
> not known, the question MUST tell this.
>
> With review mode on, a change of HEAD, a reference, the index or the operation in progress does not stop the action when the
> review page named it and the user then pressed **Continue**. A change that the page did not name, or that comes after the last
> **Continue**, MUST stop the action. These changes MUST stop it also when the page named them:
> - A change of a file on disk.
> - A move of a branch or a tag that the action deletes, or of a branch that New Branch moves, or of HEAD in a worktree that it deletes. The action
>   keeps a copy of the commits, and this copy is from before the page.
> - A move of the start point, when New Branch replaces a branch that is already there.
> - For Force Push, a rewrite of commits, Reset, a rebase with an edited plan, and a rebase in several repositories: each of these
>   changes. The action uses commits from before the page.
>
> The action MUST NOT do a later step after this, also not
> in another repository. A delete of several branches in one repository is the exception, because each branch has a check of its own:
> a branch that changed stays, a message names it, and the action deletes the others.
> The question of Rollback MUST name the object, state the number of files and each consequence, and list the files with their status.
> The text and the list MUST agree with the selected choice. The check box MUST count each file that it deletes. When the action
> writes over something else on disk, the text MUST name it, and MUST NOT say that it stays. When the space is small, the list MUST go away before the
> question and the buttons. A long title MUST then show less of itself, so that the first line of the text and each button stay in view.
> When the page has no room for these, the modal dialog MUST ask.
> The keyboard MUST operate the question fully:
> - The question takes the keyboard focus when it opens. The focus is on **Cancel**, with a visible ring. If the primary
>   button loses nothing, the focus is on that button. A message without an action has one button, which has the focus.
> - **Tab** and **Shift+Tab** go through the controls and stay in the question. The choices are one stop. A list that
>   scrolls is a stop, and the arrow keys scroll it.
> - **Cancel** is the first button in every question.
> - **Left** and **Right** go between the buttons. **Up** and **Down** go between the choices, the check box and the
>   buttons.
> - **Space** changes the check box. **Enter** presses the button that has the focus, and does nothing on a choice or a
>   check box.
> - **Escape** is Cancel.
> - When the question closes, the focus goes back to the page.
>
> An accidental click, for example the second click of a double-click, MUST press nothing. A mouse press on a button, a
> choice or the check box MUST count only if one of these conditions is true when the press starts:
> - 500 ms passed after the question opened.
> - The mouse is, or was, 8 px or more from the first position that the page saw after the question opened. This is the straight
>   distance, not the sum of small movements.
>
> For touch and pen, only the time counts. For the keyboard and a screen reader, the action's button MUST do nothing in
> the first 500 ms, also when the mouse moved. The same applies to each other button that acts. A key that is held down MUST NOT
> press a button that acts. **Cancel** and **Escape** work at once.
> The dimmed sign behind the question MUST be a warning when the action can lose work. Another question or a message has a
> sign in the information colour.
> While the question is open, the page behind it MUST NOT react to the pointer or the keyboard. **Ctrl+F** and **Ctrl+H** (Cmd+F
> and Cmd+Option+F on macOS) MUST do nothing and leave the focus in the question, also when a text editor is open. This MUST NOT
> depend on the keyboard layout. A screen reader MUST
> read the question as an alert dialog, with its title and its text.
> The action MUST NOT run without the answer to the open question. When the view hides, closes or loads again, or shows
> its other tab, the answer is Cancel. When a second Rollback starts in the view, the first question MUST stay open and the second Rollback
> MUST change nothing. When HEAD, the index or the
> disk changed for a file of the answer while the question was open, Rollback MUST NOT run, and a message MUST tell this.
> The same applies to each thing on disk that the action writes over, and to each file in a folder that it replaces.
> This check MUST work for a selection of any size, and MUST pair renames and copies as the view does.
> An untracked file that stays is not a file of the answer. When nothing can be rolled back, a message MUST tell this in
> place of the question.
> The page that shows the question can also answer it. The content security policy of the page, and that it draws names as
> text only, are the protection.
> **Acceptance:** Rollback on a folder with four changed files asks *Roll back src/auth?* over the Changes page and lists
> the four files. **Enter** then changes nothing. **Right** and **Enter** roll the files back. A double-click on the row's icon leaves the question open. With the view hidden, the
> same command asks in the modal dialog. Drop Stash on a stash asks over the Stashes page. When the tab Changes opens, the question
> goes away and the stash stays.
> **Tests:** `UT-NTF-021`, `IT-NTF-021`, `IT-NTF-022`, `IT-NTF-023`, `IT-NTF-024`, `IT-NTF-025`, `E2E-NTF-021`, `E2E-NTF-022`, `E2E-NTF-023`, `E2E-NTF-024`, `E2E-NTF-025`

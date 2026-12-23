# Changelog

All notable changes to this extension are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[semantic versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.2] - 2026-12-23

- The commit message is saved completely again when you type while a save is still writing. Before, VS Code could then
  refuse each later save with *The content of the file is newer*, and the file kept only the first part of the message.
  The same refusal could follow when you opened the message after a window reload with unsaved text.
- Force Pull never puts the changes that it discarded back into your files. Before, it could do so when its interactive
  rebase stopped at an `edit` step and you selected Continue or Abort. Each message of a Force Pull that stops, fails or
  is cancelled now names the stash that holds these changes, and **Copy Restore Command** gives the command that
  restores them.
- After a pull or an update that stops in a merge or a squash, the message about your stashed changes also says to move
  a file away first when a file of the stash exists again.
- A changed line longer than 10 000 characters, such as a minified file, is no longer compared within itself: the
  comparison and the merge view mark it as one changed line and say so in the status line. Before, the comparison
  froze on such a line, which could also stop VS Code.
- The Changes view no longer jumps to the selected row when you close or open a folder, or when the list refreshes:
  the folder stays where it is on screen. The same holds for Stashes, Branches, Worktrees and Compare.
- Branches and Worktrees no longer show an older list when two refreshes run at the same time, for example a new branch
  that is missing until the next refresh.
- Ships together with **GongJuBao Companion 1.2.2**, unchanged.

## [1.2.1] - 2026-12-22

- The comparison marks the current change, the one that Alt+Up, Alt+Down, Space and Ctrl+Space act on: a frame round it
  in both columns in the theme's focus colour, the band between them outlined, and its line numbers bold. In the
  read-only column a tag on the frame says whether the change is staged and what Space does, and the toolbar says
  *Change 2 of 3 · Not staged*. Without the focus the marker is at half strength.
- Ships together with **GongJuBao Companion 1.2.2**, unchanged.

## [1.2.0] - 2026-12-21

- The Changes view reacts at once: Stage, Unstage, Stage All, Stash, Rollback and Delete move the rows as soon as you
  answer, while git still works. When git refuses, or you cancel, the rows go back. Commit, Stash, Rollback and Delete
  wait until git is done, and show a progress with Cancel when that takes a moment. After such an action only the
  repository concerned is read again, not the whole workspace.
- One list of all changes: in a comparison opened from the Changes view, Alt+Down at the last change opens the next file
  of the list at its first change, and Alt+Up at the first change opens the file before. Space in the read-only column
  stages the whole change and goes on to the next change that is not staged, also in the next file; on a staged change
  it unstages it. Ctrl+Space stages one line (before, Space did). The order and the filter are those of the Changes
  view, and the selected row follows the file that is shown. Conflicts, binary files and submodules are skipped and
  named; at the end of the list the view says so.
- The Changes view has two tabs, **Changes** and **Stashes**. A stash opens to its files, and a click compares the
  stashed file with your local one. **Apply Selected Files** merges only the selected files of a stash; conflicts show
  as usual, and the stash stays. The Log no longer shows stash entries.
- The Changes view has a file filter: the funnel icon in its title bar, or Ctrl+F (Cmd+F on macOS) in the view. Type a
  pattern such as `*.groovy` or `src/**`, or a part of the path. Stage All, the actions of a section or folder and
  Stash All, then named **Stash All (Filtered)**, take the files that show; Commit takes all that is staged, and the
  view says how many staged files are hidden.
- **Always Take Incoming** in the menu of a file or folder in the Changes view, and **by Pattern…**. When an update, pull,
  merge or rebase conflicts with your uncommitted changes to such a file, the incoming version is taken without a
  question. A copy of yours is kept for 30 days, and the message at the end opens it. The mark stays on this computer.
- **Open This Commit in New Window** makes a worktree of the commit beside your repository and opens it in a new
  window, with the submodules you use at the state of that commit. **Delete Worktree** removes it again.
- Ctrl+click opens a web link in the text of the diff and merge views.
- The pointer on **+N** in the Log shows every branch and tag of the commit, one whole name on each line.
- The keys of the Changes, Log, History and Branches views also work while the focus is inside the view.
- Ctrl+K (Cmd+K on macOS) no longer commits in the Changes view. The key begins the chords of VS Code. The Commit button
  and the command stay.
- Pull, update and checkout no longer put stashed changes into a merge or rebase that you have open; they keep them in
  their stash and say where. A refused or failed stash apply says why, and claims a conflict only when there is one.
- Fixed: the search index of the Log could count as built after its storage folder was deleted.
- Ships together with **GongJuBao Companion 1.2.2**, unchanged.

## [1.0.5] - 2026-12-13

- Documentation only, no change to the extension. The README and the extension's description name review mode
  first: the review page shows the exact git command of each action before it runs, which helps you learn git if you
  want it. The README screenshots show the current version.
- Ships together with **GongJuBao Companion 1.2.2**, unchanged.

## [1.0.4] - 2026-12-13

- The Changes view shows each repository with changes as a root row: its name in the repository's colour, its branch,
  `↓` behind and `↑` ahead, and the number of changes. A colour bar runs down the root's rows, and the root stays at
  the top of the list while you scroll through them. The `…` menu switches between **Show Repositories First** and
  **Show Sections First** (the default), saved as `gongjubao.changes.layout`; `gongjubao.changes.groupByRepository`
  is removed. A file row no longer shows its repository's name. The Repositories view, the Log's Repository column
  and the repository rows of Branches and Worktrees show a repository's name in the same colour.
- **Compare with Worktree…**, next to Compare with Branch or Tag…, compares a file with its copy in another
  worktree of the repository, as it is on disk, uncommitted changes included. On a folder or the repository it
  lists, in the Compare view, the files that are added, deleted or changed between the two worktrees.
- **Push** on a branch in the Log, or on a local branch in the Branches view, pushes that branch, not the one checked
  out. A force push still uses `--force-with-lease`.
- The compact graph in the Log draws at most 5 columns. Further lines and arrows of a row share one grey line in
  column 5, with up to three stacked arrowheads. Point at it to see how many links it holds; click its arrows to
  choose the commit to go to from a list. With more than one repository, the column menu can hide the Repository
  column.
- Ships together with **GongJuBao Companion 1.2.2**, unchanged.

## [1.0.3] - 2026-12-11

- The GongJuBao icon has a transparent ground and a gold outline round the bag, so it stands out on dark and light
  themes alike.
- In a remote window (WSL, SSH, a Dev Container) without the GongJuBao Companion, the notice's **Install**
  installs the companion from the Marketplace, on this computer, and the comparison views are coloured
  without a reload. **Show in Marketplace** opens the companion's page in the Extensions view. An editor
  whose extension gallery does not have the companion opens the GitHub release page instead.
- With more than one repository, the Log's Repository column shows a repository's name once for each run of its
  commits, with one unbroken bar in the colour the Repositories view uses. While you scroll through a long run, its
  name stays at the top of the list.
- Ships together with **GongJuBao Companion 1.2.2**, which now has its own icon (a laptop that carries the GongJuBao
  bag); its README names the Marketplace first. No code change in the companion.

## [1.0.2] - 2026-12-10

- The Marketplace and the Extensions view show the GongJuBao bag icon, the same as the README.
- The diff views draw each change as one continuous block with rounded corners, in VS Code's diff colours. The
  changed characters inside a line show as one rounded shape.
- Brackets in the diff views take their pair colours as in VS Code's editor, and follow the
  `editor.bracketPairColorization` settings.
- Text on a highlight keeps a contrast of at least 3:1 to the highlight colour.
- Ships together with **GongJuBao Companion 1.2.1**, unchanged.

## [1.0.1] - 2026-12-08

- The Marketplace publisher changed, so the extension ID is now `wireless-cable.gongjubao` (was
  `gongjubao.gongjubao`): uninstall 1.0.0 before you install this version. Settings and key bindings stay.
- Ships together with **GongJuBao Companion 1.2.1**, now `wireless-cable.gongjubao-companion`; nothing else changed.

## [1.0.0] - 2026-12-08

The first public release. GongJuBao is a complete Git workspace for VS Code. It needs VS Code 1.145.3 or later
and git 2.25 or later, and it works beside the built-in Git extension.

### Added

- **Repositories and the git engine.** Finds every working tree in the workspace, nested ones and the one that
  contains a workspace folder included, and keeps one state per repository that refreshes when files change. All
  repositories share one tree of paths: a file in a nested repository shows at its own path with a badge for its
  repository. Every git process runs through one executor with a fixed, safe environment; a status refresh that
  stalls stops after 30 s and says so.
- **The Log.** A commit graph with real lanes, ref chips, filters (branch, user, date, path, text), a details pane
  with the changed files, signatures and the branches that contain a commit. The last page shows at once when the
  Log opens again, and refreshes under it.
- **Commit, staging and rollback.** One staging tree over every repository. Stage and unstage files, blocks and
  lines; commit in one repository or several; amend; sign off; message templates and history; rollback of files
  and changes, with what is lost named first.
- **Diff and comparisons.** VS Code's own diff for two-way comparisons, a three-pane comparison of its own,
  comparisons with a branch, a tag or a revision, and taking part of a change from one version to another.
- **File and selection history.** The history of a file, a directory or a block of lines, each revision with its
  diff in place; browse a repository as it was at a commit; write an old version back.
- **Blame.** Annotations in a column in front of each line or in a pane beside the file, coloured by author.
- **Branches, tags, remotes and worktrees.** A branch popup, create, check out, rename, delete (and restore),
  compare, tags, remotes, and linked worktrees, nested repositories and sparse checkouts included.
- **Fetch, pull, push and Update Project.** Over one repository or all of them, side by side, as cancellable
  progress; force push only with a lease. Credentials stay with git's own credential helper.
- **Merge, rebase, cherry-pick and revert**, and **history rewriting**: undo, drop, reset, reword, squash, fixup,
  interactive rebase and splitting a commit. Every rewrite runs behind one guard that says why an action is not
  available, and keeps a recovery point.
- **Conflict resolution.** The conflicted files of a merge, rebase, cherry-pick, revert or stash apply, resolved
  whole or chunk by chunk in a three-column merge page.
- **Stash and patches.** Stash with or without untracked files, apply, pop and drop; create and apply patch files.
- **Editor integration.** Change markers in the gutter, status-bar items, Explorer badges, ignore actions, Git
  submenus, and links that open a file, a commit, a branch or a pull request on its remote host.
- **Review mode.** Shows each git command that changes a repository on a page before it runs, with the exact
  command line, and runs it only on Continue.
- **The Git console.** Every git invocation with its arguments, exit code, duration and output, credentials
  redacted. Every failure gives git's own message and a way to its console entry.
- **Accessibility, theming and localisation.** Keyboard use and screen-reader names on every surface, theme
  colours only (high contrast included), and every message ready for translation.
- **No telemetry.** The extension collects and sends nothing. Its only network request, asking GitHub how it
  verified a signature, is off until you turn it on.

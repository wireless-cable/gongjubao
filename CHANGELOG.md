# Changelog

All notable changes to this extension are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[semantic versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.1] - 2026-12-29

- When git refuses a commit, the message no longer starts with *Committed*. It names the repository that has no commit
  and gives git's reason. When git refuses only some of several repositories, it says for example
  *Committed in 2 of 3 repositories*. When the commit worked and the push after it failed, the message says so.
- **Cancel** now also ends a push, a commit or another command that still waits for its check before git starts. Before,
  a check that hung could not be cancelled, and the next commands of the repository waited behind it.
- After such a Cancel, a rewrite of commits no longer shows a late message, and GongJuBao no longer offers to remove a
  lock file that another program made in that time.
- GongJuBao Settings no longer shows loose backticks around the names of other settings.
- A filter that you change while the Log still loads no longer runs the same git search two times.
- Ships together with **GongJuBao Companion 1.2.2**, unchanged.

## [1.3.0] - 2026-12-28

### New

- Many confirmations now show inside the view or page where you start the action, not in the popup of VS Code. This
  applies to the Changes view and its Stashes tab, Branches, Worktrees, the Log and History. It also applies to the
  rebase editor, the merge view, the comparison, and the pages for a branch switch and a worktree. The question names
  what it acts on and lists what it changes. An action from the Explorer menu, the editor menu, the status bar or a
  hidden view still asks in the popup. So does a view that is too low for the question.
- The keyboard operates such a question completely. Tab and the arrow keys move, Enter presses the button that has the
  focus, and Escape cancels. **Cancel** is the first button, and it has the focus when the action can lose something.
- An accidental second click does not confirm. A mouse click, a touch or a pen press counts only half a second after
  the question opens. A mouse click counts sooner when you moved the mouse first. The button of the action also
  ignores a key for that half second, and a key that you hold down.
- An answer counts only for what you saw. When files, commits or the remote change while the question is open, the
  action does nothing and says so.

### Security

- A repository outside the folders of your workspace is **read-only** until you trust it. The same applies to a
  repository above the folder that you opened. GongJuBao starts no program that it configures and does not change it.
  The row in Repositories says so, and a refused action offers to trust it. For a repository that you added before, a
  message offers the choice.
- A folder whose `.git` leads to another place is read-only until you trust it, unless git shows that the place was
  made for this folder. The question names the place.
- On Windows, git does not run in a repository that you do not trust, also in Restricted Mode, and nothing of it is
  shown. Before, you could read the Log, diffs and blame there. A message and a button let you trust the folder.
- Restricted Mode is stricter. More kinds of programs from a repository's configuration are switched off, and a read
  writes no file. Actions that change files or workspace settings are refused. When GongJuBao cannot switch a program
  off, it refuses the read and says so.
- Before git clones a submodule for a worktree from an address that only the commit names, the page shows the
  address and asks. The page refuses an address when it cannot tell the host for sure.
- A rebase, a pull with rebase and a dry run of review mode are protected against commands from commit messages and
  repository settings. When the comment marker of a repository is not safe, a rebase does not start and says why.
  **Dry Run** now needs git 2.31 or later. It refuses a repository whose objects or references are kept in another
  folder, which git 2.98 allows.
- Comparisons, saves and new worktrees stay inside the repository, also with symbolic links. A comparison shows a
  symbolic link as git does, as the path that it points at.
- Names of files, branches and tags that look like options of git are now always taken as names, also by review mode.
  The review of **Push** lists the commits of the branch that it sends.
- The Log and the histories take each value of a commit, such as its signature and tags, only from git's own field
  for it. The author link opens a new e-mail only for a plain address.
- Hidden characters and characters that change the direction of text show as their code, such as `⟨U+202E⟩`, in the
  comparisons, the merge view, branch names and questions.
- Passwords and tokens in addresses are masked in messages, questions and logs.
- GongJuBao no longer takes git from a relative path, and `git.path` in the settings of a workspace has no effect.
- **Clone** asks for the folder name when the address does not give a plain new one.
- On Windows, a command that you copy is quoted so that PowerShell, cmd and Git Bash read it the same. When a name
  cannot be quoted safely, nothing is copied and a message says why.

### Fixed

- **Rollback** names everything on disk that it writes over. It refuses when it would delete a git repository. Its
  file counts are now right, and **Discard Unstaged Changes Only** says when a staged file loses its staged changes.
- **Delete Worktree** no longer deletes a worktree with a submodule, and your edits in it, when git cannot read its
  state.
- The merge view and the comparison no longer lose typed text: not when you close them or open another file, and not
  when you type while a save or a load runs.
- Accepting a side of a conflict now asks before it deletes a submodule that has work in it.
- **Delete on Remote** refuses when somebody else pushed to the branch after your last fetch. **Checkout Anyway** is
  gone: git refused each such checkout.
- **Force Push** stops when a fetch or another change makes its question out of date. A rebase no longer loses a commit
  that arrived on another branch while the rebase editor was open.
- **Continue** of a cherry-pick or revert of several commits no longer leaves one out without a message.
  **Continue** also waits when another program holds git's lock for a moment during a merge, cherry-pick or revert.
- Staging in the comparison stores a file as `git add` does, with filters, encodings, line ends and symbolic links.
  When GongJuBao cannot handle a part of a file safely, a message says why.
- **Get Version** no longer deletes your file when the revision does not have it.
- A closed and reopened interactive rebase now shows your changed plan.
- **Apply Patch** previews each file that git will write. Patches with text that is not UTF-8 keep their bytes.
- The Log and the histories are more accurate. **Show All Affected Files** lists each file. History shows the diff of
  the file that you selected. A Regex filter finds the same commits with and without the search index.
- Very large or unusual repository content, such as very long lines or a commit with very many parents, no longer
  freezes or stops VS Code.
- When you cancel a push after git sent the commits, GongJuBao asks the remote. It then says that the push is done, or
  that the remote can already have the commits.
- A name with unusual characters no longer changes the text of a question. A name with a line break is not added to
  an ignore list or to the hidden list, and a message says so.
- On Windows, a repository is listed once and is found however its path is spelled.
- The Changes view shows git's message when git refuses a repository, instead of showing no changes.
- With git 2.98, **Initialize Repository** and **Clone** offer the ref format again. The marked default is now the one
  that your git uses, also with the formats that git 3.0 plans.
- Ships together with **GongJuBao Companion 1.2.2**, unchanged.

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

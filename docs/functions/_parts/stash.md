## Stash and patches

**Requirements:** REQ-SHV-001, REQ-SHV-002, REQ-SHV-003, REQ-SHV-004, REQ-SHV-005, REQ-SHV-006, REQ-SHV-007, REQ-SHV-008, REQ-SHV-009, REQ-SHV-010, REQ-SHV-011, REQ-SHV-020, REQ-SHV-021, REQ-SHV-022, REQ-SHV-023, REQ-CMT-083

**Tests:** IT-SHV-001, IT-SHV-002, IT-SHV-004, IT-SHV-025, IT-SHV-026, IT-SHV-007, IT-SHV-023, IT-SHV-021, UT-SHV-001, UT-SHV-002, UT-SHV-003, UT-SHV-004, UT-SHV-005, UT-SHV-006, UT-SHV-007, UT-SHV-009, IT-SHV-009, E2E-SHV-009, IT-SHV-010, UT-SHV-011, IT-SHV-011, IT-SHV-012, UT-SHV-020, UT-SHV-021, UT-SHV-022, UT-SHV-023, IT-SHV-027, IT-SHV-005, UT-CMT-083, IT-CMT-083

Stashes are Git's own; the reference implementation's shelf (an IDE-private store) is deliberately not reproduced. The one thing a shelf adds, setting aside a subset of changes, is covered by patch files that `git apply` understands. Everything here is driven from the Command Palette and runs as a chain of quick picks and input boxes, not a single dialog. Commands need a repository; with several open, the one named by the caller is used, otherwise you are asked to pick (never silently the first).

### Stash changes

| Command | What it does |
|---|---|
| **Stash Changes…** | Asks for a message (placeholder shows the auto message), then a multi-select pick (checkboxes) of two options, **Keep index** and **Include untracked files**, both off to begin with. It runs `git stash push [--keep-index] [--include-untracked] [-m message]`; with both off that is a plain `git stash push`. Escape at either step cancels (confirming the pick with nothing ticked does not). Also in the Explorer right-click Git submenu. |
| **Stash…** (a Changes row: the inline icon on an unstaged file, folder or section row (REQ-CMT-081), and the context menu of any row but a conflicted one) | REQ-CMT-083: stashes that row's files, one stash per repository: a file row the file, a folder row the changes under it, a section row its files. Asks for a message (*Stash message (leave empty for the default)*; empty takes the auto message, `<branch>: stashed at YYYY-MM-DD HH:MM` in local time, which the placeholder shows; Escape cancels) and runs `git stash push [--include-untracked] -m <message> --:(literal)<path>…`; `--include-untracked` is added when the row holds an untracked file, which git would otherwise refuse, and each path is `:(literal)` because `stash push` runs without literal pathspecs (below), so `star*.txt` is that file only. Says *Stashed README.md as stash@{0}.* or *Stashed 3 files from src as stash@{0}.* |
| **Stash All…** (the Changes title bar; also the Command Palette) | REQ-CMT-083: stashes every repository with changes. Asks for a message, then **Tracked files only** or **Include untracked files** (`--include-untracked`, named in the pick), and runs `git stash push [--include-untracked] -m <message>` in each (tracked only skips a repository whose changes are all untracked). Says *Stashed the changes of 2 repositories, each as stash@{0}: app, lib.*, with one repository *Stashed the changes of app as stash@{0}.*, or *There are no changes to stash.* While the file filter or Filter by Conflicted File is on, the command has the name **Stash All (Filtered)…** (`gongjubao.stashAllFiltered`), also in its question. It stashes the shown files as a row's **Stash…** does (REQ-CMT-106). |
| **Stash Silently** | No prompt. Message is generated: `<branch>: stashed at YYYY-MM-DD HH:MM` (UTC), or `Stashed at …` on a detached HEAD. Plain `git stash push -m …`: untracked files stay where they are. |

- Untracked files are stashed only when **Include untracked files** is ticked, as `git stash` itself does; they then leave the working tree and come back on pop. (Until 2026-10-08 every stash included them, and under the literal pathspecs below they were stashed but also left on disk, so the pop failed with "could not restore untracked files from stash".)
- `git stash push` is the one stash command that runs with `GIT_LITERAL_PATHSPECS=0`, set by `pathspecEnvFor` in the executor. Git removes what it stashed through a `:/` pathspec, which literal mode reads as a file named `:/`. Apply, pop and branch work the same either way, and every other git command keeps literal pathspecs (see the executor table in *Repositories and the Git engine*). This covers every stash the extension makes, including the automatic stash before a smart checkout (branches) and before a history rewrite (rewrite).
- An empty message omits `-m`, so git writes its own.
- A failed stash shows the warning "Could not stash: ..." with git's last error line. On success the repository is rescanned.

```mermaid
flowchart TD
  A["Stash Changes"] --> B["Input box: message"]
  B -->|"Escape"| Z["Nothing stashed"]
  B --> C["Multi-select: Keep index, Include untracked files"]
  C -->|"Escape"| Z
  C --> D["git stash push, with the ticked flags and -m"]
  D --> E["Runs with GIT_LITERAL_PATHSPECS=0"]
  E -->|"fails"| F["Warning: Could not stash"]
  E -->|"succeeds"| G["Rescan"]
```

### Show Git Stash and unstash

**Show Git Stash** (palette, also in the Explorer Git submenu) lists stashes as a quick pick: first message line, `stash@{n}`, branch (or "detached HEAD") and date. With no stashes it says "There are no stashes." Picking one opens the **Unstash Changes** pick, titled *Unstash Changes — stash@{n}*. With more than one repository open the title names the one acted on: *Unstash Changes in &lt;repository&gt; — stash@{n}*, with the repository's label (IT-SHV-004):

| Choice | Effect |
|---|---|
| Apply Stash | `git stash apply`, stash stays |
| Pop Stash | `git stash pop`, stash dropped on success |
| Branch | Asks for a branch name, runs `git stash branch`; git applies and drops the stash itself, so Pop is not offered |
| Show Diff | Opens the stash's own change as a diff document: the stash against the commit it was made on |
| Compare with Local | Opens the stash against the working tree as a diff document |
| Drop | Confirmation, then `git stash drop` |
| Clear | Confirmation, then `git stash clear` |

Apply and Pop then ask "Working tree only" or "Reinstate index" (`--index`). Note the pair: `--keep-index` belongs to stash creation and is about what stays behind; `--index` belongs to apply/pop and is about what comes back.

**Safety**
- Drop and Clear ask over the Stashes tab while it shows, else in a modal, with the same words (REQ-NTF-021). Drop has the words the action is labelled with (the reference implementation says Remove): "Drop Stash <commit>?" (by its commit: the position it was picked at is somebody else's once anything else stashes), the detail `"<subject>". Its changes are kept nowhere else.`, button **Drop Stash**; the same question as Drop Stash on a message that kept an entry. Clear is a modal in the same shape: "Clear All Stashes?", the detail "<count> stashes. This cannot be undone." ("1 stash" for one), button **Clear All Stashes**; declined, nothing is cleared. A failed drop says "Could not drop the stash <commit>: …".
- Drop, Pop and Branch act on the picked stash's position as it is when they run, found again by its commit, so a stash made after the list was shown is never dropped or popped in its place; if the picked stash is gone, nothing is done and that is said. Clear does nothing, and says so, if the list changed after the count was shown.
- If an apply or pop conflicts, git leaves the stash in the list; the extension checks it is still there and shows a warning that the stash was kept. If git refuses the apply or pop, no conflict is claimed: the warning is "Could not apply the stash <commit>: <git's reason>. The stash was kept.", and for local changes in the way git's reason names the files. If only untracked files of the stash are in the way, the warning is the one Smart Pull gives ("Restored your changes, except the untracked files …"), with **Show Stash** and **Drop Stash**. If the stash is gone, the warning is the generic "Could not apply ...".

**Show Diff** compares the stash with the commit it was taken on (`git diff stash@{n}^ stash@{n}`); **Compare with Local** compares the stash with the working tree (`git diff stash@{n}`). Both go through `stashDiffArgs`. Until (decision 10) one *View* entry did one of the two, chosen by the setting `gongjubao.stash.diffBase`. (Until 2026-10-08 `local` ran `git stash show --patch`, which is the parent diff again.)

```mermaid
flowchart TD
  A["Show Git Stash"] --> B{"Any stashes?"}
  B -->|"no"| C["Info: There are no stashes"]
  B -->|"yes"| D["Pick a stash"]
  D --> E["Unstash Changes pick"]
  E -->|"Apply or Pop"| F["Working tree only or Reinstate index"]
  F --> G["git stash apply or pop"]
  G -->|"conflict"| H{"Stash still in list?"}
  G -->|"refused"| M["Warning: git's reason, stash kept"]
  H -->|"yes"| I["Warning: stash kept"]
  H -->|"no"| J["Warning: could not apply"]
  E -->|"Branch"| K["Name, git stash branch"]
  E -->|"Show Diff or Compare with Local"| L["Diff document"]
  E -->|"Drop or Clear"| M["Modal confirm, then git stash drop or clear"]
```

### The Stashes tab

The Changes view has two tabs, **Changes** and **Stashes**, each with its count (REQ-SHV-009). Left, Right, Home and End go from tab to tab, and Down goes to the rows. The title bar icons and the keys follow the open tab: on Stashes, **Stash All** (**Stash All (Filtered)** while a filter is on) and **Refresh**, and no file filter. A command without a row acts on the selection of the open tab only. A conflict from an apply opens the Changes tab.

Each stash shows its message, its branch and its age, the newest first. With more than one repository open, each repository with stashes is a root in its colour. A click or Enter on a stash opens it to its files. The mark *staged* shows a file that the index of the stash had changed, and *unversioned* a file that git did not track. The view runs `git stash list` again only when the stash log changed, and reads the files of a stash only when you open it. When git cannot read them, the row *Could not read the files of the stash* says why. Open the stash again to try again.

| On | Action | Effect |
|---|---|---|
| A stash | **Apply Stash**, **Pop Stash**, **Drop Stash…** (icons and menu) | As in **Unstash Changes**. The question about the index shows only when the stash has staged files |
| A stash | **New Branch from Stash…**, **Show Diff**, **Compare with Local**, **Copy Revision Number**, **Clear All Stashes…** (menu) | As in **Unstash Changes**; Copy Revision Number copies the commit of the stash |
| A file | Click, Enter, **Compare with Local** | The stashed version, read-only, at the left; the local file, editable, at the right (REQ-SHV-010). A missing side is empty |
| A file | **Show Diff** (Ctrl+D, Cmd+D on macOS; on a stash, its **Show Diff**) | What the stash did to the file |
| A file | **Show Stashed Version** | The stashed file, read-only |
| Selected files | **Apply Selected Files**, **Apply File** for one (the bar, the icon, the menu) | See below |

**Apply Selected Files** (REQ-SHV-011) merges the selected files of one stash into your files and leaves the stash in the list. It works as follows:

1. It makes a temporary stash commit that holds only the selected files. No ref points to it.
2. It puts the selected files, as they are on disk, in a temporary index.
3. It runs `git stash apply` with that index and without recorded resolutions (`rerere`). Git merges the files and cannot change a file that the temporary index does not hold.
4. After a conflict, it copies the conflict entries to your index, so the file is in the Conflicts section. A file that the stash adds is added to your index, as `git stash apply` does. The index entries of other files do not change. A changed file that git was told not to look at (`skip-worktree`, `assume-unchanged`) loses that mark, so the change shows.

**Safety**
- A local change in a selected file is the *ours* side of the merge. An unversioned local file is too, so it conflicts and is not replaced.
- When a selected file has staged and unstaged changes, or is staged as deleted and still on disk, a question comes first, because a conflict takes the place of the staged version in the index.
- The apply does not start, and a message names the path, when a selected file has an unresolved conflict, is a submodule, or has a folder, a file or a link in its way.
- A file marked **Always Take Incoming** conflicts as any other file: the mark is for an update, pull, merge or rebase only.
- When git stops or fails after it changed files, the message names these files. When git cannot write your index, the message says so.
- When a file cannot hold both versions, git writes the stashed version to `<file>~Stashed changes`. An ignored file with that name is overwritten.

### Create patch

**Create Patch…** and **Create Patch to Clipboard** (palette, and the Git operations popup) patch the working tree's changes.

**Save Patch…** is the commit's action in the Log's commit menu and in a file's History menu. *Normal* writes `git format-patch -1 --stdout --binary <hash>`, so `git am <file>` on a checkout of the parent recreates the commit with its author and message. *Reverse* writes `git diff -R` of the commit, for `git apply`. A commit's change is against its first parent, or the empty tree for a root commit (Create Patch from a commit too); before 2026-11-02 a root gave "There is nothing to put in a patch.". From a file's History the patch holds that file's change only (`-- <path>`). Before 2026-10-12 the History's Create Patch read the Changes view's selection instead. The save dialog proposes `<short hash>-<subject slug>.patch` in the repository root. The success message repeats the apply command, quoted for a shell, with a **Copy Command** action.

**Copy Diff** (`gongjubao.copyCommitPatch`, REQ-SHV-023) sits beside it and puts on the clipboard the text *Normal* would save (`git format-patch -1 --stdout --binary <hash>`, with the same scope), without asking anything; the status bar says "Copied the diff of <short hash> (<n> lines); paste it into git am or git apply", however large it is (the second half is what the menu item's tooltip said before the menus became VS Code's own, which have no tooltips). In a file's History both come twice (C): **Copy Diff for This File** and **Save Patch for This File…** cover that file's change (`-- <path>`), **Copy Diff for Whole Commit** and **Save Patch for Whole Commit…** every file of the commit. The Log, which has no single file, offers plain **Copy Diff** and **Save Patch…**, on one selected commit, for the whole commit.

1. Pick "Normal" or "Reverse" (`-R`, applying it undoes the change).
2. The patch is produced by `git diff --binary`. Local changes use `git diff HEAD` (staged and unstaged together). If files are selected in the Changes view, only those are included; otherwise everything. Binary files are always included.
3. Empty result: "There is nothing to put in a patch."
4. Clipboard variant copies and reports "Copied a patch of N files." The file variant opens a Save dialog (`.patch` / `.diff`, default `changes.patch` in the repository root) and reports "Wrote N files to ...".

There is no base-directory option in the code (the spec lists one); see the notes.

```mermaid
flowchart TD
  A["Create Patch or Create Patch to Clipboard"] --> B["Pick Normal or Reverse"]
  B --> C["git diff --binary, optionally one commit or selected files"]
  C --> D{"Empty?"}
  D -->|"yes"| E["Info: nothing to put in a patch"]
  D -->|"no"| F{"Clipboard?"}
  F -->|"yes"| G["Copy and report file count"]
  F -->|"no"| H["Save dialog, write file"]
```

A patch has the bytes of the files: also a file that is not UTF-8 comes back as it was. The clipboard holds text only, so such a patch is not copied, and a message says to save it as a file. No diff program or `textconv` of the configuration changes a patch.

### Apply patch

**Apply Patch…** (file picker, `.patch` / `.diff`) and **Apply Patch from Clipboard**.

1. git reads no patch in the text: warning "That does not look like a patch." and nothing is written.
2. Base-path correction: strip levels `-p1` upward are each tried with `git apply --check`; the first that fits is used. This is automatic, not a per-file editor.
3. Preview: a quick pick with "Apply to N files", "Cancel" and one row for each file. git names the files (`git apply --numstat -z` and `--summary`), from the same text and at the same level as the apply. The row says if the file is new, deleted, renamed, copied, a symbolic link, a submodule, or gets another mode. The placeholder names the level when it is not `-p1`. A patch made with `--no-prefix` for a file at the root is read at `-p0`, and the placeholder says so. A row of a file applies nothing: the list comes again. Nothing is written until you accept.
4. If a level fits, the patch is applied and "Applied N files." is shown.
5. If none fits, each file is checked on its own. Nothing fitting: warning naming the failed files. Some fitting: a modal "Failed to apply patch to file(s): …" with the detail "Abort and Rollback applying patch or Skip this file?" and one button, **Skip** (apply the rest with `--include`, each name taken as itself and not as a pattern). Cancel or Escape is the abort, and writes nothing.
6. After a skip, an info message "Applied N files; skipped M." carries the detail "Other changes from the patch have been applied successfully, would you like to rollback them?" and a **Rollback** button, which reverses exactly the applied files with `git apply -R`. Ignoring the message keeps them.

Because `git apply` is atomic, reaching the partial-apply dialog means nothing has been written yet, which is why the modal asks to abort or skip and offers no rollback; the rollback question comes only after the rest has been applied.

```mermaid
flowchart TD
  A["Apply Patch or from Clipboard"] --> B{"Does git read a patch?"}
  B -->|"no"| C["Warning: does not look like a patch"]
  B -->|"yes"| E["Try strip levels with git apply --check"]
  E --> D["Preview: each file that git will write"]
  D -->|"Cancel"| Z["Nothing written"]
  D -->|"Apply, a level fits"| F["git apply, Applied N files"]
  D -->|"Apply, none fits"| G["Check each file alone"]
  G -->|"none can apply"| H["Warning naming failures"]
  G -->|"some can"| I["Modal: abort or skip"]
  I -->|"Cancel"| Z
  I -->|"Skip"| J["Apply the rest with --include"]
  J --> K["Info: rollback them? with Rollback button"]
  K -->|"Rollback"| L["git apply -R on the applied files"]
```

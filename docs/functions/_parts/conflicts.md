## Conflict resolution

**Requirements:** REQ-CNF-001, REQ-CNF-002, REQ-CNF-003, REQ-CNF-004, REQ-CNF-005, REQ-CNF-010, REQ-CNF-011, REQ-CNF-012, REQ-CNF-013, REQ-CNF-014, REQ-CNF-015, REQ-CNF-016, REQ-CNF-017, REQ-CNF-018, REQ-CNF-019, REQ-CNF-020, REQ-CNF-021, REQ-CNF-030, REQ-CNF-031, REQ-CNF-032, REQ-CNF-033, REQ-CNF-034, REQ-CNF-035, REQ-CNF-036, REQ-CNF-040, REQ-CNF-041, REQ-CNF-042, REQ-CNF-043, REQ-CNF-044, REQ-CNF-047, REQ-CNF-050, REQ-CNF-051, REQ-CNF-053, REQ-CNF-054

**Tests:** UT-CNF-001, IT-CNF-001, UT-CNF-002, UT-CNF-003, UT-CNF-004, UT-CNF-005, UT-CNF-011, UT-CNF-012, UT-CNF-013, UT-CNF-014, UT-CNF-016, UT-CNF-017, IT-CNF-017, UT-CNF-040, IT-CNF-040, E2E-CNF-040, UT-CNF-041, E2E-CNF-041, UT-CNF-042, IT-CNF-042, E2E-CNF-042, UT-CNF-043, IT-CNF-043, E2E-CNF-043, UT-CNF-047, IT-CNF-047, E2E-CNF-047, IT-CNF-019, UT-CNF-020, IT-CNF-020, IT-CNF-003, UT-CNF-021, UT-CNF-030, UT-CNF-031, UT-CNF-032, IT-CNF-032, E2E-CNF-032, UT-CNF-033, UT-CNF-034, IT-CNF-034, UT-CNF-035, IT-CNF-035, UT-CNF-036, IT-CNF-036, IT-CNF-033, UT-CNF-050, IT-CNF-050, IT-CNF-051, IT-CNF-052, E2E-CNF-033, IT-CNF-044, E2E-CNF-044, E2E-CNF-045, IT-CNF-053, IT-CNF-054, E2E-CNF-054

When a merge, rebase, cherry-pick, revert or stash apply stops on conflicts, this area lists the conflicted files, resolves them wholesale or chunk by chunk, and lets you continue the operation. Nothing is treated as resolved until the file is staged: deleting the markers by hand leaves the file in the list.

Four surfaces:

| Surface | Reach it from | For |
|---|---|---|
| Resolve Conflicts row | the first row of the Changes view, while a conflict exists | starting at the first conflicted file the merge view takes, passing over the ones it refuses, then continuing the operation (Save and Stage opens the next file however the merge view was opened) |
| Conflict list | Command Palette **Resolve Conflicts…** (only while a conflict exists) | picking files and taking one side |
| Operation header | the first row of Changes while a merge, rebase, cherry-pick or revert is in progress: *Cherry-picking 9f379f30 · subject*, *Rebasing topic onto main · 1 of 2*, *Merging feature into main*, *Modifying …* or *Dropping …* for a rebase GongJuBao started; Enter opens the operation's actions | **Abort…** (always shown), with the confirmation and kept copies of the status bar's Abort |
| Conflicts section of Changes | the section above Staged while git reports unmerged paths: each row says its type (*both modified*, *deleted by them*) and offers, on hover and in its right-click menu, **Open in Merge View**, **Accept Yours**, **Accept Theirs**, or for a conflict with a deleted side **Keep Modified** and **Keep Deleted**; a click opens the merge view, or the conflict list for a deleted side. Accept and Keep on the last conflicted file leave the operation stopped: the Continue row follows. A file's own box, or **Stage** on it, while its text still has conflict blocks asks first: *README.md still has 2 conflicts. Stage it anyway?* with **Stage Anyway** (staged as it is) or **Open in Merge View** (the merge view; nothing staged); a file whose markers are gone is staged without asking (REQ-CNF-036) | one-gesture resolution on a multi-selection |
| Merge view | Command Palette **Open in Merge View**, the CodeLens above a conflict block, or a click on a conflicted row | conflict-by-conflict resolution, take or deny per side |

### The conflict list

**Resolve Conflicts…** picks the repository that has conflicts (first one found, otherwise the first repository). With none it says "There are no conflicted files." Otherwise it opens a multi-select quick pick:

- Title: "`<Operation>` Merged with Conflicts" (for example "Rebase Merged with Conflicts").
- Placeholder: a sentence specific to the operation, never a generic "there are conflicts".
- One row per conflicted file. A file appears once, not once per index side. The description is the conflict type and the detail lists the available actions with their column titles.

Conflict types, from git's two-letter codes:

| Git code | Shown as | Actions offered | Text merge offered |
|---|---|---|---|
| `UU` (and anything not listed) | both modified | Accept Yours, Accept Theirs | Merge |
| `AA` | both added | Accept Yours, Accept Theirs | no |
| `DU` | deleted by you | Keep Deleted, Keep Modified | no |
| `UD` | deleted by them | Keep Modified, Keep Deleted | no |
| `DD` | both deleted | Keep Deleted, Keep Deleted | no |

Delete/modify and add/add conflicts are never presented as ordinary text conflicts, since there is no common text to merge.

After picking files a second quick pick offers the two sides, labelled with the action and the column title, for example `Accept Yours — Yours (main)`, plus **Merge** when every picked file is a content conflict. A mixed selection falls back to the generic Accept Yours / Accept Theirs labels.

Choosing a side runs, per kind of conflict:

- content, add/add: `git checkout --ours|--theirs -- <paths>` then `git add -- <paths>`, one command pair for the whole selection;
- the side that deleted the file: `git rm -f -- <paths>` (git refuses to check out a side that does not exist).

On failure it shows "Could not resolve: `<last stderr line>`", logs the full command and stops. After success the repositories are rescanned.

Taking a side never loses work silently:

- The files are checked against the index at that moment (`git ls-files -u`), not the list as it was drawn. A file no longer conflicted (resolved and staged since, then perhaps edited again) is left as it is, and a message names it.
- A file that is not what git wrote for the conflict (edited by hand after it) is named in a modal before it is replaced or deleted (**Replace**), and once confirmed saved into git's object store (`git hash-object -w`, held by a ref `refs/gongjubao/backup/<ms>-<n>` so gc keeps it, for 30 days; the GongJuBao log names the blob, the ref and how to restore it). A Cancel writes nothing. What git wrote means: one of the conflict's stages, or for a content conflict git's merge of the stages with conflict markers, compared without the markers' labels and as git stores them (the file through its clean filters, so a CRLF checkout matches).
- A submodule pointer conflict is resolved by staging the chosen side's commit id (`git update-index --cacheinfo 160000,<id>,<path>`); `checkout --theirs` cannot take it and staged ours instead.

**Accept Yours** and **Accept Theirs** do the same on the files selected in the Changes view (the whole selection, not only the clicked row). They appear only on a conflicted file. They are not in the Command Palette.

Choosing **Merge** in the list opens the merge view (below) on the first picked file. The view holds one file, so with several picked only the first opens; run **Resolve Conflicts…** again for the next. (**Merge** used to open nothing at all.)

### Which side is "Yours" and "Theirs"

Every place that names a side names the ref too: `Yours (<ref>)` and `Theirs (<ref>)`. The refs are read from `.git`, not guessed:

| Operation | Yours | Theirs |
|---|---|---|
| merge, cherry-pick, revert | the current branch (`HEAD` if detached) | `MERGE_HEAD`, `CHERRY_PICK_HEAD` or `REVERT_HEAD`, shown as a branch name if one points there, otherwise an 8-character hash |
| rebase | what the rebase is replaying onto (`rebase-merge/onto`) | the branch being rebased (`rebase-merge/head-name`) |

During a rebase git swaps the meaning of `--ours`/`--theirs`, and `HEAD` is detached. The extension states the correct names instead of passing git's labels through. Rebasing `feature` onto `main`: Yours is `main`, Theirs is `feature`. When git has not written the information yet it says "the base branch", "the branch being rebased", "HEAD" or "the incoming change" rather than an empty or `undefined` label.

### What produced the conflict

The sentence above the list is specific to the operation:

| Operation | Wording |
|---|---|
| merge | "Conflicts during merge of commit `<hash>` made by `<author>`", otherwise "Merge conflicts detected. Resolve them before continuing the merge." |
| cherry-pick | "Conflicts during cherry-picking commit `<hash>`" (without the hash: "Conflicts during cherry-picking") |
| revert | "Conflicts during revert of commit `<hash>` made by `<author>`", otherwise "Conflicts during revert" |
| rebase | "Merge conflicts detected. Resolve them before continuing rebase." |
| unstash (Unstash, Apply or Pop, stopped on a conflict) | "Conflicts during unstashing `<stash ref>`", list titled "Unstash Merged with Conflicts" |
| smart pull or smart checkout whose restore conflicted | "Uncommitted changes that were saved before pull (or checkout) have conflicts with files from `<remote>/<branch>` (or `<ref>`)", list titled "Pull (Checkout) Merged with Conflicts" |
| anything else | "Merge conflicts detected. Resolve them before continuing." |

git leaves no marker for a conflicting stash apply, so the unstash, smart pull and smart checkout cases are told apart by what the extension itself ran: when one of those applies stops on a conflict it notes the source and the paths it left conflicted (`noteConflictSource`, `src/git/operations.ts`). The note is used only while every conflicted path is one that apply left, and it is dropped as soon as a refresh finds nothing conflicted; a later conflict on another file, or on the same file after the first was resolved, gets the generic sentence (D10 with B2, before that these cases got the generic sentence). The smart pull and smart checkout warnings now start with the same sentence and still name the stash entry and the `git stash pop <ref>` to run. The merge view's side headings follow the same source, after the side's name (*Yours · Local changes · …*): during a rebase **Already rebased commits** (yours) and **Rebasing `<branch>` from `<base>`** (theirs); after Unstash **Local changes** and **Changes from stash**; after a smart pull's restore **Changes from remote** and **Your uncommitted changes**; after a smart checkout's restore only the stash side is renamed, **Your uncommitted changes**. Any other conflict keeps the headings below.

### The Resolve Conflicts row

While a repository has a conflicted file, the first row of the Changes view, above every section, reads **Resolve Conflicts — N files** with a merge icon in the theme's conflict colour, the label highlighted as an action, and no checkbox; with several repositories, one row per repository with conflicts, its name beside the label. A screen reader hears the label, the repository and what the row does, as a button. Activating it opens the merge view on the first conflicted file in the tree's order, at its first conflict. Only a both-modified (`UU`) or both-added (`AA`) file is a stop: a file deleted on one side or an `AU`/`UA` is left out, and when only such files are left the row says **choose a side** and opens the conflict list, which offers Keep Deleted and Keep Modified. A file the view refuses when it reads it (binary) is passed over with a warning saying why, and the next one opens; when every one left is refused, the conflict list opens on them.

In the merge view, however it was opened (the row, a conflicted file's own row), **Save and Stage** opens the next conflicted file in the same tab, passing over refused files as above. **Save** ends the walk and keeps the tab open on the file; **Cancel**, the last file, or **Open the File** on a file edited since git wrote the conflict end the walk and close the tab. When Save and Stage has staged the last conflict of a merge, rebase, cherry-pick or revert, the operation continues by itself (REQ-CNF-050): **Continue** (below) runs with no click, and a rebase of several commits runs on to the next conflict or the end (REQ-CNF-051). What stops it is Continue's to say, as from the row: unstaged changes, the next conflict, a failure. While git's continue runs and the repositories are rescanned after it, VS Code's status bar shows *Continuing the merge in <repository>…* (or the rebase, cherry-pick or revert), from 300 ms after git started (REQ-CNF-053); a quicker continue shows nothing. It starts only when git does, after any review page, and it has ended before the continue asks about unstaged files or says that it failed. The page names the file it holds in every Save and Cancel, and the view takes one Save at a time: a second click on Save and Stage, arriving while the first is written or after the next file opened, is refused (before, it wrote the first file's text into the next file and staged it). Since the page shows that a Save runs and why a press is refused (REQ-DIF-118, REQ-DIF-119, in *Diff and comparisons*). A command run with a repository root that names no open repository (the row passes its own) does nothing and says so in the GongJuBao log, rather than running in another repository.

With no conflict left and no stray marker line, Save and Save and Stage (also by Ctrl+S) save through the file's document, as the diff's Save does (REQ-CNF-054, REQ-DIF-120): `editor.formatOnSave`, `editor.codeActionsOnSave` and the `files.*` save settings apply, Save and Stage stages the file as saved, and after a Save the merged column shows the saved text (as one edit, unless the user edited since the press; compared with `\n` line ends, so a CRLF file keeps CRLF and the page is not sent its text again). Unsaved text of the file's editor is replaced only after the question of REQ-DIF-120. A merged text that still holds conflict markers is written as it is, with no participants: a formatter can change or break the markers.

When no conflict is left and an operation is in progress, the row becomes that operation's **Continue Rebase**, **Continue Merge**, **Continue Cherry-Pick** or **Continue Revert**, and activating it runs **Continue** (below). A rebase that stops on the next commit's conflict brings back *Resolve Conflicts*; when the operation ends the row is gone. A bisect has no Continue, so no row. Conflicts left by an unstash, which no operation holds, get the Resolve row and no Continue.

### Continue, and Filter by conflicted file

**Continue** (Command Palette, while a conflict exists, or the Continue row above) runs the in-progress operation's continue command only when no conflict remains unstaged: `git rebase --continue`, `git cherry-pick --continue`, `git merge --continue` or `git revert --continue`, with `GIT_EDITOR=:` so git takes the message it prepared without opening an editor (without a terminal one fails, or waits in vi for ever) and its default cleanup still applies (a merge commit's message loses the `# Conflicts:` lines; `commit.cleanup` is honoured). A rebase planned in the rebase editor that stopped (a conflict, an `edit` row) keeps its plan until it ends, so Continue still applies the plan's reworded messages. The plan is tied to that rebase (the inode and times of `rebase-merge/onto`, which git writes once per rebase): after an abort and a new rebase, even one with the same base and plan started before the window refreshed, the old plan is let go. A rebase started elsewhere with a `reword`, `squash`, `fixup -c` or `merge -c` row left (or being carried out), or a planned one with such a row added since with `git rebase --edit-todo`, is not continued (`fixup -C` and `merge -C` take the message as it is and continue): git would ask for that message in an editor this window cannot show, so Continue says which rows and to run `git rebase --continue` in a terminal. A `REBASE_HEAD` that git leaves after a rebase whose last commit conflicted no longer counts as a rebase in progress, so the row goes when the rebase ends. The merge page names its file in its edit messages too, and a late one from the walk's previous file is dropped. This holds from the palette as well as from the row: before Continue did nothing for a merge or a revert, since the in-progress indicator's own actions offer none for them. Otherwise it shows a warning "`<Continue label>` is unavailable: N unresolved file(s)." with a **Resolve Conflicts…** button. With no operation in progress it does nothing.

A rebase is not continued while a tracked file has changes that are not staged: git refuses `rebase --continue` then, with "You must edit all merge conflicts and then mark them as resolved using git add", which names no file, even when every conflict is staged (merge, cherry-pick and revert continue in the same state). Before running it, Continue reads `git status --porcelain=v2 -z --untracked-files=no --ignore-submodules=all` (the tracked files changed in the working tree; `diff --name-only` answered wrongly with `diff.autoRefreshIndex=false` or a late `core.autocrlf`, and wrote the index) and, when it lists anything, runs nothing and says *Continue Rebase was not started: git needs every change staged, and these files have changes that are not: a, b, c, and 2 more. Stage and Continue adds them to the commit; Stash and Continue sets them aside and puts them back afterwards. Nothing was changed.* (three named, the rest counted; one file reads *and d.txt has changes that are not*; a control or bidi character in a name is shown escaped, as `⟨U+202E⟩`). A Continue git refuses that way all the same (a file changed after the check) gets the same message instead of git's line. The message offers three buttons (REQ-CNF-050, D2 B): **Stage and Continue** runs `git add -- <path>…` (literal pathspecs, as every command here) on exactly the named files (they go into the commit being replayed) and Continue again, which checks again first, then says *Staged your changes to d.txt and continued the rebase.*; **Show Changes** focuses the Changes view, where the files are listed, and runs nothing; **Stash and Continue** runs `git stash push --keep-index -m "gongjubao: continue <repository> <time>" --:(literal)<path>…` (the staged resolutions stay staged and go into the commit; the named files are set aside), then Continue. Once the operation has ended it restores only those files' unstaged changes: `git diff --binary <entry>^2 <entry> -- <path>…` (the entry's index to its worktree tree, which differ only in those files) applied to the working tree with `git apply`, then the entry dropped by its commit, and says *Continued the rebase in <repository> and restored your changes to d.txt.* It never pops the entry: the entry's worktree tree is built on the whole index, so a pop replayed the resolutions over the commits the continue made after them (B1: a later commit's undo was undone, a later edit of the resolved line conflicted, a file the commit added came back as an add/add conflict, a deletion came back staged). A deletion comes back unstaged, untracked files and other stash entries are untouched. If Continue stops (the next conflict, a refusal), is declined on its review page or fails, nothing is restored yet and a warning says *Your changes are in the stash <entry>: the rebase stopped before its end. They are restored when the rebase finishes with Continue; if it ends another way, Copy Restore Command gives the command that restores only them.* The entry is remembered, by its commit, for that repository and that rebase (its `orig-head` and `onto`, and the time of its `onto` file, so the same rebase aborted in a terminal and started again is another one), in the workspace's state, so a window reload keeps it, and the Continue that ends the rebase later, the automatic one after the last Save and Stage or one from the row or the palette, restores it the same way and says *Continued the rebase in <repository> and restored your changes to d.txt.* once, naming the files of every entry restored, sorted (*… to a.txt and d.txt.*, an entry that could not be restored is named in its own warning). When two entries hold changes to the same file, the first can be restored and the second then not fit: the message names that file although part of its changes are still in the second entry, which its own warning names. The same memory holds the entry that Stash and Continue made **before** a rebase of the Rebase dialog, Drop Commits, Interactive Rebase or another rewrite that stopped: the Continue that ends that rebase pops all of it with `--index`, so what was staged comes back staged, before the entries made at its stops, and says *Restored your changes to a.txt, c.txt.*; a pop that conflicts keeps the entry and says *Your changes were set aside before Rebase and could not be put back: they are in the stash <entry>.* An **Abort** puts it back in the same way, since HEAD is again at the commit it was made on, and its confirmation does not name it. When HEAD is elsewhere the entry is kept and the warning reads *Aborted the rebase in <repository>, but HEAD is not at the commit your changes were set aside on, so they were not put back: they are still in the stash <entry>. Copy Restore Command gives the command that restores them.* After a Skip that ended the rebase nothing is put back: *The rebase in <repository> ended after a Skip, so your changes set aside before it were not put back: …*. The command is `git -C '<root>' stash apply --index <entry>`. When the rebase ends while another operation is in progress (a bisect, a rebase started since), nothing is restored and each entry is kept and named: the one made before the rebase as *Your changes were set aside before Rebase and could not be put back: …*, one made at a stop as *Continued the rebase in <repository>, but another operation is in progress, so your changes were not restored: they are still in the stash <entry>. Once that operation has ended, Copy Restore Command gives the command that restores only them.* An entry is forgotten only once the stash list was read; when git cannot list it, the entries are kept. An entry no longer in the stash list by then (dropped or popped) is passed over without a word: its commit can still be read, and restoring it would bring back what was thrown away. **Abort** (Show Operation Actions) restores nothing that was set aside at a stop, since the rebase goes back to where it started: its confirmation adds *Your changes in the stash <entry> stay there.*, and afterwards a warning names the entry: *Aborted the rebase in <repository>, so your changes were not restored: they are still in the stash <entry>. Copy Restore Command gives the command that restores only them.*, with **Drop Stash** and **Copy Restore Command** only (no Show Stash: with HEAD back at the start, the list's Pop and Apply conflict on every resolved file). A **Skip** (Show Operation Actions) after which the rebase has ended (the skipped commit was the last, or the commits after it applied cleanly) restores nothing either and names the entry the same way: *The rebase in <repository> ended after a Skip, so your changes were not restored: they are still in the stash <entry>. Copy Restore Command gives the command that restores only them.*, with the same two buttons. A rebase ended any other way (a terminal) restores nothing and says nothing; its entries stay in the stash and are forgotten by the next Stash and Continue in that repository, or once they are no longer in the stash list. If the changes do not fit over the new commits, `git apply` changes nothing, the entry is kept and *Continued the rebase in <repository>, but your changes could not be restored over the new commits: they are still in the stash <entry>. Once the files allow it, Copy Restore Command gives the command that restores only them.* The stop's and the restore's warnings offer **Show Stash** and **Drop Stash** (which asks first, naming the entry), as every message that keeps a stash entry does, and **Copy Restore Command**, which copies the restore the code runs, at the repository's root so it works from any directory (`git -C '<root>' diff --binary --no-color --no-ext-diff --no-textconv --no-renames -U3 --src-prefix=a/ --dst-prefix=b/ '<entry>^2' <entry> | git -C '<root>' apply --whitespace=nowarn`, in single quotes so a root with a backtick, `$(` or `$` is pasted as itself and never run, a `'` in it written `'\''`; on Windows the same with double quotes, cmd's form: no Windows path holds a `"`, and cmd's pipe passes the binary patch byte for byte where Windows PowerShell 5.1 re-encodes it; `-U3`, since `git apply` refuses a patch made under `diff.context=0`) and says *Copied the command that restores the stash <entry>.* in the status bar for five seconds. A command declined on its review page is not reported as a failure. A failure to stage, to stash or to drop the entry offers **Show Git Console**; a stash push that fails after making its entry (git 2.25 and 2.29, a typechange among the paths) names the entry. When the last Save and Stage's Continue ends the operation with no refusal on the way, the status bar says *Continued the rebase in <repository>.* for five seconds; after one of the refusal's ways on, that way's own message says it instead.

**Filter by conflicted file** (Command Palette) toggles the Changes view between showing every change and showing only conflicted files. It says "Showing conflicted files only." or "Showing all changes." in the status bar for three seconds. The filter is applied before the tree is built, so no empty folders are left.

### Conflict markers in an ordinary editor

A file containing git conflict markers gets coloured regions (current, incoming, and base when `diff3`/`zdiff3` style wrote one) and four CodeLens actions above each block: **Accept Yours**, **Accept Theirs**, **Accept Both**, **Open in Merge View** (until 2026-10-27 the built-in's *Accept Current Change*, *Accept Incoming Change*, *Accept Both Changes*; DESIGN.md D1). Accept actions rewrite the block in the editor as an ordinary edit (undoable); they do not stage the file. The command behind them (`gongjubao.resolveChunk`) ignores an action that is not one of the five resolutions; before 2026-10-11 it threw. A lens drawn before the file changed does nothing and says "The file changed after this action was offered. Use the action again." (auditfix3).

VS Code ships its own `merge-conflict` extension with the same lenses. This extension decides from the setting `merge-conflict.codeLens.enabled` alone: when it is `true` (the default) this extension draws no lenses, and only when you turn the built-in's lenses off does it draw its own. Decorations are drawn either way. A block with no closing marker is skipped, never guessed. A marker is a line of exactly seven `<`, `|`, `=` or `>` followed by a space or the line's end, as git writes it, so a heading underline `==========` inside a side is content (auditfix3).

### The merge view

**Open in Merge View** opens the active file (or the file the lens is on) in one tab titled `Merge <path>`: a merge view, in place of the earlier three-way view. It needs the file to be inside a repository; a path outside is ignored. The tab has a toolbar above three columns:

| Column | Heading | What it holds |
|---|---|---|
| left | **Yours** · `<ref>` · `<short hash>` (the operation's own wording between the name and the ref for a rebase, an unstash or a smart pull or checkout restore; see *What produced the conflict*; DESIGN.md D1, until 2026-10-27 *Commit `<short hash>` on `<ref>`*) | your side, index stage 2, read-only |
| middle | **Merged** | the merged text, the one editable column; the toolbar's **Base \| Merged** toggle shows the merge base (stage 1) here instead, read-only; the pressed one of the two keeps its icon and has a bar under it, the other its own (Base a fork, Merged a join) |
| right | **Theirs** · `<ref>` · `<short hash>` for the incoming side | the incoming side, stage 3, read-only |

`gongjubao.merge.incomingSide` set to `left` swaps the two sides; its default is `right`. The three sides are read from the index, not from the file, so the file's conflict style (`merge`, `diff3`, `zdiff3`) changes nothing and the base exists even though git's default style writes none. An add/add conflict has no base. Every column has line numbers and the file's syntax colours (REQ-CNF-044).

**It opens already merged.** A change made on one side only is in the merged text when the tab opens. Each real conflict, where both sides changed the same lines differently, is one **CONFLICT** box over that conflict's base text, bordered and tinted in the merge editor's conflict colour (`mergeEditor.conflict.unhandledFocused.border`, orange in the default themes) with its title in `editorWarning.foreground` (REQ-DIF-105). Git's `<<<<<<<` markers are never shown; only **Save** writes them, for the conflicts still open (below). The three columns scroll together, aligned line for line, with link bands between them; a conflict's band, and an open conflict's lines on a side, take the conflict colour, alone: an open conflict's lines carry no changed-character marks until it is resolved. The change map marks a conflict in `mergeEditor.conflict.unhandled.minimapOverViewRuler`. Each side is tinted by kind against the merged text, not in its side's colour: lines only on the side are added (green, with the added gutter bar), a replaced line is changed (blue, the modified bar) with its differing characters in the inserted text colour, and where the merged text has lines the side lacks the side draws an insertion line in the deleted gutter colour; the column headings tell the sides apart (E2E-CNF-046). The alignment is made from the lines as drawn, so the CONFLICT box, which stands in for all its base lines at its own height, is level with the matching lines of the scrolled column (REQ-DIF-053, E2E-CNF-045) The middle column switched in with *Base* or *Merged* opens level with the others, though it was hidden while they scrolled.

**Take and deny.** Beside each side's block, in the link column, is a take arrow pointing into the merged text (▶ on the left, ◀ on the right). Under each conflict's arrow is a deny control (✕). Each control names its side by its role, wherever the setting puts it: *Accept Yours*, *Deny Theirs* (DESIGN.md D1; until 2026-10-27 by position and role, *Accept left (local)*); the arrow's direction and the key in its tooltip give the position. A conflict is resolved only when **both** of its sides are decided:

| Left | Right | The conflict becomes |
|---|---|---|
| take | take | both sides, in the order taken |
| take | deny | the left side |
| deny | take | the right side |
| deny | deny | nothing: its lines are removed |

One side decided leaves the box in place, saying each side's decision (*Yours: taken*, *Theirs: undecided*) and showing the text taken so far. A second decision on the same side replaces the first. An open box cannot be typed into, and a blank line of its own (a conflict over an empty base line) stays a line of its own: typing on it, joining it to the line beside it, or bringing it onto another box's line is refused. A decision gives what the file Save would write at that moment gives with that block resolved by hand: the box's lines in place of its block, every other open box where its block stands, so the order of the decisions, and deciding before or after a Save and reopen, change nothing; Accept All is the same for every block at once. Outside the boxes the merged column is a text editor, and a take arrow there copies that side's block in, on lines of its own (deleting the last lines of a file with no final newline leaves none). Ctrl+Z and Ctrl+Y undo and redo typing, takes and denies alike, so Undo is how a decision is reset; each decision that resolves a conflict (the second side, Accept All, Resolve Automatically) is an undo step of its own, never joined to typing just before or after it.

**Large files.** The columns are realigned 150 ms after typing pauses, and at once after a take, a deny, an undo or a block copy; the counter updates at once. The side columns' tints and word highlights, and the bands and arrows between the columns, are drawn for the lines in view and redrawn as the columns scroll. Past the diff's limit (about 2 000 changed lines) the alignment goes on in linear memory, so a large one-sided change (1 200 renames in 3 000 lines) is not one conflict; only past a further bound (80 million steps) is what is left aligned as whole blocks, and a CONFLICT box built from such a block says so: "Too different to align line by line here: this conflict may include lines both sides left unchanged."

**Toolbar.** *Prev Conflict* and *Next Conflict* move between open conflicts only, saying when they wrapped. The status beside them reads *N conflicts left* or *All conflicts resolved*, read out through the page's one polite live region (the status was a second one): at once when the count changes, and when Prev or Next Conflict finds none to go to; typing that keeps the count reads nothing again. The **More Actions** button beside the file name (one icon, named by its `aria-label`, `aria-haspopup="menu"`) opens a menu offering *Accept All Yours* and *Accept All Theirs* (every open conflict takes that side and denies the other, as one undo step), **Resolve Automatically**, and *Accept Both (Yours first)*, which takes the left side first (*Theirs first* with `merge.incomingSide` set to `left`). *Cancel* closes the tab, and **Save and Stage**, with a dropdown offering **Save**, writes it. While a CONFLICT box is left, **Save** is also a button of its own before Save and Stage; it goes once none is left.

Resolve Automatically resolves conflicts whose sides differ only in whitespace or line endings by taking your side, and says how many it resolved. Every other conflict stays open; import conflicts are not unioned (removed that feature and `merge.autoResolveImportConflicts`).

Keys, while the merge view is in front:

| Key | Does |
|---|---|
| Alt+Down | Next Conflict |
| Alt+Up | Previous Conflict |
| Alt+Left | take the left side of the conflict under the caret, or the one last gone to |
| Alt+Right | take the right side of that conflict |
| Alt+B | take both, left first |

Deny has no key, because a key for it would collide with the scheme in use. Each tooltip names the key that works.

Saving:

- **Save and Stage** writes the merged text and runs `git add`, then opens the next conflicted file in the same tab, or closes it when none is left. While a CONFLICT box is left it is refused with "N conflicts left: resolve every CONFLICT before Save and Stage.". A merged text with a line that starts like a conflict marker is not staged either (a half-edited block's leftovers; before, only a whole `<<<<<<<` … `>>>>>>>` block was seen). A marker line is read as git reads one: `<`, `|`, `=` or `>` repeated exactly the file's `conflict-marker-size` (`git check-attr conflict-marker-size`, 7 unless set), then whitespace or the line's end (git's `diff --check` flags `=======<tab>` and `======= =======` the same way; a 12-character underline is not a marker at size 7). Such a line is content as often as the merge can bring it, its count in the base plus what each side added (a Markdown or RST `=======` underline the file had, or one each side added); a copy beyond that is not. A modal says *The result still contains conflict markers…*, its detail naming the lines (*Line 2 of README.md starts with a conflict marker.*; past five, the first five and the rest counted: *Lines 3, 5, 7, 9, 11, and 2 more of README.md start with a conflict marker.*), with **Save and Keep Conflicted** (writes, does not stage), **Stage Anyway** (a marker-sized line that is the user's own, such as one in a fenced code block) and **Continue**.
- **Ctrl+S** (Cmd+S on macOS), with the focus anywhere in the merge view, is the view's own Save: with no CONFLICT box left it is **Save and Stage** (the tab walks on or closes, and the operation continues), with any left it is **Save**. The page takes the key itself, so VS Code does not also save the file behind the view; the second key of a chord (Ctrl+K Ctrl+S) is still VS Code's. the key did nothing in the view. A file another program changed since the view opened is refused by the key as by the buttons.
- **A save VS Code makes of the file under merge** (its text tab's Ctrl+S, Save All, auto-save, a format or trim on save), which VS Code reports as its own (`onDidSaveTextDocument`), is not another program's change, and it never stages or continues: that stays with Save and Stage and its key. The same bytes change nothing; the merged column's text becomes the baseline Save and Stage checks against; other text is put to the page, which answers from its own state in its own order of events (so a take made before the question, still in the page's 200 ms report delay, `files.autoSave` `onFocusChange` saving the tab on the take's click); a single side taken or denied counts as unsaved work. With no decision unsaved, the view reopens from the file (resumed from its marker blocks as above, even when it keeps git's marker shape, or asking when it cannot); with decisions unsaved, they are kept and a warning asks *<file> was saved in VS Code while the merge view holds decisions not saved yet…* with **Keep Merge View Decisions** first (the primary button; closing the warning keeps them too) and **Reload from File**, which drops them, second, and the view's next Save writes over the file without being refused. A write VS Code did not report (another program's) is still refused, and so is a save made after the index changed.
- Both Saves keep the file as it was first, markers and all. Before it writes, the file as it was is saved into git's object store and held by `refs/gongjubao/backup/<ms>-<n>`, let go after 30 days; the log names the blob, the ref and the restore command (`git cat-file -p <ref> > <file>`), and when the copy cannot be made nothing is written (*Could not keep a copy of &lt;file&gt;; nothing was done.*).
- **Save** writes the merged text as it stands and leaves the file unmerged and unstaged. Each open conflict is written as git writes one, in place of its base text: `<<<<<<< <Yours heading>`, its Yours lines, `=======`, its Theirs lines, `>>>>>>> <Theirs heading>`, with `||||||| Base` and the base lines before `=======` when `merge.conflictStyle` is `diff3` or `zdiff3` (8 A it kept the base text, so the file showed nothing of what was left). A notification says the file is still conflicted until it is staged, and the tab stays open, as with Save in a VS Code editor (it closed before): a second Save writes over the first.
- **Resuming.** Opening the merge view on a file that is not the conflict git wrote resumes from the file when each of its marker blocks has, in order, the Yours and Theirs lines of one of the view's conflicts, and no marker line of the file's size is left outside the blocks beyond what the stages bring (a block whose `<<<<<<<` line was deleted asks; it read as resolved by hand, its `=======` and `>>>>>>>` lines as merged text): that conflict is an open box again, everything around the blocks is the merged text as saved (the conflicts decided before, the typing), and a conflict with no block in the file is resolved. The partial state is the file alone: nothing is kept beside it, and the text editor, the conflict lenses and git all see the markers. Any other file asks first, *<file> was edited after git wrote the conflict.*, with **Use the Merge View** (starts again from the index stages; saving replaces the edits) and **Open the File**: a file with no marker block (resolved by hand, or saved before 8 A), a block edited inside its markers, or index stages that changed since. The comparison redoes git's merge at the file's `conflict-marker-size` (`git merge-file --marker-size`), so an untouched file whose markers git wrote at another size than 7 opens without the question.
- **Cancel**, the tab's close button and Escape close the tab and leave the file as it was. After an edit since the view opened or since the last Save they ask first, "Are you sure you want to exit without applying changes?" with detail "Cancel File Merge" and **Exit**. Anything but Exit reopens the merge view on the file.
- The file's own line endings are kept: a CRLF file is written back with CRLF.
- When the workspace is untrusted, saving refuses before writing the file.
- A conflicted entry that is a symbolic link is not saved: the view says so, because the merged text would be written into the file the link points at. A write that fails (a directory, no permission) shows "Could not save `<path>`: `<reason>`".
- If `git add` fails the view shows "Could not stage `<path>`: `<stderr>`" and the file stays in the list.
- The file leaves the conflicts list only because `git add` cleared the unmerged index entry.

`gongjubao.merge.autoApplyNonConflicting` is retired: non-conflicting changes are always merged on open.

### Workflow

```mermaid
flowchart TD
  A["Merge, rebase, cherry-pick or revert stops with conflicts"] --> B["Changes view marks files as conflicted"]
  B --> C{"How to resolve?"}
  C -->|"Right-click: Accept Yours or Accept Theirs"| D["git checkout side then git add, or git rm for a deleted side"]
  C -->|"Resolve Conflicts… pick files and a side"| D
  C -->|"Resolve Conflicts… Merge: first picked file"| E
  C -->|"Open in Merge View or CodeLens"| E["Merge view: take or deny each side"]
  E --> F{"Every conflict decided?"}
  F -->|"Yes: Save and Stage writes, git add"| G["Rescan: file leaves the conflict list"]
  F -->|"No: Save writes, no git add"| B
  D --> G
  G --> H{"Any conflict left?"}
  H -->|"Yes"| B
  H -->|"No"| I["Continue runs the operation's continue command"]
```

```mermaid
flowchart TD
  A["Conflicts: first row reads Resolve Conflicts — N files"] --> B["Click: merge view on the first file"]
  B --> C{"Save and Stage?"}
  C -->|"Yes, files left"| D["Next conflicted file in the same tab"]
  D --> C
  C -->|"Save (tab stays open), Cancel, or a refused file"| E["Walk ends; row counts what is left"]
  C -->|"Yes, none left"| G["Continue runs by itself"]
  G --> H{"Stopped on a new conflict?"}
  H -->|"Yes"| A
  H -->|"No"| I["Row is gone"]
```

```mermaid
flowchart TD
  A["Open in Merge View"] --> B["Read stages 1, 2, 3 from the index"]
  B --> C["Merge: one-sided changes in, a CONFLICT box per conflict"]
  C --> D["Take or deny each side, type outside the boxes, undo"]
  D --> E{"Both sides of every conflict decided?"}
  E -->|"No"| F["Save: write, keep it unmerged"]
  E -->|"No"| G["Save and Stage refused: N conflicts left"]
  E -->|"Yes"| H["Save and Stage: write, git add"]
  H --> I["Rescan: the file leaves the conflict list"]
  D --> J{"Cancel"}
  J -->|"Edited since the last Save: Exit?"| K["File left as it was, or as last saved"]
  J -->|"Not edited since"| K
```

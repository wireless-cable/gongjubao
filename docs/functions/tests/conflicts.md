# Conflict resolution — tests

Back to [the reference](../REFERENCE.md#conflict-resolution).

<a id="ut-cnf-001"></a>
## UT-CNF-001 — a conflict is one row, not two

**Where:** `tools/conflicts.test.mjs:367` · **Covers:** REQ-CNF-001

Git reports both sides of an unmerged file as "unmerged". The ordinary two-sided rule for changes used to list every conflict twice, so three conflicting files showed six rows. The test feeds three conflict status lines (UU, AA, DU) through the status parser and the row builder and expects exactly three rows in order, each carrying its conflict code ("DU" reads back as "deleted by you"). The control: an ordinary `MM` change (staged plus unstaged edits) still yields two rows, one per side.

<a id="it-cnf-001"></a>
## IT-CNF-001 — conflicts, their types, and which side is which

**Where:** `tests/integration/default/conflicts.test.ts:25`, `tests/integration/default/merge-view-actions.test.ts:768` (a second suite under the same ID) · **Covers:** REQ-CNF-001 (the code also tags REQ-CNF-002, 003, 004, 031)

Runs real git. A fixture merge conflicts four ways at once: both modified, both added, deleted by us, deleted by them. The cases check that:

- each file is listed exactly once (four rows, no repeated path);
- each type is named correctly from git's own code;
- only the content conflict offers a text Merge;
- resolving two files with "theirs" gives the incoming content and clears them from the conflicted set;
- the deleting side is resolved with `git rm`, with a control showing `git checkout --ours` really refuses on that path;
- Continue stays blocked until all four are staged;
- during a real rebase of `feature` onto `main`, Yours is `main`, Theirs is `feature`, HEAD is detached, and git's own `--ours` really is main's content.

The second suite (`merge-view-actions.test.ts:207`, one `it` at `:212`, "opens the merge view on the picked file") drives **Resolve Conflicts…** itself. On a real one-file conflict it answers the file pick with that file and the side pick with **Merge**, and records the webview panels VS Code is asked to create. Exactly one opens, and its title contains `m.txt`. This is the regression for **Merge** passing a repository-relative path string to a command that takes a Uri or a tree node, which opened nothing.

```mermaid
flowchart LR
  A["Build base, other and main commits"] --> B["git merge other conflicts four ways"]
  B --> C["Parse git status into rows"]
  C --> D["Check count, labels, merge offers"]
  B --> E["Apply resolveArgs with git"]
  E --> F["Check file content and remaining conflicts"]
  F --> G["canContinue false until all four staged"]
```

```mermaid
flowchart LR
  A["One-file conflict from real git"] --> B["Run Resolve Conflicts…"]
  B --> C["Pick the file, then Merge"]
  C --> D["Count the merge view panels created"]
  D --> E["One panel, titled with m.txt"]
```

<a id="ut-cnf-002"></a>
## UT-CNF-002 — conflict types are named, and not all of them are text

**Where:** `tools/conflicts.test.mjs:20` · **Covers:** REQ-CNF-002

Checks the vocabulary: git's codes UU, AA, DD, DU and UD map to exactly "both modified", "both added", "both deleted", "deleted by you", "deleted by them". Add/add, delete/modify and both-deleted offer no text merge, while both-modified offers "Merge" (the control). A delete/modify offers Keep Deleted / Keep Modified, and the labels follow whichever side deleted. Finally the status parser must keep the raw conflict code and mark the entry unmerged.

<a id="ut-cnf-003"></a>
## UT-CNF-003 — resolving takes one side wholesale

**Where:** `tools/conflicts.test.mjs:66`, `tools/conflicts.test.mjs:510` (kept refs, backupref) · **Covers:** REQ-CNF-003

Checks the exact git commands built for "accept a side": `checkout --theirs -- <paths>` followed by `add -- <paths>`, taking a list of paths so five files are one pair of commands, not five. `add` and `rm` deliberately omit `--end-of-options` (measured to treat the following `--` as a path), and so does `checkout` (git 2.25 to 2.29 read it as a revision). A side that deleted the file is resolved with `rm -f -- <paths>`, and the surviving side is checked out normally (control). With conflictsafe: `parseUnmerged` reads `ls-files -u -z` into stages per path (names with spaces and quotes included) and `kindOfStages` names the kind from them (both modified, deleted by you, both added, a gitlink's mode kept); and `withoutMarkerLabels` makes git's markers (`<<<<<<< HEAD`) and `merge-file`'s (`<<<<<<< ours`) compare equal, while a changed line still differs (the control). The kept refs' block (backupref): `keptRef` names a ref `refs/gongjubao/<kind>/<ms>-<id>`; of a 31-day-old backup, pruned and undo ref, a 29-day-old backup ref, an undated `removed/<sha>` and a ref of another kind, `keptToDrop` drops exactly the three older than 30 days (the undo kind added by review 6 of rewritesafe) and counts the undated one; a symref named like an old backup is never dropped and is reported; `dropStdin` is one `delete <ref> <oid>` line each for `git update-ref --no-deref --stdin`, so a ref moved since it was listed fails the whole transaction.

<a id="ut-cnf-004"></a>
## UT-CNF-004 — Yours and Theirs name their refs, and rebase inverts them

**Where:** `tools/conflicts.test.mjs:142`, `tools/corner-cases.test.mjs:62` · **Covers:** REQ-CNF-004

The pure side-naming rule. During a rebase of `feature` onto `main`, Yours is `main` and Theirs is `feature`, and Yours is never the (detached) current branch. For a merge Yours is the current branch, for a cherry-pick Theirs is the picked commit, and the column headings read "Yours (main)" / "Theirs (feature)". The corner-case file adds incomplete state: with no rebase information it says "the base branch" and "the branch being rebased", a merge on a detached HEAD says "HEAD" and "the incoming change", none contain "undefined" or "null", and a full ref `refs/heads/a/b` is shortened to `a/b`.

<a id="ut-cnf-005"></a>
## UT-CNF-005 — filtering to conflicted files

**Where:** `tools/conflicts.test.mjs:402` · **Covers:** REQ-CNF-005

Builds rows for one conflicted and one ordinary file and checks that selecting rows with status "conflicted" leaves only the conflicted path, with the unfiltered list having more than one row (control). It tests the predicate over rows, not the view toggle itself.

<a id="ut-cnf-011"></a>
## UT-CNF-011 — the count, and what it counts

**Where:** `tools/merge-view.test.mjs:138` · **Covers:** REQ-CNF-011 (rewritten for N7)

The toolbar's count is read from the merged editor's own state, built as the page builds it. A file with one conflict and one change made on one side only reads "1 conflict left": the one-sided change was merged on open and is not counted. Taking one side leaves it at "1 conflict left", because a conflict counts until both sides are decided; denying the other side makes it "All conflicts resolved". Three conflicts read "3 conflicts left". The sentence comes whole from `conflictAnnouncement`, never assembled from pieces.

<a id="ut-cnf-012"></a>
## UT-CNF-012 — every decision is reversible

**Where:** `tools/merge-view.test.mjs:151` · **Covers:** REQ-CNF-012 (rewritten for N7: take and deny per side, Reset is Undo)

In a merged editor with three conflicts, the second is resolved by taking incoming and denying local. One undo brings back the text exactly as it opened and the conflict open with incoming still taken; a second undo clears that decision too. Undo is CodeMirror's own history, with each decision recorded as a state effect and its inverse.

<a id="ut-cnf-013"></a>
## UT-CNF-013 — non-conflicting changes are merged when the tab opens

**Where:** `tools/merge-view.test.mjs:166` · **Covers:** REQ-CNF-013 (rewritten for N7)

A file where local changes line 1, incoming changes line 5, and both change line 3 differently opens with both one-sided changes already in the merged text, the base text kept at line 3 under its box, and one conflict left.

<a id="ut-cnf-014"></a>
## UT-CNF-014 — whitespace-only conflicts, counted not hidden

**Where:** `tools/merge-view.test.mjs:175` · **Covers:** REQ-CNF-014

*Resolve Automatically*'s rule, `autoResolution`: two sides that differ only in whitespace resolve to local's text, a stray `\r` counts as whitespace (the line-ending half of the requirement), a real difference is left alone (the control), and two empty sides are not called a whitespace difference, since that is a deletion on both sides. How many it resolved is counted by the page and said in the status (UT-CNF-041's last case).

<a id="ut-cnf-016"></a>
## UT-CNF-016 — navigation visits open conflicts only and says when it wrapped

**Where:** `tools/merge-view.test.mjs:196` · **Covers:** REQ-CNF-016

`nextConflict` on a merged editor with three conflicts, the middle one resolved: from nowhere it goes to the first, then to the third, skipping the resolved one; past the third it wraps to the first and says so; going back from the first wraps to the third. With no conflict open it finds nothing.

<a id="ut-cnf-017"></a>
## UT-CNF-017 — the exit guard keeps the verified wording

**Where:** `tools/merge-view.test.mjs:216` · **Covers:** REQ-CNF-017

The question asked when an edited merge is closed unsaved is the reference implementation's verified text, "Are you sure you want to exit without applying changes?" with the detail "Cancel File Merge", and the tab for `src/app.ts` is titled "Merge src/app.ts". When it is asked is IT-CNF-017's case.

<a id="ut-cnf-040"></a>
## UT-CNF-040 — the merged text opens already merged, and which side is which is a setting

**Where:** `tools/merge3.test.mjs:44`, `tools/merge3.test.mjs:1308`, `tools/merge-view.test.mjs:226`, `tools/merge-view.test.mjs:281` · **Covers:** REQ-CNF-040

`merge3` splits a three-way merge into equal runs, changes made on one side (or identically on both), and conflicts; the merged editor opens with the one-sided changes in and the base text under each conflict, never a marker. An oracle compares it with git: 300 random merges answered by `git merge-file -p` (generated once by `tools/fixtures/merge3-oracle.mjs`, since tier 1 may not run git). Where git finds a merge clean, this finds it clean with the same text; where git finds a conflict, so does this. The control: both outcomes occur more than 30 times. A 3 000-line file with 1 200 renames on our side and one edit on theirs, past the diff's trace cap, opens with no conflict (before, the whole middle was one replace and showed one conflict, while git merges it cleanly). Past the step budget (one million here) a conflict is flagged `coarse`, which the CONFLICT box says; with the real budget the same merge (ours changes every other line of 6 000, theirs one of them) is one exact conflict, not coarse (the control). B4: only text opens: a stage with a NUL byte, or a byte UTF-8 decoding replaced with U+FFFD, is refused (`looksBinary`; plain text with accents and CJK, and an empty stage, are not).

A third suite builds the side columns' marks for a 100 000-line file whose every other line changed: for a 60-line viewport it gives 31 line classes (30 tints, one conflict line) and 30 word marks, all inside the viewport; over the whole file it marks all 50 000 changed lines (the control, what was built on every keystroke before). A block crossing the viewport's edge or an insertion point at its last line counts as in view; a block below it does not.

The second suite reads `merge.incomingSide`: anything but `left` is the default, `right`, so local (ours) is on the left; `left` swaps both columns.

<a id="ut-cnf-041"></a>
## UT-CNF-041 — a conflict is resolved when both sides are decided

**Where:** `tools/merge3.test.mjs:91` · **Covers:** REQ-CNF-041

The merged editor's state (`webview/merge-state.ts`, the module the page runs) driven in Node:

- one side taken: the box records it, and the text and the count stay;
- take and take: resolved, the two sides in the order taken;
- take and deny: resolved with that side; deny and deny: resolved to nothing, the line gone with it;
- typing over an open conflict leaves it as it was, while the same edit elsewhere goes through (the control), and a resolved conflict can be typed into;
- typing that ran up to an open conflict undoes cleanly, the box back where it was. E2E-CNF-041 found the restored lines hidden under the box, because its end took in text inserted there;
- a later decision on a side replaces the earlier one, and undo restores text and decisions step by step;
- a conflict over one blank base line, and one after a last line with no final newline (LF and CRLF): Yours, both, and nothing give `a`, `X`, `b` / `a`, `X`, `Y`, `b` / `a`, `b` and `a`, `b`, `O` / … / `a`, `b`, the resolved range the text taken. Before the fix (P1–P3): the blank line stayed beside the text taken, the text was put onto the last line (`bO`), and with CRLF the decision threw `Invalid change range`;
- a conflict with no base lines past an empty last line (the final newline's), LF and CRLF, and an add/add of `\n` and `\n0`: Yours and Theirs give what `git merge-file -p --ours` / `--theirs` gives (`a`, ``, `O`), with a conflict past a last line that is not empty as the control. Before the fix: such a box had the offset of one before the empty last line, and the side went in before it (`a`, `O`, ``);
- a conflict with no base lines stays above text put in at its place: the lines below it, the line above it, or both deleted and put back by Undo leave every box as it was and Yours gives the Yours stage; text typed at the start of the line below it stays that line's, below the side taken (`O`, `xm`); Undo of a decision below it leaves it where it was; two such conflicts brought to one place (the line between deleted) take their sides in file order, decided in either order. Before the fix: the box moved below text inserted at its place, so after Undo Yours landed below `m`, `n`;
- Accept All from one side resolves every open conflict as one undo step, each resolved range where its text landed;
- a take arrow outside the conflicts (`blockChange`, what `takeBlock` dispatches) puts its block in on lines of its own: after a last line with no final newline `c` + `a2` gives `c`, `a2`, also with CRLF; with a final newline, at the start, in the middle, a replacement and a deletion as before (the controls). Before, it gave `ca2\n`; deleting the last lines of a text with no final newline (`a\nb`, line 2) gives `a`, with a final newline, every line and lines in the middle as the controls (before, `a\n`); a conflict past the last line (`openBoxLines`, what keeps plain take arrows out of the boxes) covers the place after every line, `[1, 1]` for merged `a`, so no plain arrow is offered where the box has its own (before, `[0, 0]`), with a box after an empty last line and one over a line as the controls (both red on f1ed823e);
- Resolve Automatically counts one whitespace conflict, and two with import union on.

<a id="ut-cnf-042"></a>
## UT-CNF-042 — every side named by its role, take and deny alike

**Where:** `tools/merge-view.test.mjs:242` · **Covers:** REQ-CNF-042

Every label naming a side says its role, whatever the setting (DESIGN.md D1 A): ours is *Yours* with *Accept Yours*, *Deny Yours* and *Accept All Yours*, theirs is *Theirs* with *Accept Theirs*, *Deny Theirs* and *Accept All Theirs*, and the pane names are *Yours* and *Theirs*.

<a id="ut-cnf-043"></a>
## UT-CNF-043 — Save keeps an open conflict's base text and never writes markers

**Where:** `tools/merge3.test.mjs:314` · **Covers:** REQ-CNF-043

The half-edited block cases: `strayMarkerLines` names lines 3, 5, 7, 9 and 11 of a file whose first block lost its `<<<<<<<` line, a CRLF `=======`, `=======<tab>`, `======= =======` and a lone CR after the run (git 2.x's `diff --check` flags the first two, measured); not a run of six or twelve, `=======x`, `<<<<<<<HEAD` or resolved text (the controls). At `conflict-marker-size` 10 it names the 10-character markers and not a 7-character `=======`, at 3 the 3-character ones; `markerSizesOf` reads `git check-attr -z` for several paths, as git 2.56 prints it (10 for the one set, `unspecified` gives 7, no output an empty map), and `mayHaveMarkers` asks git only for a text with a line of `<`s then whitespace or the end (not `<div>` or `a << b`). Counted: an underline the stages bring is content, one copy more is named (the later one), one each side added are both content and a third is named. `resumeModel` gives `null` for the half-edited file and still resumes a whole partial Save, one with an underline the stages have and one with a typed 12-character underline. Red on 768147da: all four (the resume of the 12-character underline gave `null`; the others need the size and the counts). The original cases: with two conflicts open the merged text is the base text at both, and one resolved leaves the other's base text; no state of it has a marker. A file with CRLF endings keeps them through a resolution; the control is CodeMirror's own join, which gives `\n` (the editor is given the file's line break as its separator). `strayMarkerDetail`, the question's detail (sav188 N4): *Line 2 of README.md starts with a conflict marker.* for one line, *Lines 3, 5, and 7 …* for three, all five named at five, and at seven *Lines 3, 5, 7, 9, 11, and 2 more of README.md start with a conflict marker.*; no *It is not staged.* (red on 45c66793: no such function; the detail, built inline, ended *…, and 11* at seven lines, reading as the whole list). `conflict-marker-size` is read as git reads it (rel1117 S1), measured in a real merge per value: git 2.49, 2.52 and 2.56 take a decimal from 1 to 2^31-1 (`+10` and `010` are 10) and 7 for anything else (`1e1`, `0x10`, `1k`, `-5`, `0`, `2147483648`); git 2.24 to 2.47 read with `atoi` (`1e1` and `1k` are 1, 2^32+10 is 10). The size read is the current git's. A size of 2^31-1 is read at a cap of 65536, and the parsers do not throw. The guards count blocks at the widths written in the file (`conflictBlocksIn`, rel1117 M3): two blocks each at widths 7, 1, 10 and 100000; a `<< EOF` line is no block.

In `tools/merge-view.test.mjs`: the text and the boxes that the page reports give the same view again. One conflict is resolved, one has one side decided, and one line is typed. The other conflicts are then resolved in the new view. Data from the page that is not a list of boxes is not taken.

<a id="it-cnf-040"></a>
## IT-CNF-040 — the merge tab gets the index stages, ours on the left, each headed by its commit

**Where:** `tests/integration/default/merge-view-actions.test.ts:143` · **Covers:** REQ-CNF-040

A real one-line conflict, merged with git's default marker style, which writes no base (the control). The merge view is opened and the data handed to its page read back: the three stages are the index's (`:1` base, `:2` ours, `:3` theirs), the left side is ours, the headings are *Yours · main · <HEAD's short hash>* and *Theirs · incoming · <incoming's short hash>*, and ours' take reads *Accept Yours*. With `merge.incomingSide` set to `left` the left side is theirs and its take still reads *Accept Theirs*: the words follow the role, not the column.

<a id="it-cnf-043"></a>
## IT-CNF-043 — Save and Stage, Save, and what they refuse

**Where:** `tests/integration/default/merge-view-actions.test.ts:179` · **Covers:** REQ-CNF-043

The test posts what the page would post. *Save and Stage* with one conflict left is refused with "1 conflict left…" and writes nothing. *Save* writes the text as given and the file stays unmerged (`UU`). After *Save* the tab stays open, and a second *Save* writes too, asking nothing (B6 refused it before: the file had changed since the view opened); *Cancel* right after a *Save* (an edit before it) closes without asking, and after an edit that follows the *Save* asks *exit without applying changes* and leaves the file as saved (the conflict brought back with `git checkout -m` between the two halves). Both failed on 11e22163 (the first Save closed the tab). Another program's edit after a first *Save* still refuses the second; an edit another program makes while the open asks *was edited after git wrote the conflict* stops the open after *Use the Merge View*, and a message says why; a second *Save* sent while the first is written is dropped and the host answers only the first, `saved` with that Save's own edit count (N8: on b80f6ff6 `saved` carried none, and the page cleared its "edited" for the dropped Save's later edit). *Save and Stage* with none left writes, stages (`git show:0:m.txt`) and the file leaves the conflicts list. A count that is not a whole number, `'0'` or `-1`, writes nothing. *Save and Stage* at review level `all`, the `git add` page cancelled (the reviewer seam): the one page was `add -- m.txt`, the text is written, the file stays `UU` and the one message is Save's own *Saved m.txt. It is still conflicted until it is staged.* (it said *Could not stage m.txt: git exited 130* before; rvwcancel2). A conflicted symlink (`link` pointing at `x.txt` in the base, `a.txt` in ours, `b.txt` in theirs) is refused on Save: `a.txt` and `b.txt` keep their contents and `link` stays `UU`. On the earlier code the merged text was written into `a.txt` through the link. It refuses to open a file whose `conflict-marker-size` is 100000 (rel1117 M3): the size is read at a cap of 65536, so Save would write narrower markers than git's; the warning names the size, and the file and the index are unchanged (red before: the view asked whether to open a file "edited after git wrote the conflict").

A second block checks what the view refuses, each case comparing the index (`git ls-files -s`), the status and the files' bytes before and after. It will not open on a file that is not conflicted (B1: a dirty `n.txt` keeps its bytes and index entry), on a modify/delete conflict, or on a binary conflict (B4: NUL and non-UTF-8 bytes). On a conflicted file edited after git wrote it, it asks first, and *Open the File* keeps the edits. A *Save and Stage* or *Save* after another program resolved the file, or after the working file changed, is refused. *Save and Stage* on a text with conflict markers asks; *Continue* changes nothing, *Save and Keep Conflicted* writes and leaves the file `UU`. All seven failed on f8d8894's host. One more: Save on a conflicted file makes one `refs/gongjubao/backup/` ref, whose blob is the file before the save, conflict markers included. It failed on a961c294 (no ref). A link out of the repository takes the place of the file's folder while the copy is kept: nothing is written there, and a message says so.

<a id="it-cnf-017"></a>
## IT-CNF-017 — Cancel asks only when the merged text was edited

**Where:** `tests/integration/default/merge-view-actions.test.ts:701`, `tests/integration/default/file-conversion.test.ts:409` · **Covers:** REQ-CNF-017, REQ-CNF-040

Cancel on an unedited merge closes the tab without a question. After the page reports an edit, Cancel asks "Are you sure you want to exit without applying changes?"; answered *Exit*, the file on disk is as it was. In `file-conversion.test.ts`, the merge view refuses a conflicted file with a filter and names Accept Yours, Accept Theirs and Open in External Merge Tool (the control: an ordinary file opens), and an external merge tool gets the versions as git checks them out.

<a id="it-cnf-042"></a>
## IT-CNF-042 — the merge keys reach the page as its actions

**Where:** `tests/integration/default/merge-view-actions.test.ts:730` · **Covers:** REQ-CNF-042

With the merge view in front, the five commands behind the keys (Next and Previous Conflict, Accept Left, Accept Right, Accept Both) post `next`, `previous`, `takeLeft`, `takeRight` and `takeBoth` to the page, in that order. No `gongjubao.merge.deny…` command exists, so deny has no key to bind.

<a id="it-cnf-019"></a>
## IT-CNF-019 — deleting the markers by hand does not resolve the file

**Where:** `tests/integration/default/merge-view-actions.test.ts:751` · **Covers:** REQ-CNF-018

A real conflict whose markers are deleted by hand, the file not staged: after a rescan it is still `UU`, so it stays in the conflicts list. The control asserts the markers really are gone.

<a id="e2e-cnf-040"></a>
## E2E-CNF-040 — the merge view: the current branch left, the merged text, incoming right

**Where:** `tests/ui/merge-view.test.js:127` · **Covers:** REQ-CNF-040, REQ-TST-031

A real window, `README.md` conflicted with two conflicts and one change made by the incoming side only. The lens row shows this extension's four lenses and not the built-in's *Compare Changes*. *GongJuBao: Open in Merge View* from the palette opens the tab *Merge README.md*. In the page: three regions, each named as its heading says, the left *Yours · main · <hash>*, the middle *Merged*, the right *Theirs · other · <hash>*, laid out left to right; only the middle is editable; the incoming-only change is already in, each conflict is a red `CONFLICT` box, no marker line is shown, and the live status reads "2 conflicts left". The toggle's *Base* shows the base, read-only, in the middle, and *Merged* brings the merged text back. Since 2026-10-27 every case after the lenses starts from the same state (`fresh()`): the editors closed, the merge aborted and made again, `README.md` opened from the Explorer and the merge view opened on it with its two boxes. Before, the cases ran on one view in order, and in the 0.11.4 release run one failure left its merged text ("X") to the next three. Every reading of the page (`until`) also waits until the page has laid itself out: a *Deny Yours* and a *Deny Theirs* control for every open conflict, or the Base column shown. VS Code loads the page in a 300 × 150 frame and sizes it about 150 ms later, and until the columns are level again (about 235 ms after load) the first conflict has no arrows. A click in that window took the second conflict's *Accept Theirs* (t3fix, the 0.11.18 release run), and the levelling scroll closed a *More Actions* menu opened just before it.

A further case: a real selection in the merged column, selected by keys (focus in the column, Ctrl+Home, Shift+Down twice) in Dark 2026, Dark 2026 with a pale opaque `editor.selectionBackground` (#ecdff0), Light 2026 and High Contrast: the selection layer's computed background is the theme's editor.selectionBackground and never CodeMirror's light default #d7d4f0 (red first: #d7d4f0 in all four); in High Contrast the selected text is the theme's selectionForeground (black); with the pale selection the guard sets `--ij-selection-foreground` to black and the text is black, in Dark 2026 it sets nothing, and in Light 2026 after the pale theme it is cleared again. Shots of each to `.vscode-test/screenshots/cnf040-selection-{dark,pale,light,hc}.png`.

```mermaid
flowchart LR
  A["Two conflicts and a one-sided change"] --> B["Lenses checked"]
  B --> C["Open in Merge View from the palette"]
  C --> D["Columns, headings, boxes, status"]
  D --> E["Base toggle and back"]
  E --> F["E2E-CNF-041: take, deny, type, undo"]
  F --> G["E2E-CNF-042: tooltips and keys"]
  G --> H["E2E-CNF-043: Accept All, Save and Stage"]
```

<a id="e2e-cnf-041"></a>
## E2E-CNF-041 — take and deny per side, the box kept until both are decided, and undo

**Where:** `tests/ui/merge-view.test.js:366` · **Covers:** REQ-CNF-041

From a fresh view (see E2E-CNF-040): four deny controls (✕) for two conflicts. Clicking the first conflict's *Accept Yours* leaves its box, now showing *ONE-O* and "taken", and the count at 2; *Deny Theirs* resolves it, the merged text reads *ONE-O*, and the page's live region says *1 conflict left* at once, within 5 s of the read-out before it (code review 3: the new count was held back by the 5 s limit). The second case resolves the first conflict the same way. Select-all and typing *X* replaces everything but the open box, which survives. Ctrl+Z undoes the typing, and a second Ctrl+Z brings the first conflict back with its take still recorded. This case found that VS Code also runs the browser's own undo after CodeMirror's, which CodeMirror read back as a new edit. The cause (probed in the page): VS Code's webview frame forwards every keydown that reaches the window to the workbench, and the workbench answers Ctrl+Z with `document.execCommand('undo')` and Ctrl+A with `('selectAll')` a round trip later; the editor's keys called `preventDefault` but not `stopPropagation`, so Ctrl+Z reached the window and the late undo put back the `X` CodeMirror had just undone (1 run in 5 alone; with the text watched for 4 s after the undo, 8 of 8). The editor's keys now stop propagation as well (`src/webview/editor-keys.ts`), and the case counts the Ctrl+A and Ctrl+Z keydowns that reach the page's window: none. Red without the fix, 2 of 2 (the `X` back after the undo of the typing). In the 0.11.4 release run (on the desktop) the undo of the typing did not happen once, likely the same race; the view's reading in a failure message includes `document.hasFocus` and the focused element.

<a id="e2e-cnf-042"></a>
## E2E-CNF-042 — the keys its tooltips name, and the Ctrl+K chord

**Where:** `tests/ui/merge-view.test.js:408` · **Covers:** REQ-CNF-042

The toolbar's *Next conflict* tooltip names its key, and the left take arrow reads *Accept Yours (Alt+Left)*. From a fresh view, *Accept Yours* on the first conflict, then a click in the merged column and Ctrl+Home: Alt+Right takes the incoming side of the first open conflict, which, with local already taken, resolves it as *ONE-O* then *ONE-T*. With the caret in the merged column, Ctrl+K Ctrl+S opens VS Code's Keyboard Shortcuts: the chord reaches VS Code (the view's own Ctrl+K binding was removed, decision N3), and the page leaves a chord's second Ctrl+S to VS Code too.

<a id="e2e-cnf-043"></a>
## E2E-CNF-043 — Accept All from the "…" menu, then Save and Stage

**Where:** `tests/ui/merge-view.test.js:444` · **Covers:** REQ-CNF-043

From a fresh view, the More menu's *Accept All Theirs* resolves both conflicts and the status reads "All conflicts resolved". *Save and Stage* writes the file and stages it, and, as it was the last conflict, the merge continues by itself (REQ-CNF-050, D1 B): `git status` is empty, no `MERGE_HEAD`, HEAD is a merge commit holding the file, and the file is the incoming text, `ONE-T` … `FIVE-T`, with no marker. On a failure the test reports VS Code's notifications. In one run of three this case found the file still unmerged, cause not yet seen. Two more cases run the same fixture as a cherry-pick (`git cherry-pick other`): the first is E2E-CNF-047; after *Accept All Theirs*, *Save and Stage* stages the file and the cherry-pick continues by itself: no `CHERRY_PICK_HEAD`, a clean status, and HEAD is the picked commit `theirs` holding the incoming text.

Ctrl+S, three more cases on the merge fixture, the key pressed with the caret in the merged column and counted at the page's window as E2E-CNF-041 counts Ctrl+A and Ctrl+Z (a key that reaches it goes on to VS Code's frame, which would run its own Save on the file): with one conflict left, Ctrl+S writes the file with the open conflict as markers and leaves it `UU`; deciding the last one, *Save and Stage* then finishes the merge (no `MERGE_HEAD`, a clean status, the merge commit holding `ONE-T` … `FIVE-T`). With every conflict resolved, Ctrl+S stages the file, the tab *Merge README.md* goes and the merge commit holds the merged file. The control: with every conflict resolved, another program writes the file; Ctrl+S and then *Save and Stage* leave its text, the file still `UU`, and VS Code shows *was resolved or changed since the merge view opened*. Red on a7d82f28: Ctrl+S reached VS Code's frame in all three, and before that assertion was added the key wrote nothing (the file still git's conflict) and staged nothing. The page's own write turns its write controls off and puts the reason in their tooltips (REQ-DIF-118) until the rescan ends, which is after the file is written. The tests find a button by its tooltip, so a click waits until the button has its own one.

Saves VS Code makes of the file under merge. Each checks that nothing is staged and the merge is not continued (`UU README.md`, `MERGE_HEAD` still there). README.md's own text tab, a line *added in the tab* typed at its top and saved with Ctrl+S: the view takes the saved text, its two conflicts open and the line at the top of the merged column; *Accept All Theirs* and *Save and Stage* then finish the merge, the merge commit holding the line. The same line saved with *File: Save All Files* from the palette, the merge view in front: the view takes it the same way. The project's negatives (review of 74f3674b): the first block's `<<<<<<<` line deleted in the tab and saved: the view asks *was edited after git wrote the conflict* and *Open the File* closes it, the file as saved (red on 03b0e465: the view resumed it, the stray `=======` and `>>>>>>> other` lines as merged text, no question); `>>>>>>> other` typed on a line of its own after `scratch` in the merged column, *Accept All Theirs*, *Save and Stage*: the modal *The result still contains conflict markers* names *Line 2 of README.md*, *Continue* leaves the file as git wrote it (red on 03b0e465: no question, Save and Stage went ahead); a merge made with `conflict-marker-size=10` (`.git/info/attributes`) opens with no question, git's own 10-character file being the conflict git wrote (cova: before, the redo wrote 7-character markers and the case answered *Use the Merge View*), and with the line saved in the tab the view takes the saved text, its two conflicts open and nothing staged; *Accept Theirs*, *Deny Yours* and the view's *Save* then write the conflict left open with 10-character markers and no 7-character one (red before: the view found no 7-character block, asked, and its modal kept the tab from the click); closed and opened again it resumes with one box, the typed line and `ONE-T` kept, no question, and the last conflict's Theirs with *Save and Stage* finishes the merge, the merge commit holding the line and `ONE-T` … `FIVE-T`; a decision made in the view (Theirs taken, Yours denied) and the line saved in the tab: a warning asks, the view keeps its one open conflict without the line, its buttons are *Keep Merge View Decisions* then *Reload from File*, in that order (sav188 N1, red on 45c66793: *Reload from File* first), and after *Keep Merge View Decisions* its *Save* writes the decision with the open conflict as markers. Red on c81190c3 (the page's Ctrl+S in, the host's not): the view kept git's two conflicts without the line. Red on 74f3674b (the first host change): the marker-size save was staged and continued instead of asking, and the save over a decision reopened the view without asking. With `files.autoSave` `onFocusChange` (the user settings, restored after): README.md split beside the view, dirty, the focus in it (the case waits for the right group's editor to hold the focus and for the status bar to read *Ln 1, Col 1* after Ctrl+Home before it types: once, on a3964309, the Ctrl+Home sent right after *Focus Right Editor Group* was lost and the line went in at the end of the file; the case goes to that editor with a click, after the view's page has the focus, because VS Code gives a webview the focus late and could take it back from the editor); *Accept Theirs* in the page, then a click on the merge view's tab (about 55 ms later) moves the focus and VS Code saves README.md: a warning asks, the view still shows the take and no added line, nothing staged (red on 768147da twice: no question, the view reloaded over the take; a click inside the webview did not fire the onFocusChange save in this harness, so the tab header is clicked). The control above keeps a write by another program, which VS Code does not report as its own save, refused.

<a id="ut-cnf-047"></a>
## UT-CNF-047 — Save writes the open conflicts as markers, and the view resumes from that file

**Where:** `tools/merge3.test.mjs:451` · **Covers:** REQ-CNF-047

The merged editor's state in Node, as the page builds it. Two conflicts, the first decided (Yours taken, Theirs denied): `savedText` writes it as decided and the second between `<<<<<<< Yours` / `=======` / `>>>>>>> Theirs`, with `||||||| Base` and its base line under `diff3`; with none open it is the text as it stands (the control). Resumed from that file (`resumeModel`), in both styles and with a line typed outside the boxes, the text is the same, one box is open, conflict 1 over its base text `x2`, and deciding it there gives what deciding it in the first state gives. A file saved with nothing decided, a conflict with no base lines and a CRLF file each resume with the same text and boxes, and save again byte for byte. Not resumed (`null`): a file without markers, a block edited inside its markers, stages whose Theirs changed. Three cases, each a Save, a reopen from that file and a Save again giving the same text, the same open boxes and the same file, with one marker block per open box: a conflict over one blank base line, three cycles without gaining a line, then Yours gives `a`, `X`, `b`, `c`, `D2`, `e` (before, a blank line per cycle); blank base lines in LF and CRLF, add/add with and without a final newline, a conflict over the final newline and one after a last line with no final newline, LF and CRLF, and a conflict past an empty last line, each deciding Yours after the reopen as before it; a conflict at the end of a file with no final newline written after `d` on lines of its own (before, `d<<<<<<< Yours`, no block git or the view could find); text that came to share a line with an open box (Delete at its end, typing at either edge, Backspace at its start) kept on a line of its own and still there after the reopen and Yours (before, "keep me" and " // note" went into the `>>>>>>>` line and were dropped on resume). And 3 000 seeded random merges (blank lines, CRLF, no final newline, random decisions), every partial Save among them round-tripped the same way. The re-review: two open boxes brought onto one line (the line between deleted, then Backspace at the start of the lower one) are written as two blocks on lines of their own, resume as two open boxes over their own lines, and Yours on both gives `h`, `O1`, `O2`, `t` (before, `>>>>>>> Theirs<<<<<<< Yours` on one line, one block found, its markers resumed as merged text); two boxes with no base lines brought to one place round-trip as two blocks. Over blank base lines, with the line between deleted (the control, allowed): Backspace or Delete across a box's own empty line, typing on it, and a selection over it are refused, a whole line put in before it is allowed and round-trips; a box with no base lines after a box's empty last line is not brought onto that line (before, the two boxes shared one line and Save fused them). And 1 000 seeded merges (the first 1 000 of the 3 000 it began with, until flk117: 2.3 s alone, past the 5 s timeout under load) with the re-review's fuzz2 classes (CRLF, no final newline, blank-line bases, boxes at the start and end, all decision orders and Accept All against a line model of the merge, a Save and reopen at a random point, Undo of a decision giving the same Save, one to three edits at or between the boxes' edges, then a Save and reopen losing or gaining nothing but line breaks and no blank line), every kind (LF and CRLF, `merge` and `diff3`, none or some decided before the Save, each decision key, each edit place and each inserted text) reached at least 20 times: red on 27d6d598 and on the P5 commit bd256945. The third review: an open box over a blank line that became the last line (the line between it and a conflict past the end deleted) stays on that line when the lower conflict takes Yours first, typing elsewhere is taken, Save writes its block above `Oz`, and Yours then gives `first`, `second`, `O1`, `Oz`, as upper first and Accept All do (the controls); the file saved before the decisions, reopened, gives the same lower first (before, the box went to the end of `Oz`, every typed edit was refused, Save wrote the block below and Yours gave `OzO1`). A box put off its own line by hand (a state no edit reaches) does not stop a letter typed elsewhere. And 1 000 seeded runs, two tests of 500 from start seeds 1 and 2 (one test of 1 000 took 0.8 s with coverage and timed out under load) with the third review's fuzz3 classes (random edits, decisions, Undo and Redo, grouped or isolated in the history), after every step: a letter typed away from the open boxes is taken, Undo and Redo are not refused, Save writes one block per open box on lines of its own and resumes to the same text up to line breaks, each open box decided gives the saved file with that block resolved by hand; at the end Undo to the bottom gives the opening state and Redo to the top the last one. A state Undo or Redo returns to is checked once per run, two of 11 equally likely steps are meant for Redo, one with nothing to redo undoes instead, and every kind (each edit mode, take and deny on each side, Undo, Redo, grouped and isolated, LF and CRLF, each decision) must be reached at least 20 times in each test, so fewer seeds cannot leave one out. Red on 22231837 (5 decisions differing from the file by hand, all with a box past the end). A decision is defined by Save, the file Save writes at that moment with that box's block resolved by hand and read back. B6: two conflicts with no base lines at the end of a file with no final newline (the line `m` between deleted), LF and CRLF, saved, reopened (both boxes past the end), lower Yours first: Save then writes the upper block above `O2`, and upper Yours gives `h`, `O1`, `O2`, as in one sitting (before, `h`, `O2`, `O1`). B7: a box over a blank line, one with no base lines and one over the last line whose Yours is empty, the lines between deleted: Yours in all six orders and Accept All give `h`, `O1`, `O2` (before, `h\nO1O2\n` for the order 3, 2, 1). P6: Accept All Yours where a conflict with no base lines stands above one over the last line whose Yours is empty gives `keep`, `O1`, LF and CRLF, each resolved box holding the text it took, and one by one in either order the same (before, on main too, `keepO1\n`). N1: the first conflict covering all the text left decided to nothing, Save writes the second block alone and Yours gives `O2` (before, `\nO2`); N3: Accept All Yours over a delete/modify conflict and one over an empty last line gives the file resolved by hand, `h` (before, `h\n`); N6: Accept All over two conflicts with no base lines at one place records each box over its own side (before, both over `O1`). And the review's exhaustive probe, bounded: eight conflict shapes (a blank base line, one line, two lines with a blank edge, two blank lines, no base lines, delete/modify, a blank line deleted) in every pair, LF and CRLF, with and without a first and a last line and a final newline, the text between them kept or deleted in each of three ways; in each state every outcome (Yours, Theirs, both, neither) of every box in every order: after each decision the Save resolved by hand equals the first Save resolved by hand, and the end text equals it; every fifth run also reopens the half-way Save and finishes there with the same text, and Undo gives the state before the decisions exactly; Accept All Yours and Theirs equal the first Save with every block that side; and 12 seeded three-conflict shapes, a quarter of their outcomes, the same (more than 80 000 runs). Red on f1ed823e: B6, B7, P6, N1 and the probe (failures from its first states). With the caret where Next conflict puts it (the box's start), Yours keeps it at the start of `O1`, and a letter typed there goes before `O1` (before, the caret went to the end of `h`); over a blank line whose Yours starts with a blank line, the caret at the start of the line below stays on it; a letter typed at the end of the line above a box or at the start of the line below it, then Accept All at once (inside CodeMirror's 500 ms undo group), is still there after one Undo (before, the typing was undone with it); 200 decisions one by one in a 10 000-line file keep less than 40 MB more heap after garbage collection, about 1 MB (before, +126 MB, each decision's text a slice of the whole new text). Red on 19a6978a: the three. Two boxes brought together (the line between deleted), Accept All Theirs with the caret at the second's start keeps it at the start of `T2` (before, at the first box's start, the two decided as one change); a box over no lines, a blank kept line and a box: Accept All Yours gives one change per box, the blank line's break in neither, and the caret below it stays (before, 14 for 15); a letter typed beside a box whose side taken is empty, on a box's edge (it then gets a line of its own), and on the box's line before Resolve Automatically, then the decision at once: one Undo takes back the decision alone, a second the letter (Accept All and Resolve Automatically are isolated in the history). Red on f05ee539: both cases. With the clock set by hand (`Transaction.time`, the letter 400 ms from the decision, inside CodeMirror's 500 ms group), a letter at the end of the line above, on either edge of the box and at the start of the line below: Yours taken, the letter, Theirs denied, one Undo takes back the resolving decision alone; Accept All Yours, then the letter, one Undo takes back the letter alone (every resolving decision isolated in the history, before and after). Red on d05bbdd0: both, on the box's edges. B2: a file is the conflict git wrote when its marker shape (each marker line cut to its marker, CRLF read as LF) equals the same merge redone by `git merge-file`, whatever the labels; an edit inside a block still differs, and a line of eight `=` or `<` is content. At a `conflict-marker-size` of 9 git's 9-character markers and the merge redone with `--marker-size=9` compare equal, and a 7-character line is content (red first: read at 7, git's untouched file looked edited, measured on git 2.56). At a size of 10: `parseConflicts` finds git's two 10-character blocks and no 7-character one, the untouched file resumes with both boxes open, and `savedText` writes the open conflict as `<<<<<<<<<< Yours` / `|||||||||| Base` / `==========` / `>>>>>>>>>> Theirs`, which resumes at 10 with one box open and not at 7 (red first: no block found at 10).

<a id="it-cnf-047"></a>
## IT-CNF-047 — the merge view resumes from its own partial Save

**Where:** `tests/integration/default/merge-view-actions.test.ts:799` · **Covers:** REQ-CNF-047

A real two-conflict merge, the page's messages posted by the test. *Save* with the first conflict resolved and the second as markers (what the page's Save sends) writes that text and leaves `m.txt` unmerged; reopening the merge view asks nothing and hands the page the file to resume from, `diff3` off. The repro, and the control: a file saved as before the fix, the open conflict as its base text and no markers, still asks *was edited after git wrote the conflict*, and *Open the File* leaves the view closed; on the code before 8 A the first case asked the same. With `merge.conflictStyle=diff3` the page is told to write the base too.

<a id="e2e-cnf-047"></a>
## E2E-CNF-047 — Save in sight writes the open conflicts as markers, and the view resumes from them

**Where:** `tests/ui/merge-view.test.js:502` · **Covers:** REQ-CNF-047, REQ-CNF-043

E2E-CNF-040's fixture as a cherry-pick (`git cherry-pick other`). With both conflicts open, *Save and Stage* leaves the file with git's markers. *Accept Theirs* and *Deny Yours* resolve the first conflict; the toolbar then has *Save* as a button of its own, and a click writes `scratch`, `ONE-T`, `two`, `THREE-T`, `four`, then the second conflict as `FIVE-O` / `=======` / `FIVE-T` between markers, and leaves `UU README.md`. The tab stays open after the Save; its *Cancel* closes it and no dialog comes up (on 11e22163 the Save closed the tab, so there was no Cancel to click). *Open in Merge View* again opens the view with one box, *1 conflict left*, and the merged text starting `scratch`, `ONE-T`, `two`, `THREE-T`, `four`. Before 8 A the Save was only in the caret's menu, wrote the base text `five` for the open conflict, and reopening asked whether to start over.

<a id="e2e-cnf-046"></a>
## E2E-CNF-046 — the merge view coloured by kind, a conflict in the merge editor's orange

**Where:** `tests/ui/merge-view.test.js:296` · **Covers:** REQ-DIF-105, REQ-CNF-040, REQ-CNF-041

E2E-CNF-040's fixture, in the window's default theme (Dark 2026). Each colour is compared with a probe painted from the theme variable that should give it, and each of those variables must be set. The CONFLICT box's border is `mergeEditor.conflict.unhandledFocused.border` and its title `editorWarning.foreground`; an open conflict's line on the left side (`FIVE-O`) carries a 3 px bar in the conflict colour and a conflict band is outlined in it; ours' `three`, where the merged text took theirs' `THREE-T`, carries the modified bar; the change map's conflict marks are `mergeEditor.conflict.unhandled.minimapOverViewRuler`, and `FIVE-O`, in an open conflict, has no character marks. Denying both sides of the first conflict leaves nothing in the merged text there, so `ONE-O` is only on the left side and must carry the added bar; resolving the second conflict to theirs makes `FIVE-O` a changed line with its `O` marked. Before the change the box's border was the error colour (`rgb(241, 76, 76)` against `rgb(255, 166, 0)`). The conflict colour's variable keeps the dots of its id (`--vscode-mergeEditor-conflict.unhandledFocused.border`), so the probe goes through `CSS.escape`. With `E2E_SHOTS` set to a folder, a second case saves the view in Dark 2026, Light 2026 and Dark High Contrast (skipped otherwise).

<a id="e2e-cnf-045"></a>
## E2E-CNF-045 — the merge view scrolls its columns level, across a CONFLICT box

**Where:** `tests/ui/merge-scroll.test.js:124` · **Covers:** REQ-DIF-053, REQ-CNF-040

case in a real window. A 120-line file in which both sides replace lines 41–70 by three lines of their own, so the merged column shows one CONFLICT box for thirty base lines. A column is scrolled until a chosen line (or the box) is at the middle of its text area (`clientHeight`; the box would include a horizontal scrollbar), after a synthetic wheel event so it leads, and what sits at the middle of the others is read off the page (`elementFromPoint`): the line's text, or the box, and how far its centre is from the middle. A fourth case wheels the merged column for real (WebDriver's wheel input), three times, and checks that it stays where the wheel left it for a second (nothing drives it back) and that the sides face the same line within one. A fifth case scrolls the right column to line 95 and presses *Base*, then scrolls it to line 100 and presses *Merged*, and reads the column just shown without scrolling anything: a hidden column (`display: none`) has no scroll position, so it missed the syncs while it was hidden and has to be put level when it is shown. Measured with a 19.6 px line:

| Source centred on | Left on main | Left now | Merged on main | Merged now | Right on main | Right now |
|---|---|---|---|---|---|---|
| right: T2, its change | O2, 0.4 px | O2, 0.4 px | "line 85": the box far above | the box, 0.7 px | source | source |
| right: line 95, after the box | line 95, 0.1 px | 0.1 px | "line 110": 15 lines low | line 95, 0.0 px | source | source |
| merged: the box | O1, 10 px | O2, 0.6 px | source | source | T1, 10 px | T2, 0.6 px |
| merged: line 100 | — | 0.05 px | source | source | — | 0.05 px |

The wheel case on main left O2 and T2 opposite the merged column's line 79. Each case passes within 2 px, and the first four fail on main (the control). The fifth fails on main with the base column at `scrollTop` 0, "line 12" at its middle; with only the *Base* half of the fix the merged column, shown again, still faces line 95 instead of line 100.

```mermaid
flowchart LR
  A["Right column: line centred"] --> B["Sync through the alignment"]
  B --> C["Left middle: same line within one line"]
  B --> D["Merged middle: the box, or the same line"]
```

<a id="ut-cnf-020"></a>
## UT-CNF-020 — conflict markers, as git actually writes them

**Where:** `tools/merge-view.test.mjs:23` · **Covers:** REQ-CNF-020

The marker parser, on text copied from real merges. A default-style block has no base and gives ours, theirs, labels and line range. A diff3 block also gives the base. A block that never closes is skipped, not guessed. Several blocks in a file are all found. A marker is read only as git writes it, seven characters then a space or the line's end (auditfix3, e8): with an RST underline `==========` in yours and `>>>>>>>>>>` in theirs, both stay content and Accept Yours keeps all three of yours' lines (before the fix it kept one); CRLF markers are still read, and `<<<<<<<<<<` opens no block. The three sides are fetched from `:1:`, `:2:`, `:3:` of the index. A resolution taken from a command's arguments is one of the five by value only (`isResolution`: not a differently cased name, a number, an array or an object whose string is one), and each of the five resolves a diff3 chunk to its own lines.

<a id="it-cnf-020"></a>
## IT-CNF-020 — conflict decorations while typing

**Where:** `tests/integration/default/conflict-commands.test.ts:759` · **Covers:** REQ-CNF-020

A shell script with a line that starts `<< EOF`, which passes the cheap "could hold a marker" test, is opened and typed in five times. git is asked for the file's `conflict-marker-size` once, when the editor opens (the control), and not on any keystroke; after a `.gitattributes` is written, it is asked again. Before rel1117, every keystroke ran `git check-attr` (6 runs for 5 keystrokes).

<a id="it-cnf-003"></a>
## IT-CNF-003 — accepting one side of a conflict

**Where:** `tests/integration/default/conflict-commands.test.ts:21` · **Covers:** REQ-CNF-003 (its Tests line, and REQ-GIT-013's); the block's `@covers` is REQ-CNF-003, REQ-CNF-002 and REQ-TST-054. Until 2026-10-08 the block was titled IT-CNF-020 and traced to REQ-CNF-020 (in-editor markers), which it does not test

This suite drives the real commands **Accept Yours**, **Accept Theirs** and **Filter by conflicted file** against a real merge conflict on `both.txt`. A control first runs **Accept Yours**, **Accept Theirs** and **Resolve Conflicts…** on a clean repository and shows that they do nothing, so "did not throw" proves nothing; **Resolve Conflicts…** is not driven against a conflict. Each accept command is given a single conflicted row, so the acceptance of REQ-CNF-003 (several files at once) is not exercised. Then: Accept Yours leaves `mine`, the conflict markers gone and no unmerged entries; Accept Theirs leaves `other`; the filter shows only the conflicted file and is turned off by running the command again. It leaves the `other` branch deleted afterwards. The conflictsafe cases (audit area e): a hand-edited conflict asks before Accept Theirs, naming the file; declined, the edit and the unmerged entry stay, and a copy is in the object store; confirmed, theirs is taken (on main it was replaced unasked and unrecoverable). An untouched conflict is taken without a question (the control). A stale row whose file was resolved, staged and edited again is left alone with a message, "1 file is no longer conflicted" (review 6). With `core.autocrlf=true` (the file on disk asserted to have CRLF, the control) an untouched conflict is still taken without a question (review 4; before, it asked). With `conflict-marker-size=10` (`.git/info/attributes`, git's 10-character markers asserted, the control) an untouched conflict is taken without a question too (red before: it asked, `merge-file` redoing the merge at 7). Declined, no copy is written and no backup ref is made; confirmed, the copy is in the object store under one dated `refs/gongjubao/backup/<ms>-<n>` ref (backupref; before, both were made before the question). Keep Deleted on a hand-edited `UD` file asks, deletes on Replace and keeps a copy. Accept Theirs on a submodule pointer conflict, from its row in Changes, stages theirs' commit id (on main ours was staged); the fixture's two submodule tips diverge, since one an ancestor of the other merges by fast-forward. In the `multiRoot` label (`tests/integration/multi-root/accept-cancel.test.ts`, rvwcancel): a conflict on `clash.txt` in two of the three repositories, both rows selected, Accept Yours with the executor's reviewer replaced by one at level `all` that cancels every page: exactly one page (the first repository's), both files still unmerged, nothing said (before, the second repository's page opened after the first was cancelled). In the same file, Accept Theirs over a changed file in two repositories: the first is resolved, the second changes while its question is open and stays, and the message names both. Cancel on the second question says where the action was done. Cancel on the first question stops it for both, with no message. K1 counts only the backup refs it made (against those present before it ran), and the suite drops `refs/gongjubao/backup/` after each case, with `dropBackupRefs` (the saves of IT-CNF-033, IT-CNF-043, IT-DIF-072 and IT-DIF-073, and K5 here, left refs that K1 then found). Those suites drop them in their teardown too. In an untrusted workspace Accept Yours, Accept Theirs, Keep Modified and Keep Deleted each show the refusal, with no question about a file that was edited by hand, and the file stays as it is and conflicted.

```mermaid
flowchart LR
  A["Merge makes both.txt conflict"] --> B["Run Accept Yours"]
  B --> C["File is mine, nothing unmerged"]
  A --> D["Run Accept Theirs"]
  D --> E["File is other, nothing unmerged"]
  A --> F["Run Filter by conflicted file"]
  F --> G["Only both.txt shown"]
  G --> H["Run it again, other rows return"]
```

**Accept Theirs on five files** (REQ-CNF-003's acceptance): a merge conflicting in five files; **Accept Theirs** on the five selected rows (clicked row and selection, as VS Code passes them) writes `other` into all five, leaves none unmerged, and stages all five.

**Accept Theirs** on a submodule that the other side deleted: with a changed, an untracked and an ignored file in it, one question names the submodule and its work, and Cancel keeps the files and the conflict. A submodule that git cannot read is not deleted. After **Delete** the folder is gone. A submodule without work goes with no question (the control). Before the correction, all went with no question.

An edit of an already changed file of the submodule, made while the question is open, stops the delete. When the chosen side has a file in the place of a submodule, `git checkout` deletes the folder: the question comes first, and it says that the commits go too when the repository is in the folder itself.

A folder without `.git` in the place of the file: an edit one folder deeper during the question stops the delete. A clone deeper in the folder, or in a submodule: nothing is asked or deleted, and the message names the clone. A repository in the folder itself with no work in it: the question comes, and says that its commits go.

<a id="ut-cnf-021"></a>
## UT-CNF-021 — one set of lens actions, not two

**Where:** `tools/merge-view.test.mjs:252` · **Covers:** REQ-CNF-021

The rule for whether this extension draws CodeLens: it stands down while the built-in `merge-conflict.codeLens.enabled` is true and contributes when it is false (the control). The function takes one argument, the setting, and the setting name is `merge-conflict.codeLens.enabled`. The four lens titles are Accept Yours, Accept Theirs, Accept Both and Open in Merge View (DESIGN.md D1).

<a id="ut-cnf-030"></a>
## UT-CNF-030 — the framing says which operation, in that operation's words

**Where:** `tools/conflicts.test.mjs:183` · **Covers:** REQ-CNF-030

Cherry-pick names the commit ("Conflicts during cherry-picking commit abc1234") and revert names the author. The unstash sentence names the stash. Merge, cherry-pick, revert and rebase give four different sentences. The rebase sentence, the "Rebasing feature from main" / "Already rebased commits" pane titles, the stash pane titles (`paneTitles`' default), the "Rebase Merged with Conflicts" title and the "Uncommitted changes that were saved before rebase have conflicts with files from main" sentence are the verified wording. A further case: `notedSource` names a noted source only while every conflicted path is one it left, and `sourceFraming` renders the unstash and the restore sentence. `paneTitles` is keyed by git's side: rebase gives ours "Already rebased commits" and theirs "Rebasing feature from main"; unstash "Local changes" / "Changes from stash"; a pull's restore "Changes from remote" / "Your uncommitted changes"; a checkout's restore only theirs; a merge nothing.

<a id="it-cnf-030"></a>
## IT-CNF-030 — an unstash conflict names the stash

**Where:** `tests/integration/default/conflicts.test.ts:231` · **Covers:** REQ-CNF-030

The unstash case of the planned per-operation test. A stash of `u.txt` conflicts with a commit made after it; **Unstash** (`gongjubao.showStash`, choosing the stash, **Apply Stash**, **Working tree only**) stops with `u.txt` unmerged and the stash kept. **Resolve Conflicts…** then reads "Conflicts during unstashing <the stash's commit, 12 hex digits>" under the title "Unstash Merged with Conflicts". The control: the same kind of conflict on `v.txt` made by `git stash apply` outside the extension keeps "Merge conflicts detected. Resolve them before continuing.", so the wording can only come from the noted apply (and a note for `u.txt` does not label `v.txt`). The first case also opens the merge view on `u.txt` and finds the headings "Local changes" and "Changes from stash", the stash one after the side's name ("Theirs · Changes from stash"). A third case resolves an Unstash conflict on `w.txt`, then makes a second one on the same file with `git stash apply`: the generic sentence again, because the note is dropped once nothing is conflicted (fails without that, measured). Each case clears the stash list after itself. The other operations' cases are still planned (table below).

<a id="it-cnf-021"></a>
## IT-CNF-021 — the conflict lenses, and Resolve Chunk

**Where:** `tests/integration/default/conflict-commands.test.ts:628` · **Covers:** REQ-CNF-021

A real cherry-pick stops on `pick.txt`, and each case opens it through `shownAsOnDisk`, which waits for the editor's document to hold what git wrote (VS Code opens an editor on a document it still holds with the loaded text and reloads it afterwards, and a lens read before that reload was refused as drawn for an earlier version). With `merge-conflict.codeLens.enabled` at its default this extension's lens provider returns none for the file. With it set to false (Global, restored after) it returns one set: Accept Yours, Accept Theirs, Accept Both, Open in Merge View. Running Accept Theirs' own command with an action that is not a resolution leaves the markers in place and does not throw (the control; the old code threw, measured); running it as the lens gives it leaves the document reading `theirs`. A second case (auditfix3, e8): the lens is read, the whole document is replaced by another conflict block starting on the same line, and the stale lens's command is run; the document must be unchanged. The lens carries the document version, and before the fix it resolved the new block. A third: with `pick.txt conflict-marker-size=10` (`.git/info/attributes`, git's 10-character markers asserted, the control) and the built-in lenses off, the four lenses are offered and Accept Theirs leaves `theirs` (red before: no lens within 10 s, the provider read 7-character blocks only). The tints follow the same `chunks` and are not checked here. A last case hands Resolve Chunk, through `documents.open`, a document VS Code closed (`closedDocument`) that shows a block on line 0 while the file now has it on line 2: the action reads the open document, finds no block on line 0, and changes nothing (red without `liveDocument`: the file's first lines were replaced by the closed document's block). In an untrusted workspace a press on the lens changes nothing in the document.

<a id="it-cnf-031"></a>
## IT-CNF-031 — Continue, against a real conflict

**Where:** `tests/integration/default/conflict-commands.test.ts:575` · **Covers:** REQ-CNF-031

A real cherry-pick stops on `pick.txt`. **Continue** with the file unresolved leaves `CHERRY_PICK_HEAD` in place and warns "… is unavailable: 1 unresolved file". After the file is written and staged, **Continue** finishes the cherry-pick: `CHERRY_PICK_HEAD` is gone, the last commit is the picked one and `pick.txt` keeps the resolution. Measured beforehand (git 2.56): `cherry-pick --continue` and `rebase --continue` open no editor without a terminal, so the command cannot hang on one.

<a id="ut-cnf-031"></a>
## UT-CNF-031 — Continue waits until nothing is unresolved

**Where:** `tools/conflicts.test.mjs:241` · **Covers:** REQ-CNF-031

`canContinue` is false with one unresolved file and the tooltip reads "1 unresolved file" (or "9 unresolved files"). With zero it is true and there is no tooltip.

<a id="ut-cnf-032"></a>
## UT-CNF-032 — the Resolve Conflicts row and its wording, from the state

**Where:** `tools/conflicts.test.mjs:548` · **Covers:** REQ-CNF-032

`actionRow` gives *Resolve Conflicts — 3 files* (and *— 1 file*) whenever a file is conflicted, whatever the operation, an unstash's (none) included, and no row with neither a conflict nor an operation. The control: on the code before the function does not exist and the file fails to load.

<a id="it-cnf-032"></a>
## IT-CNF-032 — Resolve Conflicts, the first row of the Changes tree

**Where:** `tests/integration/default/resolve-row.test.ts:119` · **Covers:** REQ-CNF-032

The control: with only an ordinary change the tree's first row is a section, not an action. A merge conflicting in `a.txt`, `b.txt` and `c.txt` puts *Resolve Conflicts — 3 files* first (after the operation header, REQ-CNF-035, which the case steps over); its tree item has no checkbox, a codicon, and an accessible label starting with the row's text with the role `button`. Running its command opens the merge view on `a.txt`. Failed on the code before (no such row).

<a id="e2e-cnf-032"></a>
## E2E-CNF-032 — Resolve Conflicts, the first row of the Changes tree

**Where:** `tests/ui/resolve-row.test.js:33` · **Covers:** REQ-CNF-032

In the rendered Commit window, a merge conflicting in `one.txt` and `two.txt`: the Changes view's first row after the operation header (REQ-CNF-035) reads *Resolve Conflicts — 2 files*, and a click on it opens the merge view whose page holds `one.txt`.

<a id="ut-cnf-033"></a>
## UT-CNF-033 — with no conflict left, the row is the operation's Continue

**Where:** `tools/conflicts.test.mjs:564` · **Covers:** REQ-CNF-033

With no conflict, `actionRow` gives *Continue Rebase*, *Continue Merge*, *Continue Cherry-Pick* and *Continue Revert*, and nothing for a bisect. `continueArgs` gives `rebase --continue`, `cherry-pick --continue`, `merge --continue` and `revert --continue`; nothing for a bisect or no operation. Every Continue runs with `GIT_EDITOR=:`. `rowsNeedingEditor` names the `reword`, `squash`, `fixup -c` and `merge -c` rows still to come or being carried out, and not `pick`, `edit`, `exec`, a plain `fixup`, `fixup -C`, `merge -C` or a commented row. Given the held plan's todo, it leaves out the plan's own rows, matched by verb and hash prefix, and still names a row added since.

<a id="it-cnf-033"></a>
## IT-CNF-033 — after Save and Stage the next conflict, then Continue

**Where:** `tests/integration/default/resolve-row.test.ts:147` · **Covers:** REQ-CNF-033

The page's Save and Stage is posted to the host as the page posts it. A merge conflicting in `a.txt` and `b.txt`: the row opens `a.txt`, Save and Stage stages it and opens `b.txt`, with one merge panel created for both; after the second the merge continues by itself (REQ-CNF-050, D1 B): no `MERGE_HEAD` and a HEAD with two parents, with no click, and the row goes. Cancel in `b.txt` leaves `a.txt` staged, `b.txt` unmerged and the row on *1 file*. A rebase of two commits onto a branch that changed all three files stops on the first in `a.txt` and `b.txt`: the walk stages both and the rebase continues by itself, applying the first commit and stopping on the second's conflict in `c.txt`, the row back on *Resolve Conflicts — 1 file*. After the end of the rebase the row is gone, and a `REBASE_HEAD` that stayed (git before 2.98 leaves it; the test writes it) does not bring it back. Failed on the code before. The merge commit's message has no comment lines (`commit --no-edit` kept `# Conflicts:`). The rebase case is a control: tier 2 runs with `GIT_EDITOR`, `EDITOR` and `VISUAL` set to `false`, so a Continue that opens an editor fails here (it did on 76aff8ad) rather than passing on the caller's `GIT_EDITOR=true`. the merge view opened on `a.txt` by the file's own command (no walk argument, as a conflicted file's row opens it) walks the same way: Save and Stage stages `a.txt` and opens `b.txt` in the same tab, and the merge finishes by itself after the second (on main the view closed after `a.txt`). Save and Stage for `a.txt` posted again once `b.txt` is open is dropped: `b.txt` stays unmerged with its conflict and the walk stays on it (on 76aff8ad `b.txt` got `a.txt`'s text, staged). A second Save and Stage sent while the first is still being written (held on its markers question) is dropped too: `a.txt` stays unmerged and unwritten by it, the view stays on `a.txt` (on 76aff8ad the second click staged `a.txt` and moved on). The rebase case goes on to the last commit's conflict, walks it, the rebase ends by itself, and the row goes though git left `REBASE_HEAD` (on d840dcd1 Continue Rebase stayed); that `REBASE_HEAD` is asked of git (`rev-parse --verify`), since a reftable repository keeps it as a ref and `sha256Reftable` failed on the file check. A rebase planned in the rebase editor (its `edit` stubbed with `drop c1`, `pick c2`, `reword c3` and a message) stops on c2's conflict; after Continue the last commit carries the planned message (on d840dcd1 it kept `c3`); a rebase started with `git rebase -i` and a `reword` left is not continued, the warning naming the row and `git rebase --continue`, the rebase still in progress and the resolution kept (on d840dcd1 it was continued and the reword skipped). A planned rebase that stopped is aborted and the same rebase started again by hand at once, with a `reword` of its own: Continue is refused and names the reword, and no commit takes the old plan's message (on 4abdafad the old plan answered the new rebase). With `a.bin`, `b.txt` and `c.bin` conflicted (binary), the row passes over `a.bin` with its warning and opens `b.txt`; after Save and Stage `c.bin` is passed over too and the conflicts list opens on the two binary files (on 76aff8ad the row opened nothing). `continueOperation` and `resolveConflicts` with `/etc`, a closed repository, a relative path, `-c`, 42, an object and the root with a trailing slash leave the merge in progress and show nothing; named by its own root, Continue finishes it (on 76aff8ad `/etc` continued the merge).

<a id="ut-cnf-034"></a>
## UT-CNF-034 — the Conflicts section at the top of Changes, and its rows' actions

**Where:** `tools/conflicts.test.mjs:613` · **Covers:** REQ-CNF-034

1 A. From `git status` records, every unmerged file is in a Conflicts section built first, above Staged, and Unstaged keeps only the ordinary change; with nothing unmerged there is no such section. A content conflict's row offers Open in Merge View, Accept Yours and Accept Theirs (icons `git-merge`, `all-left`, `all-right`), one with a deleted side (`file.conflicted.deletion`) Keep Modified and Keep Deleted; with `merge.incomingSide` on the left the two Accept icons swap. `keepSide` gives git's side per kind: deleted by you keeps theirs for Keep Modified and ours for Keep Deleted, deleted by them the other way round, both deleted only Keep Deleted, and a content conflict neither. Failed on the code before (no Conflicts section, no conflict row actions).

<a id="it-cnf-034"></a>
## IT-CNF-034 — the Conflicts section at the top of Changes

**Where:** `tests/integration/default/conflict-section.test.ts:61` · **Covers:** REQ-CNF-034

A merge conflicting in `one.txt` and `two.txt` (both modified) and `gone.txt` (deleted by them), with `other.txt` edited: the page's first section is Conflicts (3), then Unstaged with `other.txt` alone; the rows' view items, screen-reader names (*both modified*, *deleted by them*) and action tables are as REQ-CNF-034 says. With `one.txt` and `two.txt` selected, Accept Theirs from `two.txt`'s row context stages theirs for both; Keep Modified as `gone.txt`'s page action keeps ours and resolves it, and the section goes. After the last one (Keep Modified) the merge is still in progress (`MERGE_HEAD`) and the page's first rows are the operation header and Continue (14 B: Accept and Keep never continue by themselves; the case failed with Accept continuing the operation). Keep Deleted stages the deletion. The Conflicts section has no box (`mark` null) while `one.txt` keeps its own, and a toggle sent for the section anyway leaves all three files unmerged. Failed on the code before: no `section.conflicts`; the section's box on 7676f557.

<a id="ut-cnf-035"></a>
## UT-CNF-035 — the operation header says what is in progress, how far

**Where:** `tools/conflicts.test.mjs:664` · **Covers:** REQ-CNF-035

2 A. `operationHeader` gives *Cherry-picking <hash> · <subject>*, *Reverting <hash> · <subject>*, *Merging <other> into <branch>* and *Rebasing <branch> onto <other>* with *2 of 5*; with a part unknown a shorter pattern, never a hole. A Modify reads *Modifying <hash> · <subject>* with *2 later commits will be replayed onto it* (or *No later commits to replay.*) until its replay stops, then *Replay stopped at <hash> (1 of 2): <subject>*, its own `edit` step left out of git's count; a Drop *Dropping …* with the count as git has it. `sideNames` names what Accept Yours and Theirs take, the rebase inverted (REQ-CNF-004). `counter` reads only a positive whole number. A Modify's replay names Yours *work (rewritten) · <head>* (7); the header's glyph is `edit` for a Modify, `trash` for a Drop, `git-merge` otherwise (9); the header's only row action is Abort, drawn as the word *Abort* on a secondary button (10); a conflict row's label keeps `flex: 0 1 auto` so the name stays before the type (3). Failed on the code before: there was no header; the review's cases on 7676f557.

<a id="it-cnf-035"></a>
## IT-CNF-035 — the operation header at the top of Changes, and its Abort

**Where:** `tests/integration/default/conflict-section.test.ts:130` · **Covers:** REQ-CNF-035

A cherry-pick stopped on a conflict: the page's first row is the header, *Cherry-picking <hash> · Theirs: one line*, with Abort… as its action; the Accept row actions are titled *Accept Yours (main · <HEAD>)* and *Accept Theirs (<hash> · Theirs: one line)*. Abort… from the page asks the existing confirmation (*Abort Cherry-Pick will …*); declined, the cherry-pick goes on; confirmed, `CHERRY_PICK_HEAD` is gone and so is the header. A rebase of `topic`'s two commits onto `main` stopped on the first: *Rebasing topic onto main*, *1 of 2*. Failed on the code before: no header row.

<a id="ut-cnf-036"></a>
## UT-CNF-036 — staging a conflicted file that still has conflict markers asks first

**Where:** `tools/conflicts.test.mjs:726` · **Covers:** REQ-CNF-036

15 A. `markersLeftQuestion` asks *README.md still has 2 conflict markers. Stage it anyway?* for one file (*1 conflict marker* for one block), and *2 files still have conflict markers: a.txt and b.txt. Stage them anyway?* for several; a path's newline is shown escaped. Failed on the code before (no such question).

<a id="it-cnf-036"></a>
## IT-CNF-036 — staging a conflicted file that still has conflict markers asks first

**Where:** `tests/integration/default/conflict-section.test.ts:237` · **Covers:** REQ-CNF-036

15 A. The merge of IT-CNF-034, `one.txt` and `two.txt` holding git's conflict blocks. Ticking `one.txt`'s box asks *one.txt still has 1 conflict. Stage it anyway?*; declined, `one.txt` stays unmerged; with Stage Anyway it is staged as it is, markers in the index. Stage on a selection of both asks once, naming both; Open in Merge View opens one merge view panel and stages neither. The control: `one.txt` rewritten by hand without markers is staged from its box with no question. Cases one and two failed on the code before (staged at once, no question). With `one.txt conflict-marker-size=10` (`.git/info/attributes`, the merge made again, git's 10-character markers asserted, the control) ticking its box asks the same question and declined leaves it unmerged (red before: no question, the file staged with its markers). When the merge itself adds `one.txt conflict-marker-size=10` (rel1117 N1), git (merge-ort) writes markers that check-attr then reads as 10; ticking the box still asks. So does a merge where base and HEAD set `m.txt` to 10 and the incoming branch drops the size or sets 12: git writes 10, check-attr then reads 7 or 12. The guard counts blocks at the widths written in the file (red before, each case: nothing was asked).

<a id="ut-cnf-050"></a>
## UT-CNF-050 — a Continue git refuses over unstaged changes names the files

**Where:** `tools/conflicts.test.mjs:257` · **Covers:** REQ-CNF-031, REQ-CNF-050

. Only a rebase is checked for unstaged changes before Continue (git 2.56 continues a merge, cherry-pick or revert in the same state); the read is `status --porcelain=v2 -z --untracked-files=no --ignore-submodules=all`, and its parser takes `1`, `2` (by the new path, the original path's field skipped even when it looks like a record) and `u` records whose working-tree column is not `.`, paths with spaces whole, and nothing else; git's "mark them as resolved using git add" line is recognised on stdout (where git writes it) and on stderr, and another error or no output is not. The message is DESIGN D7's *was not started … Nothing was changed.*: one file ("and d.txt has changes that are not"), three ("a, b, and c"), and three of five with the count as the list's last item ("f1, f2, f3, and 2 more", one "and"), and says what Stage and Continue and Stash and Continue do. The three ways on stage or stash exactly the named files after `--`: `add` takes them as they are (the executor's `GIT_LITERAL_PATHSPECS=1`), `stash push`, which runs with pathspec magic on, takes each as `:(literal)`, so a `*`, a leading `-` or a `:(glob)` in a name is the name; the stash keeps the index (`--keep-index`). The restore is the entry's index-to-worktree diff with every diff setting spelled out (`--binary`, no colour, external diff, textconv or renames, `a/` and `b/` prefixes, `--end-of-options`), applied with `git apply --whitespace=nowarn`; the manual command is that same diff (with `-U3`, which `diff.context=0` would otherwise drop) into the file `gongjubao-restore-<entry>.patch` of the git directory, and the apply of that file, each on its own line with `-C "<root>"`, without paths and `--end-of-options`, the revision quoted (`"<entry>^2"`). The operation inside a sentence is *the rebase*, *the merge*, *the cherry-pick* or *the revert*. A hostile name is shown escaped after the notification's own sanitising: `x](command:foo)` is no link, a bidi override reads `⟨U+202E⟩`, a newline `⟨U+000A⟩`. The restore command quotes the root and the revision in single quotes on Linux and macOS (`git -C '/work/my repo' … '0123456789ab^2' …`), so a root `/w/it's $(touch pwned) \`id\` $HOME` comes out as `'/w/it'\''s $(touch pwned) \`id\` $HOME'`, which `sh` reads back as exactly that root, nothing run; on Windows (`win32`) the double-quoted form, which PowerShell, cmd and Git Bash read, and no command for a root such as `C:/w/$(calc)`. The first two failed on the double-quoted form (4c572d2c).

<a id="it-cnf-050"></a>
## IT-CNF-050 — a refused Continue says why and names the files

**Where:** `tests/integration/default/continue-unstaged.test.ts:20` · **Covers:** REQ-CNF-050, REQ-APL-011

. A rebase of two commits stops on the first with `a.txt` and `b.txt` conflicted; both are resolved and staged with git. The control: Continue applies the commit and stops on the second. With an unrelated tracked file `d.txt` changed and not staged, git refuses `rebase --continue` with "You must edit all merge conflicts and then mark them as resolved using git add" (measured on git 2.56); the test asserts nothing was applied, the edit is left unstaged, and what Continue says names `d.txt` and is neither git's "mark them as resolved" nor "git exited 1". With `core.autocrlf=true` set after an LF commit and `d.txt` rewritten with CRLF, git before 2.98 refuses and the message names `d.txt` (`diff --name-only` listed nothing, and the user read "git exited 1"), and git 2.98 sees no change, so the commit is applied; with `d.txt` committed with CRLF and the attribute `text`, each git sees a change, and the message names `d.txt`; with `diff.autoRefreshIndex=false` and `d.txt` only touched, git continues and nothing is refused. The fallback: the check's read answered with nothing once (stubbed), so git runs and refuses on stdout, and the message still names `d.txt`. The same with `a.txt` edited again after its resolution was staged (`MM`). The two refusal cases fail on main, which said "Could not continue in workspace: git exited 1." (git writes its refusal to stdout); with the fix Continue reads the unstaged files first and does not run git.

<a id="it-cnf-051"></a>
## IT-CNF-051 — a rebase of several commits runs through once its conflict is staged

**Where:** `tests/integration/default/continue-auto.test.ts:146` · **Covers:** REQ-CNF-051

. A rebase of five commits stops on the first with `a.txt` conflicted; the merge view's Save and Stage (posted as the page posts it) stages it, and the rebase replays all five with no click and no notification: the branch is back, `topic 1` holds the resolution, and the status bar says *Continued the rebase in <repository>.* (on a53b1faa nothing said it). On main the rebase stayed stopped until Continue Rebase was clicked.

<a id="it-cnf-052"></a>
## IT-CNF-052 — Continue by itself, and the three ways on from a refusal over unstaged changes

**Where:** `tests/integration/default/continue-auto.test.ts:170` · **Covers:** REQ-CNF-050

A merge conflicting in two files: after the first Save and Stage the merge waits, after the second it makes the merge commit by itself. A rebase stopped on its first commit with an unrelated `d.txt` changed and not staged: the last Save and Stage runs nothing (HEAD and `d.txt` as they were) and the refusal names `d.txt` with the buttons *Stage and Continue*, *Show Changes* and *Stash and Continue*, and says Stash and Continue puts the changes back afterwards (the old names were cut off in the 460 px toast). *Stage and Continue*: `d.txt` goes into the replayed commit and the rebase ends, nothing left over, and *Staged your changes to d.txt and continued the rebase.* is said. *Stash and Continue*: `d.txt` stays out of the commit, the resolution goes in, `d.txt` is back unstaged afterwards and the stash list is empty, and the only other message is *Continued the rebase in workspace and restored your changes to d.txt.*. The same when the continue stops at the next commit's conflict: the edit is kept in one stash entry, and the warning reads, word for word, *the rebase stopped before its end. They are restored when the rebase finishes with Continue; if it ends another way, Copy Restore Command gives the command that restores only them.* with **Show Stash**, **Drop Stash** and **Copy Restore Command** (on f81b92bb no button and *did not finish*, on 946fe779 the command in the prose). Copy Restore Command puts the command on the clipboard and says so in the status bar; with the rebase finished in a terminal, which restores nothing, that command run from `sub/` restores `d.txt` outside it too. Then (each failed on 05f5cffc, where the entry stayed in the stash): after Stash and Continue stopped at topic 2's conflict in `c.txt`, the last Save and Stage of `c.txt` ends the rebase, `d.txt` is back ` M` with the edit, out of both commits, the stash list is empty and the only message is *Continued the rebase in workspace and restored your changes to d.txt.*, with no status bar message beside it; a manual Continue that ends it does the same; when topic 2 also changes `d.txt`, the restore does not fit, `d.txt` stays as HEAD has it, the entry is kept and the only message is the *could not be restored* warning with its three buttons; an entry dropped meanwhile (its commit still readable, the control) is not restored and nothing but the usual status bar *Continued the rebase in …* is said; Abort from Show Operation Actions: its confirmation ends *Your changes in the stash <entry> stay there.*; it aborts, restores nothing, keeps the entry and says *Aborted the rebase in workspace, so your changes were not restored: they are still in the stash <entry>. …* with **Drop Stash** and **Copy Restore Command** only (and no sentence in the confirmation), and a later rebase of the same branch that finishes with Continue does not restore it either. The same rebase aborted in a terminal and started again, then ended by Save and Stage, does not restore the old entry nor say anything of it: `d.txt` stays as HEAD has it and the entry stays (on 6effb826 it had the same id and was restored). After the kept-entry store is made again, as a window reload makes it (the test host's `reloadConflictMemory`), the last Save and Stage still restores `d.txt` and drops the entry, with the usual *Continued the rebase in workspace and restored your changes to d.txt.* (on 6effb826 the entry stayed in the stash). Skip Commit from Show Operation Actions at the last stop ends the rebase, restores nothing, keeps the entry and says *The rebase in workspace ended after a Skip, so your changes were not restored: they are still in the stash <entry>. …* with the same two buttons (the control: on main it ended in silence); the same when the Skip is of the second of three commits and the third applies cleanly (on feb91e2b *Skipped the last commit of the rebase*, though the last commit was applied). Stash and Continue at both stops of one rebase (d.txt, then a.txt) and the last Save and Stage: both files back, both entries dropped, and one message, *Continued the rebase in workspace and restored your changes to a.txt and d.txt.* (the control: two, one per entry). Drop Stash, confirmed, drops that entry and leaves another, unrelated entry. Neither Stage and Continue nor Stash and Continue adds the status bar's *Continued the rebase* beside its own message, nor does a restore that did not fit (on 946fe779 both). A rescan whose `status` is held while a second rescan replaces the repository objects answers with the state after a staged add, not the one copied from before, and no second `status` starts while the first runs (REQ-GIT-086; on ccda1732 the state went on the replaced object; before REQ-GIT-086 the second cancelled the first, and on 6f725b1b it returned at once with the old state, and the last Save and Stage read the conflict it had just staged and did not continue (once in two whole `default` runs; the failing waits now name what was said, the status, the stash and the extension's state). Under `diff.context=0` the restore of an edited line of a file the replayed commit adds still applies (on 946fe779 `git apply` refused the context-less patch and kept the entry). *Show Changes*: the Changes view is focused, nothing applied, `d.txt` unstaged and `a.txt` staged. On main the last Save and Stage only closed the view, so every case fails there. With *Stash, Continue, Restore*, a later commit that undoes part of the conflicted one leaves `f.txt` as HEAD has it (on 89a20c98 the pop undid the undo, ` M`); a later commit that edits the resolved line leaves `f.txt` alone (on 89a20c98 `UU`); a file the replayed commit adds, edited and not staged, comes back ` M`, an unstaged deletion comes back ` D`, an untracked file and another stash entry are untouched (on 89a20c98 `AA` and `D `); when the changes do not fit over a later commit that edits the same line, no file changes, the entry is kept and the warning names it (on 89a20c98 `UU`), with **Show Stash**, **Drop Stash** and **Copy Restore Command**; Show Stash runs `gongjubao.showStash`. Continue that stops at the next commit's conflict, then its *Resolve Conflicts* button, lists `c.txt` (on ae9e9c50 the button got the repository as it was before the continue's rescan and said there were no conflicted files). A stash push that made its entry and then failed (git 2.25 and 2.29 on a typechange, played by the real push answered with *error: t.txt: wrong type*) says *Could not stash your changes: … The stash <entry> was made all the same and may hold your changes staged; check the stash and the staged files before you continue.* with **Show Stash** and **Show Git Console**, which opens the console, and nothing is continued (on f81b92bb the entry went unnamed, no button). A step declined on its review page (the harness's `cancellingPages`, review mode *all*, Continue run from the palette and awaited; each case shows its page was reached): a declined `add` of Stage and Continue stages nothing and nothing more is said; a declined `rebase --continue` after Stash and Continue keeps the entry with its warning, and no *Could not continue* is said.

<a id="it-cnf-053"></a>
## IT-CNF-053 — the continue after the last file shows in the status bar while git runs, past the 300 ms clock

**Where:** `tests/integration/default/merge-view-actions.test.ts:448` · **Covers:** REQ-CNF-053

. `vscode.window.withProgress` (Window items, and when each one's task ended) and `showErrorMessage` are recorded in order. A merge conflicted in `m.txt`, and a pre-commit hook that holds the commit `merge --continue` makes 600 ms, inside git's run and past the clock (the clock starts when git does, after any review page): Save and Stage of the last file closes the view and starts the continue (`mergeEditor.continuing`); one item titled *Continuing the merge in <repository>…* shows, and the merge ends (no `MERGE_HEAD`). On bacf9ca6 there was no item. The same hook exiting 1: the item shows and has ended before *Could not continue in …* is said, and the merge is still there (red on 19283747, and on the first version of this change: the error came before the end). A rebase stopped at the conflict with another file changed: the continue asks about the unstaged file, answered after 600 ms; no item shows (red on 19283747: *Continuing the rebase in …* showed while the question waited).

<a id="e2e-cnf-033"></a>
## E2E-CNF-033 — Save and Stage opens the next file, then the merge continues by itself

**Where:** `tests/ui/resolve-row.test.js:106` · **Covers:** REQ-CNF-033

Continuing E2E-CNF-032 in the page: Accept All Theirs, then Save and Stage. `one.txt` is staged and the same tab now holds `two.txt` (one tab for it, none left for `one.txt`). The same on `two.txt` makes the merge commit with no click (REQ-CNF-050, D1 B: no `MERGE_HEAD`, HEAD with two parents) and the row goes.

<a id="it-cnf-044"></a>
## IT-CNF-044 — every merge column is coloured as the editor colours the file

**Where:** `tests/integration/default/merge-colours.test.ts:18` · **Covers:** REQ-CNF-044

The test plays the merge view's page: the panel's message handler and its `postMessage` are captured as it is created, and the generation is read from the page's HTML. For a conflicted `m.ts`, the left side (stage 2, served as an `gongjubao-git` document), the merged text (its own text, coloured in the file's language through `TokenService.tokensOfText`), the right side (stage 3) and the base (stage 1) each get colours for the `const` line. A column past the last, a pane given as a string and another render's generation get nothing. The control: the same conflict in `m.txt` is answered with no spans. Each case waits for the page's first `edit` before it asks, because the host knows the merged text only from it: run after IT-DIF-058, which switches the theme, the page loaded later and pane 1's request found an empty merged text (4 runs in 4 failed before the wait, the label's own order). A wait that runs out names what the window held: how many panels were created and whether the one listened to was disposed or is still the view's, its visibility, column and HTML length, what the page sent, the window's focus and its tabs; a page that spoke logs how long it took (about 100 to 280 ms in the full label). Twice in the full label the page did not speak in 30 s, both cases one after the other.

<a id="e2e-cnf-044"></a>
## E2E-CNF-044 — every merge column is syntax-coloured, and follows the theme

**Where:** `tests/ui/fresh/side-by-side-colours.test.js:244` · **Covers:** REQ-CNF-044

In the fresh window, a TypeScript file conflicted between two branches, opened through VS Code's *Resolve in Merge Editor* (which GongJuBao takes over there). Each of the three columns shown, both sides and the merged text, shows a painted span whose colour is not its line's own; after Toggle between Light/Dark Themes every one of them has changed colour. The theme is toggled back, and the merge view closed with *Exit*.

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| IT-CNF-002 | REQ-CNF-002 | A delete/modify conflict in the real conflict list offers Keep Deleted / Keep Modified rather than Merge (the type logic is covered by UT-CNF-002 and IT-CNF-001, not the list UI) |
| IT-CNF-004 | REQ-CNF-004 | The conflict list, during a real rebase, shows Yours (main) and Theirs (feature) in its quick-pick labels |
| IT-CNF-005 | REQ-CNF-005 | Filter by conflicted file (covered in practice by [IT-CNF-003](#it-cnf-003)'s filter case) |
| IT-CNF-011 | REQ-CNF-011 | The count in the rendered view (tier 3 checks it in E2E-CNF-040, 041 and 043; tier 2 cannot see the page) |
| IT-CNF-014 | REQ-CNF-014 | Resolve Automatically in the rendered view reports how many it resolved (the count is UT-CNF-041's) |
| E2E-CNF-020 | REQ-CNF-020 | Decorations and CodeLens on a conflicted file in a normal editor (partly covered by E2E-CNF-040's lens case) |
| IT-CNF-041 | REQ-CNF-041 | Take and deny happen in the page, which tier 2 cannot see: covered by UT-CNF-041 (the state) and E2E-CNF-041 (the rendered page) |
| IT-CNF-030 (the other cases) | REQ-CNF-030 | One real conflict per remaining operation (merge, rebase, cherry-pick, revert, smart pull's restore) shows that operation's wording; the unstash case exists |

<a id="it-cnf-054"></a>
## IT-CNF-054 — Save and Save and Stage format the merged file as VS Code's own Save does

**Where:** `tests/integration/default/merge-view-actions.test.ts:862` · **Covers:** REQ-CNF-054

. A merge conflicted in `fmt.txt` (a file of its own: in the whole `default` label VS Code kept a disposed code editor on `m.txt`'s document from an earlier case, and its format participant failed there with *InstantiationService has been disposed*), the merge view opened, and the test plays the page, with the settings of IT-DIF-120. Save of ` one `, ` RESOLVED`, `three` with no conflict left writes `one`, `RESOLVED`, `three` with a final newline, posts `saved` with that text, and leaves `fmt.txt` unmerged. Save and Stage stages the formatted text. A Save with a conflict left writes its text, markers and blanks and all, unchanged. The control: with the settings off, the resolved text is written as it is. With `fmt.txt` open in a text tab and text typed there, Save asks (*fmt.txt has unsaved changes in its editor. …*); not answered, the file is unchanged, the tab keeps its text and no `saved` is posted (red on bc9e85da: written with no question). A CRLF file saved with `\n` text keeps CRLF on disk and the `saved` post has no text (red on bc9e85da: the CRLF text was sent). Red on 25c28fe8 for the first two cases.

<a id="it-cnf-055"></a>
## IT-CNF-055 — the copied restore brings each byte back, and a failed first line applies nothing

**Where:** `tests/integration/default/restore-command.test.ts:16` · **Covers:** REQ-CNF-050

The two lines of Copy Restore Command run in `sh`, from a folder below the root of a linked worktree. The names have characters that a shell could run. Files with LF, CRLF, UTF-8, Latin-1 and binary data come back byte for byte, also a second time. When the first line fails (no such entry, or a git directory that is read-only), the second one applies nothing, also with the patch of another entry in the same directory. The same lines were also pasted at the prompts of PowerShell 5.1, cmd and Git Bash, in the Windows 11 test VM, by an agent (2026-12-26). Each byte came back there too.

<a id="e2e-cnf-054"></a>
## E2E-CNF-054 — the merge view's Save tidies the file as VS Code's Save does, and the view shows it

**Where:** `tests/ui/merge-view.test.js:936` · **Covers:** REQ-CNF-054

. E2E-CNF-040's fixture, with `files.trimTrailingWhitespace` on in the user settings. *Accept All Theirs* resolves both conflicts; three blanks typed at the end of the merged column's first line show as `scratch `. *Save* writes the incoming side's text with no blanks, the merged column's first line reads `scratch` again, and `README.md` stays unmerged. With the page's part of the change taken out, the file was trimmed but the merged column still showed `scratch `.

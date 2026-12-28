# Diff and comparisons — tests

Back to [the reference](../REFERENCE.md#diff-and-comparisons).

<a id="ut-dif-002"></a>
## UT-DIF-002 — virtual documents, never temp files

**Where:** `tools/diff.test.mjs:24` · **Covers:** REQ-DIF-002

Pure checks on how a historical file version is addressed. A revision, repository root and path are encoded into a URI query on the `gongjubao-git` scheme and decode back to the same values, for both a commit and the index. Two references to the same revision and path give the same URI (so VS Code reuses one document), while a different revision or path gives a different one. A staged version is read with `:0:<path>` (the index) and a commit with `<rev>:<path>`; the working tree has no `git show` spec because it is read from disk. The scheme is exactly `gongjubao-git`.

<a id="ut-dif-004"></a>
## UT-DIF-004 — titles identify both sides

**Where:** `tools/diff.test.mjs:63` · **Covers:** REQ-DIF-004

A diff of `a1b2c3d` against the working tree must not read the same as `a1b2c3d` against another commit: the titles are `a.ts (a1b2c3d ↔ Working Tree)` and `a.ts (a1b2c3d ↔ e4f5g6a)`. Hashes are cut to seven characters while ref names such as `feature/log-filters` are untouched; the index reads `Staged`. Only the basename is used so the tab stays short, a followed rename reads `new.ts ← old.ts (…)`, and the tooltip carries the full old and new paths with their revisions.

<a id="ut-dif-010"></a>
## UT-DIF-010 — the comparison command set

**Where:** `tools/diff.test.mjs:155` · **Covers:** REQ-DIF-010

Checks that the eight comparison commands the specification table lists exist and can be reached. The test reads the table out of `REQUIREMENTS.md` itself, requires exactly eight rows (Show Diff, Compare with Branch or Tag, Compare with Revision, Compare with Latest Repository Version, Compare with Local, Compare Before with Local, Compare Versions, Show Diff in New Window), and requires each row's action id to appear in the exported `COMPARISON_COMMANDS` mapping, so the check is about the mapping that the code uses and not about words found in the source file. Further cases read `package.json`: every mapped command is a contributed command; the eight plus Compare with Clipboard are in the Command Palette; Show Diff is bound to `ctrl+d` (`cmd+d` on macOS); and the editor context menu has one entry that opens the `gongjubao.git` submenu, which lists Show Diff and Compare with Clipboard. It does not run any command or look at the pair of contents each produces; the per-row host test `IT-DIF-010` is still planned.

<a id="ut-dif-012"></a>
## UT-DIF-012 — comparisons follow renames

**Where:** `tools/diff.test.mjs:97` · **Covers:** REQ-DIF-012

Tests the pure half of rename following, using real `git diff -M --name-status -z` shaped records. The probe arguments ask git to detect renames and put `--end-of-options` before the revisions, so a ref like `--output=/home/you/.bashrc` cannot be read as a flag (the comment records that on git 2.55 it overwrote the file without the guard). The record parser returns the former path of a renamed file, returns nothing for unchanged or added files, does not mistake an old path for a status field, copes with several renames and an empty listing. It does not run git; a real-repository check (`IT-DIF-012`) is planned.

<a id="it-dif-020"></a>
## IT-DIF-020 — Ignore Changes reaches git when the Log lists a commit's files

**Where:** `tests/integration/default/ignore-policy.test.ts:15` · **Covers:** REQ-DIF-020

Real VS Code against the scratch repository. A commit that only reindents a file is made; the policy is set through **Diff: Ignore Changes…** with its picker answered, and the commit is selected in the Log the way a click selects it. Every git process is recorded: under Ignore whitespaces the Log's `--name-status` query carries `-w`, and under Do not ignore it carries none. Before 2026-10-08 the policy was stored and read by nothing, so both runs asked git the same question. The afterwards step sets the policy back to Do not ignore.

```mermaid
flowchart LR
  A["Reindent-only commit"] --> B["Ignore Changes: Ignore whitespaces"]
  B --> C["Select the commit in the Log"]
  C --> D["git show --name-status -w"]
  A --> E["Ignore Changes: Do not ignore"]
  E --> F["git show --name-status, no -w"]
```

<a id="ut-dif-020"></a>
## UT-DIF-020 — the whitespace policy changes the comparison, not the rendering

**Where:** `tools/diff-options.test.mjs:41`, `tools/diff-options.test.mjs:59` · **Covers:** REQ-DIF-020

The first block checks that a surface's own pick wins over the `diff.ignorePolicy` setting, which wins over none, and that the Log's file-list arguments carry the policy's flags before `--end-of-options` (and none when the policy is none). The second checks the table of four ignore policies and the git flags each maps to: none gives no flag, Trim is `-b`, Ignore whitespaces is `-w`, and Ignore whitespaces and empty lines is `-w --ignore-blank-lines`. The flags were measured on git 2.55 against one edited file and gave four different line counts. Trim must not use `--ignore-space-at-eol`, because that flag matched "no flag" on the measured file. Unknown policy names are rejected. This verifies the mapping only; it does not show that any diff passes the flags to git (see the notes).

<a id="ut-dif-021"></a>
## UT-DIF-021 — remembered per surface, and the diff keys left to VS Code

**Where:** `tools/diff-options.test.mjs:95` · **Covers:** REQ-DIF-021, REQ-DIF-022

Two groups of facts. The per-surface state keys: `log`, `commit` and `blame` each get a distinct key. The diff keys: with the keymap profile removed, the manifest binds none of the reference implementation's verified diff keys (Shift+F7, Alt+Shift+Right, Alt+Shift+Left, Ctrl+Shift+Tab), so they keep VS Code's meaning, and no `gongjubao.keymap.*` setting is declared.

<a id="ut-dif-023"></a>
## UT-DIF-023 — external tools

**Where:** `tools/diff-options.test.mjs:117` · **Covers:** REQ-DIF-023

Pure checks on external tool argument handling. `%1`…`%4` become left, right, base and output; the acceptance example `sideBySide "%1" "%2"` yields exactly the two file paths; a placeholder with no file becomes an empty string instead of staying as `%3`. Substitution is per argument, so a path with a space or a semicolon remains one argument, and in one pass, so a file name holding `$$`, `$&`, `` $` `` or `%2` is passed as written. A program is found only at an absolute path: a relative `PATH` entry (`.`, `node_modules/.bin`) is skipped and a relative command with a folder (`./tool`, `bin/tool`) gives none, as both resolve in the repository. Tools are picked by extension (an empty list matches any file), malformed table rows are skipped, and the exit-code policy is "ask" unless the tool sets `trustExitCode: true`. Nothing is launched here; the launch test (`IT-DIF-023`) does not exist.

<a id="ut-dif-031"></a>
## UT-DIF-031 — the three-way viewer pane roles

**Where:** `tools/diff-options.test.mjs:221` · **Covers:** REQ-DIF-031

The four pane titles are `Yours`, `Base version`, `Theirs`, `Result` (DESIGN.md D1; the reference implementation's *Your version* and *Changes from server* until 2026-10-27). The merge column headings name the branch: `Yours (main)` and `Theirs (feature/x)`. This checks the strings; whether a merge run actually puts them on screen is the planned `E2E-CNF-031`.

<a id="ut-dif-040"></a>
## UT-DIF-040 — the invoking surface decides what is compared

**Where:** `tools/comparisons.test.mjs:26` · **Covers:** REQ-DIF-040

Tests how a comparison command classifies its arguments and picks the left side. A hash and a path (what the log sends) is a `revision`; a tree row is a `node`; a bare hash is a whole `commit`; two hashes are two `commits`; undefined, null and non-hash strings are `none`; so is a hash with a path that leaves the repository (`../../etc/passwd`, `.git/config`, an absolute path), while `./src/app.ts` is kept normalised. For Compare with Local the left is the clicked commit, and for Compare Before with Local it is `<commit>~1`. The test named as the regression guard checks that Compare Versions over two commits takes the first commit as its left side (the branch used to be unreachable for commands outside the revision-relative table). Commands that name their own left side (Latest, Branch) are unchanged, and a changes-tree invocation keeps the HEAD default.

<a id="ut-dif-041"></a>
## UT-DIF-041 — a command that cannot act says so

**Where:** `tools/comparisons.test.mjs:140` · **Covers:** REQ-DIF-041

The "cannot act" message is a pattern with the command title as its argument, containing "Changes view" and "log" so the user knows where to select something. Every comparison command that can fail this way (Compare with Local, Compare Before with Local, Compare with Latest, Compare with Branch, Compare with Revision, Compare Versions) has a title in the command table, so the message never falls back to a bare id.

<a id="ut-dif-043"></a>
## UT-DIF-043 — the patch for whichever hunks a selection touches

**Where:** `tools/patch.test.mjs:247` · **Covers:** REQ-DIF-043

Tests the patch builder behind Apply and Revert This Hunk. On a two-hunk diff, a range inside one hunk yields a patch with that hunk and not the other. The file is found by new path, old path, or as the only file. A range outside every hunk, an empty range list and a path absent from a multi-file diff all return null, because `git apply` would report success for an empty patch and tell the user a hunk was applied when none was. A binary file is refused. A left-pane line is read by the old side's numbering: with three lines added at the top, old line 10 takes the second hunk; the same number read as a right-hand line is in no hunk (the control, what the command did before), the right-hand number 13 still finds it, and an added line has no old number but is taken where it would sit. `planHunk` (the command's decision): the caret is read where the command was invoked — a fake editor whose caret moves outside every hunk while `git diff` is awaited still gets the hunk it was invoked on, and the control, the old order (diff first, caret after), finds no change; a `git diff` that exits 128 is reported as failed with its code and stderr, and an empty diff that succeeded is a real "no change". The block continues beyond what is cited here (created-file and other builder corners); only the cases above were read. `diffSpecs` (patchsafe d8) compares the two sides on screen: HEAD | index is `--cached HEAD`, index | working tree no revision, HEAD | working tree `HEAD`, two commits both; reversed pairs keep left to right with `-R`, and the same side twice gives null.

<a id="ut-dif-044"></a>
## UT-DIF-044 — a failure a user can read

**Where:** `tools/diff.test.mjs:218` · **Covers:** REQ-DIF-044

Tests the function that turns a rejected promise into text for the "Could not open …" notification. It takes the message off an `Error`, and survives strings, plain objects, `undefined` and `null` (which the platform may reject with). An empty or blank message becomes "the editor gave no reason". Long messages are cut to 200 characters plus an ellipsis, so a dialog cannot become undismissable.

<a id="ut-dif-045"></a>
## UT-DIF-045 — the action a comparison offers

**Where:** `tools/hunk-direction.test.mjs:12` · **Covers:** REQ-DIF-045

Decides Apply or Revert from two facts: the right-hand revision and whether it is already in HEAD's history. In history gives `revert`, not in history gives `apply`, and a null or empty right side (working tree or index) gives `none`, which keeps both entries. The ancestry command is `merge-base --is-ancestor --end-of-options <rev> <of>`, with the guard before the ref and a second argument for "older than another revision". `olderFirst` puts the older revision on the left whichever order it was picked, and keeps the given order when neither is the other's ancestor.

<a id="ut-dif-046"></a>
## UT-DIF-046 — what the two checks mean together

**Where:** `tools/hunk-direction.test.mjs:59` · **Covers:** REQ-DIF-046

A truth table over the forward and reverse `git apply --check` results. Forward fits (with or without reverse fitting) is `proceed`; forward fails and reverse fits is `already`; neither fits is `refused`, which keeps git's own wording. The two "already" messages are exact whole sentences with no arguments: "This change is already applied." and "This change is already reverted.".

<a id="ut-dif-047"></a>
## UT-DIF-047 — the lens positions and their counts

**Where:** `tools/diff-lenses.test.mjs:30` · **Covers:** REQ-DIF-047

On a parsed two-hunk diff (the second hunk is a pure deletion): the header lens is on line 1, has no command, and reads `3 changes · 1 staged` from the counts it is given; it reads `1 change`, `0 changes` correctly. Each hunk gets Stage then Rollback on its first changed line (6 and 31), not on its leading context (3 and 29). The `(uri, changes, index)` change record equals what the existing staging commands accept, so no second patch builder is introduced. A pure deletion is anchored where it was, with no modified extent. A binary file or no file yields only the header.

<a id="ut-dif-049"></a>
## UT-DIF-049 — one lens per changed line; an empty selection takes the hunk, and says which

**Where:** `tools/diff-lenses.test.mjs:91` and `tools/diff-lenses.test.mjs:136` (two blocks) · **Covers:** REQ-DIF-049

First block: one checkbox lens per added line, none for a removed line. An unstaged line shows the empty circle and `gongjubao.stageChange`; a staged line shows the ticked glyph and `gongjubao.unstageChange`. Each lens carries a single-line change with no old-side extent. A file with no hunks gets none. Second block: with an empty selection the extent that will be staged is the changed lines of the hunk (6–7, not the whole 3–10 hunk with context); a caret on a context line or outside every hunk resolves to nothing. The notice reads "No selection, so the change at lines 6–7 was staged." and uses the singular for one line.

<a id="ut-dif-050"></a>
## UT-DIF-050 — three named columns, one version each

**Where:** `tools/three-way-view.test.mjs:27` · **Covers:** REQ-DIF-050

The model of the three-pane comparison (`threeWayData`), built from three hand-made versions. The titles stay `HEAD`, `Staged`, `Local` in that order, and the read-only flags are `true`, `true`, `false` (HEAD and Staged are revisions, Local is the file; the page prints `(read-only)` after the first two, see the note in the reference). A second case checks how a text becomes lines: `a\nb\n` is two lines (the final newline makes no empty last line), `a\r\nb` is two lines (CRLF is removed), and the empty text is no lines. What this does not reach is where the texts come from, which is [IT-DIF-050](#it-dif-050).

<a id="ut-dif-059"></a>
## UT-DIF-059 — the change map's marks, from the block list

**Where:** `tools/change-map.test.mjs:12` · **Covers:** REQ-DIF-059

The acceptance case: in a file of 2 000 lines changed at lines 10, 900 and 1 900, the marks on a 400 px strip sit at 0.5 %, 45 % and 95 % of its height (within 2 px). A one-line change and an insertion point (no lines) are still 2 px tall, and a mark at the last line stays inside the strip. A click maps back to the line under it, clamped at both ends. Diff chunks become blocks on the side asked for, an insert and a delete one colour, a replace the other. 2 000 blocks of a 100 000-line file give 2 000 marks; that it takes under a frame is [IT-DIF-059](#it-dif-059), under the `perf` label. A mark carries only its place, height, kind and whether it is resolved. The three-pane view's blocks: the Local pane's own, and the HEAD–Staged ones carried over through the Staged–Local alignment (a block below an insertion moves down by it; the control without that alignment leaves it at its Staged line). The merge view's: its differences from the merged text outside the open conflicts, and every conflict, resolved or not. (4A) adds three cases, red before `mergedBlocks`, `baseBlocks` and the pane argument existed: each three-pane pane gets every change in its own lines (the right pane as before; the middle pane both pairs as they are; the left pane its own and the right pair's carried back through the left pair, the control a left pair that deletes two lines moving the carried block down by two); the merge view's Merged column marks both sides' differences in the merged lines, leaving those inside an open box to the box, and every box, resolved or not; Base marks what each side changed from it, in Base's lines. A fourth, red on 793ad4e3 (no `baseRange`), and green with the change: the merge model gives each conflict its base lines (`[1, 2]`, and `[4, 4]` where both sides only add), and Base draws an open conflict over those lines in place of the sides' changes there and a resolved one dimmed, the sides' changes beside it kept.

<a id="it-dif-059"></a>
## IT-DIF-059 — the change map of a 100 000-line file in under a frame

**Where:** `tests/integration/perf/ratios.test.ts:183` · **Covers:** REQ-DIF-059

The timing half of UT-DIF-059, under the `perf` label: after one warm-up call, `mapMarks` maps 2 000 blocks of a 100 000-line file onto an 800 px strip in under 16 ms, and gives 2 000 marks.

<a id="it-dif-062"></a>
## IT-DIF-062 — the changed blocks cost a small fraction of the table they replaced

**Where:** `tests/integration/perf/ratios.test.ts:155` · **Covers:** REQ-DIF-062

Was the last case of UT-DIF-051's Myers block, moved under the `perf` label. On 1 500 lines with 60 edits, `lineChunks` and the O(n·m) longest-common-subsequence table it replaced are timed alternately, five samples each: the median for `lineChunks` is under a quarter of the table's, and the table measured against itself reads over a half (the control).

<a id="ut-dif-051"></a>
## UT-DIF-051 — which blocks differ, and how each line is coloured

**Where:** `tools/align.test.mjs:11` (the block finder), `tools/align.test.mjs:88` (Myers), `tools/align.test.mjs:159` (linear space past the cap) and `tools/three-way-view.test.mjs:40` (the colouring) (four blocks) · **Covers:** REQ-DIF-051, REQ-DIF-062

First block, `lineChunks` on pairs of line lists: identical versions give no blocks; one added line is an `insert` with an empty left range and a one-line right range, one removed line a `delete`, one changed line a `replace`, each with its zero-based range on both sides; unchanged lines between two changes stay out of both blocks; and two unrelated middles of a little over 2 000 lines each pass the safety valve (`MAX_CELLS`: Myers' trace would exceed 4 000 000 cells) and come back as one `replace` block with the shared first and last lines still outside it, rather than being refused.

The Myers block: for 2 000 seeded random pairs of up to 60 lines, applying the blocks to the first side gives the second, and the lines changed equal `n + m − 2·LCS` with the LCS from the table the function used before (the oracle) — minimal, as before; the blocks are in order, non-empty and separated. Identical sides give none, one empty side one `insert` or `delete`, both empty none. In a 5 000-line file, two edits at lines 10 and 4 990 are two one-line blocks (before M8: one block, lines 10–4991); 200 spread edits are 200 blocks, the trace `(D+1)²` integers under 2 MB (before M8: one block — the table would have needed ~92 MB). Two unrelated 3 000-line texts pass the valve: one `replace`, found without searching, counted rather than timed (a 500 ms bound read 851 ms at load 30): with a budget of one step the answer is the same and not `coarse`, while two such texts with one line in common in the middle come back `coarse` at that budget (the control; the no-common-line check removed, the case fails). The third block checks the linear-space comparison used past the valve: on 300 seeded random pairs, `lineChunks(a, b, 1)` (a cap of one cell, so always linear) rebuilds the second side and changes as many lines as the trace's answer; replaced by the old one-block fallback, it fails at the first seed (checked once by hand). A rename on 1 200 lines of a 3 000-line file, past the cap (asserted), is 1 200 one-line `replace` blocks (before: one block). 3 000 changed lines in a 6 000-line file, past the trace's cap (asserted), are 3 000 exact one-line blocks, none coarse. The bound: the same pair with a budget of one million steps gives blocks that still rebuild the second side, change more than the 6 000 lines a minimal answer would, and include `coarse` blocks, while every one-line block is not coarse; `LINEAR_STEPS` is 80 million. Its cost against the O(n·m) table it replaced is [IT-DIF-062](#it-dif-062), under the `perf` label; the milliseconds are the perf gate's (`alignLines`).

Second block, on a file that gains a line from HEAD to Staged and changes another from Staged to Local: each pair has exactly the expected block; added lines are `insert` on the right of a pair, changed lines are `replace` on both sides, and a line that is only on the left of a pair is `delete`; a block that is empty on a side is reported as an insertion point (`gapLines`) on that side; and a middle line changed against both neighbours is a `conflict` in the conflict view only, a plain `replace` otherwise. The colours themselves are the stylesheet's, checked by [UT-DIF-054](#ut-dif-054).

```mermaid
flowchart LR
  A["Two lists of lines"] --> B["Trim common first and last lines"]
  B --> C{"Trace would exceed MAX_CELLS?"}
  C -->|"no"| D["Myers: insert, delete, replace blocks"]
  C -->|"yes"| E["One replace block for the whole middle"]
  D --> F["Classify each line: insert, delete, replace or conflict"]
  E --> F
```

<a id="ut-dif-052"></a>
## UT-DIF-052 — a link band joins a block's lines on both sides

**Where:** `tools/three-way-view.test.mjs:73` · **Covers:** REQ-DIF-052

`bandPath`, the SVG path of one link band, with lines drawn 10 pixels apart and a 48-pixel gap (the page passes each pane's rows as drawn). A replacement of lines 2–4 on the left and 5–6 on the right is exactly `M0,20 C24,20 24,50 48,50 L48,60 C24,60 24,40 0,40 Z`: a curve from the left range's top to the right range's top, down the right edge, a curve back to the left range's bottom, closed. Each column's own scroll offset is subtracted on its own side (offsets 15 and 5 move the two ends independently). A block empty on the left starts and ends at the same height there, so the band narrows to a line. Redrawing on scroll is the page's and is not run here; the planned [E2E-DIF-052](#planned-tests-not-implemented) would watch it.

<a id="ut-dif-053"></a>
## UT-DIF-053 — the columns scroll together through the changes

**Where:** `tools/align.test.mjs:40`, `tools/three-way-view.test.mjs:92` and `tools/scroll-sync.test.mjs:42` (three blocks) · **Covers:** REQ-DIF-053

First block, `mapLine`, where a line of one version lands in the other when two lines are inserted after line 1: lines before the block map to themselves, lines after it are shifted by two (line 2 to 4, and back, 4 to 2), a line inside a two-line block is carried in proportion, and a line at an empty edge maps to the block's start on the other side.

Second block, `syncedLines`, on HEAD, Staged, Local where Staged has one more line than HEAD before "three": the sync point at line 3 of Staged is line 2 in HEAD and line 3 in Local, and the same answer comes back whichever of the three columns is scrolled (from HEAD at line 2, from Local at line 3). The scroll handler itself is the page's; the merge view's is run by [E2E-CNF-045](conflicts.md#e2e-cnf-045), and the planned [E2E-DIF-053](#planned-tests-not-implemented) would run the three-pane view's.

Third block, `core/diff/scroll-sync`: a fractional line from a height and back through a tall line; the merge view's case modelled, a three-line side change opposite a 30-line CONFLICT box five lines tall, where the merged column's middle lands on the box's middle (the control: `lineHeight × line` put it 12.5 lines below) and a line after the box stays level (the old placement 25 lines off); monotonic over a sweep of the scrolled column from either side; each column stopped at its own ends; and a replaced range's height shared evenly by its lines.

```mermaid
flowchart LR
  A["Sync point in the scrolled column"] --> B["Map to the middle column through its blocks"]
  B --> C["Map from the middle column to each other column"]
  C --> D["Three line numbers, one per column"]
```

<a id="ut-dif-054"></a>
## UT-DIF-054 — the editor's font and only theme colours

**Where:** `tools/three-way-view.test.mjs:101` · **Covers:** REQ-DIF-054

Reads `src/webview/three-way.css` as text. It must use the three editor-font variables (`--vscode-editor-font-family`, `-size`, `-weight`), name no font of its own (every `font-family` value is a `var(...)`), and contain no colour literal (no `#rgb`, `rgb(`, `rgba(`, `hsl(` or `hsla(`), so every colour is a `--vscode-*` theme colour. It does not check that the theme variables named are the right ones for inserts, replacements and conflicts, nor that an open view recolours on a theme change.

A second block: the characters that the columns draw as a code. `HIDDEN_CHARACTERS` finds the bidirectional controls, zero-width characters, control characters, line separators and blank letters, and a joiner or a selector between Latin letters; it finds nothing in Hebrew and Arabic text, a joiner in a Persian or Hindi word, emoji with their joined parts, the variant of a Han character, and tabs. In a name (`visibleText`) a tab and a line break are codes too, and a wide or a no-break space stays.

<a id="ut-dif-055"></a>
## UT-DIF-055 — Next and Previous Change stop at each block, and say when there are no more

**Where:** `tools/three-way-view.test.mjs:142` · **Covers:** REQ-DIF-055

`changeStops` gives the first line of every block in the middle column's numbering, once each and in order (`[1, 3]` for the sample). `nextStop` moves forward from before the first (-1 gives 1), on to 3, and at 3 gives `null`; backwards from 3 it gives 1 and from 1 it gives `null`. So the end is reported, not wrapped; the words `No more changes below` and `above` are the page's; the keys are contributed bindings, and [IT-DIF-055](#it-dif-055) runs them.

A second block (`tools/keys.test.mjs`), the keys a tooltip names and the bindings that take the same key: the decisions on what the host read. A keybindings file with comments and trailing commas is read, and anything that is not a list of bindings is none. A key is one key whatever its case or modifier order (`Shift+Alt+Right` = `alt+shift+right`), and is shown as `Alt+Down`, `Ctrl+K Ctrl+S`, `Shift+F7`. The key a tooltip names is the user's: a `-command` entry removes the default and a new entry adds its key; removed and not re-bound, there is none. The context one of our bindings is active in is read from its own `when`. `when` clauses are evaluated with `!`, `&&`, `||`, parentheses, `==`, `!=` and `=~`; one that cannot be read is false. A conflict is a global binding or one whose clause holds in our context; an editor-only binding, another key, a removal and our own entry are not (the control finds none when nothing takes the key). The bindings that can take a key from us are read from the extensions that are neither built in nor ours, each in the platform's key (`linux`, `mac`, `win`, else `key`), from a list or a single entry; one with no key or command is none.

<a id="ut-dif-060"></a>
## UT-DIF-060 — an external diff tool, when chosen

**Where:** `tools/three-way-view.test.mjs:157` · **Covers:** REQ-DIF-060

`substituteArgs` with the arguments `-L HEAD -L Staged -L Local %1 %3 %2`, the HEAD file as left, the real file as right and the Staged file as base, returns the labels followed by the HEAD, Staged and real paths, in that order. Starting the program and the trust check are [IT-DIF-060](#it-dif-060).

<a id="it-dif-001"></a>
## IT-DIF-001 — comparisons open, and open again

**Where:** `tests/integration/default/diff.test.ts:18` · **Covers:** REQ-DIF-001 (the block's `@covers` also names REQ-DIF-002; the file `comparison-menu.test.ts` also tags REQ-DIF-001)

Runs in a real VS Code host. The reported field failure was `ModelService: Cannot add model because it already exists!` on Show Diff. The fixture has a README staged and then modified again so every side exists and differs. The cases: Show Diff twice in a row must reuse one pair of documents; Show Diff when the file is already open in an editor; Show Diff followed by Compare with Staged Version (same pair under another name); Show Staged Version and Show Local Version followed by Show Diff, where the diff's left side must be the same document the single view opened; Compare HEAD, Staged and Local Version opened twice, which must give one `Three versions of README.md` tab and no native diff (it opened two diffs until 2026-10-08), the second run reusing the first tab; and repeated opens leaving no duplicate `gongjubao-git` documents whose URIs survive a round trip. The error itself has not been reproduced, so these stop it being reintroduced by the known routes.

```mermaid
flowchart LR
  A["Stage README then modify it again"] --> B["Open comparison"]
  B --> C["Open again by another route"]
  C --> D{"One pair of URIs?"}
  D -->|"yes"| E["Pass"]
  D -->|"no, duplicate document"| F["Fail"]
```

<a id="it-dif-023"></a>
## IT-DIF-023 — the external merge tool, given the sides as bytes

**Where:** `tests/integration/default/external-tools.test.ts:16`, `tests/integration/default/repository-links.test.ts:579` · **Covers:** REQ-DIF-023

A stopped cherry-pick leaves `latin.txt` in conflict, with Latin-1 bytes on both sides (`mé` yours, `té` theirs). The merge tool table is set to `cp` with trust exit code on, so whatever the extension hands over as `%1` or `%2` is copied into `%4`, the working-tree file. The control is that the file holds conflict markers before the tool runs. Then `cp %1 %4` must leave exactly yours' bytes and `cp %2 %4` exactly theirs'. A second case (decision 16): with no switch to turn on, and a leftover `gongjubao.externalTools.enabled: false` in the workspace's `settings.json`, the configured tool still runs (`cp %1 %4` leaves yours' bytes); red on `main`, where the switch refused it. Before auditfix3 (e9) both failed: the sides were read as text, so `é` came back as U+FFFD, and `%2` was the working-tree file itself, so `cp` copied it onto itself. Open in External Diff Tool is still not launched by any test; the part that is tested without a process is [UT-DIF-023](#ut-dif-023). A second block (`repository-links.test.ts`) uses a script that writes to its last argument, as an editor's save does. A conflict of links: the merge tool is not started, and the message says to keep one side. A link in a diff, and in the three-way comparison with `diff.threeWayViewer` `external`: the tool gets a copy of the target path (with its bytes, also when they are not UTF-8), and the file behind the link keeps its text. A file whose folder is a link out of the repository: no tool. The control: an ordinary file is handed over itself, and the tool's write lands in it.

The three-way tool gets the staged version of `0:z.txt`, and not the one of `z.txt`.

<a id="it-dif-040"></a>
## IT-DIF-040 — comparisons from the log

**Where:** `tests/integration/default/file-actions.test.ts:138` · **Covers:** REQ-DIF-040 (the block's `@covers` also names REQ-DIF-041)

Runs in a real host and reads the opened tab rather than a spy, so "compared HEAD instead of the commit" is a different value, not an absence. A file with two commits is created so the clicked commit and HEAD differ. Compare with Local invoked with `(olderHash, 'traced.ts')` must open a diff whose left URI contains the older hash and not HEAD's. Compare Before with Local invoked with HEAD's hash must reach `<head>~1`. Invoked with no arguments, no editor and no selection, Compare with Local must open nothing (the test checks that no diff opens, but not the warning itself). A fourth case posts the Log's `fileAction` message for Show Diff and Compare with Local with `../outside-s21.txt`, a file that exists one level above the workspace, and invokes Compare with Local with the same pair directly; the same message on `traced.ts` opens a diff (the control), and no tab names the outside file. Each refusal is asserted right after its message and before the control, because a preview diff replaces the previous preview tab: the first version of the case asserted last and passed on the old code for that reason.

A case (webfollow) commits a file named `--output=dashed-marker` (the control: `git log -1 <hash> <that name>` without `--` writes `dashed-marker`), sends Show Diff, Compare with Local, Open at Revision, Show History, Annotate and Revert for it through the Log, records every git call naming it, and requires the bare name to come after `--` in each (a `<rev>:<path>` argument is one argument); history, blame and the revert's `show` must have run, the revert must land, and `dashed-marker` must never appear. A later case (webharden) sends every other file action (Open at Revision, Copy Path, Create Patch, Revert and Apply This File's Changes, Show History, Annotate) for `../outside-webharden.txt` with `executeCommand` recorded: no `gongjubao.*` command may be asked for; the control, Copy Path on `README.md`, is asked for with that path.

```mermaid
flowchart LR
  A["Two commits touching traced.ts"] --> B["compareWithLocal with older hash and path"]
  B --> C["Read left URI of the active diff tab"]
  C --> D{"Contains older hash, not HEAD?"}
  D -->|"yes"| E["Pass"]
  D -->|"no"| F["Fail: reported defect"]
```

<a id="it-dif-042"></a>
## IT-DIF-042 — a multi-file change lists its files in the Compare view

**Where:** `tests/integration/default/file-actions.test.ts:317` · **Covers:** REQ-DIF-042

Commits four files at once, then runs Compare with Local with just the commit hash. Exactly one diff tab opens, and no multi-file editor (identified by shape: a `textDiffs` array, since `TabInputTextMultiDiff` is not in the pinned typings). The Compare view's root reads `<hash, 8> ↔ Working Tree` and lists the four files, and the Changes view has no Compared section (REQ-DIF-114); the open tab is the first in tree order (`four.ts`). The test runs the command of the `two.ts` row's tree item and waits for `two.ts` to become the active diff. **Close All** removes the root. On the old code the multi-file editor opened and there was no list, so the first assertions fail (the control); before REQ-DIF-114 the files were the Changes view's Compared section. A second case commits one file and checks the result is an ordinary diff tab, with no list. Compare with Local of a root commit with two files: the root lists both (before: the listing was `<root>~1`, so it timed out with nothing listed; rootsweep).

<a id="it-dif-043"></a>
## IT-DIF-043 — applying part of a reviewed change

**Where:** `tests/integration/default/file-actions.test.ts:418` (plain diff) and `tests/integration/default/file-actions.test.ts:653` (a file of a multi-file comparison) · **Covers:** REQ-DIF-043 (the second block's `@covers` also names REQ-DIF-042 and REQ-DIF-045)

Both blocks use a file with three well-separated hunks, committed twice, then reset in the working tree to the old content. First block: open a plain `vscode.diff` of old ↔ new, put the caret on the middle change (line 20, zero-based), run Apply This Hunk. The working tree must contain the middle change and neither of the other two; nothing may be staged; HEAD must not move. A further case adds three lines at the top so the sides number differently, focuses the diff's left pane (`workbench.action.compareEditor.focusOtherSide`; the control waits until the left pane is the active editor) and puts its caret on old line 21: Apply This Hunk brings that change and not the top one. On the old code the caret was read as right-hand line 21, a context line, and the command said there was no change under the cursor. The revert case's failure message names the active pane as well as the tab and what the command said, since a failure there (10/10 alone, right pane active in 30 of 30 openings) is not yet explained. Second block: the same through Compare Versions on two commits touching two files, so the files are listed in the Compare view (the Compared section before REQ-DIF-114) and the first, `alpha.txt`, opens as a diff. The test waits for that diff to take the caret, applies the middle hunk, and also checks that `beta.txt` is untouched. The block was written when this route opened the multi-file editor, whose sides were once not read at all ("Open a diff and put the cursor in the change you want to apply"); it now proves the hunk actions read the sides of a diff opened from the Compared section. A second case in the first block is the revert half: with all three changes in the working tree, **Revert This Hunk** with the caret on an unchanged line changes nothing (the control), and on the middle change takes only that line back to the base; the other two stay, nothing is staged and HEAD does not move. The revert case answers the new question and asserts it was asked. A further case (patchsafe d8): a staged change and 12 unstaged lines beside it; Revert This Hunk in the Staged comparison (HEAD | index) leaves the file on disk, all 12 unstaged lines included, untouched and reverts the staged change in the index, which is the comparison's right side (`apply --cached`); on main it read `git diff HEAD` and deleted the 12 lines.

```mermaid
flowchart LR
  A["Three hunks committed, tree reset to base"] --> B["Open the diff, directly or from the Compared section"]
  B --> C["Caret on the middle hunk"]
  C --> D["Apply This Hunk"]
  D --> E{"Only the middle hunk in the file?"}
  E -->|"yes"| F{"Nothing staged, HEAD unchanged?"}
  F -->|"yes"| G["Pass"]
  E -->|"no"| H["Fail"]
  F -->|"no"| H
```

<a id="it-dif-045"></a>
## IT-DIF-045 — which direction a comparison implies, decided by git

**Where:** `tests/integration/default/hunk-direction.test.ts:22` · **Covers:** REQ-DIF-045 (the file also tags REQ-DIF-046)

Runs the real `git merge-base --is-ancestor` through `spawnSync`, because 1 is an answer rather than a failure. A fixture has a commit on HEAD and one on an unmerged branch. A commit on HEAD exits 0 and gives `revert`; a commit on the unmerged branch exits exactly 1 and gives `apply`. A hand-picked pair is ordered oldest first in both picking orders (one ancestry probe exits 0, the reverse exits 1). A flag-like revision such as `--output=/dev/null` must fail as an unknown revision and not as an unknown option, which shows `--end-of-options` is doing its job. These exist because the unit test only checks the argument list and never ran git.

```mermaid
flowchart LR
  A["Commit on HEAD and commit on unmerged branch"] --> B["git merge-base --is-ancestor"]
  B -->|"exit 0"| C["actionFor gives revert"]
  B -->|"exit 1"| D["actionFor gives apply"]
```

<a id="it-dif-046"></a>
## IT-DIF-046 — already applied, told apart from will not fit, by git

**Where:** `tests/integration/default/hunk-direction.test.ts:114` · **Covers:** REQ-DIF-046

Builds a one-hunk patch from two real commits, then resets the file to the older content. Both `git apply --check` and `--check -R` are run with the real arguments. While the change is not in the tree the verdict is `proceed`; after the patch is applied the verdict is `already` (forward now fails, reverse succeeds); after the file is overwritten with unrelated text the verdict is `refused`.

```mermaid
flowchart LR
  A["Patch from commit base to next"] --> B["Tree at base"]
  B -->|"check ok"| C["proceed"]
  B --> D["Apply the patch"]
  D -->|"forward fails, reverse ok"| E["already"]
  B --> F["Overwrite file with other text"]
  F -->|"both fail"| G["refused"]
```

<a id="it-dif-047"></a>
## IT-DIF-047 — the diff stages the change it is showing

**Where:** `tests/integration/default/diff-lenses.test.ts:33` · **Covers:** REQ-DIF-047

Runs in a real host with a 60-line file changed in three far-apart places. With Show Diff open, the platform's own CodeLens provider is asked for lenses. The non-checkbox rows must be exactly `3 changes · 0 staged` then Stage, Rollback three times, on zero-based lines 4, 29 and 54, with a header whose command is the empty string (a counter). Three circle checkboxes are present as well. The second case invokes the first Stage lens with its own arguments: `git diff --cached` must then show only the first change, the rest must still be in the working tree, and the header must change to `3 changes · 1 staged`. The third case is the control: with the diff tabs closed and the file open as a plain editor, no lenses are offered, so the first two cases are not passing against a provider with no scoping.

```mermaid
flowchart LR
  A["Three changes in one file"] --> B["Show Diff"]
  B --> C["Ask CodeLens provider"]
  C --> D["Header, 3 Stage and Rollback pairs"]
  D --> E["Invoke first Stage lens"]
  E --> F{"Only first change in index?"}
  F -->|"yes"| G["Header reads 1 staged"]
  B --> H["Close the diff, keep editor"]
  H --> I["No lenses"]
```

<a id="it-dif-048"></a>
## IT-DIF-048 — the alignment this editor cannot draw

**Where:** `tests/integration/default/diff-lenses.test.ts:202` · **Covers:** REQ-DIF-048

A canary plus a documentation check. The first case reads every `diffEditor.*` setting from the running host and asserts that none names a gap, filler, alignment or padding control; it also asserts `diagonalFill` is not a setting (it is a theme colour). As a control it checks that `renderIndicators` and `hideUnchangedRegions.enabled` are readable, so an unreadable registry cannot pass as an empty one. The second case reads the walkthrough step `diffSettings` and requires that it names `diffEditor.diagonalFill`, `diffEditor.hideUnchangedRegions.enabled` and `workbench.colorCustomizations`, and that the extension did not write either the setting or the colour into the user's or workspace configuration. The test cannot show that a transparent `diagonalFill` visibly removes the hatching; the spec marks that as unverified.

<a id="it-dif-049"></a>
## IT-DIF-049 — staging is by selection

**Where:** `tests/integration/default/diff-lenses.test.ts:138` · **Covers:** REQ-DIF-049

A file with five added lines in one hunk. Selecting lines 3–4 (`b` and `c`) and running Stage Selected Lines must put exactly `+b` and `+c` in the index and leave `+a`, `+d`, `+e` in the working tree diff. The second case puts an empty caret on `a` and runs the same command: the whole hunk (`+a`…`+e`) is staged, and an information message must say "No selection, so the change at lines 2–6 was staged.". The test replaces `showInformationMessage` to capture the text. It runs in the stable variant; the proposed-variant routes are not exercised here.

```mermaid
flowchart LR
  A["One hunk, five added lines"] --> B{"Selection?"}
  B -->|"lines b and c"| C["Stage Selected Lines"]
  C --> D["Index holds b and c only"]
  B -->|"empty caret"| E["Stage Selected Lines"]
  E --> F["Index holds a to e"]
  F --> G["Message names lines 2 to 6"]
```

<a id="it-dif-050"></a>
## IT-DIF-050 — HEAD, Staged and Local side by side, with the blocks that differ

**Where:** `tests/integration/default/three-way-view.test.ts:50` (cases one and two) and `:77` (case three) · **Covers:** REQ-DIF-050, REQ-DIF-051

Real VS Code against the scratch repository. A README is committed, one line is staged, and a different line is then changed in the working tree. The test replaces `createWebviewPanel` for the duration of the call, runs `gongjubao.compareThreeVersions` on the file's URI, and reads the JSON the page was given out of the panel's HTML (the page's DOM is not reachable from a test). Case one: the three columns are titled `HEAD`, `Staged`, `Local`; their texts are exactly `git show HEAD:README.md`, `git show:0:README.md` and the file on disk; and the read-only flags are `true`, `true`, `false`. Case two: one block between HEAD and Staged, and exactly `replace` at line 4 (`[4,5]` on both sides) between Staged and Local. Case three is a second describe, "a conflicted file goes to the merge view, not to three columns": a branch and `main` change the README differently, `git merge` is left conflicted, and the repository is rescanned. The command must create no three-column panel, and a `Merge README.md` tab must open. The merge view's close dialog is answered **Exit**. Drawing, colours and scrolling are not looked at.

```mermaid
flowchart LR
  A["Commit, stage one change, edit another"] --> B["Capture the panel the command creates"]
  B --> C["Run Compare HEAD, Staged and Local Version"]
  C --> D["Read the JSON data from the page's HTML"]
  D --> E{"Titles, texts, flags and blocks as expected?"}
  E -->|"yes"| F["Pass"]
  E -->|"no"| G["Fail"]
```

<a id="it-dif-055"></a>
## IT-DIF-055 — the diff view's keys reach the page, and its tooltips name the bound key

**Where:** `tests/integration/default/view-keys.test.ts:41` · **Covers:** REQ-DIF-055, REQ-DIF-073, REQ-CNF-042, REQ-DIF-115

A changed file opened in the side-by-side tab, with the panel's `postMessage` recorded. The data the page is given carries the tooltips' keys as the bindings hold them: Alt+Up, Alt+Down, Alt+Left, Alt+Right for Previous, Next, Copy to Left and Copy to Right, and none for the two Apply All buttons, which have no key. Running each `gongjubao.diffView.*` command, as a press runs it, posts that action to the page. The control: with a text editor in front, Next Change posts nothing. The page acting on the message is the button's own code; the press itself is tier 3's.

A second block (`IT-DIF-055 — a binding elsewhere that takes one of these keys is seen`, same file) runs against the real VS Code. First the control: VS Code's default keybindings (`vscode://defaultsettings/keybindings.json`) are read at all, more than 100 of them, including Quick Open (they still give the keys of the editor commands, REQ-DIF-113). A stock window has no conflict but one: the fixture icon theme's binding on the Log's Ctrl+F5, contributed as `ctrl+f9` with `linux: ctrl+f5`, found in its platform key (the control); each conflict is logged. Red before the fix: four more, all VS Code's own (Debug: Run on Ctrl+F5, Focus Previous Part on Shift+F6, Copy Relative Path on Ctrl+Alt+Shift+C, Copy on Ctrl+C). With an empty user file, `workbench.action.showCommands` is no conflict; with a user binding putting it on Alt+Down everywhere, it is. With the user's file moving Next Change to Ctrl+Alt+N, the tooltip's key is `Ctrl+Alt+N`; with the file empty again, `Alt+Down`. The user's file is restored after each case. The data carries `showLineCommit: 'Alt+Enter'` and Show Commit of the Caret's Line reaches the page as its key; against VS Code's defaults and an empty user file nothing else takes Alt+Enter where the side-by-side diff is in front (the REQ-DIF-055 conflict check), and a user binding on it in that context is seen (the control).

<a id="it-dif-060"></a>
## IT-DIF-060 — an external diff tool, when chosen

**Where:** `tests/integration/default/three-way-view.test.ts:120` · **Covers:** REQ-DIF-060

Real VS Code with `gongjubao.diff.threeWayViewer` set to `external` in the user settings, and `gongjubao.externalTools.diff` set for each case to one tool with the arguments `-L HEAD -L Staged -L Local %1 %3 %2`. Case one names a stand-in script that records its arguments and copies the two temporary files it is given. The command opens no tab (the returned data is null); the script is started with `-L HEAD -L Staged -L Local`, the third file is the real `README.md` in the repository, the copied temporary files hold exactly `git show HEAD:README.md` and `git show :0:README.md`, and once the script has exited the temporary files are gone. Case two names a script whose interpreter does not exist (`#!/nonexistent/interpreter`), so the tool is found but cannot be spawned: the three-pane tab opens, and an information message matching "could not be started" is shown. Case three configures no tool: the three-pane tab opens, and the one information message is exactly "No external diff tool is configured for README.md, so the comparison opens here." with the one button Open Settings. Case four names `gongjubao-no-such-tool`, which is on no `PATH` folder: the tab opens, and the message is exactly "The external diff tool gongjubao-no-such-tool was not found, so the comparison opens here." with Open Settings. Cases three and four failed first: one message for both, naming the setting IDs and the `webview` value, with no button. The untrusted-workspace refusal is not run by any test.

```mermaid
flowchart TD
  A["Set threeWayViewer to external"] --> B{"Which tool?"}
  B -->|"stand-in script"| C["Run the command"]
  C --> D["No tab; script got -L labels and the real file"]
  D --> E["Temporary files removed after exit"]
  B -->|"a script that cannot start"| K["Run the command"]
  K --> L["Three-pane tab opens and a message says the tool could not be started"]
  B -->|"none configured"| F["Run the command"]
  F --> G["Three-pane tab opens and a message says no external diff tool was found"]
```

<a id="it-dif-061"></a>
## IT-DIF-061 — the three-pane comparison reads the file's own repository

**Where:** `tests/integration/multi-root/three-way-repository.test.ts:17` · **Covers:** REQ-DIF-061

Real VS Code on the multi-root fixture with three repositories. After a rescan the test takes the **second** repository, appends a line to its first tracked file, runs `gongjubao.compareThreeVersions` on that file's URI with the panel captured, and restores the file. HEAD in the page's data must equal `git show HEAD:<path>` run in that second repository, and Local must be the file with the extra line. Before 2026-10-08 the view used the first repository discovered, so a path present in both would have read the wrong one; this proves the repository is taken from the file, not from the order of discovery.

<a id="e2e-dif-022"></a>
## E2E-DIF-022 — navigation keymap in a real window (not implemented)

**Where:** mentioned only in the header comment of `tools/diff-options.test.mjs:4` ("`IT-DIF-*` and `E2E-DIF-022` need a host") · **Covers:** REQ-DIF-022

No test with this ID exists. What does exist is the data-level check in [UT-DIF-021](#ut-dif-021): the key table, the profile defaulting to off, and every profiled keybinding being gated on the setting. What an end-to-end test would add is pressing F7 and the others in a diff editor with the profile on and observing navigation.

<a id="e2e-dif-045"></a>
## E2E-DIF-045 — one direction in the hunk menu

**Where:** `tests/ui/log-hunk-direction.test.js:45` · **Covers:** REQ-DIF-045

A UI test in a real VS Code window, and the first one in the suite that drives a native workbench menu. It builds a commit on the current branch and a commit on an unmerged side branch, selects each commit in the log, clicks its file in the details pane to open the commit-versus-parent diff, and then opens the editor's context menu (via the Show Editor Context Menu command, because a right-click was measured to open the minimap's menu instead) and the Git submenu. For the commit already on HEAD the submenu must list Revert This Hunk and not Apply This Hunk; for the unmerged commit the reverse. The submenu is polled until it settles, and a round in which the diff editor is not in the DOM yet (`NoSuchElementError`) is a retry rather than the end of the wait, which is how the gate of 2026-11-01 failed with the diff on screen; a first case checks it with no diff open: the wait runs to its 3 s timeout and names what it saw (it failed on the lookup error before the fix). The menu is polled until it settles, because the context key takes one `merge-base` call to publish and the submenu briefly holds both entries. It asserts the submenu is non-empty, so a menu that never rendered cannot pass. The side branch and commits are removed afterwards.

```mermaid
flowchart TD
  A["Create commit on HEAD and commit on side branch"] --> B["Select commit in log"]
  B --> C["Click its file in the details pane"]
  C --> D["Show Editor Context Menu, open Git submenu"]
  D --> E{"Commit already on HEAD?"}
  E -->|"yes"| F["Revert This Hunk present, Apply absent"]
  E -->|"no"| G["Apply This Hunk present, Revert absent"]
```

<a id="ut-dif-070"></a>
## UT-DIF-070 — what is not text goes to VS Code's own diff

**Where:** `tools/two-way.test.mjs:59` · **Covers:** REQ-DIF-070

`textProblem` answers with the binary sentence for a text containing a NUL byte and with nothing for two ordinary texts. `overLimit` is true when either side is over the bound in megabytes, false at exactly the bound, never with a bound of 0, and never for a size that could not be found.

<a id="it-dif-070"></a>
## IT-DIF-070 — comparisons open side-by-side by default, in one reused tab

**Where:** `tests/integration/default/side-by-side-diff.test.ts:85` · **Covers:** REQ-DIF-070

With `diff.viewer` at `side-by-side`, **Compare with Staged Version** (Show Diff before REQ-DIF-103) on a changed file opens a webview tab titled `one.txt (Staged ↔ Local)`; the same on a second file shows it in the same tab, still one; on a file with a NUL byte it opens VS Code's own diff and says why. The control: with `native` (tier 2's setting for every other suite) Show Diff opens a text-diff tab and no side-by-side tab.

The size bound: a 1.4 MB file is first read in full with `diffEditor.maxFileSize` at 0 (the control), then, at 1, the tab opens with neither side read; a save from the page leaves the file untouched; and Diff Anyway reads both sides.

<a id="e2e-dif-070"></a>
## E2E-DIF-070 — too large to compare until Diff Anyway

**Where:** `tests/ui/fresh/side-by-side-too-large.test.js:36` · **Covers:** REQ-DIF-070

In the fresh window, whose settings put `diffEditor.maxFileSize` at 1, Show Diff on a 1.4 MB file opens the view with a notice naming the size and the bound and a focused **Diff Anyway** button, measured to sit within a tenth of the view from its centre in both directions, and both columns empty. Its off look, put on by script and measured: text and fill at 70 % through colour on the notice (`color-mix` of the button's colours with the editor background and transparent), opacity 1, a full `focusBorder` outline; dark, light and high-contrast shots focused. Clicked, the button is `aria-disabled` with *Loading both sides* as `aria-description` and tooltip, not `disabled`, and keeps the focus (the control: 08d153ef set `disabled`), and the notice is `aria-busy` with the wait indicator showing *Loading both sides…* (the control: caef158f showed none). Before that, with a NUL byte written into the working file, a click fails the load: the indicator stops, the notice is not `aria-busy`, the button has no `aria-disabled` or `aria-description` and its tooltip is the notice's message again, and the notice reads *Loading both sides failed. Diff Anyway tries again.* (the control: c713fb15 left the wait running and the button off). Clicking the button replaces the notice with the comparison, the one added line marked.

```mermaid
flowchart LR
  A["1.4 MB file, bound 1 MB"] --> B["Show Diff"] --> C["Notice and centred button, columns empty"]
  C --> D["Diff Anyway"] --> E["Both sides compared"]
```

<a id="e2e-dif-052"></a>
## E2E-DIF-052 — the three-column view's bands sit on their lines

**Where:** `tests/ui/fresh/three-way-bands.test.js:51` · **Covers:** REQ-DIF-052

In the fresh window: a 120-line file changed on line 10 in the index and differently on disk, opened through its row's **Compare HEAD, Staged and Local Version** in the changes tree. Each of the two bands' tops is within 2 px of the changed line's top in the panes it joins, as opened and after the panes scroll 60 px together. Without the view's correction for the column headings it fails, the bands 23 px high (198.3 against 221.3) — the measurement that showed the two-column view's one-line offset (E2E-DIF-071) was not shared by this one.

<a id="e2e-dif-055"></a>
## E2E-DIF-055 — every view opens at its first change

**Where:** `tests/ui/fresh/first-change.test.js:61` · **Covers:** REQ-DIF-055

In the fresh window: a 400-line file changed only at line 300, opened three ways — **Show Diff** (two columns), the changes tree's **Compare HEAD, Staged and Local Version** (three columns), and a conflict at line 300 through VS Code's **Resolve in Merge Editor** (the merge view). Without a scroll, every column must draw its line 300 inside its scrolled area; the two-column view's caret is on it, and the merge view's Result has the caret on the conflict's `<<<<<<<` line. The control: with the three pages as they were (5c7bb6d), all three cases fail with nothing of line 300 in view in any column. A fourth case follows the requirement's re-render clause: the merge panes are scrolled 240 px away from the placement, the first conflict is accepted by its arrow (the page is rebuilt), and each pane's scroll position must come back within 2 px. Its control, the restore switched off, fails by jumping to the next conflict (5932 px before, 7260 px after, every pane).

<a id="e2e-dif-071"></a>
## E2E-DIF-071 — two columns, as the side-by-side view draws them

**Where:** `tests/ui/fresh/side-by-side-diff.test.js:34` · **Covers:** REQ-DIF-071, REQ-DIF-072, REQ-DIF-073

In the fresh tier-3 window (the main one sets `native`): a committed file changed on its second line, the Changes row's **Compare with Staged Version** (Show Diff is HEAD ↔ working tree since REQ-DIF-103). The page has two CodeMirror editors headed `side-by-side-e2e.txt — Index` and `side-by-side-e2e.txt — Working Tree`, the first not editable and the second editable, the changed line marked `replace` on both sides, one link band and an arrow on the block. The band's top and the `←` arrow's top are within 2 px of the changed line's on screen: both used to sit 20 px, one line, high (the user's finding), which this case measured on the old code before the fix. E2E-DIF-072 runs inside it, on the comparison it opened.

<a id="it-dif-072"></a>
## IT-DIF-072 — Save writes the working column to the file, and nothing else

**Where:** `tests/integration/default/side-by-side-diff.test.ts:247`, `tests/integration/default/repository-links.test.ts:80` · **Covers:** REQ-DIF-072

A committed CRLF file changed on disk, compared side-by-side; the page's `save` with `\n` text writes the file back with `\r\n`, and nothing is staged. A second case opens `one.txt` side-by-side and plays the page reporting unsaved edits; Show Diff on `two.txt` must ask first. Dismissing the question keeps `one.txt` in the one tab; answering **Discard Edits** shows `two.txt`. On the old code the tab switched without asking (the control). One more: Save over a file that differs from HEAD makes one `refs/gongjubao/backup/` ref, whose blob reads back as the file before the save; the control, the file holds the saved text. It failed on a961c294 (no ref). A second block (`repository-links.test.ts`) saves over symbolic links, with the targets in a second folder of the test. A link that leads nowhere: the column shows the target path, the save creates no file, the message names the link, and the tab stays. A link to a file outside and one to a file in the repository: both files keep their text. A folder that became a link out of the repository: the column is empty and the file there keeps its text. A link that takes the file's place while the save asks about unsaved text: nothing is written through it. One case answers the question over the page, and one case answers it in the popup. Each case first makes sure where the save asks. The control: a file that is not there, also in folders that are not there, is made. On eb26196d, the save made the file of a link that leads nowhere and wrote to the file in the repository, and the column showed the text of a file outside. The save already refused an existing file outside and a folder that is a link. In the last case VS Code itself refused the save, so there only the message is new. The missing folders of the control are new too. The view still holds the unsaved text after a refused save. Typed text goes to VS Code's editor also when a file took the place of a link after the tab opened. When VS Code refuses that edit, the tab and its text stay, and a message says why (the message red on 1500ef91). Another comparison that takes the tab while the edit runs keeps its unsaved state (red on 1500ef91). A link that leads nowhere is refused by the save itself too.

<a id="e2e-dif-072"></a>
## E2E-DIF-072 — the working tree column is an editor, and Ctrl+S writes the file

**Where:** `tests/ui/fresh/side-by-side-diff.test.js:106` · **Covers:** REQ-DIF-072, REQ-DIF-073

Typing `five` at the end of the working-tree column makes the status read `2 changes` while the file on disk is unchanged; Ctrl+S writes it. Then the right column's arrow on the first block (dispatched in the page) puts `TWO` in the index through git, and the working tree is untouched.

<a id="ut-dif-073"></a>
## UT-DIF-073 — block actions, as the side-by-side view's arrows

**Where:** `tools/two-way.test.mjs:16` · **Covers:** REQ-DIF-073

On `a / old / c` against `a / new / extra / c`, one changed block: replace from either side, Shift's delete from the side's own lines, Ctrl's copy up and copy down keeping both; a commit is never a target, the index and the working tree are; lines are joined back with the original's line ending and final newline.

<a id="it-dif-073"></a>
## IT-DIF-073 — block actions write the index through git, and only where there is an index

**Where:** `tests/integration/default/side-by-side-diff.test.ts:175`, `tests/integration/default/repository-links.test.ts:271`, `tests/integration/default/file-conversion.test.ts:105` · **Covers:** REQ-DIF-073

An executable script (the index has mode 100755: the control, since the scratch repository has `core.fileMode` off) changed in two places; the page's `setIndex` with the first block taken stages exactly that text, keeps 100755, and leaves the working tree as it was. A comparison of two commits refuses both `setIndex` and `save`. One more: staging a block makes one `refs/gongjubao/backup/` ref, at the index entry's previous blob, which reads back as the old text; the control, the index holds the new text. It failed on a961c294 (no ref). A second block (`repository-links.test.ts`) sends the texts as the page builds them, with the line ends of the index's text, by the arrow of Staged ↔ Local and by the boxes of HEAD ↔ Local. A link that took the place of a file, and a file that took the place of a link: all taken gives the same index entry as `git add` makes, none taken gives HEAD's entry again, and a part is refused. A link target that is not UTF-8 keeps its bytes. A deleted link loses its entry. With `core.symlinks=false` each version keeps its mode. A file that changes while git reads it: the entry stays as it was, also one that only marks a new file (`git add -N`). An entry with `skip-worktree` or `assume-unchanged`: refused, and the message names the flag. Lines that are both the disk's and HEAD's: the arrow stages the disk's. A file with CRLF and the executable bit keeps both. A folder with a repository in it, in the place of a link or a file: the entry goes, and no submodule is staged. Red on 1500ef91, but for the change on disk and the CRLF case. A third block (`file-conversion.test.ts`, not on Windows) has files that git stores in another form than the disk: a filter (`tr`), `working-tree-encoding`, `ident`, line ends, and text that is not UTF-8. The expected entry is the one of `git add`. The whole file is staged as `git add` does it. A part is refused, with the message, when the form cannot be made from the text; the index keeps its entry and the plain text is not in the object store. A part of an `ident` file is stored as `$Id$`; an index with CRLF keeps it. Five of its six cases failed before the correction; the empty and the deleted file passed.

More cases of `file-conversion.test.ts`: with `core.safecrlf` and each setting that converts line ends, a part is staged. A file with a `text` attribute whose index has CRLF gets LF, as `git add` gives it, and a part of a file that git takes for binary is refused. When `.gitattributes` changes while the comparison stages, nothing is staged. A filter that fails and is not `required`: the text is stored as `git add` stores it, and a warning has the words of git.

A filter that works and writes a line `error:` of its own gives no warning.

<a id="ut-dif-074"></a>
## UT-DIF-074 — each column says which version it is

**Where:** `tools/two-way.test.mjs:77` · **Covers:** REQ-DIF-074

`paneHeading` gives `path @ 1a2b3c4` for a hash, `path @ HEAD` for a ref, `path — Index` and `path — Working Tree`.

<a id="ut-dif-076"></a>
## UT-DIF-076 — no proposed API, and nothing left that builds one

**Where:** `tools/variant.test.mjs:42` · **Covers:** REQ-DIF-076

No `package.json` script names a proposed variant, `.vscode-test.mjs` has no `proposed` label and passes no `--enable-proposed-api`, the local release runs no proposed step, and `tools/package-proposed.mjs` and `tests/integration/proposed/` are gone.

<a id="it-dif-076"></a>
## IT-DIF-076 — the build uses no proposed API, and stages without one

**Where:** `tests/integration/default/variant.test.ts:14` · **Covers:** REQ-DIF-076, REQ-PKG-026

In the running extension: no `enabledApiProposals`, neither gutter menu id, and the staging commands registered. Was IT-TST-056, the stable half of the two-variant test.

<a id="it-dif-090"></a>
## IT-DIF-090 — a diff anything else opens is replaced by the side-by-side view

**Where:** `tests/integration/default/side-by-side-diff.test.ts:628`, `tests/integration/default/repository-links.test.ts:502` · **Covers:** REQ-DIF-090

The test is the other extension: it calls `vscode.diff` on two files. With `diff.everywhere` on, the text-diff tab goes and the side-by-side tab shows them under the diff's title, and a save from the page writes the right-hand file. The control: with it off the text diff stays. IT-DIF-070's binary case is the other half — a native diff GongJuBao opened itself is not taken; it found the URIs reported by the tab encoded differently from the ones the extension built, which is why they are compared unencoded. A second block (`repository-links.test.ts`) hands over a diff whose right side is a symbolic link. Out of the repository, the save and the switch to VS Code's editor with typed text are refused, the file behind the link keeps its text and the tab stays. The controls: a link that stays in the repository is saved through and is still a link, and a file in no repository is saved. In no repository, a link that stays in the file's folder is saved through, and one that leaves it is refused (red on d20fd4a4).

<a id="it-dif-093"></a>
## IT-DIF-093 — a diff of two non-file documents opens side-by-side

**Where:** `tests/integration/default/everywhere-schemes.test.ts:11` · **Covers:** REQ-DIF-090

N5. Two untitled documents (`untitled:`, not `file:`) are compared through `vscode.diff`, the call the Explorer's **Compare Selected** makes; with the side-by-side viewer and `diff.everywhere` on, the side-by-side view must take the tab and show both texts. It passes on 0.11.1's code: a report from a WSL window is not a scheme filter, since the extension runs in the remote extension host, where the workspace's files are `file:` anyway. The control is the first assertion, that neither side is a file.

The second case closes the two untitled documents while the view stays open, then plays the page asking for a column's colours. No document may open again: the host's answer reads an untitled column only while its document is open, because opening its URI again makes a new document, which VS Code shows in a tab (IT-DIF-114 found two such tabs in a full `default` run). Red on main 2a33da50, with the two documents open again. After each case the untitled documents are reverted and closed, and no tab is left.

<a id="it-dif-091"></a>
## IT-DIF-091 — a merge editor anything opens is replaced by the merge view

**Where:** `tests/integration/default/side-by-side-diff.test.ts:678` · **Covers:** REQ-DIF-091

A conflicted `m.txt`, and VS Code's merge editor opened as the built-in Git extension opens it (`_open.mergeEditor`). With `merge.everywhere` on, the merge editor's tab goes, GongJuBao's merge view opens on the file, and the file on disk is as git left it; cleanup answers REQ-CNF-017's exit question with Exit, as tier 2 refuses dialogs. The control: with it off the merge editor stays and no merge view opens. The case is also the canary for the tab shape the takeover recognises.

<a id="e2e-dif-091"></a>
## E2E-DIF-091 — Resolve in Merge Editor opens GongJuBao's merge view

**Where:** `tests/ui/fresh/merge-everywhere.test.js:39` · **Covers:** REQ-DIF-091

In the fresh window (`merge.everywhere` on): a conflicted `merge-e2e.txt` is opened and the built-in Git extension's **Resolve in Merge Editor** button pressed, the route IT-DIF-091 imitates. The tab `Merge merge-e2e.txt` appears, no `Merging:` tab remains, no dialog is up, and the file on disk is as git left it. Run with `merge.everywhere` off it fails, the tabs then `merge-e2e.txt` and `Merging: merge-e2e.txt` — VS Code's merge editor, staying.

<a id="it-dif-092"></a>
## IT-DIF-092 — a staged file's comparison follows the file

**Where:** `tests/integration/default/staged-follow.test.ts:16` · **Covers:** REQ-DIF-092

`f.txt` committed, changed and staged, nothing unstaged; the editor opened beside the comparison and typed into without saving. **Compare with Staged Version** (Staged ↔ Local) shows both sides equal (the control), then the unsaved text in the working-tree column, then the next edit too — typed twice, because the page's own load-time redraw can read the first edit without anything following the typing. **Compare Staged with HEAD** stays two columns while the file matches the index (the control), becomes **HEAD | Staged | Local** with the unsaved edit in Local, follows a second edit, and returns to two columns, titled `f.txt (HEAD ↔ Staged)`, when the edit is undone. With the following disabled, each case fails. `f.txt` staged and changed again on disk (MM), **Compare Staged with HEAD** opens HEAD | Staged | Local; the index is then set to another text with `git update-index --cacheinfo`, outside the extension, which leaves the status letters MM, and the Staged column shows the new text. Red before the fix (the follow listened only to a change of the status letters; timed out with the old text), green after.

<a id="ut-dif-103"></a>
## UT-DIF-103 — the boxes from the index, the index from the boxes

**Where:** `tools/stage-boxes.test.mjs:20` · **Covers:** REQ-DIF-103

Pure, on `src/core/diff/stage-boxes.ts`. An example (HEAD lines 36–37 against working-tree lines 36–40) is one block of five units. An index equal to HEAD reads as nothing staged, one equal to the working tree as all staged; checking all writes the working tree's text and HEAD is not changed; line 38 alone writes HEAD with only that line added and reads back as that line, the block partly checked; unchecking all puts the block back to HEAD; a deleted line is staged by leaving it out; a block not touched keeps what the index holds, even a line the working tree no longer has; a block staged and then edited again reads as staged differently, and checking it stages what is seen. 500 generated files: every choice written reads back as a choice that writes the same index (identical lines can make two choices the same index). Only saved text is staged: with a new first line and an unsaved edit typed, the one block whose lines match the saved file maps onto it and the other two are held. Before the module existed the file failed to load. A second block (3 C1): with the index on the left and the working tree on the right a block arrow's tooltip is → *Revert to the staged text* and ← *Stage this block*, the other way round when the working tree is on the left, and *Replace the right/left block with this one* for any other pair, each followed by the Shift and Ctrl hints; red first (`arrowTitle` did not exist).

<a id="it-dif-103"></a>
## IT-DIF-103 — staging by checkbox, the host's half

**Where:** `tests/integration/default/stage-boxes.test.ts:26` · **Covers:** REQ-DIF-103

Real VS Code, the side-by-side view, the page's messages played by the test. Show Diff opens `s.txt (HEAD ↔ Local)` with HEAD's and the working tree's text and stages nothing by opening; a pending choice is not written until `stageNow` (the page's focus loss), and then the index holds it and HEAD is unchanged; a write that fails on focus loss (another git holding `.git/index.lock`) shows the host's error notification *Could not stage s.txt: Unable to create '…/index.lock': File exists.* once (git's fatal line, without the advice after it, *Another git process…*) and stages nothing; closing the tab writes what is pending; a choice taken back (`null`) writes nothing; unstaging all of a new file removes its index entry. Show Diff in New Window opens `s.txt (HEAD ↔ Local)` in a second group and stages what the page posts; Show Diff for This Change, with the caret on line 4, opens the same view, tells the page to open at working-tree line 3 (0-based) and stages; a staged row's click (its command read with the side-by-side view on is `gongjubao.showDiff`) opens HEAD ↔ Local, and unchecking everything puts HEAD's text back in the index; Compare with Staged Version stays `Staged ↔ Local` and refuses stage messages (the control for the stage flag). The three new routes were red first: the first two opened Staged ↔ Local, the staged row ran `compareStagedWithHead`. in a gated git (`withGatedGit`): with a choice pending on e.txt and `update-index` held, Show Diff on f.txt reads f.txt; the write then lands while f.txt's read is held, the rescan after it (`status`) is held, then let go, so e.txt's refresh starts and its read is held too (a read of e.txt before the rescan is another reader's), f.txt is shown, and when e.txt's refresh ends the tab still holds f.txt's texts; e.txt's choice is in the index and f.txt's untouched. Red on 7cecfd87: f.txt was not read until the write was released (timed out); with the refresh's guard alone taken out, e.txt's texts replaced f.txt's. Showing e.txt again reads its index (`show:0:e.txt`) only after the write's `update-index` (green before as well: the guard for the same-file wait). B1 (the release 0.11.16 review), in the gated git, with e.txt's two blocks (lines 1 and 5) and the first one's box ticked, the write of that choice held at `update-index`, either by showing f.txt (the write a new comparison starts) or by `stageNow` (focus loss); then e.txt shown again. The test plays the boxes alone (the page's own `stagePending` and `stageNow` are dropped) and awaits the page's `ready`; it lets the write go once e.txt waits for it (`waiting`) or, before the fix, once e.txt is shown and its page's `ready` redraw is done. Then the second block's box is ticked over the index the page was drawn from (`stageIndex`, through `stagedIndex` as the page's `sendPending` does) and written: the index keeps both blocks (`E1…E5`), the page was drawn from `E1\ne2…e5`, and e.txt's index is read after the write was let go. Red on 45c66793, both cases: the index ended `e1\ne2\ne3\ne4\nE5` (the first block unstaged), every read of e.txt's index before the write landed. `s.txt` with one block staged and one not, Show Diff, and the page's own first redraw done (its `ready`, then a `refresh`); then + on the file's row (`gongjubao.stage`) stages the whole file, and the boxes are drawn from it (`stageIndex`) without the tab being opened again; `git reset` outside draws them from HEAD's text, `git add` outside from the whole file again; the texts stay the same throughout. Red before the fix (the boxes still drawn from the partly staged index after +), green after. A second repository added by hand (`.vendored/other-…`), the page ready and its repository quiet (no read of `s.txt` for 700 ms); `refresh` of the other repository makes no git call that names `s.txt` within 500 ms, and a `refresh` of its own repository does (the control). Red before the roots were carried (`show HEAD:s.txt`, `cat-file -e`, `show:0:s.txt` for the other repository's refresh), and again with the tab's root check taken out; green after. The case above also guards the fix: a redraw for a change reads no index while the boxes' write is pending or running.

<a id="e2e-dif-103"></a>
## E2E-DIF-103 — staging by checkbox in a rendered window

**Where:** `tests/ui/fresh/stage-boxes.test.js:184` · **Covers:** REQ-DIF-103, REQ-A11Y-001

The fresh window (side-by-side by default). A file with a five-line block (HEAD lines 6–7, working-tree lines 6–10). Show Diff shows `@ HEAD` on the left, only → titled *Roll back this block*, and one block box named *Stage lines 6–10*, drawn rather than native (`appearance: none`, 16×16 px, 3 px radius, background and border the theme's `checkbox.background` and `checkbox.border`, no mark, the `focusBorder` outline; each colour compared with a probe painted from the same variable, which must be set). Clicking it checks it, a tick in `checkbox.foreground`, with a pending dot (on the box's wrapper, 6 px, the theme's `editorWarning.foreground`, at its top right; no shadow on the box) and the dot drawn inside the band (which clips), the badge *Not staged yet* right after the Working Tree heading's title, 12 px high, in the theme's badge colours, a solid border in `contrastBorder` (transparent outside High Contrast), with the tooltip *Staged when you leave this window*, the heading as high as HEAD's (one line) and the editors' top where it was before the click (0 px), no toolbar button's label wrapped (at 1077 px; with no badge, the control, none wraps either), and the index is unchanged until the Explorer takes the focus; then the index is the working tree's text and HEAD is unchanged, and the dot is gone. Unchecking unstages. The pointer on *added 8* shows one line box, *Stage line 8*; clicking it shows five line boxes with only line 8 checked and the block box partly checked (a dash in `checkbox.foreground`), and leaving stages line 8 alone. Reopened, the block reads partly checked and line 8 checked, every box named and in the tab order. In HEAD's column Ctrl+Space on line 7 checks its box and Space checks the whole block, and leaving stages it. In the working tree column Space and z type into *a8* with no box pending and no note, and Ctrl+S writes the file. An unsaved *X* typed into a checked block shows *Save to stage your edits* and leaving leaves the index unchanged; the badge is on one line and no label wraps; after Ctrl+S the badge reads *Not staged yet* and leaving stages the saved text. Watching the page's live region (`.waiting-status`) from then on: Ctrl+Space on HEAD's *old 6* writes *Staged when you leave this window* into it; Ctrl+Space on the next line, while that is pending, writes nothing more; leaving stages both lines and nothing about the staging is written. Before the read-out existed the first wait timed out. With `E2E_SHOTS` naming a folder, a last case saves the unchecked, checked-and-pending and partly-checked states in Dark Modern, Light Modern and High Contrast; otherwise it is skipped. a last case stages the whole file, clicks its staged row in the Changes view (clicked once the add's refresh has left the file one row, under Staged: a row found before that refresh was replaced under the click), and reads HEAD ↔ Local with every box checked; unchecking them and leaving puts HEAD's text back in the index. With nothing pending the badge takes no room at all (0 × 0; before, the hidden badge that its `display` rule still drew, 76 × 12 px, a short dash after the heading in the screenshots). On the real page: `b1-e.txt` with two one-line blocks (lines 2 and 6), *Stage lines 2–2* ticked, Show Diff on `b1-f.txt` (which writes it) and on `b1-e.txt` again, which shows the first block checked; ticking *Stage lines 6–6* and leaving stages both. Not a red control: without a gated git it cannot hold the write, so on 45c66793 it passes unless the race is hit (IT-DIF-103 holds it).


(b): the pointer over the box band at the height of `added 8`, not over the code, shows that line's box alone (red first: no line box). Over the block's own box the band shows none, so a click on the block box stays a click on the block.

(c), option A of `docs/design/mockups/stage-lines.html`: that hovered box and the block's box are both 4 px from the box layer's right edge (`.side-by-side-arrows`, inside the band's 1 px rules), line 8's box inside line 8's row and the block's box inside the row of *a5*, the line above the block. In line mode all six boxes are in that one column, each line's box on its own row. A last-but-one case commits `stage-top.txt` alone (`-- stage-top.txt`: the index holds stage-boxes.txt's staged lines, and a plain commit put them in HEAD, the first run), changes its first line, hovers it on the band and reads the block's box whole inside the band and apart from line 1's box. The same file loses HEAD's lines 5–6 below two lines added at the top, so that removed block's right-hand row (b7, row 7) is two rows below its HEAD rows: the pointer on the band at HEAD's *gone 5* shows *Stage the removal of line 5* on that row, and the block's box *Stage lines 5–6* sits in the same column on HEAD's *b4* row, the row above its first removed line (it heads the higher of its right-hand row and its first removed line's row, as in the mockup). Red first, on b5b7bd52's side-by-side.ts and side-by-side.css: the first three checks failed (the boxes at 5 and 25 px from the band's outer edge; line 1's box on the block box's 20–36 px); with only the removed-block rule taken back (the box above the right-hand row), the removed-block check alone failed (the box on the right-hand b4's row, a row lower). Open: `stage-next.txt` replaces HEAD's *old 2*–*old 3* with *new 2* and *old 5* with *new 5*, so the first block's removed line (*old 3*) has its box on HEAD's row 2, where the second block's box would sit (one row above *new 5*, row 3); with the pointer on the band at *old 3* the case asserts the second block's box clear of that line box, and a click where the line box is drawn ticks it and neither block box. The control, `stage-even.txt`, replaces *old 2*–*old 3* with *new 2*–*new 3*: no line removed, the last line box on the working tree's row 2 and the second block's box on row 3, apart, and the click ticks the line. Red on 3376fd87's `drawBoxes`: the control passed; the removed-line case failed, the removed line's box and the second block's box both at 59.2–75.2 px, 4 px from the band's edge. The chosen layout L (DESIGN 11.7): the line box on another block's box row is drawn at the band's left edge. Two more cases: variant 2 (`stage-middle.txt`, HEAD's *old 2*–*old 4* for *new 2*: the second block's box on the middle removed line, *old 3*) and the mirror (`stage-mirror.txt`, *new 2* and *added* for *old 2*, then *gone 4* removed: the removal-only block's box on the added line). Each case also checks that both block boxes keep `right: 4px` and their places from before the pointer arrived, and that the line box is at `left: 4px` in a clash and `right: 4px` in the control; with `E2E_SHOTS` set it saves the hovered case in three themes (`E2E-DIF-103-f163-*-{dark,light,hc}.png`). Red on 0c7e01ad's `drawBoxes`: the control passed, the removed-line case, variant 2 and the mirror failed, each with both boxes at 59.2–75.2 px, 4 px from the band's edge (the band 56 px wide); green with L. The → row (`stage-arrow.txt`: HEAD's *gone 2* removed, then *old 4* for *new 4*): the removed line's box, its own → and the second block's box share HEAD's row 1; the case asserts the →, the line box and the block box side by side apart, the line box at `left: 19px`, and that clicks on the line box, the second block's box and the → each reach their own (the first block, one line, follows its line; the → puts *gone 2* back in the working tree). Red on L: the line box at 4–20 px over the → at 0–18 px; green with mock163b, shot in three themes (`E2E-DIF-103-f163-stage-arrow-*.png`).
<a id="ut-dif-105"></a>
## UT-DIF-105 — a block's lines and its insertion line, by kind

**Where:** `tools/diff-colours.test.mjs:15` · **Covers:** REQ-DIF-105

Pure, on `src/core/diff/kinds.ts`. A removed block's lines take `tw-delete`, an added block's `tw-insert`, a replaced block's `tw-replace`; the insertion line on the side that lacks the lines takes their kind, `tw-gap-delete` on the new side for a removed line and `tw-gap-insert` on the old side for an added one. With it, UT-DIF-059's `chunkBlocks` keeps a removed block's kind (`delete`, for the change map's removed mark) and UT-DIF-051's `gapLines` answers each insertion line with its kind. A merge view side (`sideMarks`, `wordMarks`) is marked against the merged text: lines only on the side `tw-insert`, a replaced line `tw-replace` with its differing characters `tw-text-inserted`, the side's insertion line where the merged text has lines it lacks `tw-gap-above tw-gap-delete`, an open conflict's lines `tw-conflict` and no character marks (the conflict colour alone; the case failed with `clash` marked); before the change those were the side's tint and `mg-conflict-line`, and the case failed. The first two cases were written before `kinds.ts` existed (not run before it did).

<a id="ut-dif-100"></a>
## UT-DIF-100 — the changed characters of a changed line

**Where:** `tools/diff-colours.test.mjs:50` · **Covers:** REQ-DIF-100

Pure, `changedSpan` in `src/core/diff/kinds.ts`: the stretch between the two lines' common start and common end, on each side (`port = 8080;` against `port = 9090;` is `808` against `909`; an inserted letter is an empty stretch on the old side); nothing for two equal lines; all of two lines with nothing in common; a repeated character does not let the common start and end overlap.

<a id="ut-dif-108"></a>
## UT-DIF-108 — a changed block's lines paired by likeness, only what changed marked

**Where:** `tools/diff-colours.test.mjs:124` · **Covers:** REQ-DIF-108

Pure, on `src/core/diff/kinds.ts`. A sample block, ` // add each price` above three lines shifted two columns left with `item` renamed `entry`: `pairLines` pairs the three with the lines they became and the deleted one with none (red with the offset pairing restored: `[0, 0]`, `[1, 1]`, `[2, 2]`); `blockMarks` marks the indentation and the renamed variable on each, the deleted line `'whole'` (drawn as a whole line, REQ-DIF-123). `changedRanges`: a word replaced by one word narrowed to its differing characters (`808` in `8080` → `9090`, as REQ-DIF-100's), a whitespace run whole, two edits apart two marks with the text between unmarked. Lines alike at their offsets keep the offset pairing; lines with nothing alike pair with nothing and are `'whole'`. The merge view's `wordMarks` (`src/webview/merge-marks.ts`) marks a side holding the old block against merged text holding the new one the same way (red on b220f853: nothing, a block of unequal lengths was not marked).

<a id="e2e-dif-105"></a>
## E2E-DIF-105 — colours by kind, from the theme, in a rendered window

**Where:** `tests/ui/fresh/diff-colours.test.js:126` · **Covers:** REQ-DIF-105, REQ-DIF-100, REQ-DIF-123

The fresh window, Compare with Staged Version on a file with one removed, one changed and one added line. Every colour is compared with a probe painted from the same theme variable, which must be set. In Dark Modern (named by the acceptance) the removed line's background is `rgba(255, 0, 0, 0.2)` with a 3 px `#F85149` bar, the changed lines are their side's line colour (removed on the older side, inserted on the newer, REQ-DIF-123) with a `#0078D4` bar, the added line is the inserted background with a `#2EA043` bar; the new side's insertion line for the removed line is in the deleted colour and the old side's for the added line in the added colour; each band is outlined in its kind's colour, except the current change's band, which is in the frame colour (REQ-DIF-128); the change map has a removed mark, in the overview ruler's removed colour at full opacity. Light Modern and Dark High Contrast pass the same checks without a reload (the modified bar colour changes; high contrast has no line backgrounds). The changed characters (`808`, `909`) are marks, and in Dark Modern, Light Modern and the window's default theme (Dark 2026) each has no colour of its own and the theme's removed or inserted text colour as its one layer, over the line's colour (REQ-DIF-123; before: over the gutter colour at 50 %). Before the change: the removed line had the inserted green (`rgba(155, 185, 85, 0.2)`) and there were no character marks. The window's default theme is put back afterwards. With `E2E_SHOTS` set to a folder, a fourth case saves the diff in Dark 2026, Light 2026, Dark Modern, Light Modern and Dark High Contrast for a visual check (skipped otherwise).

<a id="e2e-dif-108"></a>
## E2E-DIF-108 — a changed block's lines paired by likeness, only what changed marked

**Where:** `tests/ui/fresh/block-pairs.test.js:39`, `tests/ui/fresh/block-pairs.test.js:88` (the merge view) · **Covers:** REQ-DIF-108, REQ-DIF-100

The fresh window, Compare with Staged Version on a sample block: a committed function whose ` // add each price` line is deleted and whose next three lines are shifted two columns left with `item` renamed `entry`. In the two-column diff the old side's four changed lines carry the marks ` // add each price` (whole, read from the line's own class since REQ-DIF-123), ` ` and `item`, ` ` and `item`, ` `; the new side's three ` ` and `entry`, ` ` and `entry`, ` `. Red on b220f853: every line compared with its neighbour, the marks nearly whole lines (`for (const item of items) {` against `for (const entry of items) {`). The merge view, the same block in a merge where ours changed it and theirs did not, with one line both changed so the file conflicts: Theirs' column holds the old block against the merged new one, and its changed lines carry the same marks as the diff's old side (red on b220f853: none, a block of unequal lengths was not marked; the hidden Base column holds the same lines, so only lines drawn as changed are read). Screenshots in Dark Modern, Light Modern and High Contrast, `.vscode-test/screenshots/dif108-block-{dark,light,hc}.png` and `dif108-merge-{dark,light,hc}.png`.

<a id="it-set-020"></a>
## IT-SET-020 — the welcome page, once, on first install

**Where:** `tests/integration/default/first-run.test.ts:16` · **Covers:** REQ-SET-020

Against a state store of the test's own, playing the page through `receive` and reading what it was given off `shown`. First run opens one `gongjubao.welcome` tab titled *GongJuBao Settings* (given the reason `install`) (none before, the control), showing the *Start here* settings at their defaults and writing none of them; a second `ask` on the same state opens nothing. A control's `set` on the User tab writes the user setting at once, and the page is given the written value. A key no setting has, a number for `git.path`, a value outside the setting's choices, a string for a boolean, a tab the window does not have (Remote in a local window) and a message without a tab are refused, and nothing is written. A user who has already set `merge.everywhere` gets no page. Under Shortcuts, with an empty user `keybindings.json` there is no row for `workbench.action.showCommands` (the control); after a user binding of Alt+Down to it, the page lists the Alt+Down conflict. Alt+9 and Alt+0 are offered for the Git and Commit tool windows, each with VS Code's own binding named. **Open Settings** opens the page after first run is over. The user's `keybindings.json` is restored after each case.

<a id="ut-set-041"></a>
## UT-SET-041 — the welcome page after every version change

**Where:** `tools/welcome-version.test.mjs:7` · **Covers:** REQ-SET-041

Tests `welcomeAfterUpdate(last, current)` (2A). It opens after a major or minor update (0.11.5 → 0.12.0, 0.11.5 → 1.0.0), a patch (0.11.5 → 0.11.6), a pre-release (0.12.0 → 0.13.0, 0.11.5 → 0.12.0-rc.1) and a downgrade (0.12.0 → 0.10.0); not on the same version, and not when nothing was recorded (an install from before the rule).

<a id="it-set-040"></a>
## IT-SET-040 — the welcome page sets the review mode

**Where:** `tests/integration/default/first-run.test.ts:259` · **Covers:** REQ-SET-040

The page given to the settings tab has a `reviewMode` row offering `none`, `some` and `all`, each choice carrying the setting's description, and shows the value in effect. A `set` message for `some` writes `some` to the user settings at once and the review status-bar item reads *Review: Some* (read off `reviewMode.statusText`); `none` hides the item; a value the setting does not take is refused and leaves `none`.

<a id="it-set-041"></a>
## IT-SET-041 — the welcome page after every version change

**Where:** `tests/integration/default/first-run.test.ts:162` · **Covers:** REQ-SET-041, REQ-SET-042

A state store that asked before and saw 0.11.5, and a `FirstRun` told it is 0.12.0: it opens one welcome tab (none before, the control) and records 0.12.0; asked again with the same store it opens nothing. A store that saw 0.11.5 told 0.11.6 (a patch), and one that saw 0.12.0 told 0.13.0 (a pre-release), each open the page (2A). No re-enable: a store that saw 0.12.0, started three more times at 0.12.0 locally and then as WSL (`host` `wsl`), opens nothing, which is what a re-enable, Restart Extensions and a host VS Code started again after it died look like; the control is the same store told 0.12.1, which opens the page, so the starts before could have. The box: the page is given `openOnUpdate` true by default; a non-boolean `openOnUpdate` message is refused and stores nothing, `false` is stored; then an update to 0.12.0 opens nothing and a further start at 0.12.0 (a re-enable) opens nothing either; ticked again, an update to 0.12.1 opens it. Two sides on one store: a local 0.11.13 and a WSL 0.11.14 (`host` `wsl`, standing in for `env.remoteName`) started in turn three times open nothing (before the fix the WSL start read the local version and opened the page every time); a WSL update to 0.11.15 then opens it with marks from 0.11.14, and the local 0.11.13 started after it opens nothing.

<a id="e2e-set-020"></a>
## E2E-SET-020 — the welcome page stacks its groups and rows

**Where:** `tests/ui/welcome.test.js:42` · **Covers:** REQ-SET-020

. In the real webview, *GongJuBao: Open Settings* opens the page, the page is laid out at a 1120 px width (set on the page: Electron's driver cannot size the window), and the box of every row (a setting, a shortcut conflict, an offered key) and of every group is read. No two rows and no two groups may overlap, and each group must start below the end of the one before. The test first checks that it read the page (at least six rows and three groups), then saves a screenshot to `.vscode-test/screenshots/e2e-set-020-welcome.png`. The control is the CSS before the fix: the page linked the Log's `webview.css`, whose `.row` is `position: absolute`, and every row was drawn at the same place.

<a id="e2e-set-042"></a>
## E2E-SET-042 — Start here at the top, and the box "Open this page after updates"

**Where:** `tests/ui/welcome.test.js:82` · **Covers:** REQ-SET-042

1B and 4A. In the real webview, *GongJuBao: Open Settings* opens the page: the first child of the settings is headed *Start here*, and the heading ends above the first setting control, and the banner holds a box labelled *Open this page after updates*, ticked. A click unticks it; the page closed and opened again shows it unticked (kept in the extension's global state). The test ticks it again, and the reopened page shows it ticked, so later suites find it as it was.

<a id="it-perf-115"></a>
## IT-PERF-115 — the hunk menu asks git once per switch, not once per event

**Where:** `tests/integration/default/hunk-action-probes.test.ts:18` · **Covers:** REQ-PERF-013

The executor is observed for `merge-base --is-ancestor`, the probe behind the hunk menu's direction (REQ-DIF-045). Opening a commit-against-commit comparison asks once; on the old code the events of that one switch asked twice. Going back to it from a plain file asks once more (the plain file published `none`), pinning and unpinning it asks nothing, and a commit made with the comparison still active is asked about at the next tab-state event, because HEAD is part of what the answer is cached on.

<a id="ut-dif-058"></a>
## UT-DIF-058 — the active theme's rules, read as the editor reads them

**Where:** `tools/token-theme.test.mjs:42`, `tools/token-theme.test.mjs:115`, `tools/token-spans.test.mjs:17`, `tools/token-spans.test.mjs:106`, `tools/token-paint.test.mjs:15` · **Covers:** REQ-DIF-058

H1 of the syntax-colouring work, the pure half, over a fixture list of theme contributions and their files. The theme `workbench.colorTheme` names is found by id, by label and by its old name (VS Code 1.141's renames, such as `Default Dark Modern` → `Dark Modern`), and an uninstalled one falls back to the kind's default (`Dark 2026`). A JSONC theme file with comments and trailing commas is read with its `include` chain, the included rules first and the file's own after, and `editor.foreground` from its colours; the rule for `comment` is the file's own colour. An include that leaves the extension's directory is refused and noted, a `.tmTheme` reference is noted rather than read, a missing file gives no rules (plain — the control), an include loop stops, and a JSONC error is noted while the rest reads. `editor.tokenColorCustomizations` lays the global block and then the `[Theme Name]` block over the theme — simple keys as VS Code maps them to scopes, `textMateRules` after — and a block for another theme is ignored. Only real colours pass (`#rgb` widened, `#rrggbb`, `#rrggbbaa`); a name, a `var`, a CSS payload or a number does not. A line that stops early once and then answers is coloured, tokenised twice (IT-DIF-058's cause: a fresh grammar compiles its regexes inside the first line's limit); a line that stops early twice is plain and is not tried a third time (the control). (`tools/token-paint.test.mjs`): `readableOn` leaves a colour that reads, lightens Dark+'s comment green on a dark highlight to between 4.5 and 4.8:1 with its hue within 4°, darkens a grey on a light highlight, takes the worst of several backgrounds, composites a translucent colour and returns what it cannot parse unchanged; `highlightRules` with Dark+'s values writes rules for the comment colour, the changed-character rule in its three nestings, and none for white.

H2, the grammars (second block): the installed extensions' `contributes.grammars` indexed over a fixture of three extensions. `typescript` resolves to `source.ts` from the first extension that contributes it, a later contribution of the same scope does not replace it, its embedded languages keep only string values, and a grammar injected into `source.ts` and `source.js` is listed for both; malformed entries (a numeric scope name, a string in the grammar list, an `injectTo` that is not a list, an extension with no `contributes`) are skipped. A language no extension colours has no scope, no grammar and no injections — plain text, the control. Language numbers are stable and start at 1.

H3, the tokeniser (third block, `tools/token-spans.test.mjs`): the colour and style vscode-textmate packs into a token are decoded from its bit layout; a line's tokens become integer quads `[from, to, colourId, style]`, spans in the editor's own look dropped and alike neighbours merged, an all-default line empty. Over a fake grammar, a line that stops at the time limit, a line over the length cap (never handed to the grammar) and a line whose tokenising throws are plain, and the next line carries on from the plain line's start state. The wall-time budget stops a request and says `partial`, and the next request carries on where it stopped. A later range starts from the nearest known line (100 lines tokenised, not 200), and an edit drops only the lines from its first changed line on. A request range is clamped to integers inside the document and to 2 000 lines; a string, `NaN` or `Infinity` gives null.

The fourth block runs the real engine: `vscode-textmate` on `vscode-oniguruma`'s WebAssembly, with a toy grammar holding `(a+)+$`, over a line of 10 000 a's between two good lines. The good lines are coloured (the control: the engine and theme work), the hostile line comes back plain (no spans: oniguruma's retry limit gives up its search) and is tried at most twice (tokfirst's retry), counted through a wrapper around the grammar; a hang is the test's 60 s timeout (a 2 s bound read 3.4 s at load 30).

H4, the page's half (fifth block, `tools/token-paint.test.mjs`): a span's classes are `tm-<colour id>` and one class per font-style bit (italic, bold, underline, strikethrough), nothing for any other bit; a line's quads become paintable ranges only when all four numbers are integers, the range lies inside the line, the colour id is inside the colour map and not 0, and the style is 0–15; a colour becomes a `--tm-<id>` custom property only when it is `#rrggbb` or `#rrggbbaa`; one rule per id is built from integers, bounded; and the request window is the visible lines and a screen either side, inside the document and the 2 000-line cap.

I44, the sixth block in `tools/token-theme.test.mjs`: why the views are not coloured. A missing theme in a remote session names the theme, the session (`wsl`) and `remote.extensionKind`; a built-in one (`Dark 2026`) says it is built into VS Code and cannot be installed there, without the setting, and the grammar line says the built-in grammars cannot be installed there (which offered the setting for Dark 2026). Locally the old sentence stands ("no theme named … is installed; text stays plain"). A missing grammar is reported only in a remote session; locally it is an ordinary plain-text language and nothing is said (the control).

(0.11.9 in WSL: no grammar for starlark, Bazel installed on the WSL side), a further block in `tools/token-theme.test.mjs`: `indexGrammarSources` merges the companion's grammars (the UI host's, first) with this side's extensions'. A language only this side has (`starlark`) resolves to this side's grammar, origin `local`, with its file; a scope both sides have keeps the companion's (origin `companion`, the control); injections come from both, each scope once; with nothing on this side the index is the companion's alone. The notice for a language neither side colours, with the companion, is *no grammar for starlark, neither on this computer nor where GongJuBao runs (remote session: wsl); text stays plain.*, and without the companion the remote-side sentence stands. The merge failed first (`indexGrammarSources` missing).

<a id="it-dif-058"></a>
## IT-DIF-058 — syntax colours read from the installed grammar and theme

**Where:** `tests/integration/default/syntax-tokens.test.ts:35`, `tests/integration/default/side-by-side-colours.test.ts:15`, `tests/integration/default/side-by-side-colours.test.ts:60` · **Covers:** REQ-DIF-058

In a real VS Code with its built-in extensions. The oracle is the theme's own file, read by the test and not by the service: the `comment` rule in `dark_vs.json` and `light_vs.json` (`theme-defaults`). With `workbench.colorTheme` at `Dark Modern`, the first line of a TypeScript document, `// a note`, has the dark file's comment colour; switched to `Light Modern`, the light file's — so the theme's include chain, the TypeScript grammar from `typescript-basics` and the recolour on a switch are all real. A `plaintext` document gets no spans (the control). A request for a version the document does not have, or with a string for a line number, gets null; one from -1 to 1e9 on a 3 000-line document is clamped to start at 0 and to at most 2 000 lines. This test found that H1 had broken activation. The second block plays the side-by-side view's page: a `.ts` file committed and changed, Show Diff, then `requestTokens` for each column. The working column gets exactly the spans the tokeniser gives the file, with its comment line coloured (the control); the index column, a git document, is coloured too; a request for another comparison, a third column or a column given as a string gets no answer. The third block does the same for the three-pane view of HEAD, the staged blob and the file: every pane's comment line is coloured (the staged blob served as an `gongjubao-git` document), and a fourth pane or another drawing's generation gets nothing.

a registry built in the test with a stub companion whose list has JSON and not TypeScript, which a built-in extension on this side contributes (the control: one does). `grammarFor('typescript')` returns a grammar read from this side's file, and the companion is not asked for `source.ts`; `grammarFor('json')` is asked of the companion by scope. It failed first: no grammar for typescript, because the companion's list was the whole index.

(`tests/integration/default/side-by-side-language.test.ts`): Show Diff of five files, each committed and changed, and `requestTokens` for the working column and then the staged column; each column's first line of code must be coloured. `control.sh` is coloured by its extension (the control). `run`, a script with no extension and a `#!/bin/bash` line, is coloured on both sides by its shebang. `settings.cfgx`, mapped to TypeScript by `files.associations` (`*.cfgx`), is coloured on both sides. `later`, whose shebang only the working copy has, is coloured on the staged side in the file's language. `chosen`, a file with no extension whose language the test sets to TypeScript with `setTextDocumentLanguage`, is coloured on both sides. The last two failed on the old code (the staged side was plain); the shebang and `files.associations` cases passed on it too, because VS Code gives the git document its language from its path and first line. A second group commits each file twice and opens the views with the Log resolved against a stub: a commit diff (`openFileDiff`) of `gained` (the shebang came) and `lost` (it went) colours both columns; `tools/onlyfile`, whose two revisions have no shebang and whose file on disk has one and is not loaded (the control asserts it), colours both columns; the three-pane view of `threefile` (HEAD and index without a shebang, the file with one) colours all three panes; Changes of `lostfile` (staged with a shebang, working copy without) colours both columns; `nowhere`, with no shebang anywhere, stays plain (the control), with `workbench.editor.languageDetection` off for that case: VS Code's detection gave the file document `shellscript` about 1 s after it opened, with no text editor showing it (measured), so a slow run coloured the working column.

Every case reads the answer to its own `requestTokens`: `receive` resolves with the answer it posted, or undefined when it posted none. The real page in the tab asks for colours too (column 0, then column 1, once it has loaded), and it did so while a test's request was in flight. A `lastTokens` field that kept the last answer then held the page's column-1 answer when the test asked for column 0 (flk058: *no answer for column 0*, `1 !== 0`, in the full `default` label; 5 of 5 with a 2 s wait before the read).

<a id="e2e-dif-058"></a>
## E2E-DIF-058 — the side-by-side view is syntax-coloured, and follows the theme

**Where:** `tests/ui/fresh/side-by-side-colours.test.js:43`, `tests/ui/fresh/side-by-side-colours.test.js:131` · **Covers:** REQ-DIF-058

In the fresh window, a TypeScript file committed and changed, compared with Show Diff. A span the page painted (`.tm-<id>`) in the working column has a computed colour other than its line's own (the editor's foreground); after Toggle between Light/Dark Themes the span's colour changes, still not the line's. The theme is toggled back afterwards. A second block opens Compare HEAD, Staged and Local Version on a TypeScript file from the Commit view and requires a painted span in each of the three panes whose colour is not its row's own.

A further case: a TypeScript file whose two comment lines changed, in Default Dark+, Default Light+ and Default High Contrast. Every painted token on a highlighted line is measured in the page: its own colour (`--tm-<id>`) and the colour drawn, each against the highlight as painted (the editor's background, the line's, and a changed character's two layers). The controls: some token is under 3:1 in its own colour, and some reads at 3:1 to 4.5:1. Every drawn colour reaches 2.95:1 (two-decimal rounding of computed colours), and a token that reads at 3:1 is drawn in its own colour (REQ-DIF-123: the target is 3:1, not 4.5:1). Measured, own → drawn: Dark+ comments 2.26 → 3.07, `const` 2.56 → 3.07, `"another"` 2.86 → 3.06, `more` 3.74 → 3.74; Light+ and High Contrast: every token already at 3.93:1 or more, kept. Red on 584ce381 (the 4.5:1 target): Dark+'s added comment, 3.38:1, moved to 6.84:1. A changed character, or a line marked whole, is measured through its shape in the pane's layer (REQ-DIF-123), under the line colour. Shots: `dif058-contrast-darkplus.png`, `-lightplus.png`, `-hc.png`.

A further case: a real selection in the working column, selected by keys (focus in the column, Ctrl+Home, Shift+Down twice) in Dark 2026, Dark 2026 with a pale opaque `editor.selectionBackground` (#ecdff0), Light 2026 and High Contrast: the selection layer's computed background is the theme's editor.selectionBackground and never CodeMirror's light default #d7d4f0 (red first: #d7d4f0 in all four); in High Contrast the selected text is the theme's selectionForeground (black); with the pale selection the guard sets `--ij-selection-foreground` to black and the text is black, in Dark 2026 it sets nothing, and in Light 2026 after the pale theme it is cleared again. Shots of each to `.vscode-test/screenshots/dif058-selection-{dark,pale,light,hc}.png`.

<a id="e2e-dif-106"></a>
## E2E-DIF-106 — JSON, YAML and an extension's grammar are coloured in the diff

**Where:** `tests/ui/fresh/diff-grammars.test.js:43` · **Covers:** REQ-DIF-058

named json, yaml and bazel. In the fresh window, `grammars.json`, `grammars.yaml` and `grammars.injfix` are committed and changed, and each is compared with **Show Diff**; the working column must hold a span the page painted (`.tm-<id>`) in a colour other than its line's own. JSON and YAML are built-in grammars. `.injfix` stands for bazel, whose grammar came from an installed extension: its grammar is the fixture extension in `tests/ui/fixtures/grammar-extension` (a comment, two keywords and a string), which `tools/run-ui-tests.mjs` packages with vsce and installs in every tier 3 window (UT-TST-030). The control, measured: with the runner's extras emptied (the fixture not installed), JSON and YAML passed and the `.injfix` case failed (*grammars.injfix is not syntax-coloured in the diff*). Local only: the WSL path is MV-ARC-045.

<a id="e2e-dif-059"></a>
## E2E-DIF-059 — the change map in the merge view

**Where:** `tests/ui/change-map.test.js:75` · **Covers:** REQ-DIF-059

In a real window, a merge of a 300-line README where both sides change lines 41 to 43 (one CONFLICT) and ours alone changes line 200, which the merge takes. The strip sits beside the right column's scroller, as tall as its track, with one conflict mark at 40/301 of its height and one change mark at 199/301 (within 2 px; the change inside the open conflict is not marked twice), in two different colours, and the viewport box over the first conflict. A real click on the change mark puts `line 200` at the middle of the right column and `O200` at the middle of the merged and left columns (within half a line), and the box centres on the mark (3 px). A click on the conflict mark brings the CONFLICT box to the merged column's middle; taking one side leaves the mark undimmed, taking the second dims it. Typing a new line in the merged column adds a mark; the suite then closes the view through `closeMergeView`, which waits for its "exit without applying changes?" (asked once the panel has gone) and answers Exit, so no modal is left for the next suite. The control is the first case: on a build without the map there is no strip, and it fails. A second file (`tests/ui/fresh/change-map-views.test.js`) does the same for the other two views, with a 300-line file changed in two places: in the two-column diff (Show Diff) the marks of lines 20 and 200 sit at their share of the strip (within 2 px), and a click on the lower one puts `line 200` and `CHANGED 200` at the middle of the two columns; in the three-pane view the HEAD–Staged change at line 50 and the Local change at line 250 are both marked on the Local pane, and a click on the lower one puts line 250 at the middle of all three panes. Clicks there are dispatched in the page. adds four cases there, red on main 58c1aa88 and green with the change: in the two-column diff each column has a strip and no native vertical scrollbar while a line wider than the column keeps the horizontal one; the left column's strip marks its side's lines 20 and 200, and both strips' change marks are the theme's `editorOverviewRuler.modifiedForeground` at full opacity; a press on the right strip's thumb does not scroll, and a 60 px drag scrolls by 60 px times the content's height over the strip's (within 40 px), both columns within 2 px of each other; in the three-pane view the Local pane's strip is its only vertical scrollbar. Six more: the strip is as wide as the horizontal bar (a square corner); Ctrl+wheel over the strip is not taken (the zoom) and a sideways wheel scrolls sideways; a `transparent` ruler token stays transparent at full strength; in Default Dark Modern, Light Modern, High Contrast and High Contrast Light (screenshots in `.vscode-test/screenshots/cmap163/`) the high-contrast thumb has no fill and the `contrastBorder` outline, and a resolved conflict mark keeps 3:1 against the strip wherever the conflict colour itself reaches 4.5:1 (dark: 3.39 at opacity.5, 2.32 at.35, red); a three-line file shows no thumb and still one mark per column; and on a wrapped 200-line file a 90 px thumb drag keeps the thumb's middle within 4 px of the pointer at each of three steps (7 px before the 20 px thumb grew about its middle, red). 4A adds two, red on 5748a399 (the branch before it: `Yours has no change map`, `pane 0 has no change map`) and green with the change: in the merge view Yours, Merged, Local and Base (with Base shown) each have a strip and no native vertical scrollbar; Yours marks only the CONFLICT (the merge took its line 200), Merged the CONFLICT box and line 200 (where it differs from Local), Base one conflict mark at line 41 and one change mark at 200 (red on 793ad4e3, where Base drew the conflict as two change marks, screenshots `merge-merged.png`, `merge-base.png`, and Base in Light Modern and High Contrast, `merge-base-light.png`, `merge-base-hc.png`); in the three-pane view each pane's strip is its only vertical scrollbar, and HEAD's and Staged's strips mark lines 50 and 250 at their own lines, like Local's (`three-pane.png`).

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| UT-DIF-057 | REQ-DIF-057 | Inside a replaced block the characters that differ are marked, and the marking is skipped above 20 000 characters. SHOULD, not built. |
| UT-DIF-058 (painting) | REQ-DIF-058 | The webviews painting the tokeniser's spans. The theme, the grammars and the tokeniser exist. |
| IT-DIF-002 | REQ-DIF-002 | Opening the same revision twice in a host reuses one document and no temporary files appear on disk. IT-DIF-001 covers the duplicate-document part only. |
| IT-DIF-003 | REQ-DIF-003 | Typing into the left (historical) pane of a revision diff is rejected. |
| IT-DIF-005 | REQ-DIF-005 | Reviewing a whole commit opens the multi-file changes editor via `vscode.changes`. IT-DIF-042 covers the same behaviour under REQ-DIF-042. |
| IT-DIF-010 | REQ-DIF-010 | One case per row of the comparison table: each command resolves to a registered command and produces the documented pair. The unit-level [UT-DIF-010](#ut-dif-010) checks the mapping, palette entries, the Ctrl+D binding and the editor submenu, but no host test runs each command. |
| IT-DIF-011 | REQ-DIF-011 | Compare with Clipboard diffs the active file, or the selection, against the clipboard. No test of any tier. |
| IT-DIF-012 | REQ-DIF-012 | A file renamed three commits ago diffs against its old path in a real repository. UT-DIF-012 covers only the parsing. |
| IT-DIF-021 | REQ-DIF-021 | The ignore policy is remembered separately for the log, commit and blame surfaces. |
| IT-DIF-030 | REQ-DIF-030 | Compare HEAD, Staged and Local Version opens a three-pane view. No test carries this ID; since 2026-10-08 the behaviour is covered by [IT-DIF-050](#it-dif-050) and [IT-DIF-001](#it-dif-001). |
| IT-DIF-044 | REQ-DIF-044 | A comparison that cannot be produced reports which one failed and why, and leaves the screen alone. The spec says the sweep that runs the eight routes is `IT-CMT-022`. |
| IT-DIF-056 | REQ-DIF-056 | Pushing one block of two from Local to Staged stages only that block, as `git diff --cached` shows. SHOULD, not built. |
| E2E-DIF-044 | REQ-DIF-044 | The reported click on Show Diff in the Commit window, observed end to end. The spec says the failure has not been reproduced. |
| E2E-DIF-052 | REQ-DIF-052 | Scrolling either column of an open three-pane tab moves the link bands with the lines they join. UT-DIF-052 covers the path only. |
| E2E-DIF-053 | REQ-DIF-053 | With ten lines inserted in Local, scrolling Local past them leaves Staged and HEAD showing the corresponding lines, not the same line numbers. UT-DIF-053 covers the mapping only. |
| E2E-CNF-031 | REQ-DIF-031 | During a merge of `feature/x` into `main`, the three-way panes name both branches. Listed under REQ-DIF-031 in the trace but the ID belongs to the conflicts area. |

<a id="ut-dif-101"></a>
## UT-DIF-101 — every webview toolbar draws icons only

**Where:** `tools/toolbar-icons.test.mjs:19` · **Covers:** REQ-DIF-101

`three-way.css` hides a button's text inside `.tw-toolbar`; each page with a toolbar (`side-by-side.css`, `three-way.css`, `merge.css`, `review.css`) loads that stylesheet, directly or by `@import`; `iconButton` gives every button an `aria-label`, its text or else its tooltip; a pressed toolbar toggle has the 2 px inset bar and `setPressed` leaves an icon toggle's icon alone; and the merge view's `.mg-toggle` group is a flex row centred like the toolbar. Before the change the first and last cases failed; before the design fixes, the bar and the group cases.

<a id="e2e-dif-101"></a>
## E2E-DIF-101 — the webview toolbars are icons with their names as tooltips

**Where:** `tests/ui/fresh/toolbar-icons.test.js:126` · **Covers:** REQ-DIF-101

A file with HEAD, staged and local versions and a conflicted file, in a 1440 px window. In the two-column diff (Compare with Staged Version), the three-pane view (Compare HEAD, Staged and Local Version) and the merge view (GongJuBao: Open in Merge View) every drawn toolbar button shows no word and has an icon, a tooltip and an `aria-label`; the toolbar takes one row and every button's top is the same; and Tab from the first button lands on three different toolbar buttons. In the merge view, with Blame turned on, both pressed toggles (Merged, Blame) keep their own icon, not the check, and have the inset bar under them, in `focusBorder` (the window's theme is Dark 2026). With `E2E_SHOTS` set it saves the three toolbars in Dark 2026, Light 2026 and Default High Contrast, the merge view with Merged and Blame pressed. Before the change all three cases failed on the words (*Previous Change*, *Next Change*, …; the merge view's labelled buttons also had no `aria-label`). Before the design fixes the merge case failed on the tops (Base and Merged at 2 px, the rest at 3 px), then, with the group aligned, on the check replacing *Merged*'s icon and no bar; and with the bar in `inputOption-activeBorder` it failed on its colour (rgb(42, 43, 44) against focusBorder rgba(57, 148, 188, 0.7)).

<a id="ut-dif-102"></a>
## UT-DIF-102 — the find widget: matches, options, count, next and previous, history

**Where:** `tools/diff-find.test.mjs:11` · **Covers:** REQ-DIF-102

`findMatches` finds every match of the query in a pane's lines, ignoring case unless Match Case, whole words only with Match Whole Word (`café` but not `caféine`), nothing for an empty query, `.` as a dot unless Use Regular Expression, the engine's message for an invalid pattern (`a(`), and no endless walk on an empty match (`x*`). `findCount` says *3 results* before one is current, *1 of 3* after, *1 result* and *No results* (what a screen reader hears, *1 of 3 found for 'needle'*, is read in E2E-DIF-110). `stepMatch` goes to the next and previous match and wraps at both ends. `pushHistory` keeps a field's history newest last, without copies, at most 50. Red first against the earlier core: 8 of 9 failed.

<a id="ut-dif-110"></a>
## UT-DIF-110 — the replacement

**Where:** `tools/diff-find.test.mjs:68` · **Covers:** REQ-DIF-110

`replacementFor` takes `$2$1 $& $$` as the groups, the match and a dollar with Use Regular Expression on, and the text as it is without; `preserveCase` gives the replacement the match's all upper, all lower or capitalised form, and leaves a mixed one alone. Red first: the functions did not exist.

<a id="ut-dif-111"></a>
## UT-DIF-111 — Find in Selection limits the matches to the range

**Where:** `tools/diff-find.test.mjs:97` · **Covers:** REQ-DIF-111

With `needle` on lines 5, 20 and 35 of 40, the range lines 1–10 counts 1 and no range 3; a match cut by the range's end is out. Red first: no range argument.

<a id="e2e-dif-102"></a>
## E2E-DIF-102 — Ctrl+F searches within the diff tabs

**Where:** `tests/ui/fresh/diff-find.test.js:198` · **Covers:** REQ-DIF-102

A 40-line file with `needle` on three lines, in the two-column diff and in the three-pane view (its field 230 px, parts not drawn left out of the inside-the-pane reading). A click in the right-most column and Ctrl+F open a find box in that column, with the focus in it, and in no other column; typing `needle` marks three matches there and none elsewhere, and the box says 3, its count in the UI font (the body's) and a CodeMirror match in `editor.findMatchHighlightBackground`, and with the box open `line 25` is level (within 1 px) in every column, the box and its controls are inside the right pane and the page does not scroll sideways; Enter makes one current (*1 of 3*; a CodeMirror current match in `editor.findMatchBackground`; the current match outlined 1 px in `editor.findMatchBorder`, falling back to `focusBorder`, in both views; the query field at least 160 px wide unless the box is at its pane's width; in a high-contrast theme nothing under the current match has a fill (it was CodeMirror's selection layer, in the theme's selection colour, hiding the text) and the other matches carry a dotted mark; in the three-pane view all three matches and the current one still drawn once the scrolled-to lines' syntax colours have redrawn their text), and a second screenshot (`…-current.png`) shows it; Escape closes the box and the focus is back in the text. Each reading is logged, and a screenshot of the open box is saved to `.vscode-test/screenshots/`. Before the change the two-column case failed on the count and the three-pane case on the box; before the look fix the two-column count was in the editor's monospace font and the matches in CodeMirror's own colour, and before the box floated it pushed its column down (two-column 514 against 540, three-pane 200, 200, 225); before the box was held inside the CodeMirror pane its controls spilled past the pane's right edge and the page scrolled sideways; and before the three-pane view redrew its ranges the matches vanished once the syntax colours arrived (0 drawn after Enter).


A block, *a text with hidden characters*: a line with U+200B, U+202E, U+2066 and U+2069 and a line of Hebrew and Arabic, in the two-column diff, the three-pane view and the merge view. Every column draws the four codes (`⟨U+202E⟩`) and none in the other line; Ctrl+F finds a word across U+200B; the two-column diff saves a typed character and the four characters stay in the file; a copy from the three-pane view has them. The merge view also has the code of U+200B of a branch name in the heading and in the label of its column. Red before: no code was drawn.

A third block, *a diff opened from the Log*: a commit changing `diff-find-log.txt`, its file clicked in the Log's details (a real click, retried while the pane redraws), and, once the diff's page has the focus (a key sent before its page had loaded was lost, 1 run in 4), Ctrl+F with nothing clicked in the diff opens the find box in the right column with the focus, and `needle` marks 3 there. Red first: no find box. Measured before the fix: the workbench's focus on its body and the diff's page without focus; the focus VS Code gives a new tab before its page has loaded goes nowhere, so the Log asks the side-by-side view to take it again when its page says it is ready (`reveal` without `preserveFocus`; a `workbench.action.focusActiveEditorGroup` right after opening was tried and did not help, measured), and the page takes Ctrl+F with no column focused into the column last used, else the working tree's. The two-column case was red once on that page handler (it took a Ctrl+F CodeMirror had already handled, so the focus left the find box) and is green with it skipping a handled key.
<a id="e2e-dif-110"></a>
## E2E-DIF-110 — the find widget in a real window

**Where:** `tests/ui/fresh/find-widget.test.js:82` · **Covers:** REQ-DIF-102, REQ-DIF-110, REQ-DIF-111, REQ-DIF-112

A fresh window, real key presses. The two-column diff of a 40-line file with `needle` on three lines: with the focus in the find field, F3 goes to *1 of 3* (read as *1 of 3 found for 'needle'*), Shift+F3 to *3 of 3*, and Alt+C, Alt+W, Alt+R and Alt+L each turn their toggle on and off with the focus kept and no letter typed into the field; there is one widget and no CodeMirror search panel; the working tree's change map holds the three ticks and the current one; Escape closes it, gives the text the focus and takes the ticks off. With the focus in the text, F3 opens the widget at the first match and leaves the focus in the text, Ctrl+H opens Replace with the focus in the replace field; Ctrl+F in HEAD's column moves the one widget there with its query, without Toggle Replace, with three ticks on HEAD's own change map (the map staying) and none left on the working tree's map, and Ctrl+H there says *Replace is off: HEAD is read-only.* Lines 1–10 selected by keys and Alt+L count 1 (the range drawn, one tick), off again 3; Alt+R and `a(` mark the field invalid with the engine's message. Enter in the replace field replaces one match, Ctrl+Alt+Enter the rest (*No results*), one Ctrl+Z gives back the Replace All and a second the single one. The merge view of a conflicted file (`needle` on lines 5 and 20 and in the base text of an open conflict at line 30): Ctrl+F in Merged and Up give the query the diff tab kept (the workspace's history), Ctrl+H opens Replace there, and a click in the read-only right column with Ctrl+H moves the widget there without Replace and with the note; in Merged, Replace All of `needle` by `pin` changes two and says *Replaced 2; 1 left inside a conflict still open.* Red first: on main all six cases failed (no widget). The probe before the build showed F3, Shift+F3, Ctrl+H and Alt+L reaching the page with the workbench acting on none of them. Ctrl+A in the find field selects it there and goes no further: the page counts `document.execCommand('selectAll')` and expects none, since VS Code ran Select All a round trip after an unstopped Ctrl+A, over what had been typed since (red on 1eac17ce: 2, one per Ctrl+A; the gates of 2026-11-09 left the field at `e`).

<a id="ut-dif-104"></a>
## UT-DIF-104 — the switch button, where it shows and what it says

**Where:** `tools/view-switch.test.mjs:33` · **Covers:** REQ-DIF-104

The manifest contributes the four switch commands with the `$(arrow-swap)` icon and a title naming where each goes, puts each in the editor title bar's `navigation` group with the when clause of REQ-DIF-104's table (the side-by-side diff, VS Code's text diff but not of untitled documents or an embedded one, VS Code's merge editor), none of them on the three-pane compare, and offers each in the Command Palette under the same clause. *Open in VS Code's Merge Editor* is on a `file.conflicted` row's menu in Changes and hidden from the Command Palette. Failed on the code before: the old clause and no such command.

<a id="it-dif-104"></a>
## IT-DIF-104 — switching a diff or a merge between VS Code's editor and this extension's view

**Where:** `tests/integration/default/view-switch.test.ts:41` · **Covers:** REQ-DIF-104

Nine cases, through the commands the buttons run. A Staged ↔ Local comparison in the side-by-side tab switches to VS Code's diff (the page answers the request itself), the index on the left and the file on the right, in the same group, and `diff.everywhere` does not take it back within a second; switching back shows the same two texts side-by-side. Typed text the page hands over arrives in the file's document unsaved, nothing on disk, nothing asked. Text typed in VS Code's diff is shown by the side-by-side view after the switch and kept unsaved by its document, in a tab of its own. A conflicted file's merge view switches to VS Code's merge editor through `git.openMergeEditor` (the case first asserts the built-in Git extension still has that command, so it goes red if VS Code drops or renames it), on the same file, `merge.everywhere` does not take it back, and it switches back after asking once (the merge editor's result is unsaved from the start; the case waits for it to be, since it turns unsaved after the tab shows). On sha256 objects with VS Code before 1.148 it asks nothing: the built-in Git extension asks for the stages by a 40-digit ref, VS Code's merge editor cannot load them ("Unable to resolve nonexistent file", VS Code 1.144.0 and 1.147.0), and its result never turns unsaved. VS Code 1.148.0 loads them, and the case asks once there too (flk204: 3 of 3 runs). The third case waits for the diff's right side to become an editor: the tab is there before its editors are. With `git.enabled` off, the switch and *Open in VS Code's Merge Editor* each say *VS Code's merge editor is opened through the built-in Git extension, which is turned off (git.enabled).* with *Open Setting*, and the merge view stays, no merge editor opened. *Open in VS Code's Merge Editor* on the conflicted file's Changes row opens VS Code's merge editor on that file. With resolution work in the merge view the switch asks: Cancel keeps the view, *Discard and Switch* switches, and closing the view does not ask a second time. That case sends its edit only after the real page's last load report (its counter's report, 200 ms after `ready`), which says "not edited" and otherwise overwrote the test's edit. After each case, an open merge editor's result is waited for before the editor is closed: closed while it still loaded, it made its result after the revert, and an unsaved m.txt ("base") stayed for the later suites (IT-DIF-122 showed it as the working tree). The eighth hands the handover, through `documents.open`, a document VS Code closed (`closedDocument`) with three lines while the file has five: the page's text goes into the open document whole (red without `liveDocument`: the closed document's line count replaced only the first lines, and the last line stayed after the text). In an untrusted workspace a switch with typed text is refused: the view stays with its text, and the document is as it was. A switch with no typed text works.

```mermaid
flowchart LR
  A["side-by-side tab"] -->|"switchToNative: page hands over text and line"| B["VS Code's diff (own native)"]
  B -->|"switchToSideBySide"| A
  C["merge view"] -->|"switchToNative: ask if unsaved work"| D["VS Code's merge editor via git.openMergeEditor"]
  D -->|"switchToOurs: ask if unsaved work"| C
```

<a id="ut-dif-106"></a>
## UT-DIF-106 — Add Selection to Chat: the working tree's lines and the chat command's arguments

**Where:** `tools/chat-selection.test.mjs:25` · **Covers:** REQ-DIF-106

Twelve cases on `src/core/diff/chat.ts`. A working-tree selection passes through; a selection in the other column moves by the blocks above it (an insertion shifts it), an end inside a changed block takes the block's whole working-tree extent, a selection spanning a deleted block keeps the lines around it, only deleted lines give no range, and no working-tree column gives none; the working tree on the left maps the same way. The range is a plain object, 1-based, from column 1 to past the last line's last character; the arguments carry the range when there is one and only the URI otherwise. slice 3: the manifest's one `webview/context` entry for `gongjubao.diffView.addSelectionToChat` is `webviewId == 'gongjubao.sideBySideDiff' && webviewSection == sideBySideText && gongjubao.chatAvailable` in group `1_chat`, `SIDE_BY_SIDE_TEXT_CONTEXT` is `{webviewSection: 'sideBySideText'}`, and the page writes it on each column and adds no `contextmenu` listener (source check; red on 4d9dedba: 2 failing).

<a id="it-dif-106"></a>
## IT-DIF-106 — Add Selection to Chat attaches the working-tree file at the selected lines

**Where:** `tests/integration/default/chat-selection.test.ts:16` · **Covers:** REQ-DIF-106

Two cases, `workbench.action.chat.open` stubbed (every other command runs). A Compare with Staged Version tab on a file whose working tree has one more line at the top: the page's selection of the working tree's lines 2–5, then the command, calls chat once with the working-tree file and `{2, 1, 5, 5}`, a plain object; the staged column's lines 2–3 attach the working tree's 3–4. The second case reads VS Code's default keybindings (the control: Open Chat's own binding is in them) and asserts no default takes the key the manifest binds.

<a id="e2e-dif-107"></a>
## E2E-DIF-107 — Add Selection to Chat in a rendered window

**Where:** `tests/ui/fresh/chat-selection.test.js:66` · **Covers:** REQ-DIF-106

The fresh window, Show Diff on a file whose working tree has one more line at the top. The toolbar's chat button shows (chat is available in the test VS Code). Lines 2–5 of the working-tree column selected with the keys (Ctrl+Home, Down, Shift+Down three times, Shift+End), then Ctrl+Alt+Shift+C pressed in the page: VS Code's chat shows a chip reading `chat-selection.txt:2-5` (the control: no such chip before the key). a new chat (its New Chat button; the first case's `:2-5` chip gone, the control that it is empty), lines 2–3 selected, a right-click in the working-tree column and *Add Selection to Chat* picked from VS Code's own menu by Down and Enter give a chip reading `chat-selection.txt:2-3` (the control: none before). Then in Dark 2026, Light 2026 and High Contrast: the button is drawn, its tooltip names the key, a right-click in the working-tree column draws no menu in the page and opens VS Code's own with *Add Selection to Chat* first (VS Code's Cut, Copy and Paste below it), and a shot `dif107-chat-<theme>.png` is saved. (under REQ-DIF-058.)

<a id="ut-dif-107"></a>
## UT-DIF-107 — word wrap: the setting with Alt+Z's override, the page's check, the lines in view

**Where:** `tools/word-wrap.test.mjs:12` · **Covers:** REQ-DIF-107

Five cases on `src/core/diff/word-wrap.ts`. With no override each `editor.wordWrap` value passes through with its column; Alt+Z on keeps a wrapping mode and turns `off` into `on`, Alt+Z off gives `off`; an unknown mode reads as `off` and an unusable column as 80; the page takes only a known mode and a whole column from 1 to 10000. The lines in view come from the lines as drawn: with line 10 wrapped to ten rows, a view at line 90's top asks for lines 85–100, where the old `scrollTop / lineHeight` (the control) asked for 94–100 and left 90–93 uncoloured.

<a id="it-dif-107"></a>
## IT-DIF-107 — Toggle Word Wrap is a session override that never writes editor.wordWrap

**Where:** `tests/integration/default/word-wrap.test.ts:18` · **Covers:** REQ-DIF-107

Two cases. A Compare with Staged Version tab, its `postWrap` watched: the command posts `on` at 80, then `off`, then `on` again, and no `editor.wordWrap` is written at the user's, the workspace's or the folder's scope (the control: the setting reads `off` and nothing was written before); a `wordWrapColumn` of 33 written to the user settings drops the override and the tab is told `off` at 33; a `[plaintext]` `wordWrap` of `bounded` reaches the `.txt` tab, and the command then gives `off` and back `bounded`. The second case reads the manifest: Alt+Z is bound three times, one `when` per panel (the startup check reads a clause by `&&` only); VS Code's defaults hold its own Alt+Z for `editor.action.toggleWordWrap` with no `when` (the control), and the startup check finds no conflict for ours: it reads no VS Code default, which ranks below an extension's binding.

<a id="e2e-dif-108"></a>
## E2E-DIF-108 — word wrap in the diff and merge tabs, in a rendered window

**Where:** `tests/ui/fresh/word-wrap.test.js:69` · **Covers:** REQ-DIF-107

The fresh window, real key presses. Show Diff on a file with a 600-character line 2, line 3 changed and a long line added after line 4: unwrapped at first (the control), line 50 put in the working tree's middle, then Alt+Z wraps both columns, line 50 stays in the middle and level in both, nothing is written to the user's or the folder's settings and no `z` is typed; at the top the long line is three rows or more in each column, line 3's band runs from HEAD's line 3 to the working tree's as drawn, and the block's box sits on the row above the block. With frames held back 800 ms (a loaded or throttled webview), Alt+Z turns the wrap back on from line 50 and the working tree is scrolled to the top before CodeMirror places the middle line: it stays at the top (the gate on c1c952d5 saw it taken back to line 50, as CodeMirror applied the held `scrollIntoView` in the measure the scroll set off). A three-pane tab of a 200-line JavaScript file opened next is wrapped already (the override holds for every tab), and three quarters down its right pane the lines in view are coloured (red with the old token window: 151–153 uncoloured); Alt+Z unwraps it. A conflicted file's merge view opens unwrapped; the cursor moved up and down in Merged until CodeMirror holds the column at its widest line by an inline `flex-basis` (the control); Alt+Z wraps it without typing into Merged, and a `[plaintext]` `wordWrapColumn` of 20 written to the user settings drops the override and wraps it at 20: a 21-character line on two rows, a 20-character line on one. Before the flk108 fix, red 2 of 2 alone: that `flex-basis` outranked the theme's, and Merged stayed 5040 px wide (the gate on f24549d0 failed so once in the whole fresh window, the click alone having left it). The JavaScript file's three-pane tab under that setting stays unwrapped.

<a id="e2e-dif-113"></a>
## E2E-DIF-113 — the user's editor keys in the diff and merge tabs, in a real window

**Where:** `tests/ui/fresh/editor-keys.test.js:88` · **Covers:** REQ-DIF-113

The fresh window, the scratch repository, the user's keybindings.json seeded with Delete Line moved from Ctrl+Shift+K to Ctrl+Y (which VS Code's default gives Redo). Real key presses in the side-by-side diff's working-tree column of a JavaScript file: Ctrl+End and Ctrl+Home go to the last and the first line; the user's Ctrl+Y deletes the line and the removed Ctrl+Shift+K does not, and Ctrl+Z takes it back in one step, nothing undone twice; Ctrl+/ comments the line; Ctrl+D adds the next match to the selection; Ctrl+A selects the column, not the page; Alt+Down stays Next Change and moves no line; a binding written to keybindings.json while the tab is open works with one press once the page holds one key more (its `data-editor-keys` count). The column is read from CodeMirror's state (through the content element's `cmTile`), not its drawn lines, so a scroll does not read as an edit. In the three-pane view Ctrl+End goes to the bottom and Ctrl+D is no longer Next Change. Before, on d7207268 with only this suite: 6 of 8 failed (Ctrl+End/Home and Ctrl+A already worked: CodeMirror's own keys and `keepSelectAllInFields`).

<a id="ut-dif-114"></a>
## UT-DIF-114 — the Compare view's comparisons

**Where:** `tools/compare-stack.test.mjs:14` · **Covers:** REQ-DIF-114

Pure, `src/core/compare/stack.ts`. The listing is `git diff --name-status -z -M --end-of-options <ref> -- [<folder>]` (a ref beginning with `-` past the options). Comparisons stack newest first; the same ref and folder again focuses the open one, its files refreshed, and the same ref on another folder is another root; Close drops one. Change Ref… keeps a root's place, and folds into a root already open for the new ref and folder; Widen to Repository drops the folder, and folds into the ref's whole-repository root; a root with no folder has nothing to widen. A root reads `main ↔ Working Tree` with the folder and the count in the host's words (`2 files`, `src/ui · 1 file`, `src/ui · nothing differs`); its files are a directory tree or a flat list, a rename keeping its old path, and two roots listing the same file keep their own row ids. A comparison from a ref carries its right side when that is a commit (Compare with Remote's `origin/main ↔ HEAD`, listed as `<ref> HEAD`) and a listing pair of its own when it is not the two sides (a Log commit against the working tree lists `<parent> <hash>`, its hash shortened to eight in the label); Change Ref… drops that pair, and a whole-repository comparison keeps the id it had. Before: the module did not exist.

<a id="it-dif-114"></a>
## IT-DIF-114 — a ref compared with the working tree in the Compare view

**Where:** `tests/integration/default/compare-view.test.ts:16` · **Covers:** REQ-DIF-114

Each case commits `cmp-base` (branch and tag `cmp-tag`) with `src/ui/{kept,gone,old}.ts` and `top.ts`, then leaves kept.ts modified, gone.ts deleted, old.ts renamed to new.ts (staged, so git pairs them), top.ts modified and `src/ui/stray.ts` untracked. The quick pick is answered with the ref by label. Compare with Branch or Tag… on the Explorer's `src/ui`: one root `cmp-base ↔ Working Tree | src/ui · 3 files` listing gone.ts (deleted), kept.ts (modified) and new.ts (renamed from old.ts), not stray.ts; the root is selected, no tab opens, and the page was sent gone.ts with `D` in the deleted colour and struck, new.ts with `← old.ts` (from its own folder) as description, the root's tooltip `cmp-base ↔ Working Tree · src/ui · 3 files`, and no box on any row. The folder of the repository with a `/` at its end gives the whole repository (`| 4 files`). Then `cmp-tag` on the repository stacks above (`| 4 files`), open, with the earlier root closed; `cmp-base` on `src/ui` again adds nothing, selects that root and makes it the open one; Change Ref… to `main` on the top root (from its row context, as the page's menu hands it) relabels it; Widen to Repository on the folder's root makes it `| 4 files` with top.ts; Close takes one root and Close All the other. Restoring gone.ts leaves the root at `| 3 files` on the next refresh (live); a file row's command is Open Compared File and opens kept.ts; View as List gives the flat list, labelled by whole paths as the Changes page's list is, the rename's description `← src/ui/old.ts`, and View as Tree the tree again; Collapse All leaves only the root drawn. On `top.ts` the command opens its diff and adds no root. An edit that leaves the status letters as they were is listed again: `cmp-same` is a commit whose top.ts is the working tree's, so a comparison with it lists no top.ts; `top = 3` written keeps top.ts's status letters (the control asserts it), and the page is sent top.ts. Before: 0 redraws, the page waited 10 s without it, because Compare listed again only on a state change. Before the view: the API had no Compare view and the suite did not compile.

<a id="e2e-dif-114"></a>
## E2E-DIF-114 — the Compare view, in a real window

**Where:** `tests/ui/compare-view.test.js:51` · **Covers:** REQ-DIF-114

The scratch repository with `cmpe2e/{kept,gone,same}.txt` committed as branch `cmp-e2e`, then kept.txt changed and gone.txt deleted. The Compare section is in the Commit side bar at first and reads *No comparisons*; the heights of the container's panes are taken. A right-click on the Changes page's `cmpe2e` folder opens VS Code's menu; the keys pick *Compare with Branch or Tag…*, `cmp-e2e` is typed into the picker and Enter takes it. The Compare section appears right under Changes, and its page draws `cmp-e2e ↔ Working Tree` (`cmpe2e · 2 files`), the folder, then gone.txt and kept.txt: tree items of 22 px with levels 1, 2, 3, 3, no boxes, the letters D and M at the right end in the same colour as their names (the two colours apart), gone.txt struck through and kept.txt not. In the page, End reaches kept.txt and Enter opens its tab; *Close All* from the palette takes the last comparison, the section reads *No comparisons* again and every pane of the container has the height it had before. Before (77d6873c with only this file, run in a detached checkout): no ref picker appeared after *Compare with Branch or Tag…* on the folder (waited 10 s), and no page with the Compare tree (waited 30 s): 0 passing, 2 failing. It runs in the main window, before E2E-CMT-084: when the view was shown by a `when` (`gongjubao.comparing`), its going made VS Code share the container out evenly, and the Message view's body measured 249 px after this suite, 120 px alone.

<a id="ut-dif-113"></a>
## UT-DIF-113 — the user's editor keys in the diff and merge columns

**Where:** `tools/editor-keys.test.mjs:31` · **Covers:** REQ-DIF-113

Pure, `src/core/commands/keys.ts`. `codeMirrorKey` names `ctrl+shift+k` as `Ctrl-Shift-k`, `alt+up` as `Alt-ArrowUp`, `cmd+/` as `Meta-/`, F-keys, PageDown and Space, and refuses a chord, a scan code and a numpad key. `editorKeymap` over a slice of VS Code's defaults gives Select All, Undo, both Redo keys, Ctrl+Home/End, Delete Line, Ctrl+D and Ctrl+/, and leaves Alt+Up/Down (ours), a chord and a command outside the table (Cursor Undo) alone; our Show Diff's Ctrl+D, whose `when` holds only in the Changes view, takes nothing (red before: Ctrl+D missing). With Delete Line moved to Ctrl+Y and removed from Ctrl+Shift+K, Ctrl+Y is Delete Line (the user's binding wins Redo's default) and Ctrl+Shift+K is nothing; a key the user gives another command without `when` (Ctrl+D) leaves the table. Move Line takes Alt+Up/Down only once the user removed ours, and any key the user gives it. `commentTokens` knows TypeScript, Python and HTML and nothing of plain text. Before: the exports did not exist, all five failed.

<a id="ut-dif-116"></a>
## UT-DIF-116 — Ctrl+A in a page with text columns selects a column, never the page

**Where:** `tools/read-only-columns.test.mjs:29` · **Covers:** REQ-DIF-116

Under plain Node with a stand-in document: `keepSelectAllInFields` given a column callback selects the column on Ctrl+A that reaches the document and stops the key (`preventDefault` and `stopPropagation`, so VS Code's frame sends no Select All back); a text field still selects itself; Ctrl+C is left alone, and so is Ctrl+A when the page has no column to select. Read from the source: no CodeMirror column of the diff or the merge view sets `EditorView.editable` (a read-only one is `EditorState.readOnly` alone, so it takes the focus), and the diff, merge and three-pane pages each pass a column callback. Red first: on the old `select-all.ts` and columns three of the five cases failed (the callback ignored, `EditorView.editable.of(` in both pages, no callback passed).

<a id="e2e-dif-116"></a>
## E2E-DIF-116 — Ctrl+A in a read-only column selects its text

**Where:** `tests/ui/fresh/read-only-columns.test.js:82` · **Covers:** REQ-DIF-116

A fresh window, real keys. Staged ↔ Local (Compare with Staged Version, no staging boxes): a click in the Index column gives it the focus, Ctrl+A selects exactly its text (no title in it), VS Code runs no `document.execCommand('selectAll')` in the 500 ms after, Ctrl+C copies the text alone, the column says `aria-readonly="true"`, and `x`, Backspace and Enter leave it as it was; with a toolbar button focused, Ctrl+A selects the Index column's text again. The merge view of a conflicted file: the same for Yours and for Theirs. The three-pane view (HEAD, Staged, Local): a pane's Ctrl+A and Ctrl+C give its text without line numbers. Written for; not run yet (the machine was in a landing gate).

<a id="ut-dif-117"></a>
## UT-DIF-117 — the read-only columns' tint is a contributed theme colour

**Where:** `tools/read-only-columns.test.mjs:86` · **Covers:** REQ-DIF-117

Reads the manifest and the page sources. `package.json` contributes `gongjubao.readOnlyBackground` with dark `#ffffff08`, light `#00000008` and `#00000000` in both high-contrast kinds, its description in `package.nls.json`; `side-by-side.css` lays it as a gradient over `--vscode-editor-background` on a `.side-by-side-ro` column's editor and as a gradient on its gutter, and a dashed `contrastBorder` outline on it while not focused; `three-way.css` gives a `.tw-ro` pane's scroller the tint; the diff marks every column but the working tree's `side-by-side-ro`, the merge view its read-only columns, the three-pane view a read-only pane `tw-ro`. Red first: on the commit before all three cases failed (no colour, no rule, no class).

<a id="e2e-dif-117"></a>
## E2E-DIF-117 — a read-only column is tinted, the working tree is not

**Where:** `tests/ui/fresh/read-only-columns.test.js:220` · **Covers:** REQ-DIF-117

A fresh window, Staged ↔ Local, in Default Dark Modern, Default Light Modern and Default High Contrast (the user settings file, put back after): a probe painted from `--vscode-gongjubao-readOnlyBackground` is the contributed default (about `rgba(255, 255, 255, 0.03)`, `rgba(0, 0, 0, 0.04)`, transparent); the Index column's editor and gutter backgrounds carry it, over the editor background; the working tree's editor has no background image and the editor background; the Index column's outline is dashed in `contrastBorder` (set in high contrast, the control). Then a screenshot per theme, `.vscode-test/screenshots/read-only-tint-<theme>.png`, for a visual check. Written for; not run yet (the machine was in a landing gate).

<a id="ut-dif-118"></a>
## UT-DIF-118 — a view writes once at a time, and a press while busy is refused, not queued

**Where:** `tools/write-guard.test.mjs:24` · **Covers:** REQ-DIF-118

`WriteGuard` (`src/core/diff/write-guard.ts`), with a recorded `post`: a press posts its label, each step (`say`) and idle at the end; a second press while the first runs is refused, runs nothing and posts the running write's state again, marked `refused` so the page reads the reason out, and the next press after it runs; a write that throws still ends idle; while the repository is locked a press is refused and the reason is posted with whether the lock reaches the working tree (`tree`), and unlocking posts idle once; a press that writes only the working file (`file`, the diff's Save) runs under a lock on the index and is refused under one on the working tree, while an arrow is refused under both; the boxes' held writes run in turn under a lock, a press meanwhile is refused, and the guard ends locked; a lock its own commands make during its write posts nothing, and the write ends idle when nothing is queued, or locked when another job is; a held write (the boxes) runs while a press runs, and idle comes only when the last one ends; a post that throws (the tab closed while its boxes are written, *Webview is disposed*) leaves the guard idle and usable (red on affa0164, where the count stayed up and every later press was refused: the whole `default` label had 11 failures from it). `writeText` reads the localised words from the page, keeps English for any missing or malformed one, and has DESIGN §8.1's tooltip *Saving: wait for the save to finish*. Red on 19283747: 13 of 16 cases (no `refused`, no `file` press, a boolean lock, no *Waiting…* or tooltip words).

<a id="it-dif-118"></a>
## IT-DIF-118 — a write in the diff view is shown, and a second press while it runs is refused

**Where:** `tests/integration/default/write-busy.test.ts:158` · **Covers:** REQ-DIF-118

The test plays the page and holds every rescan until it lets it go. Staged ↔ Local with two changed blocks: the first block's arrow writes the index; while its rescan is held, the second block's arrow, built as the page builds it from the old index, is sent; the index keeps the first block (on bacf9ca6 the second arrow overwrote it), the host posted *Staging…*, *Refreshing…*, *Refreshing…* again marked refused (red on 19283747: not marked), then idle; the same arrow sent again after the redraw stages both blocks. A second Ctrl+S while the first is written leaves the first text in the file and one backup ref (on bacf9ca6 it wrote again). The merge view's Save and Stage of the last file posts *Saving…*, *Staging…*, *Refreshing…*, and once the continue it started has ended the view is idle. A Save in the merge view while it adopts a save made in VS Code (its read of the index held) leaves the file as VS Code saved it and posts *Refreshing…* marked refused (red on 19283747: the Save was dropped with an idle post and no reason).

<a id="e2e-dif-118"></a>
## E2E-DIF-118 — a write turns the view's write controls off until it ends

**Where:** `tests/ui/fresh/write-busy.test.js:226` · **Covers:** REQ-DIF-118

A clean filter on the file holds `git hash-object -w --stdin-paths` (the copy a Save keeps first) while a hold file exists. In the diff (Staged ↔ Local) and in the merge view, Ctrl+S with real keys: the page is busy at once; the write controls (the arrows; Save and Stage and the save menu) are `aria-disabled`, not `disabled`, with *Saving: wait for the save to finish* as their tooltip and `aria-description`; the toolbar's indicator shows *Saving…*, its ring from 300 ms (waited for, not slept); something is `aria-busy`; no toolbar control moved from where it was before the press; a second Ctrl+S reads the tooltip's sentence out through the live region. Screenshots of the busy page are taken in Default Dark Modern, Default Light Modern, Default High Contrast and Default High Contrast Light (`.vscode-test/screenshots/fb205-*-busy-*.png`), each theme waited for on the page (`data-vscode-theme-kind`), and each off control's rendered contrast is logged: its text against what is behind it, its border, and the step from a copy of it that is on. Past 10 s the bar shows, and the toolbar keeps its height and its controls' places (`fb205-*-busy-10s.png`); idle and busy shots of the same window are `fb205-*-idle.png` and `fb205-*-busy.png`. Once the hold goes, the page is idle, the controls are on without a description, the indicator is gone, and an off control was drawn in another colour than an on one. In the diff, *Stage All* held the same way locks the index: the arrows go off at once with *Waiting: another git command runs in <repository>*, the indicator shows *Waiting…* with its ring from 300 ms, and the reason is read out; screenshots at 1440 and 800 px wide (`fb205-diff-locked-*.png`); the index is put back with `read-tree` after. Text typed in the diff while its save runs is still unsaved after it: the file has the text of the press, and another file asks before it takes the tab.

<a id="ut-dif-119"></a>
## UT-DIF-119 — the queue tells when a repository is locked by a write, and when it has stayed lower

**Where:** `tools/write-guard.test.mjs:172` · **Covers:** REQ-DIF-119

`RepositoryQueue.onBusy`, with fake timers: the lock (`tree`) at the first job of a repository and not again for the second queued behind it; `busyAt` the lock for that repository and null for another, and already null over the 50 ms grace while the last event still says the lock (on purpose, documented); null told only once the queue has stayed lower for the grace; a job queued inside the grace keeps one busy period (told again, no null between); a fetch locks nothing, an add locks the index, a checkout raises it to the working tree at once, and a fetch alone fires nothing; `affects` reads the lock from the argv (a fetch and a kept ref under `refs/gongjubao/` nothing; an add, a commit, a mixed reset, the `--cached` and `--staged` forms, an `update-ref` of HEAD or a branch the index; a hard reset, a checkout, a stash and any command not in a list the working tree); a disposed listener is told nothing, and a listener that throws stops neither the queue nor the others. A job cancelled while it waits behind a running fetch stops locking at once (null after the grace), is not dropped a second time when it settles (the next add still locks the index), and one cancelled after it started counts until it settles (the control). `affects` (re-review of 11005834): a commit is `tree`, also behind `-c core.hooksPath=…`; leading `-c k=v` pairs do not change an add (`index`), a fetch (`refs`) or a hard reset (`tree`); `hash-object -w` is `refs`. Red on 11005834: a commit was `index`, a `-c` add and a `-c` fetch were `tree`, `hash-object -w` was `tree`, and a cancelled waiting job kept the lock. A file with the name of an option (`rm -f -- --cached`) does not count as that option.

<a id="it-dif-119"></a>
## IT-DIF-119 — another GongJuBao write in the repository turns the view's writes off until it ends

**Where:** `tests/integration/default/write-busy.test.ts:296` · **Covers:** REQ-DIF-119

Staged ↔ Local open. A `git status` read posts nothing (the control: reads take no lock). A planned job held in the repository's queue makes the view post *Waiting: another git command runs in <repository>*, and an arrow into the index sent meanwhile writes nothing. Once the job ends the view posts idle; an arrow then writes the index, and the view is idle after its own write and still idle 200 ms later (it does not lock itself out). A `git fetch` held in the queue (run through the executor as callers run it) posts no reason and an arrow is taken; its write lands once the fetch has run (the queue still runs one command at a time). A held `git add` posts the reason with `tree: false`: an arrow is refused at once, Ctrl+S is taken and saves after the add. A planned job (`tree: true`) refuses Ctrl+S. A comparison of two commits posts no reason while a job is held past 400 ms. The merge view refuses Save under a held job: the file is unchanged, and the post is marked refused, with the reason. A `git commit` run through the executor and queued behind a held fetch posts the reason with `tree: true` and refuses Ctrl+S (the file unchanged); cancelled, it answers cancelled, the view posts idle within 2 s while the fetch is still held, `busyAt` is null, and no commit is made (red on 11005834: timed out waiting for idle). Red on 19283747: the fetch locked the arrow, the commit comparison posted the reason, and the merge view's refusal was not marked. After each case every hold is let go, so a case that fails does not leave the queue held.

<a id="it-dif-120"></a>
## IT-DIF-120 — Save formats and tidies the file as VS Code's own Save does

**Where:** `tests/integration/default/side-by-side-diff.test.ts:333` · **Covers:** REQ-DIF-120

. `f.txt` committed as `a`, `b` and changed to `a`, `B` with no final newline; its document is then read again with Revert File (flk120b: the reset and the case's writes change the file quickly, and VS Code could hold the text `a\nB` with the time and size of an earlier file, so typed text or a save from the diff was refused as *File Modified Since*). Compare with Staged Version in the side-by-side tab, and the test plays the page's Save. With `[plaintext]` `editor.formatOnSave`, `files.trimTrailingWhitespace` and `files.insertFinalNewline` on in the user settings, and a plaintext formatter that removes the blanks at the start of each line (`withSaveParticipants` in the harness), the text ` a `, ` B edited` is saved as `a`, `B edited` with a final newline, and the working column shows that text. The control: with the settings off, the text is written as it is. A formatter that throws leaves the trimmed text with a final newline. With `f.txt` open in an editor with unsaved text that the page shows, Save writes the formatted text and leaves that editor saved with the same text. With text typed in the editor, the host's redraw that carries it sent (the control: the working text has it), and Save sent naming the texts the page had before that redraw (`revision`, flk120: under load the redraw came first and Save wrote over the typed text without asking; red with the redraw made to come first, before the save named its texts), Save asks with *f.txt has unsaved changes in its editor. This comparison does not show them. …*; not answered, the file is unchanged and the editor keeps its unsaved text (red with the question taken out: nothing was asked; red on bc9e85da for the new words). Text typed while the save waits for VS Code to read the file also gives the question: VS Code reads every change on disk within milliseconds (tried: the same size and time, a hard link inside and outside the workspace, `files.watcherExclude`), so the test hands the save, through `sideBySide.documents.open`, a view of the document that holds an old text until it is dirty (red with the question asked only for a document dirty at the start). A file with a byte order mark saves at once, that is through VS Code's save and not the plain write after the 3 s wait: the formatter runs (not a time bound on the whole flow, which a loaded run overran), with one mark (red on bc9e85da: the 3 s wait, then a plain write). With the document holding the file's text but the time and size of an older file (`makeStale`: the file written again with `\r\n` line ends and a later time while the document has unsaved text, then Undo; a second file written after it and seen shows the event was delivered first; VS Code refuses a save only when the newer file's size differs, so a rewrite with the same bytes is no control), Save reads the document again and saves: no message, the formatted text on disk with `\r\n` (red with `saveAsVsCode` before the read-again step: *File Modified Since*, the file kept). With a document that VS Code closes (`closedDocument`: 70 other files opened, the close waited for) handed to the save, or closed just before the edit, Save writes the formatted text and no document of the file is left with unsaved text (red without the step: the file kept `a\nB`, the edit unsaved in a new document, no message, the gate's quiet failure of the first case). The save cases print how the save ended in their assertion messages. With the file changed on disk under unsaved editor text, VS Code refuses the save: the document is shown and *Could not save f.txt. The text is in the editor of f.txt. …* is said (red on bc9e85da: the old message, nothing shown). An edit that VS Code refuses (`sideBySide.documents.apply` answers false) saves nothing: the file keeps its text, the editor keeps its unsaved text, the document is shown and the same message is said (red on 6311b7c6: the editor's own text was saved). Red on 25c28fe8 (the file was written as the page sent it, and the editor stayed dirty).

<a id="ut-dif-121"></a>
## UT-DIF-121 — Open File in the side-by-side diff's title bar

**Where:** `tools/view-switch.test.mjs:79` · **Covers:** REQ-DIF-121

On the manifest: `gongjubao.diff.openFile` is titled *Open File* with the `$(go-to-file)` icon, is in `editor/title` once, in `navigation` before *Switch to VS Code's Diff Editor*, with the when clause `activeWebviewPanelId == 'gongjubao.sideBySideDiff' && gongjubao.diffWorkingFile`, and the Command Palette shows it under the same clause. Red first: the command did not exist.

<a id="it-dif-121"></a>
## IT-DIF-121 — Open File in the side-by-side diff

**Where:** `tests/integration/default/view-switch.test.ts:299` · **Covers:** REQ-DIF-121

The panel closed first, and as a control the editor shows 15 lines or more. A 100-line file with one line added at the top in the working tree, shown side-by-side. The published key `gongjubao.diffWorkingFile` is true; for the same file between two commits it is false; for HEAD and the working tree again it is true (the control); with the file deleted from the disk it is false. The page's selection on HEAD's line 41 and its `openFile` answer with line 31, sent in one turn (the real page posts its own selection when it takes the focus): the file opens in a text editor (not a preview, the diff still open) with the cursor on line 42, in view. With no selection (the diff opened without the focus, so the page posts none) and line 21: the cursor on line 21, in view. Then the command itself, with the diff active again: the real page answers and the file opens (the control: it was not in front). Red first: the key was never set and nothing opened (all three cases).

<a id="e2e-dif-121"></a>
## E2E-DIF-121 — Open File in the side-by-side diff's title bar

**Where:** `tests/ui/fresh/open-file.test.js:102` · **Covers:** REQ-DIF-121

A real window, `open-file.txt` changed, Show Diff in the side-by-side view. The title bar of the active group has *Open File*, right before *Switch to VS Code's Diff Editor*. A click on it makes the file the active tab, in a text editor. With `E2E_SHOTS` set, a shot of the title bar (`E2E-DIF-121-title.png`).

<a id="it-dif-122"></a>
## IT-DIF-122 — the staging view's two modes

**Where:** `tests/integration/default/stage-mode.test.ts:16` · **Covers:** REQ-DIF-122

Real VS Code, the page's toggle played by the test (`stageMode`). `m.txt` with one block staged and one not: Show Diff opens `m.txt (HEAD ↔ Local)` with HEAD's and the working tree's texts; the toggle pressed shows `m.txt (Staged ↔ Local)` with the index's text on the left and no boxes (`stageIndex` unset); Show Diff on `n.txt` in the same tab keeps `Staged ↔ Local`; the toggle let go shows `HEAD ↔ Local` with the boxes drawn from the index; pressed again, the tab closed and Show Diff opened again, the new tab shows `HEAD ↔ Local`. Compare Staged with HEAD ignores the toggle (`HEAD ↔ Staged`, texts unchanged). Red with the host's handler taken out (the tab stayed `HEAD ↔ Local`), green after.

<a id="e2e-dif-122"></a>
## E2E-DIF-122 — the staging view's two modes in a rendered window

**Where:** `tests/ui/fresh/stage-boxes.test.js:768` · **Covers:** REQ-DIF-122

The fresh window. `stage-mode.txt` with lines 6–7 staged and 8–10 not (the index set with `update-index --cacheinfo`). Show Diff shows `@ HEAD`, the boxes, and right after the *Blame* button the toggle *Unstaged Changes Only*: an icon, `aria-pressed="false"`, the tooltip *Show only the changes not staged yet (Staged ↔ Local)*. A click draws the page again: the left heading ends `— Index`, both arrows, no boxes, the toggle pressed with the tooltip *Show all changes since HEAD, with the checkboxes (HEAD ↔ Local)*. A second click shows `@ HEAD` and the boxes again, the toggle not pressed, and the index is unchanged. With `E2E_SHOTS` set, a shot of each mode (`E2E-DIF-122-1-all.png`, `E2E-DIF-122-2-unstaged-only.png`), and a last case shoots both modes again in Light Modern and High Contrast (`E2E-DIF-122-light-…`, `E2E-DIF-122-hc-…`); otherwise it is skipped. Red with the toggle left out of the toolbar (the first case found no toggle), green after.

<a id="ut-dif-123"></a>
## UT-DIF-123 — continuous, rounded blocks in the diff editor's colours

**Where:** `tools/diff-colours.test.mjs:168` · **Covers:** REQ-DIF-123

Pure, on `src/webview/side-by-side-marks.ts` and `src/webview/merge-marks.ts` over a CodeMirror `Text`. The reference case: a changed block of one paired line (`total = 0;` → `total = 1;`) and three lines in no pair, and an added block of three lines. On the newer side `decorationsFor` gives the changed lines `tw-replace tw-new`, the three lines in no pair the whole-line class `tw-text-inserted` and no mark, the paired line a mark on `1` only, and each block's first and last line `tw-first` and `tw-last`; on the older side the changed line is `tw-replace tw-old` with both corner classes and a mark on `0`. A merge view side does the same against the merged text (`sideMarks`, `wordMarks`), an open conflict's line included. `shapeOutlines` (`src/core/diff/shapes.ts`) draws boxes as shapes: a box alone as a closed path with four corners cut by 4 and bent through the corner; two boxes of one width on two lines as one shape with straight sides; a narrow box over a wide one as one closed outline whose step bends outward at the inner corner and is rounded at the outer one; a box touching nothing below beside a shape as a second shape; rows that do not meet apart, and empty boxes as nothing. Red on 8019efc5: `decorationsFor` took an editor view, and no line had a side or corner class; red on 85f1f8cd: the module does not exist.

In `tools/brackets.test.mjs`, bracket pair colourization (REQ-DIF-123 item 4): `colouredPairs` reads `colorizedBracketPairs` before `brackets`, JSON with comments and trailing commas, and drops malformed pairs; `lineBrackets` gives `{ [ ( ) ] }` levels 0 1 2 2 1 0, carries open brackets to the next line, marks a closing bracket that closes nothing open as unexpected (-1), closes the brackets opened inside a pair with it, counts each pair apart with `independentColorPoolPerBracketType`, skips text in comment and string tokens, and finds `<!--` before `{`; `tokenizeRange` keeps the open brackets in the cache across two ranges; under a line of 100 000 unclosed `(` the 10 000 lines below share one stack (the open brackets are a linked stack, never copied per line) and the independent levels of that line take linear time, inside a 5 s limit (red on 96739c5c: out of memory, as each line held its own copy; the cache part now under 50 000, below `MAX_BRACKETS`); 500 lines of 9 999 unclosed `(` leave the cache with no brackets and no open stacks, while 10 such lines (99 990) keep all theirs through 20 edits from line 5 (each line counted once; red on 279d03e4: 5 million kept, +826 MB); `colouredPairs` gives no pairs for `[` nested 200 000 deep and the first 100 of 300 pairs (red on 279d03e4: a RangeError, and all 300); `lineToPaint` cuts a bracket out of its token span into `br-<level modulo 30>` (`br-x` unexpected) and drops malformed triples; `bracketRules` repeats the set, non-transparent theme colours over 30 levels. Red on 584ce381: the module does not exist. In `tools/diff-colours.test.mjs`, `shapeOutlines` leaves out a box with an infinite or NaN coordinate (red on 279d03e4: `NaN` and `Infinity` in the path) and gives null for 5 001 boxes, shapes for 5 000.

<a id="e2e-dif-123"></a>
## E2E-DIF-123 — continuous, rounded blocks in VS Code's diff colours, in a rendered window

**Where:** `tests/ui/fresh/diff-blocks.test.js:195` · **Covers:** REQ-DIF-123

The fresh window, Compare with Staged Version on a file with the reference case (a changed block of one paired line and three in no pair, an added block of three lines) and a re-indented block whose marks sit at the same columns on two adjacent lines. In Default Dark Modern, Default Light Modern and Default High Contrast: the painted area of each line (its mark's box where it has one, else the line's) meets the next with no gap in all three blocks (before: 3.59 px between each two lines of the changed block, measured the same way on 8019efc5); the older side's changed line has the removed line colour and every newer-side line the inserted one, each probed from the same `diffEditor.*` variables with VS Code's fallbacks; the lines in no pair carry the inserted text colour over it, and in high contrast the dashed `insertedTextBorder`; only a block's first line has 4 px top corners and only its last line 4 px bottom corners. The changed characters, in each column: two shapes in the pane's layer (`svg.tw-shapes`), in the theme's text colour and, in high contrast, the dashed text border. Each pane's shapes are checked against the highlights' own boxes with the paths' own hit tests (the dashes taken off for the test): every box lies in a shape; along each box edge, away from a bend, an edge no other box continues across is the outline (filled 0.5 px inside, not 0.5 px outside) and one another box continues across is filled on both sides with no stroke; a corner with nothing beyond it is not filled 0.4 px inside its tip; a step's inner corner is filled 0.6 px outside both boxes; every path is closed. A further describe runs the same check on REQ-DIF-108's case (a deleted comment over a re-indented block whose variable was renamed), a staircase, in the two-column diff (both columns) and in the merge view (the side with highlights), in the three themes, with 6 to 8 step corners per pane (the control: there are steps to check), and with `E2E_SHOTS` saves `E2E-DIF-123-stairs-{sbs,merge}-<theme>.png`. Red on 85f1f8cd: no shape layer. The checks fail with one outline per highlight drawn instead (control: at the seams). A further case selects the staircase on the older side by keys (a click on the comment line, Shift+Down three times) and hit-tests paint order at every point a shape and the selection both cover, with only those two taking part: the shape is on top at all of them (red on 13e82e11: the selection, as CodeMirror stacked the shapes' layer under it); with `E2E_SHOTS` it saves `E2E-DIF-123-stairs-selection-{dark-modern,hc}.png`. A line in no pair's highlight is its text's box, without the line's padding, so it lines up with a mark at column 0. A further case, in Dark Modern, compares a file of 60 lines of 150 one-word changes: 5 400 marks on screen (the control: more than `MAX_BOXES`), no shape layer, and each mark painting its own box in the pane's text colour and dashed border (red on 279d03e4: one shape layer and marks that paint nothing). An unchanged line `console.log({ b: [1, (2)] });` (the file is TypeScript) draws its brackets in the theme's bracket colours by level, probed from `--vscode-editorBracketHighlight-foreground1..6` with the transparent ones left out (Dark Modern #FFD700, #DA70D6, #179FFF, as VS Code's own editor draws them), and `.` and `;` in `editor.foreground` (the guard: VS Code's editor draws them so too, #CCCCCC and #3B3B3B, probed in its own editor). A further case sets `independentColorPoolPerBracketType` (levels 0 0 0 1) and then turns colourization off (the token colour), and puts both back. Red on 584ce381: the whole lines' highlight layer, and the brackets in their token colour. A fifth case clicks on the left half of the `f` after the re-indented line's mark and into the mark before its third space: the cursor is drawn within 1.5 px of each (a mark is an inline block, and the case checks that it does not move the caret; with the expected place one space further on, it fails). The window's default theme is put back afterwards. With `E2E_SHOTS` set to a folder, a sixth case saves the diff in the three themes (skipped otherwise).


<a id="ut-dif-124"></a>
## UT-DIF-124 — Compare with Worktree… beside Compare with Branch or Tag…

**Where:** `tools/comparisons.test.mjs:164` · **Covers:** REQ-DIF-124

Pure, `otherWorktrees` and `worktreeListArgs` in `src/core/branches/manage.ts` over `parseWorktrees` of listings measured on git 2.56. Of a bare repository (no `HEAD` line), this worktree (given with a trailing slash), one in `with space`, a detached one and a prunable one, only `with space` and the detached one are offered; this worktree is known by either of two spellings of its path. Run in a submodule, git lists its main worktree as `.git/modules/sub`, which has no `.git` entry: left out, a linked worktree of it kept. The listing is `--porcelain -z` from git 2.36 and `--porcelain` below or with no version; a `-z` listing keeps `/w/nl⏎worktree /etc` and `/w/trail ` (trailing space) as one path each. The command table names it *Compare with Worktree…*. In `package.json`, every menu that has Compare with Branch or Tag… (Command Palette, the editor's and the Explorer's Git submenu, the Changes view's context menu) has Compare with Worktree… as the next entry in the same group, the Explorer's not on a folder and the Changes view's on a file row only. Before: the command was in no menu; before the review fixes, the submodule's git directory was offered, `-z` was not asked for, and a NUL listing read as one record.

<a id="it-dif-124"></a>
## IT-DIF-124 — a file compared with another worktree's copy

**Where:** `tests/integration/default/compare-worktree.test.ts:21` · **Covers:** REQ-DIF-124

Commits `top.ts`, then runs Compare with Worktree… with the quick pick answered by the worktree's full path and the information and error messages recorded. With no other worktree: *This repository has no other worktree to compare with.* and no picker. A detached worktree is added in `other tree` (a space in the name, outside the repository) and its `top.ts` edited without a commit, and this one's edited too: the picker offers only that worktree, labelled `other tree`, *detached*, its path as detail, and the side-by-side view shows its `top.ts` left and this one's right. With `diff.viewer` `native`, VS Code's diff opens with a `gongjubao-git` document on the left holding the other worktree's text, and this file on the right. Still with `native`: a binary file (NUL bytes) and a 4 096-byte file with `diffEditor.maxFileSize` at 0.001 MB open with the other worktree's file itself on the left, and a file without read permission gives the error *Could not read … locked.ts: …* instead of an unhandled rejection. A file only here, and a FIFO in the other worktree in place of a file, say *The worktree other tree has no file …*. A second worktree in `nl⏎worktree /etc` is offered as that one path, with no `/etc`. With `gongjubao.git.path` on a wrapper whose `worktree list` exits 128, an error *Could not list the worktrees of …* and no picker. With the worktree's folder deleted, the command says there is no other worktree and the record stays (still prunable). After the side-by-side case and the last case, refs, reflog, `ls-files -s`, the worktree list, the local config and every file under the common git directory's `worktrees/` are as before, read with git from outside the extension. Before: the command did not exist; before the review fixes, the failed listing said *no other worktree*, the native left side was the other worktree's file, editable, and the FIFO was read. Symbolic links: one to a file outside, to a folder, to nowhere, and one against an ordinary file show their target paths side by side, and with `native` both sides are `gongjubao-git` documents. A file on each side that a link replaces while the tab is open shows the target path after a redraw, and a save does not go into the file behind it. Both cases were red on 9a546c23. For a link to a folder, Compare with Branch or Tag… opens the comparison of the link too, and no root of the Compare view.

```mermaid
flowchart TD
  A["Compare with Worktree… on a file"] --> B{"Another worktree with files?"}
  B -- "no" --> C["Message: no other worktree"]
  B -- "yes" --> D["Pick a worktree"]
  D --> E{"File on both sides?"}
  E -- "no" --> F["Message: which file is missing where"]
  E -- "yes" --> G["Side-by-side: theirs ↔ Local"]
```

<a id="ut-dif-125"></a>
## UT-DIF-125 — a folder compared with the same folder of another worktree

**Where:** `tools/comparisons.test.mjs:226` · **Covers:** REQ-DIF-125

Pure, `src/core/compare/worktree.ts` and `comparisonId`, and the manifest. Compare with Worktree…'s `when` in the Explorer's Git submenu and the Changes view's context menu is Compare with Branch or Tag…'s, so folders and sections get it. A side's listing is `ls-files -c -o --exclude-standard -z --` with the folder as a plain pathspec (the executor's `GIT_LITERAL_PATHSPECS=1`); its output, measured on git 2.56 with a deleted tracked file, is read to each path once. `worktreeChanges` of two path-to-hash maps gives `M` for different contents, `D` for only there, `A` for only here, nothing for the same, in path order. A worktree's root has an id of its own (apart from a ref of the same name, and from another worktree of the same folder name); Change Ref…'s `when` matches `compareRoot` and `compareRoot.folder` and no `compareRoot.worktree…`, and Widen to Repository's matches both folder roots only. `worktreeDiff` on scratch folders, with a fake git: a side listing more than a lowered limit rejects with `WorktreeListingError` `{count: 4, limit: 3}` and the side, a failing `ls-files` with git's stderr and exit code, and the limit is 20 000; two files of different sizes, both unreadable, are `M` without being read; a file swapped for one of the same size and times on a new inode is hashed again, and a gone file's hash is dropped. `OneQueued`: three overlapping calls run once and once more, the later two sharing the second; a failed run still starts the waiting one. Before: the module did not exist, and the menus hid the command on folders; then the limit had no test, the sizes were not compared first, the cache key was size and mtime, and refreshes overlapped. Symbolic links: two targets with the same contents are `M`, one target path in both worktrees is not listed though the files behind it differ, a link to a folder or to nowhere is listed, targets that are not UTF-8 are compared by their bytes, a file that holds a link's text differs from the link, and a path behind a folder that is a link out of the worktree is not there (red on 9a546c23).

<a id="it-dif-125"></a>
## IT-DIF-125 — a folder compared with the same folder of another worktree

**Where:** `tests/integration/default/compare-worktree-folder.test.ts:20` · **Covers:** REQ-DIF-125

A base commit holds `src/ui/{same,kept,gone}.ts`, `top.ts` and a `.gitignore` of `*.log`; a detached worktree in `other tree` is made from it, where kept.ts is edited and theirs.ts left untracked; here gone.ts is deleted, new.ts left untracked, x.log written and top.ts edited. On the Explorer's `src/ui`, with the picker answered by the worktree's path: one root `other tree ↔ Local | src/ui · 4 files | compareRoot.worktree.folder` listing gone.ts and theirs.ts deleted, kept.ts modified and new.ts added, with no message, and refs, reflog, `ls-files -s`, the worktree list, the local config and the worktree admin files unchanged. Its rows open side by side as `[theirs, ours]`: kept.ts both texts, gone.ts with an empty right, new.ts with an empty left. From the repository's root: `5 files` with top.ts modified. same.ts edited here is listed on a later refresh. With `gongjubao.git.path` on a wrapper whose `ls-files -c -o --exclude-standard -z` exits 128: one error *Could not list the files in … fatal: refused* and no root (the executor's `text` answers `''` for a failure, which listed every file of the other side as differing); the same message on Widen to Repository once the wrapper starts failing, the folder root kept. same.ts edited in the other worktree is not listed on a refresh of another repository and is on one of this repository. Before: on a folder the command said it needs a file; then Widen to Repository's failure was not caught and every refresh listed every worktree root. Symbolic links in the folder: one with the same target in both is not listed, one with another target is modified, one to a folder and one to nowhere are listed on the side that has them, and each row opens with the target paths (red on 9a546c23).

```mermaid
flowchart TD
  A["Compare with Worktree… on a folder"] --> B["Pick a worktree"]
  B --> C["ls-files -c -o --exclude-standard -z, each side"]
  C -- "fails" --> D["Error message, no root"]
  C --> E["Hash regular files, compare"]
  E --> F["Compare view root: D / A / M"]
  F --> G["Row: file compare, absent side empty"]
```

<a id="ut-dif-126"></a>
## UT-DIF-126 — the link under the pointer in a compared file's text

**Where:** `tools/diff-links.test.mjs:21` · **Covers:** REQ-DIF-126

`linkAt` gives the http or https link that covers a column, from its first to its last character. Quotes, a Markdown link's brackets, a backslash, a bidirectional mark, final punctuation and full-width punctuation stay out; brackets that the link opened stay in. Another scheme, a relative path, `www.` and a scheme with no server give none. In a line of 2 million characters the whole link is found; a link over 4,096 characters gives none, never a part of it. An address with a user name or a password gives none. A hostile line of 2,000 addresses in one run is read once, counted in calls of the character test (3,152,385 before, at most 8,193 now).

<a id="it-dif-126"></a>
## IT-DIF-126 — the three views open a web link of the text, and nothing else

**Where:** `tests/integration/default/open-link.test.ts:12` · **Covers:** REQ-DIF-126, REQ-ARC-031

The test plays the three pages with `vscode.open` replaced by a recorder. `openLink` with `command:`, `file:`, `vscode:`, `javascript:`, `data:`, `mailto:`, `ftp:` or `ssh:`, with no scheme, with white space or a bidirectional mark in the address, over 4,096 characters, with a user name or a password (`https://good.example%2F@bad.example/`), or with a value that is not a string opens nothing. The control: an http and an https address open from each view, with their escapes (`%26`, `%2F`) as the text has them; `vscode.Uri` decodes these.

<a id="e2e-dif-126"></a>
## E2E-DIF-126 — Ctrl+click opens a link of the text in the diff and merge views

**Where:** `tests/ui/fresh/diff-links.test.js:107` · **Covers:** REQ-DIF-126

A Markdown file in the side-by-side, three-pane and merge views. With Ctrl held over a web link the pointer is a hand, and a click raises VS Code's question with the whole address, also for a link wider than its column; the test answers Cancel, and no cursor is added. A stand-in for `xdg-open` (`tests/ui/support/bin`) is first in the `PATH` of each tier 3 window and writes down each address it gets; the runner fails a window with a web address in that file. The controls: a click without Ctrl, and Ctrl+click on other text or on an underlined relative address, raise no question, and in the side-by-side view Ctrl+click there still adds a cursor.

<a id="ut-dif-127"></a>
## UT-DIF-127 — the changes of all files as one list: the next change and the next file

**Where:** `tools/changes-walk.test.mjs:21` · **Covers:** REQ-DIF-127, REQ-DIF-055

Pure, `src/core/changes/walk.ts` and `nextChange`. The rows come from the Changes view's own tree. The files go in display order: sections, folders, files. A file that moves to Staged, wholly or partly, or leaves the list keeps its place; the control shows that the order of now gives another next file. A file that left is gone past, and one that came takes the place after the file above it. The same path in two repositories is two files. A row says what is not opened (conflict, submodule, ignored) and what has nothing left to stage. A step goes from the change last gone to, also when the caret cannot stand on its line, and from the caret once it was moved.

<a id="it-dif-127"></a>
## IT-DIF-127 — the next file of the Changes list, the host's half

**Where:** `tests/integration/default/changes-walk.test.ts:17` · **Covers:** REQ-DIF-127, REQ-DIF-055, REQ-DIF-103, REQ-ARC-031

Real VS Code; the test plays the page's messages and reads what the host sends back. The files open in the order of the view, in both directions, in one tab, and the ends are said. A file that the filter hides is not opened. A binary file and an empty new file are skipped and named, and no diff of VS Code opens. With `update-index` held in a gated git, three files go by with a box ticked in each: the next one opens each time, its boxes stay on, and all are staged at the end. A file that moved to Staged does not change the order, and Space goes past staged files. With unsaved edits Space stays without a question, Cancel stays, *Discard Edits* goes on, and the end of the list asks nothing. A save and a box message about the file that was shown before write nothing into the one shown now. *Unstaged Changes Only* stays from file to file. A conflict and a submodule (the control: the text file after them opens) are skipped and named, and their index entries do not change. A file that git shows as a conflict or a submodule while its boxes are ticked is not written, and a message names it. A second step asked while one runs is answered. A save or a step with no generation is not taken. Compare with Staged Version, and Show Diff of a file that is not a row of the view, stay on their file.

Text that is typed while the question about unsaved edits is open stays: the file does not change, and a message tells that Discard Edits was not started.

<a id="e2e-dif-127"></a>
## E2E-DIF-127 — the changes of all files are one list, with the keys

**Where:** `tests/ui/fresh/changes-walk.test.js:105` · **Covers:** REQ-DIF-127, REQ-DIF-055, REQ-DIF-103, REQ-A11Y-001

The fresh window, a file filter on, one staged file, two changed files with a binary file between them, and a new file. Space stages change after change to the end of the list: the caret stays in HEAD's column, also in the empty column of the new file, the status names the skipped file, and the live region reads the file out. Space on a staged change unstages it and stays. `Alt+Up` and `Alt+Down` in the working tree's column visit every change and stop at both ends. Four presses of Space in one burst stage the same files as slow ones. A box ticked with the mouse opens no file. With an unsaved edit, Cancel keeps the edit and the focus, Space says *Save your edits first: Space stages only what is saved.*, Alt+Up says *Opening the file before…*, and after *Discard Edits* Ctrl+Z in the next file undoes nothing of the one before. While the question is up, a copy and Ctrl+S are dropped with *Opening: wait for the next file*, and of three Next Change presses one waits. The page reports the last text typed before it asks for the next file, so one *Discard Edits* is enough. The row of the file shown is selected in the Changes view, the focus stays in the comparison (a screenshot in three themes), and Ctrl+D on the selected row walks too. The read-only heading's tooltip names Space and Ctrl+Space. In *Unstaged Changes Only* Space stages nothing while there are unsaved edits, and two fast presses of Space stage both changes and go on. A file over the size limit that comes to the list while the comparison is open stops the step at its notice, and the next Space goes on and stages nothing of it. Screenshots of the skipped file and the end of the list in dark, light and high contrast.

<a id="ut-dif-128"></a>
## UT-DIF-128 — the current change's tag: the state as its box draws it, the word, and what Space does

**Where:** `tools/current-change.test.mjs:17` · **Covers:** REQ-DIF-128

Pure, `spaceTag` of `src/core/diff/stage-boxes.ts`, with token words. An empty box says not staged and that Space stages; a ticked box says staged and that Space unstages; a partly ticked box counts the staged lines and says that Space stages the rest; a block staged differently says so and that Space stages what is seen; with no box (*Unstaged Changes Only*) there is no glyph, and Space stages; a block of no lines has no tag.

<a id="it-dif-128"></a>
## IT-DIF-128 — the current change's tag and status, the host's half

**Where:** `tests/integration/default/current-change.test.ts:16` · **Covers:** REQ-DIF-128

Real VS Code; the test reads the data the host gives the page. The staging view of a partly staged file sends the tag's words and the status and read-out templates, translated, with the index that the boxes' state comes from. In *Unstaged Changes Only* it sends the same words and no index. A closed tab keeps no data. HEAD ↔ Staged, where Space does nothing, sends no words (the control: it has a change).

<a id="e2e-dif-128"></a>
## E2E-DIF-128 — the current change is marked

**Where:** `tests/ui/fresh/current-change.test.js:157` · **Covers:** REQ-DIF-128, REQ-A11Y-001

The fresh window, a file with three changes: a changed line, a line that became two, a removed line. With the caret on the second change in HEAD's column there is one frame in each column, round the block and its gutter, 2 px solid with 4 px corners in the frame colour; the current band is 2 px at full strength and the others 1 px at 60 %; the block's line numbers are bold in the active colour; the tag on the frame's top edge at the right says *Not staged · Space Stage, then next change*, its tooltip names Ctrl+Space; the status says *Change 2 of 3 · Not staged* and the live region reads the tag. The first Space goes to the removed line, where the working tree's frame is a 2 px line, and its read-out starts with *Staged when you leave this window*; Alt+Up shows *Staged* with a tick and *Unstage*; Ctrl+Space shows *1 of 2 lines staged* with a dash and reads the new state, and the sentence is said once. The caret in the working tree's column shows the frames and no tag. A column of less than 360 px has no tag (the control: a column of 360 px or more has it). At the column's top the tag hangs from the frame's bottom edge, and with the block above the column there is none. With the focus elsewhere in VS Code the marker is at 50 %. The colours are checked in dark, light and high contrast, with a screenshot in each, one at the column's top and one without the focus. In *Unstaged Changes Only* the tag has no glyph, and with an unsaved edit its action is *Save first*, with *Save your edits first: Space stages only what is saved.* as the tooltip.

<a id="ut-dif-129"></a>
## UT-DIF-129 — a changed line too long to compare within itself

**Where:** `tools/diff-colours.test.mjs:66` · **Covers:** REQ-DIF-129

Pure, `src/core/diff/kinds.ts`. A changed line of 40 000 characters is marked whole in less than 200 ms (the control: the code before took seconds and marked a stretch inside it); a line of `MAX_MARKED_LINE` + 1 characters is marked whole, one of exactly `MAX_MARKED_LINE` is still compared within and not named. `offsetsOf` gives 50 000 tokens' offsets in less than 50 ms (before: 9.5 s). A block of 30 lines of 9 999 characters a side, over `PAIR_CHARS`, is paired by offset in less than 200 ms; a short block is still paired by likeness. One line of 1.2 million characters changed in three places is marked whole, paired by offset and named, in less than 1 s; a long line in a block of added lines only is not named.

<a id="it-dif-129"></a>
## IT-DIF-129 — a minified line: the page is drawn and ready, with the sentence

**Where:** `tests/integration/default/side-by-side-long-line.test.ts:21` · **Covers:** REQ-DIF-129

Real VS Code with the real page in the tab. A committed file of one line of 900 000 characters, changed in three places, opened as the staging view: the page says `ready` within 30 s (it draws the columns and their marks first; the control: on the code before REQ-DIF-129 the wait times out), the data carries the translated sentence *Line {0} is too long to compare within it: shown as one changed line.*, and its chunks name line 1. The extension host's heap, sampled on each poll of the wait and each page message, grows by less than 300 MB: REQ-DIF-129's acceptance bound, not the control (the diff runs in the page, so the bound holds on the code before too); the control is the ready wait.

<a id="e2e-dif-129"></a>
## E2E-DIF-129 — a minified line is marked whole, and the comparison opens at once

**Where:** `tests/ui/fresh/side-by-side-long-line.test.js:35` · **Covers:** REQ-DIF-129

The fresh window, a file of one line of 900 000 characters changed in three places (under the window's 1 MB `diffEditor.maxFileSize`). Show Diff opens it in less than 20 s; the status says *Line 1 is too long to compare within it: shown as one changed line.*; the line has the whole-line class on both sides and no character marks; a script round trip to the page comes back in less than 2 s.

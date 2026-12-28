# Blame (annotate) — tests

Back to [the reference](../REFERENCE.md#blame-annotate).

<a id="ut-blm-001"></a>
## UT-BLM-001 — parsing porcelain output

**Where:** `tools/blame.test.mjs:107` · **Covers:** REQ-BLM-001

Feeds `git blame --porcelain` text into the parser. git sends a commit's metadata only once, on the first line it attributes to that commit, so later lines of the same commit are bare headers. The tests check that those lines still resolve to the described commit, that angle brackets are stripped from the email, that `previous` commit and path are read, and that empty output gives nothing rather than an error. File shapes covered: a one-line file, a last line without a trailing newline, CRLF line endings kept out of the metadata, a quoted non-ASCII filename passed through unchanged, and a trailing header with no content line.

<a id="it-blm-001"></a>
## IT-BLM-001 — blame against real git

**Where:** `tests/integration/default/blame-args.test.ts:22` · **Covers:** REQ-BLM-001 (the file's `@covers` tag also names REQ-BLM-005, REQ-BLM-006)

Runs the real git in a two-commit fixture repository (the second commit rewrites line 2 and adds line 3) and parses what it printed. Checks: each line is attributed to the commit that last touched it; a commit described once still resolves for all its lines; a commit listed in an ignore-revs file hands its line back to the earlier commit (with a control run without the flag, so the check could fail; the file does not have the name that git 2.98 uses by itself); `.git-blame-ignore-revs` is used with no setting, and an empty `blame.ignoreRevsFile` turns it off; pointing at a missing ignore-revs file is fatal in git (the reason the extension passes the flag only when the file exists); the `-w`, `-M`, `-C` flags are accepted; a session-hidden revision is excluded; and blaming at an earlier revision gives that revision's line count.

```mermaid
flowchart LR
  A["Two commits in a fixture repo"] --> B["blameArgs builds the command"]
  B --> C["git blame runs for real"]
  C --> D["parseBlame"]
  D --> E{"Lines attributed correctly?"}
  B --> F["With ignore-revs file or hidden revision"]
  F --> G["Line 2 falls back to the first commit"]
```

<a id="ut-blm-002"></a>
## UT-BLM-002 — one uniform width, honestly approximate

**Where:** `tools/blame.test.mjs:226` · **Covers:** REQ-BLM-002

Checks the padding helpers: every annotation is padded to the widest, padding uses non-breaking spaces (ordinary spaces collapse in a decoration, so the column would only be uniform on paper), width counts code points rather than UTF-16 units, an annotation wider than the column is never truncated by the padder, and an empty set has width 0.

<a id="ut-blm-004"></a>
## UT-BLM-004 — author formats and age colouring

**Where:** `tools/blame.test.mjs:264` · **Covers:** REQ-BLM-004

Checks the five name formats (full, first, last, initials, email), that a one-word or empty name does not break them, that exactly three colour modes exist (order, author, hide), that age is spread across the file's own oldest to newest range rather than against today (so oldest and newest render differently), and that a file whose lines all share one commit does not divide by zero.

<a id="ut-blm-005"></a>
## UT-BLM-005 — the blame options, and the ignore-revs file

**Where:** `tools/blame.test.mjs:36` · **Covers:** REQ-BLM-005

Checks the git command line that blame builds. The three options map to `-w`, `-M`, `-C` and none of them appear when off. decision 13: `moveDetection` maps `blame.detectMoves` `off` to neither, `withinFile` to `-M`, `acrossFiles` to `-M` and `-C`, and anything else to neither; the manifest declares `detectMoves` with those three values, default `off`, and no `detectMovementsWithinFile`, `detectMovementsAcrossFiles` or `useIgnoreRevsFile` (red on `main`: `moveDetection` did not exist). `--ignore-revs-file=<path>` appears only when a path is supplied. Session-hidden revisions become one `--ignore-rev=<hash>` each. The revision, if any, goes before `--`, with no `--end-of-options` (git 2.25 to 2.29 refuse it on blame in every position, measured; UT-CI-003), a revision that begins with `-` is refused, and the path is always last.

<a id="ut-blm-006"></a>
## UT-BLM-006 — ignore-revs file handling (named in a header comment only)

**Where:** `tools/blame.test.mjs:2` (header comment), `tools/blame.test.mjs:35` (`@covers REQ-BLM-005, REQ-BLM-006` above the UT-BLM-005 describe) · **Covers:** REQ-BLM-006

No test block carries this ID in its title. The header of `tools/blame.test.mjs` lists it, and the `@covers` tag over the UT-BLM-005 block names REQ-BLM-006, so the ignore-revs argument case ('passes --ignore-revs-file only when a path is supplied') is the check that stands in for it. The behavioural half (reformat commit reattributed) is in IT-BLM-001. The setting `blame.useIgnoreRevsFile` has no test of its own; the git-config / `.git-blame-ignore-revs` lookup (`ignoreRevsFile`) is driven through the extension by [IT-BLM-034](#it-blm-034), which blames with a configured file.

<a id="ut-blm-011"></a>
## UT-BLM-011 — session exclusions, clearing on edit, and current-line mode

**Where:** `tools/blame.test.mjs:420` · **Covers:** REQ-BLM-011, REQ-BLM-014, REQ-BLM-015

Static checks on the source and manifest, because these are adapter behaviours. Hidden revisions are module state in `src/blame/ignore-revs.ts`, one list for the window (and become `--ignore-rev`), never written to a file or exposed as a setting. `restoreHiddenRevisions` clears the shared list, and the Hide Revision and Restore Hidden Revisions commands exist in the manifest. The document-change listener clears annotations only when there are content changes. Current-line mode (decision 14) is the third value of `blame.presentation` (`column`, `pane`, `currentLine`; default `column`), `blame.currentLine` is not declared, `render` draws neither the column nor the pane in that mode, and the selection listener drives it (red on `main`: the enum had two values). This reads the source text; [IT-BLM-015](#it-blm-015) runs it.

<a id="ut-blm-013"></a>
## UT-BLM-013 — a mismatch is reported, and the agreeing lines kept

**Where:** `tools/blame.test.mjs:305` · **Covers:** REQ-BLM-013 (the block's `@covers` tag also names REQ-BLM-010, REQ-BLM-012; the REQ-BLM-010 cases here are the unit half, the integration half is [IT-BLM-010](#it-blm-010))

Checks the line-count guard: differing counts give the verified message derived from the reference implementation, equal counts give nothing. Since the annotation is not cleared: `agreeingLines` keeps a blamed line whose number and text match the document (a trailing `\r` aside) and leaves every other line unattributed, and the header is the kind followed by "N lines blamed, M in the file … (check encoding and line separators)". The parser keeps each line's text for that comparison. `blamedLineCount` converts VS Code's line count (which includes the empty line after a trailing newline) to the number git blames, including an unterminated last line and an empty document, and the combination stays silent for an ordinary 5000-line file yet still fires on a real disagreement. The same block also checks the seven annotation action titles; that `annotationActionLinks(hash, file, line)` yields one link per action in that order, each `command:<id>?<encoded JSON arguments>` with the arguments its command needs (hash and file for the diff, file and hash for Blame Previous Revision, file and line for the history, hash alone for Copy Revision Number), and that the list does not name `gongjubao.showDiff` (the working tree against the index, which the Show Diff for This Commit action used to name); that the *Show merge sources* label is in the source of the picker that shows it (`src/blame/annotations.ts`; until 2026-10-09 it checked two constants, `SHOW_MERGE_SOURCES` and `HIDE_MERGE_SOURCES`, that nothing displayed, now deleted: there is no toggle, the picker's title is the label); and that only commits with more than one parent count as merge-attributed (unknown commits are assumed ordinary).

```mermaid
flowchart LR
  A["Document line count and last line"] --> B["blamedLineCount"]
  B --> C{"Equals git blame line count?"}
  C -->|"yes"| D["No message, annotation drawn"]
  C -->|"no"| E["Warning: check encoding and line separators"]
```

<a id="ut-blm-010"></a>
## UT-BLM-010 — an annotate tab names its revision

**Where:** `tools/blame.test.mjs:502` · **Covers:** REQ-BLM-010

The header for a revision reads "Blame as of <8-char hash> · <date>", for a previous revision "Previous of <hash>". `titledRevision` makes a revision address whose path ends in ` @ <short hash>`, the tab's title, with the file's real path in the query; `decodeQuery` reads back the same repository, path and revision. The control: an ordinary revision address with no `path` in its query reads its path from the address.

<a id="it-blm-010"></a>
## IT-BLM-010 — an annotation offers its actions, for its own line

**Where:** `tests/integration/default/annotation-actions.test.ts:16` · **Covers:** REQ-BLM-010 (written 2026-10-09)

changed the two annotate cases: **Blame Previous Revision** opens a tab `actions.txt @ <first>` beside the editor, holding the file as it was there and annotated as of it, headed "Previous of <second>", and the editor keeps its own annotation. **Blame Revision** opens `actions.txt @ <second>` headed "Blame as of <second> · <date>", the editor headed "Working tree". On a root commit's line, Blame Previous Revision says it has no previous revision and opens no tab, and nothing is hidden. A case reported on 0.11.1 has its own test: Blame Previous Revision run through the hover link's own arguments on a file that grew from two lines to five since the commit opens `grown.txt @ <parent>` with the two lines, with no line-count warning, and the editor keeps its annotation (main's code re-blamed in place and warned). The control for all three is main's code, which re-blamed in place. Runs in the default workspace against a real repository: `actions.txt` gets two commits (line 2 changed in the second), is opened and annotated, and the test waits until line 2 is attributed to the second commit. It then builds the links with `annotationActionLinks` and runs a link's command with that link's own decoded arguments, which is what clicking it does. The hover itself is not rendered or clicked. Three cases: **Show Diff for This Commit** opens a diff tab (`TabInputTextDiff`) whose two sides mention the first and the second commit's hashes, so it is the commit's change to the file and not the working tree against the index. **Blame Previous Revision** re-annotates so that line 2 is attributed to the first commit. **Show History for This Line** with the caret put on line 1 moves the selection to line 2 (the history view's content is not asserted). Not covered: Show Commit Details, Copy Revision Number, Blame Revision, Show in Log, the absence of the row on an uncommitted line, the trust list, and the escaping of a subject written as a link; the click in a real window is still [E2E-BLM-010](#planned-tests-not-implemented).

```mermaid
flowchart TD
  A["Two commits, annotate, wait for line 2 = second commit"] --> B["Build links for line 2"]
  B --> C["Run Show Diff for This Commit with its arguments"]
  C --> D{"Diff tab sides name both commits?"}
  B --> E["Run Blame Previous Revision"]
  E --> F{"Line 2 now = first commit?"}
  B --> G["Caret on line 1, run Show History for This Line"]
  G --> H{"Selection moved to line 2?"}
```

<a id="it-blm-020"></a>
## IT-BLM-020 — the toggle, and what the annotation can copy

**Where:** `tests/integration/default/blame-args.test.ts:136` · **Covers:** REQ-BLM-020, REQ-BLM-024

Runs in a VS Code host against a real repository. Annotating makes `isAnnotated` true; running Hide Blame makes it false; running Annotate again brings it back (waited for by polling, since a text-editor command resolves when its empty edit applies, not when the handler finishes). Copy Commit Details puts four lines on the clipboard: a full 40-hex hash, `Name <email>`, a date, and a non-empty subject. With no annotation on the line the clipboard is left untouched.

```mermaid
flowchart TD
  A["Open README.md"] --> B["annotate: isAnnotated true"]
  B --> C["Hide Blame: isAnnotated false"]
  C --> D["Annotate command: true again"]
  D --> E["Copy Commit Details: full hash, who, date, subject"]
  F["No annotation on the line"] --> G["Copy Commit Details leaves clipboard unchanged"]
```

<a id="ut-blm-021"></a>
## UT-BLM-021 — one annotation per run of lines

**Where:** `tools/blame-presentation.test.mjs:27` · **Covers:** REQ-BLM-021

Checks run grouping. Consecutive lines from one commit form a run. The same commit reappearing after someone else's line, or after a gap in line numbers, starts a new run. The first line of a run gets the annotation and every later line, the last included, gets no text: a 50-line run is its annotation and 49 empty entries. A one-line run is just its annotation. Runs are keyed on the commit, not on the text (two commits that render identically are still two runs). An empty continuation is padded to the column's width, so the band is as wide as the annotation and the column does not move.

<a id="ut-blm-022"></a>
## UT-BLM-022 — an author is one colour, and it comes from the theme

**Where:** `tools/blame-presentation.test.mjs:135` · **Covers:** REQ-BLM-022

Checks `authorColour`: the same address always gives the same colour, a recapitalised address with stray whitespace gives the same colour, the result is always one of the contributed lane colour ids, 60 distinct addresses reach every one of the six ids, and the mapping is stable over repeated calls (collisions are by design).

<a id="ut-blm-023"></a>
## UT-BLM-023 — the annotation shows the name and the date

**Where:** `tools/blame-presentation.test.mjs:107`, `tools/blame-presentation.test.mjs:319` · **Covers:** REQ-BLM-023

Checks the annotation text: by default neither hash nor time appears (`Alice 2026-01-02`); turning the hash on prefixes 8 characters, turning the time on appends it, and both together keep a stable order; an absent part leaves no double space. A second block: `hoverWindow` takes in each visible range and one screen above and below it, and nothing further (line 49 out, 50 in, 200 out for a view of 100–149), covers both ranges of a folded view, and nothing when there is no view.

<a id="it-blm-023"></a>
## IT-BLM-023 — a changed blame option applies without annotating again

**Where:** `tests/integration/default/blame-actions.test.ts:99`, `tests/integration/default/blame-actions.test.ts:253` · **Covers:** REQ-BLM-023 (the file's `@covers` tag also names REQ-BLM-024)

VS Code host, with the presentation set to the pane so the annotation text can be read back. A two-commit file is annotated and the pane's text has no hash (the control: it is off). Turning `gongjubao.blame.showHash` on then makes the short hash of the first commit appear in the pane, waited for by polling, with no second annotate. The setting is restored afterwards. Only the display half is tested: that the four settings which change git's arguments re-run blame is not covered here. A second block: a 600-line file, annotated, carries a hover on line 0 and none on line 590 (the control), read through the blame view's `hoveredLines` test surface because a `TextEditor` is frozen; after scrolling line 590 to the top its hover is attached and line 0's is not.

```mermaid
flowchart TD
  A["Annotate a two-commit file in the pane"] --> B{"Pane text has the hash?"}
  B -->|"no, Show Hash is off"| C["Turn Show Hash on"]
  C --> D["Configuration listener redraws from the held blame"]
  D --> E{"Hash appears in the pane?"}
```

<a id="it-blm-005"></a>
## IT-BLM-005 — changing a blame option that changes git's arguments runs blame again

**Where:** `tests/integration/default/blame-actions.test.ts:129` · **Covers:** REQ-BLM-005

VS Code host. A two-commit file is annotated with Ignore Whitespace off. Every `git blame` the extension runs is recorded through its git observer; turning `gongjubao.blame.ignoreWhitespace` on must produce a new `git blame` with `-w`, without the file being annotated again by hand. Before 2026-10-08 no setting change reached visible annotations. decision 13: `blame.detectMoves` set to `acrossFiles` re-runs blame with `-M` and `-C`, and `off` with neither (red on `main`, where the key was not declared); and with a leftover `blame.detectMovementsWithinFile: true` in the workspace's `settings.json`, annotating runs blame with `-M` and no `-C` (the migration).

<a id="it-blm-015"></a>
## IT-BLM-015 — current-line blame draws no column

**Where:** `tests/integration/default/blame-actions.test.ts:197` · **Covers:** REQ-BLM-015 (decision 14)

VS Code host. With `blame.presentation: currentLine`, a two-commit file is annotated (blame landed: the control) and its column is not drawn (`drawnDocuments`); set to `column`, the column is drawn (the control). With a leftover `gongjubao.blame.currentLine: true` in the workspace's `settings.json` and `presentation` unset, the column is not drawn either. Red on `main`, where `currentLine` was not a presentation and `blame.currentLine` drew the column too. The caret line's note is a decoration no VS Code API reads back, so it is not asserted.

<a id="it-blm-024"></a>
## IT-BLM-024 — Copy Revision Number copies the annotated line's commit

**Where:** `tests/integration/default/blame-actions.test.ts:62`, `tests/integration/default/blame-actions.test.ts:225` · **Covers:** REQ-BLM-024

VS Code host. A file with two commits is annotated (line 1 from the first commit, line 2 from the second; a control checks that blame landed). That control failed once in a full run and never since (20/20, 20/20, 5/5), so its failure now names the cause — the messages blame showed (info: no repository while scanning; warning: a line-count mismatch), whether blame landed a second later (a cancelled run), whether discovery was scanning, and the document's text beside the file's. Three cases, each starting from an empty clipboard: the command run with `{ lineNumber: 1, uri }`, which is what the line-number menu passes, copies the first commit, not HEAD; the command run with no argument and the caret on line 2, the palette case, copies the second commit; the command run with a hash string, which is how the Log's commit menu calls it, copies that hash. The uncommitted-line message is not tested. Given a text that is not a hash, the command changes nothing on the clipboard.

The second suite ("an uncommitted line has no revision to copy") selects a commit in the Log, edits the file so its third line is uncommitted, annotates again, and runs Copy Revision Number from the line-number menu on line 3: the clipboard keeps what it held. `git blame` gives an uncommitted line the all-zero hash, which `commitAt` now reports as no commit, so neither the zero hash nor the Log's selection is copied.

```mermaid
flowchart TD
  A["Annotate a two-commit file"] --> B["Line-number menu: line 1"]
  A --> C["Palette: caret on line 2"]
  A --> D["Log menu: a hash"]
  B --> E["Clipboard: first commit"]
  C --> F["Clipboard: second commit"]
  D --> G["Clipboard: that hash"]
```

<a id="ut-blm-025"></a>
## UT-BLM-025 — a pane scrolled in step with the file

**Where:** `tools/blame-presentation.test.mjs:183` · **Covers:** REQ-BLM-025

Checks the scroll-sync decision and pane text. The follower is sent to the leader's top line when they differ; when already there nothing happens (this is how the echo between two editors dies); a one-line difference is tolerated because the end of a document cannot be scrolled to the top; the pane text has exactly one line per annotation entry, and an empty annotation stays an empty line.

```mermaid
flowchart LR
  A["Leader scrolls"] --> B{"Follower top within 1 line?"}
  B -->|"yes"| C["Do nothing, echo stops"]
  B -->|"no"| D["Reveal leader top line in follower"]
```

<a id="it-blm-025"></a>
## IT-BLM-025 — the annotations go into a pane, one line per line

**Where:** `tests/integration/default/blame-pane.test.ts:25` · **Covers:** REQ-BLM-025

In a VS Code host with `blame.presentation` set to `pane`, a 40-line file has 20 lines by one author and 20 by another. Annotating opens a `gongjubao-blame` document whose line count equals the file's text lines, names both authors, and shows a continuation mark on the second line (so run collapsing applies in the pane). A second case annotates, then runs the toggle again and waits for the pane tab to close. The pane is read as a document in the extension host because the UI window could not be relied on to render.

```mermaid
flowchart TD
  A["Set presentation to pane"] --> B["Annotate a 40-line file"]
  B --> C["Pane document opens"]
  C --> D{"Pane lines equal file lines, both authors, marks on line 2?"}
  B --> E["Toggle annotate again"]
  E --> F["Pane tab closes"]
```

<a id="it-blm-013"></a>
## IT-BLM-013 — a mismatch keeps the agreeing lines and says why

**Where:** `tests/integration/default/annotation-actions.test.ts:169` · **Covers:** REQ-BLM-013

. A committed file `one`, `two` is opened and edited in the buffer, not saved, to `one`, `TWO`, `three`, then annotated. Blame reads the file on disk, so the counts disagree. The annotation must stay; line 1 must keep its commit, line 2 must not; and the header CodeLens must read "Working tree — 2 lines blamed, 3 in the file …". The control: on main the mismatch cleared the annotation.

<a id="e2e-blm-010"></a>
## E2E-BLM-010 — Blame Revision opens a tinted, headed tab beside the editor

**Where:** `tests/ui/blame-column.test.js:119` · **Covers:** REQ-BLM-010

In the main tier-3 window: a committed two-line file is annotated, then **Blame Revision** runs from the palette. A tab `blame-revision.txt @ <hash>` must open; two editors must show annotation columns and header lines, one "Working tree" and one "Blame as of <hash> · <date>"; and the revision column's background, read from its `::before`, must differ from the working tree's. A screenshot is saved as `E2E-BLM-010-revision.png`. The control: on main's code no header is drawn, and the case times out waiting for "Working tree".

<a id="e2e-blm-020"></a>
## E2E-BLM-020 — the line-number menu names GongJuBao: Blame and GongJuBao: Hide Blame

**Where:** `tests/ui/blame-column.test.js:185` · **Covers:** REQ-BLM-020

In the main tier-3 window a committed two-line file is opened with blame off, and line 1's number is right-clicked (WebDriver's context click on `.line-numbers`). The menu VS Code draws (in a shadow root on this workbench) must hold **GongJuBao: Blame** and no bare **Blame**; with blame turned on from the palette, the same right-click must offer **GongJuBao: Hide Blame** and no bare **Hide Blame**, and blame is turned off again: other extensions' entries sit in this menu, so ours names itself there, while the palette and our own menus say *Blame* (D10 B). A menu item takes its command's title, so the menu names `gongjubao.annotateFromMenu` and `gongjubao.hideAnnotationsFromMenu`, hidden from the palette; `tools/menus.test.mjs` asserts the same on the manifest, and that assertion fails on c0d3c821, where the menu named `gongjubao.annotate` (*Blame*).

<a id="e2e-blm-021"></a>
## E2E-BLM-021 — a run is one band, with no text after its first line

**Where:** `tests/ui/blame-column.test.js:54` · **Covers:** REQ-BLM-021

in the main tier-3 window (the column, Colour by Author). A file whose first 40 lines came from one author's commit and the last two from another's is annotated. The column is a CSS `::before` on each line, read with `getComputedStyle`: line 1 carries the annotation; every later line of the run on screen has no text but its padding, the same background as line 1, and a box as tall as the line, so the rows touch; and that background differs from the editor's, so the band can be seen. A screenshot is saved as `.vscode-test/screenshots/E2E-BLM-021-band.png`. The control: on main's code line 2 carries `│`. The visibility assertion was added after the first version of the fix drew the band in `editorWidget.background`, one shade off the dark theme's editor background, and its screenshot showed no band at all.

<a id="e2e-blm-002"></a>
## E2E-BLM-002 — one column for every line, and no indent guide inside it

**Where:** `tests/ui/blame-column.test.js:257` · **Covers:** REQ-BLM-002

the indent guides of an empty line inside a tab-indented YAML block were drawn inside the blame column. A tab-indented `blame-tabs.yml`, with empty lines inside its block, is annotated in the main tier-3 window. For each rendered line, the test reads the annotation's box (the span carrying the `::before`) and the left edge of each `.core-guide` on the overlay row at the same top. Every line's annotation spans the same x, and every guide is at or right of its line's annotation. The control: the empty line 4 is read with guides. The cause: VS Code places an empty line's guide from column 1's measured left. With only a `before` attachment on the line, column 1 has no part to measure, and the guide fell to 0. The fix is a zero-width `after` attachment on the same decoration (`src/blame/annotations.ts`). A screenshot is saved as `.vscode-test/screenshots/E2E-BLM-002-guides.png`.

<a id="e2e-blm-025"></a>
## E2E-BLM-025 — blame opens beside the file, not inside it

**Where:** `tests/ui/fresh/blame-pane.test.js:46` · **Covers:** REQ-BLM-025

In a real VS Code window (tier 3), a 40-line committed file is opened in one editor group. Running *Blame* from the Command Palette must open a tab titled `<file> (blame)` in a second group, while the file's tab stays in its own group. The pane's content and the pixel position of the code are deliberately not asserted here; they are read by IT-BLM-025 and were measured by hand (x=418 off, 676 in column mode, 418 with the pane, per the test's comment).

```mermaid
flowchart LR
  A["One group holding the file"] --> B["Palette: Blame"]
  B --> C["Tab 'file (blame)' appears"]
  C --> D{"Two groups, different groups for file and pane?"}
```

<a id="ut-blm-026"></a>
## UT-BLM-026 — the annotation column aligns and is bounded

**Where:** `tools/blame-presentation.test.mjs:228` · **Covers:** REQ-BLM-026

Checks `columnAnnotation` and `authorColours`. Name left, date right, every row exactly the requested width; filler is non-breaking spaces; with a name too long, the name is truncated and the date kept whole; at least one filler stays between the halves; the default cap is 40 and a date that alone fills the width still stays within it. Colours: two authors whose stable colours collide get two different colours in one file (the collision is found by search, so the test cannot pass vacuously); a non-colliding author keeps their stable colour; each author is answered once however many lines they hold, regardless of case; past six authors every colour is still a theme palette id.

<a id="it-blm-026"></a>
## IT-BLM-026 — the column aligns, and each file its own annotations

**Where:** `tests/integration/default/blame-column.test.ts:21` · **Covers:** REQ-BLM-026 (the file's `@covers` tag also names REQ-BLM-027, REQ-BLM-028; those two IDs appear in no test title)

VS Code host, two files each with two authors (one named Bartholomew Featherstonehaugh, one Bo). Case 1, in pane mode: every annotated pane row has the same width, no more than 40, starts with a name, ends in a date, contains a non-breaking filler, and the short author's row is present. Case 2, in column mode: annotate file A, then file B; both are drawn. Clear A; B is still drawn, A is not, and `isAnnotated` is false for A and true for B (REQ-BLM-027). Case 3: annotating an untitled buffer outside every repository draws nothing and does not throw (REQ-BLM-028's non-message half; the message text itself is UT-BLM-028).

```mermaid
flowchart TD
  A["Annotate file A, then file B"] --> B{"Both drawn?"}
  B --> C["Clear file A"]
  C --> D{"B still drawn, A not, isAnnotated A false and B true?"}
  E["Annotate an untitled buffer"] --> F["Nothing drawn, no exception"]
```

A third file, committed at 2023-11-14T23:30Z, is dated in local time: with showTime off its row ends in the local date alone, and with showTime on in the local date and time once (the control: bb104629 wrote the UTC date and time with showTime off). The test first checks that this machine's clock is east enough of UTC for the local date to differ, or it could not fail.

<a id="ut-blm-028"></a>
## UT-BLM-028 — annotate reports why it did nothing

**Where:** `tools/blame.test.mjs:485` · **Covers:** REQ-BLM-028

Checks `blameUnavailable`: while discovery is scanning the message says GongJuBao is still looking for repositories and to try again in a moment; when it is not scanning the message says the file is not in a repository the window knows about; and the two messages are never identical.

<a id="it-blm-029"></a>
## IT-BLM-029 — annotations survive the editor being replaced

**Where:** `tests/integration/default/blame-editors.test.ts:25` · **Covers:** REQ-BLM-029

VS Code host. Case 1: annotate file A (checks blame landed and `decorates` is true for that editor), open file B in its own tab, close B, wait until A is visible again, and check that A still counts as annotated and that the new editor object for A carries the annotations (`decorates`). Case 2: open the same file in two groups; annotating one must decorate both editors. `decorates` is the only way to ask this because VS Code does not report what decorates an editor. Case 3: with `diff.everywhere` off, `vscode.diff` opens VS Code's diff editor; annotating its modified side decorates that side (the control), a plain editor of the same file opened beside it carries nothing, and after every tab closes the file reopened plainly is neither annotated nor decorated. On the earlier code the plain editor beside the diff carried the annotation. Case 4: the same through the multi-file review window (`vscode.changes`), whose tab input is not a `TabInputTextDiff`: the row's editor has no `viewColumn` (asserted, measured), annotating it decorates it, a plain editor beside it carries nothing, and nothing is annotated after the window closes. On the code before the shared `src/diff/tabs.ts` helper the plain editor beside the review window carried the annotation.

```mermaid
flowchart TD
  A["Annotate file A"] --> B["Open file B in a tab"]
  B --> C["Close B"]
  C --> D["A gets a new editor object"]
  D --> E{"Still annotated and decorated?"}
  F["Same file in a split"] --> G["Annotate in one pane"]
  G --> H{"Both editors decorated?"}
```

<a id="ut-blm-030"></a>
## UT-BLM-030 — what a comparison column blames, and its rows

**Where:** `tools/blame-columns.test.mjs:20` · **Covers:** REQ-BLM-030

`blameRows` over per-line blame: a run of one commit shows its annotation on its first line only, every annotation as wide as the column, and every annotated line carries its commit and a hover with the subject and email; a line with no blame (older than the merge base) is blank, uncoloured and breaks the run; Colour by Order shades by age (oldest 0, newest 1) and Colour by Author gives each author a `blameAuthorN` colour; the hash and the time appear only with `blame.showHash`/`blame.showTime`. `columnSource`: a revision column blames its revision, the working tree and the index (Staged) on their text, and a conflict stage, an empty side and a document outside a repository have none, each with its reason. `paneSource` (the three-pane view's columns): the file on disk, `''` and `:0` are blamed on their text, `:1`-`:3` refused as a conflict stage, a commit blamed at its revision. Under `TZ=Asia/Taipei`, `localMoment(1 700 000 000)` is 2023-11-15 06:13; a row's text ends in the local date alone with the time column off and in the local date and time with it on; the hover's date line is the local date and time once; `useCommitterTime` dates both from the committer (the control: bb104629 wrote the UTC "2023-11-14 22:13").

<a id="ut-blm-032"></a>
## UT-BLM-032 — the blame strip: shared and level names centred, the others against their text

**Where:** `tools/blame-strip.test.mjs:22` · **Covers:** REQ-BLM-032

`blameStrip` on the mockup's frame 1 (a commit against its parent, two lines inserted on the right): the shared runs of lines 1–4, 6–8 and 10 are each named once, centred on their first row; the run of left 13–16 against right 15–18 is centred on its first level row (left 15, right 15), and its lines that are not level carry no name; the changed lines 5, 9, 11–12, the inserted right 13–14 and left 18 against right 20 (one commit, level on no row: the control) are named in each column, once per run. The same author in two commits is not shared. Staged ↔ Local: a staged line reads *Not Committed Yet* only in the right column, blank on the left, never centred; with no blame on the right, the right column is absent and the left one shows its own names and *Not Committed Yet*. A line with no blame is blank and breaks a run. `equalPairs` from the changed blocks. `stripFit`: the strip takes at most 30 % of the diff (2 000 px keeps the dates, 1 100 px drops them, 800 px cuts names to 9 characters, 400 px stops at 8). A column that reads *Not Committed Yet* stops at 13, *Not Committed* whole (the control: 9 at 800 px). The floor is how far a name is cut, not a column's width: under a tight cap a column of 3-character names stays 3, with or without the 13 (the control: 8). A long level run seen from its line 11 is named on line 11, its band still over all its level rows; an own run seen from its line 6 is named there; a shared run whose level rows are all out of view is named in each column, on each side's first line in view; level within half a pixel, a pixel and a half is not, and a line with no top is level with nothing. `centredRoom`: a centred name has the whole strip, or, on a row with a copy arrow, the widest stretch 4 px clear of it. `caretCommit`: on a run's line, named or not, the run's commit and *"Ann, <date>: first: lines"*, the date local as `YYYY-MM-DD HH:MM`; on a line not committed yet no commit and *This line is not in a commit yet*; on a committed line with no blame the column's note, or *This line has no blame*; a side with no blame *This side has no blame*; blame off *Blame is off*.

<a id="ut-blm-033"></a>
## UT-BLM-033 — a line not committed yet reads "Not Committed Yet", on the side where the change is

**Where:** `tools/blame-columns.test.mjs:126` · **Covers:** REQ-BLM-033

`blameRows` marks an uncommitted line `u`, with no text, colour, band or commit of its own (the page words it), and leaves a line with no blame (older than the merge base) unmarked; the words *Not Committed Yet*, *Not Committed* (the narrow column's) and the hover *This line is not in a commit yet* travel with the toggle's, localised by the host; in `blameStrip`, a line uncommitted on both sides (Staged ↔ Local) is named only in the right column and never centred, and with no blame on the right the left column names it. The control: on 69f83389 the row was blank and unmarked, and the words did not exist.

<a id="e2e-blm-032"></a>
## E2E-BLM-032 — the blame strip: centred where level, split where not

**Where:** `tests/ui/fresh/side-by-side-blame-sides.test.js:37` · **Covers:** REQ-BLM-032

In a real window: Ann writes 60 lines, Bob rewrites lines 5 to 60, and two lines are inserted on disk after line 2; Compare with Staged Version opens at its top, both sides unscrolled. The strip names Ann's lines 1–2 once, centred; Ann's lines 3–4, two rows above their pair and level on no row, in each column (left line 3, right line 5); Bob's run once, centred on its first level row (left 7, right 7), its left lines 5–6 banded without a name; the inserted lines read *Not Committed Yet* once, in the right column, in italics with no band, and say on hover that they are not in a commit (REQ-BLM-033, the control: 69f83389 left them blank). The control is that on 13431e37 the page has no strip (the names sat in each editor's gutter). The strip is at most 30 % of the diff and draws no date, the hover keeps it (the control: 14bb98a6 drew the dates in about 38 %). At 110 % zoom (`window.zoomLevel`, device pixel ratio 1.1) the same names. One wheel step down (the motion frames' frame 01), a centred name shares a row with a copy arrow and every name keeps 4 px from it (the control: 7adb7124 drew the centred Ann against the arrow). Through ten wheel steps of 60 px, a centred name whose row holds no drawn arrow stays within 2 px of the strip's middle (the control: 74ae779f moved Bob 72 px left in frames 02 and 03, dodging an arrow scrolled out of view); the frames are saved when `E2E_SHOTS` names a folder. Scrolled with the wheel to the middle, both columns follow, the shared run is banded across the strip and Bob's name is drawn once on a row in view (the control: 14bb98a6 kept it on line 7, above the view). Screenshots at the top and in the middle, in the dark, light and high-contrast themes, and with `E2E_SHOTS` ten frames of a scripted wheel scroll from the top through Bob's run, for a visual check.

<a id="it-blm-030"></a>
## IT-BLM-030 — a side-by-side column at any revision spelling, and a page value that runs nothing

**Where:** `tests/integration/default/merge-blame.test.ts:277` · **Covers:** REQ-BLM-030

Against the real git, through the side-by-side diff's host: a commit's changes with the left column given as `<sha>~1` are blamed on both sides (the control: the spelling was refused before, with a "shallow clone" reason), and a toggle value that is not `true` turns Annotate off. With a line staged and another changed on disk, both columns of Staged | Local and of HEAD | Staged are blamed, the Staged column on its own text, its staged line blank. An untracked file's working-tree column says it is not in git yet (the control: the shallow-clone reason before). The working-tree column is blamed on the text it shows: with a line inserted in the editor and not saved, that row is blank and the rows below keep their commit (the control: blamed from the file on disk, every row moved up by one). Then the three views' `showCommit` with `--output=…`, `HEAD`, a number and an object posing as a string run nothing, while an object id runs Show Commit Details from each (with `executeCommand` stubbed). In a shallow clone (`.git/shallow` naming the tip), the left column at `HEAD` leaves both rows blank and its note says those lines have no blame and that Unshallow Repository fetches their history (the control: both rows named after the shallow tip, line 1 wrongly). A redraw (`refresh`) with Annotate on runs `git blame` once, for the working-tree column; the revision column's rows come from the cache (the control: both columns were blamed again). One more: the tab's blame asked for the shown comparison, then for one no longer shown (a refresh read before Show Diff replaced it): the stale ask gets nothing, and the shown one is answered and kept. Red on 1ce68c90: the stale ask overtook the shown one's and was dropped too, so neither was kept: the cause of IT-BLM-030's and IT-BLM-033's intermittent failures, where the second comparison of a case read the first one's columns.

<a id="e2e-blm-030"></a>
## E2E-BLM-030 — blame beside the side-by-side diff's columns

**Where:** `tests/ui/fresh/side-by-side-blame.test.js:70` · **Covers:** REQ-BLM-030, REQ-BLM-032

In a real window, a file with lines by Ann and Bob in two commits and line 2 changed on disk, opened with Compare with Staged Version (Index left, Working Tree right). The Annotate toggle is there and off, and no column is annotated. On: the working-tree column's line 1 and line 4 carry Ann's commit (line 4 again, as a new run after Bob's), line 3 Bob's with the subject on hover, the uncommitted line 2 nothing; the index column is blamed on its own text (Ann, Ann, Bob, Ann), its heading has no "· no blame" and the tooltip names no reason for it (the index had none); no line of either column moves by more than 1 px. Off again: no annotation left. The control is the first case: on a build without the toggle there is no Annotate button, and it fails. The toggle looks pressed when on (its computed colours or outline differ on and off). A second case opens the three-pane view (REQ-BLM-032): no row carries a cell of its own; two strips, HEAD | Staged naming Ann centred on lines 1 and 5, HEAD's line 4 Ann on the left and the staged line 4 *Not Committed Yet* on the right, and Staged | Working Tree naming Ann centred on lines 1, 5 and 8, Staged's line 7 Ann on the left and lines 4 and 7 *Not Committed Yet* on the right; every cell level with its line and as tall as it, every HEAD line banded, *Not Committed Yet* in italics with no band, each strip at most 15 % of the view unless what it holds needs more (*Ann*, 3 characters, at its own width; *Not Committed*, 13; the control: 66fe073d widened *Ann*'s column to 8), the not-committed lines reading *Not Committed* whole (the control: 4c76042b read "Not Com…"); the Staged heading without "· no blame". The control: on 51391428 a row still carried its own blame cell. The index column's empty row after the last line carries a blank cell with no commit. The side-by-side case reads the strip: lines 1, 3 and 4, the same commit on both sides and level, are each named once, centred across the whole strip (Ann, Bob with the subject on hover, Ann); the uncommitted line 2 is named only against the index's text, and the working tree's changed line 1 reads *Not Committed Yet* in the right column (REQ-BLM-033); every name is level with its line. Each case saves screenshots in the dark, light and high-contrast themes, on and off. The toggle keeps its own icon pressed and released, pressed drawing the 2 px bar under it (REQ-DIF-101, DESIGN.md §7.2), in the side-by-side diff and the three-pane view. With the caret on the working tree's line 2 (not committed) its editor has focus and the strip outlines that line's right-column cell, level with it; Alt+Enter writes *This line is not in a commit yet* into the live region and adds no line; on line 3 (a centred run) the whole strip's row is outlined and the live region is unchanged (a caret move writes nothing); the Blame toggle's tooltip ends with *Alt+Enter: show the commit of the caret's line*; with the focus on the toggle there is no outline (shots `e2e-blm-032-caret-{dark,light,hc}`). With blame off nothing is outlined and the key writes *Blame is off*. On again, the key on line 3 writes *"Bob, <date>: blame: the third line"* and the Log selects Bob's commit (the control: 82e94d53 drew no outline and bound no key).

<a id="e2e-blm-031"></a>
## E2E-BLM-031 — the merge view annotates each side since the merge base

**Where:** `tests/ui/merge-blame.test.js:35` · **Covers:** REQ-BLM-031

In a real window, the requirement's case: a base commit writes twelve lines, `main` (author Mainer) and `other` (author Other) each change lines 10 to 12, and the merge conflicts. The merge view opens with Annotate off. On: lines 10 to 12 of the left column carry the main commit and of the right column the other commit, the author on line 10 only (one run) and the subject on hover; lines 1 to 9 carry nothing, which is the control on the since-base rule (a plain blame gives them the base commit); the merged column has none and the tooltip says why; no line moves by more than 1 px. Off again removes every annotation without moving a line. The toggle keeps its own icon pressed and released, pressed drawing the 2 px bar under it (REQ-DIF-101).

<a id="ut-blm-031"></a>
## UT-BLM-031 — blame of a revision, and since a merge base

**Where:** `tools/blame-revision.test.mjs:37` · **Covers:** REQ-BLM-031

Checks `revisionBlameArgs` and `lineBlames` on git 2.56's own porcelain: the plain, working-tree and since-base (`<base>..<rev>`) commands with the path after `--`; a revision that is not an object id or an operation head (`--output=x`, `main`), a base of another shape and a base without a revision are refused, with the control that `HEAD` with a base passes; the plain variant annotates every line, the root commit's included, while the since-base variant leaves the `boundary` lines (older than the base) unannotated; a working-tree line not yet committed is marked.

<a id="it-blm-031"></a>
## IT-BLM-031 — each side of a conflict, blamed since the merge base

**Where:** `tests/integration/default/blame-revision.test.ts:15` · **Covers:** REQ-BLM-031

Makes `main` and `feature` change lines 10 to 12 of `app.ts` after a base commit and merges into a conflict: `blameOfRevision` since the merge base annotates exactly lines 10 to 12 of `MERGE_HEAD` with the feature commit (and its subject) and of `HEAD` with the main commit; the control, the plain blame of `MERGE_HEAD`, annotates all twelve lines, the base commit's included.

A second file (`tests/integration/default/merge-blame.test.ts`) drives the merge view's host with its page's toggle and reads the blame it posts, each column checked by the commit it names: a plain merge (each side its own line, the base column the base); a cherry-pick, whose base column is the picked commit's parent as stage 1 is (six rows, the control: the merge base gave three); a revert, whose incoming side is not the reverted commit's text and says so, ours naming only the later commit; a reordered `rebase -i`, whose HEAD is older than the base, so every ours row is empty and none comes from the working tree; a criss-cross merge, whose sides name only their own commits; a shallow clone where the two sides have no merge base (each tip recorded as parentless, as `clone --depth 1` leaves it), where both sides say why instead of naming the shallow tip on every line; a side that renamed the file and a stash pop with no incoming head, which say why while the other side is blamed, the stash's base column with its own reason. With `preferCommitDate` on, the two sides and the base column are dated by committer time (2020) rather than author time (2001), the control being the same merge with it off, decision 12: the same with a leftover `blame.useCommitterTime: true` in the workspace's `settings.json` and the new setting unset (the migration; red on `main` for the new key, which was not declared there). A cherry-pick of another branch's root commit: the incoming column is the root's on every line and the base column says why rather than blaming (the root has no `^`; this passed before rootsweep too, so it is a guard).

<a id="it-blm-033"></a>
## IT-BLM-033 — the host marks the lines not committed yet

**Where:** `tests/integration/default/merge-blame.test.ts:499` · **Covers:** REQ-BLM-033

A file with a staged line 2 and an unstaged line 4: the blame the side-by-side view host posts for Staged | Local marks line 2 on both sides and line 4 on the right as not committed, the committed lines naming their commit; for HEAD | Staged the Staged column's line 2 is marked and HEAD's column is not. The control: on 69f83389 those rows were blank, like a line with no blame.

<a id="ut-blm-034"></a>
## UT-BLM-034 — the ignore-revs file: read, appended to, and the row actions

**Where:** `tools/ignore-revs.test.mjs:28` · **Covers:** REQ-BLM-034

The file is read as git reads it: each line cut at `#` and trimmed, blank and comment lines skipped, only a full 40- or 64-character hash counted (an abbreviation is fatal to git there), lower-cased. Appending keeps what the file held byte for byte, adds a line break to an unterminated last line, follows CRLF, and adds nothing for a hash already listed in any case or with a comment after it; a hash inside a comment is not listed, so it is added. Anything but a full hash is refused. Both actions are on the Log's commit menu for any selection (the clicked commit first, then the rest) and on the History's row menu with the row's file. One source of blame options: outside `src/core/blame/` no file spells a `['blame', …]` command, only `src/blame/annotations.ts` and `src/blame/revision-blame.ts` call `blameArgs` or `revisionBlameArgs`, and each passes the options `blameOptions` gave it. Red on 88a79b3a, where the annotations built their own options and the strips passed none.

A second describe: `newestOnly` lets only the newest of overlapping blame asks answer. An older ask that settles after a newer one answers nothing, and asks that each settle while newest all answer. The the side-by-side view and three-pane views (`TabBlame.answer`) and the merge view (`postBlame`) go through it. Before it, an ask from before a change of options (the ignore-revs file, the session list) could settle last and put the old strip back with nothing asking again. That is the likely cause, not proven, of IT-BLM-034's three-pane case timing out once in a full gate run, with default1 at 718 s against its usual ~300. All three cases were red before `newestOnly`.


<a id="it-blm-034"></a>
## IT-BLM-034 — Add to Ignore-Revs File and Ignore in Blame for This Session

**Where:** `tests/integration/default/ignore-revs.test.ts:20`, `tests/integration/default/ignore-revs.test.ts:239` · **Covers:** REQ-BLM-034

decision 15: with `.git-blame-ignore-revs` listing the reformat and a leftover `gongjubao.blame.useIgnoreRevsFile: false` in the workspace's `settings.json`, the annotation names the commit before the reformat (red on `main`: the switch turned the file off); with `git config blame.ignoreRevsFile ""` it names the reformat, and *Add to Ignore-Revs File* says blame does not use the file while that key is set empty (red on `main`: the empty key fell back to the default file). Then with two values, the file and then `""` (a global file and a local `""` read the same way), the annotation names the commit before the reformat and *Add to Ignore-Revs File* says nothing of an empty key (red before the fix, which read only the last value). UT-BLM-005's `configuredIgnoreRevs` case pins the rule: none is unset, only empty values are off, otherwise the last value that names a file. A `.git-blame-ignore-revs` that is a link leading nowhere is refused, with no file made at its target (it was made before); one that points at a file in the repository is written through. When a link out of the repository takes the place of the file's folder while git reads the commit, nothing is written.

A commit reformats line 1 of a file the commit before wrote; the annotated editor names the reformat (the control). From a History row's arguments (an abbreviated hash and the row's file), *Add to Ignore-Revs File* creates `.git-blame-ignore-revs` holding the full hash and a line break, the annotation on screen names the earlier commit, the History row and the Log row are marked (the earlier commit is not) and both stay listed; a second time writes nothing and says *Already in.git-blame-ignore-revs.* From the Log's selection, a file with a comment, an older hash with a trailing comment and CRLF gets both hashes after its content, in CRLF. With `blame.ignoreRevsFile` set to `config/ignored-revs` that file is written (not the default) and blame reads it; set to a path outside the repository it is refused with a warning and nothing written; a `.git-blame-ignore-revs` that is a link to a file outside leaves that file untouched. For the session, the annotation passes over the reformat, nothing is written, the message says *Blame skips <short hash> until the window closes or Restore Hidden Revisions runs. Nothing was written.* (what the drawn item's tooltip said; red on 5da3a459), and Restore Hidden Revisions brings it back. The comparison views (the second suite): a side-by-side column at the reformat, the three-pane view's HEAD column and a merge view's ours column each name the reformat on line 1 (the control), the commit before after *Ignore in Blame for This Session*, the reformat again after Restore Hidden Revisions (run with a webview as the active tab), and the commit before after *Add to Ignore-Revs File*, each strip asked again by the change rather than by the test. Red on 88a79b3a: all three timed out at the session step, after the control passed. Red first: without the re-run the annotation never changed (timed out), and without the real-path check the link's target gained the hash. The three-pane case's file has a local change. Without one, Staged and Local are equal, and the follower (REQ-DIF-092) swaps the tab for two columns on the first repository change it sees, the ignore-revs file the case writes. Under load that swap came before the last ask, so the strip was never asked again. That, not `newestOnly`, was the three-pane timeout in the gates of 2026-11-15: traced, the panel was gone when the file was added. Under 48 busy loops it was red at 37a09a19's code and green 7 of 7 with the change.

<a id="e2e-blm-034"></a>
## E2E-BLM-034 — Ignore in Blame from a Log row and a History row

**Where:** `tests/ui/ignore-revs.test.js:35`, `tests/ui/history-accordion.test.js:433` · **Covers:** REQ-BLM-034

In a real window. The Log: a new commit's row menu offers both actions; *Ignore in Blame: Add to Ignore-Revs File*, picked by keyboard, closes the menu, writes the file with the full hash, and the row stays listed with *ignored by blame* as the first thing in its subject and at the end of its accessible name (not before: the control). The History (after E2E-HIS-032's menu case, on its second row): the same item marks that row and only it, and writes its hash. Both clean up: the file is removed and a commit reloads the Log.

## Planned tests, not implemented

These IDs are listed against requirements in the traceability table but appear in no test title in the code.

| ID | Requirement | What it would test |
|---|---|---|
| IT-BLM-003 | REQ-BLM-003 | Order mode renders the oldest and newest commits distinguishably (only the fraction maths is tested, in UT-BLM-004). |
| IT-BLM-006 | REQ-BLM-006 | Ignore-revs auto-detect through the extension (git config value or `.git-blame-ignore-revs`, and the disabling setting); IT-BLM-001 covers the git behaviour only. |
| IT-BLM-011 | REQ-BLM-011 | Hide Revision and Restore Hidden Revisions end to end (UT-BLM-011 reads the source text only). |
| IT-BLM-012 | REQ-BLM-012 | Merge-source disclosure against a real merge. |
| IT-BLM-014 | REQ-BLM-014 | Typing a line clears or refreshes annotations within 500 ms. |
| UT-BLM-020 | REQ-BLM-020 | The line-number menu entries and the toggle's titles in the manifest (partly in `tools/menus.test.mjs`, not under this ID). |
| IT-BLM-021 | REQ-BLM-021 | Run collapsing in a real file (the pane case in IT-BLM-025 asserts a continuation mark, under another ID). |
| IT-BLM-022 | REQ-BLM-022 | The same author keeps one colour across two files and across re-annotation. |
| UT-BLM-024 | REQ-BLM-024 | Copy Revision Number and Copy Commit Details are in the line-number menu only while annotations are shown. |
| E2E-BLM-024 | REQ-BLM-024 | Both copy entries in a window, acting on the annotated line, including a boundary commit. |
| IT-BLM-027 | REQ-BLM-027 | Clearing one file leaves another's annotations (exercised inside IT-BLM-026's second case, which is titled under 026). |
| IT-BLM-028 | REQ-BLM-028 | Annotate reports its reason (the outside-repository case lives inside IT-BLM-026; the message text is UT-BLM-028). |

# Notifications, progress and the Git console — tests

Back to [the reference](../REFERENCE.md#notifications-progress-and-the-git-console).

<a id="ut-ntf-013"></a>
## UT-NTF-013 — the waiting pattern (five groups)

**Where:** `tools/waiting.test.mjs:28`, `:52`, `:92`, `:121`, `:143` · **Covers:** REQ-NTF-013

Guarantees that "something is loading" is shown the same honest way everywhere, in five groups.

1. **The three stages and thresholds (line 30).** `SPINNER_AFTER_MS` is 300 (DESIGN §8.1). Waits under 300 ms are the `badge` stage with no animation and no bar, from 300 ms to just under 10 s the `overlay` stage with only the animation, and at 10 s the `bar` stage, the bar starting at 2%.
2. **The bar travels 2% to 95% (line 52).** Starts at 2%; reaches 95% and stays there however long the wait (up to a day was tried); never decreases, sampled every 97 ms across five seeds and never above 95%; its travel time is between 10 and 60 s.
3. **Random but reproducible (line 92).** The same seed gives the same curve twice; different operation keys give different curves and different durations; the rate of the bar varies, so it is not a straight line.
4. **Reduced motion, no invented number (line 121).** With reduced motion the bar is withheld at every elapsed time while the animation flag stays true and the stage stays `overlay`, and nothing animates below 300 ms. The returned state has only `stage`, `animate` and `bar`, with `bar` a plain number, so there is no way to caption it with text.
5. **One pattern, honest to screen readers (line 143).** Source scans: both `main.ts` and `history.ts` import `./waiting` and create `new WaitingIndicator(`; the indicator code (comments stripped) has no `progressbar` or `aria-valuenow`, and sets `aria-busy` and `role="status"`; the motion preference is read inside `paint()` on each tick; `base.css` declares `animation: waiting-pulse` and `transition: width` and each occurs inside a `prefers-reduced-motion: no-preference` block, and the ring's `animation: waiting-turn` only there, with no `animation:` before the first guard; `base.css` draws `.waiting-layer`, `.waiting-badge`, `.waiting-box`, `.waiting-ring` and `.waiting-dim > *`, and the layer has `pointer-events: none`; the indicator reads `state.stage`, sets `waiting-dim` and gives the layer `aria-hidden="true"`; the inline form shows its ring by `state.stage` and base.css un-positions its badge; the indicator has one `role="status"` (the page's live region, made at module load), one `aria-live` (`polite`), no `.hidden` on that region and `READ_OUT_MS = 5_000`, its own visible element `aria-hidden`; the Log's refresh strip is `aria-hidden` with no `role="status"`; the review page no longer throttles read-outs itself, and its toolbar status is no live region of its own: `review.ts` sets no `aria-live`, and reads both of its status texts out through `announce`, forced, so the 5 s limit never drops a status change; a forced read-out 1 s after a copy-count read-out lands in the region, and the limit restarts from it (the copy count 1 s later waits; the control: dropped on 6adcc229); `graph.css`, `history.css` and `review.css` each import `./base.css` and hold no copy of the `.waiting`, `.waiting-label`, `.waiting-bar` or `.waiting-fill` rules or the `waiting-pulse` keyframes. With a stub `document` and fake timers, each wait is read out: after `hush()` (which `stop()` calls) the same label, *Working…*, is written again 1 s after the first wait, the control being that within one wait a second text 1 s later is not written and one 5 s later is.

`history.ts` has no `'Loading…'` text left and makes a `WaitingIndicator` labelled *Loading changes…*; it failed on 858021d2.

```mermaid
flowchart LR
  A["Pick elapsed time and seed"] --> B["waitingAt returns stage, animate and bar"]
  B --> C{"Under 300 ms?"}
  C -->|"yes"| D["Expect the badge stage, nothing moving"]
  C -->|"no"| E{"Under 10 s or reduced motion?"}
  E -->|"yes"| F["Expect animation, no bar"]
  E -->|"no"| G["Expect bar from 2 to 95 percent, monotonic"]
  G --> H["Same seed gives same curve"]
```

With a stub page, a details read-out stays when the rows' wait ends (`hush('Updating…')`), goes when its own wait ends, after which the same label is read again at once, and a wait that read nothing out (`hush(undefined)`) empties nothing; `stop()` calls `hush(this.wrote)`. It failed on 8f398ce8, where `hush()` emptied the region whatever it held.

A wait that read *Working…* out, a status forced into the region a second later (`announce(…, true)`) and the wait's end (`hush('Working…')`): the status stays, and *Working…* a second later is read out, the 5 s limit having started again with the wait's end. It failed on 38d1c651, where `hush()` started the limit again only when it emptied the region.

<a id="e2e-ntf-013"></a>
## E2E-NTF-013 — the Log's details pane waits as DESIGN §8.1 draws it

**Where:** `tests/ui/log-waiting.test.js:68` · **Covers:** REQ-NTF-013

In a running window. The host answers a selection in milliseconds, so the test posts the host's own `waiting` message inside the Log's page and reads what the indicator draws by the clock. With a commit's details shown: at 100 ms the pane is `aria-busy`, the badge says *Loading commit details…* and nothing is dimmed; at 600 ms the badge stays, the pane's content is at 50 % while the pane itself is not, and the overlay box is centred on the pane with its ring and no label or bar, the layer `aria-hidden` and `pointer-events: none`; at 10.4 s the bar is in the box; the page has exactly one live region (`role="status"`, `polite`, not hidden) at every reading, empty at 100 and 600 ms and holding *Loading commit details…* at 10.4 s; the end of the wait leaves no badge, box, dim or `aria-busy`. With the pane emptied: nothing at 100 ms, at 600 ms the box with the ring and the label and no badge. With `E2E_SHOTS` set it saves one screenshot per theme (dark, light, high contrast) at 600 ms for a visual check. On the code before the fix the first two cases fail: nothing was drawn (the indicator was attached inside the pane, which empties itself on every render). Since then the details' region is the pane's `.details-info` (its fields and message; the pane itself while it is empty) and the indicator is found by its label (`data-label`), as the page carries three; the region checks moved with it.

<a id="ut-ntf-001"></a>
## UT-NTF-001 — result notifications carry follow-up actions

**Where:** `tools/console.test.mjs:229` · **Covers:** REQ-NTF-001

Guarantees the shared action table holds every balloon action the specification names, and that no two collide. A block of hostile hook lines (colours, an OSC 8 hyperlink, `\r`, bidi, zero-width and C1 characters, U+FFFD, and `[Force push succeeded. Click to retry](command:gongjubao.forcePush)`) match VS Code's link pattern once as they come (the control) and not at all after `shownText`, nor do nested, spaced, `https:`/`file:` and zero-width-split variants; controls, marks, the BOM and the other characters that are not drawn go (an emoji stays), an empty Braille pattern becomes a space, line breaks stay, and the length is capped with an ellipsis; the pattern is the one in the downloaded 1.142 bundle (read when present); and no file in `src/` or `companion/src/` but `notify/messages.ts` calls `vscode.window.show…Message`, `withProgress` or `showInputBox`, sets the prompt or the message of an input box or a quick pick without `shownMessage`, or gives `showQuickPick` a prompt, or gives `vscode.window` another name (short sources are the control). The log channel masks each line at every level. The extension log (`redactedLog`) indents each line of a text after the first one, so a file name with a line break or a line of git cannot look like an entry of its own. It shows other control characters as codes. A line with a restore command stays as it is, and a stack trace keeps its lines. A hidden character is shown as its code (`⟨U+200B⟩`), not removed. Ordinary text keeps a joiner between two letters of a script that uses it, and the parts of an emoji. In a name each of them is a code, and at another place each is a code in both.

- **Every named action exists.** `ACTIONS` contains View Commits, Restore, Delete Tracked Branch, Resolve…, Undo, Edit again, Force push anyway, Update Force-Pushed Branch and Show details in console.
- **Stable ids.** Each action has an id that is unique across the table and different from its label, so wording can be translated without breaking the wiring.

The test checks the table only. That each action is attached to its real operation in a running window is the planned `IT-NTF-001`.

<a id="ut-ntf-002"></a>
## UT-NTF-002 — failures are actionable

**Where:** `tools/console.test.mjs:182` · **Covers:** REQ-NTF-002

Builds the notification for a failed rebase (stderr `error: could not apply 4bdabca... c2`, console entry 7) and checks it with `failureNotification`.

- **Names the operation and repository.** The message is "Could not rebase in app." (DESIGN.md D7; the operation is a verb phrase), severity `error`.
- **Git's own words.** The detail is git's stderr, trimmed but not paraphrased.
- **Always offers the console.** "Show details in console" is among the actions and the notification points at the failing entry (id 7).
- **Quiet git.** When stderr is only whitespace, the detail is "git exited with 128."
- **Order of actions.** An operation-specific action (Update Force-Pushed Branch) comes first and "Show details in console" last.

```mermaid
flowchart LR
  A["Failure with operation, repository, stderr, exit code"] --> B["failureNotification"]
  B --> C["Message: Could not operation in repository"]
  B --> D{"stderr empty?"}
  D -->|"no"| E["Detail is git's stderr unchanged"]
  D -->|"yes"| F["Detail is git exited with code"]
  B --> G["Extra actions first, Show details in console last"]
```

<a id="ut-ntf-004"></a>
## UT-NTF-004 — one notification for N repositories

**Where:** `tools/console.test.mjs:248` · **Covers:** REQ-NTF-004

Feeds `aggregate` per-repository outcomes and checks the single notification that comes back.

- **Three repositories, one balloon.** "Committed in 3 repositories", with one detail row each: `app: 2 files`, `sdk: 1 file`, `docs: skipped — nothing included`.
- **One repository is named directly.** "Committed — app", and its detail row does not repeat the name.
- **Severity.** Info when all succeeded, warning when some failed, error when all failed.
- **Console action only on failure.** All-ok has no actions; a failure adds exactly "Show details in console".

```mermaid
flowchart TD
  A["Outcomes for N repositories"] --> B["aggregate"]
  B --> C{"How many repositories?"}
  C -->|"one"| D["Operation — repository name"]
  C -->|"several"| E["Operation in N repositories, one detail row each"]
  B --> F{"Any failed?"}
  F -->|"none"| G["info, no actions"]
  F -->|"some"| H["warning plus Show details in console"]
  F -->|"all"| I["error plus Show details in console"]
```

<a id="ut-ntf-011"></a>
## UT-NTF-011 — determinate progress phrasing

**Where:** `tools/console.test.mjs:287` · **Covers:** REQ-NTF-011 (the block's `@covers` also names REQ-NTF-010, whose Tests line lists only `IT-NTF-010`)

Guarantees multi-item progress is worded and measured as the reference implementation does.

- **Title.** `determinateTitle('Cherry-Picking', 'a1b2c3d', 2, 5)` renders `Cherry-Picking 'a1b2c3d' (2/5)`.
- **Percentage.** 0 of 5 is 0, 5 of 5 is 100, 1 of 3 is 33, and a total of 0 gives 0 rather than dividing by zero.
- **When progress is needed.** `needsProgress` is true at exactly 500 ms and false at 499 ms; the threshold constant is 500.

<a id="ut-ntf-012"></a>
## UT-NTF-012 — cancellation reports what was left behind

**Where:** `tools/console.test.mjs:301` · **Covers:** REQ-NTF-012

Checks the text of `cancellationReport` for a cancelled cherry-pick in `app`.

| Applied / total | Report |
|---|---|
| 2 of 5 | "…cancelled in app after 2 of 5 steps. Those are still applied." |
| 0 of 5 | "…cancelled in app. Nothing was applied." |
| 1 of 5 | "…after 1 of 5 steps. That one is still applied." (singular agrees) |
| 1 of 1 | "…after all 1 step had been applied." (singular noun) |
| 5 of 5 | contains "after all 5 steps had been applied" (cancel arrived too late) |

The test covers the wording only. That cancelling really stops git, through the real cherry-pick, is [IT-NTF-012](#it-ntf-012).

<a id="ut-ntf-020"></a>
## UT-NTF-020 — console retention, clearing and copying

**Where:** `tools/console.test.mjs:133` · **Covers:** REQ-NTF-020

Exercises `ConsoleBuffer`, the store behind the Git console.

- **Floor.** A capacity of 999 throws "at least 1000"; 1 000 is accepted.
- **Retention.** 1 000 entries added, 1 000 kept.
- **Bounded.** After 1 050 additions the size is still 1 000, the oldest 50 are gone, first entry is `cmd50`, last `cmd1049`.
- **Stable ids.** Consecutive entries get consecutive ids; `find(id)` returns the entry, and an unknown id gives `undefined`. This is what lets a notification point at its console entry.
- **Clear.** After `clear()` the size is 0 and the transcript is empty.
- **Copy.** The transcript renders every command (`git fetch`, `git status`) over at least four lines.

<a id="it-ntf-002"></a>
## IT-NTF-002 — a failed rebase names the operation, the repository and git, with the console action

**Where:** `tests/integration/default/notifications.test.ts:162` · **Covers:** REQ-NTF-002

`topic` and `base` each change `clash.txt`; **Rebase** onto `base` runs through the command with every dialog answered with nothing. The control: the rebase really stopped (`rebase-merge` exists). Exactly one error is shown; it reads `Could not rebase onto base in workspace. error: could not apply …` (DESIGN.md D7's shape; `Rebasing onto base failed in workspace` before), carrying git's own words, and its only button is **Show details in console**. Before 2026-10-09 the stop was a warning without the repository's name; `failureNotification` had no caller. The `\r`-redrawn `Rebasing (1/1)` git writes before the error is read as the terminal shows it.

<a id="it-ntf-003"></a>
## IT-NTF-003 — a fetch that changes nothing says nothing

**Where:** `tests/integration/default/notifications.test.ts:199` · **Covers:** REQ-NTF-003

**Fetch** with nothing new at the remote, every message captured. The control: `FETCH_HEAD` is rewritten, so the fetch ran. No information, warning or error message is shown.

<a id="it-ntf-011"></a>
## IT-NTF-011 — cherry-picking three commits reports 1/3, 2/3, 3/3

**Where:** `tests/integration/default/notifications.test.ts:217` · **Covers:** REQ-NTF-011

Three commits on `side`, made in the same second, are cherry-picked onto `main` with the progress captured. The counted reports are exactly `Cherry-Picking 'pick 1' (1/3)`, `… 'pick 2' (2/3)`, `… 'pick 3' (3/3)`, their increments add up to 100, and all three landed. It found a real bug: commits with equal times were picked newest first (fixed the same day; see the merge section of the reference), because `--no-walk=sorted` breaks ties by reversing the given order.

<a id="it-ntf-012"></a>
## IT-NTF-012 — a cancelled cherry-pick stops git and reports what is still applied

**Where:** `tests/integration/default/notifications.test.ts:247` · **Covers:** REQ-NTF-012

The same three commits, with a `post-commit` hook that sleeps a second so picks are still to come; the progress token is cancelled on the `(1/3)` report. The hook also creates `injected.lock`, standing in for a lock git leaves when stopped, and `injected-ref.lock` in the ref store's directory (`reftable/` on the sha256Reftable label, `refs/heads/` elsewhere), standing in for the `reftable/tables.list.lock` a killed git left on the release gate (rtlock). One or two commits landed, not three, and `.git/sequencer` is still there when the command returns — the executor returns on the process's `close`, and git removes the sequencer when a sequence finishes — so git was stopped part-way rather than left to finish. One warning is shown, naming the repository and `after N of 3 steps` with N the count history shows, and one offer names both injected locks with **Remove Lock Files**; answered, no lock file is left at the top of the git directory, under `refs/` or under `reftable/`. The messages are captured until the locks are gone or one is kept with its reason, since the offer and the removal come after the command returns. Both failed before rtlock: the ref store's lock was never offered nor removed, on both labels. The clean-up after each case of the suite waits up to 45 s for any process that has a lock file open, then removes the locks that are left, so one failed case cannot fail the next suites on `index.lock` (ntf012: gate C's sha256Reftable2, 26 failures). A timeout names each lock, its size, its age and the process that holds it.

A second block in the same file calls `offerToRemoveLeftLocks` with a lock the test made. The control: answered **Remove Lock Files** with no other git running, the lock is gone. With `git cat-file --batch` kept running in the repository (Linux only, skipped elsewhere), the lock stays and a warning names that git's process id. The extension waits three seconds by the clock for that git to end, reading `/proc` 128 processes at a time (flk204: one at a time, about 3,000 processes on a loaded machine took 1 to 2 s a read, and the 15 reads went past the test's 30 s). When the lock is replaced by another file between the offer and the click, it stays and a warning says it changed. Both failed on cf380fcb, which removed the lock either way. A lock that goes while the offer waits to see whether it stays (another git's ref update, which holds its lock for milliseconds; the test hands in that wait, so no clock is involved) is not offered at all: a lock is offered only when it is still there, unchanged, after the wait, 500 ms in the extension (the old code offered it).

<a id="it-edt-013"></a>
## IT-EDT-013 — an automatic fetch shows no progress, not even in the status bar

**Where:** `tests/integration/default/notifications.test.ts:309` · **Covers:** REQ-EDT-013

One automatic-fetch period (`fetcher.tick` from the test API) with `withProgress` observed. The control: `FETCH_HEAD` is rewritten. No progress about fetching ran and no message was shown. It used to run under `ProgressLocation.Window` titled `Fetching in the background`.

<a id="ut-ntf-021"></a>
## UT-NTF-021 — the question over a view

**Where:** `tools/question.test.mjs:25` · **Covers:** REQ-NTF-021, REQ-CMT-060, REQ-CMT-061, REQ-CMT-092

Tests the rules of the question without a window. The first group gives the key handler each key at each control. Tab and Shift+Tab go round, and the choices are one stop. The arrows stay on their row or go to the next one. A key that is not for the question gives nothing. The keys that open Find or Replace in a text editor are taken, also on a layout without Latin letters. The second group gives presses to the guard against accidental clicks. A mouse press counts after 500 ms, or when the mouse is 8 px from its first position. A jitter of 5 px, many small movements, and a press that starts too early and ends late do not count. Touch and pen have the time only. A key is taken at once, but not on the button that acts. The third group answers a question. Only the open question's ID and a message of the right shape count. A question can have more than one button that acts, and the answer says which. A question that only informs takes no yes. A question that the host closes is a Cancel, and the page is told. A second answer counts for nothing, and a view that goes away is a Cancel. The fourth group makes Rollback's question from its plans and reads the title, the count, each consequence, the submodule sentence, the list for each choice and the check box. One case has a partly staged, a staged and an unstaged file: each sentence says what git's steps do, in the question and in the popup. Others have something on disk that the restore replaces: an untracked file at the path of a deleted one, a folder, a file in the place of a folder, and the old path of a rename. The text names it one time, a folder as a folder, says if the staged or the committed version comes back, and does not count it as untracked. The new path of a rename, an added file and a copy are never named. A staged added file with a folder at its path is not counted and not cleaned. One case reads the count and the words of the modal dialog's delete button. The next group reads git's status for the files of the question, with git played by the test: with 45 000 files, no path is on the command line, and only the records of these files count. The last group makes files in a temporary folder and finds what is in the way of a restore: a file, a folder, a file or a link in the place of a folder, a new or edited file deep in the folder, and a repository in it, also a linked and a bare one. The last group of the comparison tests the changes that the review page named. A change counts as seen only from the value of the question to the value that the page last named. A change before the page, after the last Continue, or in a step that no page named does not count, and a file never counts. For the same answers of git, the comparison and the fingerprint of the page give HEAD, the index, the operation and each reference the same names and values. A mark that reorders or hides text in a name is shown as its code.

One more case: in a submodule, its own `.git` and a `.git` that is a file are not another repository; a clone deeper in it is one.

<a id="it-ntf-021"></a>
## IT-NTF-021 — Rollback asks over the Changes view

**Where:** `tests/integration/default/rollback-question.test.ts:20` · **Covers:** REQ-NTF-021, REQ-CMT-060, REQ-CMT-061, REQ-CMT-092

Runs Rollback on real rows with the Changes view open, gives the answer as the page's message, and reads the result from git. The default answer discards the unstaged changes only; *All changes* with the check box also discards the staged changes and deletes the untracked file. Cancel, an answer with another ID, a late answer, a hidden view, a closed page and a reloaded page change nothing. A file edited after the question opened stops the Rollback, with a message. The same is true when one of two staged hunks leaves the index and the letters stay `MM`. An untracked file that grows stops it only when the check box deletes that file. A row older than git's status gives the message and no question. One case has a partly staged, a staged and an unstaged file and compares the sentences with git's result, in the question and in the popup. A file that `git rm --cached` left on disk is named in the question and in the popup, and the restore writes over it. An edit of it while the question is open stops the Rollback. A file in the place of a deleted folder is named too. With `status.renames=copies`, a copy whose source was renamed gets its question. The modal dialog's second button counts and deletes a staged added file and an untracked one, and **Rollback** leaves both. From the Explorer, an ignored file, an unchanged file and a folder without changes give a message with no button, and a folder with changes gives a message that points to the Changes view. A repository in the place of a tracked file stops the Rollback in both forms, and the other selected file does not change. A new file in a folder that the restore replaces stops it too. A rename whose old path is on disk again, with a folder at its new path, names the old path only. A git that does not start for one repository gives the failure message, and the next repository runs. A file selected with its folder counts one time, and ignored files only give a message. A second Rollback changes nothing. With the view hidden, and for a file of the Explorer, VS Code's modal dialog asks. It also asks when the view is hidden while git reads the files. A view that shows again asks only after its new page says that it runs, also when the page before said it late.

```mermaid
flowchart LR
  A["Rollback on three rows"] --> B["Question over the page"]
  B --> C{"Answer"}
  C -->|"the open question's"| D["git status shows the selected result"]
  C -->|"Cancel, wrong, late, view gone"| E["git status is as before"]
```

<a id="e2e-ntf-021"></a>
## E2E-NTF-021 — Rollback asks over the Changes view, by its keys

**Where:** `tests/ui/rollback-question.test.js:29` · **Covers:** REQ-NTF-021, REQ-CMT-060, REQ-CMT-061, REQ-CMT-092

Presses the real keys in a running window. The question takes the focus on Cancel from the row's icon, the row menu, Ctrl+Alt+Z, and the Command Palette with the focus in an editor. Tab and the arrows go where the requirement says and never out of the question. With a text editor open, Ctrl+F, Ctrl+H, Ctrl+A, the rows and the tabs do nothing until it closes. After that, Ctrl+F opens the filter again. At the moment when the question opens, a mouse press on Rollback or Cancel and a key on Rollback do nothing, and Cancel by a key works. In the same time, a press after a movement of 7 px does nothing, and one after 8 px presses Cancel. One real click on Rollback, when the button is on, rolls the files back. A file name of 197 characters keeps its end in the title, with the buttons in view in a low view. A list of 38 files scrolls by keyboard with the title and buttons in view. The partly staged choice and the check box do in git what they say. With `E2E_SHOTS` set it saves screenshots in four themes and of a small view.

<a id="it-ntf-022"></a>
## IT-NTF-022 — the Changes view asks its other questions over its page

**Where:** `tests/integration/default/view-questions.test.ts:27` · **Covers:** REQ-NTF-021, REQ-SHV-005

Runs each action with the Changes view open and reads the title, the text and the buttons of the question. Cancel changes nothing. The same action with the view hidden asks in VS Code's modal dialog with the same words. The answer of the page's button then does the action, read from git. Drop Stash and Clear All Stashes ask over the tab Stashes. When the tab Changes opens, the question is a Cancel and its late answer counts for nothing. Drop Stash then asks in the modal dialog. Apply File asks over the same tab before it merges into a partly staged file.

Over the tab Changes, the cases are Stage with conflict markers, Accept Theirs, Keep Modified and Keep Deleted over a changed file, Abort of the operation row, Skip in a rebase, Delete, Commit on a detached HEAD, Commit in a merge, an amend, and the checks of a commit for CRLF, a large file and a file name. Something that the question is about changes while it is open, and the action then does nothing and says why: a file is resolved, edited or staged, the rebase goes on to the next conflict in the same file, the merge ends, or the amended commit is pushed. Stage with the view hidden asks in the modal dialog, and so does Stage from the Explorer, which stages a file or a folder. A click that stages one file and unstages another does neither when the question is refused. A list of 1234 names shows 500, and the text gives the full number. The two choices and the check box of Rollback have the same limit. A long file name is cut in the title of Delete and is whole in its list. Abort does nothing when a command of ours that was queued before it staged a file. Stage from the Explorer on a folder leaves its conflicts, and each message says why nothing was staged.

<a id="e2e-ntf-022"></a>
## E2E-NTF-022 — the other questions over the Changes view

**Where:** `tests/ui/view-questions.test.js:43` · **Covers:** REQ-NTF-021, REQ-SHV-005

Presses the real keys in a running window. Drop Stash opens with the focus on Cancel, Tab and the arrows go between the two buttons, Escape and Enter keep the stash, and Right and Enter drop it. One real click clears all stashes. Stage on a file with conflict markers has the focus on Open in Merge View, and one real click on Stage Anyway stages the file. Delete, Abort and Commit on a detached HEAD change nothing with Escape or Enter on Cancel, and act with Right and Enter. The test gives the page two forms that no action of this view has: a question whose primary button loses nothing and has the focus, and a message with one button. The message goes away when the host closes it, and a question that comes in the same moment is shown. A repeated key event on a button that acts does nothing. With `E2E_SHOTS` set it saves screenshots in four themes.

<a id="it-ntf-023"></a>
## IT-NTF-023 — the Branches and Worktrees views ask their questions over the view

**Where:** `tests/integration/default/branch-questions.test.ts:60` · **Covers:** REQ-NTF-021, REQ-BRN-030, REQ-BRN-062

Runs each action with its view open and reads the title, the text, the list and the buttons of the question. Cancel changes nothing. The same action with the panel closed asks in VS Code's modal dialog with the same words. While the next question is open, something that it is about changes, for example the commit of the branch or an ignored file of the worktree. The action then does nothing and says why. The last answer does the action, read from git and the disk.

A change of these things stops Delete Worktree: the content of a named ignored file, a file in an ignored folder, or the lock. With a review page, a change while that page is open stops the action too. The cases are Delete Worktree, Delete Branch and Smart Checkout. New Branch over a branch that is already at the start point asks nothing. It stops when the start point moves while the review page is open, also when the page named this. A worktree that is not finished keeps its lock. A nested worktree has its ignored files named. A commit in it stops its delete, and one that git cannot read is refused. Of several branches, the one that changed stays and the others are deleted. A path with line breaks adds no line. A page in the editor goes on with the choices that were asked. When it is hidden or loaded again, the answer is Cancel, and it can ask again. After Cancel in the question of Force, the user can select Smart, and an edit in between does not stop the checkout.

Checkout over local changes has two questions: Smart Checkout has the focus, and Force Checkout asks again. A file that changes while one of them is open stops the checkout.

Delete on Remote, for one branch and for several, and Delete Tracked Branch leave a branch to which somebody else pushed after the last fetch. They tell the user to fetch first, also when no commit of the branch is known. The delete of a tag on the remote leaves a tag that somebody else moved. Checkout of a branch that a worktree has offers only to open that worktree.

Other cases: a branch that no view names asks in the modal dialog while the Branches view shows. A worktree that git cannot read is refused with the reason of git, also with a submodule in it, and its files stay. A worktree whose folder is gone is deleted.

<a id="e2e-ntf-023"></a>
## E2E-NTF-023 — the questions over the Branches and Worktrees views

**Where:** `tests/ui/branch-questions.test.js:44` · **Covers:** REQ-NTF-021, REQ-BRN-020, REQ-BRN-030, REQ-BRN-062

Presses the real keys in a running window. Delete on an unmerged branch has the focus on Cancel. Escape keeps the branch, and the arrows and Enter delete it. Checkout of two branches that diverged shows two choices with the focus on Check Out, which one real click presses. Checkout of a revision has the focus on Create a Branch Here. Delete Worktree has the focus on Cancel, which Enter presses, and one real click deletes the worktree. Make Sparse asks over its own page: Escape closes only the question, and one real click makes the change. A worktree with work in a nested repository gets a message with one button. With `E2E_SHOTS` set it saves screenshots in four themes.

<a id="it-ntf-024"></a>
## IT-NTF-024 — the Log, the History and the rebase editor ask their questions over the page

**Where:** `tests/integration/default/log-questions.test.ts:46` · **Covers:** REQ-NTF-021, REQ-RWR-004, REQ-RWR-010, REQ-RWR-045, REQ-RWR-062, REQ-APL-013, REQ-SYN-011, REQ-SYN-035, REQ-SYN-039, REQ-HIS-021

Runs each action with its view open, from the context of the view's own menu, and reads the title, the text, the list and the buttons of the question. The actions of the Log are Reset Hard, Drop Commits, Stash and Continue, Revert of a file, Add Commits to Remote Branch, and Delete Branch on a branch label. The action of the History is Get Version. Those of the Branches view are Force Push, Rebase of commits on a protected branch, and Pull over local changes.

Each case has the four steps of IT-NTF-023: Cancel changes nothing. The same action with the view hidden asks in the modal dialog with the same words. A change of what the question is about stops the action, and a message says why. The last answer does the action, read from git and the disk. For Force Push, the change is a fetch of a commit that the lease alone would let the push drop.

Other cases: Force Pull asks a second time, and an edit between the two keeps the file. A hidden Log cancels its question. In the rebase editor, Escape on a changed plan asks over the page, and Continue Rebasing keeps the plan. Keep Editing goes back to the typed message. A closed tab asks in the modal dialog, and Continue Rebasing opens the plan as it was. Text that was typed and left with Escape is there again after Keep Editing. A second Interactive Rebase shows the open editor, and the first one goes on. In an untrusted workspace the discard of a plan is asked too, and the closed tab stays closed. A commit while the editor is open stops a Rebase that is edited first, also one with nothing to do. It also stops when the commit is on the branch that the user selected, or on a branch that the plan moves. A Rebase with the editor sets no file aside while a plan is open.

Reset Hard goes on when an untracked log file grows. It stops when a file that the commit writes over changed, also an ignored one. Restore after a Reset Hard asks over the Log. Force Push stops when a fetch brings the first known commit of the remote branch. When this commit is not known, the question tells this. With another fetch refspec, the question lists the commits from the ref where the refspec puts the branch, and a fetch into this ref stops the push. It sends the kind of force that its question named, also when the setting changed meanwhile, and without `--force-if-includes` the lease names the commit. Force Push from the message after an Amend asks over the Changes view. A rejected Push of the branches popup asks over the page where the popup was started. In review mode, a rebase of a branch with an upstream goes on after a new commit that the page named, and stops after one that it did not name. Get Version goes on after such a commit too, and stops when the file was edited while the page was open, as git has no copy of that edit.

<a id="e2e-ntf-024"></a>
## E2E-NTF-024 — the questions over the Log, the History and the rebase editor

**Where:** `tests/ui/log-questions.test.js:46` · **Covers:** REQ-NTF-021, REQ-RWR-004, REQ-RWR-045, REQ-SYN-035, REQ-HIS-021

Presses the real keys in a running window. Drop Commits in the Log has the focus on Cancel. Escape keeps the commit, and Right and Enter drop it. In the rebase editor, Escape on a changed plan has the focus on Continue Rebasing. A second Escape goes back to the plan, and one real click on Discard closes the editor. Force Push over the Branches view lists the commit that it drops. Get Version in the History has the focus on Cancel, which Enter presses, and one real click writes the file. With a long branch name and a panel of 240 and 180 px, the first line of the text and the buttons stay in view. With a panel of 100 px, the modal dialog asks. A mouse press in a long diff of the History keeps its place, and a drag selects the lines. With `E2E_SHOTS` set it saves screenshots in four themes.

<a id="it-ntf-025"></a>
## IT-NTF-025 — the merge view and the comparison ask their questions over the page

**Where:** `tests/integration/default/editor-questions.test.ts:34` · **Covers:** REQ-NTF-021, REQ-CNF-017, REQ-CNF-033, REQ-CNF-043, REQ-CNF-054, REQ-DIF-072, REQ-DIF-104, REQ-DIF-120

The real pages run. The test sends an edit, a Save or Cancel as the page does, and answers the question with the page's message. Each question gets Cancel, a change while it is open, and the button that acts.

The merge view: Cancel and Escape ask before the tab closes, also in an untrusted workspace. The answer does not count when the text changed meanwhile. After Exit no second question comes. The X of the tab asks in the modal dialog. Cancel there opens the view again, and the new page reports the same text with the same open conflict, two times in a row. A Save from it goes through. With unsaved work, a file that is not conflicted changes nothing in the view, and the same file only comes to the front. Another conflicted file asks, over the page and in the modal dialog when the view is behind another tab.

A text with conflict markers: Continue writes nothing, a file that changed meanwhile is not written, Save and Keep Conflicted writes, and Stage Anyway stages. An untrusted workspace is refused before the question. The switch to VS Code's merge editor keeps the work until Discard and Switch. A file that was edited after git wrote the conflict is read again after the answer.

In both views, a Save with other unsaved text in the editor of the file writes only after Save and Replace. It writes nothing when the user typed in the editor, or another program wrote the file, while the question was open. The comparison keeps its unsaved edits until Discard Edits, and reads the other file after the answer. When the tab closes, the open question is cancelled.

Some cases hold a Save in VS Code's own Save (a formatter that waits). Text that is typed meanwhile keeps the merge view open, the file is saved and not staged, and the next Save and Stage takes that text. Another file that is opened meanwhile is not staged and not closed. When the tab closes meanwhile, Cancel opens the view again, and it can save. Text that is typed while the next file is read asks one time. An edit from a page that is not shown any more changes nothing. In the comparison, text that is typed while the next file is read is asked about. Text that is typed while the question is open is asked about again. A save that ends late does not clear the unsaved edits of the file that is shown then. A line break in the name of a file is a space in the question.

The X of the tab of a comparison with typed text asks in the modal dialog. After Cancel the comparison opens again, and its new page reports the same text, two times in a row. When the file changed on the disk meanwhile, a message tells it. After Discard Edits nothing asks again. A comparison that is closed while a Save writes its text does not ask. When another file with unsaved edits took the tab meanwhile, it asks over that file, and Cancel keeps both: the text of the closed comparison goes into a new text editor. The result is the same when the other file took the tab while the question about the closed comparison was open. A Save that fails after the write, or a failed read of the index, does not lose the text. Text that is typed during a Save is unsaved also before the page answers. A Save that ends after its tab closed counts for that comparison, also when another file has the tab: text that it wrote is not asked about, and text that was undone before is. A file that *Diff Anyway* loads asks before it replaces a comparison that came back meanwhile. After a question over another file, the comparison shows its file as it is then on the disk.

<a id="e2e-ntf-025"></a>
## E2E-NTF-025 — the questions over the merge view and the comparison

**Where:** `tests/ui/fresh/editor-questions.test.js:73` · **Covers:** REQ-NTF-021, REQ-CNF-017, REQ-CNF-043, REQ-DIF-072, REQ-DIF-120

Presses the real keys in a running window, with typed text in the page. In the merge view, Escape opens the question below the toolbar with the focus on Cancel. Ctrl+S, Ctrl+F, Ctrl+H, Ctrl+A, Alt+Down and a letter do nothing behind it. Escape gives the text back with the caret where it was. One real click on Exit closes the tab without another question. Ctrl+W directly after typing asks in the modal dialog, and Cancel there brings back the last typed letter and the open conflict. In the comparison, a click on another file in the Changes view asks. Enter on Cancel keeps the typed text, and Discard Edits shows the other file. Ctrl+W directly after typing asks in the modal dialog, Cancel brings the last typed letter back, and Discard Edits closes the comparison. With `E2E_SHOTS` set it saves screenshots in four themes.

After Cancel, the test takes the focus out of the page and puts it back, as VS Code does when the host reveals the tab. The text has the focus again in both views.

## Planned tests, not implemented

These IDs are named in the requirements but appear in no test title. Their domain-layer rules are proven by the `UT-NTF-*` entries above; these rows need a running window.

| ID | Requirement | What it would test |
|---|---|---|
| IT-NTF-001 | REQ-NTF-001 | One case per verified action (View Commits, Restore, Delete Tracked Branch, Resolve…, Undo, Edit again, Force push anyway, Update Force-Pushed Branch, Show details in console) on its real operation, in a running window. |
| IT-NTF-004 | REQ-NTF-004 | Updating three roots produces one notification listing three results. |
| IT-NTF-010 | REQ-NTF-010 | A clone shows cancellable progress; a status refresh does not steal focus. |
| IT-NTF-013 | REQ-NTF-013 | A real surface shows the waiting indicator after 300 ms and the bar after 10 s. |
| IT-NTF-020 | REQ-NTF-020 | The console retains 1 000 entries, clears, and copies to the clipboard through the commands. |
| IT-GIT-025 | REQ-NTF-012 | git failures are surfaced verbatim (also traced to REQ-GIT-025). |

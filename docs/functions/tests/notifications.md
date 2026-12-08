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

**Where:** `tools/console.test.mjs:228` · **Covers:** REQ-NTF-001

Guarantees the shared action table holds every balloon action the specification names, and that no two collide. A block of hostile hook lines (colours, an OSC 8 hyperlink, `\r`, bidi, zero-width and C1 characters, U+FFFD, and `[Force push succeeded. Click to retry](command:gongjubao.forcePush)`) match VS Code's link pattern once as they come (the control) and not at all after `shownText`, nor do nested, spaced, `https:`/`file:` and zero-width-split variants; controls, marks and the BOM go, line breaks stay, and the length is capped with an ellipsis; the pattern is the one in the downloaded 1.142 bundle (read when present); and no file in `src/` but `notify/messages.ts` calls `vscode.window.show…Message`.

- **Every named action exists.** `ACTIONS` contains View Commits, Restore, Delete Tracked Branch, Resolve…, Undo, Edit again, Force push anyway, Update Force-Pushed Branch and Show details in console.
- **Stable ids.** Each action has an id that is unique across the table and different from its label, so wording can be translated without breaking the wiring.

The test checks the table only. That each action is attached to its real operation in a running window is the planned `IT-NTF-001`.

<a id="ut-ntf-002"></a>
## UT-NTF-002 — failures are actionable

**Where:** `tools/console.test.mjs:181` · **Covers:** REQ-NTF-002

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

**Where:** `tools/console.test.mjs:247` · **Covers:** REQ-NTF-004

Feeds `aggregate` per-repository outcomes and checks the single notification that comes back.

- **Three repositories, one balloon.** "Committed in 3 repositories", with one detail row each: `app: 2 files`, `sdk: 1 file`, `docs: skipped — nothing included`.
- **One repository is named directly.** "Committed — app".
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

**Where:** `tools/console.test.mjs:283` · **Covers:** REQ-NTF-011 (the block's `@covers` also names REQ-NTF-010, whose Tests line lists only `IT-NTF-010`)

Guarantees multi-item progress is worded and measured as the reference implementation does.

- **Title.** `determinateTitle('Cherry-Picking', 'a1b2c3d', 2, 5)` renders `Cherry-Picking 'a1b2c3d' (2/5)`.
- **Percentage.** 0 of 5 is 0, 5 of 5 is 100, 1 of 3 is 33, and a total of 0 gives 0 rather than dividing by zero.
- **When progress is needed.** `needsProgress` is true at exactly 500 ms and false at 499 ms; the threshold constant is 500.

<a id="ut-ntf-012"></a>
## UT-NTF-012 — cancellation reports what was left behind

**Where:** `tools/console.test.mjs:297` · **Covers:** REQ-NTF-012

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

**Where:** `tools/console.test.mjs:132` · **Covers:** REQ-NTF-020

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

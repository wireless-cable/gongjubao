# Commit, staging and rollback — tests

Back to [the reference](../REFERENCE.md#commit-staging-and-rollback).

<a id="ut-cmt-010"></a>
## UT-CMT-010 — grouping is by path, never by repository

**Where:** `tools/changes.test.mjs:49` · **Covers:** REQ-CMT-010

Builds the tree from the mockup set: a host repository, a repository nested inside it, and a sibling. Every repository's files land in one tree, in path order. A nested repository's file sits at its real path (`app/vendor/sdk/client.ts`) while its entry still records the repository it belongs to, and every directory node exists because some file has that path segment, never because a repository does. Node ids are stable across two builds and unique, so expansion state survives a refresh.

<a id="ut-cmt-011"></a>
## UT-CMT-011 — every status git can report, including the ones nothing had asked for

**Where:** `tools/corner-cases.test.mjs:30` · **Covers:** REQ-CMT-011

Feeds `toChangeStatus` pairs of (index status, working-tree status) as `git status --porcelain=v2` reports them and checks the badge category each pair maps to. A staged delete is `deleted` while a file only missing from disk is `missing`, so the two never read the same. Copy, rename and add stay distinct. An ignored file is `ignored`. A conflicted file wins over any other status from either side, so it cannot be drawn as an ordinary edit. Untracked beats ignored. An unrecognised pair, such as a type change, still falls back to `modified` rather than to no badge.

<a id="ut-cmt-012"></a>
## UT-CMT-012 — inclusion checkboxes (comment reference only)

**Where:** `tools/changes.test.mjs:2` (file header) and `tools/changes.test.mjs:191` (`@covers REQ-CMT-012, REQ-CMT-024`) · **Covers:** REQ-CMT-012

No test block carries this ID in its title. It is named in the header comment of `tools/changes.test.mjs` and the `@covers` tag above the describe titled `UT-CMT-024 — two checkbox states, and an empty box where a third would be` (see [UT-CMT-024](#ut-cmt-024)). That describe checks the maths of group checkboxes: a group is checked only when every row under it is, otherwise empty; a node with nothing included is unchecked; no node ever reports anything but `checked` or `unchecked`; a group's state is derived from its rows, never stored. REQ-CMT-012 itself (tri-state checkbox) was withdrawn on 2026-09-06 and replaced by REQ-CMT-024, so this ID is kept only for the surviving checkbox behaviour.

<a id="ut-cmt-013"></a>
## UT-CMT-013 — unversioned and ignored sections

**Where:** `tools/changes.test.mjs:119` and `tools/changes.test.mjs:256` (the second block is titled `UT-CMT-013 / UT-CMT-020 — the index is the model`) · **Covers:** REQ-CMT-013

Two blocks. The first (shared with UT-CMT-014) feeds a tracked, an untracked and an ignored file to `buildTree`: the untracked file gets its own section, labelled `Unversioned Files (1)`, after Unstaged; a section with no rows is omitted. The second checks `stagesImplicitly`: modified and added files are staged by an inclusion, untracked and ignored files never are, so nothing untracked is committed unless it is ticked on purpose.

<a id="ut-cmt-014"></a>
## UT-CMT-014 — unversioned and ignored sections

**Where:** `tools/changes.test.mjs:119` · **Covers:** REQ-CMT-014

Same describe as UT-CMT-013. Ignored files are left out of the tree by default; with `showIgnored` the tree gains a trailing section labelled `Ignored Files (1)`, after Unversioned Files.

<a id="ut-cmt-020"></a>
## UT-CMT-020 — the index is the model

**Where:** `tools/staging.test.mjs:136` and `tools/changes.test.mjs:256` (titled `UT-CMT-013 / UT-CMT-020 — the index is the model`) · **Covers:** REQ-CMT-020

Checks that what the view shows is read from git and from nothing else. From `git status --porcelain=v2` records (staging.test.mjs): `MM` becomes two rows, staged and unstaged; a staged-only change is in Staged alone and an unstaged-only change in Unstaged alone; a staged delete is `deleted` while a file only gone from disk is `missing`; untracked and ignored files get their own sides and are never in Staged; a conflicted file is conflicted on both sides. From the tree side (changes.test.mjs): the checked set comes from `Inclusion.fromIndex` of the entries rather than a remembered list, a change made in a terminal shows as checked on the next refresh, an `MM` file appears in both sections, and the sections are ordered Staged, Unstaged, Unversioned.

<a id="ut-cmt-021"></a>
## UT-CMT-021 — staging and unstaging

**Where:** `tools/staging.test.mjs:28` · **Covers:** REQ-CMT-021
 Before the first commit (oldgit), `rm --cached` takes a pathspec file only from git 2.26: at 2.25, 20 000 paths are inline `rm --cached -r --` batches while `add` and `restore --staged` take the file (the control), and at 2.26 `rm` takes it too.
Checks the git argument lists, not the menu. Stage is `git add -- <path>` and Unstage is `git restore --staged -- <path>`; before the first commit, where there is no HEAD to restore from, Unstage is `git rm --cached -r`. Stage All is `add --all` and Stage All Tracked is `add --update`, the whole difference between them being untracked files. A nested repository is added as `:(exclude)<path>` so Stage All never stages it as a gitlink. A very long path list goes through `--pathspec-from-file` on a modern git, and on an old one is split into batches that still contain every path. The action ids and titles (`Git.Stage.Add`, `Stage All`, `Stage All Tracked`) are the verified reference ones. Which rows the menu offers Stage on is IT-CMT-021.

<a id="ut-cmt-022"></a>
## UT-CMT-022 — the three-way staged comparison

**Where:** `tools/staging.test.mjs:87` · **Covers:** REQ-CMT-022

Checks the static definition of the six comparisons: all six exist with their reference titles (Compare HEAD, Staged and Local Version; Show Staged Version; Show Local Version; Compare with Staged Version; Compare with HEAD Version; Compare with Local Version), the two checked action ids match the reference implementation's, the staged side is read from the index entry (`:0:<path>`) and HEAD from `HEAD:<path>` while the local side is read from disk (null revision), and each comparison names which two sides it shows. It also reads the menus in `package.json`: the three-way entry stands once in a row's menu, excludes conflicted rows (`viewItem != file.conflicted`; it stood twice on them before), and a conflicted row carries **Open in Merge View** instead.

<a id="ut-cmt-024"></a>
## UT-CMT-024 — two checkbox states, and an empty box where a third would be

**Where:** `tools/changes.test.mjs:192` · **Covers:** REQ-CMT-024

Checks the checkbox maths on the mockup tree. A group is checked when every row under it is in the index and empty when any one is not, or when none is. No node ever reports anything but `checked` or `unchecked`, because the platform can draw no third state. A group's state is derived from its rows each time it is asked, never stored, so the two cannot disagree. A file reports its own state directly. A click's assumption: assuming every row under a group included draws the group and each row checked while the original stays unchecked, and assuming them excluded again draws each row unchecked. The describe also carries the `@covers REQ-CMT-012` tag that [UT-CMT-012](#ut-cmt-012) refers to.

<a id="ut-cmt-026"></a>
## UT-CMT-026 — the staging entries name the effect

**Where:** `tools/manifest.test.mjs:586` · **Covers:** REQ-CMT-026

Reads `package.nls.json` and the manifest. The titles of `gongjubao.stage` and `gongjubao.unstage` must be exactly `Stage` and `Unstage`, and no contributed command title may be the bare strings `Add to Index` or `Remove from Index`. The point is one vocabulary: the sections are called Staged and Unstaged, so the entries that move files between them use the same words.

<a id="ut-cmt-030"></a>
## UT-CMT-030 — hunk-level inclusion

**Where:** `tools/patch.test.mjs:93` · **Covers:** REQ-CMT-030 (also traced from REQ-TST-013)

Parses a three-hunk diff and builds patches from hunk selections. Selecting hunk 0 emits only that hunk's changes. Hunk headers are kept as git wrote them when nothing is dropped. When two hunks are selected, a later hunk's new-side start is shifted by what earlier hunks changed. No selected hunk gives no patch, and the whole-file selection contains all three hunks. This is the patch construction that `git apply --cached` later receives.

<a id="ut-cmt-031"></a>
## UT-CMT-031 — line-level inclusion

**Where:** `tools/patch.test.mjs:124` · **Covers:** REQ-CMT-031

Works on a hunk with one removal and five additions. Only added and removed lines are selectable. An unselected addition is dropped entirely; an unselected removal becomes a context line because that line stays in the file. Hunk counts are recomputed from what survives (for example `@@ -1,3 +1,5 @@` for two selected additions). A selection that leaves only context produces no hunk. Context lines stay in place around the selection, asserted as a full list, because git locates a hunk by its context. A further block (patchsafe d5, d6, d7): with two changes in one git hunk, a forward patch for the first keeps the second's old line as context, and a reverse patch (unstage, roll back) keeps its new line, with exact new-side numbers (`@@ -1,6 +1,6 @@`); `changesFromRanges` takes the change the caret is on, where `hunksFromRanges` takes the whole hunk (the control); and a line chosen after a last line without a newline brings that line and its own replacement (the `-last` / `+last` pair) with it, and nothing else: with `b c` become `B C`, choosing `C` takes `-c` and `+C` and leaves `b` as context (the review's fixture); choosing the removed line alone leaves it to the selection (the control). Rewritten for the pair rule (patchsafe, second review): in `-b +ADD1…+ADD5` a chosen `ADD1` takes `-b` and drops the rest, `ADD2` alone (no partner) throws `PartialSelectionRefused`, and in `-b -c +B +C` choosing `B` writes `-b +B` in place with `c` as context (forward) or `C` as context (reverse). The no-newline case: an unpaired line after `-last`/`+last` is refused, the whole change is taken as it is, and with `a b c` → `a B C` (no final newline) `C` alone and `B` alone each keep the marker only on the line that still ends its side. The patchstale block: `indexBlobOf` reads both blob ids from a full `index` line and gives nothing without one; `stagedBlobOf` reads the stage-0 blob from `ls-files -s` and nothing for a conflicted path; `selectedSpans` names line 5 and one removed line after line 4 for the widget on line 5 of a hunk holding two changes, and lines 2 and 5 with two removed lines for the whole hunk. `sameIndexEntry` takes all zeros against the empty blob of the same hash format (sha1 or sha256) as the same entry, and nothing else.

<a id="it-cmt-012"></a>
## IT-CMT-012 — a folder checkbox applies to every file under it

**Where:** `tests/integration/default/staging.test.ts:80` · **Covers:** REQ-CMT-012, REQ-CMT-024

Real VS Code. Three committed files under `fold/` (one in `fold/deep/`) are changed. The `fold` row under Unstaged, as the tree gives it, is passed to the checkbox handler as checked: git then reports all three staged, and each file's row is under Staged and checked. The `fold` row under Staged is then passed as unchecked: git reports all three unstaged, `fold` is gone from Staged, and each file's row is under Unstaged and unchecked. Two more cases click the same `fold` row as checked when git changes nothing: once with `.git/index.lock` held, so `git add` is refused, and once with review mode answered *Cancel* (the control: the review page was asked). In both, git still reports the three files unstaged and every file row is drawn under Unstaged with an empty box. Before the fix's `finally` refresh, the boxes kept showing the click.

<a id="e2e-cmt-012"></a>
## E2E-CMT-012 — a folder's + and −

**Where:** `tests/ui/folder-checkbox.test.js:121` · **Covers:** REQ-CMT-012, REQ-CMT-024, REQ-CMT-096

A real window; the folder row's own checkbox was clicked in the Changes view (the page's box; its rows read inside the page). Since there is no box: each click is the row's own inline button, − on a row under Staged and + elsewhere (`toggleStaged`), the + and − that took the box's place and kept its drawing as asked, and a row's state is read from its `aria-checked`. Around the timed clicks a MutationObserver in the page records every redraw from before the click, and the case fails when the box, once drawn as asked, is drawn as before again until the row moves: the page showed ✓ → empty → ✓ → moved on Unstage, because a rescan's scanning event rebuilt the boxes from the index not yet reread (failed with that trace, passes after the fix). After each click the answer is read from git and from every file row's checkbox as drawn, with the folders under it opened first. Cases: `fold/` (three changed files, one nested; drawn expanded, as every folder of 100 changes or fewer opens since REQ-CMT-080) checked under Unstaged stages all three; unchecked under Staged ( and the time the folder row and its file rows disagree is logged) unstages all three; a half-staged `fold/` checked under Unstaged stages the rest; two clicks 100 ms apart end with all or none staged and the rows drawn as git says; a compacted chain `comp/inner/leaf` and an untracked `fresh/` are added and taken out again; a folder of 150 untracked files in three subfolders is added and taken out again; each of these three removes its folder afterwards, so the next case's rows are in the drawn part of the expanded tree. A last case makes git slow, as in a large repository: a clean filter that sleeps 0.5 s per file, on an opened untracked folder of three files. The drawn rows are sampled from the click on, and the file rows must not disagree with their folder for 300 ms or more. On the code before the fix they did for 1 577 ms (VS Code 1.143): the folder showed checked and its files empty until git had finished. The unchecking case is held to the same 300 ms, and a sample that finds the folder already gone fails rather than counting as 0. A never-opened folder (101 untracked files, so it starts folded under REQ-CMT-080; the filter on three of them) is clicked and opened while git is held: there the filter waits while a hold file in `.git` exists, which the case removes only after it has read the rows (flk1123: a 1.5 s sleep ended before the rows were read on a busy machine). While git is still working (the control: git still reports the files untracked), the folder is under Staged and no longer under Unversioned, and its rows drawn are checked. The slow cases append to `.git/info/attributes` and restore it, and unset the filter, afterwards. A second describe sets review mode `all`: the untracked `rev/` folder is clicked and the review page opens (what the tree draws while it is open is logged: the folder and its files checked, git untouched); *Cancel* (Escape) leaves git untouched and every box, the folder's included, empty again; clicking again and *Continue* (Ctrl+Enter) stages all three, drawn checked under Staged. On the code before the fix, *Cancel* left the folder's box checked over three empty file boxes, and the next click then asked for nothing, so no page opened.

```mermaid
flowchart LR
  A["Click the folder's + or −"] --> B["git add or restore --staged, every file"]
  B --> C["Rows move to the other section"]
  C --> D["git and the drawn rows agree"]
```

<a id="it-cmt-032"></a>
## IT-CMT-032 — a refused partial commit leaves the working tree as it was

**Where:** `tests/integration/default/partial-commit-fault.test.ts:21` · **Covers:** REQ-CMT-032

Fault injection through the real commit. One of two changes in a file is staged through the index (`git apply --cached` of the first hunk only); the unstaged line ends in a carriage return, so the comparison is of bytes. The control commits the same state with no hook and finds exactly the staged half in `HEAD`. Then a `pre-commit` hook that exits 1 is installed and **Commit** is run: `HEAD` does not move, the file is byte-identical to before, and `git diff --cached` still shows exactly the staged half. The requirement holds by construction — partial staging writes only the index and committing writes nothing else — and replaces UT-CMT-032, which tested a plan (`commitAtomically`) no command reached; both were deleted on 2026-10-09.

<a id="ut-cmt-040"></a>
## UT-CMT-040 — message history

**Where:** `tools/commit-message.test.mjs:315` · **Covers:** REQ-CMT-040

Checks the history helpers. The query is `git log --max-count=N -z --format=%H%x00%s%x00%B`. The values are read by their place into hash, subject and full body, a commit without an object ID or a body is left out, a body with blank lines inside it stays intact, an empty trailing record is ignored, and `dedupe` drops repeated messages while keeping the most recent. For the message box, `rememberTyped` keeps typed messages newest first, each once (trimmed), ignores blank text and keeps at most `TYPED_LIMIT`; `stepTyped` moves Up to older and Down to newer, stopping at the oldest and at the draft (index -1). The quick pick itself is driven by [IT-CMT-040](#it-cmt-040). A message with 200 000 empty lines in it is read one time.

<a id="ut-cmt-041"></a>
## UT-CMT-041 — commit.template

**Where:** `tools/commit-message.test.mjs:25` · **Covers:** REQ-CMT-041

Takes a template with `#` guidance lines and checks `stripComments`: comment lines are removed, trailing blank lines are collapsed, a different comment character (`;`) is honoured when passed in, a `#` in the middle of a line (an issue reference) is kept, and a message made only of comments strips to nothing once trimmed, which is what the commit's empty-message guard sees (the helper `isEffectivelyEmpty` that said so was deleted: `committableMessage` already strips comments, so the guard needs only `stripComments(...).trim()`). The same file also asserts that commits ask git for `--cleanup=strip` (describe `REQ-CMT-041 — git must be told to strip, as well`, line 270), because git's default cleanup for `--file` does not strip comments. A second case checks `TEMPLATE_QUERY` asks git for the scope, `parseScopedValue` reads `scope\tfile:origin\tvalue`, and `templateSource` honours a `global`/`system` value as the user's (relative to the working tree) while a `local`, `worktree`, `command` or other scope must name a relative path that stays inside the repository — `../outside.txt`, an absolute path, `docs/../../x`, `.git/config` and a Windows drive path are refused. A third case (REQ-CI-003) checks `templateQueryFailure`: exit 1 is `unset`, and exit 129 or an `unknown option` on stderr — a git before 2.26, which has no `--show-scope` — is `unsupported`, the case the editor reports on its output channel with the stated reason (`TEMPLATE_UNSUPPORTED` names 2.26).
<a id="it-cmt-041"></a>
## IT-CMT-041 — commit.template git is asked with `--type=path`, so it expands `~/`; an absolute path of the user is read as it is, and a relative one is a file of the repository whoever set it.

**Where:** `tests/integration/default/commit-template.test.ts:17` · **Covers:** REQ-CMT-041

In a real host, with `commit.template` set in the repository's own config. It first empties the message box through the message view, since a draft wins over the template and the file before it (IT-CMT-050) leaves one behind when its debounced save beats `reset`'s revert (gate 080f69bb). Four values that leave the working tree — `../outside-s22.txt`, its absolute path, a symlink in the tree pointing at it, and `docs/../../outside-s22.txt` — must each seed an empty message (on the old code the first of them seeded the message with that file's text, where the case stops). Then `.gitmessage` inside the repository must pre-fill a new message with its subject and keep the `#` guidance line for the user. With the user's scope, a `~/` template does not come from a tracked folder `~`, and a relative one that is a link out of the repository is refused (red before: the linked file's text was the message).

<a id="ut-cmt-042"></a>
## UT-CMT-042 — subject and body guidance

**Where:** `tools/commit-message.test.mjs:176` · **Covers:** REQ-CMT-042

Checks `adviseMessage`: a subject over the limit is flagged, a configured limit is honoured, a body that follows the subject with no blank line is flagged, comment lines are ignored when measuring, and the subject a commit will carry is reported. The advice is data only; nothing in this test or in the function can block a commit.

<a id="ut-cmt-044"></a>
## UT-CMT-044 — sign-off

**Where:** `tools/commit-message.test.mjs:93` · **Covers:** REQ-CMT-044

Checks the sign-off helpers: ticking the box (`toggledSignOff`) never touches the text, also on an empty message; unticking takes out a typed trailer and nothing else; four toggles leave the text as it was. `withoutSignOffs` (3A) takes every `Signed-off-by` trailer out of git's trailer block, under any name and in any case, and leaves a message without one exactly as it is. Fifteen messages whose `git interpret-trailers --parse --no-divider` output was captured with git 2.56.0 and stands beside each case; only the Signed-off-by lines git lists go. A Signed-off-by line inside a paragraph, in an indented example, in a fenced block, in a paragraph with text after it, in the title, or in a last paragraph where trailers are under a quarter stays; a chain, a block after a separate Co-authored-by paragraph, a continuation line (goes with its trailer), a quarter of trailers with git's own prefix, a `---` line inside the block or below it (red on df79eea8), odd case and spacing of the key and CRLF lines are handled as git parses them. The S1 case was red on b97f721b (it removed the paragraph's line). An existing trailer is recognised and removed. It failed first (the two functions did not exist). A neighbouring describe (line 248) checks that the identity comes from `git var GIT_AUTHOR_IDENT` and parses names with spaces and punctuation. A name with 200 000 spaces in it is read one time.

<a id="ut-cmt-045"></a>
## UT-CMT-045 — amend mode

**Where:** `tools/commit-message.test.mjs:204` · **Covers:** REQ-CMT-045

Walks the acceptance criterion literally: type text, enable amend (the editor shows HEAD's message), disable amend, and the typed text comes back. An edit made while amending is kept instead of reverting to HEAD's text. The only change amend makes to the commit arguments is a trailing `--amend`.

```mermaid
flowchart LR
  A["Typed text: Work in progress"] --> B["enableAmend with HEAD subject"]
  B --> C["Editor shows HEAD subject"]
  C --> D["disableAmend"]
  D --> E["Typed text restored"]
```

<a id="ut-cmt-046"></a>
## UT-CMT-046 — amending a published commit warns

**Where:** `tools/commit-message.test.mjs:229` · **Covers:** REQ-CMT-046

Checks `amendWarning`: no warning for an unpushed commit on an ordinary branch; a protected branch is named and the warning mentions the force push; a pushed commit names its upstream; both reasons appear together when both apply. Also checks the protected-branch glob matcher (`main`, `release/*` matches `release/2026.1` but not `release/2026/hotfix` or `feature/main`) and that the pushed probe is `git merge-base --is-ancestor HEAD @{upstream}`. A branch name of 200 `a` and a protected pattern with 15 stars are compared one time, and a star stays in its segment.

<a id="ut-cmt-047"></a>
## UT-CMT-047 — signing status

**Where:** `tools/commit-message.test.mjs:279` · **Covers:** REQ-CMT-047

Checks `signingStatus`: `gpg.format=ssh` with `commit.gpgsign=true` reports signing on, names SSH and the key; GPG reads `Commits are signed with GPG key: ABC123`; no format defaults to openpgp; signing off reports it is not configured and points at `commit.gpgsign`, signing on points at `user.signingkey`; and only git's own three keys are read, never a shadow extension setting.

<a id="ut-cmt-051"></a>
## UT-CMT-051 — empty commit and empty message

**Where:** `tools/commit-guards.test.mjs:63` · **Covers:** REQ-CMT-051

First half of a describe shared with UT-CMT-052. With nothing included the guard blocks and sends focus to the changes tree; with Commit Empty requested it says nothing. When both the message and the changes are missing, the message problem is reported first, since the message is what the user is looking at.

<a id="ut-cmt-052"></a>
## UT-CMT-052 — empty commit and empty message

**Where:** `tools/commit-guards.test.mjs:63` · **Covers:** REQ-CMT-052

Second half of the describe shared with UT-CMT-051. An empty message, and one that is only spaces, newlines and tabs, blocks the commit and sends focus to the message editor; a real subject passes. The ordering rule (message problem before empty-commit problem) is asserted in the same block.

<a id="ut-cmt-053"></a>
## UT-CMT-053 — detached HEAD and in-progress warnings

**Where:** `tools/commit-guards.test.mjs:86`, `tools/commit-guards.test.mjs:254` · **Covers:** REQ-CMT-053 (the second block also REQ-CMT-054…056)

The repository-state guard. Detached HEAD gives a confirmation that says HEAD is detached and that commits made there are easily lost. A merge, rebase or similar in progress is named in the text. The guard says it is suppressed by `warnAboutDetachedHead`, and returns nothing on an ordinary branch.

The second block is an invariant over every confirm guard (repository state, CRLF, large file, file name): each lists **Cancel first**, has at least one way to proceed, and does not list Cancel again. The commit adapter shows only the choices after the first, because the modal draws its own Cancel, and reads a dismissed dialog as the first choice. A guard that put Cancel anywhere else would commit when the user pressed it, which is what the CRLF guard did until 2026-10-08.

<a id="ut-cmt-054"></a>
## UT-CMT-054 — CRLF warning

**Where:** `tools/commit-guards.test.mjs:115` · **Covers:** REQ-CMT-054

Checks when staged content counts as introducing CRLF: CRLF content with `core.autocrlf` of `input` or `true`, or with an `.gitattributes` LF attribute, does; CRLF with `autocrlf=false` or unset does not (`wantsLf`); LF content never does (the `crlfOffenders` cases below). The guard's choices are Cancel, Fix and Commit, Commit As Is, in that order (Cancel first, see UT-CMT-053), it is suppressed by `warnAboutCrlf`, and it names three files then "and 2 more". `toLf` turns CRLF into LF and leaves a lone CR alone. the adapter's `crlfOffenders`, against a fake git, reads 1 000 staged files in four runs (`ls-files`, `cat-file`, `config`, `check-attr`) where it ran two per file; it finds CRLF across every chunk boundary of `cat-file --batch` (1, 3, 7 and 4 096 bytes), in a binary file and a path with a newline, and not in a lone CR, an unstaged file, a conflict stage, a submodule or a missing object; and it runs nothing more than it needs.

<a id="ut-cmt-055"></a>
## UT-CMT-055 — large file warning

**Where:** `tools/commit-guards.test.mjs:279` · **Covers:** REQ-CMT-055

Files over the configured megabyte limit are found and files under it are not; a `null` limit disables the check. The warning names each file with its size (`big.bin (60.0 MB)`). `formatBytes` is readable at each scale: bytes, KB, MB, GB.

<a id="ut-cmt-056"></a>
## UT-CMT-056 — problematic filenames

**Where:** `tools/commit-guards.test.mjs:304` · **Covers:** REQ-CMT-056

Checks `problematicFilenames`: Windows reserved device names at any depth (`CON`, `nul`), forbidden characters (`< : ? | *`), a segment ending in a dot or space; but a plain space inside a name is allowed. A path differing only in case from a tracked path, or from another staged path, is flagged, while a file is not flagged against its own tracked self. The guard is suppressed by `warnAboutBadFileNames` and says how many it found.

<a id="ut-cmt-057"></a>
## UT-CMT-057 — hook output is never truncated

**Where:** `tools/commit-guards.test.mjs:436` · **Covers:** REQ-CMT-057

Runs `GitExecutor` against a fake child process that writes about 200 KB to stderr and a recognisable final line, then exits 1. The bounded `stderr` copy on the result loses the final line (measured against a real pre-commit hook on git 2.55), while the text collected from the `onStderr` stream holds all of it. That is why the commit code accumulates hook output from the stream. The end-to-end version with a real hook is IT-CMT-057, planned.

<a id="ut-cmt-058"></a>
## UT-CMT-058 — an untrusted workspace disables committing entirely

**Where:** `tools/commit-guards.test.mjs:32` · **Covers:** REQ-CMT-058

In an untrusted workspace the guard blocks the commit and its text says the workspace is not trusted and never suggests `--no-verify`. It is checked ahead of every other guard: an untrusted workspace with an empty message and nothing staged reports the trust problem. A trusted workspace gets no message from it.

<a id="it-cmt-060"></a>
## IT-CMT-060 — Rollback and Unstage on a staged rename and on a file in both sections

**Where:** `tests/integration/default/rollback-rows.test.ts` · **Covers:** REQ-CMT-060, REQ-CMT-023

Real VS Code against the scratch repository, every outcome read from outside: `git status --porcelain`, `git show:<path>` and the files on disk. `old.txt` is committed and `git mv`'d to `new.txt` beside a staged, unrelated `other.txt`. Rollback on the Staged `new.txt` row brings `old.txt` back with HEAD's content, removes `new.txt`, and leaves only `M other.txt`; on main the old path stayed a staged deletion missing from disk. Unstage on the same row leaves ` D old.txt`, `M other.txt` and `?? new.txt`, the file itself untouched; on main `old.txt` stayed staged as deleted. A file staged and then edited again shows once, under Staged (B), and its Rollback asks first (A): the question offers *Discard Unstaged Changes Only* then *Discard All Changes*; the first keeps the staged content in the index and on disk (`M both.txt`), the second leaves the file as HEAD has it, and dismissing it changes nothing. Rollback no longer resets the index and keeps the working tree: that is Unstage's. The review cases: an old path recreated on disk is named in the question before the rollback overwrites it; a copy (`status.renames=copies`) is rolled back without touching its source's own staged change; an edited rename (`RM`), now one – row, rolled back with *Discard Unstaged Changes Only* loses its edits and keeps the rename staged; and an added and edited file (`AM`) the same way keeps `added` staged and on disk.

<a id="ut-cmt-060"></a>
## UT-CMT-060 — rollback

**Where:** `tools/commit-guards.test.mjs:348` · **Covers:** REQ-CMT-060

First half of a describe shared with UT-CMT-061: how a rollback is planned. Modified and added files are reverted; untracked files are a separate delete list, since reverting and deleting are different acts. An added file is taken out of the index first, as it has no HEAD version to restore from. The `git clean` step is generated only when the delete option is taken, always with `--` and exact paths, never `-d` and never a bare clean of the repository. With rbrename: a staged rename's rollback restores the new and the old path in one `restore --staged --worktree`, an Unstaged row's rollback is `restore --worktree` alone, a Staged row of an MM file (`stagedOnly`) is `restore --staged` alone (with a rename's old path, and for an added file instead of `rm --cached`), with wording that says so, an old path on disk again is named and listed, and without a row's side (an editor's file) it is both, as before (the control).

<a id="ut-cmt-061"></a>
## UT-CMT-061 — rollback

**Where:** `tools/commit-guards.test.mjs:348` · **Covers:** REQ-CMT-061

Second half of the describe shared with UT-CMT-060: the confirmation. It states the file count (`2 files`, `1 file` in the singular), says it cannot be undone, and says how many untracked files will be left alone or deleted depending on the option. `affectedPaths` lists exactly what would be lost. `ROLLBACK_SUPPRESSIBLE` is `false`, so a later change cannot add a quiet "don't ask again" without failing this test. A selection holding only ignored files says that nothing in it can be rolled back.

<a id="ut-cmt-070"></a>
## UT-CMT-070 — one action, one message, as many commits as needed

**Where:** `tools/multi-commit.test.mjs:34` · **Covers:** REQ-CMT-070

`affectedRepositories` skips a repository with nothing included and keeps every repository that has something: with three repositories, two of which have files, exactly those two come back with their paths. If nothing is included anywhere the result is empty.

<a id="it-cmt-072"></a>
## IT-CMT-072 — a commit to several repositories is named as one, on its button too

**Where:** `tests/integration/multi-root/commit-label.test.ts:20` · **Covers:** REQ-CMT-071

Multi-root workspace. A change is staged in two of the three repositories and **Commit** is run with the confirmation captured: it asks with the text naming 2 repositories and a single button, **Commit to 2 Repositories**; declining leaves both repositories' `HEAD` where it was. With the Changes view open the same question asks over the view, with the names in its text. The button was "Commit" until `commitLabel` was wired. A second case stages a change in all three, continues on the first review page and cancels the second: one commit is made, and the message starts with *Committed in 1 of 3 repositories.* (red on e6370013: *Committed — <repository>*).

<a id="it-cmt-075"></a>
## IT-CMT-075 — Commit and Push shows its push, and Cancel stops it

**Where:** `tests/integration/default/push-held.test.ts:218` · **Covers:** REQ-CMT-075

. `scratch` workspace, `showPushDialogForCommitAndPush` off, and a pre-push hook that prints *pre-push: checking the branch* and then sleeps 30 s. Commit and Push runs with the progress notifications replaced: the push must have its own **Pushing main to origin** notification, the hook's line must reach it, and the test cancels it there. The commit must stay, the remote must not move, the row must say *could not push: the push was cancelled*, and all of it must end within 20 s. Red on bacf9ca6: the push ran inside the Commit notification, with no Cancel and no lines. A second case cancels once the remote moved, while a `post-receive` hook of the remote sleeps 20 s: the row must end with *— pushed*. Red on d48d644c: *could not push: the push was cancelled*, though the remote had the commit; red on 645dc60e: the row did not name the push. In one more case a pre-commit hook refuses the commit, and the one message must be *Could not commit in <repository>.* and the line of the hook. Then a pre-push hook refuses only the push, and the message must be *Committed — <repository> — <hash>  1 file — could not push: <line of the hook>*. Red on c8dc8284: the first message started with *Committed*. When the push throws, the message must still say *Committed* with the hash, and *could not push: the push broke* (red on e6370013: *Could not commit: the push broke.*).

A second block (`push-held.test.ts:125`, REQ-TW-032) cancels Commit itself during Commit and Push, the Commit notification replaced:
- A commit queued behind a command that moves HEAD and then runs on (a commit whose hooks sleep only with `HOLD` set, standing in for a Pull) is cancelled once HEAD moved: nothing is reported as committed, the message stays in the editor, no commit carries it, and nothing is pushed. Red on c3ea12aa: *Committed*, with the message cleared and a push attempted.
- A commit cancelled in its post-commit hook (`sleep 30`) once HEAD moved: the commit stays, no Pushing notification is opened, the remote does not move, the row says *not pushed: Commit was cancelled* and nothing says *could not push*, all within 20 s. Red on c3ea12aa: the commit was pushed.
- A pre-commit hook that ignores SIGINT and sleeps 40 s, cancelled once it started: nothing is committed, the run ends no sooner than 10 s and before 30 s, and a message says the hooks were killed and names `git stash list`. Red on c3ea12aa: the run ended after 1.3 s, with the hook left running.

<a id="ut-cmt-071"></a>
## UT-CMT-071 — say plainly that it is not atomic

**Where:** `tools/multi-commit.test.mjs:52` · **Covers:** REQ-CMT-071

The wording of the pre-commit notice. For two repositories it reads `Commits to 2 repositories — sdk and app. Not atomic.`; for one it reads `Commits to 1 repository — app.` without any "Not atomic"; with nothing to do it says nothing will be committed. The commit button label becomes `Commit to 2 Repositories` when several are involved and stays `Commit` for one.

<a id="ut-cmt-072"></a>
## UT-CMT-072 — deterministic order, innermost first

**Where:** `tools/multi-commit.test.mjs:75` · **Covers:** REQ-CMT-072

`commitOrder` puts a nested repository before its host, breaks ties by path, and returns the same order whatever order the repositories are given in. The isolated-failure half of REQ-CMT-072 needs real repositories (IT-CMT-073, planned).

<a id="ut-cmt-073"></a>
## UT-CMT-073 — one result, itemised

**Where:** `tools/multi-commit.test.mjs:91` · **Covers:** REQ-CMT-073

`summarise` builds one notification, `Committed in 2 repositories`, with one detail row per repository. A row shows the short hash and file count (`4f7a2b1  2 files`, `1 file` in the singular). A skipped repository is listed as `skipped — nothing included` and is not marked as failed. A failure puts only the first line of git's error in the row and turns the notification into a warning. A commit that succeeded but whose push failed is marked not ok and reads `could not push: <reason>` after its hash; the headline still says *Committed*. When git refused every commit, the headline is *Could not commit in app.* or *Could not commit in 2 repositories.*; when it refused some, *Committed in 2 of 3 repositories.*, with the refused rows first. A repository that a Cancel left out counts in the total, and its row says *not committed: cancelled*. Red on c8dc8284: *Committed — app*, then *app: Author identity unknown*.

<a id="ut-cmt-074"></a>
## UT-CMT-074 — amend resolves per repository, and refuses as a whole

**Where:** `tools/multi-commit.test.mjs:177` · **Covers:** REQ-CMT-074

`amendRefusal` returns nothing when no repository objects. When one objects (for example a protected branch) the whole action is refused and the text names that repository and the reason, and not the ones that were fine. When several object each is named with its reason, and the text explains that the repositories do not correspond to one action, which is why it is all or nothing.

<a id="ut-cmt-076"></a>
## UT-CMT-076 — no repository name on a changed row

**Where:** `tools/changes.test.mjs:454` · **Covers:** REQ-GIT-038 (superseded by REQ-CMT-102; another area's requirement, no REQ-CMT trace)

Once the repository badge on each row; now that it is gone. `from-status` exports no `repositoryBadge`, and in a tree built with the sections-first layout no file or folder row is labelled with a repository's name: only the root rows (`docs`, `app`, `sdk`, in the Repositories view's order) are. On main it fails: `repositoryBadge` is still exported.

<a id="it-cmt-021"></a>
## IT-CMT-021 — Stage and Unstage on file, folder and section rows

**Where:** `tests/integration/default/stage-rows.test.ts:15` · **Covers:** REQ-CMT-021

Real VS Code: 78 new files under a new `docs/` folder could not be staged from the Changes view. The command already gathered every file under a folder or section row, but the right-click menu offered Stage only on rows whose context value starts with `file`. Three cases. (1) The manifest: the `when` of `gongjubao.stage` and `gongjubao.unstage` in `view/item/context` is turned into a pattern and must offer Stage on file rows and on folder and section rows of Unstaged and Unversioned, offer Unstage on file rows and on folder and section rows of Staged, and offer neither where there is nothing to act on (Stage on Staged or Ignored, Unstage outside Staged). (2) Three new files under `generated/functions/` are written; Stage on the folder row in Unversioned makes `git status` show all three as `A `; the folder then appears in Staged and Unstage on that row returns all three to `??`. (3) Stage on the Unversioned section row stages a file at the top level and one in a subfolder. The test runs the command on the tree node, so it exercises the file collection but not the menu rendering; the manifest case covers the menu. A further case (audit F2): 2000 new files plus names with a newline, a space, quotes, a leading dash and `*`, staged from their rows, then all but one unstaged; git's index must hold exactly the chosen names, a decoy that `a*.txt` would match as a glob stays untracked, and only the one file stays staged. Past about 30 kB the paths go through `--pathspec-from-file=-` NUL-joined; without `--pathspec-file-nul` git staged none of the 2005 (measured on main), exit 0.

```mermaid
flowchart LR
  A["Write new files under a new folder"] --> B["Folder row appears under Unversioned"]
  B --> C["Stage on the folder row"]
  C --> D["git status: every file A"]
  D --> E["Folder row appears under Staged"]
  E --> F["Unstage on that row"]
  F --> G["git status: every file ??"]
```

<a id="it-cmt-022"></a>
## IT-CMT-022 — the comparison menu opens what it says

**Where:** `tests/integration/default/comparison-menu.test.ts:18` · **Covers:** REQ-CMT-022 (the file's own `@covers` also lists REQ-CMT-025, REQ-DIF-001)

Runs in a real VS Code. A README is changed, then each comparison command is invoked the way a tree context menu invokes it (the item and the selection as two arguments), with all editors closed between runs, and the open tabs are read back as a pair of revisions. Expected: Show Diff gives index to working; Compare HEAD, Staged and Local Version gives one tab, `Three versions of README.md` (the three-pane view; it opened two diffs until 2026-10-08), and no native diff; Compare with Staged and with Local give index to working; Compare with HEAD gives HEAD to index; Show Staged Version gives the index copy; Show Local Version gives the file. The same sweep is repeated from a staged row. A third case clicks a row and checks which command the row carries (`gongjubao.showDiff` for unstaged, `gongjubao.compareStagedWithHead` for staged) and that running it opens the right pair (REQ-CMT-025). A fourth case opens a comparison whose document is already an editor to catch document collisions. A fifth makes a real merge conflict and checks that the conflicted row carries `gongjubao.openMergeEditor`, that running it opens `Merge both.txt`, and that Compare HEAD, Staged and Local Version run on that row opens the same merge view rather than three garbled columns (the close dialog is answered **Exit**, since the test host refuses dialogs). The click on the menu itself is not exercised (E2E-CMT-022).

```mermaid
flowchart LR
  A["Change README.md"] --> B["Close all editors"]
  B --> C["Run one comparison command with item and selection"]
  C --> D["Read open tabs as revision pairs"]
  D --> E{"Pair equals expected?"}
  E -->|"yes"| B
  E -->|"no"| F["Test fails naming the command"]
```

<a id="it-cmt-023"></a>
## IT-CMT-023 — a partly staged file is one row

**Where:** `tests/integration/default/staging.test.ts:16` · **Covers:** REQ-CMT-023, REQ-CMT-092

Real VS Code and a real repository. A file is staged, then edited again so `git status` reports `MM`. Since the tree shows it once, under Staged: the row's mark is – (`mixed`) and its context value `file.modified.partial`, which offers both Stage and Unstage. With `gongjubao.diff.viewer` set to `native` a click still runs Show Diff, which shows the part not staged as well. Ticking it makes git report `M ` (everything staged); unticking it makes git report ` M` and the working-tree edit is still on disk. the file was two rows, one per section, and the cases were the two rows' four boxes.

```mermaid
flowchart TD
  A["Stage an edit, edit again: MM"] --> B["Two rows: Staged and Unstaged"]
  B --> C["Staged row checked, Unstaged row empty"]
  C --> D["Tick Unstaged row"]
  C --> E["Untick Unstaged row"]
  C --> F["Tick Staged row"]
  C --> G["Untick Staged row"]
  D --> H["git status: M and a space"]
  E --> I["git status still MM"]
  F --> I
  G --> J["git status: space and M, working tree intact"]
```

<a id="it-cmt-030"></a>
## IT-CMT-030 — Stage This Change on an added-then-modified file

**Where:** `tests/integration/default/partial-staging.test.ts:394` · **Covers:** REQ-CMT-030 (also traced from REQ-TST-013)

Real VS Code. A new file is added to the index, then edited, so git reports `AM`. The control checks that `git diff` shows the edit. Then **Stage This Change** is run from the diff editor opened by Show Diff and from a plain editor with the caret on the edited line, and the status must become `A ` (fully staged), not the reported defect "Nothing unstaged in this file". The same is repeated for names that git quotes in diff headers: `my file.txt`, `src/deep/nested.txt`, `ünïcode.txt` and `quote'd.txt`.

```mermaid
flowchart LR
  A["git add new file, then edit it: AM"] --> B["Caret on the edited line"]
  B --> C["Run Stage This Change"]
  C --> D{"git status is A and a space?"}
  D -->|"yes"| E["Pass"]
  D -->|"no"| F["Nothing unstaged defect"]
```

<a id="it-cmt-050"></a>
## IT-CMT-050 — committing from the extension

**Where:** `tests/integration/default/commit.test.ts:16` and `tests/integration/default/commit-message.test.ts:18` and `tests/integration/default/message-generate.test.ts:585` · **Covers:** REQ-CMT-050

Three suites share this ID. In `message-generate.test.ts` the Message view's Commit split button: with the `gongjubao.commit*` commands recorded instead of run, the main part runs `gongjubao.commit` and the menu's two items `gongjubao.commitAndPush` and `gongjubao.commitAndForcePush`; on `main`, protected by default, the state's `forceOff` names the branch, and on a new topic branch it is null. Red first: the main part sent no `then` and the state had no `forceOff`. In `commit.test.ts` a file is staged, a message is typed into the editor opened by Open Commit Message, and the Commit command runs (not awaited, so the test measures git, not the promise). HEAD must move, and `git show` must contain the message and the file. Further cases: the message document is a real file, not untitled, so closing it never asks to save; the command promise resolves after committing; the message editor is empty after a successful commit; and with nothing staged no commit happens. In `commit-message.test.ts` Commit with an empty message is refused and opens the editor; after typing a message the very next Commit must succeed (a third click being needed was the reported defect), including in a session that has already committed once. Commit and Push is not tested here. A further case in `commit-message.test.ts` (the sha256Reftable2 gate failure): the edit that empties the message after a commit is refused once, after another edit (`late `) reached the document; the next Commit, with nothing typed, must not commit. On the old code the message was written beneath the dirty document, which kept it, and the next Commit committed it again (red); the edit is now built again against the current version (green). Two further cases (a gate failure under load) commit while a save of the message, started as Commit clears it, is held in a test save participant and let go as the clear's emptying edit is sent, so the save writes while the edit lands: in one the save is the typing's debounced save, in the other a save VS Code started (as Ctrl+S or `files.autoSave` do). Each waits for the message file to become empty and then checks that the next Commit, with nothing typed and the tab closed, commits nothing. VS Code called the emptied document clean (its text was again what was last saved) while the write of the message was still running, so the file kept the message and the next reload put it back (red on the old code, in most runs for each case). The clear now starts no save before its edit and waits for one of its own still running, and after each save a clean message document whose file holds other text is written to its file (green). A last case calls that repair on a stand-in document whose file holds other text, for the encodings `utf8bom`, `iso88591` and `utf8`, and checks the bytes: the document's encoding, BOM included (red first: the repair wrote UTF-8 without a BOM). Another holds the editor's own save of the message in a save participant and calls the repair meanwhile: it must wait until that save ends, and the file must not change before (E2E-CMT-043 under load: run beside the next save, the repair wrote the file itself, and the file kept a prefix of the typing). And one refuses every `applyEdit` while the message is unsaved and sets the text from the message view: the message must read the new text at once, and the document take it after its next save (E2E-CMT-084 under load: the refused edit was dropped and the view put the older text back into the field). Two more start from such a refused edit. A keystroke typed in the tab must stay, and the message must read the document's text: before, each change put the refused text back over the whole document. With the editor's message file pointed at another file (another repository's) and the message opened again, neither the message nor the new document may hold the refused text. Both failed first on the code before the fix. More cases start from a message with typing that VS Code has not saved. Four of them use a stand-in document that says it is clean, as the extension host says after a save that ended while keys were typed (E2E-CMT-043 under load). After the repair, a key is typed: the file must follow the editor (before, the repair wrote the file beneath the dirty document, and VS Code refused each later save as newer on disk). With no key after it, the last key must be saved too. A refused edit from the view must not be written beneath that document. When a key comes during the save that the repair asks for, the repair must not write its older text. Two cases use no stand-in: with `files.autoSave` off and `afterDelay`, keys are typed while real saves write, until one save calls the document clean with a key unsaved, and the file must follow the next key. One opens the message as after a window reload, with the dirty document unknown to the extension: the extension must take that document and write nothing beneath it. The last one guards git's own `.git/COMMIT_EDITMSG`, which has the same language id: git writes it beneath a dirty tab, and a save must not overwrite it (red with `files.saveConflictResolution` set to `overwriteFileOnDisk` for `git-commit`).

```mermaid
flowchart TD
  A["Stage a file"] --> B["Open Commit Message and type text"]
  B --> C["Run Commit"]
  C --> D{"HEAD moved?"}
  D -->|"yes"| E["git show has message and file, editor is empty"]
  D -->|"no"| F["Test times out: committing does not work"]
```

<a id="ut-cmt-081"></a>
## UT-CMT-081 — a change row's inline actions, each an icon

**Where:** `tools/change-rows.test.mjs:41` · **Covers:** REQ-CMT-081

Pure: the inline actions are `INLINE_ACTIONS` (`src/core/changes/rows.ts`), which the Changes page draws, and the right-click menu is `webview/context`, whose `when` clauses are evaluated against a row's context value (until then both were `view/item/context` entries). Unstaged (`file.modified`, `file.deleted`, `directory.unstaged`, `section.unstaged`): Rollback, Stash…, Stage. Staged (`file.modified.staged`, `file.added.staged`, `directory.staged`, `section.staged`): Rollback, Unstage. Unversioned (file, folder, section): Delete…, Stage, and Delete… in the right-click menu too, never on a modified file. Conflicted and ignored rows: nothing inline. A partly staged row (`file.modified.partial`, REQ-CMT-092) offers Rollback, Stash…, Stage and Unstage inline and Stage and Unstage in its menu. The page's icons are revert, archive, add, remove and trash, and the commands' codicons `$(discard)`, `$(archive)`, `$(add)`, `$(remove)`, `$(trash)`. Before: only Stash… was inline, on every row, and Rollback, Stage and Unstage had no icon; all five cases failed.

<a id="e2e-cmt-081"></a>
## E2E-CMT-081 — a change row's status once, and its actions on hover

**Where:** `tests/ui/change-rows.test.js:70` · **Covers:** REQ-CMT-081

A real window, the Commit view. `rows/shown.ts` committed and changed, `rows/loose.txt` new; then **Git: Refresh**, since the letter read is VS Code's built-in Git's and the built-in drops a file event that lands while its own status runs (the fixture's add, commit and edit in one burst left `"A"` on the row in the gate of 2026-11-09). Hovering `shown.ts` shows Rollback, Stash… and Stage, each with its codicon (the tooltip names the key after the command, compared without it); the row carries the icon theme's classes for a `.ts` file (`ts-ext-file-icon`, as the Explorer's row has); the status letter, read from the row's drawn decorations 3 s after the first one appears (two providers decorate a file, each when it is ready), is `"M"` once, and the description has none. Its inline Stage stages it (git reads `M `), and the staged row then offers Rollback and Unstage. Hovering `loose.txt` shows Delete… and Stage; Delete… asks over the view (REQ-NTF-021) and names the file while the file is still there, and **Move to Trash** removes it into the test environment's trash: `XDG_DATA_HOME` is set by `tools/test-env.mjs` under `TEST_RESOURCES` (checked before anything is deleted; the case failed there, with it unset, before the setting), and the file must be in its `Trash/files/`. A staged `rows/kept.md` is in the fixture too; with `E2E_SHOTS` set to a folder, a case saves the rows in Dark 2026, Light 2026 and Dark High Contrast: hovering the unstaged and the staged row, and the unversioned row with keyboard focus (skipped otherwise). Before: only Stash… was inline, the decoration read `"M, M"` and the description `M`; all three cases failed. Each row read is the only one selected: the rows read before are Ctrl+clicked off first, since Ctrl+click adds to the selection and with `E2E_SHOTS` set the screenshot step read three rows, so Stage on `shown.ts` staged `loose.txt` too (red on ee9a86d1 with `E2E_SHOTS`, green three times after).

<a id="it-cmt-081"></a>
## IT-CMT-081 — Delete… where the file system has no trash

**Where:** `tests/integration/default/delete-untracked.test.ts:18` · **Covers:** REQ-CMT-081

in a WSL window Delete… on an unversioned file failed with *Unable to delete file … via trash because provider does not support it*. A file system provider registered by the test (an extension's provider has no trash, as a remote window's has none) serves `t.ttt` from the disk, and `changes.uriFor` points the row at it; the dialogs are stubbed. The control: VS Code refuses that provider's `useTrash` delete with a `FileSystemError` whose code is `Unknown` (measured, so no code tells this refusal apart) and the file stays. Answered Move to Trash then Delete Permanently: two modal questions, the second *Unable to move 't.ttt' to the trash. Delete it permanently?* with only Delete Permanently, the file gone, no error. Declined: the same two questions, the file still there with its content, no error. From the data-loss review: `git add t.ttt` while the second question is open, then Delete Permanently: the file stays and the user is told *Not deleted, no longer untracked: t.ttt.*; the provider's file removed before the delete: only the first question, no error. Both red on cd8b9b37. Before (1ce68c90): one question, then the error, the file kept: 1 passing, 2 failing. Three cases read the rows the moment the command returns, with the working tree's file events switched off: *one file* (its row goes, the other stays); *a section row* with a file in a folder that refuses the delete (only that file stays, one error); Rollback of a staged added file and an untracked one with *Delete 2 files: 1 untracked, 1 added* (both go). On 8e538486 the first two failed, the rows of the deleted files still there. Two cases read the row while the provider's delete runs: it is there during both questions and gone during the delete; when the delete is refused it comes back, with one error. In an untrusted workspace the command is refused before the question, and the file stays; the test answers `isTrusted` with false for the length of the command (`whileUntrusted`), because the runner forces trust. Over the open view the second question has the title *Delete it permanently?*: a file edited while it is open stays, with a message, and the next answer deletes it.

<a id="ut-cmt-090"></a>
## UT-CMT-090 — the Changes page's rows, marks, actions, line and empty states

**Where:** `tools/changes-rows.test.mjs:15` · **Covers:** REQ-CMT-090, REQ-CMT-091, REQ-GIT-001

Pure, on `src/core/changes/rows.ts`. The visible rows are a walk that enters only open rows, with each row's level, position among its siblings and whether it is open (`null` for a file); a folder's or section's mark is ✓ when every file under it is, empty when none is, – otherwise; the inline actions are those of REQ-CMT-081 per context value; a row's menu context is `{webviewSection: 'row', viewItem, rowId, preventDefaultContextMenuItems}` and a command's argument is read back to its row id only in that shape. The line of REQ-CMT-091 goes above the first top-level row after Staged and nowhere else, and not at all with nothing staged or only Staged; it reads each row a bounded number of times (one pass: at most two reads a row over 4 004 rows, counted through a `Proxy`; the version that searched back from each row read 6 015 009 and failed). The empty page says *Looking for Git repositories…* while a scan runs with no repository, offers Initialize and Clone once it ended without one, and *There are no changes…* with Show Git Panel with a repository. The empty-state cases were red before `emptyState`, and the line's before `dividers`; the rest were written after the code.

<a id="it-cmt-090"></a>
## IT-CMT-090 — the Changes page

**Where:** `tests/integration/default/changes-page.test.ts:16` · **Covers:** REQ-CMT-090, REQ-CMT-091, REQ-CMT-015

Real VS Code, a real repository with two unstaged files and one staged. Tier 2 sends the page's own messages to the host and reads what it sent back. Staged and its file are on the band, the line is above Unstaged only, the boxes are ✓ and empty as the index says; a row's screen-reader name starts with its label and status, its menu context and inline actions are the tree's; with two rows selected, Stage from one of them stages both, and from a row outside the selection only that row; an action the row was not offered is dropped, and a tick stages; a section the page closes stays closed across a redraw and opens again. with `git add` held in a gated git (`withGatedGit`, the test releases it): + on page-a.txt, + on page-b.txt and Space again on page-a.txt's row, then Enter on page-c.txt: page-c.txt's diff is open while `git add` is still held, and once released page-a.txt is unstaged again and page-b.txt staged. A refresh then moves page-a.txt under Staged and page-c.txt under Unstaged. A command by path with page-a.txt's old row id gets that file. Rollback with page-c.txt's old Staged row id asks nothing, keeps the working-tree change and says "page-c.txt moved to Unstaged; nothing was done." Red on ba318db5: Rollback asked and ran on the moved row. Red on 7cecfd87: the second press on page-a.txt's row, still under Unstaged, asked for nothing, and page-a.txt stayed staged (the open was already independent).

<a id="e2e-cmt-090"></a>
## E2E-CMT-090 — the Changes page in a real window

**Where:** `tests/ui/changes-page.test.js:36` · **Covers:** REQ-CMT-090, REQ-CMT-091, REQ-CMT-092

A real window, the Commit view, `page/one.txt` and `page/two.txt` changed and `page/part.txt` staged and edited again (`MM`). The page draws `part.txt` once, under Staged, `aria-checked="mixed"`, on the band (a background other than an unstaged row's), and the 1 px line above Unstaged only. A right-click on `two.txt` (the `contextmenu` event dispatched in the page, as `rightClickRowContaining` does) opens VS Code's own menu with the tree's entries (Stage first, Rollback, Show Local Version, Hide from Changes; no Unstage, no Cut/Copy/Paste); Down and Enter pick Stage and git reads `M `. `part.txt`'s + stages the rest (`M `) and the row reads staged. With the page focused, Home is the Staged section, End is `one.txt`, and Space stages it. This is the probe that `webview/context` reaches a webview *view* and hands the row's context to the command. The first run failed twice, both in the test: a synthetic click on the menu label ran nothing (the keyboard pick replaced it), and the key case read the row that click should have moved.

A layout case reads the labels at 51, 81 and 89 px for levels 1–3 (the native tree's; 30), the section headings at weight 400, every row 22 px (the line above Unstaged is an inset shadow, not a border), and `two.txt`'s name in the modified colour; at 140 px, with the file row that has the most inline actions showing them, nothing scrolls sideways, the name ends in an ellipsis and the status letter stays inside. A second describe merges a branch into a conflict on `clash.txt`: the page draws *Resolve Conflicts — 1 file* with its glyph in the conflict colour, the label in `list.highlightForeground` and bold, and no box; once the file is staged, *Continue* with its glyph in the added colour. Both were red against 3a182059 with this file (the line was a border, the labels at 48/76/84 and bold, the name the foreground's colour, the action row with no glyph and no highlight; at 140 px the row scrolled and the letter was cut off). A last case, skipped unless `E2E_CAPTURE_COLOURS` names a file, applies each built-in theme and writes the colours the page draws with to `tests/fixtures/changes-colours-vscode-1.138.json` for UT-CMT-091.

<a id="ut-cmt-091"></a>
## UT-CMT-091 — the Staged band keeps its texts at 4.5:1

**Where:** `tools/changes-rows.test.mjs:127` · **Covers:** REQ-CMT-091

Pure, on `src/webview/band.ts` and the colours captured from the page in eight built-in themes (VS Code 1.138). The band is the added colour mixed into the side bar at the strength `bandStrength` picks; on it, every text a Staged row draws (foreground, description, added, modified, deleted, renamed) that reads at 4.5:1 off the band still reads at 4.5:1. The strengths: Dark 2026 7 % (the description holds it), Light 2026 3 %, Light Modern 1 % (the added colour, 4.60:1 off the band), High Contrast 1 % (the deleted colour, 4.58:1), Dark+ 13 %, Dark Modern, Light+ and High Contrast Light 14 %. The control: at the fixed 14 % it replaced, the letter A in Light Modern is 3.86:1, the review's measurement. Those are the strengths with every status in Staged. Since only the statuses of the Staged rows shown hold the band back: `bandColours` gives the status colours of the rows in Staged, once each, without an unstaged row's, a partly staged row's (its own band) or a heading's; with only modified files staged the band is Dark 2026 7 %, Light 2026 8 %, Dark+ 13 % and 14 % in the other five, Light Modern and High Contrast among them; a deleted file staged in High Contrast, or an added one in Light Modern, takes it to 1 %, and unstaging it brings 14 % back. The page writes `--band` from `bandStrength` with the foreground, the description and `bandColours` of each rows message, and the stylesheet mixes with it. The strengths and the stylesheet case were red first (the guessed values and the fixed 14 %); `band.ts` was written before its test. The status-colour case was red on 88b56825 (no `bandColours`; the page passed every status), green after.

<a id="e2e-cmt-091"></a>
## E2E-CMT-091 — Staged's band follows the statuses in it

**Where:** `tests/ui/changes-page.test.js:365` · **Covers:** REQ-CMT-091

In a real window: a modified file staged, a deleted and a changed file unstaged. In Default Light Modern and Default High Contrast the page writes `--band` 14 % and the band under the staged row is at least 16 levels off a plain row in its strongest channel. In High Contrast, staging the deleted file with its + takes `--band` to 1 % (3 levels or fewer off a plain row), and unstaging it brings 14 % back. Red on 88b56825 (1 % in both themes with only the modified file staged), green after.

```mermaid
sequenceDiagram
  participant T as Test
  participant P as Changes page
  T->>P: theme Light Modern, then High Contrast
  P-->>T: band 14 %, seen
  T->>P: + on the deleted file
  P-->>T: band 1 %
  T->>P: unstage it
  P-->>T: band 14 %
```

<a id="ut-cmt-096"></a>
## UT-CMT-096 — no box, and the partly staged band and mark

**Where:** `tools/changes-rows.test.mjs:220` · **Covers:** REQ-CMT-096

Pure, on `src/core/changes/rows.ts`, `src/webview/band.ts` and the colours UT-CMT-091 reads (eight built-in themes, VS Code 1.138). `isPartlyStaged` holds for a file staged and changed again and for nothing else: not a fully staged file, not an unstaged one, not a folder holding a partly staged file. The band is Staged's rule in the modified colour, held back only by what the row draws: the foreground, the description, the mark in the modified colour and the row's own status colour, so the page writes one strength per status (`--partial-band-<status colour>`) and a row takes its own. For every status (added, modified, deleted, renamed) and theme, every one of those texts that reads at 4.5:1 off the band reads at 4.5:1 on it. A modified row: Dark 2026 7 %, Light 2026 8 %, Dark Modern 14 %, Light Modern 14 % (the band (232,225,214)), Dark+ 11 %, Light+ 14 %, High Contrast 14 %, High Contrast Light 14 %; before, all six status colours held it and Light Modern and High Contrast were 1 %. An added row (`AM`) is as faint as Staged's where the added colour is near 4.5:1: Light 2026 3 %, Light Modern 1 %. The control: a fixed 14 % fails some text. No colour of its own is contributed. The page script draws no box, toggles `.partial` from the row, writes a `--partial-band-<status colour>` per status from `bandStrength` with the modified colour and sets a partly staged row's `--partial-band` to its status's and draws the `partial` icon; the stylesheet has no `.box`, mixes the modified colour at `--partial-band` on `:where(.row).partial` and colours `.partial-mark` with it. The first build's cases (a contributed colour) were red before that code; this version was written with the code.

A second part, `tools/changes-expected.test.mjs`, pure, on `src/core/changes/expected.ts`: the rows show an action before git has done it. Each kind of action (`stage`, `unstage`, `revert`, `remove`) on each pair of status letters gives the pair git reports after it, or no row. A file whose result is not known stays as it was: `MM`, a conflict, a rename, an ignored file, a submodule, a nested repository, a path git lists two times, and a new and a deleted file staged together. A rollback's plan gives the rows its commands leave. Then the order, with the command and the status reads held by the test: the result shows at once and over an older status; a status that started after the command wins, also when it says something else; a refused, cancelled or throwing command puts the rows back before git is asked again; the later of two actions on a file stays when the first one is done; `settled` waits for every action under way, and Cancel ends the wait while the action goes on. Commands that wait run one after the other as pressed, the same press one time, and a cancelled or throwing one does not hold or free the others too early. With a page that asks first, no row moves and no command waits before the answer. A status that cannot be read does not stop the caller from saying what git refused.

<a id="it-cmt-096"></a>
## IT-CMT-096 — the partly staged row

**Where:** `tests/integration/default/changes-page.test.ts:176` · **Covers:** REQ-CMT-096

Real VS Code, a repository with `part-p.txt` staged and changed again (`MM`), `part-s.txt` staged and `part-u.txt` changed. Tier 2 sends the page's messages to the host and reads what it sent. The partly staged row is `partial`, its hover has the line *Modified (partly staged)* and its screen-reader name *partly staged*; the other two rows and every folder and section are not partial and their hovers do not say it. Its row offers both + and −; + sent as the page sends it stages the rest (`M `) and the next draw has the row no longer partial, then − unstages it (` M`).

A second part, `tests/integration/default/quick-rows.test.ts`, holds the git command itself (`withGatedGit`) and reads the rows before it is let go. On + with `git add` held, the row is under Staged while git says ` M`; a status read meanwhile lands and does not move it back, and the repository's state stays what git said. A `git add` that git refuses for the line endings (`core.safecrlf`) puts the row back, with one message. Commit pressed while the stage is held commits the file. Stash and Rollback take the row away while git is held, not while the question is open, and a declined Rollback keeps it. A stage reads one status and starts no walk for repositories. Unstage and Stage All move the rows while git is held. Stash with *Keep index* leaves the staged row, and takes a new file away only with *Include untracked files*. With a review page open no row moves, nor after its Cancel, and the row moves after Continue; a Rollback's page and *Stage Anyway* are the same. A Rollback on a row id that moved before the wait ended asks nothing and runs nothing. Commit pressed two times while a stage is held makes one commit, *Commit without Running Hooks* pressed meanwhile is not started and a message says so, and Cancel on the progress of its wait makes none. Two Rollbacks of two rows pressed while a stage is held ask one after the other.

A third part, `tests/integration/multi-root/quick-rows.test.ts`, stages a row in two repositories with `git add` held: both move at once, and when git refuses the second one for its line endings, its row goes back, the first one stays, and one message is shown.

<a id="e2e-cmt-096"></a>
## E2E-CMT-096 — no box, and the partly staged row in a real window

**Where:** `tests/ui/changes-page.test.js:239` · **Covers:** REQ-CMT-096

A real window, the Commit view, `p96/part.txt` staged and changed again, `p96/whole.txt` staged, `p96/plain.txt` changed. No row of the Changes page has a box, a checkbox input or a `checkbox` role; `part.txt` alone has the `partial` class, the mark beside its letter (in the modified colour; `whole.txt` has none), a `--partial-band` (the one for its status colour) written by the page, a background other than `whole.txt`'s band, and a hover (`title`) saying *(partly staged)*, which `whole.txt`'s does not. Colours are read back through a canvas as RGBA, since a `color-mix` computes to `color(srgb …)`. Then in Default Dark Modern, Default Light Modern, Default High Contrast and Default High Contrast Light (the user settings file, put back after; each waited on by the page's theme id): the mark is drawn; the foreground, the description and every text of the row (label, description, status letter) that reads at 4.5:1 on the side bar still does on the band; the mark keeps 3:1 on it; the band, laid over the side bar, is at least 16 levels off a plain row (`plain.txt`) in its strongest channel (the foreground, description and modified colour allow 14 % in all four themes, 28 to 35 levels; 16 is a band under 7 %; the 1 % that colours the row does not draw held it to before was 3 levels in Light Modern, (247,246,245) on (248,248,248), and High Contrast, (3,2,2) on (0,0,0), red on that code); a screenshot per theme, `.vscode-test/screenshots/partly-staged-<theme>.png`, for a visual check. Last, the row's + stages the rest (`M `) and the row is no longer partial.

<a id="ut-cmt-097"></a>
## UT-CMT-097 — staging keeps the place in the list

**Where:** `tools/changes-rows.test.mjs:298` · **Covers:** REQ-CMT-097

Pure, on `keptPlace` (`src/core/tree-page.ts`), over row ids before and after a redraw and the rows in view before. A file staged from the middle of the view into a new Staged section (three rows above) scrolls by 3, following neither the file's gone row nor its new one; the first row in view staged scrolls by 1 (the rows after it stay, the one above comes into its place) and the focus goes to the next row; a focused row still there keeps the focus, and the last row staged gives it to the row before; nothing moved scrolls by 0, and nothing left in view too. Red first: the function did not exist. `With a folder the user closed or opened (`anchor`), that folder stays where it is on screen: closing a folder that is the first row in view scrolls by 0, where the rows below it alone gave -3 (the control, without the anchor), and opening it by 0, where they gave 3; a folder out of view does not hold the rows. `follow` is true only when the focused row was in view before and no toggled folder holds the place, also when its row is gone: only then does the page scroll to the focus. Red first: `keptPlace` had no anchor and no `follow`. `drawnAsAsked` (`src/core/changes/rows.ts`) tells a row the user staged or unstaged (its box ticked in Unstaged, or cleared in Staged, as `asAsked` draws it before git runs) from any other: a cleared Unstaged row, a ticked Staged row, a mixed one and one with no box are not; red first, it did not exist.

<a id="e2e-cmt-097"></a>
## E2E-CMT-097 — staging does not move the rows in view

**Where:** `tests/ui/changes-page.test.js:459` · **Covers:** REQ-CMT-097

A real window, forty changed files `s97/f00.txt`…`f39.txt`, the Changes page scrolled to five rows above its end (the control: the list is more than twice the view). Each row's offset in the view is read from the page. + on the fourth-last file row in view stages it into a new Staged section above: every Unstaged row in view above it is at the same offset, every one below it a row (22 px) higher. The page focused (from nothing, it takes the first row in view) and Down three times: Space stages that row the same way, and the focus is then on the row after it. A reported sequence: a row clicked (its diff opens, the row focused and selected), its + clicked, Ctrl+1 to the editor, another row of the page clicked: no row in view moves, the page does not scroll and the clicked row is focused. On the old code (`chg184`'s tip with this test) the first case failed with the rows in view moved down by the Staged section's rows, the second focused the top row (`Unstaged (39)`) instead of the fourth row in view, the third had the rows moved after the click into the page (all three red, run on that tip with this file). A fourth case: a row clicked (selected), then its file written back to its committed content outside VS Code, so the row goes in a redraw nobody asked for (the control: it is gone from Unstaged): no row is selected after, where the old page selected its neighbour (red on 801d9103 with this file). A fifth case: a second folder `t97/` of 25 changed files, its last file `g24.txt` clicked (selected), then Unstaged's `s97` folder row put four rows below the top of the view (the controls: `s97` is open, the selected row is out of view below). A click on the twistie of `s97` closes it, a second click opens it again, and `t97/g00.txt` written back to its committed content outside VS Code redraws the rows below the view: after each one the `s97` row is at the same offset, the page's `scrollTop` is the same, and `g24.txt` is still the selection. Then Up on the page selects `g23.txt` and brings it into view: a key still scrolls after a toggle (a control, green also on the old page). The old page scrolled to the selected row after each redraw.

<a id="ut-cmt-098"></a>
## UT-CMT-098 — the go-to-source icon on a file row

**Where:** `tools/change-rows.test.mjs:116` · **Covers:** REQ-CMT-098

Pure, on `inlineActionsFor` (`src/core/changes/rows.ts`). Show Local Version (titled *Open File* on the row) with the `go-to-file` icon is the first action of a modified, staged, partly staged, added, renamed, copied, unversioned, ignored and conflicted file row. It is not on `file.deleted`, `file.deleted.staged`, `file.missing`, `file.conflicted.deletion`, a folder, a section or the operation header. UT-CMT-081, UT-CMT-090 and UT-CNF-034 read the new first icon too. Red first: the action did not exist.

<a id="it-cmt-098"></a>
## IT-CMT-098 — the go-to-source icon on a file row

**Where:** `tests/integration/default/changes-page.test.ts:242` · **Covers:** REQ-CMT-098

Five files: one changed, one staged, one new, one removed with `git rm` and one deleted from the disk (the control: `git status` reads ` M`, `M `, `D ` and ` D`). The rows the host sends the page offer Show Local Version first, with the `go-to-file` icon and the hover *Open File*, on the changed, staged and new file, and not on the two deleted files (their context values `file.deleted.staged` and `file.missing`). The page's `action` message for it, on the changed and on the staged row, opens the working-tree file (`file` scheme) as the active text editor (the control: not open before). Red on the code without the action: the first case listed only Rollback, Stash… and Stage, the second timed out.

<a id="e2e-cmt-098"></a>
## E2E-CMT-098 — the go-to-source icon on a Changes row

**Where:** `tests/ui/fresh/open-file.test.js:57` · **Covers:** REQ-CMT-098

A real window, `open-file.txt` committed and changed. The Changes page's row for it, focused, draws Open File first, its icon a drawn path, then Rollback, Stash… and Stage. A click on the icon makes the file the active tab, in a text editor (not a diff; the control: it was not in front before). With `E2E_SHOTS` set, a shot of the focused row (`E2E-CMT-098-row.png`).

<a id="ut-cmt-099"></a>
## UT-CMT-099 — Stage on a staged folder that holds a partly staged file

**Where:** `tools/change-rows.test.mjs:142` · **Covers:** REQ-CMT-099

Pure, on `inlineActionsFor` and the manifest's `webview/context` clauses. `directory.staged.partial` and `section.staged.partial` offer Rollback, Stage and Unstage inline, and Stage, Unstage and Rollback in the menu; `directory.staged` and `section.staged` offer no Stage. Red first: the partial rows had no inline action at all.

<a id="it-cmt-099"></a>
## IT-CMT-099 — Stage on a staged folder that holds a partly staged file

**Where:** `tests/integration/default/stage-rows.test.ts:146` · **Covers:** REQ-CMT-099

`deep/one/a.txt` partly staged, `deep/one/b.txt` fully staged, `deep/gone.txt` staged as deleted (the control: `git status` reads `MM` for `a.txt`). The `deep` row under Staged is `directory.staged.partial`, the Staged section `section.staged.partial`. Stage on the folder makes `a.txt` `M `, leaves `b.txt` `M ` and `gone.txt` `D `, and the folder is `directory.staged` after. Stage on the section row does the same, and stages a new staged file `top.txt` no further (`A `). Red on the old code: the folder stayed `directory.staged`.

<a id="e2e-cmt-099"></a>
## E2E-CMT-099 — the + on a Staged folder stages the rest

**Where:** `tests/ui/folder-stage-rest.test.js:25` · **Covers:** REQ-CMT-099

A real window, `rest/part.txt` partly staged and `rest/full.txt` fully staged (the control: `git status` reads `MM` and `M `). The `rest` row under Staged is drawn *mixed* and shows Stage and Unstage; a click on its + makes `part.txt` `M `, leaves `full.txt` `M `, and the row is drawn checked.

<a id="ut-cmt-093"></a>
## UT-CMT-093 — a row's icon from the file icon theme

**Where:** `tools/icon-theme.test.mjs:22` · **Covers:** REQ-CMT-093

Pure, on `src/core/changes/icon-theme.ts` and the fixture theme `tests/fixtures/icon-theme/theme.json` (JSON with comments, an SVG icon, font icons and a `light` section). `README.md` takes its file-name icon, `rows.test.ts` the `test.ts` icon before `ts`, `rows.ts` the `ts` icon (the light section's in a light theme, the base's in high contrast), `notes.md` the `markdown` language's, `Makefile` the default; a folder its name's icon, else `rootFolder`, `folder` or `folderExpanded`; a theme with no default answers nothing. The language of a file name comes from the contributed languages, by file name, then the longest matching extension. The theme's font becomes an `@font-face` carrying its bytes as base64, with its weight and style. All six failed before the module existed.

<a id="it-cmt-093"></a>
## IT-CMT-093 — icons from the file icon theme in a real window

**Where:** `tests/integration/default/icon-theme.test.ts:14` · **Covers:** REQ-CMT-093

Real VS Code with the fixture theme of UT-CMT-093 contributed by a declarative development extension (`tests/fixtures/icon-theme/package.json`, loaded by `.vscode-test.mjs` for every label but `companion`). `rows.test.ts`, `rows.ts`, `README.md` and `notes.md` changed. With `workbench.iconTheme` set to the fixture in Default Dark Modern, the page's rows take `_test_ts`, `_ts`, `_readme` and `_md` (the language VS Code itself gives `.md`), the README's SVG travels as a `data:image/svg+xml` URI, `_ts` as its character, font, colour and size, and the font as an `@font-face` of its bytes; in Default Light Modern `rows.ts` takes the light section's `_ts_light`; with the setting `null` no row has a theme icon and the message carries no icons and no fonts. The two theme cases failed before the fixture was loaded in the window (the setting named a theme no extension contributed). The fixture's font gives its `weight` and `style`: without them VS Code 1.145's own loader threw on the theme (`Cannot read properties of undefined (reading 'replaceAll')` in `processIconThemeDocument`), and with them it did not; giving each font icon a `fontId` did not stop it.

<a id="ut-cmt-095"></a>
## UT-CMT-095 — the hooks Resume runs, the wrappers, the commit after, and the page's decisions

**Where:** `tools/commit-hooks.test.mjs:10` · **Covers:** REQ-CMT-095

Pure, on `src/core/review/commit-hooks.ts`, `nextState` and `dryRunAllowed`. Six cases: the three hooks in git's order, `git hook run --ignore-missing` with prepare-commit-msg's `<file> message` and commit-msg's `<file>`; only from git 2.36 (2.35 and an unknown version are not); every other hook of the folder wrapped, never a `.sample` or one of the three, and the wrapper quotes a path with a space and an apostrophe; the commit after takes the wrappers' folder as `core.hooksPath`, turns off the configured hooks of the events Resume ran, reads the message from `COMMIT_EDITMSG` and drops `--signoff` (the trailer is already in the file); the wrapper unsets `GIT_CONFIG_PARAMETERS`, or puts back the value the commit was started with, quoted (hooksfix); Resume only while the hooks are pending, Continue only once they passed (or for a plan without hooks), Cancel except while they run (hooksfix); a commit whose hooks run on Resume offers no dry run. Red first on fa576549: the module did not exist.

<a id="it-cmt-095"></a>
## IT-CMT-095 — a reviewed commit runs its hooks on Resume, then Continue or Cancel

**Where:** `tests/integration/default/review-commit-hooks.test.ts:19` · **Covers:** REQ-CMT-095

Real VS Code and the real review host against the scratch repository at review level `some`, the page's webview played by the test (`createWebviewPanel` replaced, the decisions sent as the page sends them), Commit run from the palette command with the message typed in its editor. Four cases. Passing hooks (pre-commit writing `by-hook.txt` and sourcing `$(dirname "$0")/lib.sh`, prepare-commit-msg appending `Appended-By: hook`, commit-msg requiring that line, post-commit sourcing `lib.sh`): the page lists the three as pending and no hook has run; Continue before Resume commits nothing; Resume runs the three once in order, makes no commit, shows pre-commit's output, `by-hook.txt` among what the hooks changed and the message with the line; Continue commits with the line exactly once, post-commit runs once through its wrapper and still finds `lib.sh`, and no `gongjubao-hooks-*` folder is left in the temporary folder. A failing pre-commit with a commit-msg beside it: all three listed (hooksfix: once one has a file), pre-commit's output shown, the other two skipped and never ran, Continue commits nothing and the page stays open, Cancel commits nothing and the wrappers' folder is gone. A commit that fails after the hooks passed (an `index.lock` made by the test): the wrappers' folder is gone. No hooks: no hooks step, and Continue commits (the control). Five more (hooksfix, red on d28053fc): git's message file overwritten after Resume, Continue commits nothing, keeps the page open and shows the new message with a note, and the next Continue commits it; two Resumes sent together run each hook once; a pre-commit held on a FIFO the test writes to: Cancel while it runs leaves the page open and the gate running, and once it passed Cancel commits nothing and removes the wrappers; a hook configured as `hook.configured.event=prepare-commit-msg` with only a pre-commit file runs on Resume and not again at the commit; a post-commit hook's `git config --get core.hooksPath` reads nothing and `git rev-parse --git-path hooks` reads `.git/hooks` (red with the wrapper's `unset` line taken out); a folder `reference-transaction` in the hooks folder does not fail the commit; git's message file made a folder after the page opened: Resume shows pre-commit failed with `EISDIR` and the rest skipped, no hook ran, and Cancel commits nothing (red without the catch: the gate stayed `running`). Red first on fa576549: all four failed (no hooks step; `gate` undefined). The first case also failed with the commit made by `--no-verify` instead of the wrappers, the line twice in the message. The wrappers' folder checked is this commit's own, read from the commit step the page shows (`-c core.hooksPath=<folder>`) and checked to exist while the page is open (the control), not a listing of every `gongjubao-hooks-*` in the temporary folder before and after. The landing gate of 56f0ca3e failed two cases on the `minimum` label because another run on the machine made and removed its own folders between the listing before and after; reproduced with a probe that does that every 0.4 s (three cases failed on 56f0ca3e, and on main 58c1aa88; all eleven pass with the fix under the same probe).

<a id="ut-cmt-085"></a>
## UT-CMT-085 — folders open, a folder of more than 100 changes folded with its count

**Where:** `tools/changes.test.mjs:309` · **Covers:** REQ-CMT-080

Pure, `buildTree`: 12 changes in three folders fold none; `outer/big` with 192 changes is folded with 192, and `outer` above it with 193 (counted over all descendants), while `small` is not; a folded folder's id is the same for 150 and 192 changes (a rebuild keeps the user's expansion, which VS Code keys on the id) and differs from the same folder's at 100 (100 is not more than 100), so a folder that crosses the bound starts folded. Before: no folder was ever marked folded, two cases failed.

<a id="it-cmt-085"></a>
## IT-CMT-085 — the Changes tree opens expanded, a folder of more than 100 changes folded with its count

**Where:** `tests/integration/default/changes-fold.test.ts:14` · **Covers:** REQ-CMT-080

The extension host. 12 new files in three folders: every folder row and every section row is `Expanded`. 192 new files in `fold-big/` and one in `fold-small/`: `fold-big` is `Collapsed` with the description `(192)`, `fold-small` is `Expanded` with none; after another file refreshes the tree, `fold-big` has the same id. Before: the three folders were `Collapsed` and `fold-big` had no count, both cases failed. Whether VS Code's view then shows the user's own expansion is VS Code's per-id memory, not asserted here.

<a id="it-cmt-084"></a>
## IT-CMT-084 — the message view between Changes and History

**Where:** `tests/integration/default/message-view.test.ts:15` · **Covers:** REQ-CMT-084

Real VS Code against the scratch repository. A webview cannot be typed into from tier 2, so the page's messages (`edit`, `ready`, `commit`, `amend`, `signOff`) are handed to the provider as the page sends them, and what the page would be told is read from the states the provider posts. Six cases: the manifest lists `gongjubao.changes`, `gongjubao.compare` (REQ-DIF-114), `gongjubao.message` (a webview) and `gongjubao.history` in that order; text set in the view is still there after a rescan and the page asking again (subject length 15), the editor tab opens on the same text, and an edit in the tab reaches the view; with the tab open, sixteen keystrokes sent from the view save the document at most once (it was saved on each, 16, before the fix) and the debounced save then leaves it clean, as typing in the tab does; Sign-off from the box adds the trailer and Remove Sign-off from the command clears the box, Amend from the command shows HEAD's message and the box turns it off again with the draft restored; with the tab opened and closed again (its document still loaded, the control), a keystroke sent from the view every 50 ms for two seconds leaves no tab open (VS Code's TextFileEditorTracker opened the dirty document's tab 800 ms in, red 3 of 3 before the fix); Commit from the view commits the typed subject without opening a tab and empties the box. Before the view existed every case failed (no `messageView`, and the manifest's two views).

```mermaid
flowchart TD
  A["Type in the view"] --> B{"Same text after a refresh and in the tab?"}
  B -->|"yes"| C["Toggle Amend and Sign-off from box and command"]
  C --> D{"Both sides agree?"}
  D -->|"yes"| E["Commit from the view: HEAD moves, box empties"]
  B -->|"no"| F["Fail"]
  D -->|"no"| F
```

<a id="ut-cmt-048"></a>
## UT-CMT-048 — what the model reads, and what is kept of its answer

**Where:** `tools/commit-generate.test.mjs:8` · **Covers:** REQ-CMT-048, REQ-CMT-094

Pure functions of `src/core/commit/generate.ts`. Four cases: the diff arguments are `diff --cached` for the staged scope and plain `diff` for all changes, against the base given (`HEAD`, or `HEAD~1` for an amend) or the empty tree when there is none; the prompt starts with the instruction, lists the untracked files under "New files, not yet tracked:", ends with the diff, and a diff over the limit is cut with a line giving how many characters were left out; a code fence round the answer is taken off and the answer trimmed, while a fence inside the body is kept (REQ-CMT-094): an instruction given takes the built-in one's place, and a blank one gives the built-in one back. a fifth: `generateOutcome` tells a run's end apart: `message` for text left once cleaned; `nothing` for no parts at all; `reasoned` for a reasoning part, or usage whose `reasoning_tokens` is above 0 (0 is `other`); `other` for blank text or a tool call; `failed` for an error (also with the token cancelled); `cancelled` for a token cancelled with no error. A sixth: `answersPlainRequests` is true for `copilot`, `anthropic`, `openrouter`, `test` and false for `copilotcli`, `agent-host-copilotcli`, `agent-host-claude`, `remote-localhost__8080-copilotcli`; `modelKey` is `vendor/id`; `keptModel` finds `copilotcli/auto` and `copilot/auto` apart, reads a bare `auto` as Copilot's whatever the order offered, and finds nothing for no key or a key not offered. Written together with the code, not shown failing first.

<a id="it-cmt-048"></a>
## IT-CMT-048 — Generate writes the commit message with a chat model

**Where:** `tests/integration/default/message-generate.test.ts:87` · **Covers:** REQ-CMT-048, REQ-CMT-094

Real VS Code against the scratch repository, with a fake model source handed to the view's generator (no chat model ships with VS Code), the page's messages sent to `receive` and the posted messages read back, as IT-CMT-084. Twelve cases: a three-part answer is posted as three growing `generating` texts, then `generated` with `replace: true` (the page puts it in as one edit, Q4 A and Q5 A), and the state's text is the whole answer, the tooltip naming "Reads staged changes"; with nothing staged the tooltip names "Reads all changes, nothing is staged" and the model is asked with the unstaged line and the untracked `fresh.txt`, and once a file is staged with that file's change alone; with Amend on the model reads HEAD's own change; with no model the state says `offered: false` with a tooltip saying why, and Generate leaves the text alone; Cancel after the first part, with the model still holding the stream open, posts the earlier text back with `replace: false` and no error; a model that throws leaves the text and an error line, which the next edit clears. From the palette, with two models and the quick pick answered with the second, Select Commit Message Model… offers both, and Generate Commit Message then writes the second's answer without asking again. Red first: every case failed, the view had no generator. (REQ-CMT-094), four more: an answer of blanks and an empty code fence keeps `mine` and the error names the model ("Test Model gave no message"); a model source that throws while Generate reads it says "Could not generate the commit message: the provider is gone" and keeps the text; Select Model… twice through the page's message, the second pick is marked *current*; Default Prompt… asks `workbench.action.openSettings` with `@id:gongjubao.commitMessagePrompt` (the call caught), and with the setting set the request starts with it and lacks the built-in instruction, cleared it starts with the built-in one. Red first on 48f23ac9 with only the tests: those four failed (the empty answer took the text; the provider's error escaped `receive`; no item marked current; Settings never opened). one more: the fake model's response has `stream` (every part) beside `text` (the text parts' values), as VS Code's; a model that streams only a reasoning-shaped part and a `usage` data part keeps `mine`, the error says "Test Model only reasoned and gave no message", and the generator's `log` gets one line naming `Test Model (test/test-model)`, `reasoning ×1, usage ×1` and the usage JSON. Red first on 539d8fee with only the test: the error was the generic "Test Model gave no message" and nothing was logged. again, the log line now one per run, `(line, failed)`: the reasoning case's line reads `Generate: Test Model (vendor test, family test-family, id test-model); prompt <n> characters; request sent: yes; parts: reasoning ×1, usage ×1; outcome: reasoned; error: none; <n> ms; usage {…}` as a warning, and the error ends "Show Log has the model's reply."; four more: a run with a message logs one line, `parts: text ×1; outcome: message`, not as a warning, and a model whose stream has no part says "Test Model sent nothing back, not even token usage…" with `parts: none; outcome: nothing` and the text kept; a model that throws at once logs `request sent: no; parts: none; outcome: failed; error: the model is busy` as a warning; `generate` called with a token already cancelled answers `{ text: '', outcome: 'cancelled' }`, never asks the model and logs `request sent: no … outcome: cancelled`, not as a warning; the page's `showLog` message calls the generator's `showLog` once. Written together with the code, not shown failing first. A log naming `copilotcli/gpt-5.6-sol`, four more with fake vendors (quick pick and information messages caught): offered the agent's Auto (`copilotcli`, empty answer), Copilot's Auto (same id `auto`) and an agent model, with a bare `auto` kept, Generate writes Copilot's answer, never asks the agent's Auto and asks and says nothing; Select Model… offers only `Auto copilot` and `GPT-4.1 copilot`; with `copilotcli/gpt-5.6-sol` kept, Generate says "GPT-5.6 Sol (copilotcli) cannot write commit messages: it answers only in its own agent sessions. Select another model.", offers only GPT-4.1, writes its answer, and the next run asks and says nothing; with only agents' models the state says `offered: false` with the no-model tooltip. Red first with the 83269507 adapter (`src/commit/generate.ts`, `src/commit/message-view.ts`) and these tests: all four failed, the first with an empty field, the agent's Auto chosen, as on a user's machine. Gate Q (VS Code 1.147.0, `default1`): with the view shown, the page puts a generated message in as its own edit and sends it back after `receive` returns, so the "sent nothing back" case's `mine` was overwritten by `Add the parser`. The suite now shows the view before its cases, and waits for that edit back (a posted state whose `seq` passes the one before the last replacing `generated`) inside that case and after every case. Red three runs out of three with the view shown and no wait; green three out of three with the wait.

<a id="it-cmt-044"></a>
## IT-CMT-044 — Sign-off signs the commit, never the message field

**Where:** `tests/integration/default/message-generate.test.ts:439` · **Covers:** REQ-CMT-044

Real VS Code and git, through the message view's page messages. With the default settings a commit's message is the subject alone and the box is unticked. One click on the box: the commit's message is the subject and exactly one `Signed-off-by:` with git's committer identity, and no text the view showed had the trailer; two clicks: none. With `gongjubao.signOffCommits` set for the workspace, the box starts ticked and the commit carries the trailer, the field clean. each red on main 8fec6b80 first: with only `git.alwaysSignOff` set the box stays off and the commit has no trailer (1A); Amend of a signed-off commit with the setting off shows the subject without the trailer and the box off, and the amended commit has none (2A), while with the setting on the box is ticked and the amended commit has exactly one (green on main too); a message typed with the user's own trailer and committed, brought back with Up (`history`, `older`), comes in without it, the box off, and commits without it; Insert from History (the quick pick stubbed to take the newest) of a commit signed off by `Robert Meier` comes in and commits without the line; a draft holding a `Robert Meier` and the user's own trailer loses both when the tab opens (`gongjubao.openCommitMessage`), and commits without them (3A). Red first on the old code: the field showed the trailer, and Amend showed it in the field.

<a id="it-cmt-054"></a>
## IT-CMT-054 — the CRLF warning does what its buttons say

**Where:** `tests/integration/default/crlf-guard.test.ts:19` · **Covers:** REQ-CMT-054

Real VS Code against the scratch repository. A file is staged with CRLF while `core.autocrlf` is off, then the setting is turned to `input`, so the index holds CRLF that the repository says should be LF; an unstaged edit is left on top. The test answers the warning each way and reads the result from git: the dialog's own buttons are **Fix and Commit** and **Commit As Is** with no second Cancel; dismissing it leaves `HEAD` where it was; Commit As Is commits the CRLF blob; Fix and Commit commits `one\ntwo\n` while the working-tree file keeps its CRLF and the unstaged edit stays out of the commit. Before the fix the first and last cases failed: the dialog showed Commit As Is and a Cancel that committed. with 300 more files staged, the **Commit** progress is shown before git runs anything, and no git run names one of those files (on main the CRLF check ran `show` and `check-attr` for each, 600 runs), while still offering the warning for the CRLF file. With a recording review page at level `some`, no progress is up while the page is open or while the CRLF warning asks (counted against the extension's own progress task, read a turn after the modal or page is asked, since `pause` ends the task and asks in the same turn), the progress is not put up again after Cancel on the CRLF warning, and it is down after Cancel on the page, after an error (said as the one sentence "Could not commit: the page broke.", no doubled stop, no second line), after the commit, and after a refusal.

Two more cases: with a binary `img.png` and a latin-1 `latin1.txt`, both staged with CRLF bytes, *Fix and Commit* must commit the PNG byte for byte and the latin-1 file with only its CRLFs made LF (on main the blobs were decoded as UTF-8 and written back with U+FFFD); and with `.git/objects` read-only, so `hash-object -w` fails, nothing is committed, the staged content is unchanged, and "Fix and Commit stopped" is said. At review level `all`, two CRLF files staged and the second file's `hash-object` page cancelled (the reviewer seam, after the first file's two pages are approved): nothing is committed, exactly one file is restaged with LF, no *could not be rewritten* is said, and the information names it: *Fix and Commit was cancelled, and nothing was committed; already restaged with LF: <file>.* (rvwcancel2; it said *… could not be rewritten ()* before). With `warnAboutLargeFilesMb` at 0.000001, choosing *Fix and Commit* and then dismissing the large-file guard must commit nothing and leave the staged blob as it was (review 8 of rewritesafe; before, the index was rewritten before the later guards).

```mermaid
flowchart TD
  A["Stage a CRLF file, then set core.autocrlf=input"] --> B["Commit"]
  B --> C{"CRLF warning"}
  C -->|"dismissed"| D["HEAD unchanged"]
  C -->|"Commit As Is"| E["HEAD:file is CRLF"]
  C -->|"Fix and Commit"| F["HEAD:file is LF, working tree still CRLF, unstaged edit not committed"]
```

A staged file that has a filter keeps its bytes on Fix and Commit, and the ordinary file beside it gets LF.

<a id="it-cmt-015"></a>
## IT-CMT-015 — the Commit window title bar

**Where:** `tests/integration/default/view-commands.test.ts:21` · **Covers:** REQ-CMT-015 (the Tests line that lists it); the file's `@covers` is REQ-CMT-021, REQ-CMT-015, REQ-TW-010, REQ-TST-054. Until 2026-10-08 this block was titled IT-CMT-060 and traced to REQ-CMT-060 (Rollback)

Real VS Code. Drives the commands behind the Changes view title bar and reads the answer from git or the tree. **Stage All** stages a tracked change and a brand-new file (checked with `git diff --cached`). **Stage All Tracked** stages only the modified tracked file and leaves the untracked one as `??`. **Unstage** moves a staged row back (cached diff empty). **View as List** removes directory nodes, the menu then shows **View as Tree** instead, and that restores the tree. **Show Ignored Files** adds an ignored file to the tree, the menu then shows **Hide Ignored Files** instead, and that hides it. The titles are read as a menu shows them: the manifest's items in the view's title menu whose `when` holds over the published context keys (`shownTitles`, DESIGN.md D12). Neither Rollback nor a multi-file selection is exercised by this block, so the acceptance of REQ-CMT-015 (select five files, Rollback reverts all five) is still untested; the block is listed under REQ-CMT-015 only because the file's `@covers` names it (see the reviewer notes).

```mermaid
flowchart LR
  A["Create tracked edit and new file"] --> B["Stage All"]
  B --> C["git diff --cached lists both"]
  A --> D["Stage All Tracked"]
  D --> E["Only the tracked file is staged"]
```

**Rollback on a multi-selection** (REQ-CMT-015's acceptance): six committed files are edited; **Rollback** called as VS Code calls a tree command on a selection — the clicked row and the five selected — restores all five and leaves the sixth, and called on the sixth alone restores it. The second argument was ignored until then, so only the view's own selection could make a multi-selection.

<a id="it-cmt-051"></a>
## IT-CMT-051 — the commits that are not the ordinary one

**Where:** `tests/integration/default/commit-variants.test.ts:48` · **Covers:** REQ-CMT-045, REQ-CMT-051, REQ-CMT-057, REQ-CMT-058 (the block's `@covers`, with REQ-TST-054; REQ-CMT-051 and REQ-CMT-057 both list it). Until 2026-10-08 this block was titled IT-CMT-071, traced to REQ-CMT-070, and its comments named REQ-CMT-041/042

Real VS Code. Two cases added 2026-10-09 drive the refusals through the real command with `showErrorMessage` captured: with a message typed and nothing staged, Commit shows exactly *Nothing is staged, so there is nothing to commit. Stage a change, or choose Commit Empty.* and HEAD does not move (the acceptance of REQ-CMT-051); with an empty message as well, the only message shown is *A commit message is required.*, which is REQ-CMT-058's order (trust, then message, then contents). The untrusted branch of that order is not driven here (the test host is trusted). **Commit Empty** with a typed message creates a new commit whose tree equals its parent's. **Commit without Running Hooks** gets past a `pre-commit` hook that exits 1: the control first proves a plain `git commit` is refused by that hook, then the command commits with the typed message. These are variants of single-repository commit: Commit Empty is the opt-in of REQ-CMT-051 and no-verify is REQ-CMT-057. Together the cases cover the refusal of an empty commit by default and the order of the checks. Two cases added for turn Amend on through `gongjubao.toggleAmend` (the control: the message view reports it on), set the message through the view and run Commit with errors captured: with nothing staged (after a commit of the case's own) the amend goes through with nothing told, HEAD gets the new subject and the same tree; and after a commit that adds `undone.txt` with its removal staged, the amend goes through, HEAD's parent is unchanged (amended, not committed on top) and HEAD's tree equals its parent's. Amend is turned off again afterwards if it was left on. Both cases assert that the root commit is unchanged: amending reset's seed makes a new root, and every later reset went back to it, so main no longer matched the scratch remote (IT-BRN-031 and IT-APL-002 failed after these cases in a full-label run, then 3 of 3 green with them). On the code before the fix the first was refused with *Nothing is staged* and the second by git (*would make it empty*).

```mermaid
flowchart TD
  A["Message typed, nothing staged"] --> B["Run Commit, capture the error"]
  B --> C{"Told: Nothing is staged, and HEAD unchanged?"}
  C --> D["Message empty, nothing staged"]
  D --> E["Run Commit, capture the error"]
  E --> F{"Told only: A commit message is required?"}
  F --> G["Install pre-commit hook that exits 1"]
  G --> H["Plain git commit is refused"]
  H --> I["Type message, run Commit without Running Hooks"]
  I --> J{"HEAD moved with the message?"}
  J -->|"yes"| K["Pass"]
  J -->|"no"| L["Times out"]
```

<a id="it-cmt-078"></a>
## IT-CMT-078 — Commit and Push fans out (comment only)

**Where:** `tools/multi-commit.test.mjs:13` (a header comment) · **Covers:** REQ-CMT-075

No test block exists. The header comment of `tools/multi-commit.test.mjs` records that REQ-CMT-075 is implemented in an adapter that imports `vscode` (`src/commit/execute.ts`), that tier 1 cannot reach it, and that `IT-CMT-078` and `IT-SYN-042` do not exist. The `@covers REQ-CMT-075` tag is left in the file deliberately as a visible gap. Treat this as a planned test that is not implemented.

<a id="it-cmt-040"></a>
## IT-CMT-040 — a recent message, inserted

**Where:** `tests/integration/default/editor-commands.test.ts:87` · **Covers:** REQ-CMT-040

Two commits, "older subject" (with a body) and then "newer subject". With the commit message editor open, **Insert Message from History** with nothing picked leaves the message as it was (the control). Picking "older subject" from a list that offers the newer one first replaces the message with the older commit's full message, subject and body. A second case types two messages into the message view and runs Commit after each with nothing staged (refused, errors captured), types a draft, then sends the page's `history` message: `older` shows the second message, `older` again the first, and `newer` twice brings back the draft. On the code before the fix the first step left the draft.

<a id="it-cmt-043"></a>
## IT-CMT-043 — typing survives the save that follows it

**Where:** `tests/integration/default/editor-commands.test.ts:311` · **Covers:** REQ-CMT-043

Real VS Code. With `files.trimTrailingWhitespace`, `files.trimFinalNewlines`, `files.insertFinalNewline` and `editor.formatOnSave` on in the user's global settings (not language-specific), the message editor (language id `git-commit`, asserted) gets `Fix the ` followed by two newlines. The control: the text is in the document and not yet saved. Once the debounced save has run (the document is clean again), the document and the file on disk are still exactly what was typed. Then the precedence is read back: each setting is on for the user and off for `git-commit`. On the code before the fix the save left `Fix the` and one newline.

<a id="e2e-cmt-043"></a>
## E2E-CMT-043 — typing into the commit message like a person

**Where:** `tests/ui/message-typing.test.js:96` · **Covers:** REQ-CMT-043

A real window, real key presses one at a time with 50 to 110 ms between them. Run twice: with VS Code's defaults, and with trim trailing whitespace, trim final newlines, insert final newline and format on save on in the workspace's settings. The message is cleared by keys (the control: it reads back empty), then typed: a word with a trailing space, two spaces in a row, two Enters, a body line and blank lines; focus goes to the Explorer, to the Git panel, and away from the window (blur, minimise, restore), back to the message tab each time, with more typing after each; a line copied from another editor is pasted. After every step, at once and again after a pause longer than the save's debounce, the rendered text and the status bar's caret are exactly what was typed; at the end the message file on disk is too. Under the off-screen display no other application takes the focus, so the window's own blur, minimise and restore stand in for switching windows. On the code before the fix the second run failed at the first pause: `Fix the parser ` became `Fix the parser`, and the next word was glued on (`Fix the parserso`). A last step types Enter right after words the message already holds (*line*, then *the par*): with quick suggestions on for `git-commit`, Enter accepted the suggested word and no line was started (`last linethe parser`, both runs); in the gate's order the first of the two Enters after *stay* once replaced *stay* with *stay* (1 run in 5 of the main window's suites up to this one).

```mermaid
flowchart LR
  A["Open Commit Message"] --> B["Type with pauses"]
  B --> C["Focus elsewhere and back"]
  C --> D["Paste"]
  D --> E["Text, caret and file as typed"]
```

<a id="it-cmt-047"></a>
## IT-CMT-047 — the signing status, from real config

**Where:** `tests/integration/default/editor-commands.test.ts:154` · **Covers:** REQ-CMT-047

**Show Signing Status** with no signing configured says "Commit signing with GPG key is not configured" with the button "Open .git/config (commit.gpgsign)" (the control). After `commit.gpgsign=true`, `gpg.format=ssh` and `user.signingkey=/keys/test.pub` in the repository's config it says "Commits are signed with SSH key: /keys/test.pub" with the button "Open .git/config (user.signingkey)". The three keys are unset after the case.

<a id="it-cmt-080"></a>
## IT-CMT-080 — amend and sign-off are toggles on the message

**Where:** `tests/integration/default/editor-commands.test.ts:17` · **Covers:** REQ-CMT-044, REQ-CMT-045, REQ-TST-054

Real VS Code. A sign-off typed into the message before Sign Off has ever run is offered as **Remove Sign-off** (the identity is read when the message opens), which takes it out (first in the block, since the editor keeps the identity afterwards). **Add Sign-off** turns sign-off on without writing a line into the message editor (control: no trailer beforehand), the menu then offers **Remove Sign-off**, which turns it off. **Amend Last Commit** loads HEAD's subject into the message editor, the menu then offers **Stop Amending**, which removes it again. The titles are read as a menu shows them: the manifest's items in the view's title menu whose `when` holds over the published context keys (`shownTitles`, DESIGN.md D12). The second case does not type anything first, so it does not test the restore-what-you-typed rule (that is UT-CMT-045).

```mermaid
flowchart LR
  A["Open Commit Message"] --> B["Toggle Sign-off"]
  B --> C["Remove Sign-off offered, no trailer in the text"]
  C --> D["Toggle Sign-off again"]
  D --> E["Add Sign-off offered"]
```

<a id="e2e-cmt-095"></a>
## E2E-CMT-095 — Resume and Continue on a reviewed commit's page, in three themes

**Where:** `tests/ui/review-hooks.test.js:45` · **Covers:** REQ-CMT-095

A rendered window at review level `some`, in Default Dark Modern, Default Light Modern and Default High Contrast, Commit clicked in the Message view once `e2e095.txt` shows under Staged. With a passing pre-commit: Resume is shown as the live primary with a coloured disc not Cancel's, Continue held with "Resume runs the hooks first" and the sentence naming pre-commit; a click on Resume ends with the passed banner (a coloured edge), pre-commit, prepare-commit-msg and commit-msg done (hooksfix: all three events run), Resume gone and Continue live and primary; Cancel. With a failing pre-commit: the failed banner, pre-commit failed and the other two skipped, Continue held with "A hook failed: the commit cannot continue", and a click on it does not start the page working; Cancel; nothing committed. Not shown failing first on the base (the page there has no hooks step, so the suite would stop at its first wait).

<a id="e2e-cmt-084"></a>
## E2E-CMT-084 — the message view in a rendered window

**Where:** `tests/ui/message-view.test.js:64` · **Covers:** REQ-CMT-084, REQ-CMT-040, REQ-CMT-094

A real window. The Commit container's sections read Changes, Compare, Message, History, with Message expanded. It runs after E2E-DIF-114 in the same window, so a comparison opened and closed must leave Message its size (249 px when the Compare view was shown by a `when`). The Message pane's body is at most 140 px and the page fits it without scrolling (249 px before `initialSize`). The field has no resize grip (`resize: none`). The field has an edge in a theme that sets no `input.border`: in Dark+ the webview has no `--vscode-input-border` (the control) and the field's 1 px border is not transparent (mixed from the input's own colours; red first, `rgba(0, 0, 0, 0)`), and in Dark 2026, which sets one, the border is the theme's `input.border`. It saves shots of the field in Dark+ (`cmt084-msgbox-darkplus.png`) and in three themes (`cmt084-msgbox-*.png`). Real key presses type a two-line message into the field; the subject length reads 15, and the page's controls read More Generate Actions, its menu's Select Model… and Default Prompt…, Amend, Sign-off, Commit, More Commit Actions, then the menu's Commit and Push and Commit and Force Push (with Lease)…. After **Developer: Reload Webviews** the field holds the same text. with nothing staged in the scratch repository (the control), a message is set and **Commit** clicked, which is refused (HEAD unchanged); then `the draft` is typed and the real Up key shows the refused message and Down brings back `the draft`. With the page's key handler removed the Up step times out. the field is at least three lines high, the row sits right under it and reaches the bottom of the view, Generate's split sits 4 px in from the field's top right corner and the text keeps 45 px clear of it; Enter on the caret opens the menu above the button with the focus on Commit and Push, the force item is off with "main is a protected branch" (the scratch repository is on `main`), Down moves to it, Escape closes the menu and gives the caret the focus back; it saves shots of the open menu in three themes (`cmt129-menu-*.png`). Enter on Generate's caret opens its menu below it with Select Model… and Default Prompt…, the focus on the first, the caret at the sparkle's right; Escape closes it and gives the caret the focus back; it saves shots of the open menu in three themes (`cmt155-menu-*.png`); Down and Enter on Default Prompt… open the Settings editor with `@id:gongjubao.commitMessagePrompt` in its search. with no chat model in the test window, Generate is `aria-disabled` with a tooltip saying no language model is available; host messages dispatched in the page stream a part into the field and then replace the text, and the undo VS Code's Ctrl+Z runs in a webview (`execCommand('undo')`, which the workbench posts to the frame it last saw focused) gives back the text typed before; with the page's insertText swapped for a plain assignment it does not (the control). for Commit's caret and Generate's, a real click opens the menu, the webview has the focus (the control), a real click on the editor area outside the webview takes it (`document.hasFocus` false, the second control), and the menu is hidden within 5 s with the caret's `aria-expanded` false. The page's events during that click are logged: `blur` and `focusout` on the focused item, then `blur` on the window, and no pointer event. Red on the old page (both menus stayed open). A case per caret: the menu has an accessible name, a second real click on the caret closes it (`aria-expanded` false, the focus on the caret) rather than opening it again, and Tab in the reopened menu closes it and gives the caret the focus back. Red on 8d0c77a9 (no name; the toggle was not reached). with the error box shown, in Default Dark Modern, Light Modern, High Contrast and High Contrast Light, its links read Retry, Select Commit Message Model… and Show Log, each drawn in the box's own colour, underlined, at a contrast of at least 4.5 against the box's fill laid over `sideBar.background`; a screenshot in Light Modern (`cmt084-error-links-light.png`). Red with the new rule left out (the links `rgb(77, 170, 252)`, the theme's link colour, not underlined, in Dark Modern). The teardown empties the field, so later suites start with no draft.

```mermaid
flowchart LR
  A["Open Commit container"] --> B{"Changes, Compare, Message, History; Message expanded?"}
  B -->|"yes"| C["Type a message"]
  C --> D["Reload webviews"]
  D --> E{"Text still there?"}
```

<a id="e2e-cmt-022"></a>
## E2E-CMT-022 — clicking the comparison menu (comment only)

**Where:** `tests/integration/default/comparison-menu.test.ts:16` (comment in the IT-CMT-022 header) · **Covers:** — (not traced)

No test block exists. The header of the IT-CMT-022 suite says that what remains unexercised is the click on the menu itself in a real window, and that this is E2E-CMT-022's job. It is a planned UI test.

<a id="ut-cmt-101"></a>
## UT-CMT-101 — the two layouts

**Where:** `tools/changes.test.mjs:338` · **Covers:** REQ-CMT-101

`buildTree` with `layout: 'sections'` (B) puts Staged, Unstaged and Unversioned Files at the top and under each a root per repository with rows in that section, in the order given (the Repositories view's, by label), the section counts over every repository; with `layout: 'repositories'` (A) a root per repository at the top and its own sections under it, the counts per repository, and a file staged and changed again counted twice on the root. Every id is unique and stable in both layouts, and file and folder ids are the same in both, so their folding carries over a switch. View as List keeps the roots. Staged's line is drawn once under it in B and in each repository in A (`dividers`). On main it fails: there is no layout and no root row.

<a id="it-cmt-101"></a>
## IT-CMT-101 — the layout switch in a multi-root window

**Where:** `tests/integration/multi-root/changes-roots.test.ts:22` · **Covers:** REQ-CMT-101

Multi-root, changes in two of the three repositories. `changes.groupByRepository` no longer exists and `changes.layout` defaults to `sections`. Show Sections First gives the sections at the top with a root under each for the two repositories with changes, none for the third, and the section counts over both. The `…` menu offers the other layout only, on the setting. Show Repositories First writes the setting to the user settings and puts a root per repository at the top with its own sections and their counts; the page draws its slot and count. Stage on one root stages that repository's file and leaves the other repository's untracked. On main it fails: the commands do not exist.

<a id="e2e-cmt-101"></a>
## E2E-CMT-101 — the layouts as drawn

**Where:** `tests/ui/changes-roots.test.js:76` · **Covers:** REQ-CMT-101

scratch with `nested-sdk` nested in it, changes in both. In B the page draws Staged with the `nested-sdk` root, then Unversioned Files with `nested-sdk` and `workspace`; after Show Repositories First from the Command Palette, the two roots at the top with their sections, the root's count every change of the repository. Screenshots of both in Dark Modern, Light Modern and High Contrast (`.vscode-test/screenshots/changes-roots-<b|a>-<theme>.png`). On main it fails: no root row is drawn.

<a id="ut-cmt-102"></a>
## UT-CMT-102 — the root row's content

**Where:** `tools/changes.test.mjs:395` · **Covers:** REQ-CMT-102, REQ-GIT-038

One root with one repository with changes, none for a repository without; the branch in words (*(main)*, *(a1b2c3d, detached)*, *(main, no commits yet)*, *(rebasing release/2.4)*); `↓` behind and `↑` ahead only with an upstream and only when not 0; the words a screen reader hears, with the section's count under a section. During a rebase, HEAD is detached, so the branch comes from the operation header: *(rebasing release/2.4)*, *rebasing release/2.4* for a screen reader, and the tooltip line *Rebasing release/2.4 onto main, 2 of 5*. This case was red with *(rebasing a1b2c3d)*. The tooltip lines are the design's: *On main, tracking origin/main*, *No upstream branch*, *Detached at a1b2c3d* and *No commits yet*, then *2 behind, 1 ahead · 5 changes*. `rootIcon` gives the Repositories view's icons, with a stalled status as `warning`. `branchWords` gives *a1b2c3d, detached*, and `src/views/repositories.ts` must use `rootIcon`, `branchWords` and `rootTracking`. These cases were red before those functions existed. Holds UT-CMT-076. On main it fails: `roots.ts` does not exist.

<a id="it-cmt-102"></a>
## IT-CMT-102 — a root's name and fold

**Where:** `tests/integration/multi-root/changes-roots.test.ts:22` · **Covers:** REQ-CMT-102

Multi-root, repositories first. The root's accessible name is its label, branch and change count, and no file row's name contains a repository's label. A root folded through the page stays folded, with no row drawn under it, after a file changes and the repositories are read again. In a merge stopped on a conflict in the third repository, sections first (B): the operation header's page row has the prefix *docs:* and the repository's slot, so the page draws the name in its colour and the bar; its name starts with the label. Repositories first (A): the header is the first row under its root, with no prefix. Red with the name at the end of the description and no slot. The merge is aborted and the branches deleted afterwards. On main it fails: there is no root row.

<a id="e2e-cmt-102"></a>
## E2E-CMT-102 — a root as rendered

**Where:** `tests/ui/changes-roots.test.js:107` · **Covers:** REQ-CMT-102

With changes in scratch only: one root, under its section, named `workspace`, its branch as the description, the count 40 at the right, its accessible name with the section's count; its name and icon in one colour that is not the text's; no file row's description or name says a repository. On main it fails: no root row.

<a id="ut-cmt-103"></a>
## UT-CMT-103 — one colour per repository from one function

**Where:** `tools/changes.test.mjs:463` · **Covers:** REQ-CMT-103

`repositoryColour(slot)` gives the slot's `charts.*` id and `repositoryColourVar(slot)` the same colour as a CSS variable with the foreground as its fallback, a distinct one per slot. The palette is not exported, no `.ts` file under `src/` but `identity.ts` names a `charts.*` colour, and the Repositories view, the Log, the Changes page and the Changes tree call the functions. On main it fails: the functions do not exist and the palette is exported.

<a id="e2e-cmt-103"></a>
## E2E-CMT-103 — the same colour in three views

**Where:** `tests/ui/changes-roots.test.js:173` · **Covers:** REQ-CMT-103

In Default Dark Modern, Default Light Modern and Default High Contrast: each repository's root name, icon and bar in the Changes view, its name and bar in the Log's Repository column, and its name and icon in the Repositories view compute to one colour, and the two repositories' colours differ. On main it fails: the Changes view has no root and the Log's name is in the description colour.

<a id="ut-cmt-104"></a>
## UT-CMT-104 — the bar's runs and the pinned rows

**Where:** `tools/changes.test.mjs:487` · **Covers:** REQ-CMT-104, REQ-CMT-105

`rootIndexes` gives each row the root it is in: one unbroken run from a root to its last row, none for a section in B or an operation header. `pinParents` (`src/core/tree-page.ts`) gives each row the pinnable row that holds it, one number a row, and `pinAt` walks that to the rows pinned above it: the root, and in B its section too. On main it fails: `roots.ts` does not exist.

<a id="e2e-cmt-104"></a>
## E2E-CMT-104 — the bar as drawn

**Where:** `tests/ui/changes-roots.test.js:150` · **Covers:** REQ-CMT-104

In A and in B: every row from a root to its last row has a 3 px bar at x = 0 in the root name's colour, each row's top is the bottom of the row above (no gap), and the left padding is the row's level indent; in B a section row has no bar. On main it fails: no bar.

<a id="e2e-cmt-105"></a>
## E2E-CMT-105 — the pinned root

**Where:** `tests/ui/changes-roots.test.js:216` · **Covers:** REQ-CMT-105

In A and in B, `nested-sdk`'s longest root: scrolled 10.5 rows into it, its pinned copy is at the top (in B under its pinned section) and hidden from a screen reader; half a row before its last row leaves, the copy is 11 px higher; a click on the copy's label focuses the real root and scrolls it to just under the pins above it. On main it fails: nothing is pinned.

## Planned tests, not implemented

Test IDs named by the requirements that exist nowhere in the code as a test title. IDs documented above as comment-only (IT-CMT-078, E2E-CMT-022, UT-CMT-012) are also not implemented as tests. Unit tests for some of these requirements do exist under their own `UT-` IDs above; the row says where.

| ID | Requirement | What it would test |
|---|---|---|
| IT-CMT-001 | REQ-CMT-001 | Type a message, switch to the editor, reload the window, and find the message intact. |
| E2E-CMT-002 | REQ-CMT-002 | Message editor above the changes tree with an adjustable, persisted split. |
| IT-CMT-003 | REQ-CMT-003 | Selecting a file shows its diff in a preview pane with configurable placement. |
| IT-CMT-010 | REQ-CMT-010 | Changes in a repository and in a nested one appear at real paths, each under its own root row, and no row carries a repository name. |
| IT-CMT-016 | REQ-CMT-010 | Same unified-path behaviour across repositories (also referenced by REQ-GIT-030, REQ-GIT-033, REQ-TW-004): each root open, its files in view. |
| IT-CMT-011 | REQ-CMT-011 | Every status carries a badge, distinguishable with colours disabled. |
| E2E-CMT-011 | REQ-CMT-011 | Status badges as rendered in the real tree. |
| IT-CMT-013 | REQ-CMT-013 | A new untracked file is never committed unless ticked. |
| IT-CMT-014 | REQ-CMT-014 | Show Ignored Files reveals ignored files and is off by default. |
| IT-CMT-020 | REQ-CMT-020 | Every inclusion shown in the view is visible in `git status --porcelain=v2` run externally. |
| UT-CMT-023 | REQ-CMT-023 | Unit-level check of per-section checkbox state (a describe in `tools/staging.test.mjs:151` checks it without the ID). |
| UT-CMT-025 | REQ-CMT-025 | Unit check that a row's click command depends on its section. |
| IT-CMT-025 | REQ-CMT-025 | Clicking MAINTAINERS under Unstaged opens index to working, under Staged opens HEAD to index (the third case of IT-CMT-022 checks this without the ID). |
| E2E-CMT-025 | REQ-CMT-025 | The click and the menu in a real window; Show Local Version first, no Show Diff. |
| IT-CMT-031 | REQ-CMT-031 | Select two of five added lines and commit exactly those two. |
| IT-CMT-041 | REQ-CMT-041 | With `commit.template` configured the view pre-fills and the commit excludes `#` lines. |
| E2E-CMT-042 | REQ-CMT-042 | Ruler at the configured subject length and the blank-line hint in the real editor. |
| IT-CMT-045 | REQ-CMT-045 | Type, enable Amend, disable Amend restores the text, in the real editor. |
| IT-CMT-046 | REQ-CMT-046 | With main protected and HEAD pushed the warning appears and names main. |
| IT-RWR-010 | REQ-CMT-046 | Amend warning on a published commit, shared with the rewrite area. |
| IT-CMT-052 | REQ-CMT-052 | Empty or whitespace-only message is refused with the editor focused. |
| IT-CMT-053 | REQ-CMT-053 | Detached HEAD or rebase in progress shows a confirmation naming the state. |
| IT-CMT-055 | REQ-CMT-055 | Large file warning naming the file and its size. |
| IT-CMT-056 | REQ-CMT-056 | Problematic filename warning against a real repository. |
| IT-CMT-057 | REQ-CMT-057 | A failing pre-commit hook aborts the commit and its stderr is displayed ([IT-CMT-051](#it-cmt-051) only covers the no-verify side). |
| IT-CMT-058 | REQ-CMT-057 | Hook output is shown in full and not truncated, end to end. |
| IT-ARC-042 | REQ-CMT-058 | In an untrusted workspace commit is disabled rather than run with --no-verify. |
| IT-CMT-061 | REQ-CMT-060 | Rollback of a modified and an added file; the added file is deleted only with the option checked. |
| IT-CMT-062 | REQ-CMT-061 | Rollback never proceeds without a confirmation stating the file count. |
| E2E-CMT-070 | REQ-CMT-071 | The commit button or summary reads as a multi-repository action. |
| IT-CMT-073 | REQ-CMT-072 | With a failing pre-commit hook in repo B, repo A still commits and B is reported with its hook output. |
| IT-CMT-074 | REQ-CMT-072 | Deterministic commit order, innermost first. |
| IT-CMT-075 | REQ-CMT-073 | A three-repository commit produces one notification with three rows. |
| IT-CMT-076 | REQ-CMT-074 | Amend with two repositories where one HEAD is protected is refused and names it (not to be confused with UT-CMT-076, which is the repository badge test). |
| IT-CMT-077 | REQ-CMT-074 | Per-repository options resolve per repository. |
| IT-SYN-042 | REQ-CMT-075 | Commit and Push across two repositories with one remote unreachable; the other still pushes (also named in a comment in `tools/multi-commit.test.mjs:14`). |

<a id="ut-cmt-082"></a>
## UT-CMT-082 — hidden changes

**Where:** `tools/hidden-changes.test.mjs:12` · **Covers:** REQ-CMT-082

The list is `info/gongjubao-hidden`, one path per line, blank and `#` lines ignored. A folder entry (`build/`) hides everything under it and not `buildx/` or `build` itself; a file entry hides that file only. Adding a path appends a line once, removing one leaves the other lines (comments included). Hidden paths become `:(exclude,literal)<path>` pathspecs (a folder without its slash) for Stage All and Stash All, whose `stashPathsArgs` puts them after `--`. The texts: *3 hidden*, *3 hidden changes were not committed.*, *1 hidden change was not committed.*, *2 hidden changes were not stashed.*, and the refusal *Commit was not started: 2 hidden changes are staged, and Commit leaves hidden changes out. Unstage or unhide them first.* (and its singular). A name with `\n` or `\r` in it leaves the list as it is (red before: the rest of the name was an entry of its own).

<a id="e2e-cmt-082"></a>
## E2E-CMT-082 — Unhide with the eye button brings the change back into the tree

**Where:** `tests/ui/hidden-changes.test.js:34` · **Covers:** REQ-CMT-082

in the real window, as a user does it: a changed `hid/unhide-eye.txt` is a row in Changes (the control), **Hide from Changes** from its row's menu takes it out, **Hidden Changes…** lists `hid/unhide-eye.txt`, and the eye button on that row (shown on hover) puts the row back in Changes with nothing reloaded or rescanned. It passed at once: the report was not reproduced in tier 3 either (nor in IT-CMT-082).

<a id="it-cmt-082"></a>
## IT-CMT-082 — hidden changes

**Where:** `tests/integration/default/hidden-changes.test.ts:16` · **Covers:** REQ-CMT-082

Asserted against git and the list file. Hide from Changes on the `build` folder row takes `build/a.js` out of the tree (it was a row, the control) and leaves `README.md`, counts 1 hidden, writes `build/\n` to `.git/info/gongjubao-hidden`, leaves `git status` as it was and sets `gongjubao.hasHiddenChanges`. Hidden Changes (a stand-in quick pick) is titled *Hidden Changes — …*, prompts *Select a path to unhide it*, lists `build/` as *1 change*, and its Unhide button empties the list and brings the row back, read from the tree as it is, nothing rescanned (the report not reproduced; see also E2E-CMT-082). The list file written outside VS Code (no editor, no save) hides `build/a.js` and, emptied, brings it back (the triage's gap: red first, only a save in an editor was noticed; now a watcher on each repository's list file). With 2 visible and 3 hidden changes, Stage All stages the 2 only and Commit commits the 2 and says *3 hidden changes were not committed.*; with a hidden change staged, Commit commits nothing and says why. Stash All stashes the 2, leaves the 3 changed and says *… 3 hidden changes were not stashed.* Hide from Changes on a folder named `build.log`, a line break, `src` writes no list, warns *Not hidden: build.log\nsrc/. A name with a line break cannot be in the list.*, and the changed `src/main.js` stays a row (red before: the list had the entry `src/`).

<a id="ut-cmt-100"></a>
## UT-CMT-100 — the activity bar counts changes as Source Control does

**Where:** `tools/branch-link.test.mjs:91` · **Covers:** REQ-CMT-100

Pure check of `changeCount`: over two repositories, a staged file counts 1, staged and changed again 2, untracked 1, conflicted 1, ignored 0, added and then deleted in the working tree 2; no repository counts 0. The manifest declares `gongjubao.changeCount` in the Commit container with `when: false`.

<a id="it-cmt-100"></a>
## IT-CMT-100 — the count follows the repositories

**Where:** `tests/integration/multi-root/branch-on-remote.test.ts:104` · **Covers:** REQ-CMT-100

Multi-root. With every repository clean the count view has no badge; an untracked file in `app` and a file staged and changed again in `sdk` make it 3; cleaning both takes the badge away. On main (measured) it fails: there is no such view.

<a id="e2e-cmt-100"></a>
## E2E-CMT-100 — the Commit icon shows the count

**Where:** `tests/ui/change-count.test.js:29` · **Covers:** REQ-CMT-100

The rendered activity bar with Explorer shown and the Commit container closed: once the number on the Commit icon (`.badge-content`, 0 when none is shown) has settled, an untracked file in the scratch repository raises it by one, and deleting the file takes it back. On main (measured) it times out waiting for 0 to become 1.

<a id="ut-cmt-106"></a>
## UT-CMT-106 — the Changes file filter

**Where:** `tools/path-filter.test.mjs:15` · **Covers:** REQ-CMT-106

Pure, on `src/core/changes/path-filter.ts`. A pattern without a slash matches each name of the path, one with a slash the path from the root, plain text a part of the path, a comma separates several, and case does not count. The characters of a regular expression and an open bracket are themselves. The counts: *2 of 4 files*, *2 staged files hidden*. Stage All takes the shown files with something to stage, Stage All Tracked no unversioned one. The empty page says *No files match the filter. It hides 3 changed files.* with *Clear Filter*. The page's message is text of at most 200 characters, or null. Forty stars against 10 000 paths end within the bound, which a backtracking matcher does not reach.

<a id="it-cmt-106"></a>
## IT-CMT-106 — the Changes file filter

**Where:** `tests/integration/default/changes-filter.test.ts:15` · **Covers:** REQ-CMT-106, REQ-CNF-005

Two staged, two changed and two unversioned files, a `.lst` and a `.java` of each, read back from git. With `*.lst`: each section lists its `.lst` file and the strip says *Filtered: 3 of 6 files, 1 staged file hidden*; Stage, Unstage, Rollback and Delete on a section row change only that file; Stage All stages the shown files and says how many it left; Stash All (Filtered) stashes the shown files and says its name in the question, and an empty filter field does not change the name; Hide from Changes on a folder row writes the shown file, not the folder; Commit commits both staged files. In a merge whose conflicted file the filter hides, Resolve Conflicts still opens the merge view. With the rules for Stage All, Stash All, Hide from Changes and Resolve Conflicts taken out, those four cases fail; with a filter that filters nothing, seven of nine fail. The filter stays on over a refresh, and Clear Filter on the empty page ends it. The command opens an empty field, and a new page is given the text. Filter by Conflicted File follows the same rule: Stage All asks about the conflict markers, stages only the conflicted file and says that 3 files were left; Stash All with no conflicted file stashes nothing. A renamed file is found by its old name, and Unstage on the section takes both names out of the index.

<a id="e2e-cmt-106"></a>
## E2E-CMT-106 — the Changes file filter

**Where:** `tests/ui/changes-filter.test.js:56` · **Covers:** REQ-CMT-106

The real window and keyboard. Ctrl+F on the rows opens the field with the focus, `*.lst` leaves two of four files and the strip names the hidden staged one, uncut, with the field, the strip and the rows one under the other; Ctrl+F again goes back to the field, Down to the rows, and Escape there shows every file with the focus on the list. The title bar's icon opens the field too, text that matches nothing shows the empty page with *Clear Filter*, and Escape in the field closes it. Red first: the key did nothing while only the manifest had it, and Escape over the empty page left the focus on no element. Screenshots: `.vscode-test/screenshots/cmt106-filter-*`, `cmt106-empty-*`.

<a id="ut-cmt-110"></a>
## UT-CMT-110 — the marks of Always Take Incoming

**Where:** `tools/incoming-marks.test.mjs:19` · **Covers:** REQ-CMT-110, REQ-SYN-044

Pure, on `src/core/changes/incoming.ts`. The list gives back each name that it can hold, also one that starts with `:` or `#` or has a space at an end, and refuses one with a line break. A file mark is the whole path, a folder covers all in it, case counts, and a pattern covers a folder only when it covers all in it. Adding and removing a mark keeps the user's own lines. The messages name each file, and say which had nothing to copy. A hundred patterns and 200 paths compile a hundred patterns. A typed text is split at its commas.

<a id="it-cmt-110"></a>
## IT-CMT-110 — Always Take Incoming on a row

**Where:** `tests/integration/default/take-incoming.test.ts:25` · **Covers:** REQ-CMT-110

Three changed files. Always Take Incoming on a row writes one line to `info/gongjubao-take-incoming`, gives the row the sign, its words and the other menu entry, and leaves `git status` as it was; `git add --all` does not take the list. Stop Always Taking Incoming takes the line out. A marked folder gives the sign to each file in it, and taking the mark off one of them says that the mark covered more. A pattern is offered from the row, and an edit of the list from outside shows in the view. An empty input says *Enter a pattern.* A list of more than 64 KB, or behind a symbolic link, means nothing.

<a id="e2e-cmt-110"></a>
## E2E-CMT-110 — Always Take Incoming on a row

**Where:** `tests/ui/take-incoming.test.js:41` · **Covers:** REQ-CMT-110

The real window and its menu. The entry on a file row and on a folder row gives the sign to the rows that the mark covers, inside the row, with a tooltip and words for the screen reader. On a marked row the menu has Stop Always Taking Incoming, which takes the sign off. The sign of a folder is in the column of the files' signs. Update Project with one and with twelve marked files gives the message with their number. Screenshots: `.vscode-test/screenshots/take239-*`.

import * as vscode from 'vscode';
import { safeWindow } from '../notify/messages';
import { access, mkdir, open, readFile, truncate } from 'node:fs/promises';
import { readHeaderLine, replaceHeadWith, resumePointOf, batchWriter } from './index-file';
import { dirname } from 'node:path';
import {
  streamIndexArgs, indexHeaderLine,
  extendIndexArgs, extendIndexStdin, droppedTipsStdin,
  parseIndex, indexAnswers,
  queryIndex, queryIndexText,
  indexingDisabledReason, indexProgress, indexIsStale,
  parseIndexHeader, type IndexHeader, type IndexRecord, type IndexableFilters,
} from '../core/log/commit-index';
import { FILTER_TIME_LIMIT_MS, withinLimit } from './issue-match';
import { read } from '../settings';
import { hiddenRefArgs, isHiddenRef } from '../core/log/filters';
import { message, type Message } from '../core/l10n/message';
import type { GitExecutor } from '../git/executor';
import type { Repository } from '../repository/manager';
// One bridge, not a second copy: `operations` holds them all.
import { abortOn } from '../git/operations';

/**
 * The commit index on disk (REQ-LOG-101, REQ-LOG-102, REQ-LOG-103).
 *
 * The domain half — the record format, the parser, the query, the rules about which
 * filters may use it — is `core/log/commit-index.ts`. This is the I/O and the progress
 * reporting, and nothing else decides anything here.
 *
 * **The whole class is optional by construction.** `matching()` returns `null` whenever it
 * cannot answer exactly, and every caller falls back to `git log`. That is REQ-LOG-102
 * held structurally rather than by discipline: there is no path through this file that
 * returns a partial answer as if it were a complete one.
 */
export class CommitIndexer implements vscode.Disposable {
  private records: IndexRecord[] = [];
  private indexing: vscode.CancellationTokenSource | undefined;
  /** Builds run one after another; this is the last one queued, settled either way. */
  private queue: Promise<void> = Promise.resolve();
  /** The newest build asked for, per repository, so an older queued one can stand down. */
  private readonly generations = new Map<string, number>();
  /**
   * What each repository's saved index says about itself, without its records.
   *
   * Held because `build` runs on **every** repository change — a saved index that is still
   * current must be recognised without reading it, and the file is 45 MB. Instrumenting the
   * filter is what surfaced this: `build` was reading the whole index on every change event,
   * and a run that should take thirty seconds did not finish.
   */
  private readonly headers = new Map<string, IndexHeader>();
  /** The tips (joined) whose walk had a commit that could not be read or was too large: the same tips are not walked again. */
  private readonly unreadable = new Map<string, string>();
  /** Per repository, the last regex filter that ran past its time limit: git answers it at once from then on. */
  private readonly slowFilters = new Map<string, string>();
  /** The output channel, for the line about such a commit. */
  output?: Pick<vscode.LogOutputChannel, 'warn'>;

  constructor(
    private readonly storage: vscode.Uri,
    private readonly git: GitExecutor,
  ) {}

  /**
   * Where the indexes are written.
   *
   * Public for `IT-LOG-101`, which **deletes** this directory before building: the defect it
   * covers is that nothing here created it, and a test that ran against an existing one would
   * pass against the defect.
   */
  get directory(): vscode.Uri {
    return this.storage;
  }

  private fileFor(repository: Repository): vscode.Uri {
    // Keyed by the repository's identity rather than its path: two checkouts of the same
    // repository should not fight over one file, and a path is not a legal file name.
    const key = Buffer.from(repository.root).toString('base64url');
    return vscode.Uri.joinPath(this.storage, `${key}.index`);
  }

  /**
   * The index file, read with `node:fs` rather than `vscode.workspace.fs`.
   *
   * This is the difference between REQ-PERF-006 being met and being 10% over, and it is not
   * a small one. Measured in a running host on the 46.8 MB index of the 250 000-commit
   * reference repository: `vscode.workspace.fs.readFile` takes **362 ms** and
   * `fs.readFile` takes **24 ms** — 15×, against a 500 ms budget. The file service is doing
   * provider dispatch, a `Uint8Array` round-trip and its own copies for a path that can
   * never be virtual: `storage` is `ExtensionContext.globalStorageUri`, which is always a
   * local directory this extension owns and nothing else writes.
   *
   * `workspace.fs` stays in use for repository paths, where a virtual file system is a real
   * possibility and correctness beats 300 ms.
   */
  private async readFileFor(repository: Repository): Promise<string> {
    return readFile(this.fileFor(repository).fsPath, 'utf8');
  }

  /** Why indexing is off for this repository, or `null` when it should run. */
  async disabledReason(repository: Repository): Promise<Message | null> {
    return (await this.countAndReason(repository)).reason;
  }

  /**
   * The commit count and whether indexing is off. One `rev-list --count --all` serves both the
   * threshold and the progress total: on `large` each costs about a second, and the build
   * asked twice.
   */
  private async countAndReason(repository: Repository): Promise<{ count: number; reason: Message | null }> {
    const enabled = read<boolean>('log.indexing.enabled') ?? true;
    const threshold = read<number>('log.indexing.maxCommits') ?? 500_000;
    const counted = await this.git.text(
      ['rev-list', '--count', ...hiddenRefArgs(read<boolean>('log.showAgentCheckpoints')), '--all'], { cwd: repository.root },
    );
    const count = Number.parseInt(counted.trim(), 10);
    // An unreadable count is not a reason to index a repository of unknown size; it is a
    // reason to say so. Guessing zero would index a million-commit repository by accident.
    if (!Number.isFinite(count)) return { count: 0, reason: message('The commit count could not be read.') };
    return { count, reason: indexingDisabledReason(count, threshold, enabled) };
  }

  /** Load whatever is on disk. A missing or unreadable file is simply an empty index. */
  async load(repository: Repository): Promise<void> {
    try {
      const text = await this.readFileFor(repository);
      // The first line is the header (tips and completeness); `readIndex` is what reads it.
      const split = text.indexOf('\n');
      this.records = parseIndex(split < 0 ? '' : text.slice(split + 1));
    } catch {
      this.records = [];
    }
  }

  /**
   * Build or extend the index (REQ-LOG-101).
   *
   * Cancellable, progress-reporting and resumable, which the requirement makes MUSTs.
   * Resumable is the one with teeth: the records are written in pages as they arrive, so
   * a cancelled run leaves a shorter index rather than none, and the next run continues
   * from where it stopped instead of starting again.
   */
  /**
   * Build or extend the index, **one build at a time**.
   *
   * Builds are queued, a running one is cancelled, and a queued one is skipped when a newer
   * request for the same repository is behind it. Without the queue two walks run at once —
   * measured on `large`: the build a repository refresh starts and the one asked for directly
   * both get past "cancel the current one" before either has registered, and both walk for
   * 32 s — which, as a walk appends to its file, would interleave two walks' records.
   */
  build(repository: Repository, options: { progress?: boolean } = {}): Promise<void> {
    const generation = this.supersede(repository);
    const run = this.queue.then(() =>
      (this.generations.get(repository.root) === generation ? this.buildNow(repository, options.progress === true) : undefined));
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Cancel the running build and make the queued ones of this repository stand down; the new generation. */
  private supersede(repository: Repository): number {
    const generation = (this.generations.get(repository.root) ?? 0) + 1;
    this.generations.set(repository.root, generation);
    this.indexing?.cancel();
    return generation;
  }

  private async buildNow(repository: Repository, showProgress: boolean): Promise<void> {
    // **The cheapest check first, and the order is the point.** This runs on every repository
    // change, and `disabledReason` spawns `git rev-list --count --all` — about a second on a
    // 250 000-commit repository. Asking that before asking whether there is anything to do
    // put a git command on every change event and hung a tier-2 run that takes 30 s.
    const remembered = await this.rememberedHeader(repository);
    if (remembered?.complete
      && !indexIsStale(remembered.tips, await this.refTips(repository))) return;
    // Resume Indexing walks again, as the user asked for it.
    if (!showProgress && this.unreadable.has(repository.root)
      && this.unreadable.get(repository.root) === (await this.refTips(repository)).join()) return;

    const { count, reason } = await this.countAndReason(repository);
    if (reason) return;

    const currentTips = await this.refTips(repository);
    // From the file, not the remembered one: another window, also one with an older version of the extension, can
    // have written the file since, and a walk that extends or resumes it keeps the records in it.
    // The header line alone; the file is hundreds of MB on a monorepo.
    const known = await this.readHeader(repository) ?? undefined;
    if (known) this.headers.set(repository.root, known);
    else this.headers.delete(repository.root);
    if (known?.complete && !indexIsStale(known.tips, currentTips)) return;

    const cancellation = new vscode.CancellationTokenSource();
    this.indexing = cancellation;

    try {
      // A complete index whose refs only moved forward takes only the new commits.
      if (known?.complete && await this.extend(repository, currentTips, known, cancellation.token)) return;
      // Progress only for the build the user asked for (Resume Indexing); a build a change
      // started runs without it.
      if (!showProgress) {
        await this.walk(repository, currentTips, known, count, cancellation.token, { report: () => undefined });
        return;
      }
      await safeWindow.withProgress(
        {
          location: vscode.ProgressLocation.Window,
          title: vscode.l10n.t('{0} Log Indexing…', repository.identity.label),
          cancellable: true,
        },
        async (progress, token) => {
          token.onCancellationRequested(() => cancellation.cancel());
          await this.walk(repository, currentTips, known, count, cancellation.token, progress);
        },
      );
    } finally {
      // Cleared on a throw too, or the next build cancels a source that is gone.
      if (this.indexing === cancellation) this.indexing = undefined;
    }
  }

  /**
   * The walk as one `git log` process, streamed into the file.
   *
   * It paged with `--skip` — fifty processes, each re-walking everything before its page —
   * kept every record until the end and re-wrote the whole file every tenth page: 62.8 s and
   * 137 MB of heap growth for `large` (measured 2026-10-11), against 28.7 s for git alone.
   * Now records are written as they are parsed, 5 000 at a time, and git is held by the
   * executor's backpressure while a write is in flight, so what is in memory is one chunk.
   *
   * Resumable, as REQ-LOG-101 requires: an unfinished file for the same tips is cut back to its
   * last whole record and the walk continues after it with `--skip`; anything else starts
   * over. The header is written unfinished first and marked complete in place at the end.
   */
  private async walk(
    repository: Repository,
    tips: readonly string[],
    known: IndexHeader | undefined,
    total: number,
    token: vscode.CancellationToken,
    progress: vscode.Progress<{ message?: string }>,
  ): Promise<void> {
    const path = this.fileFor(repository).fsPath;
    await mkdir(dirname(path), { recursive: true });

    let skip = 0;
    const sameTips = known !== undefined && !indexIsStale(known.tips, [...tips]);
    if (sameTips && !known.complete) {
      const point = await resumePointOf(path);
      if (point) {
        await truncate(path, point.bytes);
        skip = point.records;
      }
    }
    this.headers.set(repository.root, { tips: [...tips], complete: false });

    // A fresh file starts with the unfinished header; a resumed one is appended to.
    const handle = await open(path, skip === 0 ? 'w' : 'a');
    if (skip === 0) await handle.write(indexHeaderLine(tips, false));
    let written = skip;
    // One write in flight while git keeps producing; git waits only when a second batch is
    // ready before the first is on disk. Pausing for every write added the write time to git's.
    const writer = batchWriter(handle, (count) => {
      written += count;
      const { done, percent } = indexProgress(written, total);
      progress.report({ message: `${done.toLocaleString('en')} of ${total.toLocaleString('en')} (${percent}%)` });
    });

    let finished = false;
    try {
      const result = await this.git.run(streamIndexArgs(skip), {
        cwd: repository.root,
        signal: AbortSignal.any([abortOn(token), writer.refused]),
        background: true,
        stdin: `${tips.join('\n')}\n`,
        // One call per 64 KiB rather than per pipe read (~128 B on `large`): git's writes then
        // fill whole reads, and the pause per write costs a thousandth as many round trips.
        stdoutChunk: 64 * 1024,
        // A full batch starts its write and hands back the one before it: git waits only
        // while that earlier write is still going.
        onStdout: (chunk) => writer.push(chunk),
      });
      if (!token.isCancellationRequested && result.exitCode === 0) {
        // Only now is the tail a whole record; a cancelled walk's tail is dropped.
        writer.finish();
        finished = writer.whole();
      }
      // Every write that started is on disk before the handle closes, cancelled or not, so
      // the file ends on a whole record.
      await writer.settled();
    } finally {
      await writer.settled().catch(() => undefined);
      await handle.close();
    }
    // A resume counts the records in the file as the commits to skip, so a file without one of them is no start.
    if (!writer.whole()) {
      await truncate(path, 0);
      this.refuse(repository, tips);
    }
    if (!finished) return;
    this.unreadable.delete(repository.root);

    const header = await open(path, 'r+');
    try {
      await header.write(indexHeaderLine(tips, true), 0);
    } finally {
      await header.close();
    }
    this.headers.set(repository.root, { tips: [...tips], complete: true });
  }

  /**
   * The index brought up to `tips` by walking only what they reach and the indexed tips do
   * not, the new records put first (git's log order is newest first, and the Log pages the index in file order). True
   * when it is done, or cancelled with the file untouched; false when indexed commits were dropped (a branch deleted,
   * a rewrite) and the whole index must be walked again, so a dropped commit never answers a filter.
   *
   * Measured on `large` (250 000 commits, 5 000 refs), one ref one commit ahead: the full walk is 29.6–31.1 s of
   * git, this walk 1.07–1.15 s and the dropped-tip check 0.05 s.
   */
  private async extend(repository: Repository, tips: readonly string[], known: IndexHeader, token: vscode.CancellationToken): Promise<boolean> {
    const cwd = repository.root;
    const dropped = droppedTipsStdin(known.tips, tips);
    if (dropped !== null) {
      // A gone tip that git no longer has fails this, which is a rebuild too.
      let counted = '';
      const result = await this.git.run(['rev-list', '--count', '--stdin'], {
        cwd, background: true, signal: abortOn(token), stdin: dropped, onStdout: (chunk) => { counted += chunk; },
      });
      if (result.cancelled || token.isCancellationRequested) return true;
      if (result.exitCode !== 0 || counted.trim() !== '0') return false;
    }
    // The new records go to `<file>.next` as they arrive, and the old body is copied after them a
    // block at a time. Kept until the end, the records a ref move brought were all in memory at once, and one commit
    // over a whole vendored tree is tens of MB; read whole, the old body cost 3-4 times the file.
    let cancelled = false;
    let refused = false;
    const replaced = await replaceHeadWith(this.fileFor(repository).fsPath, async (target) => {
      await target.write(indexHeaderLine(tips, true));
      const writer = batchWriter(target, () => undefined);
      try {
        const walked = await this.git.run(extendIndexArgs(), {
          cwd, background: true, signal: AbortSignal.any([abortOn(token), writer.refused]), stdin: extendIndexStdin(tips, known.tips),
          stdoutChunk: 64 * 1024,
          onStdout: (chunk) => writer.push(chunk),
        });
        refused = !writer.whole();
        cancelled = !refused && (walked.cancelled || token.isCancellationRequested);
        if (refused || cancelled || walked.exitCode !== 0) return false;
        writer.finish();
        refused = !writer.whole();
        if (refused) return false;
      } finally {
        await writer.settled();
      }
      return true;
    });
    if (cancelled) return true;
    if (refused) {
      // The whole walk would meet the same commit. The old file stays: it is stale, so it answers nothing.
      this.refuse(repository, tips);
      return true;
    }
    if (!replaced) return false;
    this.unreadable.delete(repository.root);
    this.headers.set(repository.root, { tips: [...tips], complete: true });
    return true;
  }

  /** No index for these tips, and one line that says so for each repository. */
  private refuse(repository: Repository, tips: readonly string[]): void {
    if (!this.unreadable.has(repository.root)) {
      this.output?.warn(`The commit index of ${repository.root} is not built: a commit cannot be read or is too large. git answers the filters.`);
    }
    this.unreadable.set(repository.root, tips.join());
  }

  /** REQ-LOG-101: indexing can be restarted by hand after a cancellation; the one build that shows its progress. */
  resume(repository: Repository): Promise<void> {
    return this.build(repository, { progress: true });
  }

  /**
   * Throw the saved index away, so the next `build` walks the whole history.
   *
   * This exists for `IT-PERF-008`, and the reason it has to exist is worth stating.
   * REQ-PERF-008's acceptance is "during a full index build, an unrelated command still
   * responds within 100 ms", so the test needs a full build — and every other route to one
   * is closed to it. `build` returns early on a complete, non-stale index; `resume` is
   * `build`; and making the index stale means moving a ref in the `large` fixture, which
   * this suite must not do (60 000 files, kept between runs, and every other budget is
   * stated against it unchanged). Deleting the file alone is not enough either: the header
   * is remembered in memory precisely so the 45 MB file is not re-read on every change
   * event, so the memory has to go with it.
   *
   * It ends the running build and takes its turn after it, in the same queue as the builds. A build that
   * finished while the file was being deleted remembered its header as complete after this had forgotten it,
   * and the next build then found nothing to do for an index with no file.
   *
   * It is deliberately not wired to a command. A user whose index is wrong is served by
   * `resumeIndexing`, which rebuilds a stale one; a button that discards 45 MB of work has
   * no requirement behind it.
   */
  discard(repository: Repository): Promise<void> {
    this.supersede(repository);
    this.queue = this.queue.then(async () => {
      this.headers.delete(repository.root);
      this.unreadable.delete(repository.root);
      this.records = [];
      try {
        await vscode.workspace.fs.delete(this.fileFor(repository));
      } catch {
        // Already absent is the state this asks for.
      }
    });
    return this.queue;
  }

  /** The tips the index walks: the Log's own (REQ-LOG-136), so a filter it answers finds no checkpoint the walk hides. */
  private async refTips(repository: Repository): Promise<string[]> {
    const show = read<boolean>('log.showAgentCheckpoints');
    const listed = await this.git.text(
      ['for-each-ref', '--format=%(objectname) %(refname)'], { cwd: repository.root, background: true },
    );
    return listed.split('\n').map((line) => line.trim()).filter(Boolean)
      // A ref name has no space (check-ref-format), so the first one ends the hash.
      .filter((line) => !isHiddenRef(line.slice(line.indexOf(' ') + 1), show === true))
      .map((line) => line.slice(0, line.indexOf(' '))).sort();
  }


  /**
   * The hashes matching these filters, or `null` when the index cannot answer exactly.
   *
   * `null` is not a failure — it is the honest answer that the caller should ask git.
   * REQ-LOG-102 requires the index to cost speed and never accuracy, and returning a
   * partial match here is the one way this class could break that.
   */
  /**
   * REQ-PERF-006, REQ-PERF-003: the index answers **from disk**, and holds nothing after.
   *
   * Answering from `this.records` would keep the whole index resident for the one moment a
   * filter needs it. Measured on the 250 000-commit repository: that is ~30 MB, and
   * `IT-PERF-003` goes from under its 250 MB budget to **280 MB** with the index loaded — one MUST paying for another. Measured on the same repository, the file is
   * **45 MB** and costs **213 ms to parse and 33 ms to query**, so answering from disk fits
   * REQ-PERF-006's 500 ms budget with room and costs no resident heap at all. The phases as
   * finally measured in a running host, against that budget: **read 24 ms, decode 25 ms,
   * query 93 ms** — see `readFileFor` for why the read is not 362.
   *
   * The records are garbage the moment this returns. A filter applied repeatedly re-reads,
   * which is 250 ms each and predictable — a cache would trade that back for the heap this
   * exists to avoid.
   */
  async matchingFor(repository: Repository, filters: IndexableFilters): Promise<string[] | null> {
    if (!indexAnswers(filters)) return null;
    const file = await this.readIndex(repository);
    // **A partial index is not an index**, and the header says which this is before the body
    // is parsed: `build` saves as it walks so a cancelled one leaves something to resume from.
    if (!file?.header.complete) return null;
    // **Nor is a stale one** (REQ-LOG-102): an index built before the last commit answers
    // without it. A Log filtered by path after a commit
    // (IT-LOG-030) — the filter returned nothing, because nothing in the saved index touched
    // the path. The ref tips are one cheap `for-each-ref`; the walk this falls back to is
    // slower and right.
    if (indexIsStale(file.header.tips, await this.refTips(repository))) return null;
    // Scanned rather than parsed: `queryIndexText` reads the raw lines and builds only the
    // records that could match, which is the difference between 544 ms and a fraction of it
    // when the answer is a handful of commits out of 250 000.
    if (file.body === '') return null;
    if (!filters.regex) return queryIndexText(file.body, filters);
    // The author of a commit writes the message, and one long line can keep an ordinary pattern busy for hours. git
    // answers in a process of its own then. Not again for each page and each refresh.
    const filter = JSON.stringify([filters.text, filters.matchCase]);
    if (this.slowFilters.get(repository.root) === filter) return null;
    const records = parseIndex(file.body);
    const hits = withinLimit(FILTER_TIME_LIMIT_MS, () => queryIndex(records, filters));
    if (hits === null) this.slowFilters.set(repository.root, filter);
    return hits;
  }

  /**
   * The saved index, **read once**.
   *
   * Header and body come out of the same read, and that is a measured fix rather than tidiness:
   * reading the header separately meant loading all 45 MB to parse its first line and then
   * loading it again for the records — **370 ms of the filter's budget spent reading a file
   * twice**, seen only when the phases were timed.
   */
  private async readIndex(
    repository: Repository,
  ): Promise<{ header: IndexHeader; body: string } | null> {
    try {
      const text = await this.readFileFor(repository);
      const split = text.indexOf('\n');
      const header = parseIndexHeader(split < 0 ? text : text.slice(0, split));
      return header && { header, body: split < 0 ? '' : text.slice(split + 1) };
    } catch {
      return null;
    }
  }

  /**
   * The remembered header, forgotten when the index file is gone (the storage folder was deleted): without
   * this, an index with no file counts as built and is not written again until a ref moves.
   */
  private async rememberedHeader(repository: Repository): Promise<IndexHeader | undefined> {
    const header = this.headers.get(repository.root);
    if (!header) return undefined;
    try {
      await access(this.fileFor(repository).fsPath);
      return header;
    } catch {
      // Only the header that was checked: a build may have remembered a newer one meanwhile.
      if (this.headers.get(repository.root) === header) this.headers.delete(repository.root);
      return undefined;
    }
  }

  /** The saved index's header, read from its first line only. */
  private async readHeader(repository: Repository): Promise<IndexHeader | null> {
    const line = await readHeaderLine(this.fileFor(repository).fsPath);
    return line === null ? null : parseIndexHeader(line);
  }

  get size(): number {
    return this.records.length;
  }

  /**
   * Whether a repository has a finished index on disk (REQ-PERF-006, REQ-LOG-101).
   *
   * REQ-LOG-101's acceptance is stated *"with the index built"*, and `IT-PERF-006`'s budget
   * with it — so a test measuring the filter has to be able to wait for the build rather than
   * race it. Reads the header only, never the records.
   */
  async isBuilt(repository: Repository): Promise<boolean> {
    const known = await this.rememberedHeader(repository);
    if (known) return known.complete;
    const header = await this.readHeader(repository);
    if (header) this.headers.set(repository.root, header);
    return header?.complete === true;
  }

  dispose(): void {
    this.indexing?.cancel();
    this.indexing = undefined;
  }
}

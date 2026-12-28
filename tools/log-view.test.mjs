/**
 * The webview shell's domain half — UT-ARC-030, UT-ARC-031, UT-LOG-003,
 * UT-LOG-008, UT-LOG-009.
 *
 * Each requirement is claimed by the test asserting it, never by a header covering the
 * file. The rendering half (Lit chrome, canvas painting, keyboard menus) is tier 3.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isTypedMessage } from '../src/core/log/protocol.ts';
import { createNonce, contentSecurityPolicy, cspMetaTag, scriptPayload, webviewDocument } from '../src/core/log/csp.ts';
import {
  TO_WEBVIEW_KINDS, FROM_WEBVIEW_KINDS, REF_KINDS, GRAPH_ORDERS, parseMessage,
} from '../src/core/log/protocol.ts';
import {
  parseDecoration, REF_CUE, withTagsHidden, compactRefs,
} from '../src/core/log/refs.ts';
import { graphArgs, streamGraphArgs, hashPageArgs, linearRuns, GRAPH_FORMAT, GRAPH_FIELDS } from '../src/core/log/order.ts';
import { LogStream } from '../src/log/stream.ts';
import { gitRecord, oid } from './records.mjs';
import { RefsHover, RefsOpening } from '../src/core/log/refs-hover.ts';
import { isMenuCommand, isWritableSetting, isCommitHash, commitHashes, sameKind, isTextFilter } from '../src/core/log/menu.ts';
import { COMMIT_MENU, TAG_ACTIONS } from '../src/core/log/commit-menu.ts';
import { layout } from '../src/core/log/layout.ts';
import { violations } from './check-theme.mjs';

/** Lets one test make `filterArgs` write nothing, terminator included, which no real query can. */
const terminator = vi.hoisted(() => ({ drop: false }));
vi.mock('../src/core/log/filters.ts', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    filterArgs: (...args) => {
      return terminator.drop ? [] : real.filterArgs(...args);
    },
  };
});
import { textOn, parseColour, over, ratio } from '../src/core/theme/contrast.ts';
/** `text` composited over an opaque `behind`, and the ratio of the two. */
const contrast = (text, behind) => {
  const ground = over(parseColour(behind), [0, 0, 0, 1]);
  return ratio(over(parseColour(text), ground), ground);
};

import {
  parse, functionsByName, callsIn, methodCallsIn, listenerFor, reachable, litOnPath,
} from './callgraph.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** @covers REQ-ARC-030 */
describe('UT-ARC-030 — a strict policy, and a nonce that is new every load', () => {
  it('starts from default-src none, so anything unnamed is denied', () => {
    const policy = contentSecurityPolicy('vscode-resource://x', 'abc');
    expect(policy).toContain("default-src 'none'");
    expect(cspMetaTag('vscode-resource://x', 'abc')).toContain('Content-Security-Policy');
  });

  it('frames every page the same way, policy first, from one place', () => {
    const page = webviewDocument({ cspSource: 'vscode-resource://x', nonce: 'n0nce', title: 'T', style: 'a{}' }, '<div id="app"></div>');
    expect(page.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(page).toContain(cspMetaTag('vscode-resource://x', 'n0nce'));
    // UT-ARC-035: the stylesheet inline, after the policy.
    expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('<style>'));
    expect(page).toContain('<style>a{}</style>');
    expect(page).toContain('<title>T</title>');
    expect(page).toContain('<body>\n<div id="app"></div>\n</body>');
    expect(page).not.toContain('viewport');
    expect(webviewDocument({ cspSource: 'x', nonce: 'n', title: 'T', style: '', viewport: true }, '')).toContain('name="viewport"');

    // No page writes its own frame again: a hand-written one is a place the policy can go missing.
    // Walked, not `git ls-files`: tier 1 spawns no git (REQ-TST-001).
    const files = readdirSync(join(ROOT, 'src'), { recursive: true }).map((f) => `src/${String(f).replaceAll('\\', '/')}`).filter((f) => f.endsWith('.ts'));
    const handWritten = files.filter((f) => f !== 'src/core/log/csp.ts' && /<!doctype html>/i.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(handWritten).toEqual([]);
    const users = files.filter((f) => readFileSync(join(ROOT, f), 'utf8').includes('webviewDocument('));
    expect(users.length).toBeGreaterThanOrEqual(7);
  });

  it('escapes the title, which the merge view takes from a repository path', () => {
    const page = webviewDocument({ cspSource: 'x', nonce: 'n', title: 'a</title><style>*{}', style: '' }, '');
    expect(page).not.toContain('</title><style>');
    expect(page).toContain('<title>a&lt;/title&gt;&lt;style&gt;*{}</title>');
    expect(webviewDocument({ cspSource: 'x', nonce: 'n', title: 'A & "B"', style: '' }, '')).toContain('<title>A &amp; &quot;B&quot;</title>');
  });

  it('gives a different nonce to two loads', () => {
    // REQ-ARC-030's acceptance verbatim. A nonce reused between loads is one an injected
    // script can be written against.
    expect(createNonce()).not.toBe(createNonce());
    const many = new Set(Array.from({ length: 50 }, () => createNonce()));
    expect(many.size).toBe(50);
  });

  it('never allows inline script, whatever it allows for style', () => {
    const policy = contentSecurityPolicy('vscode-resource://x', 'abc');
    const script = policy.split('; ').find((directive) => directive.startsWith('script-src'));
    expect(script).toBe("script-src 'nonce-abc'");
    expect(script).not.toContain('unsafe-inline');
    expect(script).not.toContain('unsafe-eval');
  });

  it('escapes a payload so repository content cannot close the script element', () => {
    // The sweep at 48 packages. `JSON.stringify` escapes nothing HTML cares about, so a
    // conflicted file — or a commit subject — containing `</script>` ends the element the
    // payload sits in, and everything after it is parsed as markup. The CSP stops what
    // follows from *executing*: `script-src 'nonce-...'` with no `unsafe-inline` means an
    // injected `<script>` never runs. It does not stop the panel's own script being cut in
    // half, which for a merge view is the surface a user is mid-conflict on, and
    // `style-src 'unsafe-inline'` leaves an injected `<style>` free to redress it.
    const payload = scriptPayload({ text: 'a</script><style>*{display:none}</style>b' });
    expect(payload).not.toContain('</');
    expect(payload).not.toContain('<');
    // Still the same value once the browser parses it — escaping, not mangling.
    expect(JSON.parse(payload).text).toBe('a</script><style>*{display:none}</style>b');
  });

  it('carries the webview origin it was given rather than a hardcoded scheme', () => {
    // The desktop and vscode.dev hand over different origins; hardcoding either is how a
    // webview that works locally fails in the browser.
    expect(contentSecurityPolicy('https://example.vscode-cdn.net', 'n')).toContain('https://example.vscode-cdn.net');
  });
});

/** @covers REQ-ARC-031 */
describe('UT-ARC-031 — the message union has a producer and a consumer for every kind', () => {
  it('enumerates every kind of both directions', () => {
    // REQ-ARC-031's acceptance asks for exactly this enumeration. The lists are what the
    // runtime narrowing uses, so a kind added to the type and forgotten here stops being
    // accepted at run time — which the next test is what makes visible.
    expect(TO_WEBVIEW_KINDS.length).toBeGreaterThan(0);
    expect(FROM_WEBVIEW_KINDS.length).toBeGreaterThan(0);
    expect(new Set(TO_WEBVIEW_KINDS).size).toBe(TO_WEBVIEW_KINDS.length);
    expect(new Set(FROM_WEBVIEW_KINDS).size).toBe(FROM_WEBVIEW_KINDS.length);
  });

  it('accepts each declared kind', () => {
    for (const kind of FROM_WEBVIEW_KINDS) {
      expect(parseMessage({ kind }, FROM_WEBVIEW_KINDS)).not.toBeNull();
    }
  });

  it('discards an unknown kind rather than throwing on it', () => {
    // A webview restored after a reload runs the HTML it had, which may post a kind this
    // build has never heard of. Throwing there kills the message pump and the graph goes
    // dead with nothing in any log to say why.
    expect(() => parseMessage({ kind: 'fromTheFuture' }, FROM_WEBVIEW_KINDS)).not.toThrow();
    expect(parseMessage({ kind: 'fromTheFuture' }, FROM_WEBVIEW_KINDS)).toBeNull();
  });

  it('discards malformed values without throwing', () => {
    for (const value of [null, undefined, 42, 'ready', [], {}, { kind: 7 }]) {
      expect(() => parseMessage(value, FROM_WEBVIEW_KINDS)).not.toThrow();
      expect(parseMessage(value, FROM_WEBVIEW_KINDS)).toBeNull();
    }
  });
});

/** @covers REQ-LOG-003 */
describe('UT-LOG-003 — ref chips survive High Contrast and colour blindness', () => {
  it('parses the four kinds out of full decoration', () => {
    // Measured against git 2.55. The short form renders `main` and `origin/main` as bare
    // names, so a remote branch cannot be told from a local one; the full form always
    // carries its namespace.
    const refs = parseDecoration(
      'HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main, refs/heads/feature/x',
    );
    expect(refs).toEqual([
      { kind: 'head', name: 'main' },
      { kind: 'tag', name: 'v1' },
      { kind: 'remoteBranch', name: 'origin/main' },
      { kind: 'localBranch', name: 'feature/x' },
    ]);
  });

  it('reads a detached HEAD, which decorates as a bare HEAD with no arrow', () => {
    // Measured: `git checkout --detach` gives `HEAD, tag: refs/tags/v1, …`.
    expect(parseDecoration('HEAD, refs/heads/main')).toEqual([
      { kind: 'head', name: 'HEAD' },
      { kind: 'localBranch', name: 'main' },
    ]);
  });

  it('gives every kind a cue that is not a colour', () => {
    // REQ-LOG-003's acceptance: the four kinds stay apart with colour rendering disabled.
    for (const kind of REF_KINDS) {
      expect(REF_CUE[kind].glyph).toBeTruthy();
      expect(REF_CUE[kind].label).toBeTruthy();
    }
    const glyphs = REF_KINDS.map((kind) => REF_CUE[kind].glyph);
    expect(new Set(glyphs).size).toBe(REF_KINDS.length);
    const labels = REF_KINDS.map((kind) => REF_CUE[kind].label);
    expect(new Set(labels).size).toBe(REF_KINDS.length);
  });

  it('returns nothing for an undecorated commit', () => {
    expect(parseDecoration('')).toEqual([]);
  });

  it('fills the HEAD chip with its colour and writes on it in black or white, whichever reads', () => {
    // Dark+'s and Light+'s gitDecoration.modifiedResourceForeground, and High Contrast's.
    expect(textOn('#e2c08d')).toBe('#000000');
    expect(textOn('#895503')).toBe('#ffffff');
    for (const fill of ['#e2c08d', '#895503', '#e2c08d', '#1b81a8']) expect(contrast(textOn(fill), fill)).toBeGreaterThanOrEqual(4.5);
    expect(textOn('not a colour')).toBeNull();
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'webview', 'graph.css'), 'utf8');
    const head = /\.chip\[data-kind='head'\] \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(head).toMatch(/background: var\(--vscode-gitDecoration-modifiedResourceForeground\)/);
    expect(head).toMatch(/color: var\(--ij-head-chip-foreground/);
  });

  /**
   * The corner cases, each string captured from git 2.55 rather than invented.
   *
   * They cover `parseDecoration`'s last two branches — the `refs/tags/` prefix and the
   * fallback for a namespace it does not model.
   */
  it('names a ref namespace it does not model rather than dropping it', () => {
    // Captured: `git log -1 --format='%D' --decorate=full refs/stash` prints `refs/stash`
    // bare, with no `tag: ` and no `refs/heads/`. A parser that only recognised the three
    // namespaces would silently show no chip on the stash commit.
    expect(parseDecoration('refs/stash')).toEqual([
      { kind: 'localBranch', name: 'refs/stash' },
    ]);
    expect(parseDecoration('refs/notes/commits')).toEqual([
      { kind: 'localBranch', name: 'refs/notes/commits' },
    ]);
  });

  it('reads a bare refs/tags/ entry as a tag', () => {
    // The `tag: ` prefix is what `--decorate=full` actually emits, so this branch exists
    // for the spelling `for-each-ref` and `branch --format=%(refname)` produce. Asserted
    // because it is a distinct answer: without it a tag would be chipped as a branch.
    expect(parseDecoration('refs/tags/v1.0')).toEqual([{ kind: 'tag', name: 'v1.0' }]);
  });

  it('keeps a unicode branch name intact, and a slash in the name is not a namespace', () => {
    // Captured: `git branch feature/café` decorates as `refs/heads/feature/café`.
    // A *space* is not a case to handle — `git check-ref-format` refuses it outright
    // (`fatal: 'feature/café branch' is not a valid branch name`), which is exactly why
    // `, ` is a safe separator.
    expect(parseDecoration(
      'HEAD -> refs/heads/main, refs/remotes/origin/main, refs/heads/feature/café',
    )).toEqual([
      { kind: 'head', name: 'main' },
      { kind: 'remoteBranch', name: 'origin/main' },
      { kind: 'localBranch', name: 'feature/café' },
    ]);
  });

  it('ignores stray separators rather than emitting empty chips', () => {
    expect(parseDecoration(', , ')).toEqual([]);
    expect(parseDecoration('  ')).toEqual([]);
  });
});

/** @covers REQ-LOG-004, REQ-LOG-006 */
describe('UT-LOG-004 — the chip toggles', () => {
  const refs = [
    { kind: 'head', name: 'main' },
    { kind: 'tag', name: 'v1' },
    { kind: 'remoteBranch', name: 'origin/main' },
  ];

  it('collapses to the first chip plus a count of the rest', () => {
    expect(compactRefs(refs, true)).toEqual({ shown: [refs[0]], overflow: 2 });
  });

  it('shows them all when the toggle is off, and never an empty overflow', () => {
    expect(compactRefs(refs, false)).toEqual({ shown: refs, overflow: 0 });
    expect(compactRefs([refs[0]], true)).toEqual({ shown: [refs[0]], overflow: 0 });
    expect(compactRefs([], true)).toEqual({ shown: [], overflow: 0 });
  });

  it('hides tag chips when tag names are off, and nothing else', () => {
    expect(withTagsHidden(refs, false).map((ref) => ref.kind)).toEqual(['head', 'remoteBranch']);
    expect(withTagsHidden(refs, true)).toEqual(refs);
  });

  describe('the popup of +N opens', () => {
    let opened;
    let opening;
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      opened = [];
      opening = new RefsOpening((chip) => { opened.push(chip); });
    });
    afterEach(() => vi.useRealTimers());

    it('after the pointer was on it for 150 ms, one time', () => {
      opening.over('a');
      vi.advanceTimersByTime(100);
      opening.over('a');
      vi.advanceTimersByTime(49);
      expect(opened).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(opened).toEqual(['a']);
      vi.advanceTimersByTime(60_000);
      expect(opened).toEqual(['a']);
    });

    it('not for a pointer that only crosses it, and each +N has its own 150 ms', () => {
      opening.over('a');
      vi.advanceTimersByTime(149);
      opening.over(null);
      vi.advanceTimersByTime(60_000);
      expect(opened).toEqual([]);
      opening.over('a');
      vi.advanceTimersByTime(149);
      opening.over('b');
      vi.advanceTimersByTime(149);
      expect(opened).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(opened).toEqual(['b']);
    });
  });

  describe('the popup of +N stays open', () => {
    let closed;
    let hover;
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      closed = 0;
      hover = new RefsHover(() => { closed += 1; });
    });
    afterEach(() => vi.useRealTimers());

    it('while the pointer is on +N or in it, and closes 500 ms after the pointer left both', () => {
      hover.over(true);
      vi.advanceTimersByTime(60_000);
      expect(closed).toBe(0);
      hover.over(false);
      vi.advanceTimersByTime(499);
      expect(closed).toBe(0);
      vi.advanceTimersByTime(1);
      expect(closed).toBe(1);
    });

    it('when the pointer comes back within the 500 ms, and the next leave has its whole time', () => {
      hover.over(false);
      vi.advanceTimersByTime(499);
      hover.over(true);
      vi.advanceTimersByTime(60_000);
      expect(closed).toBe(0);
      hover.leftPage();
      vi.advanceTimersByTime(499);
      expect(closed).toBe(0);
      vi.advanceTimersByTime(1);
      expect(closed).toBe(1);
    });

    it('no longer for a pointer that moves about outside it', () => {
      hover.over(false);
      vi.advanceTimersByTime(300);
      hover.over(false);
      vi.advanceTimersByTime(200);
      expect(closed).toBe(1);
    });

    it('below the menu of a name, until the page has the keyboard back', () => {
      hover.menuOpened();
      hover.over(true);
      hover.focused(false);
      hover.leftPage();
      vi.advanceTimersByTime(60_000);
      expect(closed).toBe(0);
      hover.focused(true);
      vi.advanceTimersByTime(500);
      expect(closed).toBe(1);
    });

    it('below the menu of a name, until the page has the pointer back', () => {
      hover.menuOpened();
      hover.leftPage();
      vi.advanceTimersByTime(60_000);
      hover.over(true);
      vi.advanceTimersByTime(60_000);
      expect(closed).toBe(0);
      hover.over(false);
      vi.advanceTimersByTime(500);
      expect(closed).toBe(1);
    });

    it('and one that is gone already is not closed again', () => {
      hover.over(false);
      hover.stop();
      vi.advanceTimersByTime(60_000);
      expect(closed).toBe(0);
    });
  });
});

/** @covers REQ-LOG-009 */
describe('UT-LOG-009 — one walk, read a page at a time', () => {
  const base = { order: 'date', firstParentOnly: false, noMerges: false, limit: 500, skip: 1000 };

  it('asks for the same walk as a page, without its bounds', () => {
    const streamed = streamGraphArgs({ ...base, filters: { users: [], paths: ['--max-count=1'], text: '', regex: false, matchCase: false, since: null, until: null, branches: [], excluded: [] } });
    expect(streamed.some((arg) => arg.startsWith('--skip='))).toBe(false);
    expect(streamed.slice(0, streamed.indexOf('--')).some((arg) => arg.startsWith('--max-count'))).toBe(false);
    // A path spelled like the option, after the terminator, is left alone.
    expect(streamed.at(-1)).toBe('--max-count=1');
    const paged = graphArgs(base).filter((arg) => !arg.startsWith('--skip=') && !arg.startsWith('--max-count='));
    expect(streamGraphArgs(base)).toEqual(paged);
  });

  it('keeps every argument when there is no terminator', () => {
    // indexOf -1 once made slice(-1) carry the last option past the filter: `--max-count=1` survived.
    terminator.drop = true;
    try {
      const paged = graphArgs(base).filter((arg) => !arg.startsWith('--skip=') && !arg.startsWith('--max-count='));
      expect(paged).not.toContain('--end-of-options');
      expect(streamGraphArgs(base)).toEqual(paged);
    } finally {
      terminator.drop = false;
    }
  });

  /** A fake executor whose one run the test drives. */
  const fakeGit = () => {
    const git = { options: undefined, settle: undefined, run(args, options) {
      git.options = options;
      return new Promise((resolve) => { git.settle = resolve; });
    } };
    return git;
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  /** The commits `names` as git prints them, and as the stream hands them out. */
  const values = (name) => [oid(name), ...GRAPH_FIELDS.slice(1).map((field) => (field === 'subject' ? name : ''))];
  const printed = (...names) => names.map((name) => gitRecord(values(name))).join('');
  const commits = (...names) => names.map(values);

  it('reads one page ahead, then parks git until that page is taken', async () => {
    const git = fakeGit();
    const stream = new LogStream(git, '/repo', ['log'], 'k');
    const first = stream.take(2);
    // Three records at once: held until the waiting page has taken its two.
    const held = git.options.onStdout(printed('a', 'b', 'c'));
    expect(await first).toEqual({ records: commits('a', 'b'), complete: true });
    await held;
    // One page ahead: with two records held the next chunk parks the stream.
    const parked = git.options.onStdout(printed('d'));
    expect(parked).toBeInstanceOf(Promise);
    let resumed = false;
    parked.then(() => { resumed = true; });
    await tick();
    expect(resumed).toBe(false);
    expect(await stream.take(2)).toEqual({ records: commits('c', 'd'), complete: true });
    await tick();
    expect(resumed).toBe(true);
    expect(stream.delivered).toBe(4);
    stream.dispose();
  });

  it('ends a page short only at the true end, and says so when the process died early', async () => {
    const clean = fakeGit();
    const ending = new LogStream(clean, '/repo', ['log'], 'k');
    const last = ending.take(5);
    clean.options.onStdout(printed('a', 'b'));
    clean.settle({ exitCode: 0, cancelled: false });
    expect(await last).toEqual({ records: commits('a', 'b'), complete: true });

    const killed = fakeGit();
    const dying = new LogStream(killed, '/repo', ['log'], 'k');
    const page = dying.take(5);
    killed.options.onStdout(printed('a', 'b'));
    killed.settle({ exitCode: 128, cancelled: false });
    expect(await page).toEqual({ records: commits('a', 'b'), complete: false });
    expect(dying.serves('k', 2)).toBe(false);
  });

  it('counts a commit it could not read, so the page is full and the next one starts at the right commit', async () => {
    const git = fakeGit();
    const stream = new LogStream(git, '/repo', ['log'], 'k');
    const page = stream.take(3);
    git.options.onStdout(printed('a') + gitRecord(['no id', ...values('b').slice(1)]) + printed('c', 'd'));
    expect(await page).toEqual({ records: [values('a'), [], values('c')], complete: true });
    expect(stream.delivered).toBe(3);
    stream.dispose();
  });

  it('serves only its own walk at its own position, and dies when left idle', async () => {
    vi.useFakeTimers();
    const git = fakeGit();
    const stream = new LogStream(git, '/repo', ['log'], 'walk', 20);
    expect(stream.serves('walk', 0)).toBe(true);
    expect(stream.serves('other', 0)).toBe(false);
    expect(stream.serves('walk', 500)).toBe(false);
    const page = stream.take(1);
    git.options.onStdout(printed('a'));
    await page;
    vi.advanceTimersByTime(25);
    vi.useRealTimers();
    expect(git.options.signal.aborted).toBe(true);
    expect(stream.serves('walk', 1)).toBe(false);
  });
});

/** @covers REQ-LOG-009 */
describe('UT-LOG-009 — what the graph asks git for', () => {
  const base = { order: 'date', firstParentOnly: false, noMerges: false, limit: 100 };

  it('asks for the order it means, rather than accepting the git default', () => {
    // git's default is reverse-chronological with topological constraints, which is
    // neither of the two orders REQ-LOG-009 offers by name.
    expect(graphArgs(base)).toContain('--date-order');
    expect(graphArgs({ ...base, order: 'topological' })).toContain('--topo-order');
    expect(GRAPH_ORDERS).toEqual(['date', 'topological']);
  });

  it('adds the two filters only when they are on', () => {
    expect(graphArgs(base)).not.toContain('--first-parent');
    expect(graphArgs(base)).not.toContain('--no-merges');
    const both = graphArgs({ ...base, firstParentOnly: true, noMerges: true });
    expect(both).toContain('--first-parent');
    expect(both).toContain('--no-merges');
  });

  it('pages with --skip, which does not lose branches', () => {
    // Measured on an octopus fixture: paging by `<hash>^@` returned the merge and `two`,
    // then only `base` — `one` and `three` vanished, because `^@` walks one commit's
    // ancestry rather than every tip still pending. `--skip` over the same ordered walk
    // reproduced all five commits across three pages.
    expect(graphArgs(base)).not.toContain('--skip=0');
    expect(graphArgs({ ...base, skip: 200 })).toContain('--skip=200');
    expect(graphArgs(base).some((arg) => arg.includes('^@'))).toBe(false);
  });

  it('terminates options before any revision, and asks for full decoration', () => {
    const args = graphArgs(base);
    expect(args).toContain('--end-of-options');
    expect(args).toContain('--decorate=full');
    expect(args).toContain('-z');
    // `--all` comes **before** the terminator, and this assertion used to say the
    // opposite — it encoded the bug. Measured: `git log --end-of-options --all` is
    // `fatal: option '--all' must come before non-option arguments`, because everything
    // after the terminator is a revision. IT-LOG-100 now runs the argv against real git,
    // which is the check that would have caught this without anyone noticing the order.
    expect(args.indexOf('--all')).toBeLessThan(args.indexOf('--end-of-options'));
  });

  it('keeps the record format and its field list in step', () => {
    // A parser that disagrees with the format reads the wrong field and reports it
    // confidently, which is the failure this pairing exists to prevent. Asserted against
    // the field list rather than a literal count, so adding a field cannot pass by having
    // the number bumped alongside it.
    expect(GRAPH_FORMAT.split('%x00').slice(1)).toHaveLength(GRAPH_FIELDS.length);
    // And NUL is the only separator: any other byte can be in a name, a subject or a file name.
    expect(GRAPH_FORMAT).toMatch(/^(?:%x00%[A-Za-z?]{1,2})+$/);
  });

  it('asks for signatures only when the page needs them, keeping the slot', () => {
    // `%G?` runs the verifier per signed commit: 200 ssh-signed commits, 8 ms → 1 998 ms.
    const format = (args) => args.find((arg) => arg.startsWith('--format=')).slice('--format='.length);
    for (const args of [graphArgs(base), hashPageArgs(base, ['aaa'])]) {
      expect(format(args)).not.toContain('%G?');
      expect(format(args).split('%x00').slice(1)).toHaveLength(GRAPH_FIELDS.length);
    }
    expect(format(graphArgs({ ...base, signatures: true }))).toBe(GRAPH_FORMAT);
    expect(format(hashPageArgs({ ...base, signatures: true }, ['aaa']))).toBe(GRAPH_FORMAT);
  });
});

/** @covers REQ-LOG-008 */
describe('UT-LOG-008 — collapsing linear runs', () => {
  const chain = (n) =>
    Array.from({ length: n }, (_, i) => ({
      hash: `c${i}`,
      parents: i === n - 1 ? [] : [`c${i + 1}`],
    }));

  it('collapses a 50-commit linear run to one segment labelled 50', () => {
    // REQ-LOG-008's acceptance, near enough verbatim: 52 commits is a head, 50 hidden,
    // and a tail for the segment to land on.
    const runs = linearRuns(chain(52), () => false);
    expect(runs).toHaveLength(1);
    expect(runs[0].hidden).toBe(50);
    expect(runs[0].from).toBe('c0');
    expect(runs[0].to).toBe('c51');
  });

  it('never swallows a commit carrying a ref', () => {
    // A branch tip hidden inside a dotted line is the thing the user was looking for.
    const commits = chain(10);
    const indexOf = (hash) => commits.findIndex((commit) => commit.hash === hash);
    const runs = linearRuns(commits, (hash) => hash === 'c5');

    // c5 must be an endpoint of a run, never inside one: an endpoint is drawn, the
    // interior is not. Comparing positions, not hash strings — `c10` sorts before `c5`.
    const marked = indexOf('c5');
    for (const run of runs) {
      const spans = indexOf(run.from) < marked && indexOf(run.to) > marked;
      expect(spans).toBe(false);
    }
    // The control: without the ref, one run does span that position — so the assertion
    // above is testing the ref logic and not merely a shape that never occurs.
    const unmarked = linearRuns(commits, () => false);
    expect(unmarked.some((run) => indexOf(run.from) < marked && indexOf(run.to) > marked)).toBe(true);
  });

  it('leaves a short run alone, because the segment costs a row of its own', () => {
    expect(linearRuns(chain(3), () => false)).toEqual([]);
  });

  it('does not collapse across a merge', () => {
    const commits = [
      { hash: 'm', parents: ['a', 'b'] },
      { hash: 'a', parents: ['r'] },
      { hash: 'b', parents: ['r'] },
      { hash: 'r', parents: [] },
    ];
    expect(linearRuns(commits, () => false)).toEqual([]);
  });

  it('handles an empty history', () => {
    expect(linearRuns([], () => false)).toEqual([]);
  });
});

/** @covers REQ-ARC-010 */
describe('UT-ARC-010 — the graph is a webview, declared as one', () => {
  it('registers the view with type webview, not a tree', () => {
    // REQ-ARC-010's acceptance has two halves. This is the half a unit test can hold: the
    // manifest declares `"type": "webview"`. The other half — that lanes, merge edges and
    // ref chips actually render — is E2E-LOG-001 and needs a running host.
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const views = Object.values(manifest.contributes.views).flat();
    const graph = views.find((view) => view.id === 'gongjubao.graph');
    expect(graph).toBeDefined();
    expect(graph.type).toBe('webview');
  });

  it('registers it through registerWebviewViewProvider, never createTreeView', () => {
    const extension = readFileSync(join(ROOT, 'src', 'extension.ts'), 'utf8');
    expect(extension).toContain('registerWebviewViewProvider(GraphView.viewId');
    expect(extension).not.toMatch(/createTreeView\(\s*['"]gongjubao\.graph/);
  });
});

/** @covers REQ-ARC-032 */
describe('UT-ARC-032 — the theme rule rejects a literal colour', () => {
  it('flags hex, functional and named colours', () => {
    expect(violations('color: #fff;')).toHaveLength(1);
    expect(violations('background: rgb(1,2,3);')).toHaveLength(1);
    expect(violations('.x { border: 1px solid red; }')).toHaveLength(1);
  });

  it('passes a --vscode-* token, and the two literals the requirement allows', () => {
    expect(violations('color: var(--vscode-foreground);')).toEqual([]);
    expect(violations('background: transparent;')).toEqual([]);
    expect(violations('border: 1px solid currentColor;')).toEqual([]);
  });

  it('does not flag a token whose own name contains a colour word', () => {
    // `--vscode-charts-red` is the thing the requirement asks for; a rule that rejected it
    // would forbid the correct answer.
    expect(violations('color: var(--vscode-charts-red);')).toEqual([]);
  });

  it('finds no literal colour in the shipped stylesheet', () => {
    const css = readFileSync(join(ROOT, 'src', 'webview', 'graph.css'), 'utf8');
    expect(violations(css, 'graph.css')).toEqual([]);
    // The control: the checker is reading a real, non-trivial stylesheet, not an empty
    // string that would satisfy it either way.
    expect(css.length).toBeGreaterThan(1000);
  });
});

/** @covers REQ-ARC-033 */
describe('UT-ARC-033 — surviving being hidden without retaining the DOM', () => {
  it('does not ask for retainContextWhenHidden', () => {
    // The requirement's rationale is explicit: retaining the context holds the whole DOM
    // in memory, and for a long history that is expensive.
    const extension = readFileSync(join(ROOT, 'src', 'extension.ts'), 'utf8');
    expect(extension).toMatch(/retainContextWhenHidden:\s*false/);
  });

  it('persists scroll and selection through getState and setState', () => {
    const webview = readFileSync(join(ROOT, 'src', 'webview', 'main.ts'), 'utf8');
    expect(webview).toContain('vscode.setState(');
    expect(webview).toContain('vscode.getState(');
    expect(webview).toMatch(/scrollTop/);
    expect(webview).toMatch(/selected/);
    // Restoring within one row of the old offset is E2E-LOG-021: it needs a real view
    // that can be hidden and shown again.
  });
});

/** @covers REQ-ARC-034 */
describe('UT-ARC-034 — Lit for the chrome, canvas for the graph, neither in the other place', () => {
  const webview = () => readFileSync(join(ROOT, 'src', 'webview', 'main.ts'), 'utf8');

  it('paints the lanes on a canvas', () => {
    // The commit menu is VS Code's own, so the page draws no Lit element; the checks below still hold Lit off the
    // scroll path should chrome take it up again.
    expect(webview()).toContain('getContext(\'2d\')');
  });

  /**
   * The subject, parsed once. `src/webview/main.ts` is a browser bundle — it reaches for
   * `document` and `acquireVsCodeApi` at module scope — so tier 1 cannot import it and
   * call the thing. Reading it as *source* is therefore the only tier-1 option here, and
   * that is said plainly rather than left implied.
   *
   * What is not forced is reading it as *text*. The assertions below walk the call graph,
   * because both failure modes of a text-window version were measured and both are wrong
   * in the expensive direction:
   *
   *   - renaming `buildRow` to `makeRow`, behaviour identical, turned it **red**;

   *   - putting `litRender(html`…`, host)` inside `render()` — which the scroll handler
   *     calls on every animation frame, and which is precisely what this requirement
   *     forbids — left the whole suite **green**.
   */
  const parsed = () => parse(webview(), 'main.ts');

  it('keeps Lit off the per-frame scroll path, however many calls deep', () => {
    // The requirement is specific: row virtualisation and graph painting are plain
    // TypeScript. A reconciler between a scroll event and a paint is what makes a large
    // graph stutter, and it cannot be tuned away afterwards.
    const source = parsed();
    const handler = listenerFor(source, 'scroller', 'scroll');
    // Not optional. Without this the check passes over a file that has no scroll handler
    // at all, which is the failure this check exists to catch.
    expect(handler, 'a scroll listener on `scroller`').not.toBeNull();

    // It coalesces to a frame and calls the plain renderer…
    expect(callsIn(handler)).toContain('requestAnimationFrame');
    const names = reachable(source, handler).map(([name]) => name);
    expect(names).toContain('render');
    expect(names).toContain('paint');

    // …and nothing on that path renders through Lit.
    expect(litOnPath(source, handler)).toEqual([]);
  });

  it('builds rows with plain DOM rather than a template', () => {
    // Found through the graph rather than by name: whichever function the renderer calls
    // to make a row element is the one that must not be a template. A rename cannot break
    // this, and moving the template one call deeper cannot hide from it.
    const source = parsed();
    const functions = functionsByName(source);
    const render = functions.get('render');
    expect(render, 'a `render` function').toBeDefined();

    const builders = reachable(source, render)
      .filter(([, node]) => methodCallsIn(node).has('document.createElement'))
      .map(([name]) => name);
    expect(builders.length, 'a reachable function that creates row elements').toBeGreaterThan(0);
    expect(litOnPath(source, render)).toEqual([]);
  });
});

/** @covers REQ-CMD-012 */
describe('UT-CMD-012 — the webview menu runs the same commands the native menus do', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const declared = new Set(manifest.contributes.commands.map((command) => command.command));
  const source = readFileSync(join(ROOT, 'src', 'webview', 'main.ts'), 'utf8');
  // Every `gongjubao.*` the webview names, however it is spelled — `id:` in the menu
  // table and `command:` in a button handler alike. The narrower `id:`-only version missed
  // the Compare Versions button, which named `gongjubao.compareRevisions`; the real
  // command is `gongjubao.compareVersions`, and a menu item pointing at a command that
  // does not exist fails silently when clicked.
  const menuIds = [...source.matchAll(/'(gongjubao\.[\w.]+)'/g)].map((match) => match[1]);

  it('names only commands the manifest declares', () => {
    // A menu item pointing at a command that does not exist fails silently when clicked.
    // Two of these were written from memory and were wrong: `gongjubao.newBranch` and
    // `gongjubao.copyRevisionNumber`, neither of which the manifest has ever declared.
    expect(menuIds.length).toBeGreaterThan(0);
    for (const id of menuIds) expect(declared).toContain(id);
  });

  it('is keyboard-operable and dismissible with Escape', () => {
    // The commit menu is VS Code's, which has its own keys and Escape; the page opens it from the
    // keyboard, since inside a webview neither the Menu key nor Shift+F10 makes a `contextmenu` event.
    expect(source).toMatch(/event\.key === 'ContextMenu' \|\| \(event\.shiftKey && event\.key === 'F10'\)/);
    expect(source).toContain("new MouseEvent('contextmenu'");
    // VS Code draws no menu for an event the page has already handled.
    const handler = source.slice(source.indexOf("scroller.addEventListener('contextmenu'"));
    expect(handler.slice(0, handler.indexOf('\n});'))).not.toContain('preventDefault');
    // The page's own menus take the shared keys, Escape included (`menuKeys`, icons.ts).
    expect(source).toContain('menuKeys(menu, done)');
    expect(source).toMatch(/ArrowDown/);
    expect(source).toMatch(/ArrowUp/);
    expect(source).toContain("setAttribute('role', 'menu')");
    // That it is *fully* operable by keyboard is E2E-LOG-090, which needs a real host to
    // drive focus through it.
  });

  it('invokes through the command registry rather than reimplementing an action', () => {
    expect(source).toMatch(/kind: 'invoke'/);
    // Since WP-5.40 the view executes what `invocationFor` decided, rather than picking the
    // command and its arguments inline. The shape it forwards is the assertion; *which*
    // command and arguments that is, is `UT-LOG-121`'s, where it can be driven.
    const view = readFileSync(join(ROOT, 'src', 'log', 'view.ts'), 'utf8');
    expect(view).toContain('vscode.commands.executeCommand(invocation.command, ...invocation.args)');
  });
});

/**
 * @covers REQ-ARC-031, REQ-CMD-012
 *
 * A webview message is not trusted input. The CSP makes script injection hard rather than
 * impossible, and REQ-ARC-031 explicitly contemplates a webview restored from an *older
 * build* posting messages this one never wrote. The security sweep at 32 packages found
 * three handlers taking the sender's word:
 *
 *   - `invoke` handed `message.command` straight to `executeCommand` — any command in the
 *     window, other extensions' included.
 *   - `fileAction` interpolated into `gongjubao.${action}` — any of our commands, with
 *     arguments of the sender's choosing.
 *   - `setSetting` wrote any key under `gongjubao.log`, into global configuration.
 */
describe('UT-CMD-012 — the extension refuses what the webview is not allowed to ask', () => {
  it('runs only the commands the commit menu declares', () => {
    // Derived from the menus, so it cannot drift from what is actually offered. The
    // hand-written version held five ids, and the full menu has twenty-two — widening one
    // without the other would have refused most of the menu at the point of use.
    for (const item of COMMIT_MENU) expect(isMenuCommand(item.id)).toBe(true);
    for (const action of TAG_ACTIONS) expect(isMenuCommand(action.id)).toBe(true);
    // The shapes that mattered: another extension's command, a workbench command that can
    // type into a terminal, and the near-misses.
    expect(isMenuCommand('workbench.action.terminal.sendSequence')).toBe(false);
    expect(isMenuCommand('vscode.open')).toBe(false);
    expect(isMenuCommand('gongjubao.rollback')).toBe(false);
    expect(isMenuCommand('')).toBe(false);
    expect(isMenuCommand(undefined)).toBe(false);
    expect(isMenuCommand({ toString: () => 'gongjubao.cherryPick' })).toBe(false);
  });

  it('writes only the view toggles', () => {
    expect(isWritableSetting('compactReferences')).toBe(true);
    expect(isWritableSetting('diffPreview.location')).toBe(true);
    // Not a log setting at all, and the one that chooses which binary to run.
    expect(isWritableSetting('git.path')).toBe(false);
    expect(isWritableSetting('externalTools.diff')).toBe(false);
    expect(isWritableSetting('indexing.enabled')).toBe(false);
    expect(isWritableSetting(42)).toBe(false);
    // `log.preferCommitDate` became the top-level `preferCommitDate`, which the page never wrote.
    expect(isWritableSetting('preferCommitDate')).toBe(false);
  });

  it('reads a malformed message as nothing rather than throwing', () => {
    // A restored older page can post any shape (REQ-ARC-031). `requestDetails` passed its
    // `hashes` on unchecked, and `hashes.join` threw on a string.
    expect(commitHashes('abc123', 10)).toEqual([]);
    expect(commitHashes(undefined, 10)).toEqual([]);
    expect(commitHashes(['abc123', 'HEAD@{1}', 7, 'def456'], 10)).toEqual(['abc123', 'def456']);
    expect(commitHashes(['a1', 'b2', 'c3', 'd4', 'e5'].map((h) => h.repeat(3)), 2)).toHaveLength(2);
    // `setSetting` wrote any value under an allowed name: `{}` for a toggle stays in settings.json.
    expect(sameKind(true, false)).toBe(true);
    expect(sameKind('relative', 'absolute')).toBe(true);
    expect(sameKind(['author'], [])).toBe(true);
    expect(sameKind({}, false)).toBe(false);
    expect(sameKind('true', false)).toBe(false);
    expect(sameKind([1], [])).toBe(false);
    expect(sameKind(true, undefined)).toBe(false);
    // `setFilterText` called `text.trim()` on whatever came.
    expect(isTextFilter({ text: 'fix', regex: false, matchCase: true })).toBe(true);
    expect(isTextFilter({ text: 42, regex: false, matchCase: false })).toBe(false);
    expect(isTextFilter({ text: 'fix' })).toBe(false);
  });

  it('accepts a hash and nothing that is merely hash-like', () => {
    expect(isCommitHash('abc123')).toBe(true);
    expect(isCommitHash('a'.repeat(40))).toBe(true);
    // `--end-of-options` already stops a value being read as a flag. This stops it being
    // read as a revision *expression*, where both of these are meaningful to git.
    expect(isCommitHash('HEAD@{1}')).toBe(false);
    expect(isCommitHash('main^{/regex}')).toBe(false);
    expect(isCommitHash('../etc/passwd')).toBe(false);
    expect(isCommitHash('abc 123')).toBe(false);
    expect(isCommitHash('')).toBe(false);
    expect(isCommitHash(null)).toBe(false);
  });

  it('keeps the menu in one place, and it is not the webview', () => {
    // Stronger than the version this replaces, which asserted that both sides imported the
    // same array. The webview now holds no command list at all: the extension resolves the
    // menu — enablement included — and the webview renders what arrives. There is one
    // list, it lives where the validation is, and the two cannot disagree.
    const webview = readFileSync(join(ROOT, 'src', 'webview', 'main.ts'), 'utf8');
    const view = readFileSync(join(ROOT, 'src', 'log', 'view.ts'), 'utf8');
    expect(webview).not.toMatch(/const MENU_ITEMS/);
    expect(webview).not.toMatch(/'gongjubao\.(checkoutRevision|cherryPick|revertCommit)'/);
    // `isMenuCommand` is in `invocationFor`, with the rest of the decision, not inline in the
    // view — the check is the gate on every webview command, somewhere a test can drive
    // rather than only read.
    // And the page's own `invoke` reaches Compare Versions only.
    expect(view).toContain('pageInvocation(message, this.selection)');
    const menu = readFileSync(join(ROOT, 'src', 'core', 'log', 'menu.ts'), 'utf8');
    expect(menu).toContain('isMenuCommand(message.command)');
    // The click-time refusal, from the same table and guard.
    expect(view).toContain('commitMenuRefusal(');
  });

  it('derives the allow-list from the menus rather than restating them', () => {
    // A list maintained beside the thing it guards is one that will eventually disagree
    // with it — which is exactly what happened when the menu grew from five rows to
    // twenty-two and the hand-written allow-list stayed at five.
    const menu = readFileSync(join(ROOT, 'src', 'core', 'log', 'menu.ts'), 'utf8');
    expect(menu).toContain('COMMIT_MENU.map');
    expect(menu).toContain("from './commit-menu'");
  });
});

/** @covers REQ-ARC-031 */
describe('UT-ARC-031 — a panel message is data from a page, not a call from a colleague', () => {
  // The rebase and merge editors took a typed `event` straight from
  // `onDidReceiveMessage`. Every field was checked where it was used, so this was never a
  // hole — but a `null` or a string posted by a page VS Code restored from an older build
  // threw inside `void this.handle(event)` as an unhandled rejection. The Log, History and
  // side-by-side panels already took `unknown`; now all five do.
  it('accepts only an object with a string type', () => {
    expect(isTypedMessage({ type: 'save' })).toBe(true);
    expect(isTypedMessage({ type: 'action', index: 0, action: 'pick' })).toBe(true);
    for (const bad of [null, undefined, 'save', 42, [], {}, { type: 7 }, { kind: 'save' }]) {
      expect(isTypedMessage(bad), JSON.stringify(bad) ?? String(bad)).toBe(false);
    }
  });

  it('is what both editors check first', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    for (const file of ['src/rewrite/rebase-editor.ts', 'src/conflicts/merge-editor.ts']) {
      const source = readFileSync(join(root, file), 'utf8');
      expect(source, file).toContain('private async handle(raw: unknown)');
      expect(source, file).toContain('if (!isTypedMessage(raw)) return;');
      expect(source, file).not.toMatch(/private async handle\(event: \{/);
    }
  });
});


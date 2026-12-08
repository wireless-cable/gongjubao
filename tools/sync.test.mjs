/**
 * Fetch and pull, the pure half — UT-SYN-001, UT-SYN-002, UT-SYN-003, UT-SYN-010.
 *
 * @covers REQ-SYN-001, REQ-SYN-002, REQ-SYN-003, REQ-SYN-010, REQ-SYN-011, REQ-SYN-042
 *
 * IT-SYN-001, IT-SYN-002, IT-SYN-003, IT-SYN-010 and IT-SYN-011 need a real repository
 * with a remote and belong to tier 2.
 */

import { optionLikeOperand, optionLikeRefusal } from '../src/core/sync/operands.ts';
import { describe, it, expect } from 'vitest';
import {
  fetchArgs,
  autoFetchIntervalSeconds, shouldAutoFetch, autoFetchSkipReason,
  MIN_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS, fetchRemoteFor,
} from '../src/core/sync/fetch.ts';
import {
  PULL_OPTIONS, pullArgs, conflictingOptions, defaultPullOptions,
  PULL_DEFAULTS,
  localChangePrompt, choiceFromButton, overwrittenPaths, LOCAL_CHANGE_CHOICES,
} from '../src/core/sync/pull.ts';
import { parseSettingCatalogue } from './spec.mjs';
import { render } from './render.mjs';
import { valueDescription, settingProperties } from './manifest.mjs';
import { autoFetchSwitchedOff } from '../src/core/renamed-settings.ts';
import { readFileSync as readManifestFile } from 'node:fs';

// The Settings editor's text for each value, read where the user reads it, not from a
// table in src/ that nothing shows.
const manifest = JSON.parse(readManifestFile(new URL('../package.json', import.meta.url), 'utf8'));
const nls = JSON.parse(readManifestFile(new URL('../package.nls.json', import.meta.url), 'utf8'));

/** @covers REQ-SYN-001 */
describe('UT-SYN-001 — Fetch reads the remote the branch tracks', () => {
  // It took the first of `git remote`'s alphabetical list.
  it('picks the tracked remote over the first one', () => {
    expect(fetchRemoteFor('origin/main', ['aaa', 'origin'])).toBe('origin');
    expect(fetchRemoteFor('upstream/feature/x', ['origin', 'upstream'])).toBe('upstream');
    // The longest remote that names it, not the first listed.
    expect(fetchRemoteFor('origin/mirror/main', ['origin', 'origin/mirror'])).toBe('origin/mirror');
  });

  it('falls back to origin, then to the first remote', () => {
    expect(fetchRemoteFor(null, ['aaa', 'origin'])).toBe('origin');
    expect(fetchRemoteFor(undefined, ['aaa', 'bbb'])).toBe('aaa');
    expect(fetchRemoteFor('gone/main', ['aaa'])).toBe('aaa');
    expect(fetchRemoteFor(null, [])).toBeUndefined();
  });
});

describe('UT-SYN-001 — fetching', () => {
  it('fetches one remote, and shows progress while it does', () => {
    expect(fetchArgs({ remote: 'origin' })).toEqual([
      'fetch', '--progress', '--end-of-options', 'origin',
    ]);
  });

  it('has no --all: every remote is fetched one at a time, each behind --end-of-options', () => {
    // `fetch --all` re-spawns `fetch <name>` without the terminator on git's sequential path.
    expect(fetchArgs({ all: true })).toEqual(['fetch', '--progress']);
    expect(fetchArgs({ remote: '--upload-pack=/tmp/x' })).toEqual(['fetch', '--progress', '--end-of-options', '--upload-pack=/tmp/x']);
  });

  it('never asks git to touch the working tree', () => {
    // The acceptance is "updates remote-tracking refs and never modifies the working
    // tree". `fetch` cannot, but a flag could — so no argument that writes may appear.
    for (const request of [{ remote: 'origin' }, { remote: 'origin', prune: true }]) {
      const argv = fetchArgs(request).join(' ');
      for (const forbidden of ['--update-head-ok', 'checkout', 'merge', '--force', '--write-fetch-head']) {
        expect(argv, forbidden).not.toContain(forbidden);
      }
    }
  });

  it('terminates options before a remote name', () => {
    // A remote is a repository-supplied string. `git remote add -- --upload-pack=x` is
    // refused, but a name written straight into `.git/config` is not.
    const argv = fetchArgs({ remote: '--upload-pack=/tmp/x' });
    expect(argv.indexOf('--end-of-options')).toBeLessThan(argv.indexOf('--upload-pack=/tmp/x'));
  });

  it('prunes only when asked', () => {
    expect(fetchArgs({ remote: 'origin' })).not.toContain('--prune');
    expect(fetchArgs({ remote: 'origin', prune: true })).toContain('--prune');
  });

  it('leaves tag pruning to git: no --prune-tags and no --no-prune-tags', () => {
    // git's fetch.pruneTags / remote.<r>.pruneTags decide; without them git deletes no local tag (IT-SYN-002).
    for (const request of [{ remote: 'origin' }, { remote: 'origin', prune: true }, {}]) {
      expect(fetchArgs(request)).not.toContain('--no-prune-tags');
      expect(fetchArgs(request)).not.toContain('--prune-tags');
    }
  });
});

/** @covers REQ-SYN-003 */
describe('UT-SYN-003 — git decides which tags come', () => {
  it('passes neither --tags nor --no-tags, so remote.<name>.tagOpt applies', () => {
    // Measured on git 2.56 with this argument vector: tagOpt=--no-tags fetched no tag, tagOpt=--tags every one.
    for (const request of [{ remote: 'origin' }, { remote: 'origin', prune: true }]) {
      expect(fetchArgs(request).filter((arg) => arg === '--tags' || arg === '--no-tags')).toEqual([]);
    }
  });

  it('has no fetchTags setting to shadow git with (REQ-SET-012)', () => {
    expect(settingProperties(manifest)['gongjubao.fetchTags']).toBeUndefined();
    expect(parseSettingCatalogue().find((row) => row.key === 'fetchTags')).toBeUndefined();
  });
});

/** @covers REQ-SYN-002 */
describe('UT-SYN-002 — automatic fetch', () => {
  const context = (over = {}) => ({ enabled: true, trusted: true, hasRemote: true, ...over });

  it('is off unless it is asked for', () => {
    expect(shouldAutoFetch(context({ enabled: false }))).toBe(false);
  });

  it('is off at an interval of 0, and below (autoFetch.enabled is merged into it)', () => {
    expect(autoFetchIntervalSeconds(0)).toBe(null);
    expect(autoFetchIntervalSeconds(-5)).toBe(null);
    expect(settingProperties(manifest)['gongjubao.autoFetch.enabled']).toBeUndefined();
    expect(settingProperties(manifest)['gongjubao.autoFetch.intervalSeconds'].minimum).toBe(0);
  });

  it('keeps auto-fetch off while an old autoFetch.enabled: false is in the user or workspace settings, an interval or not', () => {
    // The user and workspace values, as `leftovers` reads them. On main an interval with
    // `enabled: false` fetched never; an interval must not switch it on.
    expect(autoFetchSwitchedOff([false, undefined])).toBe(true);
    expect(autoFetchSwitchedOff([true, false])).toBe(true);
    expect(autoFetchSwitchedOff([true, undefined])).toBe(false);
    expect(autoFetchSwitchedOff([undefined, undefined])).toBe(false);
  });

  it('never runs in an untrusted workspace', () => {
    // A fetch runs the repository's configured transport and credential helpers.
    expect(shouldAutoFetch(context({ trusted: false }))).toBe(false);
    expect(autoFetchSkipReason(context({ trusted: false }))).toMatch(/not trusted/);
  });

  it('does not run where there is no remote to fetch from', () => {
    expect(shouldAutoFetch(context({ hasRemote: false }))).toBe(false);
    expect(autoFetchSkipReason(context({ hasRemote: false }))).toMatch(/no remote/);
  });

  it('says nothing when it was simply switched off', () => {
    // A skip the user chose needs no explanation; one they did not does.
    expect(autoFetchSkipReason(context({ enabled: false }))).toBe(null);
  });

  it('clamps the interval rather than honouring a value that would misbehave', () => {
    expect(autoFetchIntervalSeconds(1200)).toBe(1200);
    expect(autoFetchIntervalSeconds(1)).toBe(MIN_INTERVAL_SECONDS);
    expect(autoFetchIntervalSeconds(Number.NaN)).toBe(MIN_INTERVAL_SECONDS);
    expect(autoFetchIntervalSeconds(10 ** 9)).toBe(MAX_INTERVAL_SECONDS);
    expect(autoFetchIntervalSeconds(90.7)).toBe(90);
  });
});

/** @covers REQ-SYN-010 */
describe('UT-SYN-010 — the pull options', () => {
  it('offers every option the requirement names', () => {
    // REQ-SYN-010's six, and REQ-SYN-042's seventh — which the requirement adds because a
    // user who wants the autostash *off* had no way to say so while it was absent.
    expect(PULL_OPTIONS.map((option) => option.flag).sort()).toEqual(
      ['--autostash', '--ff-only', '--no-commit', '--no-ff', '--no-verify', '--rebase', '--squash'],
    );
  });

  it('describes each in prose, not as a bare flag name', () => {
    for (const option of PULL_OPTIONS) {
      expect(option.description.length, option.id).toBeGreaterThan(40);
      // The requirement forbids offering the flag as its own explanation.
      expect(option.description, option.id).not.toContain(option.flag);
      expect(option.title, option.id).not.toContain('--');
    }
  });

  it('maps each option to the documented git flag, which is what the console shows', () => {
    expect(pullArgs({ remote: 'origin', branch: 'main', options: ['rebase'] })).toEqual([
      'pull', '--progress', '--rebase', '--end-of-options', 'origin', 'refs/heads/main',
    ]);
    expect(pullArgs({ remote: 'origin', branch: 'main', options: ['squash', 'noCommit'] })).toEqual([
      'pull', '--progress', '--squash', '--no-commit', '--end-of-options', 'origin', 'refs/heads/main',
    ]);
  });

  it('emits the flags in the order the dialog lists them, whatever order they were chosen', () => {
    const a = pullArgs({ remote: 'o', branch: 'b', options: ['noVerify', 'rebase'] });
    const b = pullArgs({ remote: 'o', branch: 'b', options: ['rebase', 'noVerify'] });
    expect(a).toEqual(b);
  });

  it('refuses a remote git pull would hand its fetch as an option, and qualifies the branch', () => {
    // `--end-of-options` does not protect them: pull forwards its operands to its own fetch,
    // where `--upload-pack=<path>` runs <path> (measured through GitExecutor).
    expect(pullArgs({ remote: '--upload-pack=/tmp/x', branch: 'main' })).toBeNull();
    // The branch goes as refs/heads/…, so it can lead with neither `-` (an option) nor `+` (a
    // refspec's force mark: `pull origin +main` force-fetched and merged `main`).
    expect(pullArgs({ remote: 'origin', branch: '--upload-pack=/tmp/x' })?.at(-1)).toBe('refs/heads/--upload-pack=/tmp/x');
    expect(pullArgs({ remote: 'origin', branch: '+main' })?.at(-1)).toBe('refs/heads/+main');
    expect(pullArgs({ remote: 'origin', branch: 'refs/tags/v1' })?.at(-1)).toBe('refs/tags/v1');
    // The control: an ordinary pair, and a name with a dash that is not leading.
    expect(pullArgs({ remote: 'origin', branch: 'fix--upload-pack' })).toEqual(['pull', '--progress', '--end-of-options', 'origin', 'refs/heads/fix--upload-pack']);
    expect(optionLikeOperand('origin', 'main')).toBeNull();
    expect(optionLikeOperand('origin', '--upload-pack=/tmp/x')).toBe('--upload-pack=/tmp/x');
    const said = optionLikeRefusal('--upload-pack=/tmp/x');
    expect(said.args).toEqual(['--upload-pack=/tmp/x']);
  });

  it('names the pairs that contradict each other', () => {
    expect(conflictingOptions(['rebase', 'noFf'])).toEqual([['noFf', 'rebase']]);
    expect(conflictingOptions(['ffOnly', 'rebase'])).toEqual([['ffOnly', 'rebase']]);
    expect(conflictingOptions(['squash', 'noCommit'])).toEqual([]);
    expect(conflictingOptions([])).toEqual([]);
  });

  it('reports a contradiction once, not once per direction', () => {
    expect(conflictingOptions(['rebase', 'ffOnly'])).toHaveLength(1);
  });
});

/** @covers REQ-SYN-042 */
describe('UT-SYN-042 — the pull button\'s default, and the value that defers', () => {
  it('ticks rebase and autostash, and nothing else', () => {
    expect(defaultPullOptions('rebaseAutostash')).toEqual(['rebase', 'autostash']);
  });

  it('sends `--rebase --autostash` and no third flag', () => {
    // The acceptance, verbatim: "With no options chosen, the Git console shows
    // `pull --progress --rebase --autostash`." A `--fast-forward`
    // beside them is deliberately absent — `--ff` with `--rebase` is accepted and does
    // nothing, and `--ff-only` refuses a diverged pull outright, so neither can be a default.
    expect(pullArgs({ remote: 'origin', branch: 'main', options: defaultPullOptions('rebaseAutostash') }))
      .toEqual(['pull', '--progress', '--rebase', '--autostash', '--end-of-options', 'origin', 'refs/heads/main']);
    expect(PULL_OPTIONS.map((option) => option.flag)).not.toContain('--ff');
    expect(PULL_OPTIONS.map((option) => option.flag)).not.toContain('--fast-forward');
  });

  it('sends nothing at all for branchDefault, which is what defers', () => {
    // REQ-SYN-021's reasoning, reused: passing `--no-rebase` to mean "your choice" would
    // override a branch that had asked to rebase. Saying nothing is exactly what defers.
    expect(defaultPullOptions('branchDefault')).toEqual([]);
    expect(pullArgs({ remote: 'origin', branch: 'main', options: defaultPullOptions('branchDefault') }))
      .toEqual(['pull', '--progress', '--end-of-options', 'origin', 'refs/heads/main']);
  });

  it('offers exactly the two values, and describes each', () => {
    expect([...PULL_DEFAULTS]).toEqual(['rebaseAutostash', 'branchDefault']);
    for (const value of PULL_DEFAULTS) {
      expect(valueDescription(manifest, nls, 'pullDefault', value)?.length, value).toBeGreaterThan(40);
    }
    // The deferring value names what it defers *to*, or a reader cannot tell it from "off".
    expect(valueDescription(manifest, nls, 'pullDefault', 'branchDefault')).toContain('pull.rebase');
    expect(valueDescription(manifest, nls, 'pullDefault', 'branchDefault')).toContain('rebase.autoStash');
  });

  it('declares the ffOnly/rebase conflict in both directions', () => {
    // The requirement asks for it both ways round, and `conflictingOptions` reports a pair
    // once — so a one-sided declaration would still produce the refusal and would break the
    // moment the other option was read on its own. Read off both lists.
    const of = (id) => PULL_OPTIONS.find((option) => option.id === id);
    expect(of('rebase').conflictsWith).toContain('ffOnly');
    expect(of('ffOnly').conflictsWith).toContain('rebase');
  });

  it('lets autostash combine with every mode, because git does', () => {
    // Measured on git 2.55 against a clone that was behind with a dirty tracked file:
    // `--rebase`, `--ff-only`, `--no-ff` and `--squash` each stashed, pulled, reported
    // "Applied autostash.", left `git stash list` empty and left the dirty file as it was.
    expect(PULL_OPTIONS.find((option) => option.id === 'autostash').conflictsWith).toBeUndefined();
    for (const mode of ['rebase', 'ffOnly', 'noFf', 'squash']) {
      expect(conflictingOptions([mode, 'autostash']), mode).toEqual([]);
    }
  });
});

/** @covers REQ-SYN-011 */
describe('UT-SYN-011 — pulling onto a dirty working tree', () => {
  it('offers the three choices Smart Checkout offers, in the reference implementation\'s words', () => {
    const prompt = localChangePrompt('Pull', ['src/a.ts', 'src/b.ts']);
    // One sentence in the message, the files and commands in the detail.
    expect(render(prompt.message)).toBe('Your local changes to 2 files would be overwritten by pull.');
    expect(render(localChangePrompt('Pull', ['src/a.ts']).message)).toBe('Your local changes to 1 file would be overwritten by pull.');
    expect(prompt).not.toHaveProperty('title');
    // The buttons stay plain strings: `choiceFromButton` matches the value VS Code hands
    // back against them, so translating one side alone breaks the match.
    expect(prompt.buttons).toEqual(['Smart Pull', 'Force Pull', "Don't Pull"]);
    expect(render(prompt.message)).toContain('would be overwritten by pull');
    expect(LOCAL_CHANGE_CHOICES).toHaveLength(3);
  });

  it('lists the first five files, and says how many more Show Files holds', () => {
    const many = Array.from({ length: 14 }, (_, i) => `src/file-${i}.ts`);
    const prompt = localChangePrompt('Pull', many);
    const body = render(prompt.detail);
    expect(body).toBe('src/file-0.ts\nsrc/file-1.ts\nsrc/file-2.ts\nsrc/file-3.ts\nsrc/file-4.ts\n…and 9 more (Show Files)');
    expect(render(localChangePrompt('Pull', many.slice(0, 5)).detail)).not.toContain('more');
  });

  it('reads a button back as a choice, and anything else as cancel', () => {
    expect(choiceFromButton('Pull', 'Smart Pull')).toBe('smart');
    expect(choiceFromButton('Pull', 'Force Pull')).toBe('force');
    expect(choiceFromButton('Pull', "Don't Pull")).toBe('cancel');
    // Dismissed with Escape: undefined, and that is a cancel, not a default.
    expect(choiceFromButton('Pull', undefined)).toBe('cancel');
  });

  it('takes the affected files out of git\'s own refusal', () => {
    // Real `git pull` output, git 2.55.
    const stderr = [
      'error: Your local changes to the following files would be overwritten by merge:',
      '\tsrc/main.ts',
      '\tdocs/notes.md',
      'Please commit your changes or stash them before you merge.',
      'Aborting',
    ].join('\n');
    expect(overwrittenPaths(stderr)).toEqual(['src/main.ts', 'docs/notes.md']);
  });

  it('takes the files of every block, the untracked ones too', () => {
    // Real `git pull` output, git 2.56: a modified f.txt and an untracked new.txt both in the way.
    const stderr = [
      'error: Your local changes to the following files would be overwritten by merge:',
      '\tf.txt',
      'Please commit your changes or stash them before you merge.',
      'error: The following untracked working tree files would be overwritten by merge:',
      '\tnew.txt',
      'Please move or remove them before you merge.',
      'Aborting',
    ].join('\n');
    expect(overwrittenPaths(stderr)).toEqual(['f.txt', 'new.txt']);
    // Only git's one tab is taken off: a name may begin with a space.
    expect(overwrittenPaths('error: Your local changes to the following files would be overwritten by merge:\n\t lead.txt\nAborting')).toEqual([' lead.txt']);
  });

  it('finds nothing in a refusal that is about something else', () => {
    expect(overwrittenPaths('fatal: could not read from remote repository')).toEqual([]);
    expect(overwrittenPaths('')).toEqual([]);
  });
});

/** @covers REQ-SYN-010 */
describe('UT-SYN-010 — auto-fetch has nothing to explain when it is going to run', () => {
  it('gives no reason when every precondition is met', () => {
    // The three reasons are tested; the fourth answer — "there is no reason, it ran" —
    // was not, so a skip reason invented for the healthy case would have gone unnoticed
    // and shown a notification on every successful background fetch.
    expect(autoFetchSkipReason({ enabled: true, trusted: true, hasRemote: true })).toBe(null);
    expect(shouldAutoFetch({ enabled: true, trusted: true, hasRemote: true })).toBe(true);
  });
});

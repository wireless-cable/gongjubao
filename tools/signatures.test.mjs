/**
 * The signature lookup the Log and blame share (REQ-LOG-115) — UT-LOG-115.
 */
import { describe, it, expect } from 'vitest';
import { SignatureLookup, MAX_SIGNATURE_LOOKUP } from '../src/git/signatures.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);

/** A git that answers `%G?` from `codes`, recording each call; `gate` holds an answer back. */
const fakeGit = (codes, gate) => {
  const calls = [];
  return {
    calls,
    async textOrNull(args, options) {
      calls.push({ args: [...args], cwd: options.cwd });
      if (gate) await gate;
      const hashes = args.slice(args.indexOf('--end-of-options') + 1);
      return hashes.map((hash) => `${hash}\x1f${codes[hash] ?? 'N'}`).join('\0') + '\0';
    },
  };
};

/** @covers REQ-LOG-115 */
describe('UT-LOG-115 — the shared signature lookup', () => {
  it('asks git once per repository for what it does not know, and answers from its cache after', async () => {
    const git = fakeGit({ [A]: 'G', [B]: 'B' });
    const answered = [];
    const lookup = new SignatureLookup(git, (entries) => answered.push(...entries));
    expect(await lookup.request([A, B, C], (hash) => (hash === C ? '/other' : '/repo'))).toEqual([]);
    await lookup.settled();
    expect(git.calls.map((call) => call.cwd).sort()).toEqual(['/other', '/repo']);
    expect(git.calls.find((call) => call.cwd === '/repo').args).toEqual(['log', '--no-walk=unsorted', '--format=%H%x1f%G?', '-z', '--end-of-options', A, B]);
    expect(new Map(answered)).toEqual(new Map([[A, 'signed'], [B, 'invalid'], [C, null]]));
    expect(lookup.known(A)).toBe('signed');
    expect(lookup.known(C)).toBeNull(); // unsigned is known
    // Known now: answered at once, no second process.
    expect(await lookup.request([A, C], () => '/repo')).toEqual([[A, 'signed'], [C, null]]);
    await lookup.settled();
    expect(git.calls).toHaveLength(2);
  });

  it('takes only commit hashes, at most the cap, and skips a hash with no repository', async () => {
    const git = fakeGit({});
    const lookup = new SignatureLookup(git, () => undefined);
    const many = Array.from({ length: MAX_SIGNATURE_LOOKUP + 5 }, (_, i) => i.toString(16).padStart(40, '0'));
    await lookup.request(['--upload-pack=x', 'HEAD', 42, A, ...many], (hash) => (hash === A ? undefined : '/repo'));
    await lookup.settled();
    const asked = git.calls.flatMap((call) => call.args.slice(call.args.indexOf('--end-of-options') + 1));
    expect(asked).not.toContain('--upload-pack=x');
    expect(asked).not.toContain(A);
    expect(asked.length).toBe(MAX_SIGNATURE_LOOKUP - 1); // the cap counts the input, A included
  });

  it('drops an answer that arrives after a reset (the drawing it was for is gone)', async () => {
    let release;
    const git = fakeGit({ [A]: 'G' }, new Promise((resolve) => { release = resolve; }));
    const answered = [];
    const lookup = new SignatureLookup(git, (entries) => answered.push(...entries));
    await lookup.request([A], () => '/repo');
    lookup.reset();
    release();
    await lookup.settled();
    expect(answered).toEqual([]);
    expect(lookup.known(A)).toBeUndefined();
  });
});

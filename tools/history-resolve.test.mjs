/**
 * History for a file that is gone, and commands that know their repository
 * (REQ-HIS-025, REQ-HIS-028).
 *
 * @covers REQ-HIS-025, REQ-HIS-028
 */

import { describe, it, expect } from 'vitest';
import { repositoryForCommand, repositoryForPath } from '../src/core/history/file-history.ts';

const ROOTS = ['/w/app', '/w/app/vendor/sdk', '/w/docs'];

describe('UT-HIS-025 — a path resolves without touching the disk', () => {
  it('resolves a file that no longer exists', () => {
    // The report: a deleted file has a history, and asking for it must not depend on the file
    // still being there to ask about.
    expect(repositoryForPath('/w/app/src/gone.ts', ROOTS))
      .toEqual({ root: '/w/app', path: 'src/gone.ts' });
  });

  it('gives a nested repository its own files, not its parent\'s', () => {
    // Longest prefix first. `PathResolver` applies this rule to files that exist; a path that
    // does not exist deserves the same answer, or a deleted file in a submodule is attributed
    // to the repository around it.
    expect(repositoryForPath('/w/app/vendor/sdk/index.ts', ROOTS))
      .toEqual({ root: '/w/app/vendor/sdk', path: 'index.ts' });
  });

  it('resolves the repository root itself', () => {
    expect(repositoryForPath('/w/app', ROOTS)).toEqual({ root: '/w/app', path: '' });
  });

  it('refuses a path outside every repository', () => {
    expect(repositoryForPath('/elsewhere/file.ts', ROOTS)).toBeNull();
    // Not a prefix match on the string alone: `/w/appendix` is not inside `/w/app`.
    expect(repositoryForPath('/w/appendix/file.ts', ROOTS)).toBeNull();
  });
});

describe('UT-HIS-028 — a command acts on the repository it was invoked from', () => {
  it('takes the repository the surface supplied', () => {
    expect(repositoryForCommand('/w/docs', ROOTS)).toBe('/w/docs');
  });

  it('falls back to the only repository when there is exactly one', () => {
    expect(repositoryForCommand(null, ['/w/app'])).toBe('/w/app');
    expect(repositoryForCommand(undefined, ['/w/app'])).toBe('/w/app');
  });

  it('refuses rather than guessing when there are several', () => {
    // `manager.all[0]` is the defect this requirement is about: correct in a single-root
    // workspace and a guess everywhere else. A guess that writes is worse than a refusal.
    expect(repositoryForCommand(null, ROOTS)).toBeNull();
    expect(repositoryForCommand(undefined, ROOTS)).toBeNull();
  });

  it('ignores a repository the window does not have', () => {
    // The preferred root arrives from a URI or a webview message, which are not trusted input.
    expect(repositoryForCommand('/w/elsewhere', ROOTS)).toBeNull();
    expect(repositoryForCommand('/w/elsewhere', ['/w/app'])).toBe('/w/app');
  });
});

/**
 * The links in the text of the diff and merge columns — UT-DIF-126 (REQ-DIF-126).
 */
import { describe, it, expect, vi } from 'vitest';
import { linkAt } from '../src/core/diff/links.ts';

/** The link at every column of `text`, as [link, first column, last column]. */
const links = (text) => {
  const found = [];
  for (let column = 0; column <= text.length; column++) {
    const link = linkAt(text, column);
    if (link === null) continue;
    const last = found.at(-1);
    if (last && last[0] === link && last[2] === column - 1) last[2] = column;
    else found.push([link, column, column]);
  }
  return found;
};

/** @covers REQ-DIF-126 */
describe('UT-DIF-126 — the link under the pointer in a compared file\'s text', () => {
  it('finds a link from its first to its last character, and nothing beside it', () => {
    expect(links('see https://a.example/b?c=d#e now')).toEqual([['https://a.example/b?c=d#e', 4, 28]]);
    expect(links('http://a.example HTTPS://b.example/')).toEqual([['http://a.example', 0, 15], ['HTTPS://b.example/', 17, 34]]);
  });

  it('leaves out the quotes, brackets and punctuation around a link, and keeps the brackets it opened', () => {
    for (const around of ['[t](#)', '<#>', '"#"', "'#'", '`#`', '#.', '#, b', '(see #).', '見 #。', '"#\\n"', '#\u202e']) {
      expect(links(around.replace('#', 'https://a.example/b')).map(([link]) => link), around).toEqual(['https://a.example/b']);
    }
    expect(links('(https://a.example/b_(c))').map(([link]) => link)).toEqual(['https://a.example/b_(c)']);
  });

  it('finds no link in another scheme, a relative path, or a scheme with no server', () => {
    for (const text of ['command:workbench.action.quit', 'file:///etc/passwd', 'vscode://a.b/c', 'javascript:alert(1)', 'data:text/html,x',
      'ftp://a.example', 'mailto:a@b.example', 'www.a.example', '[t](./docs/a.md)', 'https://', 'xhttps://a.example']) {
      expect(links(text), text).toEqual([]);
    }
  });

  it('gives the whole link of a long line, and none for one too long to open whole', () => {
    const whole = `https://a.example/${'a'.repeat(3000)}`;
    const line = `${'x '.repeat(500_000)}${whole} ${'y '.repeat(500_000)}`;
    expect(linkAt(line, 1_000_000)).toBe(whole);
    expect(linkAt(line, 1_000_000 + whole.length - 1)).toBe(whole);
    const tooLong = `https://a.example/${'a'.repeat(5000)}`;
    for (const column of [0, 2500, tooLong.length - 1]) expect(linkAt(tooLong, column)).toBeNull();
  });

  it('finds no link in an address with a user name or a password, which hides the server', () => {
    for (const text of ['https://good.example%2F@bad.example/', 'https://good.example@bad.example/', 'https://a:b@c.example/', 'https://:b@c.example/']) {
      expect(links(text), text).toEqual([]);
    }
    expect(linkAt('https://a.example/@b', 3)).toBe('https://a.example/@b');
  });

  it('reads each character of a hostile line once, whatever number of addresses start in it', () => {
    const hostile = `${'http:///'.repeat(2000)}${'a'.repeat(9000)}`;
    const test = vi.spyOn(RegExp.prototype, 'test');
    try {
      expect(linkAt(hostile, 8000)).toBeNull();
      expect(test.mock.calls.length).toBeGreaterThan(0);
      expect(test.mock.calls.length).toBeLessThanOrEqual(2 * 4096 + 1);
    } finally {
      test.mockRestore();
    }
  });
});

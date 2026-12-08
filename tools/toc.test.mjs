/**
 * The generated table of contents (tools/toc.mjs): made from the headings, and its check fails on a stale block
 * and passes on a current one.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FILES, withToc } from './toc.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const DOC = [
  '# Title',
  '',
  '<!-- toc -->',
  '- [Old](#old)',
  '<!-- /toc -->',
  '',
  '## Build and `npm ci`',
  '### Run it',
  '```sh',
  '## not a heading',
  '```',
  '## Run it',
  '#### too deep',
  '',
].join('\n');

describe('the generated table of contents', () => {
  it('lists the h2 and h3 headings with GitHub anchors, code blocks and deeper headings left out', () => {
    const lines = withToc(DOC).split('\n');
    const block = lines.slice(lines.indexOf('<!-- toc -->') + 1, lines.indexOf('<!-- /toc -->'));
    expect(block).toEqual([
      '- [Build and npm ci](#build-and-npm-ci)',
      '  - [Run it](#run-it)',
      '- [Run it](#run-it-1)',
    ]);
  });

  it('changes a stale block and leaves a current one as it is', () => {
    const current = withToc(DOC);
    expect(current).not.toBe(DOC);
    expect(withToc(current)).toBe(current);
    expect(withToc(current.replace('## Run it\n#', '## Run it again\n#'))).not.toBe(current.replace('## Run it\n#', '## Run it again\n#'));
  });

  it('refuses a document without the block', () => {
    expect(() => withToc('# Title\n\n## One\n')).toThrow(/no <!-- toc -->/);
  });

  it('keeps every listed file current (run `npm run toc`)', () => {
    for (const file of FILES) {
      const text = readFileSync(join(ROOT, file), 'utf8');
      expect(text, file).toBe(withToc(text));
    }
  });
});

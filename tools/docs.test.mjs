/**
 * The functionality reference's guard rail (tools/docs.mjs).
 *
 * @covers REQ-TST-057
 *
 * The check is only as good as the two parsers under it: a test ID it cannot see is a test
 * the documentation is never asked to describe, and an anchor computed differently from
 * GitHub's is a link that passes here and is dead on the site.
 */
import { describe, expect, it } from 'vitest';
import { anchor, testTitleIds, prefixProblems, longFences, fenceProblems, whereDrift, refreshWhere } from './docs.mjs';

describe('UT-TST-057 — the docs check sees every test ID used as a title', () => {
  it('reads one ID at the head of a title', () => {
    expect(testTitleIds("describe('UT-SYN-001 — fetching', () => {")).toEqual(['UT-SYN-001']);
  });

  it('reads every ID of a title that names several', () => {
    expect(testTitleIds("describe('UT-EDT-020 / UT-EDT-021 / UT-EDT-022 — Explorer decorations', () => {"))
      .toEqual(['UT-EDT-020', 'UT-EDT-021', 'UT-EDT-022']);
  });

  it('reads titles in every quote style, and through an apostrophe later in the title', () => {
    const text = [
      'describe("IT-CMT-021 — Stage", () => {});',
      'it(`E2E-LOG-001 — the log`, () => {});',
      "describe('UT-A11Y-022 — git\\'s own vocabulary', () => {});",
    ].join('\n');
    expect(testTitleIds(text)).toEqual(['IT-CMT-021', 'E2E-LOG-001', 'UT-A11Y-022']);
  });

  it('ignores an ID that is only mentioned in a comment or later in a title', () => {
    expect(testTitleIds("// covers UT-SYN-002\ndescribe('fetching, see UT-SYN-003', () => {});")).toEqual([]);
  });
});

describe('UT-TST-057 — anchors match the ones GitHub generates', () => {
  it('lower-cases, drops punctuation and keeps the em dash out', () => {
    expect(anchor('Fetch, pull, push and Update Project')).toBe('fetch-pull-push-and-update-project');
    expect(anchor('Developer tooling: build, checks, tests and packaging')).toBe('developer-tooling-build-checks-tests-and-packaging');
  });
});

describe('UT-TST-057 — requirement prefixes and areas.json agree, both ways', () => {
  // `areas.json` carried a `prefixes` list nobody read.
  const areas = [{ slug: 'sync', prefixes: ['SYN'] }, { slug: 'log', prefixes: ['LOG', 'A11Y'] }];

  it('is quiet when every used prefix is listed and every listed prefix is used', () => {
    expect(prefixProblems(['REQ-SYN-001', 'REQ-LOG-119', 'REQ-A11Y-020', 'REQ-XXX-001'], [...areas, { slug: 'template', prefixes: ['XXX'] }])).toEqual([]);
  });

  it('names a prefix with no section, and a section prefix with no requirement', () => {
    const problems = prefixProblems(['REQ-SYN-001', 'REQ-NEW-001'], areas);
    expect(problems).toContain('NEW is used by a requirement and listed by no section in areas.json');
    expect(problems).toContain('LOG is listed in areas.json and used by no requirement');
    expect(problems).toContain('A11Y is listed in areas.json and used by no requirement');
    expect(problems).toHaveLength(3);
  });
});

describe('UT-TST-057 — a code fence that swallows the document is reported', () => {
  // A 550-line fence in REQUIREMENTS.md renders every heading after it
  // as code, and the anchor check cannot see them.
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');

  it('accepts short fences, and tildes closing tildes', () => {
    expect(longFences('```sh\nls\n```\n~~~\nx\n~~~\n', 100)).toEqual([]);
    expect(longFences('```md\n~~~\nstill inside\n```\n', 100)).toEqual([]);
  });

  it('reports a fence over the limit, by its opening line and span', () => {
    expect(longFences(`intro\n\`\`\`\n${lines(150)}\n\`\`\`\n`, 100)).toEqual(['fence opened at line 2 spans 151 lines']);
    expect(longFences(`\`\`\`\n${lines(99)}\n\`\`\`\n`, 100)).toEqual([]);
  });

  it('reports a fence that is never closed', () => {
    expect(longFences('# A\n```\nnever closed\n', 100)).toEqual(['fence opened at line 2 is never closed']);
  });
});


describe('UT-TST-057 — a functionality document\'s fences close', () => {
  it('accepts an info string on the opening fence and a bare closing one', () => {
    expect(fenceProblems('```mermaid\nflowchart LR\n```\n\n~~~\n```\n~~~\n')).toEqual([]);
  });

  it('reports text after a closing fence and a fence never closed', () => {
    // A sentence appended to the closing fence: CommonMark keeps the block open, and the next
    // anchor and heading render as code.
    expect(fenceProblems('```mermaid\nA --> B\n```The next sentence.\n<a id="x"></a>\n## X\n'))
      .toEqual(['line 3: text after a closing fence, so the block opened at line 1 stays open',
        'fence opened at line 1 is never closed']);
    expect(fenceProblems('# A\n```\nnever closed\n')).toEqual(['fence opened at line 2 is never closed']);
  });
});

describe('UT-TST-057 — a Where: line still points at its test', () => {
  const file = [
    '/** header naming UT-ABC-002 */',
    ...Array.from({ length: 20 }, (_, i) => `// filler ${i}`),
    // Built from parts, or this very file would carry a UT-ABC-001 title the docs check reads.
    `describe(${"'"}UT-ABC-001 — the first', () => {`,
    "  it('does a thing', () => {});",
    '});',
  ].join('\n');
  const read = (path) => (path === 'tools/abc.test.mjs' ? file : null);
  const entry = (id, where) => `<a id="${id.toLowerCase()}"></a>\n## ${id} — a test\n\n**Where:** ${where} · **Covers:** REQ-ABC-001\n\n`;

  it('accepts the title\'s own line and no other (five lines of slack hid 470 of 1 066)', () => {
    expect(whereDrift(entry('UT-ABC-001', '`tools/abc.test.mjs:22`'), read)).toEqual([]);
    expect(whereDrift(entry('UT-ABC-001', '`tools/abc.test.mjs:21`'), read)).toEqual(['UT-ABC-001: tools/abc.test.mjs:21 is not its line']);
  });

  it('takes a line naming the ID where no title carries it', () => {
    expect(whereDrift(entry('UT-ABC-002', '`tools/abc.test.mjs:1`'), read)).toEqual([]);
    expect(whereDrift(entry('UT-ABC-002', '`tools/abc.test.mjs:2`'), read)).toEqual(['UT-ABC-002: tools/abc.test.mjs:2 is not its line']);
  });

  it('reports a line that has drifted away from the ID, and a file that is gone', () => {
    expect(whereDrift(entry('UT-ABC-001', '`tools/abc.test.mjs:5`'), read))
      .toEqual(['UT-ABC-001: tools/abc.test.mjs:5 is not its line']);
    expect(whereDrift(entry('UT-ABC-001', '`tools/gone.test.mjs:1`'), read))
      .toEqual(['UT-ABC-001: tools/gone.test.mjs does not exist']);
  });

  it('takes a quoted block as the anchor when the ID is only in the header', () => {
    expect(whereDrift(entry('UT-ABC-002', '`tools/abc.test.mjs:1` (header), `tools/abc.test.mjs:23` (the `it` "does a thing")'), read)).toEqual([]);
    expect(whereDrift(entry('UT-ABC-002', '`tools/abc.test.mjs:1` (header), `tools/abc.test.mjs:10` (the `it` "does a thing")'), read))
      .toEqual(['UT-ABC-002: tools/abc.test.mjs:10 is not its line']);
  });
});

describe('UT-TST-057 — `npm run docs` keeps the Where: lines', () => {
  const q = "'";
  const file = [
    '/** header naming UT-ABC-002 */',
    ...Array.from({ length: 30 }, (_, i) => `// filler ${i}`),
    `describe(${q}UT-ABC-001 — the first${q}, () => {`,
    `  it(${q}does a thing${q}, () => {});`,
    '});',
    `describe(${q}UT-ABC-003 / UT-ABC-004 — a pair${q}, () => {});`,
  ].join('\n');
  const read = (path) => (path === 'tools/abc.test.mjs' ? file : null);
  const entry = (id, where) => `<a id="${id.toLowerCase()}"></a>\n## ${id} — a test\n\n**Where:** ${where} · **Covers:** REQ-ABC-001\n\n`;

  it('moves a drifted line to the title, and leaves a current one alone', () => {
    expect(refreshWhere(entry('UT-ABC-001', '`tools/abc.test.mjs:5`'), read).doc).toContain('`tools/abc.test.mjs:32`');
    const current = entry('UT-ABC-001', '`tools/abc.test.mjs:32`');
    expect(refreshWhere(current, read).doc).toBe(current);
    // Two lines off is not near enough: it moves to the title.
    expect(refreshWhere(entry('UT-ABC-001', '`tools/abc.test.mjs:30`'), read).doc).toContain('`tools/abc.test.mjs:32`');
  });

  it('finds an ID that is the second of a title, and a quoted block by its words', () => {
    expect(refreshWhere(entry('UT-ABC-004', '`tools/abc.test.mjs:1`'), read).doc).toContain('`tools/abc.test.mjs:35`');
    const moved = refreshWhere(entry('UT-ABC-002', '`tools/abc.test.mjs:1` (header), `tools/abc.test.mjs:12` (the `it` "does a thing")'), read).doc;
    expect(moved).toContain('`tools/abc.test.mjs:33` (the `it` "does a thing")');
    expect(whereDrift(moved, read)).toEqual([]);
  });

  it('does not take a backticked line reference in the aside for the words to find', () => {
    const where = '`tools/abc.test.mjs:5` (case one at `:6`, case two at `tools/abc.test.mjs:7`)';
    const moved = refreshWhere(entry('UT-ABC-001', where), read);
    expect(moved.unplaced).toEqual([]);
    expect(moved.doc).toContain('`tools/abc.test.mjs:32` (case one at');
    expect(whereDrift(moved.doc, read)).toEqual([]);
  });

  it('finds an ID that is the second of a comma-separated title', () => {
    const comma = [
      ...Array.from({ length: 40 }, (_, i) => `// filler ${i}`),
      `describe(${q}UT-ABC-005, UT-ABC-006 — one block for two IDs${q}, () => {});`,
    ].join('\n');
    const readComma = (path) => (path === 'tools/abc.test.mjs' ? comma : null);
    expect(testTitleIds(comma)).toEqual(['UT-ABC-005', 'UT-ABC-006']);
    const moved = refreshWhere(entry('UT-ABC-006', '`tools/abc.test.mjs:5` (same describe as UT-ABC-005)'), readComma);
    expect(moved.unplaced).toEqual([]);
    expect(moved.doc).toContain('`tools/abc.test.mjs:41` (same describe as UT-ABC-005)');
  });

  it('moves two citations of one file to two titles, not both to the nearer', () => {
    const twice = [
      ...Array.from({ length: 40 }, (_, i) => `// filler ${i}`),
      `describe(${q}UT-ABC-007 — first${q}, () => {});`,
      ...Array.from({ length: 50 }, (_, i) => `// more ${i}`),
      `describe(${q}UT-ABC-007 — second${q}, () => {});`,
    ].join('\n');
    const readTwice = (path) => (path === 'tools/twice.test.mjs' ? twice : null);
    const doc = refreshWhere(entry('UT-ABC-007', '`tools/twice.test.mjs:10`, `tools/twice.test.mjs:60`'), readTwice).doc;
    expect(doc).toContain('`tools/twice.test.mjs:41`, `tools/twice.test.mjs:92`');
  });

  it('reports what it cannot place, and changes nothing there', () => {
    const lost = entry('UT-ABC-009', '`tools/abc.test.mjs:5`');
    const { doc, unplaced } = refreshWhere(lost, read);
    expect(doc).toBe(lost);
    expect(unplaced).toEqual(['UT-ABC-009: tools/abc.test.mjs:5']);
  });
});

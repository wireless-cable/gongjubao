/**
 * The menu contributions — UT-CMD-011, and the structure REQ-CMD-010 fixes.
 *
 * @covers REQ-CMD-010, REQ-CMD-011, REQ-CMD-013, REQ-EDT-007, REQ-EDT-032, REQ-EDT-040,
 * REQ-EDT-041, REQ-EDT-053, REQ-EDT-054, REQ-TW-015
 *
 * Two halves, as elsewhere: fixtures prove each rule rejects what it must, and the real
 * manifest is then held to it. A rule that has nothing to catch in the current manifest
 * is otherwise indistinguishable from a rule that cannot fail.
 *
 * IT-EDT-040, E2E-EDT-040, IT-EDT-041 and E2E-CMD-010 render the menus in a running
 * host; they belong to tiers 2 and 3.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { checkMenuContributions, ALLOWED_MENU_IDS, resolveNls } from './manifest.mjs';


import { CHANGE_ACTIONS, EXPLORER_GIT_ABSENT, explorerGitCommands, repositoryScopedRows, EXPLORER_GIT_MENU } from '../tests/integration/support/spec-tables.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Resolved through `package.nls.json`: REQ-A11Y-020 moved every user-visible manifest
// string into the bundle, so the raw manifest now carries `%key%` and a test asserting
// what a user reads has to look the key up. `checkManifestL10n` is what guards the bundle
// itself; this is only reading it.
const manifest = resolveNls(
  JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')),
  JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8')));
const menus = manifest.contributes.menus;
const submenu = menus['gongjubao.git'];

const rulesOf = (problems) => problems.map(([rule]) => rule);
const commandsIn = (items) => items.map((item) => item.command);

/** A manifest with one submenu, correctly declared and nested. */
const wellFormed = () => ({
  contributes: {
    submenus: [{ id: 'gongjubao.git', label: 'Git' }],
    menus: {
      'editor/context': [{ submenu: 'gongjubao.git', when: 'gongjubao.hasRepository', group: 'a@1' }],
      'gongjubao.git': [{ command: 'gongjubao.showDiff', when: 'gongjubao.hasRepository', group: 'a@1' }],
    },
  },
});

/** @covers REQ-CMD-011 */
describe('UT-CMD-011 — every contribution has a menu id and a when clause', () => {
  it('accepts a well-formed set', () => {
    expect(checkMenuContributions({ manifest: wellFormed() })).toEqual([]);
  });

  it('rejects a menu id the requirement does not name', () => {
    const broken = wellFormed();
    broken.contributes.menus['editor/contxt'] = [
      { command: 'gongjubao.showDiff', when: 'gongjubao.hasRepository', group: 'a@1' },
    ];
    // A misspelt id is not an error in VS Code — the contribution simply never appears.
    expect(rulesOf(checkMenuContributions({ manifest: broken }))).toContain('REQ-CMD-011');
  });

  it('rejects a contribution with no when clause', () => {
    const broken = wellFormed();
    delete broken.contributes.menus['gongjubao.git'][0].when;
    expect(rulesOf(checkMenuContributions({ manifest: broken }))).toContain('REQ-CMD-011');
  });

  it('names ids the requirements list, and nothing invented', () => {
    expect(ALLOWED_MENU_IDS).toEqual([
      // REQ-CMD-011's list, as specified…
      'editor/context', 'editor/title', 'editor/lineNumber/context', 'explorer/context',
      'scm/title', 'scm/resourceState/context', 'view/title', 'view/item/context',
      'commandPalette',
      // …and REQ-CMD-013's one addition, which REQ-EDT-007 needs.
      'scm/change/title',
      // …and REQ-CMT-090's: the Changes page's right-click menu.
      'webview/context',
    ]);
  });

  it('holds the real manifest to all of it', () => {
    expect(checkMenuContributions({ manifest })).toEqual([]);
    for (const [location, items] of Object.entries(menus)) {
      for (const item of items) expect(item.when, `${location} / ${item.command ?? item.submenu}`).toBeTruthy();
    }
  });
});

/** @covers REQ-CMD-010 */
describe('UT-CMD-010 — grouping, nesting, and nothing shown disabled', () => {
  it('rejects a submenu that is nested but never declared', () => {
    const broken = wellFormed();
    broken.contributes.submenus = [];
    expect(rulesOf(checkMenuContributions({ manifest: broken }))).toContain('REQ-CMD-010');
  });

  it('rejects a submenu that is declared but nested nowhere', () => {
    const broken = wellFormed();
    broken.contributes.menus['editor/context'] = [];
    expect(rulesOf(checkMenuContributions({ manifest: broken }))).toContain('REQ-CMD-010');
  });

  it('rejects an item greyed out instead of omitted', () => {
    const broken = wellFormed();
    broken.contributes.menus['gongjubao.git'][0].enablement = 'false';
    expect(rulesOf(checkMenuContributions({ manifest: broken }))).toContain('REQ-CMD-010');

    const hidden = wellFormed();
    hidden.contributes.menus['gongjubao.git'][0].when = 'false';
    expect(rulesOf(checkMenuContributions({ manifest: hidden }))).toContain('REQ-CMD-010');
  });

  it('allows when=false in the palette, which is how a context-only command is hidden', () => {
    const palette = wellFormed();
    palette.contributes.menus.commandPalette = [{ command: 'gongjubao.stage', when: 'false' }];
    expect(checkMenuContributions({ manifest: palette })).toEqual([]);
  });

  it('rejects an item with no group, whose position would be undefined', () => {
    const broken = wellFormed();
    delete broken.contributes.menus['gongjubao.git'][0].group;
    expect(rulesOf(checkMenuContributions({ manifest: broken }))).toContain('REQ-CMD-010');
  });

  it('groups the real submenu, in order, with no gaps in a group', () => {
    const groups = submenu.map((item) => item.group.split('@')[0]);
    // `1_history` leads: "what happened to this file" reads before "compare this with
    // that", and REQ-HIS-024 put Show History here because the palette was the only route
    // to it. The ordinals within each group are what this test really guards — a gap means
    // an entry was removed and its neighbours left renumbered around a hole.
    // `6_remote` last, and after `5_ignore` deliberately: opening the file somewhere else is
    // the least local thing in the menu. REQ-EDT-052 puts the two commands here because they
    // would otherwise work and appear in no menu at all.
    expect([...new Set(groups)]).toEqual([
      '1_history', '2_compare', '3_change', '4_revert', '5_ignore', '6_remote',
    ]);
    for (const name of new Set(groups)) {
      const ordinals = submenu
        .filter((item) => item.group.startsWith(`${name}@`))
        .map((item) => Number(item.group.split('@')[1]));
      expect(ordinals).toEqual(ordinals.map((_, index) => index + 1));
    }
  });
});

/** @covers REQ-EDT-040 */
describe('UT-EDT-040 — one Git submenu on the editor', () => {
  it('puts a single submenu on editor/context, not a row of loose entries', () => {
    expect(menus['editor/context']).toHaveLength(1);
    expect(menus['editor/context'][0].submenu).toBe('gongjubao.git');
    expect(manifest.contributes.submenus).toContainEqual({ id: 'gongjubao.git', label: 'Git' });
  });

  it('carries every entry the requirement names that this build implements', () => {
    // REQ-CMD-010 requires an unimplemented item to be omitted rather than shown disabled,
    // so only the entries this build implements are asserted.
    expect(commandsIn(submenu)).toEqual(expect.arrayContaining([
      'gongjubao.showDiff',
      'gongjubao.compareWithBranch',
      'gongjubao.compareWithRevision',
      'gongjubao.rollback',
      'gongjubao.addToGitignore',
    ]));
  });

  it('offers both ignore targets, and only where they would do something', () => {
    for (const command of ['gongjubao.addToGitignore', 'gongjubao.addToExclude']) {
      const entry = submenu.find((item) => item.command === command);
      // REQ-EDT-031: the key is false for a file git already tracks.
      expect(entry.when).toContain('gongjubao.activeFileUntracked');
    }
  });

  it('contributes every submenu command to the palette as well (REQ-CMD-002)', () => {
    const palette = new Set(commandsIn(menus.commandPalette));
    for (const item of submenu) expect(palette.has(item.command), item.command).toBe(true);
  });
});

/** @covers REQ-EDT-007, REQ-CMD-013 */
describe('UT-EDT-007 — the inline change widget', () => {
  const widget = menus['scm/change/title'];

  it('carries stage and rollback, in that order, as buttons', () => {
    expect(commandsIn(widget)).toEqual(['gongjubao.stageChange', 'gongjubao.rollbackChange']);
    // `navigation` is what makes them buttons on the widget rather than overflow items.
    for (const item of widget) expect(item.group).toMatch(/^navigation@/);
  });

  it('appears on our own quick-diff markers and not on another provider\'s', () => {
    // The built-in Git extension gates its own contributions the same way, on its own
    // scheme. Without this both sets of buttons would appear on both providers' changes.
    for (const item of widget) expect(item.when).toContain('originalResource =~ /^gongjubao-git:/');
  });

  it('binds a key to each, so a hunk action needs no mouse', () => {
    // the verified Vcs.RollbackChangedLines binding, in the editor. The changes view
    // keeps the same key for the whole-file rollback; the `when` clauses separate them. Since
    // WP-5.0 every binding also carries the keymap-profile guard (REQ-CMD-031), so the editor
    // scope is matched rather than compared whole.
    const inEditor = (command) =>
      manifest.contributes.keybindings.find(
        (k) => k.command === command && (k.when ?? '').includes('editorTextFocus'),
      );
    expect(inEditor('gongjubao.rollbackChange').key).toBe('ctrl+alt+z');
    expect(inEditor('gongjubao.stageChange').key).toBe('ctrl+alt+a');
    expect(inEditor('gongjubao.stageChange').when).toContain('gongjubao.hasRepository');
  });

  it('does not bind one key to two commands in the same context', () => {
    const seen = new Map();
    for (const binding of manifest.contributes.keybindings) {
      const slot = `${binding.key} @ ${binding.when ?? ''}`;
      expect(seen.has(slot), `${slot} is bound to both ${seen.get(slot)} and ${binding.command}`).toBe(false);
      seen.set(slot, binding.command);
    }
  });
});

/** @covers REQ-EDT-032 */
describe('UT-EDT-032 — the ignore actions in the Explorer', () => {
  it('nests them under their own Git submenu, not the editor\'s', () => {
    const [entry] = menus['explorer/context'];
    expect(entry.submenu).toBe('gongjubao.explorerGit');
    // The editor's submenu carries comparisons and change actions, none of which the
    // Explorer can act on. Reusing it would put nine dead entries on a right-click.
    const explorer = commandsIn(menus['gongjubao.explorerGit']);
    expect(explorer).toContain('gongjubao.addToGitignore');
    expect(explorer).toContain('gongjubao.addToExclude');
    // Asserted by what must not be there rather than by an exact list: REQ-HIS-024 added
    // Show History to this submenu, and an exact list would have to be edited every time
    // something legitimately joins — which is a test that reports change, not breakage.
    // What matters is that the editor-only actions stay out.
    expect(explorer).not.toContain('gongjubao.stageChange');
    expect(explorer).not.toContain('gongjubao.compareWithClipboard');
    expect(explorer).not.toContain('gongjubao.rollbackChange');
  });

  it('does not gate them on the active file, which says nothing about the clicked one', () => {
    // REQ-EDT-031 is satisfied here by refusing at the point of use, because an
    // `explorer/context` when-clause can ask about a path but not about its git status.
    for (const item of menus['gongjubao.explorerGit']) {
      expect(item.when).not.toContain('activeFileUntracked');
    }
  });
});

/** @covers REQ-EDT-053 */
describe('UT-EDT-053 — the Explorer\'s Git submenu carries the whole menu', () => {
  const submenu = menus['gongjubao.explorerGit'];
  const registered = new Set(manifest.contributes.commands.map((entry) => entry.command));

  it('contributes every row of the table, in its groups and order', () => {
    // The table is the contract and the manifest is held to it, rather than the other way
    // round: the manifest cannot say what *scope* a row has, and that is the half REQ-EDT-054
    // turns on.
    expect(submenu.map((item) => [item.command, item.group]))
      .toEqual(EXPLORER_GIT_MENU.map((row) => [row.command, row.group]));
  });

  it('holds the twenty-two items the reference implementation shows, and Compare with Worktree…', () => {
    expect(submenu).toHaveLength(23);
    for (const original of ['gongjubao.addToGitignore', 'gongjubao.addToExclude',
      'gongjubao.showHistory', 'gongjubao.openOnRemote', 'gongjubao.copyLinkToRemote']) {
      expect(explorerGitCommands(), original).toContain(original);
    }
  });

  it('names only commands this build registers', () => {
    // REQ-LOG-121, which REQ-EDT-053 declines to relax: a row naming a command that does not
    // exist is absent, not greyed. This is the rule that decides what the table may contain.
    for (const command of explorerGitCommands()) {
      expect(registered.has(command), command).toBe(true);
    }
  });

  it('says which rows of the requirement\'s table are missing, and they really are', () => {
    // **These four are not registered**, though REQ-EDT-053's table could be read as "every one
    // of them is a command this build already registers"; counted against the manifest. The control is below: if one of them were ever added, this fails and the
    // row belongs in the table instead of in the list of what is absent.
    expect(EXPLORER_GIT_ABSENT.map((row) => row.label)).toEqual([
      'Commit File\u2026', 'Show Current Revision', 'Reset HEAD\u2026', 'Clone\u2026',
    ]);
    for (const row of EXPLORER_GIT_ABSENT) {
      expect(row.why.length, row.label).toBeGreaterThan(30);
    }
    // `manifest` is already nls-resolved at the top of this file, so the titles here are
    // the ones a user reads.
    const titles = new Set(manifest.contributes.commands.map((entry) => entry.title));
    // The control: a title set that resolved to nothing would report every row as absent,
    // which is the same answer this assertion wants and would never fail.
    expect(titles.has('New Branch\u2026'), [...titles].slice(0, 5).join(' | ')).toBe(true);
    for (const row of EXPLORER_GIT_ABSENT) {
      expect(titles.has(row.label), `${row.label} is registered now`).toBe(false);
    }
  });

  it('gates every row on there being a repository at all', () => {
    for (const item of submenu) {
      expect(item.when, item.command).toContain('gongjubao.hasRepository');
    }
  });
});

/** @covers REQ-EDT-054 */
describe('UT-EDT-054 — a menu opened on a file acts on that file\'s repository', () => {
  it('declares a scope for every row, and eleven of them are repository-level', () => {
    // The rows that can go wrong silently. A file-scoped row acts on the URI VS Code hands
    // it; a repository-scoped one has to be told which repository, and getting that wrong is
    // a branch in a repository nobody looked at.
    for (const row of EXPLORER_GIT_MENU) {
      expect(['file', 'repository'], row.command).toContain(row.scope);
    }
    expect(repositoryScopedRows().map((row) => row.command)).toEqual([
      'gongjubao.push', 'gongjubao.pull', 'gongjubao.fetch',
      'gongjubao.merge', 'gongjubao.rebase',
      'gongjubao.showBranches', 'gongjubao.createBranch', 'gongjubao.createTag',
      'gongjubao.stashChanges', 'gongjubao.showStash',
      'gongjubao.manageRemotes',
    ]);
  });

  it('keeps the workspace-wide operation out of a menu opened on one file', () => {
    // REQ-EDT-054's constraint: Update Project is REQ-SYN-020's every-repository operation by
    // definition, so it is either absent here or labelled with its scope. Absent is the
    // honest one — a row that means something different from every row above it.
    expect(explorerGitCommands()).not.toContain('gongjubao.updateProject');
    expect(explorerGitCommands()).not.toContain('gongjubao.fetchAllRemotes');
  });
});

/** @covers REQ-EDT-041 */
describe('UT-EDT-041 — the line-number gutter menu', () => {
  it('is contributed, and the four change actions are in it, in order', () => {
    // **Asserted as a subsequence, not as the whole menu** — REQ-BLM-020 puts the blame
    // toggle and REQ-BLM-024 the copy actions in this same menu, and an exact-list assertion
    // makes adding a *correct* entry a failure. What this requirement is about is
    // that the four change actions are reachable there and read in the order the popup uses
    // them; it is not about the menu holding nothing else.
    const inMenu = commandsIn(menus['editor/lineNumber/context']);
    const changes = [
      'gongjubao.rollbackChange',
      'gongjubao.showDiffForChange',
      'gongjubao.copyPreviousContent',
      'gongjubao.stageChange',
    ];
    expect(inMenu.filter((command) => changes.includes(command))).toEqual(changes);
  });

  it('puts blame ahead of the change actions, and gates it on the annotations', () => {
    // REQ-BLM-020's entries live in group `0_blame`, before the changes in `1_change`, so the
    // reason for right-clicking a line number that a user does most often is at the top.
    const entries = menus['editor/lineNumber/context'];
    const blame = entries.filter((entry) => (entry.group ?? '').startsWith('0_blame'));
    expect(blame.map((entry) => entry.command)).toEqual([
      'gongjubao.annotateFromMenu',
      'gongjubao.hideAnnotationsFromMenu',
      'gongjubao.copyRevisionNumber',
      'gongjubao.copyCommitDetails',
      // REQ-EDT-056: the annotated line's commit on its remote.
      'gongjubao.openCommitOnRemote',
      'gongjubao.copyCommitLink',
      // REQ-EDT-057.
      'gongjubao.openPullRequest',
    ]);
    // A toggle names the state it moves to, which two entries on one context key is how you
    // spell in a manifest — the title is fixed there and cannot depend on a key.
    expect(blame[0].when).toContain('!gongjubao.blameVisible');
    expect(blame[1].when).toContain('gongjubao.blameVisible');
    // Beside other extensions' entries the entry names us, *GongJuBao:
    // Blame*; everywhere else it is *Blame*. A menu item takes its command's title, so the
    // menu names a palette-hidden second command.
    const titles = new Map(manifest.contributes.commands.map((command) => [command.command, command.title]));
    expect(titles.get(blame[0].command)).toBe('GongJuBao: Blame');
    expect(titles.get(blame[1].command)).toBe('GongJuBao: Hide Blame');
    expect(titles.get('gongjubao.annotate')).toBe('Blame');
    expect(titles.get('gongjubao.hideAnnotations')).toBe('Hide Blame');
    for (const command of ['gongjubao.annotateFromMenu', 'gongjubao.hideAnnotationsFromMenu']) {
      expect(menus.commandPalette.find((entry) => entry.command === command)?.when, command).toBe('false');
    }
    // And the copy actions act on an annotated line, so they are not offered without one.
    for (const entry of blame.slice(2)) expect(entry.when).toContain('gongjubao.blameVisible');
  });
});

/** @covers REQ-EDT-002 */
describe('UT-EDT-002 — all four change actions are reachable', () => {
  const byId = new Map(manifest.contributes.commands.map((command) => [command.command, command.title]));

  // Derived from the catalogue rather than restated, so a title that changes in one
  // place and not the other fails here instead of shipping.
  it.each(CHANGE_ACTIONS.map((action) => [action.id, action.title]))(
    'contributes %s under the title the popup uses',
    (id, title) => {
      expect(byId.get(`gongjubao.${id}`)).toBe(title);
    },
  );

  it('offers all four at the line the marker is on', () => {
    // Containment rather than equality: the menu is allowed to carry more, and since
    // WP-5.22 it does. What this asserts is that none of the four went missing.
    const inMenu = new Set(commandsIn(menus['editor/lineNumber/context']));
    for (const action of CHANGE_ACTIONS) {
      expect(inMenu.has(`gongjubao.${action.id}`), action.id).toBe(true);
    }
  });
});

/**
 * UT-TW-015 — a title-bar action is an icon, never a word.
 *
 * @covers REQ-TW-015
 *
 * A title-bar action shown as a big word is not readable, and the cause is a manifest omission
 * rather than anything in the code: VS Code renders a `navigation` action with no icon as its
 * title text.
 *
 * The rule is in `checkMenuContributions` so `npm run check:manifest` enforces it on every
 * future contribution; this is the pair of controls that shows it can fail and does not
 * fire on the correct answer. Without the first case the rule is indistinguishable from one
 * that never runs — which is what the real manifest passing, on its own, would prove.
 */
describe('UT-TW-015 — title-bar actions declare an icon', () => {
  const withMenus = (commands, items) => checkMenuContributions({
    manifest: { contributes: { commands, menus: { 'view/title': items } } },
  }).filter(([rule]) => rule === 'REQ-TW-015');

  const item = { command: 'x.a', group: 'navigation@1', when: 'view == x' };

  it('rejects a navigation action whose command has no icon', () => {
    const problems = withMenus([{ command: 'x.a', title: 'Fetch' }], [item]);
    expect(problems).toHaveLength(1);
    expect(problems[0][1]).toContain('declares no icon');
  });

  it('accepts the same action once it has one', () => {
    expect(withMenus([{ command: 'x.a', title: 'Fetch', icon: '$(cloud-download)' }], [item])).toEqual([]);
  });

  it('rejects an icon that is not a codicon, which would not follow the theme', () => {
    const problems = withMenus([{ command: 'x.a', title: 'Fetch', icon: 'media/fetch.png' }], [item]);
    expect(problems).toHaveLength(1);
    expect(problems[0][1]).toContain('not a codicon reference');
  });

  it('asks nothing of a non-navigation action, which renders as text in the overflow menu', () => {
    expect(withMenus([{ command: 'x.a', title: 'Fetch' }],
      [{ ...item, group: '1_sync@1' }])).toEqual([]);
  });

  it('leaves the real manifest clean, which is the positive control', () => {
    const navigation = Object.entries(menus).filter(([location]) => location === 'view/title')
      .flatMap(([, items]) => items).filter((entry) => String(entry.group).startsWith('navigation'));
    // The control for the control: if this list is ever empty the case above proves nothing.
    expect(navigation.length).toBeGreaterThan(0);
    expect(checkMenuContributions({ manifest }).filter(([rule]) => rule === 'REQ-TW-015')).toEqual([]);
  });

  it('gives every title-bar icon a title, because the title is the tooltip', () => {
    // REQ-TW-015's second half. An icon with no hover text is a button nobody can identify,
    // which is the failure this requirement was reported for, one step further on.
    const byId = new Map(manifest.contributes.commands.map((command) => [command.command, command]));
    for (const entry of (menus['view/title'] ?? []).filter((e) => String(e.group).startsWith('navigation'))) {
      const command = byId.get(entry.command);
      expect(command?.title, entry.command).toBeTruthy();
      expect(command?.title, entry.command).not.toMatch(/^%.*%$/);
    }
  });
});

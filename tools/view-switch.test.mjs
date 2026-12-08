/**
 * UT-DIF-104 — the title-bar button that switches a diff or a merge between VS Code's editor and this
 * extension's view: the four commands, their icon and title,
 * and the when clauses that show each only where a switch can be made.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const nls = JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8'));
const title = (id) => nls[String(manifest.contributes.commands.find((command) => command.command === id)?.title).replace(/^%|%$/g, '')];

const SWITCHES = {
  'gongjubao.diff.switchToNative': {
    title: 'Switch to VS Code\'s Diff Editor', when: "activeWebviewPanelId == 'gongjubao.sideBySideDiff'",
  },
  'gongjubao.diff.switchToSideBySide': {
    title: 'Switch to the Side-by-Side View', when: 'isInDiffEditor && !isInEmbeddedDiffEditor && resourceScheme != untitled',
  },
  'gongjubao.merge.switchToNative': {
    // Shown with the built-in Git off too; a click then says why (IT-DIF-104).
    title: 'Switch to VS Code\'s Merge Editor', when: "activeWebviewPanelId == 'gongjubao.mergeEditor'",
  },
  'gongjubao.merge.switchToOurs': {
    title: 'Switch to GongJuBao\'s Merge View', when: 'isMergeEditor',
  },
};

/** @covers REQ-DIF-104 */
describe('UT-DIF-104 — the switch button, where it shows and what it says', () => {
  it('contributes four commands with the swap icon, each titled with where it goes', () => {
    for (const [id, expected] of Object.entries(SWITCHES)) {
      const command = manifest.contributes.commands.find((each) => each.command === id);
      expect(command, id).toBeDefined();
      expect(command.icon, id).toBe('$(arrow-swap)');
      expect(title(id), id).toBe(expected.title);
    }
  });

  it('puts each in the editor title bar, shown only on a tab it can switch', () => {
    const entries = manifest.contributes.menus['editor/title'] ?? [];
    for (const [id, expected] of Object.entries(SWITCHES)) {
      const entry = entries.find((each) => each.command === id);
      expect(entry, id).toBeDefined();
      expect(entry.group, id).toMatch(/^navigation/);
      expect(entry.when, id).toBe(expected.when);
    }
    // 3 A: the three-pane compare has nothing to switch to; untitled documents (Compare with Clipboard) neither.
    expect(entries.filter((each) => Object.hasOwn(SWITCHES, each.command)).map((each) => each.when).join(' ')).not.toContain('gongjubao.threeWay');
  });

  it('offers Open in VS Code\'s Merge Editor on a conflict row\'s menu in Changes, and not in the Command Palette', () => {
    const id = 'gongjubao.merge.openNative';
    expect(title(id)).toBe('Open in VS Code\'s Merge Editor');
    const entry = (manifest.contributes.menus['webview/context'] ?? []).find((each) => each.command === id);
    expect(entry?.when).toBe("webviewId == 'gongjubao.changes' && viewItem == file.conflicted");
    expect((manifest.contributes.menus.commandPalette ?? []).find((each) => each.command === id)?.when).toBe('false');
  });

  it('offers them in the Command Palette only where the button shows', () => {
    const palette = manifest.contributes.menus.commandPalette ?? [];
    for (const [id, expected] of Object.entries(SWITCHES)) {
      expect(palette.find((each) => each.command === id)?.when, id).toBe(expected.when);
    }
  });
});

/**
 * UT-DIF-121 — Open File in the side-by-side diff's title bar, at its top right, beside the button that
 * switches to VS Code's diff. Left of the switch button, shown only
 * while a column of the diff is a working-tree file that exists (`gongjubao.diffWorkingFile`); never on VS Code's
 * own diff, where the built-in Git extension's Open File already is.
 *
 * @covers REQ-DIF-121
 */
describe('UT-DIF-121 — Open File in the side-by-side diff\'s title bar', () => {
  const id = 'gongjubao.diff.openFile';
  const when = "activeWebviewPanelId == 'gongjubao.sideBySideDiff' && gongjubao.diffWorkingFile";

  it('contributes Open File with the go-to-file icon', () => {
    const command = manifest.contributes.commands.find((each) => each.command === id);
    expect(command?.icon).toBe('$(go-to-file)');
    expect(title(id)).toBe('Open File');
  });

  it('puts it left of the switch button, only on the side-by-side diff with a working-tree file, and in the palette only there', () => {
    const entries = manifest.contributes.menus['editor/title'] ?? [];
    const entry = entries.find((each) => each.command === id);
    const order = (each) => Number(String(each?.group).split('@')[1]);
    expect(entry?.when).toBe(when);
    expect(entry?.group).toMatch(/^navigation@/);
    expect(order(entry)).toBeLessThan(order(entries.find((each) => each.command === 'gongjubao.diff.switchToNative')));
    expect(entries.filter((each) => each.command === id)).toHaveLength(1);
    expect((manifest.contributes.menus.commandPalette ?? []).find((each) => each.command === id)?.when).toBe(when);
  });
});

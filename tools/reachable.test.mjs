/**
 * Every command a user can reach is exercised (REQ-TST-054).
 *
 * @covers REQ-TST-054
 *
 * Every button and command a user can reach is either tested or noted as untested. Measured when
 * the gate was added: 144 contributed commands, all 144 registered, **98 reachable**, and **48 of
 * those named by no test in any tier**: more than half of what a user can click had been invoked
 * by nothing but a user.
 *
 * The gate's job is to make that number visible and stop it growing. The rules are tested
 * against invented manifests here, because a gate proven only against the repository it
 * guards is a gate that agrees with whatever it finds.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  reachableCommands, contributedCommands, unexercised, checkReachable,
} from './reachable.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const shaped = {
  contributes: {
    commands: [{ command: 'gongjubao.a' }, { command: 'gongjubao.b' }, { command: 'gongjubao.hidden' }],
    menus: {
      commandPalette: [{ command: 'gongjubao.a' }],
      'view/item/context': [{ command: 'gongjubao.a' }, { command: 'gongjubao.b' }],
      'view/title': [{ submenu: 'gongjubao.git' }],
    },
  },
};

describe('UT-TST-054 — what counts as reachable', () => {
  it('counts a command in any menu, and records every surface it is in', () => {
    const reachable = reachableCommands(shaped);
    expect([...reachable.keys()].sort()).toEqual(['gongjubao.a', 'gongjubao.b']);
    expect([...reachable.get('gongjubao.a')].sort()).toEqual(['commandPalette', 'view/item/context']);
  });

  it('counts the command palette', () => {
    // It is where a user goes when they cannot find a button, so a palette entry that throws
    // is as broken as a menu entry that throws — more so, because the person reaching for the
    // palette is already looking for something.
    expect(reachableCommands({ contributes: { menus: { commandPalette: [{ command: 'x' }] } } }).has('x'))
      .toBe(true);
  });

  it('ignores a command in no menu at all', () => {
    // Unreachable, so not this gate's business: either an internal handler or dead code.
    expect(reachableCommands(shaped).has('gongjubao.hidden')).toBe(false);
    expect(contributedCommands(shaped)).toContain('gongjubao.hidden');
  });

  it('ignores a submenu entry, which is not a command', () => {
    expect([...reachableCommands(shaped).keys()]).not.toContain(undefined);
  });
});

describe('UT-TST-054 — what counts as exercised', () => {
  it('takes a command named anywhere in a test as exercised', () => {
    expect(unexercised(shaped, ["executeCommand('gongjubao.a')"])).toEqual(['gongjubao.b']);
    expect(unexercised(shaped, ['nothing here'])).toEqual(['gongjubao.a', 'gongjubao.b']);
  });

  it('does not match a longer id that merely starts the same way', () => {
    // `gongjubao.stage` must not be satisfied by a test naming `gongjubao.stageAll`.
    const both = {
      contributes: {
        commands: [{ command: 'gongjubao.stage' }, { command: 'gongjubao.stageAll' }],
        menus: { commandPalette: [{ command: 'gongjubao.stage' }, { command: 'gongjubao.stageAll' }] },
      },
    };
    expect(unexercised(both, ["executeCommand('gongjubao.stageAll')"])).toEqual(['gongjubao.stage']);
  });
});

describe('UT-TST-054 — the gate shrinks freely and never grows', () => {
  it('passes when the set is unchanged', () => {
    expect(checkReachable(['a', 'b'], ['a', 'b']).ok).toBe(true);
  });

  it('passes when it shrinks, and says what became exercised', () => {
    // **Writing a test must never require editing a baseline.** A gate that needed updating
    // on every improvement is a gate people stop improving things to avoid.
    const result = checkReachable(['a'], ['a', 'b']);
    expect(result.ok).toBe(true);
    expect(result.removed).toEqual(['b']);
  });

  it('fails when a command is added to a menu without a test', () => {
    const result = checkReachable(['a', 'b', 'c'], ['a', 'b']);
    expect(result.ok).toBe(false);
    expect(result.added).toEqual(['c']);
  });
});

describe('UT-TST-054 — against this repository', () => {
  it('finds the commands, the menus and the gap', () => {
    // The control: numbers this specific would be wrong if the parser were reading the wrong
    // shape, and a gate that found nothing would pass silently for ever.
    expect(contributedCommands(manifest).length).toBeGreaterThan(140);
    expect(reachableCommands(manifest).size).toBeGreaterThan(90);
    expect(reachableCommands(manifest).size).toBeLessThan(contributedCommands(manifest).length);
  });

  it('keeps the baseline in the repository, so the countdown is a diff', () => {
    const baseline = readFileSync(join(ROOT, 'tests', 'unexercised.baseline'), 'utf8');
    expect(baseline).toContain('REQ-TST-054');
    expect(baseline).toContain('a countdown, not an exemption'.replace('a c', 'A c'));
  });

  it('does not count its own fixtures, which it found out the hard way', () => {
    // This file names real ids — `gongjubao.stage` and `gongjubao.stageAll` — to prove a
    // prefix match does not satisfy a longer one. On the gate's first run that counted, and
    // it reported `stageAll` as newly exercised. A test *about* the gate is not a test *of*
    // the command, and a checker that counted its own examples would shrink its own backlog.
    const gate = readFileSync(join(ROOT, 'tools', 'check-reachable.mjs'), 'utf8');
    expect(gate).toContain("const SELF = 'reachable.test.mjs'");
    expect(gate).toContain('name !== SELF');
  });

  it('runs in npm run check, so it is not a script somebody remembers', () => {
    expect(manifest.scripts['check:reachable']).toBe('node tools/check-reachable.mjs');
    expect(manifest.scripts.check).toContain('check:reachable');
  });
});

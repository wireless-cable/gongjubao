/**
 * UT-GIT-051 — Initialize Repository and Clone: the formats offered, preselected and passed (REQ-GIT-051).
 */
import { describe, it, expect } from 'vitest';
import { isAbsolute, join, sep } from 'node:path';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  formatSupport, preselected, PROBE_INIT, initArgs, cloneArgs, remoteObjectFormat, cloneFolderName, lsRemoteTarget, refusedTransport, isCloneFolderName, isPlainCloneName,
} from '../src/core/git/new-repository.ts';

// `git init -h`'s option lines as git 2.56 and 2.26 print them.
const HELP_256 = '    --[no-]object-format <hash>\n                          specify the hash algorithm to use\n    --[no-]ref-format <format>\n';
const HELP_298 = '    --[no-]object-format <hash>\n    --[no-]ref-storage-format <format>\n    --[no-]object-storage-format <format>\n';
const HELP_226 = 'usage: git init [-q | --quiet] [--bare] [--template=<template-directory>] [--shared[=<permissions>]] [<directory>]\n';

/** @covers REQ-GIT-051 */
describe('UT-GIT-051 — Init and Clone offer the object format and the ref format', () => {
  it('offers only what the installed git lists', () => {
    expect(formatSupport(HELP_256)).toEqual({ objectFormat: true, refFormat: true });
    expect(formatSupport(HELP_298), 'the new name of the same option').toEqual({ objectFormat: true, refFormat: true });
    expect(formatSupport(HELP_226)).toEqual({ objectFormat: false, refFormat: false });
    expect(formatSupport('    --object-format <hash>\n')).toEqual({ objectFormat: true, refFormat: false });
  });

  it('preselects what an empty repository of the installed git has, and nothing that git did not name', () => {
    expect(PROBE_INIT('/tmp/x/defaults')).toEqual(['init', '-q', '--template=', '--', '/tmp/x/defaults']);
    expect(preselected('sha1\nfiles\n')).toEqual({ object: 'sha1', ref: 'files' });
    expect(preselected('sha256\nreftable\n'), 'the defaults of Git 3.0').toEqual({ object: 'sha256', ref: 'reftable' });
    // What git 2.25.5 and 2.38.5 print: the option that they do not know.
    expect(preselected('sha1\n--show-ref-format\n')).toEqual({ object: 'sha1', ref: '' });
    expect(preselected(''), 'git could not make it').toEqual({ object: '', ref: '' });
    expect(preselected('sha512\nnewer\n'), 'a later format').toEqual({ object: 'sha512', ref: 'newer' });
  });

  it('passes the chosen formats, the directory after --', () => {
    expect(initArgs('/r', { object: 'sha256', ref: 'reftable' }))
      .toEqual(['init', '--object-format=sha256', '--ref-format=reftable', '--', '/r']);
    expect(initArgs('-dash', {})).toEqual(['init', '--', '-dash']);
    expect(cloneArgs('-u', '/d', 'reftable')).toEqual(['clone', '--ref-format=reftable', '--', '-u', '/d']);
    expect(cloneArgs('u', '/d')).toEqual(['clone', '--', 'u', '/d']);
  });

  it('reads the remote\'s object format from the width of its ids', () => {
    expect(remoteObjectFormat(`${'a'.repeat(64)}\tHEAD\n`)).toBe('sha256');
    expect(remoteObjectFormat(`${'b'.repeat(40)}\tHEAD\n`)).toBe('sha1');
    expect(remoteObjectFormat('')).toBeNull();
  });

  it('gives ls-remote, run from a neutral directory, the URL git clone would resolve', () => {
    const at = (url) => lsRemoteTarget(url, '/parent', isAbsolute, '/');
    expect(at('../up/repo')).toBe('/parent/../up/repo');
    expect(lsRemoteTarget('repo', '/', isAbsolute, '/')).toBe('/repo');
    expect(at('repo')).toBe('/parent/repo');
    for (const url of ['/abs/repo', 'https://h/r.git', 'ssh://h/r', 'git@host:org/r.git', 'ext::sh -c x', 'file:///r']) {
      expect(at(url)).toBe(url);
    }
  });

  it('resolves .. through a symlinked parent as the system and git clone do, not lexically', () => {
    // The objformat review's nit: path.resolve('<dir>/link', '../repo') named <dir>/repo, while
    // git clone run in the link reaches <link's target>/../repo (measured, git 2.56).
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ut-git-051-')));
    try {
      mkdirSync(join(dir, 'real', 'a'), { recursive: true });
      mkdirSync(join(dir, 'real', 'repo'));
      mkdirSync(join(dir, 'fake', 'repo'), { recursive: true });
      symlinkSync(join(dir, 'real', 'a'), join(dir, 'fake', 'link'));
      const target = lsRemoteTarget('../repo', join(dir, 'fake', 'link'), isAbsolute, sep);
      // realpathSync.native is realpath(3); the JavaScript realpathSync normalises lexically first.
      expect(realpathSync.native(target)).toBe(join(dir, 'real', 'repo'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses the fd:: transport', () => {
    expect(refusedTransport('fd::3')).toBe(true);
    expect(refusedTransport('FD::3,4')).toBe(true);
    expect(refusedTransport('https://fd::x')).toBe(false);
  });

  it('names the clone folder as git does', () => {
    expect(cloneFolderName('https://example.com/a/repo.git')).toBe('repo');
    expect(cloneFolderName('git@host:org/tool.git/')).toBe('tool');
    expect(cloneFolderName('https://me:word@host.example/')).toBe('host.example');
    expect(cloneFolderName('/srv/plain')).toBe('plain');
  });

  it('uses the name of an address only when it is a plain name for a new folder', () => {
    const from = (url) => isPlainCloneName(cloneFolderName(url));
    for (const url of ['https://h/repo.git', 'git@h:org/tool.git', 'https://h/a.b', 'https://h/console', 'https://h/日本', 'https://h/a b', '..\\up\\repo']) expect(from(url), url).toBe(true);
    for (const url of ['https://h/.git.git', 'https://h/.GIT.git/', 'h:.git.git', 'https://h/git~1', 'https://h/.git .git', 'https://h/.vscode.git', 'https://h/.VSCode',
      'https://h/...git', '..', 'https://h/..', '.', 'https://h/nul', 'https://h/COM1.txt.git', 'https://h/repo.', 'https://h/a\u200bb', 'https://h/a?b', 'https://h/.\u200cgit.git',
      'https://h/.github']) expect(from(url), url).toBe(false);
  });

  it('takes a typed name with a dot in front, but no path and no folder that git or VS Code reads', () => {
    for (const name of ['repo', '.github', '.dotfiles', '-x']) expect(isCloneFolderName(name), name).toBe(true);
    for (const name of ['', ' ', '.', '..', 'a/b', 'a\\b', '../x', '/x', 'C:', 'a:b', '.git', '.Git.', 'GIT~1', '.vscode', '.VSCODE', 'aux', 'x ', 'a\0']) expect(isCloneFolderName(name), name).toBe(false);
  });
});

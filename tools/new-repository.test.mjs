/**
 * UT-GIT-051 — Initialize Repository and Clone: the formats offered, preselected and passed (REQ-GIT-051).
 */
import { describe, it, expect } from 'vitest';
import { isAbsolute, join, sep } from 'node:path';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  formatSupport, preselected, initArgs, initDefaultArgs, initDefaultFrom, cloneArgs, remoteObjectFormat, cloneFolderName, lsRemoteTarget, refusedTransport,
} from '../src/core/git/new-repository.ts';

// `git init -h`'s option lines as git 2.56 and 2.26 print them.
const HELP_256 = '    --[no-]object-format <hash>\n                          specify the hash algorithm to use\n    --[no-]ref-format <format>\n';
const HELP_226 = 'usage: git init [-q | --quiet] [--bare] [--template=<template-directory>] [--shared[=<permissions>]] [<directory>]\n';

/** @covers REQ-GIT-051 */
describe('UT-GIT-051 — Init and Clone offer the object format and the ref format', () => {
  it('offers only what the installed git lists', () => {
    expect(formatSupport(HELP_256)).toEqual({ objectFormat: true, refFormat: true });
    expect(formatSupport(HELP_226)).toEqual({ objectFormat: false, refFormat: false });
    expect(formatSupport('    --object-format <hash>\n')).toEqual({ objectFormat: true, refFormat: false });
  });

  it('preselects what git would use: environment over config over sha1 + files', () => {
    const none = { object: null, ref: null };
    expect(preselected({}, none)).toEqual({ object: 'sha1', ref: 'files' });
    expect(preselected({}, { object: 'sha256', ref: 'reftable' })).toEqual({ object: 'sha256', ref: 'reftable' });
    expect(preselected({ GIT_DEFAULT_HASH: 'sha1', GIT_DEFAULT_REF_FORMAT: 'files' }, { object: 'sha256', ref: 'reftable' }))
      .toEqual({ object: 'sha1', ref: 'files' });
    expect(preselected({ GIT_DEFAULT_HASH: '' }, { object: 'sha256', ref: null }).object).toBe('sha256');
  });

  it('reads the init defaults git init would, leaving out a repository\'s own scopes', () => {
    expect(initDefaultArgs('init.defaultObjectFormat')).toEqual(['config', '--show-scope', '--get-all', 'init.defaultObjectFormat']);
    // As git 2.56 printed it inside a repository with a local value (measured).
    expect(initDefaultFrom('global\tsha1\nlocal\tsha256\n')).toBe('sha1');
    expect(initDefaultFrom('global\tsha1\nlocal\tsha256\ncommand\tsha256\n')).toBe('sha256');
    expect(initDefaultFrom('local\tsha256\nworktree\tsha256\n')).toBeNull();
    expect(initDefaultFrom('')).toBeNull();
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
    expect(cloneFolderName('/srv/plain')).toBe('plain');
  });
});

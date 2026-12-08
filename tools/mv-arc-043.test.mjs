/**
 * MV-ARC-043's fixture, as `prepare.sh` builds it — UT-ARC-043.
 *
 * Deliberately **no coverage tag** for REQ-ARC-043: this proves the fixture, not that the
 * extension runs in the container. The requirement is proved by a signed manual run of
 * MV-ARC-043, and stays in `tests/uncovered.baseline` until then.
 *
 * The manual test is docs/checklists/MV-ARC-043.md; what tier 1 can hold is that
 * the inputs `prepare.sh` builds the fixture from say what the checklist relies on: three distinct
 * commits, a Dockerfile from a small image with git and nothing else, and a devcontainer.json that
 * mounts the fixture at the decoy's path and installs nothing. Read from the files, not spawned.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dirname, '..', 'docs', 'checklists', 'mv-arc-043');
const read = (name) => (existsSync(join(DIR, name)) ? readFileSync(join(DIR, name), 'utf8') : null);

/** What is wrong with the fixture's inputs; empty when the checklist can rely on them. */
function fixtureProblems(files) {
  const problems = [];
  const commits = (files['commits.txt'] ?? '').split('\n').filter((line) => line.trim() !== '');
  if (commits.length !== 3 || new Set(commits).size !== 3) problems.push(`three distinct commits, got ${commits.length}`);

  const docker = files['template/Dockerfile'];
  if (docker === null || docker === undefined) problems.push('no template/Dockerfile');
  else {
    if (!/^FROM debian:stable-slim$/m.test(docker)) problems.push('the Dockerfile is not FROM debian:stable-slim');
    if (!/apt-get install -y --no-install-recommends git\b/.test(docker)) problems.push('the Dockerfile does not install git');
    if (!/safe\.directory/.test(docker)) problems.push('the Dockerfile does not mark the mounted workspace safe');
  }

  const raw = files['template/devcontainer.json'];
  let config = null;
  try { config = raw ? JSON.parse(raw) : null; } catch { problems.push('devcontainer.json is not JSON'); }
  if (raw === null || raw === undefined) problems.push('no template/devcontainer.json');
  if (config) {
    if (config.build?.dockerfile !== 'Dockerfile') problems.push('devcontainer.json does not build the Dockerfile');
    if (!String(config.workspaceMount).includes('target=@CONTAINER_PATH@')) problems.push('the fixture is not mounted at the decoy path');
    if (config.workspaceFolder !== '@CONTAINER_PATH@') problems.push('the workspace folder is not the decoy path');
    for (const key of ['customizations', 'features', 'postCreateCommand', 'postStartCommand', 'extensions']) {
      if (key in config) problems.push(`devcontainer.json installs something (${key})`);
    }
  }

  const prepare = files['prepare.sh'] ?? '';
  for (const used of ['template/Dockerfile', 'template/devcontainer.json', 'commits.txt']) {
    if (!prepare.includes(used)) problems.push(`prepare.sh does not use ${used}`);
  }
  return problems;
}

const actual = () => Object.fromEntries(
  ['commits.txt', 'template/Dockerfile', 'template/devcontainer.json', 'prepare.sh'].map((name) => [name, read(name)]),
);

describe('UT-ARC-043 — the Dev Container fixture has what MV-ARC-043 relies on', () => {
  it('has three commits, a small image with git, and a mount at the decoy path that installs nothing', () => {
    expect(fixtureProblems(actual())).toEqual([]);
  });

  it('fails without the Dockerfile — the control', () => {
    expect(fixtureProblems({ ...actual(), 'template/Dockerfile': null })).toEqual(['no template/Dockerfile']);
  });

  it('fails with two commits, or with a devcontainer.json that installs an extension', () => {
    expect(fixtureProblems({ ...actual(), 'commits.txt': 'one\ntwo\n' })).toEqual(['three distinct commits, got 2']);
    const installing = JSON.stringify({ ...JSON.parse(read('template/devcontainer.json')), customizations: { vscode: { extensions: ['x.y'] } } });
    expect(fixtureProblems({ ...actual(), 'template/devcontainer.json': installing }))
      .toEqual(['devcontainer.json installs something (customizations)']);
  });
});

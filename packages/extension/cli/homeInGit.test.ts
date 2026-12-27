import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { saysWhy } from './reasonLine.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';

/*
 * The warning a command gives while git would commit the folder it keeps its
 * files in, in a home folder kept in git: once, on stderr, whatever it keeps.
 */

let dir: string;
let home: string;
let stderr: string[];

beforeEach(() => {
  vi.resetModules();
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'sandforge-cli-home-in-git-')));
  home = join(dir, 'home');
  mkdirSync(join(home, '.git'), { recursive: true });
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', '');
  vi.stubEnv(RELAYED_BY_VARIABLE, '');
  stderr = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('sayCommittedWithHome', () => {
  it('says once a process the folder, the repository and the line that ends it', async () => {
    const { sayCommittedWithHome } = await import('./homeInGit.js');
    const first = sayCommittedWithHome(join(home, '.sandforge', 'users'));

    expect(first).toContain(`Add /.sandforge/ to ${join(home, '.gitignore')}`);
    expect(sayCommittedWithHome(join(home, '.sandforge', 'replays'))).toBe(first);
    expect(stderr).toEqual([`warning: ${first}\n`]);

    // What it says to do ends it.
    writeFileSync(join(home, '.gitignore'), '/.sandforge/\n');
    expect(sayCommittedWithHome()).toBeUndefined();
  });

  it('says nothing of a folder the variable names outside the home', async () => {
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'state'));
    const { sayCommittedWithHome } = await import('./homeInGit.js');

    expect(sayCommittedWithHome()).toBeUndefined();
    expect(stderr).toEqual([]);
  });

  it('leaves it to the environment that runs the script', async () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env');
    const { sayCommittedWithHome } = await import('./homeInGit.js');

    expect(sayCommittedWithHome()).toBeUndefined();
    expect(stderr).toEqual([]);
  });

  it('is never read as why a command stopped', async () => {
    const { sayCommittedWithHome } = await import('./homeInGit.js');
    sayCommittedWithHome();

    expect(saysWhy(stderr[0] ?? '')).toBe(false);
  });

  it('is said by a store a command keeps there, and not by one kept where a person asked', async () => {
    const { fileConfigStore } = await import('./fileConfigStore.js');
    fileConfigStore(join(home, 'audit.json'));
    expect(stderr).toEqual([]);

    fileConfigStore(join(home, '.sandforge', 'backups', 'snapshots.json'));
    expect(stderr.join('')).toContain(`what SandForge keeps in ${join(home, '.sandforge')} `);
  });

  it('is said by the entry a run adds to the audit trail', async () => {
    const { auditCliRun } = await import('./auditTrail.js');
    auditCliRun({
      action: 'seed_execute',
      module: 'seed',
      operationId: 'seed-1',
      orgId: '00D000000000001AAA',
      outcome: 'success',
    });

    expect(stderr.join('')).toContain('warning: git may commit what SandForge keeps in ');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage } from '@sandforge/shared';

import { InsideRepoPathError } from '../../modules/frozendataset/SasPathGuard.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { newDatasetDir, newSasDir } from './frozenSasPlace.js';

/*
 * The folders a selection, an extraction or a load of Frozen writes into, as
 * the handler takes them: refused inside a repository, and the person told
 * once when the default sas is in a home folder kept in git.
 */

let dir: string;
let home: string;
let posted: BaseMessage[];
let deps: HandlerDeps;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'sandforge-sas-place-')));
  home = join(dir, 'home');
  mkdirSync(home);
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', '');
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  posted = [];
  deps = {
    log: vi.fn(),
    nextId: () => 'n-1',
    broker: { postToWebview: (message: BaseMessage) => posted.push(message) },
  } as unknown as HandlerDeps;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('newSasDir', () => {
  it('takes the default sas of a home folder kept in git, and says once how to keep it out of it', () => {
    mkdirSync(join(home, '.git'));
    const sas = join(home, '.sandforge-sas');

    expect(newSasDir(sas, deps)).toBe(sas);
    expect(newSasDir(sas, deps)).toBe(sas);

    expect(posted.map((message) => message.type)).toEqual(['notification']);
    const { payload } = posted[0] as BaseMessage & {
      payload: { level: string; message: string; code: string; autoDismissMs?: number };
    };
    expect(payload).toMatchObject({ level: 'warning', code: 'FROZEN_SAS_IN_HOME_REPOSITORY' });
    expect(payload).not.toHaveProperty('autoDismissMs');
    expect(payload.message).toContain(`Add .sandforge-sas/ to ${join(home, '.gitignore')}`);

    // What it says to do ends it.
    writeFileSync(join(home, '.gitignore'), '.sandforge-sas/\n');
    const later = { ...deps, broker: { ...deps.broker } } as HandlerDeps;
    expect(newSasDir(sas, later)).toBe(sas);
    expect(posted).toHaveLength(1);
  });

  it('says nothing of a sas no repository holds', () => {
    expect(newSasDir(join(home, '.sandforge-sas'), deps)).toBe(join(home, '.sandforge-sas'));
    expect(posted).toEqual([]);
  });

  it('refuses one inside the repository SandForge was started from', () => {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    vi.spyOn(process, 'cwd').mockReturnValue(repo);

    expect(() => newSasDir(join(repo, 'sas'), deps)).toThrow(InsideRepoPathError);
  });

  it('refuses one inside a repository SandForge was not started from', () => {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });

    expect(() => newSasDir(join(repo, 'sas'), deps)).toThrow(InsideRepoPathError);
    expect(posted).toEqual([]);
  });
});

describe('newDatasetDir', () => {
  it('refuses a dataset in the repository of a folder open in the window', () => {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const open = {
      ...deps,
      services: { getWorkspaceFolders: () => [repo] },
    } as unknown as HandlerDeps;

    expect(() => newDatasetDir(join(repo, 'dataset'), open)).toThrow(InsideRepoPathError);
    expect(newDatasetDir(join(dir, 'dataset'), open)).toBe(join(dir, 'dataset'));
    // A command line has no window.
    expect(newDatasetDir(join(repo, 'dataset'), deps)).toBe(join(repo, 'dataset'));
  });

  it('refuses one in the repository SandForge was started from', () => {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    vi.spyOn(process, 'cwd').mockReturnValue(repo);

    expect(() => newDatasetDir(join(repo, 'dataset'), deps)).toThrow(InsideRepoPathError);
  });
});

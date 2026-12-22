import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage } from '@sandforge/shared';

import { InsideRepoPathError } from '../../modules/frozendataset/SasPathGuard.js';
import {
  referenceIdMappingFileName,
  SasReferenceIdMappingStore,
} from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { newDatasetDir, newSasDir, sasRefusalDetail } from './frozenSasPlace.js';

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
  it('takes the default sas of a home folder kept in git, and says once how to keep it out of it', async () => {
    mkdirSync(join(home, '.git'));
    const sas = join(home, '.sandforge-sas');

    expect(await newSasDir(sas, deps)).toBe(sas);
    expect(await newSasDir(sas, deps)).toBe(sas);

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
    expect(await newSasDir(sas, later)).toBe(sas);
    expect(posted).toHaveLength(1);
  });

  it('says nothing of a sas no repository holds', async () => {
    expect(await newSasDir(join(home, '.sandforge-sas'), deps)).toBe(join(home, '.sandforge-sas'));
    expect(posted).toEqual([]);
  });

  it('refuses one inside the repository SandForge was started from', async () => {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    vi.spyOn(process, 'cwd').mockReturnValue(repo);

    await expect(newSasDir(join(repo, 'sas'), deps)).rejects.toThrow(InsideRepoPathError);
  });

  it('refuses one inside a repository SandForge was not started from', async () => {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });

    await expect(newSasDir(join(repo, 'sas'), deps)).rejects.toThrow(InsideRepoPathError);
    expect(posted).toEqual([]);
  });

  it('takes the sas of a replay as it is, its store answering for its folder', async () => {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });

    expect(await newSasDir(join(repo, 'replays'), deps, { replay: {} })).toBe(
      join(repo, 'replays'),
    );
  });

  describe('of a sas refused in a repository SandForge was not started from', () => {
    /** The refusal of `sas`, as the panel is told it. */
    async function refusalOf(sas: string): Promise<Record<string, unknown>> {
      const refused: unknown = await newSasDir(sas, deps).catch((err: unknown) => err);
      expect(refused).toBeInstanceOf(InsideRepoPathError);
      return sasRefusalDetail(refused as InsideRepoPathError);
    }

    /** A load into `orgId` an earlier version kept in `sas`: one account it created. */
    async function loadedInto(sas: string, orgId: string, account: string): Promise<void> {
      await new SasReferenceIdMappingStore(sas, { orgId }).persist(
        new Map([['Account-000001', account]]),
        {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
          startedAt: new Date('2026-09-20T10:00:00.000Z'),
        },
      );
    }

    it('names the loads it keeps whose records are in an org, which a load from another folder would not replace', async () => {
      const repo = join(dir, 'repo');
      mkdirSync(join(repo, '.git'), { recursive: true });
      const sas = join(repo, 'sas');
      await loadedInto(sas, 'org-dev', '001000000000001AAA');
      await loadedInto(sas, 'org-qa', '001000000000002AAA');

      expect(await refusalOf(sas)).toEqual({ path: sas, repo, loadsLeft: 2 });
      // One it holds no record of is no load to remove.
      expect(await refusalOf(join(repo, 'other'))).toEqual({ path: join(repo, 'other'), repo });
    });

    it('says what it keeps could not be read, where a mapping cannot be', async () => {
      const repo = join(dir, 'repo');
      const sas = join(repo, 'sas');
      mkdirSync(join(repo, '.git'), { recursive: true });
      mkdirSync(sas);
      writeFileSync(join(sas, referenceIdMappingFileName('org-dev')), '{');

      expect(await refusalOf(sas)).toEqual({ path: sas, repo, loadsUnread: true });
    });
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

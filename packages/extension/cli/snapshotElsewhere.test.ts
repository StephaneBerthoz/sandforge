import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeId } from '../src/test/sampleSource.js';
import { keepPageSyncRun, type PageSyncRun } from '../src/test/pageSyncRun.js';
import { typedWord } from './invocation.js';
import { snapshotElsewhereWords, syncRunsOfStore } from './snapshotElsewhere.js';

const RUN: PageSyncRun = {
  runId: 'run-1',
  sourceOrgId: fakeId('00D', 1),
  targetOrgId: fakeId('00D', 2),
  before: { Account: [{ Id: fakeId('001', 1), Name: 'Before' }] },
};

let home: string;
let journal: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'sandforge-store-given-'));
  journal = mkdtempSync(join(tmpdir(), 'sandforge-journal-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journal);
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of [home, journal]) rmSync(dir, { recursive: true, force: true });
});

describe('the Sync run a snapshot of a store given is of', () => {
  it('is read beside that store, then in the folder of the command line', async () => {
    await keepPageSyncRun(home, RUN);
    await keepPageSyncRun(journal, { ...RUN, runId: 'run-2' });
    const runs = syncRunsOfStore(join(home, 'backups'));

    expect(await runs.get('run-1')).toMatchObject({ runId: 'run-1' });
    expect(await runs.get('run-2')).toMatchObject({ runId: 'run-2' });
    expect(await runs.get('run-3')).toBeUndefined();
  });
});

describe('what is said of a snapshot the store given does not list', () => {
  it('sends a backup VS Code keeps to the page that restores it, whichever folder was given', async () => {
    const { backups } = await keepPageSyncRun(home, RUN);

    for (const store of [backups, home]) {
      const said = snapshotElsewhereWords(store, 'sync-before-run-1', 'TGT');
      expect(said).toContain('the Backups tab of DataOps, in VS Code');
      expect(said).not.toContain('--store');
    }
  });

  it('names the list of the store, and another store, for any other', () => {
    const said = snapshotElsewhereWords(home, 'sync-before-run-1', 'TGT');

    expect(said).toContain(`--list --org TGT --store ${typedWord(home)}" names those it keeps`);
    expect(said).toContain('is restored with that --store');
  });
});

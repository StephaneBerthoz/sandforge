import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRunFile } from '../modules/sync/SyncRunCreations.js';
import { keepPageSyncRun } from './pageSyncRun.js';
import { fakeId } from './sampleSource.js';

describe('a Sync run as the page keeps it', () => {
  let storage: string;
  beforeEach(() => {
    storage = mkdtempSync(join(tmpdir(), 'sandforge-page-run-'));
  });
  afterEach(() => {
    rmSync(storage, { recursive: true, force: true });
  });

  it('has its file in sync-runs, the values it wrote over beside it, and no list of the backups', async () => {
    const held = { Id: fakeId('001', 1), Name: 'Before' };
    const { file, backups } = await keepPageSyncRun(storage, {
      runId: 'run-1',
      sourceOrgId: fakeId('00D', 1),
      targetOrgId: fakeId('00D', 2),
      created: { Contact: [fakeId('003', 1)] },
      before: { Account: [held] },
    });

    expect(file).toBe(join(storage, 'sync-runs', 'run-1.ndjson'));
    expect(backups).toBe(join(storage, 'backups'));
    expect(readRunFile(readFileSync(file, 'utf8'))).toMatchObject({
      runId: 'run-1',
      created: [{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }],
      overwritten: [{ objectApiName: 'Account', backup: 'sync-before-run-1', ids: [held.Id] }],
    });
    expect(readdirSync(backups)).toEqual(['sync-before-run-1__Account.ndjson']);
    expect(readFileSync(join(backups, 'sync-before-run-1__Account.ndjson'), 'utf8')).toBe(
      `${JSON.stringify(held)}\n`,
    );
    expect(existsSync(join(backups, 'snapshots.json'))).toBe(false);
  });
});

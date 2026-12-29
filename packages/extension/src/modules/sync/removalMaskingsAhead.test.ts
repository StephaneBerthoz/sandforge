import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { openMasking } from '../../test/openMasking.js';
import { BackupRecordStore, nodeBackupFiles } from '../dataops/BackupRecordStore.js';
import { MaskingCheckpointStore } from '../dataops/MaskingCheckpointStore.js';
import { runsPutBackOf } from '../dataops/maskingsAhead.js';
import { MaskingJournals } from '../dataops/maskingWriteAhead.js';
import type { RunsPutBack } from '../dataops/restoredRuns.js';
import { maskingsAheadOfRemoval } from './removalMaskingsAhead.js';
import { removeSyncRun } from './SyncRunRemoval.js';
import type { SyncRunKept, SyncRunRemovalState } from './SyncRunCreations.js';
import type { BackupReader } from './SyncRunRestore.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = fakeId('001', 5);
const contact = (n: number): string => fakeId('003', n);
/** The contact that went with the account the run deleted. */
const UNDER = contact(1);
/** Wrote over by the run, and as it left it. */
const AS_WRITTEN = contact(2);
/** Wrote over by the run, and changed by someone since. */
const CHANGED = contact(3);
/** Wrote over by the run in a field the masking leaves alone. */
const OTHER_FIELD = contact(4);
const BACKUP = 'sync-before-run-1';

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const backups: BackupReader = {
  batches: async (operationId, objectApiName) =>
    operationId === BACKUP && objectApiName === 'Contact'
      ? {
          async *[Symbol.asyncIterator]() {
            yield [
              { Id: AS_WRITTEN, LastName: 'Before' },
              { Id: CHANGED, LastName: 'Before' },
              { Id: OTHER_FIELD, Title: 'Before' },
            ];
          },
        }
      : null,
};

describe('what the removal of a Sync run would do to the maskings left stopped', () => {
  let folder: string;
  let config: ConfigStore;
  let org: MemoryRestoreOrg;
  let run: SyncRunKept;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-removal-ahead-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    let offset = -10 * 60_000;
    org = new MemoryRestoreOrg(
      { Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }] },
      { now: () => Date.now() + offset },
    );
    org.changeSchema('Contact', [
      { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
    ]);
    org.add('Account', { Id: ACCOUNT }, minutesAgo(600));
    org.add('Contact', { Id: UNDER, AccountId: ACCOUNT, LastName: 'Doe' }, minutesAgo(600));
    for (const Id of [AS_WRITTEN, CHANGED, OTHER_FIELD]) {
      org.add('Contact', { Id, LastName: 'After', Title: 'After' }, minutesAgo(10));
    }
    org.trash('Account', ACCOUNT);
    offset = -5 * 60_000;
    org.edit('Contact', CHANGED, { LastName: 'Since' }, fakeId('005', 42));
    offset = 0;
    run = {
      runId: 'run-1',
      configId: 'cfg-1',
      configName: 'Accounts',
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      startedAt: minutesAgo(11),
      lastWrittenAt: minutesAgo(10),
      lastWriteAt: minutesAgo(10),
      end: { at: minutesAgo(10), status: 'success' },
      created: [],
      overwritten: [
        { objectApiName: 'Contact', backup: BACKUP, ids: [AS_WRITTEN, CHANGED, OTHER_FIELD] },
      ],
      deleted: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
    };
  });
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  /** A masking in slices left open since the run, that masked the last name of every contact. */
  const masked = () =>
    openMasking(config, folder, {
      orgId: 'tgt-org',
      objectApiName: 'Contact',
      field: 'LastName',
      lastId: contact(9),
      lastActivityAt: minutesAgo(4),
    });

  function maskings(): RunsPutBack {
    return runsPutBackOf({
      orgId: 'tgt-org',
      config,
      journals: new MaskingJournals({
        backups: () => join(folder, 'backups'),
        checkpoints: () => new MaskingCheckpointStore(config),
        log: () => undefined,
        snapshots: () => ({ taken: [], has: () => false }),
        setOpen: () => false,
        writtenByOthers: () => [],
      }),
      templateRules: () => undefined,
      files: new BackupRecordStore(nodeBackupFiles(folder)),
    });
  }

  const ahead = (includeChanged = false, of = maskings()) =>
    maskingsAheadOfRemoval(of, {
      run,
      org,
      includeChanged,
      givesBack: run.overwritten ?? [],
      backups,
    });

  it('counts the contacts back in clear with their account and those given their values back, and the removal has the masking take those very ones again', async () => {
    const { listed } = masked();
    const undelete = vi.spyOn(org, 'undelete');

    expect(await ahead()).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 2, along: 1 }],
      slices: [{ setId: 'set-1', maskAgain: 2 }],
    });
    expect(undelete).not.toHaveBeenCalled();
    expect(org.updates).toEqual([]);
    expect(await listed()).toEqual([]);

    let state: SyncRunRemovalState = {};
    const { result } = await removeSyncRun({
      run,
      org,
      includeChanged: false,
      store: {
        updateRemoval: async (_runId, change) => {
          state = change(state);
        },
      },
      backups,
      undelete: (ids) => org.undelete(ids),
      maskings: maskings(),
    });
    expect(result.undeleted).toEqual([expect.objectContaining({ undeleted: 1 })]);
    expect((await listed()).sort()).toEqual([UNDER, AS_WRITTEN]);
  });

  it('counts the records changed since the run too, once the removal takes them', async () => {
    masked();

    expect(await ahead(true)).toEqual({
      inClear: [{ objectApiName: 'Contact', records: 3, along: 1 }],
      slices: [{ setId: 'set-1', maskAgain: 3 }],
    });
  });

  it('is nothing, and asks the org nothing, where no masking is left stopped', async () => {
    const asked = [
      vi.spyOn(org, 'query'),
      vi.spyOn(org, 'describeGlobal'),
      vi.spyOn(org, 'serverTime'),
    ];

    expect(await ahead(true)).toBeUndefined();
    for (const of of asked) expect(of).not.toHaveBeenCalled();
  });

  it('says what it could not read of the org, and never throws', async () => {
    masked();
    vi.spyOn(org, 'describeGlobal').mockRejectedValue(new Error('the org did not answer'));
    vi.spyOn(org, 'query').mockRejectedValue(new Error('the org did not answer'));

    const told = await ahead();
    expect(told?.failed ?? told?.unread?.[0]?.reason).toContain('the org did not answer');
  });
});

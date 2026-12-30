import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SyncConfig } from '@sandforge/shared';
import { ConfigStore } from '../../core/storage/ConfigStore';
import { SyncConfigStore } from './SyncConfigStore';
import { heldBeforeTheRun, removeSyncRun, type SyncRemovalConfigs } from './SyncRunRemoval';
import type { SyncRunKept, SyncRunRemovalState } from './SyncRunCreations';
import { syncRemovalPlan, syncRestorePlan } from './SyncRunCreations';
import type { BackupReader } from './SyncRunRestore';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend';
import { openMasking } from '../../test/openMasking';
import { BackupRecordStore, nodeBackupFiles } from '../dataops/BackupRecordStore';
import { MaskingCheckpointStore } from '../dataops/MaskingCheckpointStore';
import type { MaskingsTold } from '../dataops/maskingsTold';
import { RunsPutBack } from '../dataops/restoredRuns';
import { BackupSetStore } from '../dataops/slices/backupSet';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const A1 = fakeId('001', 1);
const A2 = fakeId('001', 2);
const C1 = fakeId('003', 1);
const DOC = fakeId('069', 1);

/** Minutes before now, as the org dates a record. */
const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

/** A run ten minutes ago that created two accounts, a contact under the first, and a file. */
function run(removal?: SyncRunRemovalState): SyncRunKept {
  return {
    runId: 'run-1',
    configId: 'cfg-1',
    configName: 'Accounts',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    startedAt: minutesAgo(11),
    lastWrittenAt: minutesAgo(10),
    end: { at: minutesAgo(10), status: 'success' },
    created: [
      { objectApiName: 'Account', ids: [A1, A2] },
      { objectApiName: 'Contact', ids: [C1] },
      { objectApiName: 'ContentDocument', ids: [DOC] },
    ],
    ...(removal ? { removal } : {}),
  };
}

/** The target as the run left it. */
function target(): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({
    Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
  });
  const at = minutesAgo(10);
  org.add('Account', { Id: A1 }, at);
  org.add('Account', { Id: A2 }, at);
  org.add('Contact', { Id: C1, AccountId: A1 }, at);
  org.add('ContentDocument', { Id: DOC }, at);
  return org;
}

/** What the removals of the run did, kept in memory. */
function stateStore() {
  let state: SyncRunRemovalState = {};
  return {
    get state() {
      return state;
    },
    updateRemoval: vi.fn(
      async (_runId: string, change: (s: SyncRunRemovalState) => SyncRunRemovalState) => {
        state = change(state);
      },
    ),
  };
}

function configs(saved = true): SyncRemovalConfigs & {
  forgetFiles: ReturnType<typeof vi.fn>;
  markRemoved: ReturnType<typeof vi.fn>;
} {
  return {
    isSaved: () => saved,
    forgetFiles: vi.fn(
      (_id: string, orgs: { sourceOrgId: string; targetOrgId: string }, ids: readonly string[]) =>
        ids.map((targetId) => ({
          ...orgs,
          objectApiName: 'Account',
          kind: 'document' as const,
          sourceId: fakeId('069', 9),
          targetId,
          linked: [],
          copiedAt: minutesAgo(10),
        })),
    ),
    markRemoved: vi.fn((_id: string, _orgs: unknown, objects: readonly string[]) => [...objects]),
  };
}

describe('removeSyncRun', () => {
  let org: MemoryRemovalOrg;

  beforeEach(() => {
    org = target();
  });

  it('removes what the run created, the file first, the children before their parents', async () => {
    const store = stateStore();

    const { result, planned } = await removeSyncRun({
      run: run(),
      org,
      includeChanged: false,
      store,
    });

    expect(planned).toBe(4);
    expect(result.status).toBe('success');
    expect(org.deletes.map((d) => d.objectApiName)).toEqual([
      'ContentDocument',
      'Contact',
      'Account',
    ]);
    expect(org.all('Account')).toEqual([]);
    expect(org.all('ContentDocument')).toEqual([]);
    expect(result.objects.map((o) => [o.objectApiName, o.deleted])).toEqual([
      ['ContentDocument', 1],
      ['Contact', 1],
      ['Account', 2],
    ]);
    // Marked, with nothing left for a later removal.
    expect(store.state.undo).toMatchObject({ deleted: 4, alreadyGone: 0, kept: 0, refused: 0 });
    expect(store.state.removalLeft).toEqual([]);
    expect(syncRemovalPlan({ ...run(), removal: store.state })).toEqual([]);
  });

  it('keeps a record changed since the run unless asked to remove it too, and leaves it to the next removal', async () => {
    org.touch('Account', A2, new Date(Date.now() + 60_000).toISOString());
    const store = stateStore();

    const kept = await removeSyncRun({ run: run(), org, includeChanged: false, store });

    expect(kept.result.status).toBe('partial');
    expect(org.all('Account').map((row) => row.Id)).toEqual([A2]);
    expect(kept.result.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      deleted: 1,
      keptChanged: 1,
    });
    expect(store.state.removalLeft).toEqual([A2]);

    const again = await removeSyncRun({
      run: run(store.state),
      org,
      includeChanged: true,
      store,
    });

    expect(again.planned).toBe(1);
    expect(again.result).toMatchObject({ status: 'success', leftBy: kept.result.finishedAt });
    expect(org.all('Account')).toEqual([]);
  });

  it('says the reasons of a refused delete, and counts it refused', async () => {
    org.refuse.set(A2, 'ENTITY_IS_LOCKED: approval pending');

    const { result } = await removeSyncRun({
      run: run(),
      org,
      includeChanged: false,
      store: stateStore(),
    });

    const accounts = result.objects.find((o) => o.objectApiName === 'Account');
    expect(accounts).toMatchObject({ deleted: 1, refused: 1 });
    expect(accounts?.reasons.join(' ')).toContain('approval pending');
    expect(result.status).toBe('partial');
  });

  it('stops before its next call once cancelled, and says it was', async () => {
    const stop = new AbortController();
    org.beforeDelete = () => stop.abort();
    const store = stateStore();

    const { result } = await removeSyncRun({
      run: run(),
      org,
      includeChanged: false,
      store,
      signal: stop.signal,
    });

    expect(result.status).toBe('cancelled');
    // The file went before the cancel was seen; the records stay, for the next removal.
    expect(org.deletes).toHaveLength(1);
    expect(org.all('Account')).toHaveLength(2);
    expect(store.state.undo).toMatchObject({ deleted: 1, notReached: 3 });
    expect(syncRemovalPlan({ ...run(), removal: store.state }).flatMap((o) => o.ids)).toHaveLength(
      3,
    );
  });

  it('drops what went from the configuration: the copies of files deleted, and the watermarks of what went', async () => {
    const saved = configs();

    const { result } = await removeSyncRun({
      run: run(),
      org,
      includeChanged: false,
      store: stateStore(),
      configs: saved,
    });

    expect(saved.forgetFiles).toHaveBeenCalledWith(
      'cfg-1',
      { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' },
      [DOC],
    );
    expect(saved.markRemoved).toHaveBeenCalledWith(
      'cfg-1',
      { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' },
      ['Contact', 'Account'],
      result.finishedAt,
    );
    expect(result).toMatchObject({ readWhole: ['Contact', 'Account'], filesForgotten: 1 });
  });

  it('has the next run read whole what it took from a sandbox refreshed since the panel registered it', async () => {
    // The registry's names of the two orgs, and the id the target answers with since its refresh.
    const [source, registered, live] = [1, 2, 3].map((n) => fakeId('00D', n));
    const kept = new SyncConfigStore(new ConfigStore(new InMemoryConfigStoreBackend()));
    kept.save({ id: 'cfg-1', name: 'Accounts', objects: [] } as unknown as SyncConfig);
    kept.recordWatermark('cfg-1', {
      sourceOrgId: source,
      targetOrgId: registered,
      objectApiName: 'Account',
      watermark: minutesAgo(10),
      fingerprint: 'a'.repeat(64),
      recordedAt: minutesAgo(10),
      sourceOrganizationId: source,
      targetOrganizationId: live,
    });

    const { result } = await removeSyncRun({
      run: { ...run(), sourceOrgId: source, targetOrgId: registered },
      org,
      includeChanged: false,
      store: stateStore(),
      configs: kept,
    });

    expect(result.readWhole).toEqual(['Account']);
    expect(kept.loadDelta('cfg-1')).toMatchObject({
      state: { entries: [{ removedAt: result.finishedAt }] },
    });
  });

  it('has it told by what its source was to the runs before, and by the run’s own names where its pairs cannot say', async () => {
    const orgs = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
    const known = { ...orgs, sourcesBefore: [{ sourceOrgId: 'prod' }] };
    for (const [withSources, told] of [
      [async () => known, known],
      [() => Promise.reject(new Error('EIO')), orgs],
    ] as const) {
      const saved = configs();
      const { notes } = await removeSyncRun({
        run: run(),
        org: target(),
        includeChanged: false,
        store: stateStore(),
        configs: saved,
        links: { withSources, forget: async () => 0 },
      });

      expect(saved.forgetFiles.mock.calls[0]?.[1]).toEqual(told);
      expect(saved.markRemoved.mock.calls[0]?.[1]).toEqual(told);
      expect(notes).toEqual([]);
    }
  });

  it('leaves a configuration no longer saved alone', async () => {
    const gone = configs(false);

    const { result } = await removeSyncRun({
      run: run(),
      org,
      includeChanged: false,
      store: stateStore(),
      configs: gone,
    });

    expect(gone.forgetFiles).not.toHaveBeenCalled();
    expect(result.readWhole).toBeUndefined();
  });

  it('says, without failing the removal, what could not be kept of it', async () => {
    const { result, notes } = await removeSyncRun({
      run: run(),
      org,
      includeChanged: false,
      store: {
        updateRemoval: async () => {
          throw new Error('EACCES: permission denied');
        },
      },
    });

    expect(result.status).toBe('success');
    expect(notes).toEqual([
      'What this removal did could not be kept (EACCES: permission denied): the next removal of ' +
        'the run may set out to delete records already deleted.',
    ]);
  });
});

describe('removeSyncRun, of a run that wrote over records of the target', () => {
  const HELD = fakeId('003', 7);
  const OLD_ACCOUNT = fakeId('001', 9);
  const BACKUP = 'sync-before-run-1';

  /** The backups store, holding the contact's values from before the run. */
  const backups: BackupReader = {
    batches: async (operationId, objectApiName) =>
      operationId === BACKUP && objectApiName === 'Contact'
        ? {
            async *[Symbol.asyncIterator]() {
              yield [{ Id: HELD, AccountId: OLD_ACCOUNT, LastName: 'Before' }];
            },
          }
        : null,
  };

  /** A run that created an account, and upserted onto a contact the target held, under it. */
  function overwriting(removal?: SyncRunRemovalState): SyncRunKept {
    return {
      ...run(removal),
      lastWriteAt: minutesAgo(10),
      created: [{ objectApiName: 'Account', ids: [A1] }],
      overwritten: [{ objectApiName: 'Contact', backup: BACKUP, ids: [HELD] }],
    };
  }

  /** The target as that run left it: the contact the target held, under the run's account. */
  function written(): MemoryRestoreOrg {
    const org = new MemoryRestoreOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    org.add('Account', { Id: OLD_ACCOUNT }, minutesAgo(600));
    org.add('Account', { Id: A1 }, minutesAgo(10));
    org.add(
      'Contact',
      { Id: HELD, AccountId: A1, LastName: 'After', CreatedDate: minutesAgo(600) },
      minutesAgo(10),
    );
    return org;
  }

  it('gives back what it wrote over before deleting what it created, which nothing then depends on', async () => {
    const org = written();
    const store = stateStore();

    const { result, plannedBack } = await removeSyncRun({
      run: overwriting(),
      org,
      includeChanged: false,
      store,
      backups,
    });

    expect(plannedBack).toBe(1);
    expect(result.status).toBe('success');
    // Put back under the account it was under, the run's account deleted, not kept for it.
    expect(org.all('Contact')).toEqual([
      expect.objectContaining({ Id: HELD, AccountId: OLD_ACCOUNT, LastName: 'Before' }),
    ]);
    expect(org.all('Account').map((row) => row.Id)).toEqual([OLD_ACCOUNT]);
    expect(result.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Account', deleted: 1, keptDependents: 0 }),
    ]);
    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', planned: 1, restored: 1 }),
    ]);
    expect(store.state).toMatchObject({ restoreLeft: [], restoredAt: result.finishedAt });
    expect(syncRestorePlan({ ...overwriting(), removal: store.state })).toEqual([]);
  });

  it('names the encrypted fields it could not give back, with why the org would not say whether the run’s user views them', async () => {
    const { result } = await removeSyncRun({
      run: {
        ...overwriting(),
        unkept: [{ objectApiName: 'Contact', fields: ['SSN__c'] }],
        encryptedUnread: 'ECONNRESET',
      },
      org: written(),
      includeChanged: false,
      store: stateStore(),
      backups,
    });

    expect(result.restored?.[0]?.reasons.join('\n')).toContain(
      "Contact.SSN__c: not kept, encrypted — whether the run's user has View Encrypted Data " +
        'could not be read (ECONNRESET)',
    );
  });

  it('gives back the rest of a record whose account from before is in the recycle bin since, names the lookup left, never counts the record gone, and keeps the account it stays under', async () => {
    const org = written();
    // Deleted since by a colleague: the org refuses the lookup to it in the
    // words it refuses a record itself deleted.
    org.trash('Account', OLD_ACCOUNT, fakeId('005', 42));
    const store = stateStore();

    const { result } = await removeSyncRun({
      run: overwriting(),
      org,
      includeChanged: false,
      store,
      backups,
    });

    expect(result.restored).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        planned: 1,
        restored: 0,
        restoredWithout: 1,
        alreadyGone: 0,
        refused: 0,
        reasons: [
          'Contact.AccountId: the value from before is no longer taken ' +
            '(ENTITY_IS_DELETED: entity is deleted) — left as the run wrote it',
        ],
      }),
    ]);
    expect(org.all('Contact')).toEqual([
      expect.objectContaining({ Id: HELD, AccountId: A1, LastName: 'Before' }),
    ]);
    // Still under the run's account, which its delete would take along: kept for it.
    expect(result.objects).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        deleted: 0,
        keptDependents: 1,
        heldBy: ['Contact'],
      }),
    ]);
    expect(org.all('Account').map((row) => row.Id)).toEqual([A1]);
    // Nothing more to send for it: given back but for the lookup.
    expect(store.state.restoreLeft).toEqual([]);
  });

  it('leaves a record a colleague changes while the removal gives the others back', async () => {
    const COLLEAGUE = fakeId('005', 9);
    const held = Array.from({ length: 201 }, (_, i) => fakeId('003', 100 + i));
    const LAST = held[200];
    const org = new MemoryRestoreOrg({});
    for (const Id of held) {
      org.add('Contact', { Id, LastName: 'After', CreatedDate: minutesAgo(600) }, minutesAgo(10));
    }
    // Read with the others, it goes in the second of two calls.
    const update = org.update.bind(org);
    let calls = 0;
    org.update = async (...call) => {
      const answer = await update(...call);
      if (++calls === 1) org.edit('Contact', LAST, { LastName: 'By a colleague' }, COLLEAGUE);
      return answer;
    };
    const store = stateStore();

    const { result } = await removeSyncRun({
      run: {
        ...overwriting(),
        created: [],
        overwritten: [{ objectApiName: 'Contact', backup: BACKUP, ids: held }],
      },
      org,
      includeChanged: false,
      store,
      backups: {
        batches: async () => ({
          async *[Symbol.asyncIterator]() {
            yield held.map((Id) => ({ Id, LastName: 'Before' }));
          },
        }),
      },
    });

    expect(result.status).toBe('partial');
    expect(result.restored).toEqual([
      expect.objectContaining({ planned: 201, restored: 200, keptChanged: 1 }),
    ]);
    const names = new Map(org.all('Contact').map((row) => [row.Id, row.LastName]));
    expect(names.get(LAST)).toBe('By a colleague');
    expect(names.get(held[0])).toBe('Before');
    expect(store.state.restoreLeft).toEqual([LAST]);
  });

  it('removes a run that only wrote over records, and leaves one changed since to the next removal', async () => {
    const org = written();
    org.touch('Contact', HELD, new Date(Date.now() + 60_000).toISOString());
    const store = stateStore();
    const onlyOver: SyncRunKept = { ...overwriting(), created: [] };

    const kept = await removeSyncRun({ run: onlyOver, org, includeChanged: false, store, backups });

    expect(kept.result.status).toBe('failure');
    expect(kept.result.restored).toEqual([
      expect.objectContaining({ planned: 1, restored: 0, keptChanged: 1 }),
    ]);
    expect(org.all('Contact')[0]).toMatchObject({ AccountId: A1, LastName: 'After' });
    expect(store.state.restoreLeft).toEqual([HELD]);
    expect(store.state.restoredAt).toBeUndefined();

    const again = await removeSyncRun({
      run: { ...onlyOver, removal: store.state },
      org,
      includeChanged: true,
      store,
      backups,
    });
    expect(again.result.status).toBe('success');
    expect(org.all('Contact')[0]).toMatchObject({ AccountId: OLD_ACCOUNT, LastName: 'Before' });
    expect(store.state.restoreLeft).toEqual([]);
  });

  it('keeps the records it wrote over offered when the backups cannot be read here, and says so', async () => {
    const org = written();
    const store = stateStore();

    const { result, notes } = await removeSyncRun({
      run: overwriting(),
      org,
      includeChanged: false,
      store,
    });

    expect(result.restored).toBeUndefined();
    expect(notes).toEqual([
      'The values from before the run of 1 record(s) it wrote over could not be read here: ' +
        'they were not put back, and the next removal offers them again.',
    ]);
    expect(syncRestorePlan({ ...overwriting(), removal: store.state })).toHaveLength(1);
  });

  it('is no success when the backups cannot be read here, every record it created gone or none to delete', async () => {
    const without = async (org: MemoryRestoreOrg, created: SyncRunKept['created']) =>
      (
        await removeSyncRun({
          run: { ...overwriting(), created },
          org,
          includeChanged: false,
          store: stateStore(),
        })
      ).result.status;

    // The account it created holds nothing back: it goes, and the contact keeps the run's values.
    const apart = written();
    apart.edit('Contact', HELD, { AccountId: OLD_ACCOUNT }, MEMORY_ORG_USER);
    expect(await without(apart, overwriting().created)).toBe('partial');
    expect(apart.all('Account').map(({ Id }) => Id)).toEqual([OLD_ACCOUNT]);

    expect(await without(written(), [])).toBe('failure');
  });

  it('says, for the checkpoints of the target, that it gives back what the run wrote over, held from its start to its last write, a contact with its account', () => {
    const over = overwriting();
    expect(heldBeforeTheRun(over)).toEqual({
      kind: 'restoring',
      from: over.startedAt,
      to: over.lastWriteAt,
      objects: ['Contact', 'Account'],
    });
    // What it created goes, and brings no value back.
    expect(heldBeforeTheRun(run())).toMatchObject({ objects: [] });
  });
});

describe('removeSyncRun, with what the target automation made for the run', () => {
  const C2 = fakeId('003', 2);

  /** The target, with a contact the automation made under the second account as the run wrote, touched since. */
  function withMadeContact(): MemoryRemovalOrg {
    const org = target();
    org.add('Contact', { Id: C2, AccountId: A2, CreatedById: MEMORY_ORG_USER }, minutesAgo(10));
    org.touch('Contact', C2, minutesAgo(1));
    return org;
  }

  it('hands the removal what a granted sweep found made, and its last part, made after the last delete', async () => {
    const org = withMadeContact();
    const deletesBefore: number[] = [];
    const afterRemoval = vi.fn(async () => {
      deletesBefore.push(org.deletes.length);
      return false;
    });

    const { result } = await removeSyncRun({
      run: run(),
      org,
      includeChanged: false,
      store: stateStore(),
      afterRemoval,
      automationMade: new Set([C2]),
    });

    expect(result.status).toBe('success');
    expect(org.all('Contact')).toEqual([]);
    expect(afterRemoval).toHaveBeenCalledTimes(1);
    expect(deletesBefore).toEqual([org.deletes.length]);
  });

  it('counts apart, by the run user it is handed, what the automation made that holds a record of the run', async () => {
    const handed = await removeSyncRun({
      run: run(),
      org: withMadeContact(),
      includeChanged: false,
      store: stateStore(),
      runUserId: MEMORY_ORG_USER,
    });
    const notHanded = await removeSyncRun({
      run: run(),
      org: withMadeContact(),
      includeChanged: false,
      store: stateStore(),
    });

    expect(handed.result.status).toBe('partial');
    expect(handed.result.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      keptDependents: 1,
      heldByAutomation: 1,
      automationHolders: ['Contact'],
    });
    // Nothing tells who the run wrote as: its account names no creator here.
    expect(
      notHanded.result.objects.find((o) => o.objectApiName === 'Account')?.heldByAutomation,
    ).toBeUndefined();
  });
});

describe('removeSyncRun, of a run that deleted the record a lookup it does not compare names', () => {
  const BOSS = fakeId('003', 5);
  const REPORT = fakeId('003', 6);
  const BACKUP = 'sync-before-run-1';

  /** The backups store, holding the contact's name from before the run. */
  const backups: BackupReader = {
    batches: async (operationId, objectApiName) =>
      operationId === BACKUP && objectApiName === 'Contact'
        ? {
            async *[Symbol.asyncIterator]() {
              yield [{ Id: REPORT, LastName: 'Before' }];
            },
          }
        : null,
  };

  /**
   * The target as a delta run ten minutes ago left it: it renamed the contact
   * and deleted the one it reports to, as the source had; the delete emptied
   * the lookup, a field the run neither writes nor compares, and the org
   * dated the contact anew.
   */
  function synced(): { org: MemoryRestoreOrg; run: SyncRunKept } {
    let offset = -10 * 60_000;
    const org = new MemoryRestoreOrg(
      { Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }] },
      { now: () => Date.now() + offset },
    );
    org.add('Contact', { Id: BOSS, LastName: 'Boss' }, minutesAgo(600));
    org.add(
      'Contact',
      { Id: REPORT, LastName: 'Before', ReportsToId: BOSS, CreatedDate: minutesAgo(600) },
      minutesAgo(600),
    );
    org.edit('Contact', REPORT, { LastName: 'After' });
    org.trash('Contact', BOSS);
    offset = 0;
    return {
      org,
      run: {
        ...run(),
        lastWriteAt: minutesAgo(10),
        created: [],
        overwritten: [{ objectApiName: 'Contact', backup: BACKUP, ids: [REPORT] }],
        deleted: [{ objectApiName: 'Contact', ids: [BOSS] }],
      },
    };
  }

  it('gives back a record whose lookup its undelete put back: the org dated it anew as the removal, its own doing and no change since the run', async () => {
    const { org, run: deleting } = synced();
    expect(org.all('Contact')).toEqual([
      expect.objectContaining({ Id: REPORT, LastName: 'After', ReportsToId: null }),
    ]);
    const store = stateStore();

    const { result } = await removeSyncRun({
      run: deleting,
      org,
      includeChanged: false,
      store,
      backups,
      undelete: (ids) => org.undelete(ids),
    });

    expect(org.all('Contact').find((row) => row.Id === REPORT)).toMatchObject({
      LastName: 'Before',
      ReportsToId: BOSS,
    });
    expect(result.restored).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        planned: 1,
        restored: 1,
        keptChanged: 0,
      }),
    ]);
    expect(result.status).toBe('success');
    expect(store.state.restoreLeft).toEqual([]);
    // Kept with the removal's own stamps: the next removal reads the
    // contact's date as its doing too.
    expect(Object.keys(store.state.removalStamps ?? {})).toContain(REPORT);
  });

  it('tells the maskings left stopped on the target of each record before it comes back from the bin or gets its values back, held since the run started', async () => {
    const { org, run: deleting } = synced();
    const told: string[] = [];
    const lastNameOf = (id: string): unknown =>
      org.all('Contact').find((row) => row.Id === id)?.LastName ?? 'in the bin';
    const maskings = {
      goneThrough: () => ['Contact'],
      before: async (
        objectApiName: string,
        rows: ReadonlyArray<{ id: string }>,
        _: unknown,
        at,
      ) => {
        for (const { id } of rows) told.push(`${objectApiName} ${id} ${lastNameOf(id)} ${at}`);
      },
      beforeUndelete: async (ids: readonly string[], _: unknown, at) => {
        for (const id of ids) told.push(`undelete ${id} ${lastNameOf(id)} ${at}`);
      },
    } as MaskingsTold;

    const { result } = await removeSyncRun({
      run: deleting,
      org,
      includeChanged: false,
      store: stateStore(),
      backups,
      undelete: (ids) => org.undelete(ids),
      maskings,
    });

    expect(result.status).toBe('success');
    expect(told).toEqual([
      `undelete ${BOSS} in the bin ${deleting.startedAt}`,
      `Contact ${REPORT} After ${deleting.startedAt}`,
    ]);
  });

  it('has a masking left open mask again the contact that comes back with the account the run deleted', async () => {
    const ACCOUNT = fakeId('001', 5);
    let offset = -10 * 60_000;
    const org = new MemoryRestoreOrg(
      { Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }] },
      { now: () => Date.now() + offset },
    );
    org.changeSchema('Contact', [
      { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
    ]);
    org.add('Account', { Id: ACCOUNT }, minutesAgo(600));
    org.add('Contact', { Id: C1, AccountId: ACCOUNT, LastName: 'Doe' }, minutesAgo(600));
    org.trash('Account', ACCOUNT);
    offset = 0;
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-sync-removal-'));
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    const { listed } = openMasking(config, folder, {
      orgId: 'tgt-org',
      objectApiName: 'Contact',
      field: 'LastName',
      lastId: fakeId('003', 9),
      lastActivityAt: minutesAgo(5),
    });
    const maskings = new RunsPutBack({
      orgId: 'tgt-org',
      checkpoints: new MaskingCheckpointStore(config),
      journals: { adopted: () => new MaskingCheckpointStore(config) },
      sets: new BackupSetStore(config),
      files: new BackupRecordStore(nodeBackupFiles(folder)),
    });

    const { result, notes } = await removeSyncRun({
      run: { ...run(), created: [], deleted: [{ objectApiName: 'Account', ids: [ACCOUNT] }] },
      org,
      includeChanged: false,
      store: stateStore(),
      undelete: (ids) => org.undelete(ids),
      maskings,
    });

    expect(result.undeleted).toEqual([
      expect.objectContaining({ objectApiName: 'Account', undeleted: 1 }),
    ]);
    expect(org.all('Contact').map((row) => row.LastName)).toEqual(['Doe']);
    expect(await listed()).toEqual([C1]);
    expect(maskings.lines('page', false)).toEqual([
      expect.stringContaining('1 of the records it had handled hold their values again'),
    ]);
    expect(notes).toEqual([]);
    rmSync(folder, { recursive: true, force: true });
  });

  it('says of which records a masking left stopped could not be told, in its notes and by a code', async () => {
    const { org, run: deleting } = synced();
    org.describeGlobal = async () => {
      throw new Error('QUERY_TIMEOUT');
    };
    const maskings = {
      goneThrough: () => ['Contact'],
      before: async () => undefined,
      beforeUndelete: async () => undefined,
    } as unknown as MaskingsTold;
    const notTold: unknown[] = [];

    const { notes } = await removeSyncRun({
      run: deleting,
      org,
      includeChanged: false,
      store: stateStore(),
      backups,
      undelete: (ids) => org.undelete(ids),
      maskings,
      onMaskingNotTold: (said) => notTold.push(said),
    });

    const message = expect.stringContaining(
      'Which Contact records came back from the recycle bin with the others could not be read ' +
        '(QUERY_TIMEOUT), so the masking left stopped on this org was not told of them.',
    ) as string;
    expect(notes).toEqual([message]);
    expect(notTold).toEqual([
      { message, code: 'MASKING_NOT_TOLD', params: { object: 'Contact', why: 'QUERY_TIMEOUT' } },
    ]);
  });

  it('keeps a record someone changed between the run and its removal, before the undelete', async () => {
    const { org, run: deleting } = synced();
    org.edit('Contact', REPORT, { Title: 'Changed since' }, fakeId('005', 42));
    const store = stateStore();

    const { result } = await removeSyncRun({
      run: deleting,
      org,
      includeChanged: false,
      store,
      backups,
      undelete: (ids) => org.undelete(ids),
    });

    expect(org.all('Contact').find((row) => row.Id === REPORT)?.LastName).toBe('After');
    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', restored: 0, keptChanged: 1 }),
    ]);
  });
});

describe('removeSyncRun, of a run that deleted deals of the accounts it wrote over', () => {
  const COLLEAGUE = fakeId('005', 9);
  const BACKUP = 'sync-before-run-1';
  const ACCOUNTS = [fakeId('001', 7), fakeId('001', 8)];
  const DEALS = [fakeId('006', 7), fakeId('006', 8)];

  const backups: BackupReader = {
    batches: async (operationId, objectApiName) =>
      operationId === BACKUP && objectApiName === 'Account'
        ? {
            async *[Symbol.asyncIterator]() {
              yield ACCOUNTS.map((Id) => ({ Id, Name: 'Before' }));
            },
          }
        : null,
  };

  /**
   * The target as that run left it ten minutes ago: two accounts renamed, the
   * deal of each deleted. The org dates and signs an account anew as its deal
   * comes back from the recycle bin.
   */
  function synced(): { org: MemoryRestoreOrg; run: SyncRunKept } {
    let offset = -10 * 60_000;
    const org = new MemoryRestoreOrg(
      { Account: [{ childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true }] },
      { now: () => Date.now() + offset },
    );
    org.changeSchema('Opportunity', [
      { name: 'AccountId', label: 'Account', type: 'reference', referenceTo: ['Account'] },
      { name: 'LastModifiedById', label: 'By', type: 'reference', referenceTo: ['User'] },
    ]);
    org.datesAbove.set('Opportunity', ['AccountId']);
    for (const [n, Id] of ACCOUNTS.entries()) {
      org.add('Account', { Id, Name: 'After' }, minutesAgo(10));
      org.add('Opportunity', { Id: DEALS[n], AccountId: Id }, minutesAgo(600));
      org.trash('Opportunity', DEALS[n]);
    }
    offset = 0;
    return {
      org,
      run: {
        ...run(),
        lastWriteAt: minutesAgo(10),
        created: [],
        overwritten: [{ objectApiName: 'Account', backup: BACKUP, ids: ACCOUNTS }],
        deleted: [{ objectApiName: 'Opportunity', ids: DEALS }],
      },
    };
  }

  it('gives the accounts their names back, though bringing their deals back signed them anew', async () => {
    const { org, run: deleting } = synced();

    const { result } = await removeSyncRun({
      run: deleting,
      org,
      includeChanged: false,
      store: stateStore(),
      backups,
      undelete: (ids) => org.undelete(ids),
    });

    expect(org.all('Account').map((row) => row.Name)).toEqual(['Before', 'Before']);
    expect(result.status).toBe('success');
  });

  it('leaves the account a colleague renames as its deal is about to come back, signed by the removal since, to the next removal', async () => {
    const { org, run: deleting } = synced();
    const store = stateStore();
    // The last thing the org is asked before the undelete: the edit is under it.
    const query = org.query.bind(org);
    let edited = false;
    org.query = async (soql) => {
      if (!edited && soql.includes('NOT IN')) {
        edited = true;
        org.edit('Account', ACCOUNTS[1], { Name: 'Theirs' }, COLLEAGUE);
      }
      return query(soql);
    };

    const { result } = await removeSyncRun({
      run: deleting,
      org,
      includeChanged: false,
      store,
      backups,
      undelete: (ids) => org.undelete(ids),
    });

    expect(edited).toBe(true);
    expect(org.all('Opportunity')).toHaveLength(2);
    expect(org.all('Account')).toEqual([
      expect.objectContaining({ Name: 'Before' }),
      expect.objectContaining({ Name: 'Theirs', LastModifiedById: MEMORY_ORG_USER }),
    ]);
    expect(result.restored).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        planned: 2,
        restored: 1,
        keptChanged: 1,
      }),
    ]);
    expect(store.state.restoreLeft).toEqual([ACCOUNTS[1]]);
  });

  it('leaves the accounts, with why, when the org will not say what others change in them, to the removal it asks for', async () => {
    const { org, run: deleting } = synced();
    const store = stateStore();
    const query = org.query.bind(org);
    let answers = false;
    org.query = async (soql) => {
      if (!answers && soql.includes('NOT IN')) throw new Error('QUERY_TIMEOUT: too long');
      return query(soql);
    };
    const remove = async (removal?: SyncRunRemovalState) =>
      (
        await removeSyncRun({
          run: { ...deleting, ...(removal ? { removal } : {}) },
          org,
          includeChanged: false,
          store,
          backups,
          undelete: (ids) => org.undelete(ids),
        })
      ).result;

    const [left] = (await remove()).restored ?? [];
    expect(left).toMatchObject({ objectApiName: 'Account', restored: 0, refused: 2 });
    expect(left.reasons).toEqual([
      expect.stringMatching(
        /\(QUERY_TIMEOUT: too long\).* Run the same again to have them read again\.$/,
      ),
    ]);
    expect(org.all('Account').map((row) => row.Name)).toEqual(['After', 'After']);

    answers = true;
    const again = await remove(store.state);
    expect(again.status).toBe('success');
    expect(org.all('Account').map((row) => row.Name)).toEqual(['Before', 'Before']);
  });
});

describe('removeSyncRun, of two runs that wrote over the same record, newest first', () => {
  const HELD = fakeId('003', 7);
  /** A user of the target who is not the one the runs and their removals write as. */
  const COLLEAGUE = fakeId('005', 42);

  /** Each run's backup, holding the contact as that run found it. */
  function backupsOf(before: Record<string, string>): BackupReader {
    return {
      batches: async (operationId, objectApiName) =>
        objectApiName === 'Contact' && before[operationId] !== undefined
          ? {
              async *[Symbol.asyncIterator]() {
                yield [{ Id: HELD, LastName: before[operationId] }];
              },
            }
          : null,
    };
  }

  /** A run that only updated the contact, its last write `minutes` ago. */
  function updating(
    runId: string,
    minutes: number,
    heldBefore?: SyncRunKept['heldBefore'],
  ): SyncRunKept {
    return {
      ...run(),
      runId,
      startedAt: minutesAgo(minutes + 1),
      lastWrittenAt: minutesAgo(minutes),
      lastWriteAt: minutesAgo(minutes),
      end: { at: minutesAgo(minutes), status: 'success' },
      created: [],
      overwritten: [{ objectApiName: 'Contact', backup: `before-${runId}`, ids: [HELD] }],
      ...(heldBefore ? { heldBefore } : {}),
    };
  }

  /** Each run's removal state, kept in memory by run. */
  function statesByRun() {
    const states = new Map<string, SyncRunRemovalState>();
    return {
      of: (runId: string) => states.get(runId) ?? {},
      updateRemoval: vi.fn(
        async (runId: string, change: (s: SyncRunRemovalState) => SyncRunRemovalState) => {
          states.set(runId, change(states.get(runId) ?? {}));
        },
      ),
    };
  }

  /**
   * The contact as two runs and someone between them left it: the first run
   * wrote "Run 1" over "Before", `between` then changed it at `betweenAt`,
   * and the second run wrote "Run 2" over that.
   */
  async function twoRuns(between: string, betweenAt: number) {
    const org = new MemoryRestoreOrg({});
    org.add(
      'Contact',
      { Id: HELD, LastName: 'Changed between', LastModifiedById: between },
      minutesAgo(betweenAt),
    );
    const first = updating('run-1', 30);
    const second = updating('run-2', 10, {
      [HELD.slice(0, 15)]: { at: minutesAgo(betweenAt), by: between },
    });
    org.edit('Contact', HELD, { LastName: 'Run 2' });
    org.touch('Contact', HELD, minutesAgo(10));
    const backups = backupsOf({
      'before-run-1': 'Before',
      'before-run-2': 'Changed between',
    });
    const store = statesByRun();
    const removedSecond = await removeSyncRun({
      run: second,
      org,
      includeChanged: false,
      store,
      backups,
      earlierRuns: [first],
    });
    const removedFirst = await removeSyncRun({
      run: { ...first, removal: store.of('run-1') },
      org,
      includeChanged: false,
      store,
      backups,
    });
    return { org, store, removedSecond, removedFirst };
  }

  it("leaves to the first run's removal, as changed since it, a colleague's change made between the two", async () => {
    // The second run's removal stamped the record on the first as given back,
    // and the first run's removal wrote "Before" over the colleague's change.
    const { org, store, removedSecond, removedFirst } = await twoRuns(COLLEAGUE, 20);

    expect(org.all('Contact')[0]).toMatchObject({ LastName: 'Changed between' });
    expect(removedSecond.earlierStamped).toBeUndefined();
    expect(store.of('run-1').removalStamps).toBeUndefined();
    expect(removedFirst.result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', restored: 0, keptChanged: 1 }),
    ]);
  });

  it('stamps on the first run a record no one changed between the two, which its removal gives back', async () => {
    // Last modified by the first run itself, before its last write.
    const { org, removedSecond, removedFirst } = await twoRuns(MEMORY_ORG_USER, 31);

    expect(removedSecond.earlierStamped).toEqual([{ runId: 'run-1', records: 1 }]);
    expect(removedFirst.result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', restored: 1, keptChanged: 0 }),
    ]);
    expect(org.all('Contact')[0]).toMatchObject({ LastName: 'Before' });
  });

  it('leaves to it too a change made between the two by hand, signed in as the user the runs write as', async () => {
    const { org, store, removedSecond, removedFirst } = await twoRuns(MEMORY_ORG_USER, 20);

    expect(org.all('Contact')[0]).toMatchObject({ LastName: 'Changed between' });
    expect(removedSecond.earlierStamped).toBeUndefined();
    expect(store.of('run-1').removalStamps).toBeUndefined();
    expect(removedFirst.result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', restored: 0, keptChanged: 1 }),
    ]);
  });

  it('leaves to a session a change made by hand between two of its writes, signed in as its user', async () => {
    const removed = async (heldAt: number) => {
      const org = new MemoryRestoreOrg({});
      org.add('Contact', { Id: HELD, LastName: 'Run 2' }, minutesAgo(10));
      const { earlierStamped } = await removeSyncRun({
        run: updating('run-2', 10, {
          [HELD.slice(0, 15)]: { at: minutesAgo(heldAt), by: MEMORY_ORG_USER },
        }),
        org,
        includeChanged: false,
        store: statesByRun(),
        backups: backupsOf({ 'before-run-2': 'Changed between' }),
        earlierRuns: [
          {
            ...updating('run-1', 30),
            startedAt: minutesAgo(90),
            realtime: true,
            pauses: [{ from: minutesAgo(80), to: minutesAgo(40) }],
          },
        ],
      });
      return earlierStamped;
    };

    // By hand, in its pause; then its own, within its last call.
    expect(await removed(60)).toBeUndefined();
    expect(await removed(35)).toEqual([{ runId: 'run-1', records: 1 }]);
  });

  it('tells what a run between the two wrote, as the same user, from a change made by hand', async () => {
    const org = new MemoryRestoreOrg({});
    org.add('Contact', { Id: HELD, LastName: 'Run 3' }, minutesAgo(10));
    const held = (minutes: number) => ({
      [HELD.slice(0, 15)]: { at: minutesAgo(minutes), by: MEMORY_ORG_USER },
    });
    const first = updating('run-1', 30);
    const between = updating('run-2', 20, held(30));

    const removedThird = await removeSyncRun({
      run: updating('run-3', 10, held(20)),
      org,
      includeChanged: false,
      store: statesByRun(),
      backups: backupsOf({ 'before-run-3': 'Run 2' }),
      earlierRuns: [first, between],
    });

    expect(removedThird.earlierStamped).toEqual([
      { runId: 'run-1', records: 1 },
      { runId: 'run-2', records: 1 },
    ]);
  });
});

describe('removeSyncRun, of a run that gave person accounts of an earlier run what their contact holds', () => {
  it('forgets the contact of each it gives back, for the next insert to give it again', async () => {
    const [ADAS, GRACES] = [fakeId('003', 21), fakeId('003', 22)];
    const org = new MemoryRestoreOrg({});
    org.add('Account', { Id: A1, Level__pc: 'Gold' }, minutesAgo(10));
    // Someone changed the other since: the removal leaves it.
    org.add('Account', { Id: A2, Level__pc: 'Gold' }, minutesAgo(2));
    const links = {
      forget: vi.fn(async () => 1),
      personsOf: vi.fn(async (_id: string, _orgs: unknown, accounts: readonly string[]) =>
        [
          [fakeId('003', 1), ADAS, { account: A1 }] as const,
          [fakeId('003', 2), GRACES, { account: A2 }] as const,
        ].filter(([, , { account }]) => accounts.includes(account)),
      ),
    };

    const { result } = await removeSyncRun({
      run: {
        ...run(),
        lastWriteAt: minutesAgo(10),
        created: [],
        overwritten: [{ objectApiName: 'Account', backup: 'before', ids: [A1, A2] }],
      },
      org,
      includeChanged: false,
      store: stateStore(),
      backups: {
        batches: async () => ({
          async *[Symbol.asyncIterator]() {
            yield [
              { Id: A1, Level__pc: null },
              { Id: A2, Level__pc: null },
            ];
          },
        }),
      },
      links,
    });

    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', restored: 1, keptChanged: 1 }),
    ]);
    const orgs = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
    expect(links.forget.mock.calls).toEqual([['cfg-1', orgs, [ADAS]]]);
  });
});

describe('removeSyncRun, of a run that wrote a task where the platform had deleted one of an earlier run', () => {
  const [WAS, NOW, LOST] = [fakeId('00T', 1), fakeId('00T', 2), fakeId('00T', 3)];
  const orgs = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
  /** The task the run wrote, the one deleted then, in the recycle bin, and one that left it. */
  const removed = async (broughtBack: (...of: unknown[]) => Promise<number>) => {
    const org = new MemoryRestoreOrg({});
    org.add('Task', { Id: WAS }, minutesAgo(20));
    org.trash('Task', WAS);
    org.add('Task', { Id: NOW }, minutesAgo(10));
    const told: string[] = [];
    const { result, notes } = await removeSyncRun({
      run: {
        ...run(),
        lastWriteAt: minutesAgo(10),
        created: [{ objectApiName: 'Task', ids: [NOW] }],
        deleted: [{ objectApiName: 'Task', ids: [WAS, LOST] }],
      },
      org,
      includeChanged: false,
      store: stateStore(),
      undelete: (ids) => org.undelete(ids),
      links: {
        broughtBack: async (...of: Parameters<typeof broughtBack>) => {
          told.push(`back ${JSON.stringify(of)}`);
          return broughtBack(...of);
        },
        forget: async (_config, _orgs, ids) => {
          told.push(`forgotten ${ids.join()}`);
          return ids.length;
        },
      },
    });
    expect(org.all('Task').map(({ Id }) => Id)).toEqual([WAS]);
    expect(result.undeleted).toEqual([expect.objectContaining({ undeleted: 1, goneForGood: 1 })]);
    return { told, notes };
  };

  it('has its source record be that of the one it brings back, before the other is forgotten', async () => {
    const { told, notes } = await removed(async () => 1);
    expect(told).toEqual([`back ${JSON.stringify(['cfg-1', orgs, [WAS]])}`, `forgotten ${NOW}`]);
    expect(notes).toEqual([]);
  });

  it('says that the next run may copy it again when that could not be kept', async () => {
    const { told, notes } = await removed(async () => {
      throw new Error('no space left on device');
    });
    expect(told).toContain(`forgotten ${NOW}`);
    expect(notes).toEqual([
      expect.stringMatching(/could not be kept \(no space left on device\).*may copy them again/),
    ]);
  });
});

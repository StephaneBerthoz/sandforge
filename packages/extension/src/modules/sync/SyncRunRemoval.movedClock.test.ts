/**
 * A run and its removal by a machine whose clock moved by an hour in between:
 * it was set right, or another machine removes the run. The dates of the run's
 * file are then an hour off the org's, by the reading the run kept of it
 * (`SyncRunKept.clock`), and what a colleague changed during the run and after
 * it stays, and nothing else, whichever way the clock was off, and when it was
 * set right as the run wrote.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { previewSyncRun, removeSyncRun } from './SyncRunRemoval';
import { syncRestorePlan, type SyncRunKept, type SyncRunRemovalState } from './SyncRunCreations';
import type { BackupReader } from './SyncRunRestore';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ids = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, n) => fakeId(prefix, n + 1));

const COLLEAGUE = fakeId('005', 77);
/** What the run created, and the account the target held. */
const ACCOUNTS = ids('001', 5);
const HELD = fakeId('001', 90);
/** The contacts it wrote over: all but the first two moved under its first account. */
const CONTACTS = ids('003', 24);
/** The contact it deleted, which the third one reports to. */
const BOSS = fakeId('003', 90);
const BACKUP = 'sync-before-run-1';

const HOUR_MS = 3_600_000;
/** When the run began, on the org's clock: it wrote for a minute, three hours ago. */
const BEGAN = Math.floor(Date.now() / 1000) * 1000 - 3 * HOUR_MS;
/** `second` of the run, as the org dates a record. */
const sec = (second: number): string => new Date(BEGAN + second * 1000).toISOString();

const backups: BackupReader = {
  batches: async (operationId, objectApiName) =>
    operationId === BACKUP && objectApiName === 'Contact'
      ? {
          async *[Symbol.asyncIterator]() {
            yield CONTACTS.map((Id) => ({ Id, AccountId: HELD, Description: 'Before' }));
          },
        }
      : null,
};

/** `second` of the run, on a machine the org's clock then stood `ahead` of. */
const said = (second: number, ahead: number): string =>
  new Date(BEGAN + second * 1000 - ahead).toISOString();

/** The run, by the file of a machine the org's clock stood `ahead` of as it began, and `after` as it ended. */
function run(ahead: number, after: number): SyncRunKept {
  return {
    runId: 'run-1',
    configId: 'cfg-1',
    configName: 'Accounts',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    startedAt: said(0, ahead),
    firstWrittenAt: said(2, ahead),
    lastWriteAt: said(60, after),
    lastWrittenAt: said(60, after),
    end: { at: said(61, after), status: 'success' },
    clock: [
      { at: said(2, ahead), ahead },
      { at: said(61, after), ahead: after },
    ],
    runUserId: MEMORY_ORG_USER,
    created: [{ objectApiName: 'Account', ids: ACCOUNTS }],
    overwritten: [{ objectApiName: 'Contact', backup: BACKUP, ids: CONTACTS }],
    deleted: [{ objectApiName: 'Contact', ids: [BOSS] }],
  };
}

describe.each([
  ['stood an hour behind the org’s as the run wrote, and is right since', HOUR_MS, HOUR_MS],
  ['stood an hour ahead of the org’s as the run wrote, and is right since', -HOUR_MS, -HOUR_MS],
  ['was put forward an hour, to the right time, as the run wrote', HOUR_MS, 0],
  ['was put back an hour, to the right time, as the run wrote', -HOUR_MS, 0],
])('the removal of a run by a machine whose clock %s', (_, ahead, after) => {
  let org: MemoryRestoreOrg;

  /** A colleague's change of a record at `second` of the run. */
  const changed = (objectApiName: string, id: string, second: number): void => {
    org.edit(objectApiName, id, { Phone: `changed at ${second}` }, COLLEAGUE);
    org.touch(objectApiName, id, sec(second));
  };

  beforeEach(() => {
    org = new MemoryRestoreOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
      Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }],
    });
    const own = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
    const old = { ...own, CreatedDate: '2025-01-15T08:00:00.000Z' };
    org.add('Account', { Id: HELD, ...old }, old.CreatedDate);
    for (const Id of ACCOUNTS) org.add('Account', { Id, ...own }, sec(5));
    org.add('Contact', { Id: BOSS, ...old }, old.CreatedDate);
    CONTACTS.forEach((Id, n) => {
      const AccountId = n < 2 ? HELD : ACCOUNTS[0];
      org.add('Contact', { Id, AccountId, Description: 'After', ...old }, sec(30));
    });
    org.edit('Contact', CONTACTS[2], { ReportsToId: BOSS });
    org.trash('Contact', BOSS);
    org.touch('Contact', CONTACTS[2], sec(30));
    org.add('User', { Id: MEMORY_ORG_USER, UserType: 'Standard', Name: 'Run' });
    org.add('User', { Id: COLLEAGUE, UserType: 'Standard', Name: 'Colleague' });
    changed('Contact', CONTACTS[0], 40);
    changed('Contact', CONTACTS[1], 600);
    changed('Account', ACCOUNTS[1], 40);
    changed('Account', ACCOUNTS[2], 600);
  });

  it('keeps what a colleague changed during the run and after it, and nothing else', async () => {
    let state: SyncRunRemovalState = {};
    const { result } = await removeSyncRun({
      run: run(ahead, after),
      org,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
      store: {
        updateRemoval: async (_runId, change) => {
          state = change(state);
        },
      },
      backups,
      undelete: (asked) => org.undelete(asked),
    });

    expect(result.undeleted).toEqual([expect.objectContaining({ undeleted: 1 })]);
    expect(result.restored).toEqual([
      expect.objectContaining({ restored: 22, keptChanged: 2, keptChangedDuring: 1 }),
    ]);
    expect(result.objects).toEqual([
      expect.objectContaining({ deleted: 3, keptChanged: 2, keptChangedDuring: 1 }),
    ]);
    expect(state.restoreLeft).toEqual(CONTACTS.slice(0, 2));
    const left = org.all('Contact').filter((row) => row.Description === 'After');
    expect(left.map((row) => row.Phone)).toEqual(['changed at 40', 'changed at 600']);
  });

  it('counts them so in its preview', async () => {
    const of = run(ahead, after);

    const { outcome, givenBack } = await previewSyncRun({
      run: of,
      org,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
      givesBack: syncRestorePlan(of),
    });

    expect(outcome.preview?.objects).toEqual([
      expect.objectContaining({ toDelete: 3, keptChanged: 2, keptChangedDuring: 1 }),
    ]);
    expect(outcome.preview?.objects[0]?.keptDependents).toBeUndefined();
    expect(givenBack).toEqual([
      expect.objectContaining({ toGiveBack: 22, keptChanged: 2, keptChangedDuring: 1 }),
    ]);
  });
});

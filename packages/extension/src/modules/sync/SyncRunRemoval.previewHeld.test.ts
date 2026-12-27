/**
 * The preview of a run's removal reads what hangs from its records, as the
 * removal reads it at each object's turn: what stays under one keeps it. It
 * counted to delete an account someone had added a contact to since, which
 * the removal then kept.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ForgeUndoObjectResult } from '@sandforge/shared';
import { previewSyncRun, removeSyncRun } from './SyncRunRemoval';
import { syncRestorePlan, type SyncRunKept, type SyncRunRemovalState } from './SyncRunCreations';
import type { BackupReader } from './SyncRunRestore';
import type { RemovalPreviewObject } from '../forge/ForgeRunRemoval';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const COLLEAGUE = fakeId('005', 77);
/** The two accounts the run created, and the one the target held. */
const [NEW, OTHER, HELD] = [fakeId('001', 1), fakeId('001', 2), fakeId('001', 9)];
/** The contacts the target held, which the run moved under its first account. */
const MOVED = [fakeId('003', 1), fakeId('003', 2)];
/** What the target's flow made with the second account. */
const TASK = fakeId('00T', 1);
const BACKUP = 'sync-before-run-1';

/** The run wrote for a minute, ten minutes ago. */
const BEGAN = Math.floor(Date.now() / 1000) * 1000 - 10 * 60_000;
const sec = (second: number): string => new Date(BEGAN + second * 1000).toISOString();
const SINCE = sec(300);

const backups: BackupReader = {
  batches: async (operationId, objectApiName) =>
    operationId === BACKUP && objectApiName === 'Contact'
      ? {
          async *[Symbol.asyncIterator]() {
            yield MOVED.map((Id) => ({ Id, AccountId: HELD }));
          },
        }
      : null,
};

const run = (over: Partial<SyncRunKept> = {}): SyncRunKept => ({
  runId: 'run-1',
  configId: 'cfg-1',
  configName: 'Accounts',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  startedAt: sec(0),
  firstWrittenAt: sec(5),
  lastWriteAt: sec(60),
  lastWrittenAt: sec(60),
  end: { at: sec(61), status: 'success' },
  runUserId: MEMORY_ORG_USER,
  created: [{ objectApiName: 'Account', ids: [NEW, OTHER] }],
  ...over,
});
const MOVES: Partial<SyncRunKept> = {
  overwritten: [{ objectApiName: 'Contact', backup: BACKUP, ids: MOVED }],
};

function target(): MemoryRestoreOrg {
  const org = new MemoryRestoreOrg({
    Account: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
    ],
  });
  const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
  org.add('Account', { Id: HELD, ...by }, '2025-01-15T08:00:00.000Z');
  for (const Id of [NEW, OTHER]) org.add('Account', { Id, ...by }, sec(5));
  for (const [Id, Name] of [
    [MEMORY_ORG_USER, 'Run'],
    [COLLEAGUE, 'Colleague'],
  ]) {
    org.add('User', { Id, UserType: 'Standard', Name });
  }
  return org;
}

/** The contacts of {@link MOVED}, as the run left them. */
function moved(org: MemoryRestoreOrg): MemoryRestoreOrg {
  const old = { CreatedById: MEMORY_ORG_USER, CreatedDate: '2025-01-15T08:00:00.000Z' };
  for (const Id of MOVED) {
    org.add('Contact', { Id, AccountId: NEW, ...old, LastModifiedById: MEMORY_ORG_USER }, sec(30));
  }
  return org;
}

const preview = async (
  org: MemoryRestoreOrg,
  of: SyncRunKept,
  more: Partial<Parameters<typeof previewSyncRun>[0]> = {},
): Promise<RemovalPreviewObject | undefined> => {
  const { outcome } = await previewSyncRun({ run: of, org, includeChanged: false, ...more });
  return outcome.preview?.objects.find(({ objectApiName }) => objectApiName === 'Account');
};
const remove = async (
  org: MemoryRestoreOrg,
  of: SyncRunKept,
  includeChanged = false,
): Promise<ForgeUndoObjectResult | undefined> => {
  let kept: SyncRunRemovalState = {};
  const { result } = await removeSyncRun({
    run: of,
    org,
    includeChanged,
    backups,
    store: {
      updateRemoval: async (_runId, change) => {
        kept = change(kept);
      },
    },
  });
  return result.objects.find(({ objectApiName }) => objectApiName === 'Account');
};

describe('what hangs from a run’s records, in the preview of its removal', () => {
  it('keeps the account someone added a contact to since, as the removal then does', async () => {
    const org = target();
    const added = fakeId('003', 50);
    org.add('Contact', { Id: added, AccountId: NEW, CreatedById: COLLEAGUE }, SINCE);

    expect(await preview(org, run())).toMatchObject({
      planned: 2,
      toDelete: 1,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
    expect(org.deletes).toEqual([]);
    expect(await remove(org, run())).toMatchObject({ deleted: 1, keptDependents: 1 });
    expect(org.all('Contact').map((row) => row.Id)).toEqual([added]);
  });

  it('says what the target’s automation made that keeps one, and counts nothing for what a sweep takes', async () => {
    const org = target();
    const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
    org.add('Task', { Id: TASK, WhatId: OTHER, ...by }, sec(6));
    // Taken up by hand since: a removal keeps it, and what it hangs from.
    org.edit('Task', TASK, { Subject: 'Called' }, MEMORY_ORG_USER);
    org.touch('Task', TASK, SINCE);

    const alone = await preview(org, run());
    const swept = await preview(org, run(), { automationMade: new Set([TASK]) });

    expect(alone).toMatchObject({ toDelete: 1, keptDependents: 1, heldByAutomation: 1 });
    expect(swept).toMatchObject({ toDelete: 2 });
    expect(swept?.keptDependents).toBeUndefined();
  });

  it('counts to delete an account whose contacts the removal first moves back where they were', async () => {
    const org = moved(target());
    const of = run(MOVES);
    const givenBack = { givesBack: syncRestorePlan(of) };

    expect(await preview(org, of, givenBack)).toMatchObject({ toDelete: 2 });
    expect(await remove(org, of)).toMatchObject({ deleted: 2 });
    expect(org.all('Contact').map((row) => row.AccountId)).toEqual([HELD, HELD]);
  });

  it('keeps it when a colleague changed one of them, during the run or since, which stays under it', async () => {
    for (const second of [40, 300]) {
      const org = moved(target());
      org.edit('Contact', MOVED[0], { Phone: '123' }, COLLEAGUE);
      org.touch('Contact', MOVED[0], sec(second));
      const of = run(MOVES);
      const givenBack = { givesBack: syncRestorePlan(of) };

      expect(await preview(org, of, givenBack)).toMatchObject({
        toDelete: 1,
        keptDependents: 1,
        heldBy: ['Contact'],
      });
      // Told to take what changed, the removal gives that one back too.
      expect(await preview(org, of, { ...givenBack, includeChanged: true })).toMatchObject({
        toDelete: 2,
      });
      expect(await remove(org, of)).toMatchObject({ deleted: 1, keptDependents: 1 });
    }
  });

  it('keeps it when the values of one from before are no longer kept: it is not moved back', async () => {
    const org = moved(target());

    expect(
      await preview(org, run(MOVES), {
        givesBack: [{ objectApiName: 'Contact', ids: [MOVED[1]] }],
      }),
    ).toMatchObject({ toDelete: 1, keptDependents: 1, heldBy: ['Contact'] });
  });

  it('says what goes from under a record a colleague changed, which a removal says too', async () => {
    const org = target();
    const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
    const contact = fakeId('003', 60);
    org.add('Contact', { Id: contact, AccountId: NEW, ...by }, sec(20));
    org.edit('Account', NEW, { Phone: '123' }, COLLEAGUE);
    org.touch('Account', NEW, SINCE);
    const of = run({
      created: [
        { objectApiName: 'Account', ids: [NEW, OTHER] },
        { objectApiName: 'Contact', ids: [contact] },
      ],
    });
    const taken = { takenUnderKept: { count: 1, objects: ['Contact'] } };

    expect(await preview(org, of)).toMatchObject({ toDelete: 1, keptChanged: 1, ...taken });
    expect(await remove(org, of)).toMatchObject({ deleted: 1, keptChanged: 1, ...taken });
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { ExecutionObjectError } from '../ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import {
  leftOwedIn,
  lookupsNotSetSince,
  lostUpdatesIn,
  sentNowOrLater,
} from './LookupsLeftOwed.js';

const CHILD = '001T00000000001AAA';
const OTHER_CHILD = '001T00000000002AAA';
const PARENT = '001T00000000003AAA';
const SOURCE_PARENT = '001S00000000003AAA';

function owing(newId: string): PendingFkUpdate {
  return {
    objectApiName: 'Account',
    newId,
    fieldName: 'ParentId',
    sourceRefId: SOURCE_PARENT,
  } as PendingFkUpdate;
}

/** A journal on which `ids` are left owed, a run that knows the parent, and what it reports. */
function run(...ids: string[]) {
  const store = ForgeRunStore.open(
    memoryRunFile('{"run":{"journalId":"j","targetOrgId":"t","startedAt":"x"}}\n'),
  );
  store.beginPart(new Date('2026-10-14T08:00:00.000Z'));
  for (const id of ids) leftOwedIn(store)?.('Account', { Id: id, ParentId: PARENT });
  const errors: ExecutionObjectError[] = [];
  const remapper = { get: (id: string) => (id === SOURCE_PARENT ? PARENT : undefined) };
  return { store, remapper, errors };
}

describe('the lookups a run left owed, looked at before they are sent again', () => {
  it('sends the one still empty, and not the one the lost call had set', async () => {
    const of = run(CHILD, OTHER_CHILD);
    const queryRecords = vi.fn(async () => [
      { Id: CHILD, ParentId: null },
      { Id: OTHER_CHILD, ParentId: PARENT },
    ]);
    const owed = [owing(CHILD), owing(OTHER_CHILD)];
    expect(await lookupsNotSetSince({ queryRecords, targetOrgId: 't' }, owed, of)).toEqual([
      owing(CHILD),
    ]);
    expect(of.errors).toEqual([]);
  });

  it('says nothing of the one the lost call set with the id it was read with', async () => {
    const of = run(CHILD);
    const queryRecords = vi.fn(async () => [{ Id: CHILD, ParentId: SOURCE_PARENT }]);
    const owed: PendingFkUpdate[] = [{ ...owing(CHILD), asRead: true }];

    expect(await lookupsNotSetSince({ queryRecords, targetOrgId: 't' }, owed, of)).toEqual([]);
    expect(of.errors).toEqual([]);
  });

  it('leaves the one someone set to another record since, and says so', async () => {
    const of = run(CHILD);
    const queryRecords = vi.fn(async () => [{ Id: CHILD, ParentId: '001T00000000009AAA' }]);
    expect(
      await lookupsNotSetSince({ queryRecords, targetOrgId: 't' }, [owing(CHILD)], of),
    ).toEqual([]);
    expect(of.errors).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        failedCount: 0,
        samples: [
          {
            recordSummary: `${CHILD}: ParentId`,
            messages: [expect.stringContaining('left as it is')],
          },
        ],
      }),
    ]);
  });

  it('keeps owing, unsent, the one the target will not say is still empty', async () => {
    const of = run(CHILD);
    const queryRecords = vi.fn(async () => {
      throw new Error('socket hang up');
    });
    expect(
      await lookupsNotSetSince({ queryRecords, targetOrgId: 't' }, [owing(CHILD)], of),
    ).toEqual([]);
    expect(of.errors).toEqual([
      expect.objectContaining({
        objectApiName: '__pass2__',
        failedCount: 1,
        lookupsOwed: [
          { objectApiName: 'Account', field: 'ParentId', count: 1, recordIds: [CHILD] },
        ],
      }),
    ]);
    expect(of.errors[0]?.samples[0]?.messages[0]).toContain('socket hang up');
  });

  it('sends the one whose record is gone, for its refusal to say so', async () => {
    const of = run(CHILD);
    const queryRecords = vi.fn(async () => []);
    expect(
      await lookupsNotSetSince({ queryRecords, targetOrgId: 't' }, [owing(CHILD)], of),
    ).toEqual([owing(CHILD)]);
  });

  it('asks the target nothing of a lookup no part sent, nor for a run without a journal', async () => {
    const queryRecords = vi.fn(async () => []);
    const org = { queryRecords, targetOrgId: 't' };
    const owed = [owing(CHILD)];
    expect(await lookupsNotSetSince(org, owed, run())).toBe(owed);
    expect(await lookupsNotSetSince(org, owed, { ...run(CHILD), store: undefined })).toBe(owed);
    expect(queryRecords).not.toHaveBeenCalled();
    expect(leftOwedIn(undefined)).toBeUndefined();
  });
});

describe('the updates of a job lost once sent, looked at before they go by REST', () => {
  const update = (Id: string, values: Record<string, string>) => ({ Id, ...values });
  const HELD = '001T00000000009AAA';

  it('sends what is still empty, and leaves what the job or someone set', async () => {
    const { errors } = run();
    const queryRecords = vi.fn(async () => [
      { Id: CHILD, ParentId: null, Second__c: PARENT },
      { Id: OTHER_CHILD, ParentId: HELD, Second__c: null },
    ]);
    const updates = [CHILD, OTHER_CHILD, HELD].map((id) =>
      update(id, { ParentId: PARENT, Second__c: PARENT }),
    );
    const seen = await lostUpdatesIn({ queryRecords, targetOrgId: 't' }, errors)(
      'Account',
      updates,
    );
    expect(seen).toEqual({
      // The record no longer shown is sent: its refusal says so.
      toSend: [
        update(CHILD, { ParentId: PARENT }),
        update(OTHER_CHILD, { Second__c: PARENT }),
        update(HELD, { ParentId: PARENT, Second__c: PARENT }),
      ],
      set: [update(CHILD, { Second__c: PARENT })],
      notSaid: [],
    });
    expect(errors.flatMap(({ samples }) => samples)).toEqual([
      {
        recordSummary: `${OTHER_CHILD}: ParentId`,
        messages: ['Set to another record since the run left it empty: left as it is.'],
      },
    ]);
    expect(errors.flatMap(({ lookupsSetSince = [] }) => lookupsSetSince)).toEqual([
      { objectApiName: 'Account', field: 'ParentId', count: 1, recordIds: [OTHER_CHILD] },
    ]);
  });

  it('gives back those the target does not say of, and why', async () => {
    const { errors } = run();
    const queryRecords = vi.fn(async () => {
      throw new Error('socket hang up');
    });
    const updates = [update(CHILD, { ParentId: PARENT })];
    expect(
      await lostUpdatesIn({ queryRecords, targetOrgId: 't' }, errors)('Account', updates),
    ).toEqual({ toSend: [], set: [], notSaid: updates, why: 'socket hang up' });
    expect(errors).toEqual([]);
  });
});

it('looks at the lookup a pass handed back, in a run that keeps no journal', async () => {
  const { remapper, errors } = run();
  const queryRecords = vi.fn(async () => [{ Id: CHILD, ParentId: '001T00000000009AAA' }]);
  const owed = [{ ...owing(CHILD), leftOwed: true as const }, owing(OTHER_CHILD)];
  const of = { store: undefined, remapper, errors };
  expect(await lookupsNotSetSince({ queryRecords, targetOrgId: 't' }, owed, of)).toEqual([
    owing(OTHER_CHILD),
  ]);
  expect(errors).toHaveLength(1);
});

it('keeps for a pass to come the lookups whose record is not in, and those only an insert sets', () => {
  const { remapper } = run();
  const waiting = { ...owing(OTHER_CHILD), sourceRefId: '001S00000000008AAA' };
  const inserted = { ...owing(OTHER_CHILD), insertOnly: true as const };
  expect(sentNowOrLater([owing(CHILD), waiting, inserted], remapper)).toEqual({
    now: [owing(CHILD)],
    later: [waiting, inserted],
  });
});

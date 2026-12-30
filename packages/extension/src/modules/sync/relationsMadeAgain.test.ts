import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordWriteHeaders } from '@sandforge/shared';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { fakeId } from '../../test/sampleSource.js';
import {
  backupsAsMadeAgain,
  bringBackSteps,
  createCallOver,
  relationsMadeAgain,
  tellMadeAgain,
  withRelationsStillKept,
  type RelationsAgainInput,
} from './relationsMadeAgain.js';
import type { CallGoing } from './callsOut.js';
import type { NotedCall } from './sessionCallsOut.js';
import type { SyncRunRemovalState } from './SyncRunCreations.js';
import type { SyncUndeleteOutcome } from './SyncRunUndelete.js';

const RELATION = 'AccountContactRelation';
const [A1, A2] = [1, 2].map((n) => fakeId('001', n));
const [C1, C2] = [1, 2].map((n) => fakeId('003', n));
const [R1, R2] = [1, 2].map((n) => fakeId('07k', n));
const HELD = {
  Id: R1,
  ContactId: C1,
  AccountId: A2,
  Roles: 'Influencer;Evaluator',
  StartDate: '2026-02-01',
  EndDate: null,
  IsActive: true,
};

/** The target once the accounts and the contacts came back, and the relation did not. */
function target(): MemoryRestoreOrg {
  const org = new MemoryRestoreOrg({});
  org.add('User', { Id: MEMORY_ORG_USER, UserType: 'Standard' });
  for (const Id of [A1, A2]) org.add('Account', { Id });
  for (const Id of [C1, C2]) org.add('Contact', { Id, AccountId: A1 });
  org.add(RELATION, { Id: R2, ContactId: C2, AccountId: A2, IsDirect: false });
  return org;
}

const reading = (...rows: Array<Record<string, unknown>>) => ({
  batches: vi.fn(async () => ({
    async *[Symbol.asyncIterator]() {
      yield rows;
    },
  })),
});

/** What the undeletes left, one relation of them gone for good unless `over` says otherwise. */
const undeletes = (
  over: Partial<SyncUndeleteOutcome> = {},
  refused = false,
): SyncUndeleteOutcome => ({
  objects: [
    {
      objectApiName: RELATION,
      planned: 1,
      undeleted: 0,
      alreadyBack: 0,
      goneForGood: refused ? 0 : 1,
      refused: refused ? 1 : 0,
      reasons: ['Salesforce never restores a record of this object on its own'],
    },
  ],
  left: refused ? [R1] : [],
  gone: refused ? [] : [R1],
  wrote: true,
  cancelled: false,
  stamps: {},
  ...over,
});

let org: MemoryRestoreOrg;
beforeEach(() => {
  org = target();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const again = (over: Partial<RelationsAgainInput> = {}): Promise<SyncUndeleteOutcome> =>
  relationsMadeAgain({
    org,
    undeleted: undeletes(),
    kept: { backup: 'sync-before', ids: [R1] },
    backups: reading(HELD),
    create: (objectApiName, records) => org.create(objectApiName, records),
    ...over,
  });
const live = () => org.all(RELATION).filter(({ ContactId }) => ContactId === C1);

describe('relationsMadeAgain', () => {
  it('makes again the relation the org gives back no more, with its role and its dates', async () => {
    const outcome = await again({ stampsFor: () => true });

    const [made] = live();
    expect(made).toMatchObject({
      ContactId: C1,
      AccountId: A2,
      Roles: 'Influencer;Evaluator',
      StartDate: '2026-02-01',
      IsActive: true,
    });
    expect(made.Id).not.toBe(R1);
    expect(org.creates[0].records[0]).not.toHaveProperty('EndDate');
    expect(outcome.objects).toEqual([
      expect.objectContaining({
        planned: 1,
        madeAgain: 1,
        goneForGood: 0,
        refused: 0,
        reasons: [],
      }),
    ]);
    expect(outcome).toMatchObject({
      left: [],
      gone: [],
      wrote: true,
      madeAgain: { [R1]: made.Id },
    });
    // Of a relation an earlier run wrote: its date, by which that run's removal reads it as its own.
    expect(Object.keys(outcome.stamps)).toEqual([made.Id]);
  });

  it('makes none twice: one the contact has with that account already stays as a person made it', async () => {
    org.add(RELATION, { Id: fakeId('07k', 9), ContactId: C1, AccountId: A2, Roles: 'Theirs' });

    const outcome = await again();

    expect(org.creates).toEqual([]);
    expect(live().map(({ Roles }) => Roles)).toEqual(['Theirs']);
    expect(outcome.objects[0]).toMatchObject({ alreadyBack: 1, goneForGood: 0, reasons: [] });
    expect(outcome.gone).toEqual([]);
  });

  it('leaves one whose contact is yet to come back to the next removal, which makes it', async () => {
    org.trash('Contact', C1);

    const first = await again({ undeleted: undeletes({ left: [C1, R1] }, true) });

    expect(org.creates).toEqual([]);
    expect(first.objects[0]).toMatchObject({ refused: 1, goneForGood: 0 });
    expect(first.objects[0].reasons).toEqual([expect.stringContaining('the next removal')]);
    expect(first.left).toEqual([C1, R1]);

    org.untrash(C1);
    const next = await again({ undeleted: undeletes({ left: [R1] }, true) });
    expect(next).toMatchObject({ left: [], objects: [{ madeAgain: 1, refused: 0 }] });
    expect(live()).toHaveLength(1);
  });

  it('leaves one whose contact went with an account still to come back, though the run names no contact', async () => {
    org.trash('Contact', C1);

    // Left: the account of the contact, and the relation. Nothing says the contact is to come back.
    const first = await again({ undeleted: undeletes({ left: [A1, R1] }, true) });

    expect(first.objects[0]).toMatchObject({ refused: 1, goneForGood: 0 });
    expect(first.objects[0].reasons).toEqual([expect.stringContaining('the next removal')]);
    expect(first).toMatchObject({ left: [A1, R1], gone: [] });

    // Answered gone by its own undelete, as the bin holds it no more: it stays to make all the same.
    const gone = await again({ undeleted: undeletes({ left: [A1] }) });
    expect(gone).toMatchObject({ left: [A1, R1], gone: [], objects: [{ refused: 1 }] });

    // Nothing else is to come back: neither does the contact.
    const over = await again({ undeleted: undeletes({ left: [R1] }, true) });
    expect(over).toMatchObject({ left: [], gone: [R1], objects: [{ goneForGood: 1 }] });
    expect(org.creates).toEqual([]);
  });

  it('counts gone for good one whose account never comes back, and one whose backup was deleted', async () => {
    org.trash('Account', A2);
    const noAccount = await again();
    expect(noAccount.objects[0]).toMatchObject({ goneForGood: 1, refused: 0 });
    expect(noAccount.objects[0].reasons).toEqual([expect.stringContaining('no longer in the org')]);
    expect(noAccount.gone).toEqual([R1]);

    org.untrash(A2);
    const noBackup = await again({ backups: { batches: async () => null } });
    expect(noBackup.objects[0]).toMatchObject({ goneForGood: 1 });
    expect(noBackup.objects[0].reasons).toEqual([expect.stringContaining('backup')]);
    expect(org.creates).toEqual([]);
  });

  it('keeps one the org refuses, or whose values cannot be read, for the next removal, with why', async () => {
    org.refuseCreate = () => ({
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'A role is needed',
    });
    const refused = await again();
    expect(refused.objects[0]).toMatchObject({ refused: 1, goneForGood: 0 });
    expect(refused.objects[0].reasons).toEqual([
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: A role is needed',
    ]);
    expect(refused).toMatchObject({ left: [R1], gone: [] });

    const unread = await again({
      backups: {
        batches: async () => {
          throw new Error('EACCES: no read');
        },
      },
    });
    expect(unread).toMatchObject({ left: [R1], gone: [], objects: [{ refused: 1 }] });
    expect(unread.objects[0].reasons[0]).toContain('EACCES: no read');

    const nowhere = await again({ create: undefined });
    expect(nowhere).toMatchObject({ left: [R1], gone: [], objects: [{ refused: 1 }] });
  });

  it('sends again in smaller calls those a limit of a trigger of the target refused', async () => {
    const kept = [1, 2, 3, 4].map((n) => {
      const contact = fakeId('003', 10 + n);
      org.add('Contact', { Id: contact, AccountId: A1 });
      return { Id: fakeId('07k', 20 + n), ContactId: contact, AccountId: A2, IsActive: true };
    });
    const ids = kept.map(({ Id }) => Id);
    const create = vi.fn(async (objectApiName: string, records: Array<Record<string, unknown>>) =>
      records.length > 2
        ? records.map(() => ({
            success: false,
            errors: [
              {
                statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
                message: 'Relation_Trigger: System.LimitException: Too many SOQL queries: 101',
              },
            ],
          }))
        : org.create(objectApiName, records),
    );

    const outcome = await again({
      undeleted: undeletes({ gone: ids }),
      kept: { backup: 'sync-before', ids },
      backups: reading(...kept),
      create,
    });

    expect(create.mock.calls.map(([, records]) => records.length)).toEqual([4, 1, 2, 1]);
    expect(outcome.objects[0]).toMatchObject({ madeAgain: 4, refused: 0, reasons: [] });
    expect(outcome.left).toEqual([]);
  });

  it('sends its insert through what notes the calls of a removal', async () => {
    const calls: CallGoing[] = [];
    const noted: NotedCall = (call, send) => {
      calls.push(call);
      return send();
    };
    await again({ org: Object.assign(org, { noted }) });
    expect(calls).toEqual([{ doing: 'insert', objectApiName: RELATION, rows: 1 }]);
    expect(live()).toHaveLength(1);
  });

  it('finds back one made by a call that broke before its answer, and makes it once', async () => {
    const broke = await again({
      create: async (objectApiName, records) => {
        await org.create(objectApiName, records);
        throw new Error('socket hang up');
      },
    });
    expect(broke).toMatchObject({ left: [R1], objects: [{ refused: 1 }] });
    expect(broke.objects[0].reasons).toEqual(['socket hang up']);

    const next = await again({ undeleted: undeletes({}, true) });
    expect(next).toMatchObject({ left: [], objects: [{ alreadyBack: 1, refused: 0 }] });
    expect(live()).toHaveLength(1);
  });

  it('makes none once stopped, nor one the org may still be deleting', async () => {
    const stop = new AbortController();
    stop.abort();
    const stopped = await again({ signal: stop.signal });
    expect(stopped).toMatchObject({
      left: [R1],
      gone: [],
      cancelled: true,
      objects: [{ notReached: 1, goneForGood: 0 }],
    });

    // Stopped while it read what it would make: nothing is sent either.
    const late = new AbortController();
    const whileReading = {
      batches: async () => {
        late.abort();
        return reading(HELD).batches();
      },
    };
    expect(await again({ signal: late.signal, backups: whileReading })).toMatchObject({
      left: [R1],
      objects: [{ notReached: 1 }],
    });

    const undeleted = undeletes({ left: [R1], gone: [] });
    const call = { objectApiName: RELATION, ids: [R1], at: '2026-10-14T08:00:00.000Z' };
    expect(await again({ undeleted, stillRunning: [{ call, why: 'still running' }] })).toBe(
      undeleted,
    );
    expect(org.creates).toEqual([]);
  });

  it('takes what was kept last of a relation, and nothing of what the run wrote over of it', async () => {
    const outcome = await again({
      backups: reading({ Id: R1, Roles: 'Before' }, HELD, { ...HELD, Roles: 'Last' }, { Id: R2 }),
    });

    expect(outcome.objects[0]).toMatchObject({ madeAgain: 1 });
    expect(live().map(({ Roles }) => Roles)).toEqual(['Last']);
  });

  it('touches nothing of a run that kept none, or whose relations all came back', async () => {
    const nothing = undeletes({ left: [], gone: [] });
    expect(await again({ undeleted: nothing })).toBe(nothing);
    const unkept = undeletes();
    expect(await again({ undeleted: unkept, kept: undefined })).toBe(unkept);
  });
});

describe('an earlier run whose relation was made again', () => {
  it('is told its new id, by which its removal and its backup find it', async () => {
    const states = new Map<string, SyncRunRemovalState>();
    const store = {
      updateRemoval: async (
        runId: string,
        change: (state: SyncRunRemovalState) => SyncRunRemovalState,
      ) => void states.set(runId, change(states.get(runId) ?? {})),
    };
    const key = (id: string): string => id.slice(0, 15);
    const made = fakeId('07k', 50);
    const wrote = { runId: 'wrote-it', keys: new Set([key(R1)]) };
    const other = { runId: 'another', keys: new Set([key(A1)]) };

    const { was, notes } = await tellMadeAgain(store, [wrote, other], { [R1]: made });

    expect([...states]).toEqual([['wrote-it', { madeAgain: { [R1]: made } }]]);
    expect(wrote.keys.has(key(made))).toBe(true);
    expect([...was]).toEqual([[key(made), key(R1)]]);
    expect(notes).toEqual([]);

    const backups = backupsAsMadeAgain(reading({ Id: R1, Roles: 'A' }, { Id: R2 }), {
      [R1]: made,
    });
    const rows: unknown[] = [];
    for await (const batch of (await backups?.batches('b', RELATION, 200)) ?? [])
      rows.push(...batch);
    expect(rows).toEqual([{ Id: made, Roles: 'A' }, { Id: R2 }]);
  });

  it('is said when it cannot be told: its removal leaves the new one', async () => {
    const store = {
      updateRemoval: async () => {
        throw new Error('ENOSPC');
      },
    };
    const { notes } = await tellMadeAgain(
      store,
      [{ runId: 'r', keys: new Set([R1.slice(0, 15)]) }],
      {
        [R1]: fakeId('07k', 50),
      },
    );
    expect(notes).toEqual([expect.stringContaining('ENOSPC')]);
  });
});

describe('what a removal says it makes again', () => {
  it('is a step of its own, after the undelete, for the objects with a record to make again alone', () => {
    const ids = [R1, R2];
    expect(
      bringBackSteps([
        { objectApiName: 'Contact', ids: [C1], notComingBack: 1 },
        { objectApiName: RELATION, ids, madeAgain: 1 },
      ]),
    ).toEqual({ bringBack: ['Contact', RELATION], recreate: [RELATION] });
    expect(bringBackSteps([{ objectApiName: RELATION, ids }])).toEqual({ bringBack: [RELATION] });
  });

  it('is nothing once the backup that kept what they held was deleted', () => {
    const run = { runId: 'run-1', relationsKept: { backup: 'sync-before', ids: [R1] } };
    expect(withRelationsStillKept(run, () => ({ timestamp: 'then' }))).toBe(run);
    expect(withRelationsStillKept(run, () => undefined)).toEqual({ runId: 'run-1' });
  });

  it('is written as every record of SandForge is, its headers with it', async () => {
    const create = vi.fn(async () => []);
    const sobject = vi.fn(() => ({ create }));

    await createCallOver({ sobject })(RELATION, [{ ContactId: C1 }]);

    expect(sobject).toHaveBeenCalledWith(RELATION);
    expect(create).toHaveBeenCalledWith([{ ContactId: C1 }], { headers: recordWriteHeaders() });
  });
});

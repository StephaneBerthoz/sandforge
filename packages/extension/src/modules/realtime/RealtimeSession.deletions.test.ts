import { describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import { MemoryRemovalOrg, type MemoryChild, type MemoryRow } from '../../test/memoryRemovalOrg.js';
import { fakeId } from '../../test/sampleSource.js';
import { workedObjects } from '../dataops/RecordRemoval.js';
import { SyncRunCreations, syncUndeletePlan } from '../sync/SyncRunCreations.js';
import { undeleteRunDeletions } from '../sync/SyncRunUndelete.js';
import type { ApplyPlan, OrgReader, TargetWrite } from './RealtimeApplier.js';
import { OwnWriteLedger, RealtimeApplier } from './RealtimeApplier.js';
import { RealtimeSession, type FeedEvent, type SessionSnapshot } from './RealtimeSession.js';
import { changeEventChannel } from './changeEvent.js';
import type { CometdTransport } from './cometdTransport.js';
import { SessionDeletions } from './sessionDeletions.js';
import { openSessionRun } from './sessionRun.js';

/*
 * A session that deletes, against a target whose recycle bin and refusals are
 * those seen live: an account an opportunity closed won or an entitlement
 * names is not deleted, one deleted takes its contacts along, and a contact
 * deleted before its account never comes back.
 */

const SESSION = 'session-1';
const STORAGE = path.join(path.sep, 'storage');

const CHILDREN: Readonly<Record<string, readonly MemoryChild[]>> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Entitlement', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
  ],
};

const [OLD, WINNER, NEW] = [fakeId('001', 1), fakeId('001', 2), fakeId('001', 3)];
const [C1, C2] = [fakeId('003', 1), fakeId('003', 2)];
const [WON, OPEN] = [fakeId('006', 1), fakeId('006', 2)];
const E1 = fakeId('550', 1);
const K1 = fakeId('500', 1);

const field = (name: string, type = 'string', referenceTo?: string[]) => ({
  name,
  type,
  createable: name !== 'Id' && name !== 'IsWon',
  updateable: name !== 'Id' && name !== 'IsWon',
  ...(referenceTo ? { referenceTo } : {}),
});
const FIELDS: Readonly<Record<string, Array<ReturnType<typeof field>>>> = {
  Account: [field('Id', 'id'), field('Name')],
  Contact: [field('Id', 'id'), field('LastName'), field('AccountId', 'reference', ['Account'])],
  Opportunity: [
    field('Id', 'id'),
    field('Name'),
    field('AccountId', 'reference', ['Account']),
    field('IsWon', 'boolean'),
  ],
  Entitlement: [field('Id', 'id'), field('Name'), field('AccountId', 'reference', ['Account'])],
  Case: [field('Id', 'id'), field('Subject'), field('AccountId', 'reference', ['Account'])],
};
const WATCHED = Object.keys(FIELDS);

/** A disk in memory for what the session keeps. */
function memoryStore(): SyncRunCreations {
  const files = new Map<string, string>();
  return new SyncRunCreations({
    storagePath: STORAGE,
    readFile: async (file) => {
      const text = files.get(file);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    },
    writeFile: async (file, content) => void files.set(file, content),
    appendFile: async (file, content) => void files.set(file, (files.get(file) ?? '') + content),
    rename: async (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    mkdir: async () => undefined,
    rm: async (file) => void files.delete(file),
    listFiles: async (dir) =>
      [...files]
        .filter(([file]) => path.dirname(file) === dir)
        .map(([file, text]) => ({ name: path.basename(file), size: text.length })),
  });
}

/** One change of the source: what the org says of it. */
interface SourceChange {
  objectApiName: string;
  changeType: 'CREATE' | 'UPDATE' | 'DELETE';
  id: string;
  /** What the source's record holds after it. */
  row?: Record<string, unknown>;
}
const deleted = (objectApiName: string, id: string): SourceChange => ({
  objectApiName,
  changeType: 'DELETE',
  id,
});

/** A session that writes and deletes every object of {@link FIELDS}, source and target holding `rows`. */
async function running(rows: ReadonlyArray<readonly [name: string, row: MemoryRow]>) {
  const [source, target] = [new MemoryRemovalOrg(CHILDREN), new MemoryRemovalOrg(CHILDREN)];
  for (const [name, row] of rows) {
    source.add(name, { ...row });
    target.add(name, { ...row });
  }
  const readerOf = (org: MemoryRemovalOrg): OrgReader => ({
    query: async (soql) => (await org.query(soql)).records,
    describe: async (name) => ({
      ...((await org.describe(name)) as Awaited<ReturnType<OrgReader['describe']>>),
      fields: FIELDS[name] ?? [],
    }),
    workedObjects: () => workedObjects(org),
  });
  const write: TargetWrite = async ({ objectApiName, operation }, records) => {
    if (operation === 'delete') {
      const answers = (await target.destroy(
        objectApiName,
        records.map(({ Id }) => String(Id)),
      )) as Array<{ success: boolean; errors: Array<{ message: string }> }>;
      return {
        outcomes: answers.map(({ success, errors }) => ({
          success,
          errors: errors.map(({ message }) => message),
        })),
        notes: [],
      };
    }
    return {
      outcomes: records.map((record) => {
        const { Id, ...values } = record as MemoryRow;
        if (target.all(objectApiName).some((row) => row.Id === Id)) {
          target.edit(objectApiName, Id, values);
          return { id: Id, success: true, errors: [] };
        }
        target.add(objectApiName, { Id, ...values });
        return { id: Id, success: true, created: true, errors: [] };
      }),
      notes: [],
    };
  };
  const store = memoryStore();
  const run = openSessionRun({
    sessionId: SESSION,
    sourceOrgId: 'org-source',
    targetOrgId: 'org-target',
    store,
    meta: { set: vi.fn() },
    target: readerOf(target),
    log: vi.fn(),
  });
  const deletions = new SessionDeletions({
    target: readerOf(target),
    objects: WATCHED,
    ...run.deletions(write),
    note: (notes) => session.sayDeletions(notes),
  });
  const plan = (objectApiName: string): ApplyPlan => ({
    objectApiName,
    keyField: 'Id',
    keySource: 'Id',
    fieldMappings: [],
    addOnFields: [],
    transformRules: [],
    applyDeletes: true,
  });
  const appliers = new Map(
    WATCHED.map((name) => [
      name,
      new RealtimeApplier(plan(name), {
        source: readerOf(source),
        target: readerOf(target),
        write: run.write(write),
        deletions,
        conflictStrategy: 'source_wins',
        ownWrites: new OwnWriteLedger(),
      }),
    ]),
  );
  const handlers = new Map<string, (message: unknown) => void>();
  const transport: CometdTransport = {
    subscribe: async (channel, _from, onMessage) => void handlers.set(channel, onMessage),
    onDown: () => undefined,
    onNetwork: () => undefined,
    heardAt: () => undefined,
    disconnect: () => undefined,
  };
  const batches: FeedEvent[][] = [];
  const statuses: SessionSnapshot[] = [];
  const session: RealtimeSession = new RealtimeSession(
    {
      sessionId: SESSION,
      watchedObjects: WATCHED,
      appliers,
      flushIntervalMs: 1,
      maxBatchSize: 100,
    },
    {
      openTransport: async () => transport,
      replayStore: { get: () => undefined, save: () => undefined },
      sink: {
        events: (batch) => void batches.push(batch),
        settled: () => undefined,
        conflict: () => undefined,
        status: (snapshot) => void statuses.push(snapshot),
      },
      log: () => undefined,
    },
  );
  await session.start();
  let replayId = 0;
  /** Send the changes of one batch, and give what became of each, the source holding them. */
  const batch = async (...changes: SourceChange[]): Promise<string[]> => {
    const before = batches.length;
    for (const { objectApiName, changeType, id, row } of changes) {
      if (changeType === 'DELETE') await source.destroy(objectApiName, [id]);
      else if (changeType === 'CREATE') source.add(objectApiName, { Id: id, ...row });
      else source.edit(objectApiName, id, row ?? {});
    }
    for (const { objectApiName, changeType, id, row = {} } of changes) {
      handlers.get(changeEventChannel(objectApiName))?.({
        event: { replayId: ++replayId },
        payload: {
          ChangeEventHeader: {
            entityName: objectApiName,
            changeType,
            recordIds: [id],
            commitTimestamp: Date.now() + 60_000,
            changedFields: Object.keys(row),
          },
          ...row,
        },
      });
    }
    await vi.waitFor(() => expect(batches.length).toBeGreaterThan(before));
    return batches.slice(before).flatMap((events) => events.map(({ outcome }) => outcome ?? ''));
  };
  /** What the target deleted, call by call. */
  const calls = (): string[] =>
    target.deletes.map(({ objectApiName, ids }) => `${objectApiName} ${ids.join()}`);
  const left = (name: string): string[] => target.all(name).map(({ Id }) => Id);
  /** End the session, and take back what it deleted, as its removal does. */
  const takenBack = async () => {
    await session.stop();
    await run.end({ status: 'success' });
    const kept = await store.get(SESSION);
    if (!kept) throw new Error('The session kept nothing');
    const undeleted = await undeleteRunDeletions({
      org: target,
      plan: syncUndeletePlan(kept),
      undelete: (ids) => target.undelete(ids),
      settleNotInBin: true,
    });
    return { kept, undeleted };
  };
  return { source, target, session, statuses, batch, calls, left, takenBack };
}

const ACCOUNT_AND_CONTACT: ReadonlyArray<readonly [string, MemoryRow]> = [
  ['Account', { Id: OLD, Name: 'Old' }],
  ['Account', { Id: WINNER, Name: 'Winner' }],
  ['Contact', { Id: C1, LastName: 'One', AccountId: OLD }],
];

describe('RealtimeSession — what goes along with what it deletes', () => {
  it('says the opportunity made by hand in the target that went with an account, and its removal that it comes back', async () => {
    const { session, target, batch, left, takenBack } = await running(ACCOUNT_AND_CONTACT);
    target.add('Opportunity', { Id: OPEN, Name: 'By hand', AccountId: OLD });

    await batch(deleted('Contact', C1), deleted('Account', OLD));

    // The contact the source deleted too is counted among the session's own.
    expect(left('Opportunity')).toEqual([]);
    expect(session.snapshot().notes).toEqual([
      'With the 1 record of Account the session deleted, the target also deleted what hung from ' +
        'it there, whoever made it: Opportunity: 1.',
    ]);

    const { kept } = await takenBack();
    expect(kept.wentAlong).toEqual([
      { objectApiName: 'Opportunity', rows: [{ id: OPEN, under: OLD }] },
    ]);
    expect(syncUndeletePlan(kept)).toContainEqual({
      objectApiName: 'Account',
      ids: [OLD],
      along: [{ objectApiName: 'Opportunity', ids: [OPEN] }],
    });
    expect(left('Opportunity')).toEqual([OPEN]);
  });

  it('adds up what went along over its batches, and keeps the notes of its last one once stopped', async () => {
    const { session, target, batch } = await running(ACCOUNT_AND_CONTACT);
    target.add('Opportunity', { Id: OPEN, Name: 'By hand', AccountId: OLD });
    target.add('Opportunity', { Id: WON, Name: 'By hand too', AccountId: WINNER });
    target.add('Contact', { Id: C2, LastName: 'Two', AccountId: WINNER });

    await batch(deleted('Contact', C1), deleted('Account', OLD));
    await batch(deleted('Account', WINNER));
    await session.stop();

    expect(session.snapshot().notes).toEqual([
      'With the 2 records of Account the session deleted, the target also deleted what hung from ' +
        'them there, whoever made it: Opportunity: 2, Contact: 1.',
    ]);
  });
});

describe('RealtimeSession — the deletions of a batch', () => {
  it.each([
    ['Opportunity', { Id: WON, Name: 'Won', AccountId: OLD, IsWon: true } as MemoryRow],
    ['Entitlement', { Id: E1, Name: 'Gold', AccountId: OLD } as MemoryRow],
  ])(
    'deletes an account the target refuses while its %s lives, once that is gone, and its contact with it',
    async (name, row) => {
      const { batch, calls, left, takenBack } = await running([
        ...ACCOUNT_AND_CONTACT,
        [name, row],
      ]);

      const outcomes = await batch(
        deleted('Contact', C1),
        deleted(name, row.Id),
        deleted('Account', OLD),
      );

      expect(outcomes).toEqual(['applied', 'applied', 'applied']);
      expect(calls().at(-1)).toBe(`Account ${OLD}`);
      expect(calls()).not.toContain(`Contact ${C1}`);
      expect(left('Account')).toEqual([WINNER]);
      expect(left(name)).toEqual([]);
      expect(left('Contact')).toEqual([]);

      // Deleted before the account it named, the won opportunity is the one that stays in the bin.
      const { kept } = await takenBack();
      expect(left('Contact')).toEqual([C1]);
      expect([...left('Account')].sort()).toEqual([OLD, WINNER]);
      expect(kept.notComingBack).toEqual([{ objectApiName: name, ids: [row.Id] }]);
    },
  );

  it('names a contact that goes with its account in the session’s file, and its removal counts it come back', async () => {
    const { batch, calls, left, takenBack } = await running(ACCOUNT_AND_CONTACT);

    expect(await batch(deleted('Contact', C1), deleted('Account', OLD))).toEqual([
      'applied',
      'applied',
    ]);
    expect(calls()).toEqual([`Account ${OLD}`]);

    const { kept, undeleted } = await takenBack();

    expect(kept.deleted).toEqual(
      expect.arrayContaining([
        { objectApiName: 'Contact', ids: [C1] },
        { objectApiName: 'Account', ids: [OLD] },
      ]),
    );
    expect(kept.notComingBack ?? []).toEqual([]);
    expect(left('Contact')).toEqual([C1]);
    const back = new Map(
      undeleted.objects.map((o) => [o.objectApiName, o.undeleted + o.alreadyBack] as const),
    );
    expect(back).toEqual(
      new Map([
        ['Account', 1],
        ['Contact', 1],
      ]),
    );
    expect(undeleted.left).toEqual([]);
  });

  it('says a contact deleted in an earlier batch than its account comes back no more', async () => {
    const { session, batch, takenBack } = await running(ACCOUNT_AND_CONTACT);

    await batch(deleted('Contact', C1));
    expect(session.snapshot().notes).toEqual([]);
    await batch(deleted('Account', OLD));

    expect(session.snapshot().notes).toEqual([
      expect.stringMatching(/^Contact: 1 record was deleted before/),
    ]);
    const { kept } = await takenBack();
    expect(syncUndeletePlan(kept)).toEqual(
      expect.arrayContaining([{ objectApiName: 'Contact', ids: [C1], notComingBack: 1 }]),
    );
  });

  it('deletes a case before its account, which the target keeps while the case names it', async () => {
    const { batch, calls, left } = await running([
      ...ACCOUNT_AND_CONTACT,
      ['Case', { Id: K1, Subject: 'Late', AccountId: OLD }],
    ]);

    expect(await batch(deleted('Case', K1), deleted('Account', OLD))).toEqual([
      'applied',
      'applied',
    ]);
    expect(calls()).toEqual([`Case ${K1}`, `Account ${OLD}`]);
    expect(left('Account')).toEqual([WINNER]);
  });

  const moved: SourceChange = {
    objectApiName: 'Contact',
    changeType: 'UPDATE',
    id: C1,
    row: { AccountId: WINNER },
  };
  const winnerChanged: SourceChange = {
    objectApiName: 'Account',
    changeType: 'UPDATE',
    id: WINNER,
    row: { Name: 'Merged' },
  };
  const created: SourceChange = {
    objectApiName: 'Account',
    changeType: 'CREATE',
    id: NEW,
    row: { Name: 'New' },
  };

  it.each<[string, SourceChange[]]>([
    ['another account changed', [moved, deleted('Account', OLD), winnerChanged]],
    ['another contact deleted', [deleted('Contact', C2), moved, deleted('Account', OLD)]],
    ['another account created', [moved, deleted('Account', OLD), created]],
  ])(
    'keeps the contact moved off an account before its deletion, %s with it',
    async (_with, changes) => {
      const { batch, left, target } = await running([
        ...ACCOUNT_AND_CONTACT,
        ['Contact', { Id: C2, LastName: 'Two', AccountId: OLD }],
      ]);

      const outcomes = await batch(...changes);

      // Matched by Id, a session makes no record: that change is refused, in its place all the same.
      expect(outcomes).toEqual(
        changes.map(({ changeType }) => (changeType === 'CREATE' ? 'failed' : 'applied')),
      );
      expect(left('Account')).not.toContain(OLD);
      expect(target.all('Contact').find(({ Id }) => Id === C1)).toMatchObject({
        AccountId: WINNER,
      });
    },
  );

  it('leaves an account the target keeps for an opportunity the source did not delete, and says so', async () => {
    const { batch, left } = await running([
      ...ACCOUNT_AND_CONTACT,
      ['Opportunity', { Id: OPEN, Name: 'Kept', AccountId: OLD, IsWon: true }],
    ]);

    const outcomes = await batch(deleted('Contact', C1), deleted('Account', OLD));

    // The contact goes on its own then, as the source deleted it.
    expect(outcomes).toEqual(['applied', 'failed']);
    expect(left('Account')).toContain(OLD);
    expect(left('Contact')).toEqual([]);
  });
});

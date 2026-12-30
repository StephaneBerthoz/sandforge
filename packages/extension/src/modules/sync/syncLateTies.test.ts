import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig, SyncObjectResult } from '@sandforge/shared';
import {
  SyncLateTies,
  emailsOfEarlierRuns,
  emailsTiedLate,
  emailsTiedLateAtMost,
  emailsCheckLines,
  withLateTies,
  type LateTiesOfTheRun,
  type SyncLateTiesSettled,
} from './syncLateTies.js';
import { OrgClock } from '../../core/common/orgClock.js';
import { OwnRecords } from '../../core/common/ownRecords.js';
import { to18 } from '../../core/common/salesforceId.js';
import { EmailTarget } from '../../test/emailTarget.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/*
 * An email an earlier run of a sync copied, tied by this one: Salesforce
 * deletes the task it names and writes one a contact (`EmailTarget`).
 */

const [EMAIL, KIMS, LEES] = ['02sSRC000000001', '00TSRC000000001', '00TSRC000000002'].map(to18);
const TIE = '0cZSRC000000001AAA';

const config = (objectApiName: string, over: Partial<SyncObjectConfig> = {}): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...over,
});

const WRITES: TargetWriteFields = {
  fields: ['Subject', 'Description', 'WhoId', 'WhatId'].map((name) => ({ name })),
  creatable: new Set(['Subject', 'Description', 'WhoId', 'WhatId']),
  updatable: new Set(['Subject', 'Description', 'WhoId', 'WhatId']),
} as unknown as TargetWriteFields;

/** The target where a run copied the email with the task of each contact, and tied it to nobody. */
function copied() {
  const target = new EmailTarget();
  const add = (object: string, row: Record<string, unknown>): string =>
    target.insert(object, [row])[0].id;
  const on = add('Case', { Subject: 'Broken' });
  const [kim, lee] = ['Kim', 'Lee'].map((LastName) =>
    add('Contact', { LastName, Email: `${LastName.toLowerCase()}@example.com` }),
  );
  const Subject = 'Email: Re: broken';
  const [kims, lees] = [kim, lee].map((WhoId) =>
    add('Task', { TaskSubtype: 'Email', WhoId, WhatId: on, Subject, Description: `Of ${WhoId}` }),
  );
  const email = add('EmailMessage', {
    Subject: 'Re: broken',
    ToAddress: 'kim@example.com',
    CcAddress: 'lee@example.com',
    ParentId: on,
    ActivityId: kims,
  });
  const earlier = new Map([
    [EMAIL.slice(0, 15), email],
    [KIMS.slice(0, 15), kims],
    [LEES.slice(0, 15), lees],
  ]);
  const copyOf = (id: string): string | undefined => earlier.get(id.slice(0, 15));
  const relations = [
    {
      EmailMessageId: EMAIL,
      RelationId: kim,
      RelationType: 'ToAddress',
      RelationAddress: 'kim@example.com',
    },
    {
      EmailMessageId: EMAIL,
      RelationId: lee,
      RelationType: 'CcAddress',
      RelationAddress: 'lee@example.com',
    },
  ];
  const tie = (): void => {
    target.insert(
      'EmailMessageRelation',
      relations.map((relation) => ({ ...relation, EmailMessageId: email })),
    );
  };
  const dataSync: LateTiesOfTheRun['dataSync'] = {
    updateOwnRecords: async (own, object, rows, _size, left) => ({
      answers: await own.update(object, rows, async (some) => target.update(object, some), left),
    }),
    updateRecords: async (_object, rows) =>
      target.update('Task', rows).map((answer) => ({ ...answer, created: false })),
    write: vi.fn(async ({ operation }: SyncObjectConfig, rows: Record<string, unknown>[]) => ({
      outcomes:
        operation === 'delete'
          ? target.remove(rows.map(({ Id }) => String(Id)))
          : target.insert('Task', rows),
    })) as unknown as LateTiesOfTheRun['dataSync']['write'],
  };
  const run = {
    dataSync,
    tasks: config('Task'),
    madeForTheRun: vi.fn(),
    deleted: vi.fn(),
    written: vi.fn(),
    replaced: vi.fn(),
  } satisfies LateTiesOfTheRun;
  return { target, earlier, copyOf, relations, tie, run, kims, lees, email };
}

const late = ({ target, earlier }: Pick<ReturnType<typeof copied>, 'target' | 'earlier'>) =>
  SyncLateTies.of(
    [config('EmailMessageRelation')],
    earlier,
    async (soql) => target.query(soql),
    async () => WRITES,
  );

const at = (n: number) => Array.from({ length: n }, () => undefined);

describe('SyncLateTies', () => {
  it('puts in place of the task deleted the one Salesforce wrote, for the run to keep as its own', async () => {
    const org = copied();
    const ties = late(org);
    await ties?.about({ records: org.relations, sourceIds: at(2) }, org.copyOf);
    org.tie();

    const settled = await ties?.settle(org.run);

    const kept = org.target.tables['Task'];
    expect(kept).toHaveLength(2);
    const [now] = kept.map(({ Id }) => Id).filter((id) => id !== org.lees);
    expect(kept.map(({ WhoId, Description }) => Description === `Of ${String(WhoId)}`)).toEqual([
      true,
      true,
    ]);
    // Deleted by the platform as this run tied the email: its removal brings it back.
    expect(org.run.deleted.mock.calls.map(([ids]) => ids)).toEqual([[org.kims]]);
    expect(org.run.written.mock.calls).toEqual([
      [[expect.objectContaining({ success: true, created: true, id: now })], [KIMS]],
    ]);
    expect(org.run.replaced.mock.calls).toEqual([[[[KIMS, org.kims, now]]]]);
    expect(settled).toMatchObject({ lost: [], moved: true, left: 0 });
    expect(settled?.taken).toContain(now);
    expect(ties?.free.size).toBe(0);
  });

  it('leaves what someone typed on the task Salesforce wrote in place of one, and names it', async () => {
    const org = copied();
    const { target } = org;
    const ties = late(org);
    await ties?.about({ records: org.relations, sourceIds: at(2) }, org.copyOf);
    org.tie();
    let typedOn: unknown;
    const own = new OwnRecords(async (soql) => {
      // A colleague opens the task before the run gives it what the one deleted held.
      const [task] = target.query(soql);
      typedOn = task['Id'];
      Object.assign(target.tables['Task'].find(({ Id }) => Id === typedOn) ?? {}, {
        Description: 'Handled by phone',
        LastModifiedDate: '2099-01-01T00:00:00.000+0000',
      });
      return target.query(soql);
    }, new OrgClock({}));

    const settled = await ties?.settle({ ...org.run, own });

    expect(target.tables['Task'].find(({ Id }) => Id === typedOn)).toMatchObject({
      Description: 'Handled by phone',
    });
    expect(own.said().valuesSetSince).toEqual([
      { objectApiName: 'Task', field: 'Description', count: 1, recordIds: [typedOn] },
    ]);
    expect(settled).toMatchObject({ lost: [], moved: true, left: 0 });
  });

  it('leaves the emails of this run, and those it ties nobody to, as they are', async () => {
    const org = copied();
    const ties = late(org);
    ties?.noteEmails(config('EmailMessage'), [
      { success: true, id: org.email, errors: [] } as never,
    ]);
    const asked = vi.spyOn(org.target, 'query');

    await ties?.about({ records: org.relations, sourceIds: at(2) }, org.copyOf);
    await ties?.about({ records: [{ EmailMessageId: EMAIL }], sourceIds: at(1) }, org.copyOf);
    const settled = await ties?.settle(org.run);

    expect(asked).not.toHaveBeenCalled();
    expect(settled).toEqual({
      taken: [],
      lost: [],
      moved: false,
      without: [],
      notes: [],
      left: 0,
    });
    for (const told of [org.run.deleted, org.run.written, org.run.replaced]) {
      expect(told).not.toHaveBeenCalled();
    }
  });

  it('is of a run that writes relations and reads its target, and of no other', () => {
    const { earlier } = copied();
    const query = async (): Promise<unknown[]> => [];
    expect(SyncLateTies.of([config('EmailMessage')], earlier, query, undefined)).toBeUndefined();
    expect(
      SyncLateTies.of([config('EmailMessageRelation')], earlier, undefined, undefined),
    ).toBeUndefined();
    expect(
      SyncLateTies.of([config('EmailMessageRelation')], undefined, query, undefined),
    ).toBeDefined();
  });
});

describe('the emails an earlier run copied', () => {
  it('are counted at the gate up to the relations the run writes', () => {
    const { earlier } = copied();
    expect(emailsOfEarlierRuns(earlier)).toBe(1);
    expect(emailsOfEarlierRuns(undefined)).toBe(0);
    const relations = (operation: string, rows: number) => [
      { objectApiName: 'EmailMessage', operation: 'insert', rows: 9 },
      { objectApiName: 'EmailMessageRelation', operation, rows },
    ];
    expect(emailsTiedLateAtMost(5, relations('insert', 3))).toBe(3);
    expect(emailsTiedLateAtMost(2, relations('upsert', 3))).toBe(2);
    expect(emailsTiedLateAtMost(5, relations('update', 3))).toBe(0);
    expect(emailsTiedLateAtMost(5, [])).toBe(0);
  });

  it('are those a simulated run would tie, less the relations it copied already', () => {
    const { relations, copyOf } = copied();
    expect(emailsTiedLate({ records: relations, sourceIds: at(2) }, copyOf)).toBe(1);
    // Neither one copied by no run, nor one whose relations are there.
    const other = relations.map((row) => ({ ...row, EmailMessageId: '02sSRC000000002AAA' }));
    expect(emailsTiedLate({ records: other, sourceIds: at(2) }, copyOf)).toBe(0);
    const tied = (id: string) => (id === TIE ? '0cZTGT000000001AAA' : copyOf(id));
    expect(emailsTiedLate({ records: relations, sourceIds: [TIE, TIE] }, tied)).toBe(0);
  });

  it('are said under what the gate counted, and not where there is none', () => {
    expect(emailsCheckLines({ emailsTiedLate: 3 })).toEqual([
      expect.stringContaining('up to 3 email(s) an earlier run copied'),
    ]);
    expect(emailsCheckLines({})).toEqual([]);
  });
});

describe('withLateTies', () => {
  const settled: SyncLateTiesSettled = {
    taken: [],
    lost: [],
    moved: true,
    without: [{ field: 'Status', records: 1, reason: 'refused' }] as never,
    notes: ['What became of the tasks'],
    left: 2,
  };
  const result = (objectApiName: string): SyncObjectResult =>
    ({ objectApiName, errors: ['One'] }) as unknown as SyncObjectResult;

  it('says it with the relations that tied the emails, and with nothing else', () => {
    expect(withLateTies(result('EmailMessageRelation'), settled)).toMatchObject({
      errors: ['One', 'What became of the tasks'],
      linkedWithout: [{ field: 'Status' }],
      emailTasksLeft: 2,
    });
    const task = result('Task');
    expect(withLateTies(task, settled)).toBe(task);
    const relation = result('EmailMessageRelation');
    expect(withLateTies(relation, undefined)).toBe(relation);
    const nothing = withLateTies(relation, { ...settled, without: [], notes: [], left: 0 });
    expect(nothing).not.toHaveProperty('emailTasksLeft');
    expect(nothing).not.toHaveProperty('linkedWithout');
  });
});

import { describe, expect, it, vi } from 'vitest';

import {
  ChangesAhead,
  datedAnewBy,
  readByDateOf,
  tiesOnce,
  type RecordsToGo,
  type WriteOver,
} from './changesAhead.js';

const COLLEAGUE = '005000000000002AAA';

/** A describe that names what each lookup leads to, and what names the object. */
function described(
  lookups: Record<string, string | string[]>,
  children: ReadonlyArray<[child: string, field: string, along?: 'along']> = [],
) {
  return {
    fields: Object.entries(lookups).map(([name, to]) => ({
      name,
      type: 'reference',
      referenceTo: [to].flat(),
      ...(name.endsWith('Master__c') ? { relationshipOrder: 0 } : {}),
    })),
    childRelationships: children.map(([childSObject, field, along]) => ({
      childSObject,
      field,
      cascadeDelete: along === 'along',
    })),
  };
}

const ORG: Record<string, unknown> = {
  Account: described({ ParentId: 'Account' }, [
    ['Account', 'ParentId'],
    ['Contact', 'AccountId', 'along'],
    ['Opportunity', 'AccountId', 'along'],
    ['Invoice__c', 'Account__c'],
  ]),
  Contact: described({ AccountId: 'Account', ReportsToId: 'Contact', Second__c: 'Contact' }, [
    ['Contact', 'ReportsToId'],
    ['Contact', 'Second__c'],
    ['Case', 'ContactId'],
    ['OpportunityContactRole', 'ContactId', 'along'],
  ]),
  Case: described({ ContactId: 'Contact', AccountId: 'Account', ParentId: 'Case' }, [
    ['Case', 'ParentId'],
  ]),
  Task: described({ WhoId: ['Contact', 'Lead'], WhatId: ['Account', 'Opportunity'] }),
  OperationLog: {
    fields: [
      {
        name: 'RelatedId',
        type: 'reference',
        referenceTo: ['Account'],
        polymorphicForeignKey: true,
      },
    ],
  },
  Campaign: described({}, [
    ['Opportunity', 'CampaignId'],
    ['CampaignMember', 'CampaignId', 'along'],
  ]),
  Opportunity: described({ AccountId: 'Account', CampaignId: 'Campaign' }, [
    ['OpportunityLineItem', 'OpportunityId', 'along'],
    ['OpportunityContactRole', 'OpportunityId', 'along'],
  ]),
  OpportunityLineItem: described({ OpportunityId: 'Opportunity', Product2Id: 'Product2' }),
  Line__c: described({ InvoiceMaster__c: 'Invoice__c' }),
  Invoice__c: described({ BatchMaster__c: 'Batch__c', Account__c: 'Account' }, [
    ['Line__c', 'InvoiceMaster__c', 'along'],
  ]),
  Batch__c: described({}, [['Invoice__c', 'BatchMaster__c', 'along']]),
  School__c: described({}, [['Course__c', 'SchoolMaster__c', 'along']]),
  Course__c: described({ SchoolMaster__c: 'School__c' }, [
    ['Attendance__c', 'CourseMaster__c', 'along'],
  ]),
  Pupil__c: described({}, [['Attendance__c', 'PupilMaster__c', 'along']]),
};

/** What `records` of an object's delete, or write, dates anew among `toGo`, and the objects it described for it. */
async function dated(
  objectApiName: string,
  records: number,
  toGo: Record<string, number>,
  written?: WriteOver,
) {
  const describe_ = vi.fn(async (name: string) => ORG[name]);
  const left: RecordsToGo = new Map(Object.entries(toGo));
  const { through, naming, byDate } = await datedAnewBy(
    objectApiName,
    records,
    left,
    tiesOnce(describe_),
    written,
  );
  return {
    through: through.map(({ relation }) => relation),
    naming,
    byDate: [...byDate],
    asked: describe_.mock.calls.map(([name]) => name),
  };
}

describe('what a delete dates anew among the records still to go', () => {
  it('asks nothing of the org where nothing else is to go', async () => {
    expect(await dated('Contact', 3, { Contact: 3 })).toEqual({
      through: [],
      naming: undefined,
      byDate: [],
      asked: [],
    });
  });

  it('reads through its lookups the records it hangs from, those that go alone', async () => {
    expect(await dated('Case', 1, { Case: 1, Contact: 2, Account: 1 })).toMatchObject({
      through: ['Contact', 'Account'],
      naming: undefined,
      byDate: [],
    });
    expect(await dated('Case', 1, { Case: 1, Contact: 2 })).toMatchObject({ through: ['Contact'] });
  });

  it('goes up as far as the platform sums records: a line, its opportunity, the account of that', async () => {
    const left = { OpportunityLineItem: 1, Opportunity: 1, Account: 1, Product2: 1 };
    expect(await dated('OpportunityLineItem', 1, left)).toEqual({
      through: ['Opportunity', 'Product2', 'Opportunity.Account'],
      naming: undefined,
      byDate: [],
      // What sums a standard object is known without its describe.
      asked: ['OpportunityLineItem'],
    });
  });

  it('goes up the masters of custom objects, and past none of their lookups', async () => {
    expect(
      await dated('Line__c', 1, { Line__c: 1, Invoice__c: 1, Batch__c: 1, Account: 1 }),
    ).toMatchObject({ through: ['InvoiceMaster__r', 'InvoiceMaster__r.BatchMaster__r'] });
  });

  it('reads through no lookup to several objects: the org dates nothing for those', async () => {
    expect(await dated('Task', 1, { Task: 1, Contact: 1, Account: 1 })).toMatchObject({
      through: [],
      byDate: [],
    });
    // One its describe lists a single object of, as the operation log's.
    expect(await dated('OperationLog', 1, { OperationLog: 1, Account: 1 })).toMatchObject({
      through: [],
      byDate: [],
    });
  });

  it('reads the records of its own object that name one it deletes with them, by date past one lookup', async () => {
    expect(await dated('Case', 200, { Case: 450 })).toMatchObject({
      through: ['Parent'],
      naming: 'ParentId',
      byDate: [],
    });
    expect(await dated('Contact', 200, { Contact: 450 })).toMatchObject({
      naming: undefined,
      byDate: ['Contact'],
    });
    // None is left past the last call of them.
    expect(await dated('Case', 50, { Case: 50, Contact: 1 })).toMatchObject({ naming: undefined });
  });

  it('reads by date an object whose lookup it clears', async () => {
    expect(await dated('Contact', 1, { Contact: 1, Case: 3, Task: 2 })).toMatchObject({
      byDate: ['Case'],
    });
  });

  it('reads by date an object that sums, or is dated for, what goes along with it', async () => {
    // Its role goes with a contact, and dates the opportunity it is on.
    expect(await dated('Contact', 1, { Contact: 1, Opportunity: 1, Campaign: 1 })).toMatchObject({
      through: [],
      byDate: ['Opportunity'],
    });
    // A line of two masters goes with the one, and the other sums it.
    expect(await dated('Course__c', 1, { Course__c: 1, Pupil__c: 1, Account: 1 })).toMatchObject({
      byDate: ['Pupil__c'],
    });
    // Two levels down, through an object that goes too: the line's other master, never the one it goes with.
    expect(await dated('School__c', 1, { School__c: 1, Course__c: 1, Pupil__c: 1 })).toMatchObject({
      byDate: ['Pupil__c'],
    });
  });

  it('reads by date all that is still to go beside an object it cannot describe', async () => {
    expect(await dated('Unknown__c', 1, { Unknown__c: 2, Account: 1, Case: 1 })).toMatchObject({
      through: [],
      byDate: ['Account', 'Case', 'Unknown__c'],
    });
  });
});

describe('what a write that deletes nothing dates anew', () => {
  it('is what its records hang from, no lookup to one of them being cleared', async () => {
    const toGo = { Contact: 5, Account: 2, Case: 4, Opportunity: 1 };
    expect(await dated('Contact', 0, toGo, {})).toMatchObject({
      through: ['Account', 'ReportsTo', 'Second__r'],
      naming: undefined,
      byDate: [],
    });
  });

  it('is what is under an account given another owner, and under no other object', async () => {
    const toGo = { Contact: 5, Opportunity: 1, OpportunityLineItem: 3, Case: 4 };
    expect((await dated('Account', 0, toGo, {})).byDate).toEqual([]);
    expect((await dated('Account', 0, toGo, { owner: true })).byDate).toEqual([
      'Contact',
      'Opportunity',
    ]);
    expect((await dated('Opportunity', 0, toGo, { owner: true })).byDate).toEqual([]);
  });
});

describe('what an estimate prices of it', () => {
  it('is the objects read by date before a call of each pass, and before a job of it, among the passes after it', async () => {
    const passes = [
      { objectApiName: 'OpportunityLineItem', records: 3_000 },
      { objectApiName: 'Case', records: 0 },
      { objectApiName: 'Contact', records: 450 },
      { objectApiName: 'Opportunity', records: 10 },
      { objectApiName: 'Account', records: 10 },
    ];

    expect(await readByDateOf(passes, (name) => ORG[name], 200)).toEqual([
      // Read with its lines, but in a job too large: its opportunity and that one's account.
      { call: 0, job: 2 },
      { call: 0, job: 0 },
      // Two lookups of its own object, and the opportunity its roles are on.
      { call: 2, job: 3 },
      { call: 0, job: 1 },
      { call: 0, job: 0 },
    ]);
  });
});

describe('the describes a pass asks for', () => {
  it('are asked once each, and again after one that failed', async () => {
    const describe_ = vi.fn(async (name: string) => ORG[name]);
    describe_.mockRejectedValueOnce(new Error('the org did not answer'));
    const tiesOf = tiesOnce(describe_);
    expect(await tiesOf('Contact')).toBeUndefined();
    expect((await tiesOf('Contact'))?.lookups).toHaveLength(3);
    await tiesOf('Contact');
    expect(describe_).toHaveBeenCalledTimes(2);
    expect(await tiesOnce(undefined)('Contact')).toBeUndefined();
  });
});

describe('what is kept of what someone changed of the records still to go', () => {
  it('adds up what each pass has yet to delete, and forgets what none has', () => {
    const ahead = new ChangesAhead();
    let contacts = 3;
    ahead.deletes(() => new Map([['Contact', contacts]]));
    ahead.deletes(
      () =>
        new Map([
          ['Contact', 2],
          ['Account', 0],
        ]),
    );
    expect([...ahead.toGo()]).toEqual([['Contact', 5]]);
    contacts = 0;
    expect([...ahead.toGo()]).toEqual([['Contact', 2]]);
  });

  it('keeps each change of a record once, whoever made the next', () => {
    const ahead = new ChangesAhead();
    ahead.keep('001000000000001', { at: 1, by: COLLEAGUE });
    ahead.keep('001000000000001', { at: 1, by: COLLEAGUE });
    ahead.keep('001000000000001', { at: 2 });
    expect(ahead.of('001000000000001')).toEqual([{ at: 1, by: COLLEAGUE }, { at: 2 }]);
    expect(ahead.of('001000000000002')).toEqual([]);
  });

  it('says why what was changed in an object was not read', () => {
    const ahead = new ChangesAhead();
    ahead.couldNotRead('Account', 'QUERY_TIMEOUT: too long');
    expect(ahead.unreadOf('Account')).toBe('QUERY_TIMEOUT: too long');
    expect(ahead.unreadOf('Contact')).toBeUndefined();
  });
});

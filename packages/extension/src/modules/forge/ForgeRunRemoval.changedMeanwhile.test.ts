import { describe, expect, it, vi } from 'vitest';

import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { removeRunRecords, type RunRemovalOptions } from './ForgeRunRemoval.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A removal while someone works in the org: it read the dates of its records
 * once, before its first delete, and took what was changed after that read.
 */

const COLLEAGUE = '005000000000002AAA';
const PLATFORM = '005000000000009AAA';
const ACCOUNTS = ['001000000000001AAA', '001000000000002AAA', '001000000000003AAA'];
const CONTACTS = ['003000000000001AAA', '003000000000002AAA'];
const PLAN = [
  { objectApiName: 'Account', ids: ACCOUNTS },
  { objectApiName: 'Contact', ids: CONTACTS },
];

/** Three accounts, a contact under each of the first two, a run wrote ten minutes ago. */
function target(): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({
    Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
  });
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  const row = (Id: string) => ({ Id, LastModifiedById: MEMORY_ORG_USER });
  for (const id of ACCOUNTS) org.add('Account', row(id), at);
  CONTACTS.forEach((id, at_) => org.add('Contact', { ...row(id), AccountId: ACCOUNTS[at_] }, at));
  org.add('User', { Id: COLLEAGUE, UserType: 'Standard' }, at);
  org.add('User', { Id: PLATFORM, UserType: 'AutomatedProcess' }, at);
  return org;
}

const removed = (
  org: MemoryRemovalOrg,
  more: Partial<RunRemovalOptions> = {},
): ReturnType<typeof removeRunRecords> =>
  removeRunRecords(org, PLAN, {
    runStartedAt: new Date(Date.now() - 11 * 60_000),
    runEndedAt: new Date(Date.now() - 9 * 60_000),
    includeChanged: false,
    ...more,
  });

/** The read of the dates of the records of a delete. */
const DATES = /^SELECT Id, LastModifiedDate, LastModifiedById[\w., ]* FROM \w+ WHERE Id IN/;

const leftIn = (org: MemoryRemovalOrg): string[] =>
  ['Account', 'Contact'].flatMap((name) => org.all(name).map(({ Id }) => Id));

/** Do `work` as the first delete goes, once the dates of every record were read. */
function asTheFirstDeleteGoes(org: MemoryRemovalOrg, work: () => void): void {
  org.beforeDelete = () => {
    org.beforeDelete = undefined;
    work();
  };
}

describe('a removal while someone changes its records', () => {
  it('keeps a record changed before the first delete, with what it hangs from, and one changed before its own', async () => {
    const org = target();
    const told: unknown[] = [];
    asTheFirstDeleteGoes(org, () => org.edit('Account', ACCOUNTS[2], { Phone: '555' }, COLLEAGUE));
    const { objects, gone } = await removed(org, {
      beforeFirstWrite: async () =>
        org.edit('Contact', CONTACTS[0], { Title: 'By hand' }, COLLEAGUE),
      onKept: (objectApiName, id, { by }) => told.push([objectApiName, id, by]),
    });

    expect(leftIn(org)).toEqual([ACCOUNTS[0], ACCOUNTS[2], CONTACTS[0]]);
    expect(org.all('Contact')[0]['Title']).toBe('By hand');
    expect(objects).toMatchObject([
      { objectApiName: 'Contact', deleted: 1, keptChanged: 1, refused: 0 },
      {
        objectApiName: 'Account',
        deleted: 1,
        keptChanged: 1,
        keptDependents: 1,
        heldBy: ['Contact'],
        refused: 0,
      },
    ]);
    expect(gone).toEqual([CONTACTS[1], ACCOUNTS[1]]);
    expect(told).toEqual([
      ['Contact', CONTACTS[0], COLLEAGUE],
      ['Account', ACCOUNTS[2], COLLEAGUE],
    ]);
    expect(org.deletes).toEqual([
      { objectApiName: 'Contact', ids: [CONTACTS[1]] },
      { objectApiName: 'Account', ids: [ACCOUNTS[1]] },
    ]);
  });

  it('asks the org for nothing to delete when every record of a call stays', async () => {
    const org = target();
    const { objects } = await removed(org, {
      beforeFirstWrite: async () => {
        for (const id of CONTACTS) org.edit('Contact', id, { Title: 'By hand' }, COLLEAGUE);
        org.edit('Account', ACCOUNTS[2], { Phone: '555' }, COLLEAGUE);
      },
    });
    expect(org.deletes).toEqual([]);
    expect(objects).toMatchObject([{ keptChanged: 2 }, { keptChanged: 1, keptDependents: 2 }]);
  });

  it('keeps one its own user changed in another tab before it wrote', async () => {
    const org = target();
    const { objects } = await removed(org, {
      // As the reads of a large run take: the org dates to the second, and its first delete follows.
      beforeFirstWrite: async () =>
        org.touch('Account', ACCOUNTS[2], new Date(Date.now() - 5_000).toISOString()),
    });
    expect(leftIn(org)).toEqual([ACCOUNTS[2]]);
    expect(objects).toMatchObject([{ keptChanged: 0 }, { deleted: 2, keptChanged: 1 }]);
  });

  it.each([
    ['its own deletes', MEMORY_ORG_USER],
    ["the platform's automation", PLATFORM],
  ])('takes an account %s dated anew as its contacts went', async (_, by) => {
    const org = target();
    asTheFirstDeleteGoes(org, () => org.edit('Account', ACCOUNTS[0], { Contacts__c: 0 }, by));
    const { objects } = await removed(org);
    expect(leftIn(org)).toEqual([]);
    expect(objects).toMatchObject([{ deleted: 2 }, { deleted: 3, keptChanged: 0 }]);
  });

  it('takes what changed where that is asked, and reads nothing more for it', async () => {
    const org = target();
    const asked = vi.spyOn(org, 'query');
    const { objects } = await removed(org, {
      includeChanged: true,
      beforeFirstWrite: async () => {
        org.edit('Contact', CONTACTS[0], { Title: 'By hand' }, COLLEAGUE);
        asked.mockClear();
      },
    });
    expect(leftIn(org)).toEqual([]);
    expect(objects).toMatchObject([
      { deleted: 2, keptChanged: 0 },
      { deleted: 3, keptChanged: 0 },
    ]);
    expect(asked.mock.calls.filter(([soql]) => DATES.test(soql))).toEqual([]);
  });

  it('reads the records of each call once more, right before it goes', async () => {
    const org = target();
    const asked = vi.spyOn(org, 'query');
    await removed(org, { beforeFirstWrite: async () => void asked.mockClear() });
    expect(asked.mock.calls.flatMap(([soql]) => (DATES.test(soql) ? [soql] : []))).toEqual([
      'SELECT Id, LastModifiedDate, LastModifiedById, ' +
        'Account.Id, Account.LastModifiedDate, Account.LastModifiedById ' +
        `FROM Contact WHERE Id IN ('${CONTACTS.join("', '")}')`,
      `SELECT Id, LastModifiedDate, LastModifiedById FROM Account WHERE Id IN ('${ACCOUNTS.join("', '")}')`,
    ]);
  });

  it('deletes no record the org does not tell of, says why, and sends it once more', async () => {
    const org = target();
    const query = org.query.bind(org);
    let refusals = 1;
    org.query = async (soql, options) => {
      if (DATES.test(soql) && armed && refusals-- > 0) {
        throw new Error('SERVER_UNAVAILABLE: the org did not answer');
      }
      return query(soql, options);
    };
    let armed = false;
    const goes = async (): Promise<void> => void (armed = true);
    const { objects } = await removed(org, { beforeFirstWrite: goes });
    expect(leftIn(org)).toEqual([]);
    expect(objects).toMatchObject([{ deleted: 2, refused: 0 }, { deleted: 3 }]);

    const silent = target();
    const asks = silent.query.bind(silent);
    let writes = false;
    silent.query = async (soql, options) => {
      if (DATES.test(soql) && soql.includes('Contact') && writes)
        throw new Error('the org did not answer');
      return asks(soql, options);
    };
    const kept = await removed(silent, { beforeFirstWrite: async () => void (writes = true) });
    expect(silent.all('Contact')).toHaveLength(2);
    expect(kept.objects).toMatchObject([
      {
        deleted: 0,
        refused: 2,
        reasons: [
          expect.stringContaining('refused again'),
          expect.stringMatching(/^NOT_LOOKED_AT: Not deleted: .*the org did not answer$/),
        ],
      },
      { deleted: 1, keptDependents: 2 },
    ]);
  });
});

/*
 * The org dates anew what a deleted record hung from, signed by the user that
 * deleted it: a line its opportunity, an opportunity the account that sums it.
 * What a colleague had changed there before showed nowhere once its turn came.
 */

const OPPORTUNITIES = ['006000000000001AAA', '006000000000002AAA'];
const LINES = ['00k000000000001AAA', '00k000000000002AAA'];

/** An opportunity under each of the first two accounts, a line under each, each delete dating what is above. */
function summed(): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({
    Account: [{ childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true }],
    Opportunity: [{ childSObject: 'OpportunityLineItem', field: 'OpportunityId' }],
  });
  org.datesAbove.set('OpportunityLineItem', ['OpportunityId']);
  org.datesAbove.set('Opportunity', ['AccountId']);
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  const row = (Id: string) => ({ Id, LastModifiedById: MEMORY_ORG_USER });
  for (const id of ACCOUNTS) org.add('Account', row(id), at);
  OPPORTUNITIES.forEach((id, n) =>
    org.add('Opportunity', { ...row(id), AccountId: ACCOUNTS[n] }, at),
  );
  LINES.forEach((id, n) =>
    org.add('OpportunityLineItem', { ...row(id), OpportunityId: OPPORTUNITIES[n] }, at),
  );
  org.add('User', { Id: COLLEAGUE, UserType: 'Standard' }, at);
  org.add('User', { Id: PLATFORM, UserType: 'AutomatedProcess' }, at);
  return org;
}

describe('a removal whose own deletes date anew what someone changed', () => {
  const plan = [
    { objectApiName: 'Account', ids: ACCOUNTS },
    { objectApiName: 'Opportunity', ids: OPPORTUNITIES },
    { objectApiName: 'OpportunityLineItem', ids: LINES },
  ];
  const runs = (
    org: MemoryRemovalOrg,
    more: Partial<RunRemovalOptions> = {},
  ): ReturnType<typeof removeRunRecords> =>
    removeRunRecords(org, plan, {
      runStartedAt: new Date(Date.now() - 11 * 60_000),
      runEndedAt: new Date(Date.now() - 9 * 60_000),
      includeChanged: false,
      ...more,
    });

  it('keeps the opportunity a colleague changed before its line went, and takes the one its line dated', async () => {
    const org = summed();
    const told: unknown[] = [];
    const { objects } = await runs(org, {
      beforeFirstWrite: async () =>
        org.edit('Opportunity', OPPORTUNITIES[0], { Amount: 7 }, COLLEAGUE),
      onKept: (objectApiName, id, { by }) => told.push([objectApiName, id, by]),
    });
    expect(org.all('Opportunity').map(({ Id }) => Id)).toEqual([OPPORTUNITIES[0]]);
    expect(org.all('Account').map(({ Id }) => Id)).toEqual([ACCOUNTS[0]]);
    expect(objects).toMatchObject([
      { objectApiName: 'OpportunityLineItem', deleted: 2 },
      { objectApiName: 'Opportunity', deleted: 1, keptChanged: 1, refused: 0 },
      { objectApiName: 'Account', deleted: 2, keptChanged: 0, keptDependents: 1 },
    ]);
    expect(told).toEqual([['Opportunity', OPPORTUNITIES[0], COLLEAGUE]]);
  });

  it('keeps the account two levels up, its line gone before its opportunity', async () => {
    const org = summed();
    const { objects } = await runs(org, {
      beforeFirstWrite: async () => org.edit('Account', ACCOUNTS[1], { Phone: '555' }, COLLEAGUE),
    });
    expect(org.all('Opportunity')).toEqual([]);
    expect(org.all('Account').map(({ Id }) => Id)).toEqual([ACCOUNTS[1]]);
    expect(objects).toMatchObject([
      { deleted: 2 },
      { deleted: 2, keptChanged: 0 },
      { deleted: 2, keptChanged: 1 },
    ]);
  });

  it.each([
    ['nobody else', undefined],
    ["the platform's automation", PLATFORM],
  ])('takes them all where %s changed them meanwhile', async (_, by) => {
    const org = summed();
    const { objects } = await runs(org, {
      beforeFirstWrite: async () => {
        if (by) org.edit('Account', ACCOUNTS[1], { Total__c: 1 }, by);
      },
    });
    expect(objects).toMatchObject([
      { deleted: 2 },
      { deleted: 2, keptChanged: 0 },
      { deleted: 3, keptChanged: 0 },
    ]);
  });

  it('says of an opportunity changed before its line dated it, once stopped, that it is no doing of its own: the next removal keeps it', async () => {
    const org = summed();
    const stop = new AbortController();
    const line = { objectApiName: 'OpportunityLineItem', deleted: 2 };
    org.beforeDelete = () => stop.abort();
    const first = await runs(org, {
      signal: stop.signal,
      beforeFirstWrite: async () =>
        org.edit('Opportunity', OPPORTUNITIES[0], { Amount: 7 }, COLLEAGUE),
    });
    expect(first).toMatchObject({ cancelled: true, objects: [line, {}, {}] });
    expect(Object.keys(first.stamps).sort()).toEqual([...ACCOUNTS.slice(0, 2), OPPORTUNITIES[1]]);

    org.beforeDelete = undefined;
    const { objects } = await runs(org, {
      removalStamps: first.stamps,
      ...(first.span ? { removalSpans: [first.span] } : {}),
    });
    expect(org.all('Opportunity').map(({ Id }) => Id)).toEqual([OPPORTUNITIES[0]]);
    expect(objects).toMatchObject([{ alreadyGone: 2 }, { deleted: 1, keptChanged: 1 }, {}]);
  });

  it('says the same of the records of another part of the run', async () => {
    const org = summed();
    const span = {
      runStartedAt: new Date(Date.now() - 11 * 60_000),
      runEndedAt: new Date(Date.now() - 9 * 60_000),
    };
    const { otherPartStamps } = await removeRunRecords(org, plan.slice(2), {
      ...span,
      includeChanged: false,
      otherParts: [{ plan: plan.slice(0, 2), span }],
      beforeFirstWrite: async () =>
        org.edit('Opportunity', OPPORTUNITIES[0], { Amount: 7 }, COLLEAGUE),
    });
    expect(otherPartStamps?.map((stamps) => Object.keys(stamps).sort())).toEqual([
      [...ACCOUNTS.slice(0, 2), OPPORTUNITIES[1]],
    ]);
  });

  it('asks the org nothing more for it', async () => {
    const org = summed();
    const asked = vi.spyOn(org, 'query');
    const describes = vi.spyOn(org, 'describe');
    await runs(org, {
      beforeFirstWrite: async () => {
        asked.mockClear();
        describes.mockClear();
      },
    });
    const dates = asked.mock.calls.filter(([soql]) => soql.startsWith('SELECT Id, LastModifiedD'));
    expect(dates.map(([soql]) => soql.replace(/^SELECT (.*) WHERE .*$/, '$1'))).toEqual([
      'Id, LastModifiedDate, LastModifiedById, ' +
        'Opportunity.Id, Opportunity.LastModifiedDate, Opportunity.LastModifiedById, ' +
        'Opportunity.Account.Id, Opportunity.Account.LastModifiedDate, ' +
        'Opportunity.Account.LastModifiedById FROM OpportunityLineItem',
      'Id, LastModifiedDate, LastModifiedById, ' +
        'Account.Id, Account.LastModifiedDate, Account.LastModifiedById FROM Opportunity',
      'Id, LastModifiedDate, LastModifiedById FROM Account',
    ]);
    expect(describes).not.toHaveBeenCalled();
  });
});

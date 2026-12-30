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
const DATES = /^SELECT Id, LastModifiedDate, LastModifiedById FROM \w+ WHERE Id IN/;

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
      `SELECT Id, LastModifiedDate, LastModifiedById FROM Contact WHERE Id IN ('${CONTACTS.join("', '")}')`,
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

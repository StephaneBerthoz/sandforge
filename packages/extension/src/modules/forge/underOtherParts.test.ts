import { describe, expect, it } from 'vitest';
import {
  notCountedUnderOthers,
  parentsAmong,
  takenUnderOthers,
  underOtherPartsRead,
} from './underOtherParts';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const key = (one: string): string => one.slice(0, 15);
const [DRAFT, ACTIVATED] = [id('801', 1), id('801', 2)];
const [ITEM, LOCKED, TASK] = [id('802', 1), id('802', 2), id('a00', 1)];

/** An org with an order in Draft and one activated, each with an item, and a note under the second. */
function org({ statuses = true } = {}) {
  const rows: Record<string, Array<{ Id: string; under: string }>> = {
    OrderItem: [
      { Id: ITEM, under: DRAFT },
      { Id: LOCKED, under: ACTIVATED },
    ],
    Note__c: [{ Id: TASK, under: ACTIVATED }],
  };
  return {
    describe: async (name: string) => ({
      name,
      label: name,
      fields: [],
      childRelationships:
        name === 'Order'
          ? [
              { childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true },
              { childSObject: 'Note__c', field: 'Order__c', restrictedDelete: true },
              { childSObject: 'Case', field: 'Order__c' },
            ]
          : [],
    }),
    query: async (soql: string) => {
      const object = / FROM (\w+)/.exec(soql)?.[1] ?? '';
      let records: Array<Record<string, unknown>> = [];
      if (object === 'OrderStatus') {
        if (!statuses) throw new Error('INVALID_TYPE');
        records = ['Draft', 'Activated'].map((name) => ({ ApiName: name, StatusCode: name }));
      } else if (object === 'Order') {
        records = [
          { Id: DRAFT, Status: 'Draft' },
          { Id: ACTIVATED, Status: 'Activated' },
        ].filter((row) => soql.includes(row.Id));
      } else {
        records = (rows[object] ?? [])
          .filter(({ under }) => soql.includes(under))
          .map(({ Id }) => ({ Id }));
      }
      return { totalSize: records.length, records };
    },
  };
}

const keys = new Set([ITEM, LOCKED, TASK].map(key));
const run = {
  has: (one: string) => keys.has(one),
  objects: ['OrderItem', 'Note__c'].map((objectApiName) => ({ objectApiName })),
};

describe('what goes from under the records of a run’s other parts', () => {
  it('is looked for under the objects a row of the part hangs from by a delete, no other', async () => {
    const parents = await parentsAmong(
      org(),
      ['Order', 'Account', 'Order'],
      new Set(['OrderItem', 'Case']),
    );

    expect([...parents.objects]).toEqual([['Order', new Set(['OrderItem'])]]);
    expect(parents.changed.size + parents.unread.size).toBe(0);
  });

  it('leaves out what an activated order locks, and counts the rest by object with what it hangs from', async () => {
    const under = await underOtherPartsRead(
      org(),
      { changed: new Map([['Order', [DRAFT, ACTIVATED]]]) },
      run,
      () => false,
    );

    expect(takenUnderOthers(under, () => true)).toEqual(
      new Map([
        ['OrderItem', { count: 1, objects: ['Order'] }],
        ['Note__c', { count: 1, objects: ['Order'] }],
      ]),
    );
    expect(takenUnderOthers(under, (one) => one === key(TASK))).toEqual(
      new Map([['Note__c', { count: 1, objects: ['Order'] }]]),
    );
  });

  it('counts every row when the org does not say its statuses', async () => {
    const under = await underOtherPartsRead(
      org({ statuses: false }),
      { changed: new Map([['Order', [DRAFT, ACTIVATED]]]) },
      run,
      () => false,
    );

    expect(takenUnderOthers(under, () => true).get('OrderItem')?.count).toBe(2);
  });

  it('counts once a row that hangs from two of them, and names both', () => {
    const under = new Map([
      ['Order', new Map([[key(ITEM), 'OrderItem']])],
      ['Asset', new Map([[key(ITEM), 'OrderItem']])],
    ]);

    expect(takenUnderOthers(under, () => true)).toEqual(
      new Map([['OrderItem', { count: 1, objects: ['Asset', 'Order'] }]]),
    );
  });

  it('says, of the rows under those it could not read, that they are not counted', () => {
    const objects = new Map([['Order', new Set(['OrderItem'])]]);

    expect(notCountedUnderOthers({ objects, unread: new Set() }).size).toBe(0);
    expect(
      notCountedUnderOthers({ objects, unread: new Set(['Order']) }).get('OrderItem')?.[0],
    ).toContain('from under Order records of another part of the run');
  });
});

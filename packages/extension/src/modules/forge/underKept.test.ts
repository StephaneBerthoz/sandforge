import { describe, expect, it, vi } from 'vitest';
import { takenUnder, underKeptRead } from './underKept';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ORDERS = [1, 2].map((n) => id('801', n));

const RELATIONSHIPS = [
  { childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true },
  { childSObject: 'Invoice__c', field: 'Order__c', restrictedDelete: true },
  { childSObject: 'Note__c', field: 'Order__c', cascadeDelete: false },
  { childSObject: 'Order', field: 'OriginalOrderId', cascadeDelete: false },
  { childSObject: 'OrderHistory', field: 'OrderId', cascadeDelete: true },
];

/** An org that holds `children`, by object, each under the order it names. */
function org(children: Record<string, ReadonlyArray<{ Id: string; under: string }>>) {
  const queries: string[] = [];
  return {
    queries,
    describe: vi.fn(async (name: string) => {
      if (name === 'Refused__c') throw new Error('INVALID_TYPE');
      return { name, label: name, fields: [], childRelationships: RELATIONSHIPS };
    }),
    query: async (soql: string) => {
      queries.push(soql);
      const [, object = '', , list = '', after = ''] =
        /^SELECT Id FROM (\w+) WHERE (\w+) IN \((.*?)\)(?: AND Id > '(\w+)')? ORDER BY Id LIMIT 2000$/.exec(
          soql,
        ) ?? [];
      if (object === 'Invoice__c') throw new Error('INVALID_FIELD');
      const records = (children[object] ?? [])
        .filter(({ Id, under }) => list.includes(under) && Id > after)
        .slice(0, 2_000)
        .map(({ Id }) => ({ Id }));
      return { totalSize: records.length, records };
    },
  };
}

/** The run's records: `ids`, of the objects it wrote. */
const run = (ids: readonly string[]) => {
  const keys = new Set(ids.map((one) => one.slice(0, 15)));
  return {
    has: (key: string) => keys.has(key),
    objects: ['OrderItem', 'Note__c', 'Invoice__c', 'Order'].map((objectApiName) => ({
      objectApiName,
    })),
  };
};
const going = () => false;

describe('what a removal takes from under the records it keeps', () => {
  it('is the run’s own records that hang from them, never what someone else added', async () => {
    const [own, other] = [id('802', 1), id('802', 2)];
    const target = org({
      OrderItem: [own, other].map((Id) => ({ Id, under: ORDERS[0] })),
      Note__c: [{ Id: id('a01', 1), under: ORDERS[0] }],
    });

    const under = await underKeptRead(
      target,
      new Map([['Order', ORDERS]]),
      run([own, id('a01', 1)]),
      going,
    );

    // A plain lookup is no tie: what names the order by one is not under it.
    expect(under).toEqual(new Map([['Order', new Map([[own.slice(0, 15), 'OrderItem']])]]));
    expect(target.queries.some((soql) => /FROM (Note__c|OrderHistory|Order) /.test(soql))).toBe(
      false,
    );
  });

  it('is read to the last of them, past the rows one read takes', async () => {
    const items = Array.from({ length: 4_100 }, (_, n) => id('802', n + 1));
    const target = org({ OrderItem: items.map((Id) => ({ Id, under: ORDERS[1] })) });

    const under = await underKeptRead(target, new Map([['Order', ORDERS]]), run(items), going);

    expect(takenUnder(under.get('Order'), () => true)).toEqual({
      count: 4_100,
      objects: ['OrderItem'],
    });
  });

  it('asks nothing for an object it keeps none of, nor once the removal is stopped', async () => {
    const target = org({});
    await underKeptRead(target, new Map([['Order', []]]), run([]), going);
    await underKeptRead(target, new Map([['Order', ORDERS]]), run([]), () => true);

    expect(target.describe).not.toHaveBeenCalled();
    expect(target.queries).toEqual([]);
  });

  it('passes over an object the org does not describe', async () => {
    const kept = new Map([['Refused__c', [id('a02', 1)]]]);
    expect(await underKeptRead(org({}), kept, run([]), going)).toEqual(new Map());
  });

  it('counts those that go, with their objects, and says nothing of none', () => {
    const under = new Map([
      ['802000000000001', 'OrderItem'],
      ['00T000000000001', 'Task'],
      ['802000000000002', 'OrderItem'],
    ]);

    expect(takenUnder(under, (key) => key !== '802000000000002')).toEqual({
      count: 2,
      objects: ['OrderItem', 'Task'],
    });
    expect(takenUnder(under, () => false)).toBeUndefined();
    expect(takenUnder(undefined, () => true)).toBeUndefined();
  });
});

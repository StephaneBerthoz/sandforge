import { describe, expect, it, vi } from 'vitest';

import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  keptTargetOrg,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import {
  ForgeExecutor,
  type ExecuteOptions,
  type ExecutionSummary,
  type ForgeWriteBoundary,
} from './ForgeExecutor.js';
import { forgeRequestPartsOf, writePlanOf } from './ForgeRunGate.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone read page by page, whose gate holds no row: retried for one case
 * refused, or taken up part way, it said the rows left to write and none of
 * what it asks of those written before. A clone of 3,000 contacts said two
 * requests and sent forty-seven.
 */

const RUN_USER = '005000000000001AAA';
const id = (prefix: string, at: number): string => `${prefix}${String(at).padStart(12, '0')}AAA`;
const PREFIXES: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  AccountContactRelation: '07k',
  Order: '801',
  OrderItem: '802',
  Case: '500',
};
const many = <T>(count: number, one: (at: number) => T): T[] =>
  Array.from({ length: count }, (_, at) => one(at + 1));

interface Holds {
  contacts?: number;
  accounts?: number;
  orders?: number;
  cases?: number;
  chain?: boolean;
  lastCase?: boolean;
}

function orgs({
  contacts = 0,
  orders = 0,
  cases = 1,
  accounts = 2,
  chain = false,
  lastCase = false,
}: Holds) {
  const org = keptTargetOrg(
    {
      Account: [idField, textField('Name'), lookupField('ParentId', 'Account')],
      Contact: [
        idField,
        textField('LastName'),
        lookupField('AccountId', 'Account'),
        lookupField('ReportsToId', 'Contact'),
        lookupField('First_Account__c', 'Account', { updateable: false }),
        lookupField('Last_Case__c', 'Case'),
      ],
      AccountContactRelation: [
        idField,
        lookupField('AccountId', 'Account', { nillable: false }),
        lookupField('ContactId', 'Contact', { nillable: false }),
        textField('Roles'),
        textField('IsDirect', { type: 'boolean', createable: false, updateable: false }),
      ],
      Order: [
        idField,
        textField('Name'),
        lookupField('AccountId', 'Account'),
        textField('Status', { nillable: false }),
      ],
      OrderItem: [
        idField,
        lookupField('OrderId', 'Order', { nillable: false, updateable: false }),
        textField('Quantity', { type: 'double' }),
      ],
      Case: [idField, textField('Subject'), lookupField('AccountId', 'Account')],
    },
    {
      Account: many(accounts, (at) => ({ Id: id('001', at), Name: `Account ${String(at)}` })),
      Contact: many(contacts, (at) => ({
        Id: id('003', at),
        LastName: `Contact ${String(at)}`,
        AccountId: id('001', (at % accounts) + 1),
        First_Account__c: id('001', (at % accounts) + 1),
        ...(lastCase ? { Last_Case__c: id('500', 1) } : {}),
        ...(chain && at > 1 ? { ReportsToId: id('003', at - 1) } : {}),
      })),
      AccountContactRelation: many(contacts, (at) => ({
        Id: id('07k', at),
        AccountId: id('001', (at % accounts) + 1),
        ContactId: id('003', at),
        Roles: 'Decision Maker',
        IsDirect: true,
      })),
      Order: many(orders, (at) => ({
        Id: id('801', at),
        Name: `Order ${String(at)}`,
        AccountId: id('001', 1),
        Status: 'Activated',
      })),
      OrderItem: many(orders * 2, (at) => ({
        Id: id('802', at),
        OrderId: id('801', Math.ceil(at / 2)),
        Quantity: at % 2 === 0 ? 2 : 1,
      })),
      Case: many(cases, (at) => ({
        Id: id('500', at),
        Subject: `Case ${String(at)}`,
        AccountId: id('001', 1),
      })),
    },
  );
  /** What the target holds of each relation it made, by its contact. */
  const relations = new Map<string, Record<string, unknown>>();
  const direct = (soql: string): Record<string, unknown>[] =>
    org
      .rowsOf('Contact')
      .filter((row) => row['AccountId'] && soql.includes(String(row['Id'])))
      .map((row) => {
        const key = String(row['Id']);
        const held = relations.get(key) ?? {
          Id: `07kTGT${key.slice(6, 15)}AAA`,
          AccountId: row['AccountId'],
          ContactId: key,
          IsDirect: true,
        };
        relations.set(key, held);
        return { ...held };
      });
  const deps = {
    ...org.deps,
    countRecords: async (on: string, soql: string): Promise<number> =>
      (await org.deps.queryRecords(on, soql.replace('COUNT()', 'Id'))).length,
    describeObject: async (_on: string, objectApiName: string) => ({
      keyPrefix: PREFIXES[objectApiName],
      recordTypes: [],
    }),
    queryRecords: async (on: string, soql: string): Promise<Record<string, unknown>[]> => {
      const rows =
        on === 'tgt' && soql.includes('FROM AccountContactRelation WHERE')
          ? direct(soql)
          : await org.deps.queryRecords(on, soql);
      return rows.map((row) => ({
        ...row,
        ...(on === 'tgt' && soql.includes('LastModifiedById')
          ? { LastModifiedDate: '2026-12-22T10:00:00.000+0000', LastModifiedById: RUN_USER }
          : {}),
      }));
    },
    queryPages: async function* (on: string, soql: string) {
      yield await org.deps.queryRecords(on, soql);
    },
    updateRecords: async (on: string, objectApiName: string, rows: Record<string, unknown>[]) => {
      if (objectApiName !== 'AccountContactRelation') {
        return org.deps.updateRecords(on, objectApiName, rows);
      }
      return rows.map((row) => {
        for (const held of relations.values())
          if (held['Id'] === row['Id']) Object.assign(held, row);
        return { id: String(row['Id']), success: true, errors: [] };
      });
    },
    runningUser: async () => RUN_USER,
    orgTime: async () => new Date().toISOString(),
  };
  return { deps, org };
}

const OBJECTS = ['Account', 'Contact', 'AccountContactRelation', 'Order', 'OrderItem', 'Case'];
const EDGES = [
  ['Account', 'Contact'],
  ['Account', 'AccountContactRelation'],
  ['Contact', 'AccountContactRelation'],
  ['Account', 'Order'],
  ['Order', 'OrderItem'],
  ['Account', 'Case'],
];

async function clone(
  { deps }: ReturnType<typeof orgs>,
  options: Partial<ExecuteOptions>,
  onSent?: (call: string, executor: ForgeExecutor) => void,
) {
  const sent: string[] = [];
  let past = false;
  const executor: ForgeExecutor = new ForgeExecutor(
    new Proxy(deps, {
      get: (target, name, receiver) => {
        const value: unknown = Reflect.get(target, name, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]): unknown => {
          if (past && args[0] === 'tgt' && !String(name).startsWith('describe')) {
            const what = String(args[1] ?? '');
            const call = `${String(name)} ${/ FROM (\w+)/.exec(what)?.[1] ?? what}`;
            sent.push(call);
            onSent?.(call, executor);
          }
          return Reflect.apply(value, target, args) as unknown;
        };
      },
    }) as never,
  );
  let boundary: ForgeWriteBoundary | undefined;
  const run = executor.execute(
    graphOf(
      OBJECTS.map((name, at) => graphNode(name, at)),
      EDGES.map(([parent, child]) => graphEdge(parent, child)),
    ),
    'src',
    'tgt',
    () => undefined,
    {
      beforeWrite: async (told) => {
        boundary = told;
        past = true;
      },
      ...options,
    },
  );
  const summary = await run.catch((err: unknown) => {
    if (!onSent) throw err;
    return undefined;
  });
  const { objects, readBack, writeReads } = boundary!;
  const priced = forgeRequestPartsOf({
    plan: writePlanOf(objects),
    updatedAfterInsert: ['Account', 'Contact', 'Order'],
    readBack,
    writeReads,
  });
  return { summary, sent, objects, priced: priced.run + (priced.readBack ?? 0) };
}

/** What a retry is told of the run it retries. */
const retriedOf = (
  summary: ExecutionSummary | undefined,
  lookupsFilledIn: boolean,
): Partial<ExecuteOptions> => ({
  writtenBefore: summary!.remapTable,
  retried: {
    lookupsFilledIn,
    created: OBJECTS.map((objectApiName) => ({
      objectApiName,
      ids: Object.values(summary!.remapTable).filter((target) =>
        target.startsWith(PREFIXES[objectApiName]!),
      ),
    })),
  },
});

type Refuses = (objectApiName: string, row: Record<string, unknown>) => boolean;
const aCase: Refuses = (objectApiName) => objectApiName === 'Case';
const anAccount: Refuses = (_, row) => row['Name'] === 'Account 1';
const aContact: Refuses = (_, row) => row['LastName'] === 'Contact 7';
const halfTheItems: Refuses = (objectApiName, row) =>
  objectApiName === 'OrderItem' && row['Quantity'] === 2;

/** A clone some rows of were refused, then its retry over the same orgs, page by page unless `options` say otherwise. */
async function retried(
  holds: Holds,
  refuses: Refuses,
  lookupsFilledIn: boolean,
  options: () => Partial<ExecuteOptions>,
) {
  const both = orgs(holds);
  both.org.rules.insert = (objectApiName, row) =>
    refuses(objectApiName, row) ? 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not now' : undefined;
  const first = await clone(both, options());
  both.org.rules.insert = undefined;
  return {
    ...(await clone(both, { ...options(), ...retriedOf(first.summary, lookupsFilledIn) })),
    org: both.org,
  };
}
const pages = (pageSize?: number) => (): Partial<ExecuteOptions> => ({
  stream: {
    store: ForgeRunStore.open(memoryRunFile()),
    ...(pageSize === undefined ? {} : { pageSize }),
  },
});

describe('the price of a clone read page by page, retried', () => {
  it.each<[string, Holds, Refuses, string]>([
    ['one case', { contacts: 450 }, aCase, 'queryRecords AccountContactRelation'],
    ['an account', { contacts: 450, lastCase: true }, anAccount, 'updateRecords Contact'],
    ['a contact', { contacts: 450, chain: true }, aContact, 'updateRecords Contact'],
    ['half the items of its orders', { orders: 450 }, halfTheItems, 'updateRecords Order'],
  ])('holds what it asks of the rows written before, for %s refused', async (...args) => {
    const [, holds, refuses, sends] = args;
    for (const lookupsFilledIn of [true, false]) {
      for (const pageSize of [200, 150, undefined]) {
        const { sent, priced } = await retried(holds, refuses, lookupsFilledIn, pages(pageSize));

        expect(sent).toContain(sends);
        expect(
          sent.length,
          `${String(lookupsFilledIn)}, ${String(pageSize)} a page`,
        ).toBeLessThanOrEqual(priced);
      }
    }
  });

  it('holds them with nothing of an object left to write but relations the platform makes', async () => {
    const { sent, priced } = await retried(
      { contacts: 450 },
      (objectApiName) => objectApiName === 'AccountContactRelation',
      false,
      pages(200),
    );
    expect(sent.length).toBeLessThanOrEqual(priced);
  });
});

describe('the price of a retry stopped, then taken up', () => {
  it.each<[string, Holds, Refuses, string, number]>([
    [
      'contacts',
      { contacts: 450, chain: true, lastCase: true },
      anAccount,
      'updateRecords Contact',
      2,
    ],
    ['orders', { orders: 450 }, halfTheItems, 'updateRecords Order', 2],
  ])('holds what is left of its %s', async (...args) => {
    const [, holds, refuses, stopAt, nth] = args;
    const both = orgs(holds);
    both.org.rules.insert = (objectApiName, row) =>
      refuses(objectApiName, row) ? 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not now' : undefined;
    const first = await clone(both, pages(200)());
    both.org.rules.insert = undefined;
    const journal = memoryRunFile();
    const part = (): Partial<ExecuteOptions> => ({
      stream: { store: ForgeRunStore.open(journal), pageSize: 200 },
    });
    const { retried: left, writtenBefore } = retriedOf(first.summary, false);
    let seen = 0;
    await clone(both, { ...part(), writtenBefore, retried: left }, (call, executor) => {
      if (call === stopAt && ++seen === nth) executor.abort();
    });

    // With what the line of its runs left, and from its journal alone.
    for (const options of [part, () => ({ ...part(), retried: left })].reverse()) {
      const { sent, priced } = await clone(both, options());
      expect(sent.length).toBeLessThanOrEqual(priced);
    }
  });

  it.each<[string, Holds, Refuses, string, number]>([
    ['at its accounts', { contacts: 450 }, anAccount, 'insertRecords Account', 1],
    ['at its contacts', { contacts: 450 }, aContact, 'insertRecords Contact', 1],
    ['part way through its orders', { orders: 450 }, halfTheItems, 'insertRecords OrderItem', 1],
  ])('says to write the rows left alone, stopped %s', async (...args) => {
    const [, holds, refuses, stopAt, nth] = args;
    const both = orgs(holds);
    both.org.rules.insert = (objectApiName, row) =>
      refuses(objectApiName, row) ? 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not now' : undefined;
    const first = await clone(both, pages(200)());
    both.org.rules.insert = undefined;
    const journal = memoryRunFile();
    const part = (): Partial<ExecuteOptions> => ({
      stream: { store: ForgeRunStore.open(journal), pageSize: 200 },
    });
    let seen = 0;
    await clone(both, { ...part(), ...retriedOf(first.summary, true) }, (call, executor) => {
      if (call === stopAt && ++seen === nth) executor.abort();
    });
    const written = ['Account', 'Contact', 'Order', 'OrderItem', 'Case'];
    const held = () => written.map((name) => both.org.rowsOf(name).length);
    const before = held();

    const { objects } = await clone(both, part());

    const after = held();
    expect(
      written.map((name) => objects.find((of) => of.objectApiName === name)?.counted?.rows),
    ).toEqual(written.map((_, at) => after[at]! - before[at]!));
  });
});

describe('the price of a clone read whole, retried', () => {
  it('holds a lookup only an insert sets, looked at once the run wrote all it writes', async () => {
    const { sent, priced } = await retried(
      { contacts: 450, lastCase: true },
      (objectApiName, row) => aCase(objectApiName, row) || anAccount(objectApiName, row),
      true,
      () => ({}),
    );
    // Of its three calls of contacts: their account once it is in, their case
    // once it is, and at the end the account they had to go in with, twice.
    const looks = sent.filter((call) => call === 'queryRecords Contact').length;
    expect(looks).toBeLessThanOrEqual(3 * 4 + 2);
    expect(sent.length).toBeLessThanOrEqual(priced);
  });
});

describe('the price of a clone read page by page, taken up', () => {
  const contacts: Holds = { contacts: 650, chain: true, lastCase: true };

  it.each<[string, Holds, string, number]>([
    ['its contacts', contacts, 'insertRecords Contact', 2],
    ['the relations it goes over', contacts, 'updateRecords AccountContactRelation', 2],
    ['the items of its orders', { orders: 450 }, 'insertRecords OrderItem', 2],
    ['the lookups filled in last', contacts, 'updateRecords Contact', 2],
  ])('holds what is left, stopped at %s and once more', async (...args) => {
    const [, holds, stopAt, nth] = args;
    for (const pageSize of [200, 150, undefined]) {
      const both = orgs(holds);
      const journal = memoryRunFile();
      const part = (): Partial<ExecuteOptions> => ({
        stream: {
          store: ForgeRunStore.open(journal),
          ...(pageSize === undefined ? {} : { pageSize }),
        },
      });
      const stopped = (after: number) => {
        let seen = 0;
        return (call: string, executor: ForgeExecutor): void => {
          if (call === stopAt && ++seen === after) executor.abort();
        };
      };
      await clone(both, part(), stopped(nth));
      const again = await clone(both, part(), stopped(1));
      expect(again.sent.length, `${String(pageSize)} a page, stopped`).toBeLessThanOrEqual(
        again.priced,
      );

      const { summary, sent, priced } = await clone(both, part());

      expect(summary?.failedCount).toBe(0);
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.length, `${String(pageSize)} a page`).toBeLessThanOrEqual(priced);
    }
  });
});

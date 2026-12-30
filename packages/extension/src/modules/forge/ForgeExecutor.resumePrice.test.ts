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
import { DATED_ORG } from '../../test/datedAccount.js';
import { ForgeExecutor, type ExecuteOptions, type ForgeWriteBoundary } from './ForgeExecutor.js';
import { forgeRequestPartsOf, writePlanOf } from './ForgeRunGate.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { datesIn, READS_AT_MOST, type MovedDates } from './movedDates.js';
import { noteStorageWritten } from './storageWritten.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone stopped after its first file, then taken up with no row left to
 * write: its gate said 94 requests and the run sent 114, for what the first
 * part left to finish — its files, its orders still drafts — was priced
 * without the reads of the dates around each write, the statuses not at all.
 */

const RUN_USER = '005000000000001AAA';
const id = (prefix: string, at: number): string => `${prefix}${String(at).padStart(12, '0')}AAA`;
const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);

const BOOK = { source: id('01s', 1), target: id('01s', 2) };
const PRICE = id('01u', 1);

/** Which records the source holds, besides an account and its contact. */
interface Holds {
  files: number;
  orders?: number;
}

/**
 * An account and its contact, each naming the other, the relation of the two,
 * activated orders of a product at its standard price, and files on the
 * account.
 */
function orgs({ files, orders = 2 }: Holds) {
  const org = keptTargetOrg(
    {
      Account: [
        idField,
        textField('Name'),
        lookupField('ParentId', 'Account'),
        // Written before the contact it names: a second pass fills it in.
        lookupField('Main_Contact__c', 'Contact'),
      ],
      Contact: [idField, textField('LastName'), lookupField('AccountId', 'Account')],
      AccountContactRelation: [
        idField,
        lookupField('AccountId', 'Account', { nillable: false }),
        lookupField('ContactId', 'Contact', { nillable: false }),
        textField('IsDirect', { type: 'boolean', createable: false, updateable: false }),
      ],
      Pricebook2: [idField, textField('Name'), textField('IsStandard', { createable: false })],
      Product2: [idField, textField('Name')],
      PricebookEntry: [
        idField,
        lookupField('Pricebook2Id', 'Pricebook2', { nillable: false, updateable: false }),
        lookupField('Product2Id', 'Product2', { nillable: false, updateable: false }),
        textField('UnitPrice', { type: 'currency' }),
      ],
      Order: [
        idField,
        textField('Name'),
        lookupField('AccountId', 'Account'),
        lookupField('BillToContactId', 'Contact'),
        lookupField('Pricebook2Id', 'Pricebook2'),
        textField('Status', { nillable: false }),
      ],
      OrderItem: [
        idField,
        lookupField('OrderId', 'Order', { nillable: false, updateable: false }),
        lookupField('PricebookEntryId', 'PricebookEntry', { nillable: false, updateable: false }),
        textField('Quantity', { type: 'double' }),
      ],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme', Main_Contact__c: CONTACT }],
      Contact: [{ Id: CONTACT, LastName: 'First', AccountId: ACCOUNT }],
      AccountContactRelation: [
        { Id: id('07k', 1), AccountId: ACCOUNT, ContactId: CONTACT, IsDirect: true },
      ],
      Pricebook2: [{ Id: BOOK.source, Name: 'Standard Price Book', IsStandard: true }],
      Product2: [{ Id: id('01t', 1), Name: 'Chair' }],
      PricebookEntry: [
        { Id: PRICE, Pricebook2Id: BOOK.source, Product2Id: id('01t', 1), UnitPrice: 10 },
      ],
      Order: Array.from({ length: orders }, (_, at) => ({
        Id: id('801', at + 1),
        Name: `Order ${String(at + 1)}`,
        AccountId: ACCOUNT,
        BillToContactId: CONTACT,
        Pricebook2Id: BOOK.source,
        Status: 'Activated',
      })),
      OrderItem: Array.from({ length: orders }, (_, at) => ({
        Id: id('802', at + 1),
        OrderId: id('801', at + 1),
        PricebookEntryId: PRICE,
        Quantity: 1,
      })),
      ContentDocumentLink: Array.from({ length: files }, (_, at) => ({
        ContentDocumentId: id('069', at + 1),
        LinkedEntityId: ACCOUNT,
        ShareType: 'V',
        Visibility: 'AllUsers',
      })),
      ContentVersion: Array.from({ length: files }, (_, at) => ({
        Id: id('068', at + 1),
        ContentDocumentId: id('069', at + 1),
        IsLatest: true,
        Title: `File ${String(at + 1)}`,
        PathOnClient: `file-${String(at + 1)}.txt`,
        ContentSize: '4',
        ContentLocation: 'S',
        SharingPrivacy: 'N',
      })),
    },
  );
  /** The relation the platform makes of a contact and its account, as it takes the contact. */
  const direct = (soql: string): Record<string, unknown>[] =>
    org
      .rowsOf('Contact')
      .filter((row) => soql.includes(String(row['Id'])))
      .map((row, at) => ({
        Id: id('07k', 100 + at),
        AccountId: row['AccountId'],
        ContactId: row['Id'],
        IsDirect: true,
      }));
  let written = 0;
  /** Run once the target took a file. */
  const hooks: { onFile?: () => void } = {};
  const deps = {
    ...org.deps,
    queryRecords: async (on: string, soql: string): Promise<Record<string, unknown>[]> => {
      const version = /FROM ContentVersion WHERE Id = '068TGT(\w{9})AAA'/.exec(soql)?.[1];
      if (on === 'tgt' && version) return [{ ContentDocumentId: `069TGT${version}AAA` }];
      if (on === 'tgt' && soql.includes('FROM ContentDocumentLink WHERE ContentDocumentId =')) {
        return [{ Id: id('06A', 1), ShareType: 'V', Visibility: 'AllUsers' }];
      }
      if (on === 'tgt' && soql.includes('IsStandard = true')) return [{ Id: BOOK.target }];
      const rows =
        on === 'tgt' && soql.includes('FROM AccountContactRelation WHERE IsDirect = true')
          ? direct(soql)
          : await org.deps.queryRecords(on, soql);
      return rows.map((row) => ({
        ...row,
        ...('ContentSize' in row ? { ContentSize: Number(row['ContentSize']) } : {}),
        ...(on === 'tgt' && soql.includes('LastModifiedById')
          ? { LastModifiedDate: '2026-12-22T10:00:00.000+0000', LastModifiedById: RUN_USER }
          : {}),
      }));
    },
    runningUser: async () => RUN_USER,
    orgTime: async () => new Date().toISOString(),
    readFileBody: async () => Buffer.from('text').toString('base64'),
    insertFile: async () => {
      const file = `068TGT${String(++written).padStart(9, '0')}AAA`;
      hooks.onFile?.();
      return { id: file, success: true, errors: [] };
    },
    remainingFileStorageMB: async () => 100,
  };
  return { deps, hooks, org };
}

const OBJECTS = [
  'Account',
  'Pricebook2',
  'Product2',
  'PricebookEntry',
  'Contact',
  'AccountContactRelation',
  'Order',
  'OrderItem',
];
const EDGES = [
  ['Account', 'Contact'],
  ['Contact', 'Account'],
  ['Account', 'AccountContactRelation'],
  ['Contact', 'AccountContactRelation'],
  ['Pricebook2', 'PricebookEntry'],
  ['Product2', 'PricebookEntry'],
  ['Account', 'Order'],
  ['Contact', 'Order'],
  ['Pricebook2', 'Order'],
  ['Order', 'OrderItem'],
  ['PricebookEntry', 'OrderItem'],
];

/** Take up or begin a clone of the account over `journal`; what its gate was told, and what it sent the target after. */
async function clone(
  { deps, hooks }: ReturnType<typeof orgs>,
  journal: ReturnType<typeof memoryRunFile>,
  stopAt?: 'file' | string,
  options: Partial<ExecuteOptions> = {},
) {
  const sent: string[] = [];
  let past = false;
  const executor = new ForgeExecutor(
    new Proxy(deps, {
      get: (target, name, receiver) => {
        const value: unknown = Reflect.get(target, name, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]): unknown => {
          // A describe is kept from the discovery: none is sent.
          if (past && args[0] === 'tgt' && !String(name).startsWith('describe')) {
            const what = String(args[1] ?? '');
            sent.push(`${String(name)} ${/ FROM (\w+)/.exec(what)?.[1] ?? what}`);
          }
          if (name === 'insertRecords' && args[1] === stopAt) executor.abort();
          return Reflect.apply(value, target, args) as unknown;
        };
      },
    }),
  );
  let boundary: ForgeWriteBoundary | undefined;
  hooks.onFile = stopAt === 'file' ? () => executor.abort() : undefined;
  const run = executor.execute(
    graphOf(
      OBJECTS.map((name, at) => graphNode(name, at)),
      EDGES.map(([parent, child]) => graphEdge(parent, child)),
    ),
    'src',
    'tgt',
    () => undefined,
    {
      rootRecordId: ACCOUNT,
      rootObjectApiName: 'Account',
      files: { maxFileBytes: 10_000 },
      stream: { store: ForgeRunStore.open(journal) },
      beforeWrite: async (told) => {
        boundary = told;
        past = true;
      },
      ...options,
    },
  );
  const summary = await run.catch((err: unknown) => {
    if (stopAt === undefined) throw err;
    return undefined;
  });
  const { objects, readBack, writeReads, fileRequests } = boundary!;
  const priced = forgeRequestPartsOf({
    plan: writePlanOf(objects),
    updatedAfterInsert: ['Account', 'Order'],
    readBack,
    writeReads,
    fileRequests,
  });
  const rows = objects.reduce((sum, object) => sum + object.rows.length, 0);
  return { summary, rows, sent, fileRequests, priced: priced.run + (priced.readBack ?? 0) };
}

/** The statuses the target holds of the orders, each once. */
const statusesOf = ({ org }: ReturnType<typeof orgs>): unknown[] => [
  ...new Set(org.rowsOf('Order').map((row) => row['Status'])),
];

describe('the price of a clone taken up', () => {
  it('holds what the part before left to finish, with no row left to write', async () => {
    const both = orgs({ files: 3 });
    const journal = memoryRunFile();
    await clone(both, journal, 'file');
    expect(statusesOf(both)).toEqual(['Draft']);

    const { summary, rows, sent, priced } = await clone(both, journal);

    expect(summary).toMatchObject({ failedCount: 0, errors: [] });
    expect(statusesOf(both)).toEqual(['Activated']);
    expect(rows).toBe(0);
    expect(sent.filter((call) => call === 'insertFile ContentVersion')).toHaveLength(2);
    // The relation gone over again, and the price asked for its book, among them.
    expect(sent).toEqual(
      expect.arrayContaining([
        'queryRecords AccountContactRelation',
        'queryRecords PricebookEntry',
      ]),
    );
    expect(sent.length).toBeLessThanOrEqual(priced);
  });

  it('holds the statuses of more orders than one call takes', async () => {
    const both = orgs({ files: 2, orders: 450 });
    const journal = memoryRunFile();
    await clone(both, journal, 'file');
    expect(statusesOf(both)).toEqual(['Draft']);

    const { rows, sent, priced } = await clone(both, journal);

    expect(statusesOf(both)).toEqual(['Activated']);
    expect(rows).toBe(0);
    expect(sent.filter((call) => call === 'updateRecords Order')).toHaveLength(3);
    expect(sent.length).toBeLessThanOrEqual(priced);
  });

  it('holds the lookups the part before had not filled in', async () => {
    const both = orgs({ files: 0, orders: 0 });
    const journal = memoryRunFile();
    await clone(both, journal, 'Contact');
    expect(both.org.rowsOf('Account')[0]).not.toHaveProperty('Main_Contact__c');

    const { sent, priced } = await clone(both, journal);

    expect(both.org.rowsOf('Account')[0]['Main_Contact__c']).toBe(
      both.org.rowsOf('Contact')[0]['Id'],
    );
    expect(sent.filter((call) => call === 'updateRecords Account')).toHaveLength(1);
    expect(sent.length).toBeLessThanOrEqual(priced);
  });

  it('holds the reads of how the records of other runs are dated, around what is left and around each file', async () => {
    const takenUp = async (dated: { datesOf?: () => MovedDates } = {}) => {
      const both = orgs({ files: 3 });
      const each = { ...both, deps: { ...both.deps, ...dated } };
      const journal = memoryRunFile();
      await clone(each, journal, 'file');
      return clone(each, journal);
    };
    const alone = await takenUp();

    noteStorageWritten(DATED_ORG, { Account: 1 }, { over: [] });
    const besideAnother = await takenUp({ datesOf: () => datesIn(DATED_ORG) });

    const more = besideAnother.sent.length - alone.sent.length;
    expect(more).toBeGreaterThan(0);
    // Priced for themselves: what the price holds over what is sent hides none of them.
    expect(besideAnother.priced - alone.priced).toBeGreaterThanOrEqual(more);
    expect(besideAnother.priced - alone.priced).toBeLessThanOrEqual(READS_AT_MOST);
  });

  it('holds nothing of the kind of a clone that follows no other, but when the target dated its files', async () => {
    const { sent, priced, fileRequests } = await clone(orgs({ files: 3 }), memoryRunFile());

    // Each file's insert, what is read back of it, and its sharing; then their dates.
    expect(fileRequests).toBe(3 * 5 + 1);
    expect(sent.length).toBeLessThanOrEqual(priced);
  });
});

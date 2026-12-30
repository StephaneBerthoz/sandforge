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
import type { FakeRow } from '../../test/fakeSoql.js';
import { ForgeExecutor, type ExecuteOptions, type FieldInfo } from './ForgeExecutor.js';
import { finishedRunStatus } from './runResult.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A target that refuses some of the parents of an object, fewer than half. Run
 * for real, the three prices of the one product a rule refused were sent
 * without it, and refused "REQUIRED_FIELD_MISSING: Required fields are missing:
 * [Product2Id]": the message blamed a field the source fills, and nothing named
 * the product. So was the relation of a refused contact, for its ContactId.
 */

const RULE = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: this product is not sold here';
const id = (prefix: string, at: number): string => `${prefix}${String(at).padStart(12, '0')}AAA`;
const product = (at: number): string => id('01t', at);
const price = (at: number): string => id('01u', at);
const contact = (at: number): string => id('003', at);
const ORDER = id('801', 1);
const ACCOUNT = id('001', 1);
const PARTNER = id('001', 2);
const RELATION = 'AccountContactRelation';

const required = { nillable: false };

const CATALOG: Record<string, FieldInfo[]> = {
  Product2: [idField, textField('Name')],
  PricebookEntry: [
    idField,
    textField('UnitPrice'),
    lookupField('Product2Id', 'Product2', required),
  ],
  Order: [idField, textField('Name')],
  OrderItem: [
    idField,
    textField('Quantity'),
    lookupField('OrderId', 'Order', required),
    lookupField('PricebookEntryId', 'PricebookEntry'),
    lookupField('Product2Id', 'Product2'),
  ],
};

/** Three products, a price each and two more for the second, and an order line on each price. */
const catalogRows = (): Record<string, FakeRow[]> => ({
  Product2: [1, 2, 3].map((at) => ({ Id: product(at), Name: `Product ${at}` })),
  PricebookEntry: [1, 2, 3, 4, 5].map((at) => ({
    Id: price(at),
    UnitPrice: `${at}0`,
    Product2Id: product(at > 3 ? 2 : at),
  })),
  Order: [{ Id: ORDER, Name: 'Order' }],
  OrderItem: [1, 2, 3].map((at) => ({
    Id: id('802', at),
    Quantity: String(at),
    OrderId: ORDER,
    PricebookEntryId: price(at),
    Product2Id: product(at),
  })),
});

const catalogGraph = () =>
  graphOf(
    ['Product2', 'PricebookEntry', 'Order', 'OrderItem'].map((name, level) =>
      graphNode(name, level),
    ),
    [
      graphEdge('Product2', 'PricebookEntry', true),
      graphEdge('Order', 'OrderItem', true),
      graphEdge('PricebookEntry', 'OrderItem', true),
      graphEdge('Product2', 'OrderItem'),
    ],
  );

/** What a real org refuses of a row without a lookup it requires. */
const without =
  (fields: Readonly<Record<string, readonly string[]>>) =>
  (object: string, row: Record<string, unknown>): string | undefined => {
    const missing = (fields[object] ?? []).filter((field) => row[field] == null);
    return missing.length > 0
      ? `REQUIRED_FIELD_MISSING: Required fields are missing: [${missing.join(', ')}]`
      : undefined;
  };

/** An org that sells every product but the second. */
function shop(fields = CATALOG, rows = catalogRows(), refuse = without({})) {
  const org = keptTargetOrg(fields, rows, {
    insert: (object, row) =>
      object === 'Product2' && row['Name'] === 'Product 2' ? RULE : refuse(object, row),
  });
  const run = (options: Partial<ExecuteOptions> = {}, graph = catalogGraph()) =>
    new ForgeExecutor(org.deps).execute(graph, 'src', 'tgt', () => undefined, options);
  /** The values of `field` in the rows sent of an object. */
  const sent = (object: string, field: string): unknown[] =>
    org.sent
      .filter((call) => call.op === 'insert' && call.objectApiName === object)
      .flatMap((call) => call.rows.map((row) => row[field]));
  return { ...org, run, sent };
}

const REQUIRED = without({
  PricebookEntry: ['Product2Id'],
  OrderItem: ['OrderId', 'PricebookEntryId'],
});

describe('ForgeExecutor, an object some of whose parents the target refused', () => {
  it('holds back the prices of a refused product, and says which product and why', async () => {
    const org = shop(CATALOG, catalogRows(), REQUIRED);

    const summary = await org.run();

    expect(org.sent('PricebookEntry', 'UnitPrice')).toEqual(['10', '30']);
    expect(summary.errors.filter((e) => e.objectApiName === 'PricebookEntry')).toEqual([
      {
        objectApiName: 'PricebookEntry',
        stage: 'scope',
        failedCount: 3,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'Product2Id → Product2 (3 records)',
            messages: [
              'Not written: Product2Id may not be left empty, and the Product2 it points at was ' +
                'not written by this run.',
              `Product2 ${product(2)}: ${RULE}`,
            ],
          },
        ],
      },
    ]);
    expect(JSON.stringify(summary.errors)).not.toContain('REQUIRED_FIELD_MISSING');
    expect(finishedRunStatus(summary)).toBe('partial');
  });

  it('holds back in turn the order line of such a price, with the refusal it all comes from', async () => {
    const org = shop(CATALOG, catalogRows(), REQUIRED);

    const summary = await org.run();

    expect(org.sent('OrderItem', 'Quantity')).toEqual(['1', '3']);
    expect(summary.errors.find((e) => e.objectApiName === 'OrderItem')?.samples).toEqual([
      {
        recordSummary: 'PricebookEntryId → PricebookEntry (1 record)',
        messages: [
          'Not written: PricebookEntryId may not be left empty, and the PricebookEntry it points ' +
            'at was not written by this run.',
          `PricebookEntry ${price(2)}: Product2 ${product(2)}: ${RULE}`,
        ],
      },
    ]);
    // The product, its three prices and the line.
    expect(summary.failedCount).toBe(5);
  });

  /** Two contacts of an account, the first refused, a relation each with `account`. */
  const relationsWith = async (account: string) => {
    const org = keptTargetOrg(
      {
        Account: [idField, textField('Name')],
        Contact: [idField, textField('LastName'), lookupField('AccountId', 'Account')],
        AccountContactRelation: [
          idField,
          textField('Roles'),
          lookupField('AccountId', 'Account', required),
          lookupField('ContactId', 'Contact', required),
        ],
      },
      {
        Account: [
          { Id: ACCOUNT, Name: 'Acme' },
          { Id: PARTNER, Name: 'Partner' },
        ],
        Contact: [1, 2].map((at) => ({
          Id: contact(at),
          LastName: `Person ${at}`,
          AccountId: ACCOUNT,
        })),
        AccountContactRelation: [1, 2].map((at) => ({
          Id: id('07k', at),
          Roles: `Role ${at}`,
          AccountId: account,
          ContactId: contact(at),
        })),
      },
      {
        insert: (object, row) =>
          object === 'Contact' && row['LastName'] === 'Person 1'
            ? RULE
            : without({ AccountContactRelation: ['AccountId', 'ContactId'] })(object, row),
      },
    );
    const graph = graphOf(
      [graphNode('Account'), graphNode('Contact', 1), graphNode('AccountContactRelation', 2)],
      [
        graphEdge('Account', 'Contact'),
        graphEdge('Account', 'AccountContactRelation', true),
        graphEdge('Contact', 'AccountContactRelation', true),
      ],
    );
    const summary = await new ForgeExecutor(org.deps).execute(graph, 'src', 'tgt', () => undefined);
    return {
      sent: org.sent
        .filter(({ op, objectApiName }) => op === 'insert' && objectApiName === RELATION)
        .flatMap(({ rows }) => rows.map((row) => row['Roles'])),
      samples: summary.errors.find((e) => e.objectApiName === RELATION)?.samples,
    };
  };

  it('holds back the relation of a refused contact, and sends the other', async () => {
    const { sent, samples } = await relationsWith(PARTNER);

    expect(sent).toEqual(['Role 2']);
    expect(samples?.[0]).toEqual({
      recordSummary: 'ContactId → Contact (1 record)',
      messages: [
        'Not written: ContactId may not be left empty, and the Contact it points at was not ' +
          'written by this run.',
        `Contact ${contact(1)}: ${RULE}`,
      ],
    });
  });

  it('holds back its relation with its own account too, which the platform makes with the contact', async () => {
    const { sent, samples } = await relationsWith(ACCOUNT);

    expect(sent).not.toContain('Role 1');
    expect(samples).toEqual([
      {
        recordSummary: 'ContactId → Contact (1 record)',
        messages: [expect.stringContaining('Not written: '), `Contact ${contact(1)}: ${RULE}`],
      },
    ]);
  });

  it('says the same in a dry run that finds the parent would be refused', async () => {
    // Only the target requires the family, which the second product leaves empty.
    const target = {
      ...CATALOG,
      Product2: [idField, textField('Name'), textField('Family', required)],
    };
    const source = {
      ...CATALOG,
      Product2: [idField, textField('Name'), textField('Family')],
    };
    const rows = catalogRows();
    rows['Product2'] = [1, 2, 3].map((at) => ({
      Id: product(at),
      Name: `Product ${at}`,
      Family: at === 2 ? null : 'Tools',
    }));
    const play = async (dryRun: boolean) => {
      const refuse = without({ ...{ Product2: ['Family'] }, PricebookEntry: ['Product2Id'] });
      const org = keptTargetOrg(source, rows, { insert: refuse });
      const deps = {
        ...org.deps,
        describeFields: async (orgId: string, object: string) =>
          (orgId === 'tgt' ? target : source)[object as keyof typeof target] ?? [idField],
      };
      const summary = await new ForgeExecutor(deps).execute(
        catalogGraph(),
        'src',
        'tgt',
        () => undefined,
        { dryRun },
      );
      return summary.errors.filter((e) => e.objectApiName !== 'Product2');
    };

    const real = await play(false);

    expect(real[0]?.samples[0]?.messages[1]).toBe(
      `Product2 ${product(2)}: REQUIRED_FIELD_MISSING: Required fields are missing: [Family]`,
    );
    expect(await play(true)).toEqual(real);
  });
});

describe('ForgeExecutor, a refused parent with Auto-fetch parents on', () => {
  /** How often the refused product was sent, and the prices that were, with and without a key to match by. */
  const sentWith = async (options: Partial<ExecuteOptions>) => {
    const fields = {
      ...CATALOG,
      PricebookEntry: [...CATALOG['PricebookEntry'], textField('Key__c', { externalId: true })],
    };
    const rows = catalogRows();
    rows['PricebookEntry'] = rows['PricebookEntry'].map((row, at) => ({
      ...row,
      Key__c: `K${at}`,
    }));
    const org = shop(fields, rows);
    await org.run({ expandOrphanParents: true, ...options });
    return {
      refused: org.sent('Product2', 'Name').filter((name) => name === 'Product 2').length,
      prices: org.sent('PricebookEntry', 'UnitPrice').length,
    };
  };

  it('does not fetch it for its children, which are held back', async () => {
    expect(await sentWith({})).toEqual({ refused: 1, prices: 2 });
  });

  it('tries it again for rows an upsert may find in the target already, which go', async () => {
    expect(await sentWith({ upsertMode: 'auto' })).toEqual({ refused: 2, prices: 5 });
  });
});

describe('ForgeExecutor, a row the target may take without the parent it refused', () => {
  it('sends the prices without their product to a target that lets them go without one', async () => {
    const org = shop();
    const deps = {
      ...org.deps,
      describeFields: async (orgId: string, object: string) =>
        orgId === 'tgt' && object === 'PricebookEntry'
          ? [idField, textField('UnitPrice'), lookupField('Product2Id', 'Product2')]
          : (CATALOG[object] ?? [idField]),
    };

    await new ForgeExecutor(deps).execute(catalogGraph(), 'src', 'tgt', () => undefined);

    expect(org.sent('PricebookEntry', 'UnitPrice')).toHaveLength(5);
  });

  it('sends a line whose price was refused when its product went in: the platform finds the price', async () => {
    const org = keptTargetOrg(CATALOG, catalogRows(), {
      insert: (object, row) =>
        object === 'PricebookEntry' && row['UnitPrice'] === '20' ? RULE : undefined,
    });

    await new ForgeExecutor(org.deps).execute(catalogGraph(), 'src', 'tgt', () => undefined);

    expect(org.rowsOf('OrderItem').map((row) => row['Quantity'])).toEqual(['1', '2', '3']);
  });

  it('sends the rows an upsert may find in the target already', async () => {
    const keyed = {
      ...CATALOG,
      PricebookEntry: [...CATALOG['PricebookEntry'], textField('Key__c', { externalId: true })],
    };
    const rows = catalogRows();
    rows['PricebookEntry'] = rows['PricebookEntry'].map((row, at) => ({
      ...row,
      Key__c: `K${at}`,
    }));
    const org = shop(keyed, rows);

    await org.run({ upsertMode: 'auto' });

    expect(org.sent('PricebookEntry', 'UnitPrice')).toHaveLength(5);
  });
});

describe('ForgeExecutor, a lookup left empty at a parent the target refused', () => {
  /** Three contacts, the first refused for a field the target requires, and a case and a task of it. */
  const leftEmptyAt = async (dryRun: boolean) => {
    const fields: Record<string, FieldInfo[]> = {
      Contact: [idField, textField('LastName'), textField('Region__c')],
      Case: [idField, textField('Subject'), lookupField('ContactId', 'Contact')],
      Task: [
        idField,
        textField('Subject'),
        { ...lookupField('WhoId', 'Contact'), referenceTo: ['Contact', 'Lead'] },
      ],
    };
    // Only the target requires the region, which the first contact leaves empty.
    const target: Record<string, FieldInfo[]> = {
      ...fields,
      Contact: [idField, textField('LastName'), textField('Region__c', required)],
    };
    const org = keptTargetOrg(
      fields,
      {
        Contact: [1, 2, 3].map((at) => ({
          Id: contact(at),
          LastName: `Person ${at}`,
          Region__c: at === 1 ? null : 'EMEA',
        })),
        Case: [{ Id: id('500', 1), Subject: 'A case', ContactId: contact(1) }],
        Task: [{ Id: id('00T', 1), Subject: 'A task', WhoId: contact(1) }],
      },
      { insert: without({ Contact: ['Region__c'] }) },
    );
    const deps = {
      ...org.deps,
      describeFields: async (orgId: string, object: string) =>
        (orgId === 'tgt' ? target : fields)[object] ?? [idField],
    };
    const summary = await new ForgeExecutor(deps).execute(
      graphOf(
        [graphNode('Contact'), graphNode('Case', 1), graphNode('Task', 1)],
        [graphEdge('Contact', 'Case'), graphEdge('Contact', 'Task')],
      ),
      'src',
      'tgt',
      () => undefined,
      // As a clone from a record runs: what the graph leaves out goes empty.
      { dryRun, referenceFallback: 'nullify' },
    );
    return summary.errors.find((e) => e.objectApiName === '__pass2__');
  };

  it.each([
    ['the run', false],
    ['its dry run', true],
  ])('says in %s which record it named and what refused that one', async (_which, dryRun) => {
    const pass = await leftEmptyAt(dryRun);

    expect(pass?.failedCount).toBe(2);
    expect(pass?.samples.map(({ messages }) => messages)).toEqual(
      ['ContactId', 'WhoId'].map((field) => [
        `Lookup '${field}' left empty: the Contact it points at (source ${contact(1)}) was not ` +
          'written by this run.',
        `Contact ${contact(1)}: REQUIRED_FIELD_MISSING: Required fields are missing: [Region__c]`,
      ]),
    );
  });
});

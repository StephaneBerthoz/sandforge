import { describe, it, expect, vi } from 'vitest';
import { refusalWords } from '@sandforge/shared';
import { cpuTimer } from '../../test/cpuTime.js';
import { DEFAULT_SCAN_OBJECTS, SchemaScanner } from './SchemaScanner';
import { countingConnection, fakeId, largeOrg, type LargeOrgField } from '../../test/largeOrg';
import type {
  AutopilotConnection,
  SchemaScanResult,
  ObjectDescribeResult,
  GlobalDescribeResult,
  GlobalSObjectDescribe,
  FieldDescribeResult,
} from './SchemaScanner';

/** Helper: create a minimal field describe. */
function mockField(
  overrides: Partial<FieldDescribeResult> & { name: string },
): FieldDescribeResult {
  return {
    label: overrides.name,
    type: 'string',
    nillable: true,
    createable: true,
    updateable: true,
    unique: false,
    externalId: false,
    referenceTo: [],
    relationshipName: null,
    defaultValue: null,
    ...overrides,
  };
}

/** Helper: create a lookup field. */
function lookupField(
  name: string,
  referenceTo: string[],
  relationshipName: string | null = null,
): FieldDescribeResult {
  return mockField({
    name,
    type: 'reference',
    referenceTo,
    relationshipName,
  });
}

/** Helper: create an object describe result, of its name alone when no field is given. */
function mockDescribe(
  name: string,
  fields: FieldDescribeResult[] = [mockField({ name: 'Name' })],
  custom = false,
): ObjectDescribeResult {
  return {
    name,
    label: name,
    custom,
    keyPrefix: '001',
    fields,
    recordTypeInfos: [],
  };
}

/** Helper: create a global SObject describe. */
function mockGlobalSObject(
  name: string,
  overrides: Partial<GlobalSObjectDescribe> = {},
): GlobalSObjectDescribe {
  return {
    name,
    label: name,
    custom: name.endsWith('__c'),
    queryable: true,
    createable: true,
    deletable: true,
    updateable: true,
    ...overrides,
  };
}

/**
 * Helper: create a mock AutopilotConnection.
 *
 * Every object it describes holds records whose every lookup names a record
 * of what it points at — one record per object a lookup may name — so a walk
 * that follows the records reaches what the schema links: the scan takes in
 * an object only when a record it copies points at one of its records. Each
 * object gets a key prefix of its own, which the global describe gives for
 * the objects it lists and, as objects no copy picks by itself, for the rest.
 */
function mockConn(
  config: {
    describes?: Record<string, ObjectDescribeResult>;
    globalSObjects?: GlobalSObjectDescribe[];
    counts?: Record<string, number>;
  } = {},
): AutopilotConnection {
  const { describes = {}, globalSObjects = [], counts = {} } = config;
  const prefixes = new Map<string, string>();
  const prefixOf = (name: string): string => {
    if (!prefixes.has(name)) prefixes.set(name, `z${prefixes.size.toString(36).padStart(2, '0')}`);
    return prefixes.get(name) ?? 'zzz';
  };
  const describeOf = (name: string): ObjectDescribeResult => describes[name] ?? mockDescribe(name);
  const idOf = (name: string): string => `${prefixOf(name)}000000000001AAA`;
  /** The records of an object: one per object its lookups may name. */
  const rowsOf = (name: string): Record<string, unknown>[] => {
    const lookups = describeOf(name).fields.filter((f) => f.referenceTo.length > 0);
    const count = Math.max(1, ...lookups.map((f) => f.referenceTo.length));
    return Array.from({ length: count }, (_, k) => {
      const row: Record<string, unknown> = { Id: k === 0 ? idOf(name) : `${idOf(name)}${k}` };
      for (const f of lookups)
        row[f.name] = idOf(f.referenceTo[Math.min(k, f.referenceTo.length - 1)]);
      return row;
    });
  };
  for (const name of [...globalSObjects.map((s) => s.name), ...Object.keys(describes)]) {
    prefixOf(name);
  }

  return {
    describe: vi.fn().mockImplementation((name: string) => Promise.resolve(describeOf(name))),
    describeGlobal: vi.fn().mockImplementation(() => {
      const listed = new Set(globalSObjects.map((s) => s.name));
      const result: GlobalDescribeResult = {
        sobjects: [
          ...globalSObjects.map((s) => ({ ...s, keyPrefix: prefixOf(s.name) })),
          ...[...prefixes.keys()]
            .filter((name) => !listed.has(name))
            .map((name) =>
              mockGlobalSObject(name, {
                keyPrefix: prefixOf(name),
                queryable: false,
                createable: false,
              }),
            ),
        ],
      };
      return Promise.resolve(result);
    }),
    query: vi.fn().mockImplementation((soql: string) => {
      const match = soql.match(/FROM (\w+)/);
      const obj = match?.[1] ?? '';
      if (soql.startsWith('SELECT COUNT()')) {
        return Promise.resolve({ totalSize: counts[obj] ?? 0, done: true, records: [] });
      }
      const ids = /Id IN \(([^)]*)\)/
        .exec(soql)?.[1]
        .split(',')
        .map((id) => id.trim().slice(1, -1));
      const records = rowsOf(obj).filter((row) => !ids || ids.includes(String(row['Id'])));
      return Promise.resolve({ totalSize: records.length, done: true, records });
    }),
  };
}

describe('SchemaScanner', () => {
  const scanner = new SchemaScanner(5);

  it('lists the custom objects of the source from its global describe, describing none', async () => {
    const source = mockConn({
      globalSObjects: [
        mockGlobalSObject('MyCustom__c', { label: 'My custom' }),
        mockGlobalSObject('Another__c'),
        mockGlobalSObject('Account', { custom: false }),
      ],
    });
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('MyCustom__c'), mockGlobalSObject('Another__c')],
    });

    const listed = await scanner.listObjects(source, target, false);

    // Only custom objects should be included (includeStandardObjects = false)
    expect(listed).toEqual([
      { apiName: 'MyCustom__c', label: 'My custom', custom: true },
      { apiName: 'Another__c', label: 'Another__c', custom: true },
    ]);
    expect(source.describeGlobal).toHaveBeenCalledTimes(1);
    expect(source.describe).not.toHaveBeenCalled();
    expect(source.query).not.toHaveBeenCalled();
  });

  it('marks the objects the target does not have, from its global describe, and lists them all the same', async () => {
    // Offered as any other, an object never deployed to the target was
    // picked, scanned and planned, and its records refused at the write.
    const source = mockConn({
      globalSObjects: [mockGlobalSObject('Shipped__c'), mockGlobalSObject('NotDeployed__c')],
    });
    const target = mockConn({ globalSObjects: [mockGlobalSObject('Shipped__c')] });

    const listed = await scanner.listObjects(source, target, false);

    expect(listed).toEqual([
      { apiName: 'Shipped__c', label: 'Shipped__c', custom: true },
      { apiName: 'NotDeployed__c', label: 'NotDeployed__c', custom: true, missingInTarget: true },
    ]);
    expect(target.describeGlobal).toHaveBeenCalledTimes(1);
    expect(target.describe).not.toHaveBeenCalled();
  });

  it('lists what a read-only source user may read, and marks what the target user may not create', async () => {
    // Listed only when the source's user could create it, a read-only source
    // user had an empty picker; and an object the target's user could not
    // create was dropped with the platform's own, with no word.
    const source = mockConn({
      globalSObjects: [
        mockGlobalSObject('ReadOnly__c', { createable: false }),
        mockGlobalSObject('Closed__c'),
        mockGlobalSObject('Platform__c', { createable: false }),
      ],
    });
    const target = mockConn({
      globalSObjects: [
        mockGlobalSObject('ReadOnly__c'),
        mockGlobalSObject('Closed__c', { createable: false }),
        mockGlobalSObject('Platform__c', { createable: false }),
      ],
    });

    const listed = await scanner.listObjects(source, target, false);

    expect(listed).toEqual([
      { apiName: 'ReadOnly__c', label: 'ReadOnly__c', custom: true },
      { apiName: 'Closed__c', label: 'Closed__c', custom: true, notCreateableInTarget: true },
    ]);
  });

  it('refuses to scan with nothing selected, before it asks the org anything', async () => {
    // With nothing selected the scan described every object of the org and
    // counted every table, and planned a copy of all of it.
    const source = mockConn({ globalSObjects: [mockGlobalSObject('MyCustom__c')] });
    const target = mockConn({ globalSObjects: [mockGlobalSObject('MyCustom__c')] });

    await expect(scanner.scan(source, target, [], true)).rejects.toThrow(
      /Choose the objects to copy/,
    );
    expect(source.describeGlobal).not.toHaveBeenCalled();
    expect(source.describe).not.toHaveBeenCalled();
    expect(source.query).not.toHaveBeenCalled();
  });

  it('counts the records of the objects it is given, one COUNT() each, leaving out one the org will not count', async () => {
    const source = mockConn();
    (source.query as ReturnType<typeof vi.fn>).mockImplementation((soql: string) =>
      soql.includes('Locked__c')
        ? Promise.reject(new Error('sObject type Locked__c is not supported'))
        : Promise.resolve({
            totalSize: soql.includes('Account') ? 5000 : 12,
            done: true,
            records: [],
          }),
    );

    const counts = await scanner.countObjects(source, ['Account', 'Contact', 'Locked__c']);

    expect(Object.fromEntries(counts)).toEqual({ Account: 5000, Contact: 12 });
    expect(source.query).toHaveBeenCalledTimes(3);
    expect(source.describe).not.toHaveBeenCalled();
  });

  it('should describe only selected objects and their dependencies', async () => {
    const source = mockConn({
      describes: {
        Contact: mockDescribe('Contact', [lookupField('AccountId', ['Account'], 'Account')]),
        Account: mockDescribe('Account'),
      },
    });
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Contact'), mockGlobalSObject('Account')],
    });

    const result = await scanner.scan(source, target, ['Contact'], true);

    expect(result.objectDescribes.has('Contact')).toBe(true);
    expect(result.objectDescribes.has('Account')).toBe(true);
    expect(result.autoDiscoveredObjects).toContain('Account');
    expect(result.totalObjectsScanned).toBe(2);
  });

  it('should recursively discover dependencies (A -> B -> C)', async () => {
    const source = mockConn({
      describes: {
        A__c: mockDescribe('A__c', [lookupField('B__c', ['B__c'])], true),
        B__c: mockDescribe('B__c', [lookupField('C__c', ['C__c'])], true),
        C__c: mockDescribe('C__c', undefined, true),
      },
    });
    const target = mockConn({
      globalSObjects: [
        mockGlobalSObject('A__c'),
        mockGlobalSObject('B__c'),
        mockGlobalSObject('C__c'),
      ],
    });

    const result = await scanner.scan(source, target, ['A__c'], false);

    expect(result.objectDescribes.size).toBe(3);
    expect(result.objectDescribes.has('A__c')).toBe(true);
    expect(result.objectDescribes.has('B__c')).toBe(true);
    expect(result.objectDescribes.has('C__c')).toBe(true);
    expect(result.autoDiscoveredObjects).toContain('B__c');
    expect(result.autoDiscoveredObjects).toContain('C__c');
  });

  it('should detect objects missing in target', async () => {
    const source = mockConn({
      describes: {
        Account: mockDescribe('Account'),
        Contact: mockDescribe('Contact'),
      },
    });
    const target = mockConn({
      globalSObjects: [
        mockGlobalSObject('Account'),
        // Contact is missing
      ],
    });

    const result = await scanner.scan(source, target, ['Account', 'Contact'], false);

    expect(result.missingInTarget).toContain('Contact');
    expect(result.missingInTarget).not.toContain('Account');
  });

  it('says in the scope the currencies the target does not hold active, the one their records go in and the objects that carry one', async () => {
    /** An org answering its `CurrencyType` with `rows`, and every other query as `mockConn` does. */
    const withCurrencies = (
      conn: AutopilotConnection,
      rows: Record<string, unknown>[],
    ): AutopilotConnection => {
      const query = conn.query.bind(conn);
      return {
        ...conn,
        query: (soql: string) =>
          soql.includes('FROM CurrencyType')
            ? Promise.resolve({ totalSize: rows.length, done: true, records: rows })
            : query(soql),
      };
    };
    const source = withCurrencies(
      mockConn({
        describes: {
          Opportunity: mockDescribe('Opportunity', [
            mockField({ name: 'CurrencyIsoCode', type: 'picklist' }),
            mockField({ name: 'Amount', type: 'currency' }),
          ]),
        },
      }),
      [
        { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
        { IsoCode: 'EUR', ConversionRate: 0.92, IsActive: true, IsCorporate: false },
        { IsoCode: 'GBP', ConversionRate: 0.79, IsActive: true, IsCorporate: false },
      ],
    );
    const target = withCurrencies(
      mockConn({ globalSObjects: [mockGlobalSObject('Opportunity')] }),
      [
        { IsoCode: 'USD', ConversionRate: 1, IsActive: true, IsCorporate: true },
        { IsoCode: 'EUR', ConversionRate: 0.9, IsActive: true, IsCorporate: false },
      ],
    );

    const result = await scanner.scan(source, target, ['Opportunity'], true);

    expect(result.scope.currencies).toEqual({
      notInTarget: ['GBP'],
      writtenIn: 'USD',
      objects: ['Opportunity'],
    });
  });

  it('says nothing of currencies when no object of the plan carries one', async () => {
    const source = mockConn({ describes: { Account: mockDescribe('Account') } });
    const target = mockConn({ globalSObjects: [mockGlobalSObject('Account')] });

    const result = await scanner.scan(source, target, ['Account'], true);

    expect(result.scope.currencies).toBeUndefined();
    expect(vi.mocked(source.query).mock.calls.flat().join(' ')).not.toContain('CurrencyType');
  });

  it('should query record counts for each object', async () => {
    const source = mockConn({
      describes: {
        Account: mockDescribe('Account'),
        Contact: mockDescribe('Contact'),
      },
      counts: { Account: 5000, Contact: 12000 },
    });
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Account'), mockGlobalSObject('Contact')],
    });

    const result = await scanner.scan(source, target, ['Account', 'Contact'], false);

    expect(result.recordCounts.get('Account')).toBe(5000);
    expect(result.recordCounts.get('Contact')).toBe(12000);
  });

  it('should respect maxConcurrent for parallel describe calls', async () => {
    const objects = Array.from({ length: 12 }, (_, i) => `Obj${i}__c`);
    const describes: Record<string, ObjectDescribeResult> = {};
    const globalSObjects: GlobalSObjectDescribe[] = [];
    for (const name of objects) {
      describes[name] = mockDescribe(name, undefined, true);
      globalSObjects.push(mockGlobalSObject(name));
    }

    const source = mockConn({ describes, globalSObjects });
    const target = mockConn({ globalSObjects });

    // maxConcurrent=5 means 3 batches for 12 objects
    const smallScanner = new SchemaScanner(5);
    await smallScanner.scan(source, target, objects, false);

    // All 12 objects should have been described
    expect(source.describe).toHaveBeenCalledTimes(12);
  });

  it('should handle polymorphic lookups (referenceTo with multiple targets)', async () => {
    const source = mockConn({
      describes: {
        Task: mockDescribe('Task', [lookupField('WhoId', ['Contact', 'Lead'], 'Who')]),
        Contact: mockDescribe('Contact'),
        Lead: mockDescribe('Lead'),
      },
    });
    const target = mockConn({
      globalSObjects: [
        mockGlobalSObject('Task'),
        mockGlobalSObject('Contact'),
        mockGlobalSObject('Lead'),
      ],
    });

    const result = await scanner.scan(source, target, ['Task'], true);

    expect(result.objectDescribes.has('Contact')).toBe(true);
    expect(result.objectDescribes.has('Lead')).toBe(true);
    expect(result.autoDiscoveredObjects).toContain('Contact');
    expect(result.autoDiscoveredObjects).toContain('Lead');
  });

  it('should handle self-referencing objects (Account.ParentId -> Account)', async () => {
    const source = mockConn({
      describes: {
        Account: mockDescribe('Account', [lookupField('ParentId', ['Account'], 'Parent')]),
      },
    });
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Account')],
    });

    const result = await scanner.scan(source, target, ['Account'], false);

    // Should not loop infinitely; Account is already visited
    expect(result.objectDescribes.size).toBe(1);
    expect(result.objectDescribes.has('Account')).toBe(true);
    expect(result.autoDiscoveredObjects).toEqual([]);
  });

  it('lists standard objects too when includeStandardObjects is true', async () => {
    const source = mockConn({
      globalSObjects: [
        mockGlobalSObject('Account', { custom: false }),
        mockGlobalSObject('Contact', { custom: false }),
        mockGlobalSObject('MyCustom__c'),
      ],
    });
    const target = mockConn({
      globalSObjects: [
        mockGlobalSObject('Account'),
        mockGlobalSObject('Contact'),
        mockGlobalSObject('MyCustom__c'),
      ],
    });

    const listed = await scanner.listObjects(source, target, true);

    expect(listed.map((o) => o.apiName)).toEqual(['Account', 'Contact', 'MyCustom__c']);
    expect(listed.find((o) => o.apiName === 'Account')?.custom).toBe(false);
  });

  it('lists no object the source cannot query or create', async () => {
    const source = mockConn({
      globalSObjects: [
        mockGlobalSObject('Queryable__c', { queryable: true, createable: true }),
        mockGlobalSObject('ReadOnly__c', { queryable: true, createable: false }),
        mockGlobalSObject('NoQuery__c', { queryable: false, createable: true }),
      ],
    });
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Queryable__c')],
    });

    const listed = await scanner.listObjects(source, target, false);

    expect(listed.map((o) => o.apiName)).toEqual(['Queryable__c']);
  });

  it('refuses a selection the source would not describe whole, naming the object and why', async () => {
    // A run of the others ended in success, and a name mistyped was never
    // said again.

    const source = mockConn({
      describes: {
        Account: mockDescribe('Account'),
      },
      globalSObjects: [mockGlobalSObject('Account'), mockGlobalSObject('Restricted')],
    });
    (source.describe as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'Restricted' || name === 'Contcat') {
        return Promise.reject(new Error(name === 'Contcat' ? 'NOT_FOUND' : 'ECONNRESET'));
      }
      return Promise.resolve(mockDescribe(name));
    });
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Account')],
    });

    // A read that failed is not a name to check, nor a name to check a session to renew.
    await expect(scanner.scan(source, target, ['Account', 'Restricted'], false)).rejects.toThrow(
      'Nothing was planned: part of the selection cannot be copied as asked. The source org did ' +
        'not describe Restricted (ECONNRESET): start again, once the source is reconnected if ' +
        'its session expired. Or leave the object out of the selection, then start again.',
    );
    await expect(scanner.scan(source, target, ['Account', 'Contcat'], false)).rejects.toThrow(
      'cannot be copied as asked. The source org shows its user no object Contcat: check the ' +
        'name, or give that user Read on it. Or leave the object out of the selection, then ' +
        'start again.',
    );

    // The way out it names.
    const rest = await scanner.scan(source, target, ['Account'], false);
    expect(rest.scope.selected).toEqual(['Account']);
  });

  it('is read by the page sentence by sentence, for each reason a selection is refused for', async () => {
    const source = mockConn({
      globalSObjects: ['Account', 'Restricted', 'Product2'].map((name) => mockGlobalSObject(name)),
      describes: { Account: mockDescribe('Account'), Product2: mockDescribe('Product2') },
    });
    const { query, describe: describes } = source;
    source.describe = vi.fn((name: string) =>
      name === 'Restricted' || name === 'Contcat'
        ? Promise.reject(new Error(name === 'Contcat' ? 'NOT_FOUND' : 'ECONNRESET'))
        : describes(name),
    );
    source.query = vi.fn((soql: string) =>
      soql === 'SELECT COUNT() FROM Product2'
        ? Promise.reject(new Error('QUERY_TIMEOUT'))
        : query(soql),
    );
    const target = mockConn({
      globalSObjects: ['Account', 'Product2'].map((name) => mockGlobalSObject(name)),
    });
    const keysOf = async (...selected: string[]): Promise<string[] | undefined> => {
      const refused: unknown = await scanner.scan(source, target, selected, false).then(
        () => undefined,
        (err: unknown) => err,
      );
      const said = refused instanceof Error ? refusalWords(refused.message) : undefined;
      return said?.map(({ key }) => key.replace(/^refusals\.notPlanned\./, ''));
    };

    expect(await keysOf('Account', 'Contcat', 'Restricted')).toEqual([
      'title',
      'unknown',
      'notDescribed',
      'orLeaveOut',
    ]);
    expect(await keysOf('Account', 'Product2')).toEqual(['title', 'notCounted', 'orLeaveOut']);
  });

  it('refuses a selected object whose describe names no field, which a run would read whole and write as it stands', async () => {
    const source = mockConn({
      describes: { Contact: { ...mockDescribe('Contact'), fields: [] } },
      globalSObjects: [mockGlobalSObject('Contact')],
    });
    const target = mockConn({ globalSObjects: [mockGlobalSObject('Contact')] });

    await expect(scanner.scan(source, target, ['Contact'], false)).rejects.toThrow(
      'The source org did not describe Contact (its describe names no field: give the user the ' +
        'source is read as Read access to them)',
    );
  });

  it('refuses a selected object whose records the source would not count, never planned at 0', async () => {
    const source = mockConn({ describes: { Account: mockDescribe('Account') } });
    const { query } = source;
    source.query = vi.fn((soql: string) =>
      soql === 'SELECT COUNT() FROM Product2'
        ? Promise.reject(new Error('QUERY_TIMEOUT'))
        : query(soql),
    );
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Account'), mockGlobalSObject('Product2')],
    });

    await expect(scanner.scan(source, target, ['Account', 'Product2'], false)).rejects.toThrow(
      'did not count the records of Product2 (QUERY_TIMEOUT): start again',
    );
    // The picker's own counts leave out what the org will not count.
    expect([...(await scanner.countObjects(source, ['Account', 'Product2'])).keys()]).toEqual([
      'Account',
    ]);
  });

  it('keeps a lookup at a parent the source would not describe empty, and makes the plan', async () => {
    const source = mockConn({
      describes: { Order: mockDescribe('Order', [lookupField('Parent__c', ['Ref__c'])]) },
      globalSObjects: [mockGlobalSObject('Ref__c')],
    });
    const { describe: describes } = source;
    source.describe = vi.fn((name: string) =>
      name === 'Ref__c' ? Promise.reject(new Error('No access')) : describes(name),
    );
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Order'), mockGlobalSObject('Ref__c')],
    });

    const result = await scanner.scan(source, target, ['Order'], true);

    expect([...result.objectDescribes.keys()]).toEqual(['Order']);
  });
});

describe('the prices an opportunity’s lines use', () => {
  const STANDARD = '01s000000000001AAA';
  const BOOK = '01s000000000002AAA';
  const WIDGET = '01t000000000001AAA';
  const OPPORTUNITY = '006000000000001AAA';
  /** A price of the widget, in a book and a currency. */
  const price = (id: string, book: string, currency: string): Record<string, unknown> => ({
    Id: id,
    Pricebook2Id: book,
    Product2Id: WIDGET,
    CurrencyIsoCode: currency,
  });
  const PRICES = [
    price('01u000000000001AAA', BOOK, 'GBP'),
    price('01u000000000002AAA', STANDARD, 'GBP'),
    price('01u000000000003AAA', STANDARD, 'USD'),
  ];
  const describes: Record<string, ObjectDescribeResult> = {
    OpportunityLineItem: mockDescribe('OpportunityLineItem', [
      lookupField('OpportunityId', ['Opportunity']),
      lookupField('PricebookEntryId', ['PricebookEntry']),
    ]),
    Opportunity: mockDescribe('Opportunity'),
    PricebookEntry: mockDescribe('PricebookEntry', [
      lookupField('Pricebook2Id', ['Pricebook2']),
      lookupField('Product2Id', ['Product2']),
      mockField({ name: 'CurrencyIsoCode', type: 'picklist' }),
    ]),
    Pricebook2: mockDescribe('Pricebook2'),
    Product2: mockDescribe('Product2'),
  };
  const globalSObjects = Object.keys(describes).map((name) => mockGlobalSObject(name));
  /** A source whose one line uses the widget's GBP price of a custom book, and what it is asked. */
  function source(): { conn: AutopilotConnection; asked: string[] } {
    const conn = mockConn({ describes, globalSObjects });
    const asked: string[] = [];
    const rows = (soql: string): Record<string, unknown>[] => {
      const object = /FROM (\w+)/.exec(soql)?.[1];
      const ids = /Id IN \(([^)]*)\)/.exec(soql)?.[1];
      const named = (row: Record<string, unknown>): boolean =>
        ids === undefined || ids.includes(`'${String(row['Id'])}'`);
      if (soql === 'SELECT Id FROM Pricebook2 WHERE IsStandard = true LIMIT 1') {
        return [{ Id: STANDARD }];
      }
      if (object === 'OpportunityLineItem') {
        return [
          {
            Id: '00k000000000001AAA',
            OpportunityId: OPPORTUNITY,
            PricebookEntryId: '01u000000000001AAA',
          },
        ];
      }
      if (object === 'Opportunity') return [{ Id: OPPORTUNITY }].filter(named);
      if (object === 'PricebookEntry' && soql.includes(`Pricebook2Id = '${STANDARD}'`)) {
        return PRICES.filter((row) => row['Pricebook2Id'] === STANDARD);
      }
      if (object === 'PricebookEntry') return PRICES.filter(named);
      if (object === 'Pricebook2') return [{ Id: STANDARD }, { Id: BOOK }].filter(named);
      if (object === 'Product2') return [{ Id: WIDGET }].filter(named);
      return [];
    };
    return {
      asked,
      conn: {
        ...conn,
        query: (soql: string) => {
          asked.push(soql);
          if (soql.startsWith('SELECT COUNT()')) {
            return Promise.resolve({ totalSize: 1, done: true, records: [] });
          }
          const records = rows(soql);
          return Promise.resolve({ totalSize: records.length, done: true, records });
        },
      },
    };
  }

  it('reads the standard price a custom one needs, in its currency, with the price', async () => {
    // Read by id alone, the lines' prices were all refused at the write,
    // STANDARD_PRICE_NOT_DEFINED, and the lines held back behind them.
    const { conn, asked } = source();

    const result = await new SchemaScanner().scan(
      conn,
      mockConn({ describes, globalSObjects }),
      ['OpportunityLineItem'],
      true,
    );

    expect(result.parentIds.get('PricebookEntry')).toEqual([
      '01u000000000001AAA',
      '01u000000000002AAA',
    ]);
    expect(result.recordCounts.get('PricebookEntry')).toBe(2);
    // The standard book is matched in the target, never written: the
    // standard price does not bring it.
    expect(result.parentIds.get('Pricebook2')).toEqual([BOOK]);
    expect(asked).toContainEqual(expect.stringContaining('CurrencyIsoCode FROM PricebookEntry'));
  });
});

describe('objects no copy can create', () => {
  const scanner = new SchemaScanner();

  /** `describeGlobal` answering that User and friends are createable, as it does. */
  const uncopyables = ['User', 'UserRole', 'RecordType', 'Attachment'];

  function orgWithUsers() {
    return mockConn({
      globalSObjects: [
        mockGlobalSObject('Account', { custom: false }),
        ...uncopyables.map((name) => mockGlobalSObject(name, { custom: false })),
      ],
      describes: Object.fromEntries(
        ['Account', ...uncopyables].map((name) => [name, mockDescribe(name, undefined, false)]),
      ),
    });
  }

  it('leaves them out of the objects listed to choose from', async () => {
    // Salesforce says User is createable — at the cost of a licence and a
    // globally unique username. A run put 39 of them in its first wave.
    const listed = await scanner.listObjects(orgWithUsers(), orgWithUsers(), true);

    expect(listed.map((o) => o.apiName)).toEqual(['Account']);
  });

  it.each(['User', 'user', 'RecordType'])(
    'refuses %s in an explicit selection, named, and plans the rest without it',
    async (asked) => {
      // A saved configuration or a picker written before this existed can carry
      // one, so filtering only the discovered half would leave it reachable.
      const org = orgWithUsers();
      const { describe: describes } = org;
      // As the platform: a describe answers whatever the case, by the object's own name.
      org.describe = vi.fn((name: string) => describes(name === 'user' ? 'User' : name));

      // Named as it was asked for: the selection is what the reader typed.
      await expect(scanner.scan(org, orgWithUsers(), ['Account', asked], true)).rejects.toThrow(
        `No copy creates ${asked} in the target`,
      );
      const refused: unknown = await scanner
        .scan(org, orgWithUsers(), [asked], true)
        .catch((err: unknown) => err);
      expect(refusalWords((refused as Error).message)?.map(({ key }) => key)).toEqual([
        'refusals.notPlanned.title',
        'refusals.notPlanned.neverCopied',
        'refusals.notPlanned.leaveOut',
      ]);

      const rest = await scanner.scan(org, orgWithUsers(), ['Account'], true);
      expect([...rest.objectDescribes.keys()]).toEqual(['Account']);
    },
  );
});

/** `conn` with a Tooling API that serves `names`, or fails with the error given. */
function withTooling(conn: AutopilotConnection, names: string[] | Error): AutopilotConnection {
  return {
    ...conn,
    tooling: {
      describeGlobal: vi.fn(async () => {
        if (names instanceof Error) throw names;
        return { sobjects: names.map((name) => ({ name })) };
      }),
    },
  };
}

describe('metadata and what the target will not create', () => {
  const scanner = new SchemaScanner();

  /** The lookups a real run walked from Order, object by object. */
  const LOOKUPS: Record<string, Array<[string, string[]]>> = {
    Order: [
      ['AccountId', ['Account']],
      ['Pricebook2Id', ['Pricebook2']],
      ['OwnerId', ['Group', 'User']],
    ],
    OrderItem: [
      ['OrderId', ['Order']],
      ['PricebookEntryId', ['PricebookEntry']],
      ['OrderActionId', ['OrderAction']],
    ],
    OrderAction: [['SourceAssetId', ['Asset']]],
    PricebookEntry: [
      ['Pricebook2Id', ['Pricebook2']],
      ['Product2Id', ['Product2']],
    ],
    Product2: [['ExternalDataSourceId', ['ExternalDataSource']]],
    ExternalDataSource: [
      ['AuthProviderId', ['AuthProvider']],
      ['LargeIconId', ['StaticResource']],
      ['NamedCredentialId', ['NamedCredential']],
    ],
    NamedCredential: [['AuthProviderId', ['AuthProvider']]],
    AuthProvider: [['RegistrationHandlerId', ['ApexClass']]],
    Account: [['PersonActionCadenceId', ['ActionCadence']]],
    ActionCadence: [['FolderId', ['Folder']]],
    Asset: [['LocationId', ['Location']]],
    Location: [['LogoId', ['ContentAsset']]],
    ContentAsset: [['ContentDocumentId', ['ContentDocument']]],
    ContentDocument: [['ParentId', ['ContentWorkspace']]],
    ContentWorkspace: [['RootContentFolderId', ['ContentFolder']]],
  };
  const OBJECTS = [
    ...Object.keys(LOOKUPS),
    'Pricebook2',
    'ApexClass',
    'StaticResource',
    'Folder',
    'ContentFolder',
  ];
  /** As the target's data API answered: these it will not create. */
  const NOT_CREATEABLE = [
    'ActionCadence',
    'ContentDocument',
    'ExternalDataSource',
    'NamedCredential',
  ];
  /** As the target's Tooling API answered, among the objects of the walk. */
  const TOOLING = [
    'ApexClass',
    'ContentAsset',
    'ExternalDataSource',
    'NamedCredential',
    'StaticResource',
  ];

  /** An org holding the objects of the walk, as a real one described them. */
  function org(): AutopilotConnection {
    return mockConn({
      globalSObjects: OBJECTS.map((name) =>
        mockGlobalSObject(name, { createable: !NOT_CREATEABLE.includes(name) }),
      ),
      describes: Object.fromEntries(
        OBJECTS.map((name) => [
          name,
          mockDescribe(
            name,
            LOOKUPS[name]?.map(([field, to]) => lookupField(field, to)),
          ),
        ]),
      ),
    });
  }

  it('does not reach a setup object from a plan rooted at Order', async () => {
    const result = await scanner.scan(
      org(),
      withTooling(org(), TOOLING),
      ['Order', 'OrderItem'],
      true,
    );

    expect([...result.objectDescribes.keys()].sort()).toEqual([
      'Account',
      'Asset',
      'Location',
      'Order',
      'OrderAction',
      'OrderItem',
      'Pricebook2',
      'PricebookEntry',
      'Product2',
    ]);
  });

  it('leaves out what the Tooling API serves, though no list of its own names it', async () => {
    const source = mockConn({
      describes: {
        Order: mockDescribe('Order', [lookupField('ConfirmationTemplate__c', ['EmailTemplate'])]),
      },
    });
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Order'), mockGlobalSObject('EmailTemplate')],
    });

    const blind = await scanner.scan(source, target, ['Order'], true);
    const told = await scanner.scan(
      source,
      withTooling(target, ['EmailTemplate']),
      ['Order'],
      true,
    );

    expect([...blind.objectDescribes.keys()]).toEqual(['Order', 'EmailTemplate']);
    expect([...told.objectDescribes.keys()]).toEqual(['Order']);
  });

  it('leaves out what the target will not create, and refuses it asked for by name', async () => {
    await expect(scanner.scan(org(), org(), ['Order', 'ContentDocument'], true)).rejects.toThrow(
      'No copy creates ContentDocument in the target',
    );

    const result = await scanner.scan(org(), org(), ['Order'], true);

    const planned = [...result.objectDescribes.keys()];
    expect(planned).toContain('Order');
    for (const name of NOT_CREATEABLE) expect(planned).not.toContain(name);
  });

  it('sends an object the target user alone may not create to that user’s permissions, never one the platform keeps', async () => {
    const mine = (createable: boolean): AutopilotConnection =>
      mockConn({
        globalSObjects: ['Order', 'Site__c', 'User'].map((name) =>
          mockGlobalSObject(name, { createable: name === 'Order' || createable }),
        ),
        describes: Object.fromEntries(
          ['Order', 'Site__c', 'User'].map((name) => [name, mockDescribe(name)]),
        ),
      });

    await expect(scanner.scan(mine(true), mine(false), ['Order', 'Site__c'], true)).rejects.toThrow(
      'as asked. The user the target is written as may not create Site__c: give that user ' +
        'Create on it. Or leave the object out of the selection, then start again.',
    );
    await expect(scanner.scan(mine(true), mine(false), ['Order', 'User'], true)).rejects.toThrow(
      "as asked. No copy creates User in the target: it is the org's setup, a package's " +
        'catalogue, or written by the platform itself. Leave it out of the selection, then ' +
        'start again.',
    );
  });

  it('still leaves out the rest when the Tooling API cannot be read', async () => {
    const target = withTooling(org(), new Error('API_DISABLED_FOR_ORG: API is not enabled'));

    const result = await scanner.scan(org(), target, ['Order', 'OrderItem'], true);

    const planned = [...result.objectDescribes.keys()];
    expect(planned).toContain('Product2');
    for (const name of ['ExternalDataSource', 'AuthProvider', 'Folder', 'ContentDocument']) {
      expect(planned).not.toContain(name);
    }
  });
});

describe('a selected table larger than one read takes', () => {
  /**
   * A source whose `Big__c` holds two million rows, each naming one of the
   * `Ref__c` records — the n-th row the (n / 1 000)-th — and which pages a
   * read by 2 000 rows: in the order of the ids when the read asks for it,
   * from the last id first otherwise, as a table read in no order may come.
   */
  function bigSource(): AutopilotConnection & { queries: string[] } {
    const TOTAL = 2_000_000;
    const PAGE = 2_000;
    const bigId = (n: number): string => `a01${String(n).padStart(12, '0')}AAA`;
    const refId = (n: number): string => `a02${String(n).padStart(12, '0')}AAA`;
    const rowAt = (n: number) => ({ Id: bigId(n), Parent__c: refId(Math.floor(n / 1_000)) });
    const queries: string[] = [];
    const pageOf = (ordered: boolean, from: number) => {
      const records = Array.from({ length: Math.min(PAGE, TOTAL - from) }, (_, i) =>
        rowAt(ordered ? from + i : TOTAL - 1 - (from + i)),
      );
      const next = from + records.length;
      return {
        totalSize: TOTAL,
        done: next >= TOTAL,
        records,
        ...(next < TOTAL ? { nextRecordsUrl: `/query/${ordered ? 'o' : 'u'}-${next}` } : {}),
      };
    };
    return {
      queries,
      describe: async (name: string) =>
        mockDescribe(
          name,
          name === 'Big__c'
            ? [mockField({ name: 'Id', type: 'id' }), lookupField('Parent__c', ['Ref__c'])]
            : [mockField({ name: 'Id', type: 'id' }), mockField({ name: 'Name' })],
          true,
        ),
      describeGlobal: async () => ({
        sobjects: [
          mockGlobalSObject('Big__c', { keyPrefix: 'a01' }),
          mockGlobalSObject('Ref__c', { keyPrefix: 'a02' }),
        ],
      }),
      query: async (soql: string) => {
        queries.push(soql);
        if (soql === 'SELECT COUNT() FROM Big__c') {
          return { totalSize: TOTAL, done: true, records: [] };
        }
        if (soql.startsWith('SELECT Id, Parent__c FROM Big__c')) {
          return pageOf(/ ORDER BY Id$/.test(soql), 0);
        }
        const ids = [...soql.matchAll(/'(a02\d{12}AAA)'/g)].map((m) => m[1]);
        return { totalSize: ids.length, done: true, records: ids.map((Id) => ({ Id })) };
      },
      queryMore: async (url: string) => {
        const [, kind, from] = /\/query\/(o|u)-(\d+)$/.exec(url) ?? [];
        return pageOf(kind === 'o', Number(from));
      },
    };
  }

  it('plans the first records by id, the ones the run copies, and says how many of how many', async () => {
    // Read in no order, the plan held the parents of one sample of 50 000
    // rows while the run copied the first 50 000 by id: required parents of
    // another set, and Step 4 showing 50 000 beside a count of two million.
    const source = bigSource();
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Big__c'), mockGlobalSObject('Ref__c')],
    });

    const result = await new SchemaScanner().scan(source, target, ['Big__c'], false);

    expect(result.recordCounts.get('Big__c')).toBe(50_000);
    // The parents of rows 0 to 49 999 by id: the first fifty references.
    const parents = [...(result.parentIds.get('Ref__c') ?? [])].sort();
    expect(parents).toHaveLength(50);
    expect(parents[0]).toBe(`a02${'0'.repeat(12)}AAA`);
    expect(parents[49]).toBe(`a02${String(49).padStart(12, '0')}AAA`);
    expect(result.scope.cutShort).toEqual([
      { objectApiName: 'Big__c', copied: 50_000, total: 2_000_000 },
    ]);
  });

  it('copies a table with no lookup to follow to the same bound, and says how many of how many', async () => {
    // Counted, not read: two million rows went in whole beside a table of
    // one lookup cut at 50 000, the plan saying nothing of either difference.
    const source = mockConn({
      globalSObjects: [mockGlobalSObject('Flat__c'), mockGlobalSObject('Small__c')],
      counts: { Flat__c: 2_000_000, Small__c: 50_000 },
    });
    const target = mockConn({
      globalSObjects: [mockGlobalSObject('Flat__c'), mockGlobalSObject('Small__c')],
    });

    const result = await new SchemaScanner().scan(source, target, ['Flat__c', 'Small__c'], false);

    expect(result.recordCounts.get('Flat__c')).toBe(50_000);
    expect(result.recordCounts.get('Small__c')).toBe(50_000);
    expect(result.scope.cutShort).toEqual([
      { objectApiName: 'Flat__c', copied: 50_000, total: 2_000_000 },
    ]);
  });

  it('copies a selected object to the bound the run asks, both a table it reads and one it counts', async () => {
    // Fixed at 50 000 by Id, a table of millions had no way to more, and the
    // records per object sent with the plan were never read.
    const target = mockConn({
      globalSObjects: [
        mockGlobalSObject('Big__c'),
        mockGlobalSObject('Ref__c'),
        mockGlobalSObject('Flat__c'),
      ],
    });
    const source = bigSource();
    const counting = mockConn({
      globalSObjects: [mockGlobalSObject('Flat__c')],
      counts: { Flat__c: 2_000_000 },
    });

    const read = await new SchemaScanner().scan(source, target, ['Big__c'], false, {
      maxRecordsPerObject: 120_000,
    });
    const counted = await new SchemaScanner().scan(counting, target, ['Flat__c'], false, {
      maxRecordsPerObject: 1_000,
    });

    expect(read.recordCounts.get('Big__c')).toBe(120_000);
    expect(read.scope.cutShort).toEqual([
      { objectApiName: 'Big__c', copied: 120_000, total: 2_000_000 },
    ]);
    expect(counted.recordCounts.get('Flat__c')).toBe(1_000);
    expect(counted.scope.cutShort).toEqual([
      { objectApiName: 'Flat__c', copied: 1_000, total: 2_000_000 },
    ]);
  });

  it('says nothing of an object read to its end', async () => {
    const { result } = await (async () => {
      const org = largeOrg();
      const scanned = await new SchemaScanner().scan(
        countingConnection(org).conn as unknown as AutopilotConnection,
        countingConnection(org).conn as unknown as AutopilotConnection,
        ['Obj004__c'],
        false,
      );
      return { result: scanned };
    })();

    expect(result.scope.cutShort).toBeUndefined();
  });
});

describe('the person accounts of a selected account table cut to its first records by Id', () => {
  /**
   * A source of two million accounts, every other one a person account, each
   * naming one of the `Region__c` records when `withLookup` — the n-th
   * account the (n / 1 000)-th —, read 2 000 rows a page in the order of the
   * ids. A count of the person accounts up to an Id counts those up to it.
   */
  function accounts(withLookup: boolean): AutopilotConnection & { queries: string[] } {
    const TOTAL = 2_000_000;
    const PAGE = 2_000;
    const accountId = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
    const regionId = (n: number): string => `a02${String(n).padStart(12, '0')}AAA`;
    const queries: string[] = [];
    const pageOf = (from: number) => {
      const records = Array.from({ length: Math.min(PAGE, TOTAL - from) }, (_, i) => ({
        Id: accountId(from + i),
        ...(withLookup ? { Region__c: regionId(Math.floor((from + i) / 1_000)) } : {}),
      }));
      const next = from + records.length;
      return {
        totalSize: TOTAL,
        done: next >= TOTAL,
        records,
        ...(next < TOTAL ? { nextRecordsUrl: `/query/o-${next}` } : {}),
      };
    };
    /** The person accounts among the first `n + 1` by Id: the odd ones. */
    const personsUpTo = (n: number): number => Math.floor((n + 1) / 2);
    return {
      queries,
      describe: async (name: string) =>
        name === 'Account'
          ? mockDescribe('Account', [
              mockField({ name: 'Id', type: 'id' }),
              mockField({ name: 'IsPersonAccount', type: 'boolean', createable: false }),
              ...(withLookup ? [lookupField('Region__c', ['Region__c'])] : []),
            ])
          : mockDescribe(name, [mockField({ name: 'Id', type: 'id' })], true),
      describeGlobal: async () => ({
        sobjects: [
          mockGlobalSObject('Account', { keyPrefix: '001' }),
          mockGlobalSObject('Region__c', { keyPrefix: 'a02' }),
        ],
      }),
      query: async (soql: string) => {
        queries.push(soql);
        if (soql === 'SELECT COUNT() FROM Account') {
          return { totalSize: TOTAL, done: true, records: [] };
        }
        if (soql === 'SELECT COUNT() FROM Account WHERE IsPersonAccount = true') {
          return { totalSize: personsUpTo(TOTAL - 1), done: true, records: [] };
        }
        const upTo = /AND Id <= '001(\d{12})AAA'$/.exec(soql);
        if (upTo) return { totalSize: personsUpTo(Number(upTo[1])), done: true, records: [] };
        if (/^SELECT Id(, Region__c)? FROM Account ORDER BY Id$/.test(soql)) return pageOf(0);
        const ids = [...soql.matchAll(/'(a02\d{12}AAA)'/g)].map((m) => m[1]);
        return { totalSize: ids.length, done: true, records: ids.map((Id) => ({ Id })) };
      },
      queryMore: async (url: string) => pageOf(Number(/o-(\d+)$/.exec(url)?.[1] ?? 0)),
    };
  }

  const target = (): AutopilotConnection =>
    mockConn({
      globalSObjects: [
        mockGlobalSObject('Account', { custom: false }),
        mockGlobalSObject('Region__c'),
      ],
    });

  it('counts the person accounts among the first 50,000 the run copies, read with the lookups, not across the whole table', async () => {
    // Counted over the table, the cut of 50 000 accounts out of two million
    // was sized as a million person accounts at 4 KB each.
    const source = accounts(true);

    const result = await new SchemaScanner().scan(source, target(), ['Account'], false);

    expect(result.scope.cutShort).toEqual([
      { objectApiName: 'Account', copied: 50_000, total: 2_000_000 },
    ]);
    expect(result.personAccounts.get('Account')).toBe(25_000);
    expect(source.queries).toContain(
      `SELECT COUNT() FROM Account WHERE IsPersonAccount = true AND Id <= '001${String(49_999).padStart(12, '0')}AAA'`,
    );
  });

  it('counts them up to the last record of the cut of a table with no lookup to follow, read by Id', async () => {
    const source = accounts(false);

    const result = await new SchemaScanner().scan(source, target(), ['Account'], false);

    expect(result.scope.cutShort).toEqual([
      { objectApiName: 'Account', copied: 50_000, total: 2_000_000 },
    ]);
    expect(result.personAccounts.get('Account')).toBe(25_000);
  });
});

describe('the first look at an org of six hundred objects', () => {
  it('lists every object a run may copy in two global describes, with no call per object', async () => {
    // The panel's first scan described every object it listed and counted
    // every table: hundreds of calls on a client sandbox before anything was
    // picked.
    const org = largeOrg({ customObjects: 670 });
    const source = countingConnection(org);
    const target = countingConnection(org);

    const listed = await new SchemaScanner().listObjects(
      source.conn as unknown as AutopilotConnection,
      target.conn as unknown as AutopilotConnection,
      true,
    );

    expect(listed.length).toBeGreaterThan(670);
    expect(listed.find((o) => o.apiName === 'Obj004__c')).toEqual({
      apiName: 'Obj004__c',
      label: org.objects.get('Obj004__c')?.label,
      custom: true,
    });
    expect(source.calls.describeGlobals + target.calls.describeGlobals).toBe(2);
    expect(source.calls.describes).toEqual([]);
    expect(source.calls.queries).toEqual([]);
    expect(source.total() + target.total()).toBe(2);
  });

  it('counts only the objects picked from that list', async () => {
    const org = largeOrg({ customObjects: 670 });
    const source = countingConnection(org);

    const counts = await new SchemaScanner().countObjects(
      source.conn as unknown as AutopilotConnection,
      ['Lead', 'PostalCode__c'],
    );

    expect(Object.fromEntries(counts)).toEqual({ Lead: 30, PostalCode__c: 61_635 });
    expect(source.calls.queries).toEqual([
      'SELECT COUNT() FROM Lead',
      'SELECT COUNT() FROM PostalCode__c',
    ]);
    expect(source.calls.describes).toEqual([]);
  });
});

describe('what a selection means, on an org of six hundred objects', () => {
  /** The scan of `selected` over a fresh large org, and the calls it made of the source. */
  async function scanLarge(
    selected: string[],
    includeStandardObjects: boolean,
    options: Parameters<SchemaScanner['scan']>[4] = {},
    prepare: (org: ReturnType<typeof largeOrg>) => void = () => {},
  ) {
    const org = largeOrg();
    prepare(org);
    const source = countingConnection(org);
    const target = countingConnection(org);
    const result = await new SchemaScanner().scan(
      source.conn as unknown as AutopilotConnection,
      target.conn as unknown as AutopilotConnection,
      selected,
      includeStandardObjects,
      options,
    );
    return { org, result, source };
  }

  it('plans a bounded number of objects for two selected, not the whole org', async () => {
    // Run for real, a plan for a lead and one custom object walked every
    // lookup it met and held six hundred and one objects.
    const { result } = await scanLarge(['Lead', 'Obj004__c'], false);

    expect(result.objectDescribes.size).toBeLessThanOrEqual(DEFAULT_SCAN_OBJECTS);
    expect([...result.scope.selected].sort()).toEqual(['Lead', 'Obj004__c']);
  });

  it('counts the selected tables whole and of every other object only the records they reference', async () => {
    // The postcode table holds sixty thousand rows; the selection's records
    // name four of them, and those four are what the plan copies.
    const { org, result } = await scanLarge(['Lead', 'Obj004__c'], false);

    expect(result.recordCounts.get('Lead')).toBe(30);
    expect(result.recordCounts.get('Obj004__c')).toBe(8);
    expect(result.recordCounts.get('PostalCode__c')).toBe(4);
    expect(org.counts.PostalCode__c).toBe(61_635);
    expect([...(result.parentIds.get('PostalCode__c') ?? [])].sort()).toEqual(
      [1, 2, 3, 4].map((n) => fakeId(org, 'PostalCode__c', n)),
    );
    expect(result.scope.parents).toContainEqual({ objectApiName: 'PostalCode__c', records: 4 });
  });

  it('leaves out a standard object the selection can do without, and says which lookup stays empty', async () => {
    // One level: further along the chain an object's case is required, and
    // would bring it in.
    const { result } = await scanLarge(['Obj004__c'], false, { maxDepth: 1 });

    expect(result.objectDescribes.has('Case')).toBe(false);
    expect(result.scope.leftEmpty).toContainEqual({
      objectApiName: 'Obj004__c',
      fieldApiName: 'Case__c',
      target: 'Case',
      reason: 'standard',
    });
  });

  it('follows the account the selection references with standard objects off, by id, and says it was by default', async () => {
    // Left out as a standard object, the account of every opportunity was
    // empty: the opportunities went in without the accounts they belong to.
    const { org, result } = await scanLarge(['Opportunity'], false);

    expect(result.objectDescribes.has('Account')).toBe(true);
    // The ten opportunities name ten of the twenty accounts: those ten are read.
    expect([...(result.parentIds.get('Account') ?? [])].sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => fakeId(org, 'Account', i + 1)).sort(),
    );
    expect(result.recordCounts.get('Account')).toBe(10);
    expect(result.scope.followedByDefault).toEqual([
      { objectApiName: 'Account', referencedBy: ['Opportunity.AccountId'] },
    ]);
    expect(result.scope.standardNeeded).toEqual([]);
    expect(result.scope.leftEmpty.some((lookup) => lookup.target === 'Account')).toBe(false);
  });

  it('still leaves out the other standard objects with standard objects off', async () => {
    // A case is no account: it waits for the run to be asked to take it.
    const { result } = await scanLarge(['Obj012__c'], false, { maxDepth: 1 }, (org) => {
      for (const row of org.rows.Obj012__c) {
        row.Account__c = fakeId(org, 'Account', 1);
        row.Case__c = fakeId(org, 'Case', 1);
      }
    });

    expect(result.objectDescribes.has('Account')).toBe(true);
    expect(result.objectDescribes.has('Case')).toBe(false);
    expect(result.scope.leftEmpty).toContainEqual({
      objectApiName: 'Obj012__c',
      fieldApiName: 'Case__c',
      target: 'Case',
      reason: 'standard',
    });
  });

  /** Person accounts in the org: half the accounts, and the contact the platform wrote with each. */
  const personAccounts = (org: ReturnType<typeof largeOrg>): void => {
    const flag: LargeOrgField = {
      name: 'IsPersonAccount',
      label: 'Is person account',
      type: 'boolean',
      referenceTo: [],
      relationshipName: null,
      nillable: false,
      createable: false,
      updateable: false,
      unique: false,
      externalId: false,
      cascadeDelete: false,
      defaultValue: null,
    };
    org.objects.get('Account')?.fields.push({ ...flag });
    org.objects.get('Contact')?.fields.push({ ...flag });
    org.rows.Account.forEach((row, i) => (row.IsPersonAccount = i % 2 === 1));
    org.rows.Contact.forEach((row, i) => (row.IsPersonAccount = i < 10));
  };

  it('counts the person accounts among the accounts it reads by id, for the write gate', async () => {
    // The ten opportunities name accounts 1 to 10; the even-numbered five are
    // person accounts.
    const { result, source } = await scanLarge(['Opportunity'], false, {}, personAccounts);

    expect(result.personAccounts.get('Account')).toBe(5);
    expect(result.personAccounts.has('Contact')).toBe(false);
    expect(source.calls.queries.filter((q) => q.includes('IsPersonAccount = true'))).toHaveLength(
      1,
    );
  });

  it('counts the person contacts of a selected contact table in one count', async () => {
    const { result } = await scanLarge(['Contact'], false, {}, personAccounts);

    expect(result.personAccounts.get('Contact')).toBe(10);
  });

  it('counts no person account in an org without them', async () => {
    const { result, source } = await scanLarge(['Opportunity'], false);

    expect(result.personAccounts.size).toBe(0);
    expect(source.calls.queries.some((q) => q.includes('IsPersonAccount'))).toBe(false);
  });

  it('says nothing was followed by default when the run takes standard objects', async () => {
    const { result } = await scanLarge(['Opportunity'], true);

    expect(result.objectDescribes.has('Account')).toBe(true);
    expect(result.scope.followedByDefault).toBeUndefined();
  });

  it('takes a standard object asked for, reading only the records the selection names', async () => {
    const { result } = await scanLarge(['Obj004__c'], true, {}, (org) => {
      org.counts.Case = 15_000;
    });

    expect(result.objectDescribes.has('Case')).toBe(true);
    // Four cases are named by the eight rows; the org's other cases are not copied.
    expect(result.recordCounts.get('Case')).toBe(4);
  });

  it('takes a standard object a record cannot be written without, and says why', async () => {
    // Obj008__c's case is required: left out, every row would be refused.
    const { result } = await scanLarge(['Obj008__c'], false);

    expect(result.objectDescribes.has('Case')).toBe(true);
    expect(result.scope.standardNeeded).toContainEqual({
      objectApiName: 'Case',
      neededBy: 'Obj008__c.Case__c',
    });
  });

  /** Rows along the chain: Obj004's name a record of Obj005 and of Obj029, Obj005's one of Obj006. */
  const chain = (org: ReturnType<typeof largeOrg>): void => {
    for (const row of org.rows.Obj004__c) {
      row.Next__c = fakeId(org, 'Obj005__c', 1);
      row.Other__c = fakeId(org, 'Obj029__c', 1);
    }
    org.rows.Obj005__c = [
      { Id: fakeId(org, 'Obj005__c', 1), Next__c: fakeId(org, 'Obj006__c', 1) },
    ];
    org.rows.Obj006__c = [{ Id: fakeId(org, 'Obj006__c', 1) }];
    org.rows.Obj029__c = [{ Id: fakeId(org, 'Obj029__c', 1) }];
  };

  it('follows lookups no further than the depth, and says what lies past it', async () => {
    const { result } = await scanLarge(['Obj004__c'], false, { maxDepth: 1 }, chain);

    expect(result.objectDescribes.has('Obj005__c')).toBe(true);
    expect(result.objectDescribes.has('Obj006__c')).toBe(false);
    expect(result.scope.leftEmpty).toContainEqual({
      objectApiName: 'Obj005__c',
      fieldApiName: 'Next__c',
      target: 'Obj006__c',
      reason: 'depth',
    });
    expect(result.scope.maxDepth).toBe(1);
  });

  it('holds no more objects than the bound, and names the lookups the bound left empty', async () => {
    const { result } = await scanLarge(['Obj004__c'], false, { maxObjects: 3 }, chain);

    expect(result.objectDescribes.size).toBe(3);
    expect(result.scope.leftEmpty.some((lookup) => lookup.reason === 'objects')).toBe(true);
  });

  it('raises the object bound for a parent a record cannot be written without', async () => {
    const { result } = await scanLarge(['Obj008__c'], true, { maxObjects: 1 });

    // The bound of one is the selected object; its required case raises it.
    expect([...result.objectDescribes.keys()].sort()).toEqual(['Case', 'Obj008__c']);
  });

  it('takes in only the objects the records name, however many a lookup may point at', async () => {
    // A lookup of a hundred possible objects filled a plan's bound with empty
    // tables: an object comes in now only when a record names one of its own.
    const { result } = await scanLarge(['Obj004__c'], true);

    expect([...result.objectDescribes.keys()].sort()).toEqual([
      'Account',
      'Case',
      'Contact',
      'Obj004__c',
      'PostalCode__c',
    ]);
    expect([...result.recordCounts.values()].every((count) => count > 0)).toBe(true);
  });

  it('describes only the planned objects and reads parents by id, a few calls per object', async () => {
    const { result, source } = await scanLarge(['Lead', 'Obj004__c'], true);

    const planned = result.objectDescribes.size;
    expect(source.calls.describes).toHaveLength(planned);
    // A count of a selected object with no lookup to follow, a read of the
    // lookups of the other, then one read by id per parent object per level
    // of ids: never a count per object of the org.
    expect(source.calls.queries.filter((q) => q.startsWith('SELECT COUNT()'))).toEqual([
      'SELECT COUNT() FROM Lead',
    ]);
    expect(source.calls.queries.length).toBeLessThanOrEqual(2 + planned);
  });

  it('counts each request it sends the source, its reads by id among them', async () => {
    // Its reads by id, and the rest of the scan, came before any gate and
    // were said nowhere: the plan's line on the source said the run's reads
    // alone.
    const { result, source } = await scanLarge(['Lead', 'Obj004__c'], true);

    expect(source.calls.queries.some((q) => q.includes('WHERE Id IN ('))).toBe(true);
    expect(result.sourceRequests).toBe(source.total());
  });

  it('tells a polymorphic lookup which object an id belongs to by its key prefix', async () => {
    const { org, result } = await scanLarge(['Task'], true, {}, (org) => {
      org.rows.Task = [
        { Id: fakeId(org, 'Task', 1), WhatId: fakeId(org, 'Case', 2), WhoId: null },
        { Id: fakeId(org, 'Task', 2), WhatId: fakeId(org, 'Account', 3), WhoId: null },
      ];
    });

    expect(result.parentIds.get('Case')).toEqual([fakeId(org, 'Case', 2)]);
    // The task's account, and the case's, read a level further.
    expect([...(result.parentIds.get('Account') ?? [])].sort()).toEqual([
      fakeId(org, 'Account', 2),
      fakeId(org, 'Account', 3),
    ]);
    // No record names an opportunity: none is in the plan.
    expect(result.objectDescribes.has('Opportunity')).toBe(false);
  });
});

describe('the lookups a table cut to its first records by Id leaves empty, said by the plan', () => {
  /** A fake id: the object's prefix, then a counter, in the order of the ids. */
  const idOf = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
  const PREFIX: Record<string, string> = {
    Account: '001',
    Contact: '003',
    Opportunity: '006',
    Line__c: 'a05',
  };

  /**
   * A source of eight accounts, the first two naming the seventh as their
   * parent; ten opportunities, each of account `n % 8 + 1` and the first of
   * contact 1; two contacts, read by id, of accounts 3 and 8; and two
   * lines, each under an opportunity of its own, which they may not go
   * without. Read in the order of the ids; every query is kept.
   */
  function cutSource(options: { queryMore?: boolean; failOn?: RegExp; pageOf?: number } = {}) {
    const tables: Record<string, Array<Record<string, unknown>>> = {
      Account: Array.from({ length: 8 }, (_, i) => ({
        Id: idOf('001', i + 1),
        ParentId: i < 2 ? idOf('001', 7) : null,
      })),
      Opportunity: Array.from({ length: 10 }, (_, i) => ({
        Id: idOf('006', i + 1),
        AccountId: idOf('001', (i % 8) + 1),
        ContactId: i === 0 ? idOf('003', 1) : i === 1 ? idOf('003', 2) : null,
      })),
      Contact: [
        { Id: idOf('003', 1), AccountId: idOf('001', 3) },
        { Id: idOf('003', 2), AccountId: idOf('001', 8) },
      ],
      Line__c: [
        { Id: idOf('a05', 1), Opportunity__c: idOf('006', 1) },
        { Id: idOf('a05', 2), Opportunity__c: idOf('006', 9) },
      ],
    };
    const describes: Record<string, ObjectDescribeResult> = {
      Account: {
        ...mockDescribe('Account', [
          mockField({ name: 'Id', type: 'id' }),
          lookupField('ParentId', ['Account']),
        ]),
        keyPrefix: '001',
      },
      Opportunity: {
        ...mockDescribe('Opportunity', [
          mockField({ name: 'Id', type: 'id' }),
          lookupField('AccountId', ['Account']),
          lookupField('ContactId', ['Contact']),
        ]),
        keyPrefix: '006',
      },
      Contact: {
        ...mockDescribe('Contact', [
          mockField({ name: 'Id', type: 'id' }),
          lookupField('AccountId', ['Account']),
        ]),
        keyPrefix: '003',
      },
      Line__c: {
        ...mockDescribe(
          'Line__c',
          [
            mockField({ name: 'Id', type: 'id' }),
            mockField({
              name: 'Opportunity__c',
              type: 'reference',
              referenceTo: ['Opportunity'],
              nillable: false,
            }),
          ],
          true,
        ),
        keyPrefix: 'a05',
      },
    };
    const queries: string[] = [];
    const page = options.pageOf;
    const answer = (records: Array<Record<string, unknown>>, done = true) => ({
      totalSize: records.length,
      done,
      records,
    });
    const conn: AutopilotConnection & { queries: string[] } = {
      queries,
      describe: async (name: string) => describes[name] ?? mockDescribe(name),
      describeGlobal: async () => ({
        sobjects: Object.keys(PREFIX).map((name) =>
          mockGlobalSObject(name, { keyPrefix: PREFIX[name], custom: name.endsWith('__c') }),
        ),
      }),
      query: async (soql: string) => {
        queries.push(soql);
        if (options.failOn?.test(soql))
          throw new Error('INVALID_TYPE: sObject type is not supported');
        const count = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
        if (count) return { totalSize: tables[count[1]]?.length ?? 0, done: true, records: [] };
        const ordered = /^SELECT (.+) FROM (\w+) ORDER BY Id$/.exec(soql);
        if (ordered) {
          const fields = ordered[1].split(', ');
          const rows = (tables[ordered[2]] ?? []).map((row) =>
            Object.fromEntries(fields.map((field) => [field, row[field]])),
          );
          // A source that turns no page answers its first, and says there is more.
          return page !== undefined ? answer(rows.slice(0, page), false) : answer(rows);
        }
        const byId = /^SELECT (.+) FROM (\w+) WHERE Id IN \((.*)\)$/.exec(soql);
        if (byId) {
          const asked = new Set([...byId[3].matchAll(/'([^']+)'/g)].map(([, v]) => v));
          const fields = byId[1].split(', ');
          return answer(
            (tables[byId[2]] ?? [])
              .filter((row) => asked.has(String(row['Id'])))
              .map((row) => Object.fromEntries(fields.map((field) => [field, row[field]]))),
          );
        }
        return answer([]);
      },
      ...(options.queryMore === false ? {} : { queryMore: async () => answer([]) }),
    };
    return conn;
  }

  const target = (): AutopilotConnection =>
    mockConn({
      globalSObjects: Object.keys(PREFIX).map((name) =>
        mockGlobalSObject(name, { custom: name.endsWith('__c') }),
      ),
    });

  /** A scan's plan with the accounts alone cut short: every opportunity copied. */
  const accountsCutOnly = (scan: SchemaScanResult): SchemaScanResult => ({
    ...scan,
    recordCounts: new Map([...scan.recordCounts, ['Opportunity', 10]]),
    scope: {
      ...scan.scope,
      cutShort: scan.scope.cutShort?.filter((cut) => cut.objectApiName === 'Account'),
    },
  });

  /** The scan of Account, Opportunity and Line__c, cut to the first five records by Id. */
  const scanCut = (source: AutopilotConnection) =>
    new SchemaScanner().scan(source, target(), ['Account', 'Opportunity', 'Line__c'], true, {
      maxRecordsPerObject: 5,
    });

  it('counts the lookups of the records the run copies that name a record past the first records of a cut table', async () => {
    // A plan of opportunities whose accounts were cut to the first five said
    // nothing of the three the run then wrote without their account.
    const source = cutSource();
    const scan = await scanCut(source);
    expect(scan.scope.cutShort).toEqual([
      { objectApiName: 'Opportunity', copied: 5, total: 10 },
      { objectApiName: 'Account', copied: 5, total: 8 },
    ]);

    const found = await new SchemaScanner().lookupsPastTheCut(source, scan);

    // Of the five opportunities copied, none names an account past the
    // fifth; of the five accounts, two name the seventh as their parent; of
    // the contacts read by id, one names the eighth account.
    expect(found.lookups).toEqual([
      { objectApiName: 'Account', field: 'ParentId', target: 'Account', records: 2 },
      { objectApiName: 'Contact', field: 'AccountId', target: 'Account', records: 1 },
    ]);
    expect(found.unread).toEqual([]);
  });

  it('reads the records the run copies of each, in the order of the ids, and counts its requests', async () => {
    const source = cutSource();
    const scan = await scanCut(source);
    const before = source.queries.length;

    const found = await new SchemaScanner().lookupsPastTheCut(source, scan);

    const reads = source.queries.slice(before);
    expect(reads).toEqual([
      'SELECT Id, ParentId FROM Account ORDER BY Id',
      'SELECT Id, AccountId FROM Opportunity ORDER BY Id',
      'SELECT Id, Opportunity__c FROM Line__c ORDER BY Id',
    ]);
    expect(found.requests).toBe(reads.length);
  });

  it('counts an opportunity whose account is past the cut when the accounts are cut and it is not', async () => {
    const source = cutSource();
    // Every opportunity copied: 10, the last three of accounts 6, 7 and 8.
    const scan = await new SchemaScanner().scan(
      source,
      target(),
      ['Account', 'Opportunity'],
      true,
      {
        maxRecordsPerObject: 5,
      },
    );
    const found = await new SchemaScanner().lookupsPastTheCut(source, accountsCutOnly(scan));

    expect(found.lookups).toContainEqual({
      objectApiName: 'Opportunity',
      field: 'AccountId',
      target: 'Account',
      records: 3,
    });
  });

  it('counts apart a lookup its record cannot be written without: the target refuses that record', async () => {
    const source = cutSource();
    const scan = await scanCut(source);

    const found = await new SchemaScanner().lookupsPastTheCut(source, scan);

    // Line 2 is under opportunity 9, past the five copied: refused, not left empty.
    expect(found.lookups.some((lookup) => lookup.objectApiName === 'Line__c')).toBe(false);
    expect(found.required).toEqual([
      { objectApiName: 'Line__c', field: 'Opportunity__c', target: 'Opportunity', records: 1 },
    ]);
  });

  it('tells nothing of the lookups at an object whose read failed, and says so', async () => {
    // A read that failed is not a read that found none.
    const source = cutSource();
    const scan = await scanCut(source);

    const found = await new SchemaScanner().lookupsPastTheCut(
      cutSource({ failOn: /^SELECT Id, ParentId FROM Account ORDER BY Id$/ }),
      scan,
    );

    expect(found.lookups).toEqual([]);
    expect(found.unread).toEqual([
      {
        objectApiName: 'Account',
        why: 'INVALID_TYPE: sObject type is not supported',
        // One read for both: the accounts' own parent, and the lookups at them.
        untold: 'both',
      },
    ]);
  });

  it('tells nothing of the lookups of an object whose own read failed, and says so', async () => {
    const source = cutSource();
    const scan = await new SchemaScanner().scan(
      source,
      target(),
      ['Account', 'Opportunity'],
      true,
      {
        maxRecordsPerObject: 5,
      },
    );
    const found = await new SchemaScanner().lookupsPastTheCut(
      cutSource({ failOn: /FROM Opportunity ORDER BY Id$/ }),
      accountsCutOnly(scan),
    );

    expect(found.lookups.some((lookup) => lookup.objectApiName === 'Opportunity')).toBe(false);
    expect(found.unread).toEqual([
      {
        objectApiName: 'Opportunity',
        why: 'INVALID_TYPE: sObject type is not supported',
        untold: 'ownLookups',
      },
    ]);
  });

  it('tells nothing of the lookups at a cut object read for its ids alone, and says its own are not among them', async () => {
    const source = cutSource();
    const scan = accountsCutOnly(await scanCut(source));
    // Accounts with no lookup of their own: read for their ids alone, which
    // the opportunities' accounts are set against.
    const account = scan.objectDescribes.get('Account')!;
    const found = await new SchemaScanner().lookupsPastTheCut(
      cutSource({ failOn: /^SELECT Id FROM Account ORDER BY Id$/ }),
      {
        ...scan,
        objectDescribes: new Map([
          ...scan.objectDescribes,
          ['Account', { ...account, fields: account.fields.filter((f) => f.name === 'Id') }],
        ]),
      },
    );

    expect(found.lookups).toEqual([]);
    expect(found.unread).toEqual([
      {
        objectApiName: 'Account',
        why: 'INVALID_TYPE: sObject type is not supported',
        untold: 'lookupsAtIt',
      },
    ]);
  });

  it('tells nothing of a read that stopped short of the records the run copies, and says so', async () => {
    // Two rows of five, from a source that turns no page: a value outside
    // the two read could be among the three unread.
    const source = cutSource();
    const scan = await scanCut(source);

    const found = await new SchemaScanner().lookupsPastTheCut(
      cutSource({ queryMore: false, pageOf: 2 }),
      scan,
    );

    expect(found.lookups.filter((lookup) => lookup.target === 'Account')).toEqual([]);
    expect(found.unread).toContainEqual({
      objectApiName: 'Account',
      why: 'the read stopped at 2 of the 5 records copied',
      untold: 'both',
    });
  });

  it('reads nothing when no table is cut, nor for a plan fitted to the storage', async () => {
    const source = cutSource();
    const whole = await new SchemaScanner().scan(
      source,
      target(),
      ['Account', 'Opportunity'],
      true,
    );
    const cut = await scanCut(source);
    const before = source.queries.length;

    const none = await new SchemaScanner().lookupsPastTheCut(source, whole);
    const fitted = await new SchemaScanner().lookupsPastTheCut(source, {
      ...cut,
      scope: { ...cut.scope, fitted: {} as never },
    });

    expect(none).toEqual({ lookups: [], required: [], unread: [], requests: 0 });
    expect(fitted).toEqual({ lookups: [], required: [], unread: [], requests: 0 });
    expect(source.queries.length).toBe(before);
  });

  it('counts the lookups of a hundred thousand records copied against a hundred thousand ids kept', async () => {
    // A read per record is tested at volume: a copy that went quadratic took
    // minutes at two hundred thousand rows.
    const N = 100_000;
    const accounts = Array.from({ length: N + 10 }, (_, i) => ({ Id: idOf('001', i + 1) }));
    const opportunities = Array.from({ length: N }, (_, i) => ({
      Id: idOf('006', i + 1),
      // Every tenth names one of the ten accounts past the cut.
      AccountId: idOf('001', i % 10 === 0 ? N + 1 + ((i / 10) % 10) : i + 1),
    }));
    const pages = (rows: Array<Record<string, unknown>>, from: number) => ({
      totalSize: rows.length,
      done: from + 2_000 >= rows.length,
      records: rows.slice(from, from + 2_000),
      ...(from + 2_000 < rows.length ? { nextRecordsUrl: `/next/${from + 2_000}` } : {}),
    });
    let reading: Array<Record<string, unknown>> = [];
    const source: AutopilotConnection = {
      describe: async () => mockDescribe('x'),
      describeGlobal: async () => ({ sobjects: [] }),
      query: async (soql: string) => {
        reading = soql.includes('FROM Account') ? accounts : opportunities;
        return pages(reading, 0);
      },
      queryMore: async (url: string) => pages(reading, Number(/(\d+)$/.exec(url)?.[1])),
    };
    const scan = {
      objectDescribes: new Map([
        ['Account', { ...mockDescribe('Account'), keyPrefix: '001' }],
        [
          'Opportunity',
          {
            ...mockDescribe('Opportunity', [lookupField('AccountId', ['Account'])]),
            keyPrefix: '006',
          },
        ],
      ]),
      recordCounts: new Map([
        ['Account', N],
        ['Opportunity', N],
      ]),
      scope: {
        maxDepth: 5,
        maxObjects: 10,
        selected: ['Account', 'Opportunity'],
        parents: [],
        leftEmpty: [],
        standardNeeded: [],
        cutShort: [{ objectApiName: 'Account', copied: N, total: N + 10 }],
      },
    };

    const worked = cpuTimer();
    const found = await new SchemaScanner().lookupsPastTheCut(source, scan);

    expect(found.lookups).toEqual([
      { objectApiName: 'Opportunity', field: 'AccountId', target: 'Account', records: N / 10 },
    ]);
    expect(worked()).toBeLessThan(10_000);
  });
});

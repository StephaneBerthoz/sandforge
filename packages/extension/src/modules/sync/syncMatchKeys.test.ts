import { describe, expect, it } from 'vitest';
import {
  MatchKeyReadCancelled,
  matchKeyRefusedReadMessage,
  matchKeySimulatedRefusals,
  resolveMatchKeys,
  type MatchKeyRowOutcome,
} from './syncMatchKeys.js';
import type { MatchKeyField } from './targetWriteFields.js';
import { to18 } from '../../core/common/salesforceId.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';

/** Fake target record ids, shaped as 18 characters. */
const T1 = 'a0Bxx0000000001AAA';
const T2 = 'a0Bxx0000000002AAA';
const T3 = 'a0Bxx0000000003AAA';
const T4 = 'a0Bxx0000000004AAA';

/** A value as the fake compares it: an id by its first fifteen characters, as SOQL takes either form. */
function heldAs(value: unknown): string {
  const text = String(value);
  return /^[A-Za-z0-9]{18}$/.test(text) ? text.slice(0, 15).toLowerCase() : text.toLowerCase();
}

/**
 * A target that answers the key reads as the org does: the IN lists of the
 * WHERE compared in any case for text, an id in either form, a statement on
 * a field the target cannot filter refused with the org's words.
 */
function fakeTarget(
  records: Array<Record<string, unknown>>,
  options: { unfilterable?: string[] } = {},
): {
  query: (soql: string) => Promise<Array<Record<string, unknown>>>;
  statements: string[];
} {
  const statements: string[] = [];
  const query = (soql: string): Promise<Array<Record<string, unknown>>> => {
    statements.push(soql);
    const where = /WHERE (.*)$/.exec(soql)?.[1] ?? '';
    const clauses = where.split(' AND ').map((clause) => {
      const match = /^(\w+) IN \((.*)\)$/.exec(clause);
      if (!match) throw new Error(`unread clause ${clause}`);
      const values = [...match[2].matchAll(/'((?:[^'\\]|\\.)*)'|([^,\s]+)/g)].map((m) =>
        heldAs(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]),
      );
      return { field: match[1], values: new Set(values) };
    });
    for (const { field } of clauses) {
      if (options.unfilterable?.includes(field)) {
        return Promise.reject(
          new Error(`INVALID_FIELD: field '${field}' can not be filtered in a query call`),
        );
      }
    }
    return Promise.resolve(
      records.filter((record) =>
        clauses.every(({ field, values }) => values.has(heldAs(record[field]))),
      ),
    );
  };
  return { query, statements };
}

const CODE: MatchKeyField[] = [{ name: 'ProductCode', kind: 'text' }];

describe('resolveMatchKeys', () => {
  it('finds a record whose text key the target holds in another case', async () => {
    const target = fakeTarget([{ Id: T4, ProductCode: 'W67FA7-04' }]);

    const resolved = await resolveMatchKeys({
      objectApiName: 'Product2',
      fields: CODE,
      rows: [{ ProductCode: 'w67fa7-04' }, { ProductCode: 'W67FA7-05' }],
      query: target.query,
    });

    expect(resolved.rows).toEqual<MatchKeyRowOutcome[]>([{ found: T4 }, { notFound: true }]);
    expect(resolved.counts).toMatchObject({ found: 1, notFound: 1, ambiguous: 0 });
    expect(target.statements).toEqual([
      "SELECT Id, ProductCode FROM Product2 WHERE ProductCode IN ('w67fa7-04', 'W67FA7-05')",
    ]);
  });

  it('narrows a key of five fields by as many of them as one address holds, and compares the rest itself', async () => {
    // A hundred and fifty ids in each of five fields: named together they passed what
    // an org answers, and the read was refused, the object with it.
    const fields: MatchKeyField[] = ['A__c', 'B__c', 'C__c', 'D__c', 'E__c'].map((name) => ({
      name,
      kind: 'reference',
    }));
    const idOf = (field: number, n: number): string => `a0${field}000000000${100 + n}AAA`;
    const rows = Array.from({ length: 150 }, (_, n) =>
      Object.fromEntries(fields.map(({ name }, field) => [name, idOf(field, n)])),
    );
    const other = { ...rows[1], E__c: idOf(4, 500) };
    const target = fakeTarget([
      { Id: T1, ...rows[0] },
      { Id: T2, ...other },
    ]);

    const resolved = await resolveMatchKeys({
      objectApiName: 'Site__c',
      fields,
      rows,
      query: target.query,
    });

    expect(resolved.rows.slice(0, 2)).toEqual([{ found: T1 }, { notFound: true }]);
    expect(target.statements).toHaveLength(1);
    expect(encodeURIComponent(target.statements[0]).length).toBeLessThanOrEqual(14_000);
    expect(target.statements[0]).toContain(' AND B__c IN (');
    expect(target.statements[0]).not.toContain(' AND E__c IN (');
  });

  it('refuses a key two target records hold, and writes over neither', async () => {
    const target = fakeTarget([
      { Id: T1, ProductCode: 'W67FA7-03' },
      { Id: T2, ProductCode: 'w67fa7-03' },
    ]);

    const resolved = await resolveMatchKeys({
      objectApiName: 'Product2',
      fields: CODE,
      rows: [{ ProductCode: 'W67FA7-03' }],
      query: target.query,
    });

    expect(resolved.rows[0]).toMatchObject({ refused: 'MATCH_KEY_AMBIGUOUS' });
    const message = 'message' in resolved.rows[0] ? resolved.rows[0].message : '';
    expect(message).toContain('ProductCode');
    expect(message).toContain('2 Product2 records');
    // No value read from either org is said.
    expect(message).not.toMatch(/W67FA7/i);
    expect(resolved.counts.ambiguous).toBe(1);
  });

  it('refuses every row of a key two rows of the write hold, and reads nothing for them', async () => {
    const target = fakeTarget([{ Id: T1, ProductCode: 'W67FA7-05' }]);

    const resolved = await resolveMatchKeys({
      objectApiName: 'Product2',
      fields: CODE,
      rows: [{ ProductCode: 'W67FA7-05' }, { ProductCode: 'w67fa7-05' }, { ProductCode: 'A' }],
      query: target.query,
    });

    expect(resolved.rows.slice(0, 2)).toEqual([
      expect.objectContaining({ refused: 'MATCH_KEY_REPEATED' }),
      expect.objectContaining({ refused: 'MATCH_KEY_REPEATED' }),
    ]);
    expect(resolved.rows[2]).toEqual({ notFound: true });
    expect(resolved.counts.repeated).toBe(2);
    expect(target.statements.join(' ')).not.toMatch(/W67FA7-05/i);
  });

  it('refuses a row whose key field is empty as written, naming the field', async () => {
    const target = fakeTarget([]);

    const resolved = await resolveMatchKeys({
      objectApiName: 'Product2',
      fields: CODE,
      rows: [{ ProductCode: null }, {}, { ProductCode: '   ' }],
      query: target.query,
    });

    for (const row of resolved.rows) {
      expect(row).toMatchObject({ refused: 'MATCH_KEY_EMPTY' });
      expect('message' in row ? row.message : '').toContain('ProductCode is empty');
    }
    expect(resolved.counts.empty).toBe(3);
    expect(target.statements).toEqual([]);
    expect(resolved.requests).toBe(0);
  });

  it('says of an account its kind leaves without the key which key finds it, and of no other', async () => {
    const target = fakeTarget([]);
    const resolved = await resolveMatchKeys({
      objectApiName: 'Account',
      fields: [
        { name: 'Name', kind: 'text' },
        { name: 'Tier__pc', kind: 'text' },
      ],
      // As the run writes them: a person account without its Name, a business
      // account without the fields of a person, and one with a tier left empty.
      rows: [
        { LastName: 'Doe', Tier__pc: 'Gold' },
        { Name: 'Acme' },
        { Name: 'Acme', LastName: 'Doe', Tier__pc: null },
      ],
      query: target.query,
    });

    const messages = resolved.rows.map((row) => ('message' in row ? row.message : ''));
    expect(messages[0]).toContain('MATCH_KEY_EMPTY: Name is empty as the run writes it');
    expect(messages[0]).toContain('Salesforce computes the Name of a person account');
    expect(messages[0]).toContain('IsPersonAccount = true');
    expect(messages[0]).toContain('PersonEmail, or on LastName and FirstName');
    expect(messages[1]).toContain('Only a person account holds that field');
    expect(messages[1]).toContain('IsPersonAccount = false');
    expect(messages[2]).not.toContain('IsPersonAccount');
    // The three are one count: the outcome says how many keys were empty.
    expect(resolved.counts.empty).toBe(3);

    const simulated = matchKeySimulatedRefusals(
      'Account',
      [{ name: 'Name', kind: 'text' }],
      resolved.rows,
      'upsert',
    );
    expect([...simulated.refusedAt]).toEqual([0, 1, 2]);
    expect(simulated.refusedFor.map(({ code, rows }) => [code, rows])).toEqual([
      ['MATCH_KEY_EMPTY', 1],
      ['MATCH_KEY_EMPTY', 1],
      ['MATCH_KEY_EMPTY', 1],
    ]);
    expect(simulated.notes[0]).toContain('1 record(s) are person accounts');
    expect(simulated.notes[1]).toContain('1 record(s) are business accounts');
    expect(simulated.notes[2]).not.toContain('IsPersonAccount');
  });

  it('compares a lookup by its 18-character id, never a lower-cased 15-character one', async () => {
    // Two ids whose first fifteen characters differ in case alone.
    const upper = 'a0Bxx000000000A';
    const lower = 'a0Bxx000000000a';
    const target = fakeTarget([
      { Id: T1, Product2Id: to18(upper), Pricebook2Id: to18('a0Cxx0000000001') },
    ]);
    const fields: MatchKeyField[] = [
      { name: 'Product2Id', kind: 'reference' },
      { name: 'Pricebook2Id', kind: 'reference' },
    ];

    const resolved = await resolveMatchKeys({
      objectApiName: 'PricebookEntry',
      fields,
      rows: [
        { Product2Id: upper, Pricebook2Id: 'a0Cxx0000000001' },
        { Product2Id: lower, Pricebook2Id: 'a0Cxx0000000001' },
      ],
      query: target.query,
    });

    expect(resolved.rows).toEqual([{ found: T1 }, { notFound: true }]);
  });

  it('writes numbers, checkboxes and dates bare, and compares them by value', async () => {
    const target = fakeTarget([{ Id: T3, Units__c: 12, Active__c: true, Since__c: '2026-01-31' }]);
    const fields: MatchKeyField[] = [
      { name: 'Units__c', kind: 'number' },
      { name: 'Active__c', kind: 'boolean' },
      { name: 'Since__c', kind: 'date' },
    ];

    const resolved = await resolveMatchKeys({
      objectApiName: 'Asset',
      fields,
      rows: [{ Units__c: 12.0, Active__c: true, Since__c: '2026-01-31' }],
      query: target.query,
    });

    expect(resolved.rows).toEqual([{ found: T3 }]);
    expect(target.statements[0]).toBe(
      'SELECT Id, Units__c, Active__c, Since__c FROM Asset WHERE Units__c IN (12) AND ' +
        'Active__c IN (true) AND Since__c IN (2026-01-31)',
    );
  });

  it('finds a number past 2,147,483,647, given as a number or as text, which the org refuses bare', async () => {
    const held = [{ Id: T1, Legacy__c: 900000000001 }];

    const resolved = await resolveMatchKeys({
      objectApiName: 'Account',
      fields: [{ name: 'Legacy__c', kind: 'number' }],
      rows: [{ Legacy__c: '900000000001' }, { Legacy__c: 900000000002 }],
      query: async (soql) => selectFrom(held, parseSoql(soql)),
    });

    expect(resolved.rows).toEqual([{ found: T1 }, { notFound: true }]);
  });

  it('reads 201 values in two statements, and splits long literals at 4,000 characters', async () => {
    const target = fakeTarget([]);
    const many = Array.from({ length: 201 }, (_, at) => ({ ProductCode: `P-${at}` }));

    const counted = await resolveMatchKeys({
      objectApiName: 'Product2',
      fields: CODE,
      rows: many,
      query: target.query,
    });
    expect(target.statements).toHaveLength(2);
    expect(counted.requests).toBe(2);

    const long = fakeTarget([]);
    const wide = Array.from({ length: 30 }, (_, at) => ({
      ProductCode: `${'x'.repeat(250)}${at}`,
    }));
    await resolveMatchKeys({
      objectApiName: 'Product2',
      fields: CODE,
      rows: wide,
      query: long.query,
    });
    expect(long.statements.length).toBeGreaterThan(1);
    for (const statement of long.statements) {
      const list = /IN \((.*)\)$/.exec(statement)?.[1] ?? '';
      expect(list.length).toBeLessThanOrEqual(4_000);
    }
  });

  it('drives the read by the field with the most distinct values', async () => {
    const target = fakeTarget([]);
    const fields: MatchKeyField[] = [
      { name: 'Pricebook2Id', kind: 'reference' },
      { name: 'Product2Id', kind: 'reference' },
      { name: 'CurrencyIsoCode', kind: 'text' },
    ];
    const book = to18('a0Cxx0000000001');
    const rows = ['a01xx0000000001', 'a01xx0000000002', 'a01xx0000000003']
      .map(to18)
      .flatMap((product) =>
        ['USD', 'EUR'].map((CurrencyIsoCode) => ({
          Pricebook2Id: book,
          Product2Id: product,
          CurrencyIsoCode,
        })),
      );

    await resolveMatchKeys({ objectApiName: 'PricebookEntry', fields, rows, query: target.query });

    expect(target.statements).toHaveLength(1);
    expect(target.statements[0]).toMatch(/WHERE Product2Id IN \(/);
    expect(target.statements[0]).toContain(`AND Pricebook2Id IN ('${book}')`);
    expect(target.statements[0]).toContain("AND CurrencyIsoCode IN ('USD', 'EUR')");
  });

  it('matches a composite key on every field, the client comparing the tuples', async () => {
    const target = fakeTarget([
      { Id: T1, Product2Id: 'a01xx0000000001AAA', CurrencyIsoCode: 'USD' },
      { Id: T2, Product2Id: 'a01xx0000000002AAA', CurrencyIsoCode: 'EUR' },
    ]);
    const fields: MatchKeyField[] = [
      { name: 'Product2Id', kind: 'reference' },
      { name: 'CurrencyIsoCode', kind: 'text' },
    ];

    const resolved = await resolveMatchKeys({
      objectApiName: 'PricebookEntry',
      fields,
      rows: [
        { Product2Id: 'a01xx0000000001AAA', CurrencyIsoCode: 'USD' },
        // Both values are held, but never on one record.
        { Product2Id: 'a01xx0000000001AAA', CurrencyIsoCode: 'EUR' },
      ],
      query: target.query,
    });

    expect(resolved.rows).toEqual([{ found: T1 }, { notFound: true }]);
  });

  it('stops between two reads when the run is cancelled', async () => {
    const target = fakeTarget([]);
    const many = Array.from({ length: 450 }, (_, at) => ({ ProductCode: `P-${at}` }));
    let reads = 0;

    await expect(
      resolveMatchKeys({
        objectApiName: 'Product2',
        fields: CODE,
        rows: many,
        query: (soql) => {
          reads++;
          return target.query(soql);
        },
        cancelled: () => reads >= 1,
      }),
    ).rejects.toBeInstanceOf(MatchKeyReadCancelled);
    expect(reads).toBe(1);
  });

  it('passes the org’s refusal of a read on with its words', async () => {
    const target = fakeTarget([], { unfilterable: ['ProductCode'] });

    await expect(
      resolveMatchKeys({
        objectApiName: 'Product2',
        fields: CODE,
        rows: [{ ProductCode: 'A' }],
        query: target.query,
      }),
    ).rejects.toThrow("INVALID_FIELD: field 'ProductCode' can not be filtered");
  });
});

describe('matchKeyRefusedReadMessage', () => {
  const refused = (externalIds?: ReadonlySet<string>): string =>
    matchKeyRefusedReadMessage(
      'Account',
      [{ name: 'Legacy__c', kind: 'number' }],
      new Error('QUERY_TIMEOUT'),
      externalIds,
    );

  it('advises an External ID only for a key that holds none', () => {
    const advice = 'Match it on an External ID field, which the org indexes.';

    expect(refused()).toContain(advice);
    expect(refused(new Set(['other__c']))).toContain(advice);
    expect(refused(new Set(['legacy__c']))).toBe(
      'Account is matched on Legacy__c, and the target org refused the read of its key ' +
        '(QUERY_TIMEOUT). Legacy__c is an External ID field already: run it again once the org ' +
        'answers, or match it on another field. None of its records were sent.',
    );
  });
});

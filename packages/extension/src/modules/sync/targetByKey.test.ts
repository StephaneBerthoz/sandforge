import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { fakeId } from '../../test/sampleSource.js';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../../core/common/wideRead.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { ID_KEY_CHARACTERS, textKeyCharacters } from './syncOverwrites.js';
import { comparedFieldsOf, targetByKey, targetByKeyRequests } from './targetByKey.js';

type Row = Record<string, unknown>;

const field = (name: string, type = 'string'): FieldInfo => ({
  name,
  type,
  queryable: true,
  createable: true,
  isReference: false,
});
const FIELDS = [
  field('Id', 'id'),
  field('Ext_Id__c'),
  field('Name'),
  field('BillingStreet', 'textarea'),
  field('BillingAddress', 'address'),
  field('Place__c', 'location'),
];
/** Six hundred custom fields more: too wide for one statement to name them. */
const WIDE = [
  ...FIELDS,
  ...Array.from({ length: 600 }, (_, n) => field(`Custom_Field_${String(n).padStart(3, '0')}__c`)),
];

const account = (overrides: Partial<SyncObjectConfig> = {}): SyncObjectConfig => ({
  objectApiName: 'Account',
  operation: 'upsert',
  externalIdField: 'Ext_Id__c',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...overrides,
});

/** An org that answers a statement by the literals of its list, and keeps each statement. */
function org(rows: readonly Row[], fields: readonly FieldInfo[] = FIELDS) {
  const statements: string[] = [];
  const read = targetByKey({
    pages: {
      query: async (soql) => {
        statements.push(soql);
        const [, select, key, list] = /^SELECT (.*) FROM \w+ WHERE (\w+) IN \((.*)\)$/.exec(soql)!;
        const named = select.split(', ');
        const wanted = new Set(list.split(', '));
        return {
          done: true,
          records: rows
            .filter((row) => {
              const value = row[key];
              return wanted.has(typeof value === 'number' ? String(value) : `'${String(value)}'`);
            })
            .map((row) =>
              Object.fromEntries(named.filter((name) => name in row).map((n) => [n, row[n]])),
            ),
        };
      },
      queryMore: async () => ({ records: [], done: true }),
    },
    describe: async () => ({ fields }),
  });
  return { read, statements };
}

describe('the target’s records read by the keys of the rows about to be written', () => {
  it('names every field the describe lists but a compound, whatever the filter and the order of the object', async () => {
    const held = { Id: fakeId('001', 9), Ext_Id__c: 'K1', Name: 'Acme', BillingStreet: 'Rue A' };
    const { read, statements } = org([held, { ...held, Id: fakeId('001', 8), Ext_Id__c: 'K2' }]);

    const rows = await read(
      'tgt-org',
      account({ where: "Name = 'Other'", orderBy: 'Name' }),
      'Ext_Id__c',
      ['K1'],
    );

    expect(rows).toEqual([held]);
    expect(statements).toEqual([
      "SELECT Id, Ext_Id__c, Name, BillingStreet FROM Account WHERE Ext_Id__c IN ('K1')",
    ]);
  });

  it('asks nothing for no key', async () => {
    const { read, statements } = org([]);

    expect(await read('tgt-org', account(), 'Ext_Id__c', [])).toEqual([]);
    expect(statements).toEqual([]);
  });

  it('writes a number key bare, as the field compares it', async () => {
    const { read, statements } = org([{ Id: fakeId('001', 9), Ext_Id__c: 12 }]);

    expect(await read('tgt-org', account(), 'Ext_Id__c', [12, 13])).toHaveLength(1);
    expect(statements[0]).toMatch(/ IN \(12, 13\)$/);
  });

  it('writes a number key past 2,147,483,647 with a point, bare refused by the org', async () => {
    const { read, statements } = org([]);

    await read('tgt-org', account(), 'Ext_Id__c', [900000000001, 13]);

    expect(statements[0]).toMatch(/ IN \(900000000001\.0, 13\)$/);
  });

  it('sends as many statements as its price says, of a wide object too', async () => {
    const rows = Array.from({ length: 500 }, (_, n) => ({
      Id: fakeId('001', n + 1),
      Name: `Account ${n}`,
      Custom_Field_599__c: `last ${n}`,
    }));
    const ids = rows.map((row) => row.Id);
    const key = { characters: ID_KEY_CHARACTERS, wide: true };
    for (const fields of [FIELDS, WIDE]) {
      const { read, statements } = org(rows, fields);

      const held = await read('tgt-org', account(), 'Id', ids);

      expect(held).toHaveLength(500);
      if (fields === WIDE) expect(held[499]).toMatchObject({ Custom_Field_599__c: 'last 499' });
      expect(statements).toHaveLength(
        targetByKeyRequests('Account', 500, key, comparedFieldsOf({ fields })),
      );
    }
    expect(targetByKeyRequests('Account', 500, key)).toBe(3);
    expect(targetByKeyRequests('Account', 0, key)).toBe(0);
    // Text keys fill a statement sooner than ids.
    expect(
      targetByKeyRequests('Account', 500, { characters: textKeyCharacters(255), wide: false }),
    ).toBeGreaterThan(30);
  });

  it('keeps each statement within what an org answers when its keys are of accents', async () => {
    const keys = Array.from({ length: 150 }, (_, n) => `é–${'è'.repeat(18)}-${n}`);
    const rows = keys.map((key, n) => ({ Id: fakeId('001', n + 1), Ext_Id__c: key }));
    const { read, statements } = org(rows, WIDE);

    expect(await read('tgt-org', account(), 'Ext_Id__c', keys)).toHaveLength(150);
    for (const soql of statements) {
      expect(uriLength(soql)).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
    }
  });

  it('refuses a key so many records share that the read stops short of them, naming the way out', async () => {
    const page = Array.from({ length: 2_000 }, (_, n) => ({ Id: fakeId('001', n + 1) }));
    const read = targetByKey({
      pages: {
        query: async () => ({ records: page, done: false, nextRecordsUrl: '/next' }),
        queryMore: async () => ({ records: page, done: false, nextRecordsUrl: '/next' }),
      },
      describe: async () => ({ fields: FIELDS }),
    });

    await expect(read('tgt-org', account(), 'Name', ['Acme'])).rejects.toThrow(
      /match the object on a field each record holds a value of its own in/,
    );
  });

  it('stops between two statements once cancelled', async () => {
    const stop = new AbortController();
    const query = vi.fn(async () => {
      stop.abort();
      return { records: [], done: true };
    });
    const read = targetByKey({
      pages: { query, queryMore: query },
      describe: async () => ({ fields: FIELDS }),
      signal: stop.signal,
    });

    const ids = Array.from({ length: 400 }, (_, n) => fakeId('001', n + 1));
    await expect(read('tgt-org', account(), 'Id', ids)).rejects.toThrow('cancelled');
    expect(query).toHaveBeenCalledTimes(1);
  });
});

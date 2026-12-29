import { describe, expect, it } from 'vitest';
import type { SyncObjectConfig, SyncObjectResult } from '@sandforge/shared';
import { fakeId } from '../../test/sampleSource.js';
import {
  createOnlyCompared,
  createOnlyKept,
  createOnlyKeptLines,
  createOnlyReadOf,
  createOnlyReadsFor,
  RecordsStoodFor,
  stoodUnder,
  withCreateOnlyKept,
} from './createOnlyKept.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

/*
 * A detail whose master may not change once it is created, its master named
 * by a lookup, and what else of it the target takes only then: a code, the
 * audit fields a user may be let set, a date and time no two orgs' values are
 * told by.
 */

type Row = Record<string, unknown>;

const once = { createable: true, updateable: false, filterable: true };

const DETAIL = targetWriteFieldsOf({
  name: 'Lot__c',
  createable: true,
  updateable: true,
  fields: [
    { name: 'Id', type: 'id', createable: false, updateable: false },
    { name: 'Ext__c', type: 'string', createable: true, updateable: true, externalId: true },
    { name: 'Quantity__c', type: 'double', createable: true, updateable: true },
    { name: 'Master__c', type: 'reference', referenceTo: ['Account'], ...once },
    { name: 'Origin__c', type: 'string', ...once },
    { name: 'CreatedById', type: 'reference', referenceTo: ['User'], ...once },
    { name: 'Opened__c', type: 'datetime', ...once },
  ],
});

const FIELDS = createOnlyCompared(DETAIL);

const lot = (n: number): string => fakeId('a01', n);
const account = (n: number): string => fakeId('001', n);

/** An org that holds `rows`, by object, and the statements it was sent. */
function orgOf(rows: Readonly<Record<string, readonly Row[]>>) {
  const sent: string[] = [];
  return {
    sent,
    query: async (soql: string): Promise<Row[]> => {
      sent.push(soql);
      const [, object, field, list] = / FROM (\w+) WHERE (\w+) IN \((.+)\)$/.exec(soql) ?? [];
      const keys = new Set((list ?? '').split(', ').map((key) => key.replaceAll("'", '')));
      return (rows[object] ?? []).filter((row) => keys.has(String(row[field])));
    },
  };
}

const keptOf = (
  records: Parameters<typeof createOnlyKept>[0]['records'],
  reads: Parameters<typeof createOnlyKept>[0]['reads'],
) => createOnlyKept({ objectApiName: 'Lot__c', target: DETAIL, fields: FIELDS, records, reads });

describe('createOnlyCompared', () => {
  it('names the fields two orgs can be compared on, but the audit fields and the key', () => {
    expect(FIELDS).toEqual([
      { name: 'Master__c', kind: 'reference' },
      { name: 'Origin__c', kind: 'text' },
    ]);
    expect(createOnlyCompared(DETAIL, ['origin__c']).map(({ name }) => name)).toEqual([
      'Master__c',
    ]);
  });

  it('names none of a target that did not say what may be edited', () => {
    expect(createOnlyCompared(null)).toEqual([]);
    expect(createOnlyCompared({ ...DETAIL, updatable: undefined })).toEqual([]);
  });
});

describe('createOnlyReadOf', () => {
  const lots = (more: Partial<SyncObjectConfig>): SyncObjectConfig => ({
    objectApiName: 'Lot__c',
    operation: 'upsert',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...more,
  });

  it('reads each record of an update and of a write matched on fields, and those an upsert is refused', () => {
    expect(createOnlyReadOf(lots({ operation: 'update' }), DETAIL)).toBe('each');
    expect(createOnlyReadOf(lots({ matchKey: ['Ext__c'] }), DETAIL)).toBe('each');
    expect(createOnlyReadOf(lots({ externalIdField: 'Ext__c' }), DETAIL)).toBe('refused');
  });

  it('reads nothing of an insert, of a delete, or of an object with no such field', () => {
    expect(createOnlyReadOf(lots({ operation: 'insert' }), DETAIL)).toBeUndefined();
    expect(createOnlyReadOf(lots({ operation: 'delete' }), DETAIL)).toBeUndefined();
    const free = { ...DETAIL, updatable: DETAIL.creatable };
    expect(createOnlyReadOf(lots({ operation: 'update' }), free)).toBeUndefined();
  });

  it('counts a statement for two hundred records', () => {
    expect([0, 1, 200, 201].map(createOnlyReadsFor)).toEqual([0, 1, 1, 2]);
  });
});

describe('createOnlyKept', () => {
  it('counts the records the target holds under another master, in either form of an id', async () => {
    const org = orgOf({
      Lot__c: [
        { Id: lot(1), Master__c: account(1), Origin__c: 'north' },
        { Id: lot(2), Master__c: account(1), Origin__c: 'South' },
        { Id: lot(3), Master__c: account(1), Origin__c: null },
      ],
    });

    const kept = await keptOf(
      [
        { key: lot(1), values: { Master__c: account(1).slice(0, 15), Origin__c: 'North' } },
        { key: lot(2), values: { Master__c: account(2), Origin__c: 'South' } },
        { key: lot(3), values: { Master__c: account(2), Origin__c: 'East' } },
      ],
      org,
    );

    expect(kept).toEqual({ records: 2, fields: ['Master__c', 'Origin__c'] });
    expect(org.sent).toHaveLength(1);
  });

  it('counts none when the target holds the same, nothing for a value the source leaves empty', async () => {
    const org = orgOf({
      Lot__c: [{ Id: lot(1), Master__c: account(1), Origin__c: 'given by the target' }],
    });

    expect(
      await keptOf([{ key: lot(1), values: { Master__c: account(1), Origin__c: null } }], org),
    ).toBeUndefined();
    expect(org.sent[0]).not.toContain('Origin__c');
  });

  it('asks nothing for records that carry none of them', async () => {
    const org = orgOf({});

    expect(await keptOf([{ key: lot(1), values: { Quantity__c: 3 } }], org)).toBeUndefined();
    expect(org.sent).toEqual([]);
  });

  it('counts a lookup the run did not settle only at a record the target holds', async () => {
    const org = orgOf({
      Lot__c: [1, 2].map((n) => ({ Id: lot(n), Master__c: account(9) })),
      Account: [{ Id: account(1) }],
    });
    const unsettled = new Set(['Master__c']);

    const kept = await keptOf(
      [
        { key: lot(1), values: { Master__c: account(1) }, unsettled },
        { key: lot(2), values: { Master__c: account(2) }, unsettled },
      ],
      org,
    );

    expect(kept).toEqual({ records: 1, fields: ['Master__c'] });
  });

  it('counts no record it does not find, nor one its key finds twice', async () => {
    const org = orgOf({
      Lot__c: [
        { Ext__c: 'L-1', Master__c: account(1) },
        { Ext__c: 'L-1', Master__c: account(3) },
      ],
    });

    const kept = await createOnlyKept({
      objectApiName: 'Lot__c',
      target: DETAIL,
      fields: FIELDS,
      records: ['L-1', 'L-2'].map((key) => ({ key, values: { Master__c: account(2) } })),
      reads: org,
      by: { name: 'Ext__c', kind: 'text' },
    });

    expect(kept).toBeUndefined();
  });

  it('reads two hundred records a statement, and stops at the cancel', async () => {
    const records = Array.from({ length: 450 }, (_, n) => ({
      key: lot(n + 1),
      values: { Master__c: account(2) },
    }));
    const org = orgOf({
      Lot__c: records.map(({ key }) => ({ Id: key, Master__c: account(1) })),
    });

    expect(await keptOf(records, org)).toEqual({ records: 450, fields: ['Master__c'] });
    const statements = org.sent.length;
    expect(statements).toBe(createOnlyReadsFor(450));

    expect(await keptOf(records, { ...org, cancelled: () => true })).toEqual({
      records: 450,
      fields: ['Master__c'],
      unread: 'the run was cancelled',
    });
    expect(org.sent).toHaveLength(statements);
  });
});

describe('RecordsStoodFor', () => {
  it('names the target record a lookup stands for, and leaves out one it cannot tell', async () => {
    const org = orgOf({
      Account: [
        { Id: account(51), Key__c: 'A-1' },
        { Id: account(52), Key__c: 'A-2' },
        { Id: account(53), Key__c: 'A-2' },
      ],
    });
    const by = { name: 'Key__c', kind: 'text' as const };
    const stood = new RecordsStoodFor(org.query);
    stood.note(account(1), 'Account', by, 'A-1');
    stood.note(account(2), 'Account', by, 'A-2');

    const settled = await stood.settled(
      [1, 2, 3].map((n) => ({ key: lot(n), values: { Master__c: account(n) } })),
      FIELDS,
    );

    expect(settled.map(({ values }) => values)).toEqual([
      { Master__c: account(51) },
      {},
      { Master__c: account(3) },
    ]);
    await stood.settled([{ key: lot(4), values: { Master__c: account(1) } }], FIELDS);
    expect(org.sent).toHaveLength(1);
  });

  it('leaves out a lookup at a record the target could not be asked of', async () => {
    const stood = new RecordsStoodFor(async () => {
      throw new Error('QUERY_TIMEOUT');
    });
    stood.note(account(1), 'Account', { name: 'Key__c', kind: 'text' }, 'A-1');

    expect(stood.unreadOf(['Account'])).toBeUndefined();

    expect(
      await stood.settled([{ key: lot(1), values: { Master__c: account(1) } }], FIELDS),
    ).toEqual([{ key: lot(1), values: {} }]);
    expect(stood.unreadOf(['Lot__c', 'Account'])).toBe('QUERY_TIMEOUT');
    expect(stood.unreadOf(['Lot__c'])).toBeUndefined();
  });

  it('reads the records of an object by the field each is held under', async () => {
    const org = orgOf({
      Account: [
        { Id: account(51), Key__c: 'A-1', Code__c: 'C-9' },
        { Id: account(52), Key__c: 'A-9', Code__c: 'C-2' },
      ],
    });
    const stood = new RecordsStoodFor(org.query);
    stood.note(account(1), 'Account', { name: 'Key__c', kind: 'text' }, 'A-1');
    stood.note(account(2), 'Account', { name: 'Code__c', kind: 'text' }, 'C-2');

    const settled = await stood.settled(
      [1, 2].map((n) => ({ key: lot(n), values: { Master__c: account(n) } })),
      FIELDS,
    );

    expect(settled.map(({ values }) => values)).toEqual([
      { Master__c: account(51) },
      { Master__c: account(52) },
    ]);
  });

  it('is asked by a key a statement can compare, and by no other', () => {
    expect(stoodUnder(DETAIL, 'Ext__c')).toEqual({ name: 'Ext__c', kind: 'text' });
    expect(stoodUnder(DETAIL, 'Opened__c')).toBeUndefined();
    expect(stoodUnder(DETAIL, 'Nowhere__c')).toBeUndefined();
  });
});

describe('what is said of them', () => {
  it('names the fields and counts the records, of a run and of a simulation', () => {
    const kept = { records: 948, fields: ['Master__c'] };

    expect(createOnlyKeptLines(kept)).toEqual([
      "948 record(s) updated, which keep the target's own value of Master__c, not the source's: " +
        'the target takes it only as a record is created, and only a record deleted there and ' +
        "created again has the source's.",
    ]);
    expect(createOnlyKeptLines(kept, true)[0]).toMatch(
      /^948 record\(s\) would be updated and keep/,
    );
    expect(createOnlyKeptLines(undefined)).toEqual([]);
  });

  it('says a target that could not be read', () => {
    expect(
      createOnlyKeptLines({ records: 3, fields: ['Master__c'], unread: 'ECONNRESET' }),
    ).toEqual([
      '3 record(s) updated without Master__c, which the target takes only as a record is ' +
        'created; whether it holds another value there could not be read (ECONNRESET).',
    ]);
  });

  it('leaves a result without any as it was', () => {
    const result: Pick<SyncObjectResult, 'objectApiName' | 'createOnlyKept'> = {
      objectApiName: 'Lot__c',
    };
    expect(withCreateOnlyKept(result, undefined)).toBe(result);
    expect(withCreateOnlyKept(result, { records: 1, fields: ['Master__c'] })).toEqual({
      ...result,
      createOnlyKept: { records: 1, fields: ['Master__c'] },
    });
  });
});

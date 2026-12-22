import { describe, expect, it } from 'vitest';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { findByKeys, type KeyedLookupReads } from './keyedLookup.js';

type Row = Record<string, unknown>;

/** A target holding `rows` of one object, read as an org reads SOQL. */
function holding(rows: Row[]): KeyedLookupReads & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    query: async (soql) => {
      asked.push(soql);
      const statement = parseSoql(soql);
      return selectFrom(rows, statement).map((row) =>
        Object.fromEntries((statement.columns ?? []).map((c) => [c, row[c] ?? null])),
      );
    },
  };
}

const ATLAS_1 = '001000000000001AAA';
const ATLAS_2 = '001000000000002AAA';
const atlas = (referenceId: string) => ({ referenceId, fields: { Name: 'Atlas' } });

describe('findByKeys', () => {
  it('gives each record under one key a target record of its own, in referenceId and Id order', async () => {
    const target = holding([
      { Id: ATLAS_2, Name: 'Atlas' },
      { Id: ATLAS_1, Name: 'Atlas' },
    ]);

    const found = await findByKeys(
      target,
      'Account',
      ['Name'],
      [atlas('Account-000002'), atlas('Account-000001'), atlas('Account-000003')],
      new Map(),
    );

    expect([...found]).toEqual([
      ['Account-000001', ATLAS_1],
      ['Account-000002', ATLAS_2],
    ]);
  });

  it('gives back first the record an earlier load wrote for each', async () => {
    const found = await findByKeys(
      holding([
        { Id: ATLAS_1, Name: 'Atlas' },
        { Id: ATLAS_2, Name: 'Atlas' },
      ]),
      'Account',
      ['Name'],
      [atlas('Account-000001'), atlas('Account-000002')],
      new Map(),
      new Map([['Account-000001', ATLAS_2.slice(0, 15)]]),
    );

    expect(found.get('Account-000001')).toBe(ATLAS_2);
    expect(found.get('Account-000002')).toBe(ATLAS_1);
  });

  it('gives no record another record of the load holds already, and asks nothing of an empty key', async () => {
    const target = holding([{ Id: ATLAS_1, Name: 'Atlas' }]);

    const found = await findByKeys(
      target,
      'Account',
      ['Name'],
      [atlas('Account-000002'), { referenceId: 'Account-000003', fields: { Name: '' } }],
      new Map([['Account-000001', ATLAS_1]]),
    );

    expect(found.size).toBe(0);
    expect(target.asked).toEqual(["SELECT Id, Name FROM Account WHERE (Name = 'Atlas')"]);
  });
});

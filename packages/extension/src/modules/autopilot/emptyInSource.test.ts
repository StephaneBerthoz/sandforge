import { describe, expect, it } from 'vitest';
import { fitConnection, fitOrg } from '../../test/fitOrg';
import type { LargeOrgRow } from '../../test/largeOrg';
import { mayBeEmpty, readEmptyInSource, type FieldToCount } from './emptyInSource.js';
import { planRowsOf, ROWS_READ_AHEAD } from './planRows.js';
import type { FieldDescribeResult, SchemaScanResult } from './SchemaScanner.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const key = (prefix: string, n: number): string => id(prefix, n).slice(0, 15);
const PARENT: FieldToCount = { field: 'ParentId', type: 'reference' };
const LICENCE: FieldToCount = { field: 'Licence__c', type: 'reference' };

/** Five accounts, the first, the third and the fifth with no parent. */
const ACCOUNTS: LargeOrgRow[] = [1, 2, 3, 4, 5].map((n) => ({
  Id: id('001', n),
  Name: `A${n}`,
  ParentId: n % 2 === 0 ? id('001', 1) : null,
}));

/** What is read of `name` for `fields`, of a plan over `rows`. */
async function read(
  rows: Record<string, LargeOrgRow[]>,
  name: string,
  fields: readonly FieldToCount[],
  over: Partial<SchemaScanResult> & {
    /** What the source answers a statement instead of its rows: an error it refuses it with. */
    refuses?: (soql: string) => string | undefined;
  } = {},
) {
  const source = fitConnection(fitOrg(rows));
  const { refuses, ...scanned } = over;
  const scan = {
    recordCounts: new Map([[name, rows[name].length]]),
    parentIds: new Map(),
    personAccounts: new Map(),
    scope: {} as SchemaScanResult['scope'],
    ...scanned,
  };
  const sent: string[] = [];
  const reader = planRowsOf(
    {
      query: async (soql) => {
        sent.push(soql);
        const refusal = refuses?.(soql);
        if (refusal !== undefined) throw new Error(refusal);
        return source.conn.query(soql);
      },
    },
    scan,
  );
  const found = await readEmptyInSource(reader, scan, new Map([[name, fields]]));
  return { empty: found.get(name), sent };
}

describe('mayBeEmpty', () => {
  const of = (field: Partial<FieldDescribeResult> & { cascadeDelete?: boolean }): boolean =>
    mayBeEmpty({
      name: 'Level__c',
      type: 'string',
      nillable: true,
      ...field,
    } as FieldDescribeResult);

  it('says so of an optional field, and of one of the user’s own made required after its records', () => {
    expect(of({ name: 'Industry' })).toBe(true);
    expect(of({ nillable: false })).toBe(true);
    expect(of({ name: 'Level__pc', nillable: false })).toBe(true);
  });

  it('says no of a standard field the source requires, of a master-detail lookup and of a checkbox', () => {
    expect(of({ name: 'LastName', nillable: false })).toBe(false);
    expect(of({ type: 'reference', nillable: false, cascadeDelete: true })).toBe(false);
    expect(of({ type: 'boolean' })).toBe(false);
  });
});

describe('readEmptyInSource', () => {
  it('counts the records of a table that leave the field empty, and reads which', async () => {
    const { empty, sent } = await read({ Account: ACCOUNTS }, 'Account', [PARENT]);

    expect(empty).toEqual({
      fields: [{ objectApiName: 'Account', ...PARENT, reason: 'emptyInSource', records: 3 }],
      ids: new Set([key('001', 1), key('001', 3), key('001', 5)]),
    });
    expect(sent).toEqual([
      'SELECT COUNT() FROM Account WHERE ParentId = null',
      'SELECT Id FROM Account WHERE ParentId = null ORDER BY Id',
    ]);
  });

  it('says nothing of a field every record holds, for one count', async () => {
    const { empty, sent } = await read({ Account: ACCOUNTS }, 'Account', [
      { field: 'Name', type: 'string' },
    ]);

    expect(empty).toBeUndefined();
    expect(sent).toHaveLength(1);
  });

  it('counts, of a table cut to its first records by Id, those the run copies alone', async () => {
    const { empty } = await read({ Account: ACCOUNTS }, 'Account', [PARENT], {
      recordCounts: new Map([['Account', 2]]),
      scope: {
        cutShort: [{ objectApiName: 'Account', copied: 2, total: 5 }],
      } as unknown as SchemaScanResult['scope'],
    });

    expect(empty?.fields).toMatchObject([{ records: 1 }]);
    expect([...(empty?.ids ?? [])]).toEqual([key('001', 1)]);
  });

  it('reads by their ids the records a plan reads by id, all the fields at once', async () => {
    const { empty, sent } = await read(
      { Account: ACCOUNTS },
      'Account',
      [PARENT, { field: 'Name', type: 'string' }],
      { parentIds: new Map([['Account', [id('001', 2), id('001', 3)]]]) },
    );

    expect(empty?.fields).toMatchObject([{ field: 'ParentId', records: 1 }]);
    expect([...(empty?.ids ?? [])]).toEqual([key('001', 3)]);
    expect(sent).toHaveLength(1);
  });

  it('asks a person account’s field of person accounts alone', async () => {
    const accounts = ACCOUNTS.map((row, at) => ({ ...row, IsPersonAccount: at === 0 }));
    const { empty, sent } = await read(
      { Account: accounts },
      'Account',
      [{ ...PARENT, personAccountsOnly: true }],
      { personAccounts: new Map([['Account', 1]]) },
    );

    // The two companies' accounts with no parent go in without it.
    expect(empty?.fields).toMatchObject([{ records: 1, personAccountsOnly: true }]);
    expect(sent[0]).toContain('ParentId = null AND IsPersonAccount = true');
  });

  it('leaves out the contacts of person accounts, which the platform writes', async () => {
    const contacts = [1, 2, 3].map((n) => ({
      Id: id('003', n),
      Licence__c: n === 3 ? id('a03', 1) : null,
      IsPersonAccount: n === 1,
    }));
    const { empty } = await read({ Contact: contacts }, 'Contact', [LICENCE], {
      personAccounts: new Map([['Contact', 1]]),
    });

    expect([...(empty?.ids ?? [])]).toEqual([key('003', 2)]);
  });

  it('reads the records themselves for a field no condition may name', async () => {
    const { empty } = await read({ Account: ACCOUNTS }, 'Account', [PARENT], {
      refuses: (soql) =>
        soql.includes('WHERE') ? "field 'ParentId' can not be filtered in a query call" : undefined,
    });

    expect(empty?.fields).toMatchObject([{ records: 3 }]);
    expect(empty?.unread).toBeUndefined();
  });

  it('gives what it counted, and why, when the source will not say which records', async () => {
    const { empty } = await read({ Account: ACCOUNTS }, 'Account', [PARENT], {
      refuses: (soql) => (soql.includes('COUNT()') ? undefined : 'QUERY_TIMEOUT'),
    });

    expect(empty?.fields).toMatchObject([{ reason: 'emptyInSource', records: 3 }]);
    expect(empty?.unread).toEqual({ why: 'QUERY_TIMEOUT', atLeast: 3 });

    // Not even counted: any of them, and none for sure.
    const { empty: uncounted } = await read({ Account: ACCOUNTS }, 'Account', [PARENT], {
      refuses: () => 'QUERY_TIMEOUT',
    });
    expect(uncounted?.fields).toMatchObject([{ reason: 'emptyNotRead', records: 5 }]);
    expect(uncounted?.unread).toEqual({ why: 'QUERY_TIMEOUT', atLeast: 0 });
  });

  it('finds the few empty ones of a table past what it reads whole', async () => {
    const { empty } = await read({ Account: ACCOUNTS }, 'Account', [PARENT], {
      recordCounts: new Map([['Account', ROWS_READ_AHEAD + 1]]),
    });

    expect(empty?.fields).toMatchObject([{ records: 3 }]);
    expect(empty?.unread).toBeUndefined();
  });
});

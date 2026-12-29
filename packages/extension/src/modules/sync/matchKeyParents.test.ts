import { describe, it, expect, vi } from 'vitest';
import { parentReadsOf, refuseParentsNotHeld } from './matchKeyParents.js';
import {
  MatchKeyReadCancelled,
  type MatchKeyResolution,
  type MatchKeyRowOutcome,
} from './syncMatchKeys.js';
import type { MatchKeyField } from './targetWriteFields.js';

const idOf = (prefix: string, n: number) => `${prefix}SR${String(n).padStart(10, '0')}AAA`;
const A = (n: number) => idOf('001', n);

const KEY: MatchKeyField[] = [
  { name: 'AccountId', kind: 'reference' },
  { name: 'LastName', kind: 'text' },
];
const describing = (objects: string[], field = 'AccountId') => ({
  references: new Set([field, 'RecordTypeId']),
  fields: [
    { name: field, referenceTo: objects },
    { name: 'RecordTypeId', referenceTo: ['RecordType'] },
  ],
});

function resolved(rows: MatchKeyRowOutcome[]): MatchKeyResolution {
  const notFound = rows.filter((row) => 'notFound' in row).length;
  return {
    rows,
    counts: { found: rows.length - notFound, notFound, ambiguous: 0, repeated: 0, empty: 0 },
    requests: 1,
  };
}

/** A target that holds `held`, and answers a statement by the ids it names. */
const holding = (...held: string[]) =>
  vi.fn(async (soql: string): Promise<unknown[]> =>
    held.filter((id) => soql.includes(`'${id}'`)).map((Id) => ({ Id })),
  );

describe('refuseParentsNotHeld', () => {
  it('asks only of the lookups the run did not settle, of the rows its key found no record for', async () => {
    const query = holding(A(1));
    const rows = [1, 2, 3, 4].map((n) => ({ AccountId: A(n), LastName: `L${n}` }));

    const answer = await refuseParentsNotHeld({
      objectApiName: 'Contact',
      fields: KEY,
      rows,
      settled: [new Set(), new Set(), new Set(['AccountId']), new Set()],
      target: describing(['Account']),
      resolution: resolved([
        { notFound: true },
        { notFound: true },
        { notFound: true },
        { found: '003TG0000000004AAA' },
      ]),
      query,
    });

    expect(query.mock.calls).toEqual([
      [`SELECT Id FROM Account WHERE Id IN ('${A(1)}', '${A(2)}')`],
    ]);
    expect(answer.rows).toEqual([
      { notFound: true },
      {
        refused: 'MATCH_KEY_PARENT_NOT_FOUND',
        field: 'AccountId',
        message: expect.stringMatching(
          /names by AccountId a Account record the target does not hold.*Copy the Account record in the same run, or take AccountId out of the key\. Not written\.$/,
        ),
      },
      { notFound: true },
      { found: '003TG0000000004AAA' },
    ]);
    expect(answer.counts).toMatchObject({ found: 1, notFound: 2, parentNotFound: 1 });
    expect(answer.requests).toBe(2);
  });

  it('leaves in a row whose parent the target would not say, for the target to refuse', async () => {
    const before = resolved([{ notFound: true }]);
    const answer = await refuseParentsNotHeld({
      objectApiName: 'Contact',
      fields: KEY,
      rows: [{ AccountId: A(1), LastName: 'L' }],
      settled: [new Set()],
      target: describing(['Account']),
      resolution: before,
      query: async () => {
        throw new Error('QUERY_TIMEOUT: your query request was running for too long');
      },
    });

    expect(answer.rows).toEqual(before.rows);
    expect(answer.counts).toEqual(before.counts);
  });

  it('asks nothing of a key with no lookup, or of a record type, which the run maps itself', async () => {
    const query = holding();
    for (const fields of [[KEY[1]], [{ name: 'RecordTypeId', kind: 'reference' as const }]]) {
      const before = resolved([{ notFound: true }]);
      const answer = await refuseParentsNotHeld({
        objectApiName: 'Contact',
        fields,
        rows: [{ RecordTypeId: idOf('012', 1), LastName: 'L' }],
        settled: [new Set()],
        target: describing(['Account']),
        resolution: before,
        query,
      });
      expect(answer).toEqual(before);
    }
    expect(query).not.toHaveBeenCalled();
  });

  describe('of a lookup that names many objects', () => {
    const WHAT = ['Account', 'Asset', 'Campaign', 'Case', 'Contract', 'Site__c'];
    const input = {
      objectApiName: 'Task',
      fields: [{ name: 'WhatId', kind: 'reference' as const }],
      rows: [{ WhatId: A(1) }, { WhatId: idOf('a0S', 1) }, { WhatId: idOf('a0Q', 1) }],
      settled: [new Set<string>(), new Set<string>(), new Set<string>()],
      target: describing(WHAT, 'WhatId'),
    };
    const none = () => resolved([{ notFound: true }, { notFound: true }, { notFound: true }]);

    it('asks each id of the object its prefix is of, and of none when no object of the target has it', async () => {
      const held = holding(A(1));
      const query = vi.fn(async (soql: string) =>
        soql.includes('FROM EntityDefinition')
          ? [
              { QualifiedApiName: 'User', KeyPrefix: '005' },
              { QualifiedApiName: 'Account', KeyPrefix: '001' },
              { QualifiedApiName: 'Site__c', KeyPrefix: 'a0S' },
              // The org compares the prefixes asked in any case.
              { QualifiedApiName: 'Asset', KeyPrefix: 'A0Q' },
            ]
          : held(soql),
      );

      const answer = await refuseParentsNotHeld({ ...input, resolution: none(), query });

      expect(query.mock.calls.map(([soql]) => soql)).toEqual([
        'SELECT QualifiedApiName, KeyPrefix FROM EntityDefinition ' +
          "WHERE KeyPrefix IN ('005', '001', 'a0S', 'a0Q')",
        `SELECT Id FROM Account WHERE Id IN ('${A(1)}')`,
        `SELECT Id FROM Site__c WHERE Id IN ('${idOf('a0S', 1)}')`,
      ]);
      expect(answer.rows.map((row) => 'refused' in row)).toEqual([false, true, true]);
    });

    it('asks each id of every object when the target does not say what the prefixes are of', async () => {
      for (const refused of [true, false]) {
        const held = holding(A(1));
        const query = vi.fn(async (soql: string) => {
          if (!soql.includes('FROM EntityDefinition')) return held(soql);
          if (refused) throw new Error('INVALID_FIELD: KeyPrefix can not be filtered');
          return [];
        });

        const answer = await refuseParentsNotHeld({ ...input, resolution: none(), query });

        expect(held).toHaveBeenCalledTimes(WHAT.length);
        expect(answer.rows.map((row) => 'refused' in row)).toEqual([false, true, true]);
      }
    });
  });

  it('stops between two reads when the run is cancelled', async () => {
    const query = holding();
    const rows = Array.from({ length: 201 }, (_, n) => ({ AccountId: A(n), LastName: 'L' }));
    await expect(
      refuseParentsNotHeld({
        objectApiName: 'Contact',
        fields: KEY,
        rows,
        settled: rows.map(() => new Set<string>()),
        target: describing(['Account']),
        resolution: resolved(rows.map(() => ({ notFound: true }))),
        query,
        cancelled: () => query.mock.calls.length > 0,
      }),
    ).rejects.toBeInstanceOf(MatchKeyReadCancelled);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('parentReadsOf', () => {
  it('counts a statement for two hundred rows and each object, one for the prefixes past five', () => {
    const lookups = [
      { field: 'AccountId', referenceTo: ['Account'] },
      { field: 'OwnerId', referenceTo: ['User', 'Group'] },
      { field: 'WhatId', referenceTo: ['A', 'B', 'C', 'D', 'E', 'F'] },
      { field: 'RecordTypeId', referenceTo: ['RecordType'] },
    ];
    expect(parentReadsOf(201, ['accountid', 'LastName'], lookups)).toBe(2);
    expect(parentReadsOf(201, ['OwnerId', 'RecordTypeId'], lookups)).toBe(4);
    expect(parentReadsOf(201, ['WhatId'], lookups)).toBe(3);
    expect(parentReadsOf(0, ['AccountId'], lookups)).toBe(0);
    expect(parentReadsOf(10, ['LastName'])).toBe(0);
  });
});

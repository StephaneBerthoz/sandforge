import { describe, expect, it, vi } from 'vitest';
import { directRelationsOfTheTables, relationsAtTheGate } from './relationsAtTheGate.js';

const [READ, ELSEWHERE, OUTSIDE] = [1, 2, 3].map((n) => `00100000000000${n}AAA`);
const [OWN, ALONE, WRITTEN] = [1, 2, 3].map((n) => `00300000000000${n}AAA`);
const relation = (Id: string, ContactId: string, AccountId: string) => ({
  Id,
  ContactId,
  AccountId,
});

/** A clone of two accounts and the contact of the first, which is related to both. */
const objects = (contact: Record<string, unknown> = {}) => [
  { objectApiName: 'Account', rows: [{ Id: READ }, { Id: ELSEWHERE }] },
  { objectApiName: 'Contact', rows: [{ Id: OWN, AccountId: READ, ...contact }] },
  {
    objectApiName: 'AccountContactRelation',
    rows: [relation('own', OWN, READ), relation('other', OWN, ELSEWHERE)],
  },
];

type Run = Parameters<typeof relationsAtTheGate>[1];

function aRun(config: Partial<Run['config']> = {}, held: Record<string, string> = {}): Run {
  return {
    targetOrgId: 'tgt',
    remapper: { get: (id: string) => held[id] },
    idsRead: new Set([READ, ELSEWHERE, OWN, ALONE]),
    config: {
      referenceFallback: 'nullify',
      expandOrphanParents: false,
      upsertMode: 'off',
      fieldMappings: {},
      fieldExclusions: {},
      ...config,
    },
  };
}

const fields = async () => ({ ok: true as const, sets: { fields: [{ name: 'LastName' }] } });
const nobody = { queryRecords: async () => [] };

/** The relations still counted, by id, and those said written by the platform. */
async function countedOf(
  given: ReturnType<typeof objects>,
  run: Run,
  target: Parameters<typeof relationsAtTheGate>[3] = nobody,
) {
  const last = (await relationsAtTheGate(given, run, fields, target)).at(-1);
  return [last?.rows.map(({ Id }) => Id), last?.leftOut?.byThePlatform];
}

describe('the relations of contacts a gate counts', () => {
  it('are those with another account: the platform writes the one with its own', async () => {
    expect(await countedOf(objects(), aRun())).toEqual([['other'], 1]);
    // Upserted, the contact is given that account as well.
    expect(await countedOf(objects(), aRun({ upsertMode: 'auto' }))).toEqual([['other'], 1]);
  });

  it('are all of them where the platform writes none: the contact goes in without that account', async () => {
    const all = [['own', 'other'], undefined];
    expect(await countedOf(objects({ AccountId: null }), aRun())).toEqual(all);
    const left = { fieldExclusions: { Contact: ['AccountId'] } };
    expect(await countedOf(objects(), aRun(left))).toEqual(all);
    const renamed = { fieldMappings: { Contact: { AccountId: 'Former__c' } } };
    expect(await countedOf(objects(), aRun(renamed))).toEqual(all);
    // Outside the run, the account may come with the relation, after the contact.
    const fetched = aRun({ expandOrphanParents: true });
    expect(await countedOf(objects({ AccountId: OUTSIDE }), fetched)).toEqual(all);
  });

  it('are, of a contact a part before this one wrote, those the target does not hold', async () => {
    const there = { [WRITTEN]: '003T', [READ]: '001T', [ELSEWHERE]: '001U' };
    const given = objects();
    given[2].rows = [relation('own', WRITTEN, READ), relation('other', WRITTEN, ELSEWHERE)];
    const queryRecords = vi.fn(async () => [{ Id: '07kT', ContactId: '003T', AccountId: '001T' }]);

    expect(await countedOf(given, aRun({}, there), { queryRecords })).toEqual([['other'], 1]);
    expect(queryRecords).toHaveBeenCalledExactlyOnceWith(
      'tgt',
      expect.stringMatching(/FROM AccountContactRelation WHERE IsDirect = true AND ContactId IN/),
    );

    const refuses = { queryRecords: () => Promise.reject(new Error('no')) };
    expect(await countedOf(given, aRun({}, there), refuses)).toEqual([['own', 'other'], undefined]);
  });
});

describe('the relations of contacts the gate of a run read page by page counts', () => {
  const table = (objectApiName: string, rows: number) => ({ objectApiName, counted: { rows } });
  const run = (config: Parameters<typeof directRelationsOfTheTables>[2]['config'] = {}) => ({
    sourceOrgId: 'src',
    config,
  });
  const IN_PART: ReadonlySet<string> = new Set();

  it('leave out the direct ones the source counts, under the filters of the contacts and the accounts', async () => {
    const tables = [table('Contact', 5), table('AccountContactRelation', 7)];
    const countRecords = vi.fn(async () => 5);
    const filters = {
      Contact: "Title = 'CTO'",
      Account: "Industry = 'Energy'",
      AccountContactRelation: 'IsActive = true',
    };

    const asked = await directRelationsOfTheTables(
      tables,
      IN_PART,
      run({ objectSoqlFilters: filters }),
      { countRecords },
    );

    expect(asked).toBe(1);
    expect(tables[1]).toMatchObject({ counted: { rows: 2 }, leftOut: { byThePlatform: 5 } });
    expect(countRecords).toHaveBeenCalledExactlyOnceWith(
      'src',
      'SELECT COUNT() FROM AccountContactRelation WHERE (IsActive = true) AND ' +
        "ContactId IN (SELECT Id FROM Contact WHERE Title = 'CTO') AND " +
        "AccountId IN (SELECT Id FROM Account WHERE Industry = 'Energy') AND IsDirect = true",
    );
  });

  it('leave none out where the source would not count, or a table is read in part', async () => {
    const tables = [table('Contact', 5), table('AccountContactRelation', 7)];
    const refused = { countRecords: () => Promise.reject(new Error('no')) };
    expect(await directRelationsOfTheTables(tables, IN_PART, run(), refused)).toBe(1);

    const countRecords = vi.fn(async () => 5);
    const part = new Set(['Contact']);
    expect(await directRelationsOfTheTables(tables, part, run(), { countRecords })).toBe(0);
    expect(countRecords).not.toHaveBeenCalled();
    expect(tables[1]).toEqual(table('AccountContactRelation', 7));
  });
});

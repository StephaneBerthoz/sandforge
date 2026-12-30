import { describe, expect, it, vi } from 'vitest';
import { ContactsLeftOut, readsToTellOf, type ContactsOfARun } from './contactsLeftOut.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const HOME = id('001', 1);
const ELSEWHERE = id('001', 2);
const PARTNER = id('003', 1);
const relation = (contact: string, account = HOME) => ({
  Id: id('07k', 1),
  ContactId: contact,
  AccountId: account,
});

const run = (over: Partial<ContactsOfARun['config']> = {}, inTarget: string[] = [HOME]) =>
  ({
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    config: { upsertMode: 'off', fieldExclusions: {}, fieldMappings: {}, ...over },
    remapper: { get: (sourceId) => (inTarget.includes(sourceId) ? 'T' : undefined) },
  }) satisfies ContactsOfARun;

/** Two orgs: the contacts of the source, and the last names the target holds. */
function orgs(
  contacts: Record<string, unknown>[],
  { names = [], unique = [] }: { names?: string[]; unique?: string[] } = {},
) {
  const asked: string[] = [];
  return {
    asked,
    describeFields: vi.fn(async (_org: string) =>
      ['Id', 'AccountId', 'LastName', ...unique].map((name) => ({
        name,
        unique: unique.includes(name),
      })),
    ),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      asked.push(`${org}: ${soql}`);
      if (org === 'src') return contacts.filter((row) => soql.includes(String(row['Id'])));
      return names
        .filter((name) => soql.toLowerCase().includes(`'${name.toLowerCase()}'`))
        .map((LastName) => ({ LastName }));
    }),
  };
}

const partner = (over: Record<string, unknown> = {}) => ({
  Id: PARTNER,
  LastName: 'Partner',
  AccountId: ELSEWHERE,
  ...over,
});

describe('the contacts left out rather than brought along for a relation', () => {
  it('are those whose account is not in the target before them, which it holds none of', async () => {
    const two = orgs([partner()]);
    const rows = [relation(PARTNER)];
    const told = await new ContactsLeftOut().relationsRefused(rows, run(), two);

    expect([...told.relations]).toEqual(rows);
    expect([...told.contacts]).toEqual([[PARTNER, ELSEWHERE]]);
    expect(two.asked).toEqual([
      `src: SELECT Id, AccountId, LastName FROM Contact WHERE Id IN ('${PARTNER}')`,
      "tgt: SELECT LastName FROM Contact WHERE LastName IN ('Partner') GROUP BY LastName",
    ]);
  });

  it.each([
    ['names no account', partner({ AccountId: null }), {}, {}],
    ['names an account the target holds', partner({ AccountId: HOME }), {}, {}],
    ['has a last name the target holds, whatever its case', partner(), { names: ['PARTNER'] }, {}],
    ['holds a value the target keeps unique', partner({ Code__c: 7 }), { unique: ['Code__c'] }, {}],
    ['may be written over by an upsert', partner(), {}, { upsertMode: 'auto' as const }],
    [
      'goes in without its account whatever happens',
      partner(),
      {},
      { fieldExclusions: { Contact: ['AccountId'] } },
    ],
    [
      'has its account under another name',
      partner(),
      {},
      { fieldMappings: { Contact: { AccountId: 'Firm__c' } } },
    ],
  ])('leave in one that %s', async (_what, contact, held, config) => {
    const told = await new ContactsLeftOut().relationsRefused(
      [relation(PARTNER)],
      run(config),
      orgs([contact], held),
    );
    expect(told.contacts.size).toBe(0);
    expect(told.relations.size).toBe(0);
  });

  it('leave in one whose own account a relation here has copied first, and one an org will not tell of', async () => {
    const direct = [relation(PARTNER), relation(PARTNER, ELSEWHERE)];
    const both = await new ContactsLeftOut().relationsRefused(direct, run(), orgs([partner()]));
    expect(both.contacts.size).toBe(0);

    const silent = orgs([partner()]);
    silent.queryRecords.mockRejectedValue(new Error('QUERY_TIMEOUT'));
    const untold = await new ContactsLeftOut().relationsRefused([relation(PARTNER)], run(), silent);
    expect(untold.contacts.size).toBe(0);
  });

  it('ask the target of a last name once a run, and the source of so many contacts at most', async () => {
    const contacts = Array.from({ length: 2_500 }, (_, n) =>
      partner({ Id: id('003', n + 1), LastName: `L${n % 3}` }),
    );
    const two = orgs(contacts);
    const one = new ContactsLeftOut();
    const first = await one.relationsRefused(
      contacts.slice(0, 200).map((row) => relation(row.Id)),
      run(),
      two,
    );
    expect(first.contacts.size).toBe(200);
    const rest = await one.relationsRefused(
      contacts.slice(200).map((row) => relation(row.Id)),
      run(),
      two,
    );
    // Ten lists in all: the contacts past them are copied as the cap lets them.
    expect(rest.contacts.size).toBe(1_800);
    expect(two.asked.filter((soql) => soql.startsWith('src'))).toHaveLength(10);
    expect(two.asked.filter((soql) => soql.startsWith('tgt'))).toHaveLength(1);
    expect([0, 1, 200, 201, 90_000].map(readsToTellOf)).toEqual([0, 1, 1, 2, 10]);
  });

  it('read nothing for relations whose contacts the run holds', async () => {
    const two = orgs([partner()]);
    await new ContactsLeftOut().relationsRefused([relation(PARTNER)], run({}, [PARTNER]), two);
    expect(two.asked).toEqual([]);
    expect(two.describeFields).not.toHaveBeenCalled();
  });
});

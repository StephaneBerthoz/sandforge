import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { RunNames } from '../dataops/runNames.js';
import type { SyncAnonymizedField } from './syncAnonymization.js';
import { SyncPeople, type PointingObject } from './syncPeople.js';

type Row = Record<string, unknown>;

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ASTRID = id('003', 1);
const CASE = id('500', 1);

const config = (objectApiName: string, over: Partial<SyncObjectConfig> = {}): SyncObjectConfig => ({
  objectApiName,
  operation: 'upsert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...over,
});
const CASES: PointingObject = {
  config: config('Case'),
  lookups: [{ field: 'ContactId', objects: ['Contact'] }],
};
/** The cases as every org has them, each on an account of its own. */
const CASES_OF_ACCOUNTS: PointingObject = {
  ...CASES,
  lookups: [...CASES.lookups, { field: 'AccountId', objects: ['Account'] }],
};
const COMMENTS: PointingObject = {
  config: config('CaseComment'),
  lookups: [{ field: 'ParentId', objects: ['Case'] }],
};

/** The people of a run whose source holds `rows`, a page of `most` at a time. */
function peopleOf(
  rows: Record<string, Row[]>,
  {
    fields = ['Id', 'FirstName', 'LastName', 'Preferred_First_Name__c', 'MiddleName'],
    most = 2_000,
  }: { fields?: string[]; most?: number } = {},
) {
  const asked: string[] = [];
  const names = new RunNames();
  const refused = vi.fn();
  let left: Row[] = [];
  const page = () => {
    const records = left.slice(0, most);
    left = left.slice(most);
    return left.length > 0
      ? { records, done: false, nextRecordsUrl: 'next' }
      : { records, done: true };
  };
  /** What a field is given, and how long it may be. */
  const written = vi.fn((field: SyncAnonymizedField, value: unknown) => {
    const { generator } = field.treatment as { generator: string };
    return typeof value === 'string' && value !== '' ? `<${generator} ${value}>` : value;
  });
  const people = new SyncPeople({
    names,
    source: {
      describe: async () => ({
        fields: fields.map((name) => ({
          name,
          length: name === 'LastName' ? 80 : 40,
          ...(name === 'AccountId' ? { referenceTo: ['Account'] } : {}),
        })),
      }),
      query: async (soql) => {
        asked.push(soql);
        const [, object, by, list] = /FROM (\w+)(?: WHERE (\w+) IN \((.*)\))?/.exec(soql)!;
        left = (rows[object!] ?? []).filter(
          (row) => list === undefined || list.includes(`'${String(row[by!])}'`),
        );
        if (soql.includes('COUNT()')) return { totalSize: left.length, records: [], done: true };
        return page();
      },
      queryMore: async () => page(),
    },
    written,
    refused,
    stopped: () => false,
  });
  const read = (text: string, record: Row = { Id: CASE }): string => {
    let out = text;
    for (const { start, end, replacement } of [...names.around(record).foundIn(text, [])].reverse())
      out = out.slice(0, start) + replacement + out.slice(end);
    return out;
  };
  const companiesOf = (record: Row) => names.around(record).companies;
  return { people, asked, refused, read, written, companiesOf };
}

const CONTACT = {
  Id: ASTRID,
  FirstName: 'Astrid',
  LastName: 'Lindqvist',
  Preferred_First_Name__c: 'Mimmi',
  MiddleName: null,
};

describe('SyncPeople', () => {
  it('writes for whom the rows point at what the run writes for the same values, another first name of theirs too', async () => {
    const { people, asked, read, written } = peopleOf({ Contact: [CONTACT] });

    await people.readFor(CASES, [{ Id: CASE, ContactId: ASTRID }]);

    expect(read('Colis de Astrid Lindqvist, LINDQVIST Mimmi')).toBe(
      'Colis de <firstName Astrid> <lastName Lindqvist>, <lastName Lindqvist> <firstName Mimmi>',
    );
    expect(written).toHaveBeenCalledWith(
      { name: 'LastName', treatment: { generator: 'lastName' }, length: 80 },
      'Lindqvist',
    );
    expect(asked.filter((soql) => / FROM Contact /.test(soql))).toHaveLength(1);
  });

  it('reads a lookup under the field a mapping takes it from', async () => {
    const { people, read } = peopleOf({ Contact: [CONTACT] });
    const mapped: PointingObject = {
      ...CASES,
      config: config('Case', {
        fieldMappings: [
          { sourceField: 'Caller__c', targetField: 'ContactId', type: 'direct' },
        ] as SyncObjectConfig['fieldMappings'],
      }),
    };

    await people.readFor(mapped, [{ Id: CASE, Caller__c: ASTRID }]);

    expect(read('Astrid Lindqvist')).toBe('<firstName Astrid> <lastName Lindqvist>');
  });

  it('follows the pages of the people tied to a record', async () => {
    const account = id('001', 1);
    const { people, read } = peopleOf(
      {
        Contact: [1, 2, 3].map((n) => ({
          ...CONTACT,
          Id: id('003', n),
          AccountId: account,
          LastName: ['Lindqvist', 'Marchetti', 'Ferrand'][n - 1],
        })),
      },
      { most: 1 },
    );

    await people.readFor({ config: config('Account'), lookups: [] }, [{ Id: account }]);

    expect(read('Astrid Ferrand')).toBe('<firstName Astrid> <lastName Ferrand>');
  });

  it('reads ahead whole the tables its objects lead to, but those the run held, and says it read beyond', async () => {
    const { people, asked } = peopleOf({ Contact: [CONTACT] });
    expect(people.beyond).toBe(false);
    await people.readAhead([CASES]);

    expect(asked).toEqual([
      'SELECT COUNT() FROM Contact',
      expect.stringMatching(/^SELECT Id, .* FROM Contact ORDER BY Id LIMIT 2000$/),
    ]);
    expect(people.beyond).toBe(true);

    const held = peopleOf({ Contact: [CONTACT] });
    held.people.hold('Contact', [CONTACT]);
    held.people.holdTable('Contact');
    await held.people.readAhead([CASES]);
    expect(held.asked).toEqual([]);
    expect(held.people.beyond).toBe(false);
  });

  it('tells the rows about someone the source did not give, and the texts about those rows, from the others', async () => {
    const { people, refused } = peopleOf({ Contact: [] });
    const lost = { Id: CASE, ContactId: ASTRID };
    const other = { Id: id('500', 2), ContactId: null };

    await people.readFor(CASES_OF_ACCOUNTS, [lost, other]);

    expect(refused).toHaveBeenCalledTimes(1);
    expect(refused).toHaveBeenCalledWith(
      'Contact',
      expect.objectContaining({ errorCode: 'RECORD_NOT_VISIBLE' }),
      1,
    );
    expect(people.lacks(CASES_OF_ACCOUNTS, lost)).toBe('people');
    expect(people.lacks(CASES_OF_ACCOUNTS, other)).toBeUndefined();
    expect(people.lacks(COMMENTS, { Id: id('00a', 1), ParentId: CASE })).toBe('people');
    expect(people.lacks(COMMENTS, { Id: id('00a', 2), ParentId: id('500', 2) })).toBeUndefined();
  });

  it('reads the company of an account the rows point at, told apart from someone where it is not given', async () => {
    const ACCOUNT = id('001', 1);
    const cases = CASES_OF_ACCOUNTS;
    const row = { Id: CASE, AccountId: ACCOUNT };
    const { people, asked, companiesOf, written } = peopleOf(
      { Account: [{ Id: ACCOUNT, Name: 'Quorvath Reliures' }] },
      { fields: ['Id', 'Name'] },
    );
    await people.readFor(cases, [row]);

    expect(companiesOf(row)).toEqual([
      { original: 'Quorvath Reliures', masked: '<companyName Quorvath Reliures>' },
    ]);
    expect(written).toHaveBeenCalledWith(
      { name: 'Name', treatment: { generator: 'companyName' }, length: 40 },
      'Quorvath Reliures',
    );
    expect(asked.filter((soql) => soql.includes(' FROM Account '))).toEqual([
      `SELECT Id, Name FROM Account WHERE Id IN ('${ACCOUNT}')`,
    ]);
    expect(people.lacks(cases, row)).toBeUndefined();

    const none = peopleOf({ Account: [] }, { fields: ['Id', 'Name'] });
    await none.people.readFor(cases, [row]);
    expect(none.people.lacks(cases, row)).toBe('companies');
    expect(none.people.lacks(COMMENTS, { Id: id('00a', 1), ParentId: CASE })).toBe('companies');
  });

  it('asks nothing again of an object the run was refused', async () => {
    const { people, asked, refused } = peopleOf({ Contact: [CONTACT] });
    people.gaveUp('Contact', Object.assign(new Error('no'), { errorCode: 'INVALID_FIELD' }));

    await people.readAhead([CASES]);
    await people.readFor(CASES_OF_ACCOUNTS, [{ Id: CASE, ContactId: ASTRID }]);

    expect(asked.filter((soql) => / FROM Contact/.test(soql))).toEqual([]);
    expect(refused).toHaveBeenCalled();
    expect(people.lacks(CASES_OF_ACCOUNTS, { Id: CASE, ContactId: ASTRID })).toBe('people');

    // One with no account of its own is on the contact's, which nothing says either.
    await people.readFor(CASES, [{ Id: CASE, ContactId: ASTRID }]);
    expect(asked.filter((soql) => / FROM Contact/.test(soql))).toEqual([]);
    expect(people.lacks(CASES, { Id: CASE, ContactId: ASTRID })).toBe('companies');
  });

  it('reads the account of a case the run does not write for the texts that point at it, once', async () => {
    const ACCOUNT = id('001', 1);
    const quorvath = { Id: ACCOUNT, Name: 'Quorvath Reliures' };
    const comment = { Id: id('00a', 1), ParentId: CASE };
    const inAccounts = { fields: ['Id', 'Name', 'AccountId'] };
    const { people, asked, companiesOf } = peopleOf(
      { Case: [{ Id: CASE, AccountId: ACCOUNT }], Account: [quorvath] },
      inAccounts,
    );
    await people.readFor(COMMENTS, [comment]);
    await people.readFor(COMMENTS, [{ ...comment, Id: id('00a', 2) }]);

    expect(companiesOf(comment).map(({ original }) => original)).toEqual(['Quorvath Reliures']);
    expect(asked).toEqual([
      `SELECT Id, AccountId FROM Case WHERE Id IN ('${CASE}')`,
      `SELECT Id, Name FROM Account WHERE Id IN ('${ACCOUNT}')`,
    ]);
    expect(people.lacks(COMMENTS, comment)).toBeUndefined();

    // Read by the run, a case is not asked for again once its company is known.
    const held = { Id: CASE, AccountId: ACCOUNT };
    const read = peopleOf({ Case: [], Account: [quorvath] }, inAccounts);
    await read.people.readFor(CASES_OF_ACCOUNTS, [held]);
    await read.people.readFor(COMMENTS, [comment]);
    expect(read.asked.filter((soql) => / FROM Case /.test(soql))).toEqual([]);
    // One without a text was read for nobody: a comment on it names them all the same.
    const without = peopleOf({ Case: [held], Account: [quorvath] }, inAccounts);
    await without.people.readFor(CASES_OF_ACCOUNTS, [], [held]);
    await without.people.readFor(COMMENTS, [comment]);
    expect(without.companiesOf(comment).map(({ original }) => original)).toEqual([
      'Quorvath Reliures',
    ]);

    // One the source does not give: the text may name its company.
    const lost = peopleOf({ Case: [] }, inAccounts);
    await lost.people.readFor(COMMENTS, [comment]);
    expect(lost.refused).toHaveBeenCalledWith(
      'Case',
      expect.objectContaining({ errorCode: 'RECORD_NOT_VISIBLE' }),
      0,
    );
    expect(lost.people.lacks(COMMENTS, comment)).toBe('companies');

    // No company is looked for where the accounts are written by their names as read: whom the case is about still is.
    const asRead = peopleOf({ Case: [{ Id: CASE, AccountId: ACCOUNT }] }, inAccounts);
    asRead.people.lookForNoCompany();
    await asRead.people.readFor(COMMENTS, [comment]);
    expect(asRead.asked).toEqual([`SELECT Id, AccountId FROM Case WHERE Id IN ('${CASE}')`]);
    expect(asRead.people.lacks(COMMENTS, comment)).toBeUndefined();
  });
});

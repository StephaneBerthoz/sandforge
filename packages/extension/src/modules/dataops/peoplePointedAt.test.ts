import { describe, expect, it, vi } from 'vitest';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { NAME_HIDDEN } from './hiddenNames.js';
import {
  countedForThePeopleOf,
  countedOnce,
  countsOfPeople,
  isNoOne,
  nobodysOf,
  PeoplePointedAt,
  peopleReachedFrom,
  requestsForTheCompaniesOf,
  peopleThrough,
  requestsForThePeopleOf,
  type PeopleRead,
  type PointingField,
} from './peoplePointedAt.js';

type Row = Record<string, unknown>;

const id = (prefix: string, n: number): string => `${prefix}S${String(n).padStart(11, '0')}AAA`;
const field = (name: string, ...referenceTo: string[]): PointingField => ({ name, referenceTo });

const PERSON = [field('Id'), field('FirstName'), field('LastName')];
const FIELDS: Record<string, PointingField[]> = {
  Contact: [...PERSON, field('MiddleName'), field('AccountId', 'Account')],
  Lead: PERSON,
  User: [...PERSON, field('UserType')],
  Account: [field('Id'), field('Name')],
};
/** An org of person accounts. */
const WITH_PERSONS: Record<string, PointingField[]> = {
  ...FIELDS,
  Contact: [...FIELDS.Contact, field('IsPersonAccount')],
  Account: [...FIELDS.Account, field('FirstName'), field('LastName'), field('IsPersonAccount')],
};
const CASE = [
  field('Id'),
  field('ContactId', 'Contact'),
  field('AccountId', 'Account'),
  field('OwnerId', 'Group', 'User'),
  field('Lead__c', 'Lead'),
];

const refused = (errorCode: string): Error => Object.assign(new Error(errorCode), { errorCode });

/** An org's people, read as `more` says, and what was taken, told and asked. */
function org(
  rows: Record<string, Row[]>,
  more: Partial<PeopleRead> & { fields?: typeof FIELDS; most?: number } = {},
) {
  const { fields = FIELDS, most, ...read } = more;
  const taken: Array<[string, string]> = [];
  const told: Array<[string, string, number]> = [];
  const asked: string[] = [];
  const left = vi.fn();
  const people = new PeoplePointedAt(
    {
      describe: async (object) => {
        if (!fields[object]) throw refused('NOT_FOUND');
        return fields[object];
      },
      query: async (soql) => {
        asked.push(soql);
        const statement = parseSoql(soql);
        if (!rows[statement.object]) throw refused('INVALID_TYPE');
        return selectFrom(rows[statement.object], statement);
      },
      users: true,
      room: () => 1_000,
      take: ({ objectApiName }, found) => {
        for (const row of found) taken.push([objectApiName, `${row['Id']}: ${row['LastName']}`]);
      },
      leftOut: left,
      refused: (object, err, count) =>
        told.push([object, String((err as { errorCode?: string }).errorCode), count]),
      stopped: () => false,
      ...read,
    },
    most,
  );
  return { people, taken, told, asked, left };
}

const contact = (n: number, more: Row = {}): Row => ({
  Id: id('003', n),
  FirstName: 'Astrid',
  LastName: `Lindqvist${n}`,
  AccountId: null,
  ...more,
});

describe('whom the lookups of records point at', () => {
  it('reads the contact, the lead and the user a record names, each once, and no queue', async () => {
    const { people, taken, asked, told } = org({
      Contact: [contact(1), contact(2)],
      Lead: [{ Id: id('00Q', 1), FirstName: 'Léo', LastName: 'Marchetti' }],
      User: [{ Id: id('005', 1), FirstName: 'Nadia', LastName: 'Ferrand', UserType: 'Standard' }],
      CaseContactRole: [],
    });
    const rows = [
      { Id: id('500', 1), ContactId: id('003', 1), Lead__c: id('00Q', 1), OwnerId: id('005', 1) },
      { Id: id('500', 2), ContactId: id('003', 1), OwnerId: id('00G', 1), AccountId: id('001', 1) },
    ];
    await people.readFor('Case', CASE, rows);
    await people.readFor('Case', CASE, rows);

    expect(taken).toEqual([
      ['Contact', `${id('003', 1)}: Lindqvist1`],
      ['User', `${id('005', 1)}: Ferrand`],
      ['Lead', `${id('00Q', 1)}: Marchetti`],
    ]);
    expect(told).toEqual([]);
    // An org without person accounts has no one among its accounts: none is read.
    expect(asked.filter((soql) => soql.includes('FROM Account'))).toEqual([]);
    expect(asked).toHaveLength(4);
  });

  it('reads no record the run holds, nor a user of a run that keeps the owners by name', async () => {
    const { people, asked } = org({ CaseContactRole: [] }, { users: false });
    people.hold('Contact', [contact(1)]);
    people.holdWhole('Lead');
    await people.readFor('Case', CASE, [
      { Id: id('500', 1), ContactId: id('003', 1), Lead__c: id('00Q', 1), OwnerId: id('005', 1) },
    ]);

    expect(asked).toEqual([
      `SELECT Id, ContactId FROM CaseContactRole WHERE CasesId IN ('${id('500', 1)}') ` +
        'ORDER BY Id LIMIT 2000',
    ]);
  });

  it('reads two hundred by request', async () => {
    const contacts = Array.from({ length: 450 }, (_, n) => contact(n + 1));
    const { people, taken, asked } = org({ Contact: contacts });
    await people.readFor(
      'Asset',
      [field('ContactId', 'Contact')],
      contacts.map(({ Id }) => ({ Id: id('02i', 1), ContactId: Id })),
    );

    expect(taken).toHaveLength(450);
    expect(asked).toHaveLength(3);
  });

  it('takes a person account by its account, whichever of its two records is pointed at', async () => {
    const account = id('001', 7);
    const rows = {
      Account: [
        { Id: account, Name: 'Astrid', FirstName: 'Astrid', LastName: 'L', IsPersonAccount: true },
        {
          Id: id('001', 8),
          Name: 'Atlas',
          FirstName: null,
          LastName: null,
          IsPersonAccount: false,
        },
      ],
      Contact: [contact(1, { LastName: 'L', IsPersonAccount: true, AccountId: account })],
      CaseContactRole: [],
    };
    const byContact = org(rows, { fields: WITH_PERSONS });
    await byContact.people.readFor('Case', CASE, [{ Id: id('500', 1), ContactId: id('003', 1) }]);
    expect(byContact.taken).toEqual([['Account', `${account}: L`]]);

    const byAccount = org(rows, { fields: WITH_PERSONS });
    await byAccount.people.readFor('Case', CASE, [
      { Id: id('500', 1), AccountId: account, ContactId: id('003', 1) },
      { Id: id('500', 2), AccountId: id('001', 8) },
    ]);
    // Once, and the company beside is nobody.
    expect(byAccount.taken).toEqual([['Account', `${account}: L`]]);
  });
});

describe('the companies the lookups of records name', () => {
  const OPPORTUNITY = [field('Id'), field('AccountId', 'Account')];
  const opportunity = (n: number, account = n): Row => ({
    Id: id('006', n),
    AccountId: id('001', account),
  });
  const business = (n: number): Row => ({ Id: id('001', n), Name: `Quorvath ${n}` });
  const reading = (
    rows: Record<string, Row[]>,
    more: Partial<PeopleRead> & { fields?: typeof FIELDS; keeps?: number } = {},
  ) => {
    const { keeps = Infinity, ...read } = more;
    const companies: string[] = [];
    const past = vi.fn();
    const people = org(
      { OpportunityContactRole: [], ...rows },
      {
        ...read,
        companies: {
          take: (found, described) => {
            expect(described).toBe((read.fields ?? FIELDS)['Account']);
            companies.push(...found.map((row) => String(row['Name'])));
          },
          room: () => keeps - companies.length,
          leftOut: past,
        },
      },
    );
    return { ...people, companies, past };
  };
  const ofAccounts = (asked: readonly string[]): string[] =>
    asked.filter((soql) => soql.includes('FROM Account '));

  it('reads each once, two hundred by request, those the run holds aside', async () => {
    const rows = Array.from({ length: 450 }, (_, n) => opportunity(n + 1));
    const { people, asked, companies, told, taken } = reading({
      Account: rows.map((_, n) => business(n + 1)),
    });
    people.hold('Account', [business(450)]);
    await people.readFor('Opportunity', OPPORTUNITY, rows);
    await people.readFor('Opportunity', OPPORTUNITY, rows);
    await people.readNamedBy('Opportunity', OPPORTUNITY, rows);

    expect(companies).toHaveLength(449);
    expect(companies).not.toContain('Quorvath 450');
    expect(ofAccounts(asked)).toHaveLength(3);
    expect(taken).toEqual([]);
    expect(told).toEqual([]);
  });

  it('asks for a person and a company in one request, and takes neither for the other', async () => {
    const { people, asked, companies, taken } = reading(
      {
        Account: [
          { ...business(1), IsPersonAccount: false, FirstName: null, LastName: null },
          {
            Id: id('001', 2),
            Name: 'Astrid Lindqvist',
            FirstName: 'Astrid',
            LastName: 'Lindqvist',
            IsPersonAccount: true,
          },
        ],
      },
      { fields: WITH_PERSONS },
    );
    await people.readFor('Opportunity', OPPORTUNITY, [opportunity(1), opportunity(2)]);

    expect(companies).toEqual(['Quorvath 1']);
    expect(taken).toEqual([['Account', `${id('001', 2)}: Lindqvist`]]);
    expect(ofAccounts(asked)).toHaveLength(1);
  });

  it('tells how many the org did not give, and a refusal once', async () => {
    const some = reading({ Account: [business(1)] });
    await some.people.readFor('Opportunity', OPPORTUNITY, [opportunity(1), opportunity(2)]);
    expect(some.companies).toEqual(['Quorvath 1']);
    expect(some.told).toEqual([['Account', 'RECORD_NOT_VISIBLE', 1]]);

    const none = reading({});
    await none.people.readFor('Opportunity', OPPORTUNITY, [opportunity(1), opportunity(2)]);
    await none.people.readFor('Opportunity', OPPORTUNITY, [opportunity(1), opportunity(3)]);
    expect(none.told).toEqual([
      ['Account', 'INVALID_TYPE', 2],
      ['Account', 'INVALID_TYPE', 1],
    ]);
    expect(ofAccounts(none.asked)).toHaveLength(1);
  });

  it('stops at its bound, and says so', async () => {
    const rows = Array.from({ length: 450 }, (_, n) => opportunity(n + 1));
    const { people, companies, past, left } = reading(
      { Account: rows.map((_, n) => business(n + 1)) },
      { keeps: 200 },
    );
    await people.readFor('Opportunity', OPPORTUNITY, rows);
    await people.readFor('Opportunity', OPPORTUNITY, rows);

    expect(companies).toHaveLength(200);
    expect(past).toHaveBeenCalledTimes(1);
    expect(left).not.toHaveBeenCalled();
    expect(people.companiesStillAsked).toBe(false);
  });

  it('asks for none of an org whose every account the run holds, or writes as read', async () => {
    for (const hold of [
      (of: PeoplePointedAt) => of.holdTable('Account'),
      (of: PeoplePointedAt) => of.holdEveryCompany(),
    ]) {
      const { people, asked } = reading({ Account: [business(1)] });
      expect(people.companiesStillAsked).toBe(true);
      hold(people);
      await people.readFor('Opportunity', OPPORTUNITY, [opportunity(1)]);
      expect(ofAccounts(asked)).toEqual([]);
    }
    // Known to be nobody, or read whole for its people, an account is a company still.
    const { people, companies } = reading({ Account: [business(1)] });
    people.holdWhole('Account');
    await people.readFor('Opportunity', OPPORTUNITY, [opportunity(1)]);
    expect(companies).toEqual(['Quorvath 1']);
  });

  it('counts a request for two hundred of them, no more than the accounts there are', () => {
    expect(requestsForTheCompaniesOf(OPPORTUNITY, 450, undefined)).toBe(3);
    expect(
      requestsForTheCompaniesOf([...OPPORTUNITY, field('Payer__c', 'Account')], 450, 10_000),
    ).toBe(5);
    expect(requestsForTheCompaniesOf(OPPORTUNITY, 100_000, 10)).toBe(10);
    expect(requestsForTheCompaniesOf(CASE.slice(0, 2), 450, 10_000)).toBe(0);
    expect(requestsForTheCompaniesOf(OPPORTUNITY, 0, 10_000)).toBe(0);
  });

  it('asks for none a run does not look for', async () => {
    const { people, asked } = org({ OpportunityContactRole: [], Account: [business(1)] });
    await people.readFor('Opportunity', OPPORTUNITY, [opportunity(1)]);

    expect(ofAccounts(asked)).toEqual([]);
  });
});

describe('the companies of the records others point at', () => {
  const ON = [field('Id'), field('AccountId', 'Account')];
  const DESCRIBED: Record<string, PointingField[]> = {
    ...FIELDS,
    Case: ON,
    Opportunity: ON,
    Contract: ON,
    Visit__c: [field('Id'), field('Shop__c', 'Account')],
    Topic__c: [field('Id')],
  };
  const TASK = [field('Id'), field('WhatId', 'Account', 'Case', 'Opportunity', 'Campaign')];
  const task = (n: number, WhatId: string): Row => ({ Id: id('00T', n), WhatId });
  const onAccount = (prefix: string, n: number, account = n): Row => ({
    Id: id(prefix, n),
    AccountId: id('001', account),
  });
  /** What a run ties of an org, each record with the names of its companies held then. */
  const tying = (
    rows: Record<string, Row[]>,
    more: Partial<PeopleRead> & { fields?: Record<string, PointingField[]>; most?: number } = {},
  ) => {
    const names = new Map<string, string>();
    const tied: string[][] = [];
    const read = org(
      { TaskRelation: [], ...rows },
      {
        fields: DESCRIBED,
        ...more,
        companies: {
          take: (found) => found.forEach(({ Id, Name }) => names.set(String(Id), String(Name))),
          room: () => 1_000,
          leftOut: () => undefined,
          tie: (records) => {
            for (const { Id, ...lookups } of records) {
              const of = Object.values(lookups).map((each) => names.get(String(each)) ?? 'none');
              tied.push([String(Id), ...of]);
            }
          },
        },
      },
    );
    return { ...read, tied };
  };
  const accounts = [1, 2, 3].map((n) => ({ Id: id('001', n), Name: `Quorvath ${n}` }));
  const past = (asked: readonly string[]): string[] =>
    asked.filter((soql) => !soql.includes('FROM TaskRelation '));

  it('are read with those records, each once, but of one the run holds with its account', async () => {
    const { people, asked, told, tied } = tying({
      Case: [onAccount('500', 1), onAccount('500', 2)],
      Opportunity: [onAccount('006', 3)],
      Account: accounts,
    });
    people.pass(ON, [onAccount('500', 2), { Id: id('500', 1) }]);
    const tasks = [
      task(1, id('500', 1)),
      task(2, id('500', 2)),
      task(3, id('006', 3)),
      task(4, id('001', 2)),
      task(5, id('701', 1)),
    ];
    await people.readFor('Task', TASK, tasks);
    await people.readFor('Task', TASK, tasks);

    expect(tied).toEqual([
      [id('500', 1), 'Quorvath 1'],
      [id('006', 3), 'Quorvath 3'],
    ]);
    expect(past(asked)).toEqual([
      `SELECT Id, AccountId FROM Case WHERE Id IN ('${id('500', 1)}')`,
      `SELECT Id, AccountId FROM Opportunity WHERE Id IN ('${id('006', 3)}')`,
      expect.stringContaining('SELECT Id, Name FROM Account WHERE Id IN ('),
    ]);
    expect(told).toEqual([]);
    expect(tasks.some((row) => people.lacksACompany(TASK, row))).toBe(false);
  });

  it('are read of an org whose every account the run holds, and of none where it looks for no company', async () => {
    const rows = { Case: [onAccount('500', 1)], Account: accounts };
    const all = tying(rows);
    all.people.holdTable('Account');
    await all.people.readFor('Task', TASK, [task(1, id('500', 1))]);
    expect(all.tied).toHaveLength(1);
    expect(past(all.asked)).toHaveLength(1);

    const none = tying(rows);
    none.people.lookForNoCompany();
    await none.people.readFor('Task', TASK, [task(1, id('500', 1))]);
    expect(none.asked.filter((soql) => soql.includes('FROM Account'))).toEqual([]);
    expect(none.told).toEqual([]);
  });

  it('are told by the record that leads to them where the org does not say whose it is', async () => {
    const lost = tying({ Case: [onAccount('500', 2, 9)], Account: accounts });
    const tasks = [task(1, id('500', 1)), task(2, id('500', 2)), task(3, id('001', 1))];
    await lost.people.readFor('Task', TASK, tasks);
    expect(lost.told).toEqual([
      ['Case', 'RECORD_NOT_VISIBLE', 0],
      ['Account', 'RECORD_NOT_VISIBLE', 1],
    ]);
    expect(tasks.map((row) => lost.people.lacksACompany(TASK, row))).toEqual([true, true, false]);

    const refuses = tying({ Account: accounts });
    await refuses.people.readFor('Task', TASK, tasks);
    await refuses.people.readFor('Task', TASK, [task(4, id('500', 4))]);
    expect(refuses.told).toEqual([
      ['Case', 'INVALID_TYPE', 0],
      ['Case', 'INVALID_TYPE', 0],
    ]);
    // Refused once, it is not asked again.
    expect(refuses.asked.filter((soql) => soql.includes('FROM Case '))).toHaveLength(1);

    const hides = tying({}, { fields: { ...DESCRIBED, Case: [field('Id')] } });
    await hides.people.readFor('Task', TASK, tasks.slice(0, 1));
    expect(hides.told).toEqual([['Case', 'LOOKUP_NOT_VISIBLE', 0]]);
  });

  it('are read through the one custom object of a lookup, which may be on no account', async () => {
    const VISIT = id('a01', 1);
    const { people, tied, told } = tying({
      Visit__c: [{ Id: VISIT, Shop__c: id('001', 1) }],
      Account: accounts,
    });
    const note = [field('Id'), field('Visit__c', 'Visit__c'), field('Topic__c', 'Topic__c')];
    await people.readFor('Note__c', note, [
      { Id: id('a02', 1), Visit__c: VISIT, Topic__c: id('a03', 1) },
    ]);

    expect(tied).toEqual([[VISIT, 'Quorvath 1']]);
    expect(told).toEqual([]);
  });

  it('are not asked for anew past the records it keeps, of an object the run holds whole', async () => {
    const { people, asked } = tying(
      { Case: [1, 2, 3].map((n) => onAccount('500', n)), Account: accounts },
      { most: 1, held: (objectApiName) => objectApiName === 'Case' },
    );
    people.pass(
      ON,
      [1, 2].map((n) => onAccount('500', n)),
    );
    await people.readFor('Task', TASK, [task(1, id('500', 2))]);
    expect(past(asked)).toEqual([]);

    // Not yet written, a record of theirs is asked for.
    const early = tying(
      { Case: [onAccount('500', 1)], Account: accounts },
      { held: (objectApiName) => objectApiName === 'Case' },
    );
    await early.people.readFor('Task', TASK, [task(1, id('500', 1))]);
    expect(early.tied).toHaveLength(1);
  });

  it('are in the requests, those of each object its lookups may name', () => {
    const between = new Map([
      ['Case', { accounts: 1 }],
      ['Opportunity', { accounts: 2 }],
    ]);
    const COMMENT = [field('Id'), field('ParentId', 'Case')];
    // Three for the cases, three for their accounts.
    expect(requestsForTheCompaniesOf(COMMENT, 450, undefined, 200, between)).toBe(6);
    expect(requestsForTheCompaniesOf(COMMENT, 450, 0, 200, between)).toBe(3);
    expect(requestsForTheCompaniesOf(COMMENT, 450, undefined)).toBe(0);
    // One on an account of its own leads through no other.
    expect(requestsForTheCompaniesOf(ON, 450, undefined, 200, between)).toBe(3);
    // Two hundred tasks may be on cases and on opportunities, each on two accounts.
    expect(requestsForTheCompaniesOf(TASK, 200, undefined, 200, between)).toBe(4);
    expect(requestsForTheCompaniesOf(TASK, 200, undefined, 200, new Map())).toBe(1);
    expect(requestsForTheCompaniesOf(TASK, 200, undefined, 200, new Map(), false)).toBe(0);
    // No more than the records there are of each.
    const few = new Map([['Case', { accounts: 1, records: 2 }]]);
    expect(requestsForTheCompaniesOf(COMMENT, 100_000, 1, 200, few)).toBe(3);
    // Read two thousand at a time, those of one lookup are shared out over its objects.
    expect(requestsForTheCompaniesOf(TASK, 2_000, 0, 2_000, between)).toBe(11);
  });
});

describe('someone who is a record of an object an admin added', () => {
  const text = (name: string): PointingField => ({ name, type: 'string' });
  const WITH_THEIRS: typeof FIELDS = {
    ...FIELDS,
    Patient__c: [field('Id'), text('Name'), text('First_Name__c'), text('Last_Name__c')],
    Tenant__c: [field('Id'), text('Name'), { name: 'Birthdate__c', type: 'date' }],
    Widget__c: [field('Id'), text('Name'), text('Code__c')],
    Nurse__c: [field('Id'), text('Name'), { name: 'Birthdate__c', type: 'date' }],
  };
  const PATIENTS = [
    { Id: id('a0P', 1), Name: 'P-1', First_Name__c: 'Octavia', Last_Name__c: 'Pemberwick' },
    { Id: id('a0P', 2), Name: 'P-2', First_Name__c: 'Ottilie', Last_Name__c: 'Fenwarrick' },
  ];
  const TENANTS = [{ Id: id('a0T', 1), Name: 'Ottoline Fairweather', Birthdate__c: null }];
  const WHAT = field('WhatId', 'Account', 'Widget__c', 'Visit__c', 'Tenant__c', 'Patient__c');

  it('is read by the lookup that names them, and one whose records are nobody is not', async () => {
    const { people, taken, asked, told } = org(
      { Patient__c: PATIENTS, Widget__c: [], Tenant__c: TENANTS },
      { fields: WITH_THEIRS },
    );
    const fields = [
      field('Patient__c', 'Patient__c'),
      field('Widget__c', 'Widget__c'),
      field('Visit__c', 'Visit__c'),
    ];
    await people.readFor('Bed__c', fields, [
      { Id: 'x', Patient__c: id('a0P', 1), Widget__c: id('a0W', 1), Visit__c: id('a0V', 1) },
      { Id: 'y', Patient__c: id('a0P', 1) },
    ]);
    expect(taken).toEqual([['Patient__c', `${id('a0P', 1)}: Pemberwick`]]);
    expect(asked).toEqual([
      'SELECT Id, First_Name__c, Last_Name__c, Name FROM Patient__c ' +
        `WHERE Id IN ('${id('a0P', 1)}')`,
    ]);
    // A visit is nobody by what it is called: it is not described.
    expect(told).toEqual([]);
  });

  it('is read by a lookup that may name any object, in those called as a person is', async () => {
    const { people, taken, asked, told } = org(
      { Patient__c: PATIENTS, Tenant__c: TENANTS },
      { fields: WITH_THEIRS },
    );
    const about = (WhatId: string): Row => ({ Id: id('00T', 1), WhatId });
    await people.readFor(
      'Note',
      [WHAT],
      [about(id('a0P', 1)), about(id('a0T', 1)), about(id('a0W', 1))],
    );
    expect(taken).toEqual([
      ['Tenant__c', `${id('a0T', 1)}: Fairweather`],
      ['Patient__c', `${id('a0P', 1)}: Pemberwick`],
    ]);
    // What each gave says whose the next ids are: a widget is asked for no more.
    asked.length = 0;
    await people.readFor('Note', [WHAT], [about(id('a0P', 2)), about(id('a0W', 1))]);
    expect(asked).toEqual([
      expect.stringMatching(/ FROM Patient__c WHERE Id IN \('a0PS0+2AAA'\)$/),
    ]);
    // Whose an id no object gave is, nothing says: nobody is told as not read.
    expect(told).toEqual([]);
  });

  it('is not read where the run holds them, nor in an object it writes as read', async () => {
    const { people, asked } = org({ Patient__c: PATIENTS }, { fields: WITH_THEIRS });
    const fields = [field('Patient__c', 'Patient__c'), field('Tenant__c', 'Tenant__c')];
    people.hold('Patient__c', PATIENTS);
    people.holdWhole('Tenant__c');
    await people.readFor('Bed__c', fields, [
      { Id: 'x', Patient__c: id('a0P', 1), Tenant__c: id('a0T', 1) },
    ]);
    expect(asked).toEqual([]);
  });

  it('is told where the org does not give them, how many where it is called a person', async () => {
    const { people, told } = org(
      { Patient__c: [PATIENTS[0]!] },
      { fields: { ...WITH_THEIRS, Widget__c: undefined!, Nurse__c: undefined! } },
    );
    const fields = ['Patient__c', 'Widget__c', 'Nurse__c'].map((name) => field(name, name));
    const row = {
      Id: 'x',
      Patient__c: id('a0P', 2),
      Widget__c: id('a0W', 1),
      Nurse__c: id('a0N', 1),
    };
    await people.readFor('Bed__c', fields, [row]);
    expect(told).toEqual([
      ['Patient__c', 'RECORD_NOT_VISIBLE', 1],
      ['Widget__c', 'NOT_FOUND', 0],
      ['Nurse__c', 'NOT_FOUND', 1],
    ]);
    expect(people.lacks(fields, row)).toBe(true);
  });

  it('is read in the whole table of their object, and counted, where the run reads ahead', async () => {
    const { people, taken } = org({ Patient__c: PATIENTS }, { fields: WITH_THEIRS });
    people.meet([field('Patient__c', 'Patient__c'), field('Widget__c', 'Widget__c')]);
    expect([...people.stillAsked]).toEqual(expect.arrayContaining(['Patient__c', 'Widget__c']));
    await people.readWhole('Patient__c');
    await people.readWhole('Widget__c');
    expect(taken).toHaveLength(2);
    expect([...people.stillAsked]).not.toContain('Patient__c');
    expect([...people.stillAsked]).not.toContain('Widget__c');

    const describe = async (name: string): Promise<PointingField[]> => {
      if (!WITH_THEIRS[name]) throw refused('NOT_FOUND');
      return WITH_THEIRS[name];
    };
    const named = ['Contact', 'Patient__c', 'Widget__c', 'Gizmo__c'];
    expect(await nobodysOf(named, describe)).toEqual(['Widget__c']);
    const fields = [field('Patient__c', 'Patient__c'), field('Widget__c', 'Widget__c')];
    const count = (known: string[]) =>
      requestsForThePeopleOf('Bed__c', fields, 400, { users: true }, new Set(known));
    expect(count(['Widget__c'])).toBe(2);
    expect(count(['Widget__c', 'Patient__c'])).toBe(0);
  });
});

describe('the people of the records others point at', () => {
  const OPPORTUNITY = [field('Id'), field('Buyer__c', 'Contact'), field('OwnerId', 'User')];
  const DESCRIBED: Record<string, PointingField[]> = {
    ...FIELDS,
    Case: CASE,
    Opportunity: OPPORTUNITY,
    Contact: [...FIELDS.Contact, field('ReportsToId', 'Contact')],
  };
  const COMMENT = [field('Id'), field('ParentId', 'Case')];
  const comment = (n: number, of: number): Row => ({ Id: id('00a', n), ParentId: id('500', of) });
  const onCases = (rows: Record<string, Row[]>, more: Partial<PeopleRead> = {}) => {
    const tied: Row[] = [];
    const read = org(rows, {
      fields: DESCRIBED,
      ...more,
      companies: {
        take: () => undefined,
        room: () => 1_000,
        leftOut: () => undefined,
        tie: (records) => tied.push(...records),
      },
    });
    return { ...read, tied };
  };
  const cases = [
    { Id: id('500', 1), ContactId: id('003', 1), OwnerId: id('005', 1), Subject: 'Boiler' },
    { Id: id('500', 2), ContactId: id('003', 9) },
  ];
  const people = {
    Contact: [contact(1, { ReportsToId: id('003', 2) }), contact(2)],
    User: [{ Id: id('005', 1), FirstName: 'Nadia', LastName: 'Ferrand' }],
  };

  it('are read with those the run does not hold, and tied to them', async () => {
    const run = onCases({ Case: cases, ...people });
    await run.people.readFor('CaseComment', COMMENT, [comment(1, 1), comment(2, 1)]);
    expect(run.taken).toEqual([
      ['Contact', `${id('003', 1)}: Lindqvist1`],
      ['User', `${id('005', 1)}: Ferrand`],
    ]);
    expect(run.tied).toEqual([
      { Id: id('500', 1), ContactId: id('003', 1), OwnerId: id('005', 1) },
    ]);
    expect(run.asked[0]).toContain('SELECT Id, AccountId, ContactId, OwnerId, Lead__c FROM Case');
    expect(run.told).toEqual([]);
    expect(run.people.lacks(COMMENT, comment(1, 1))).toBe(false);
  });

  it('are read of a task on the case of another, whatever account it is on', async () => {
    const task = [
      field('Id'),
      field('AccountId', 'Account'),
      field('WhoId', 'Contact', 'Lead'),
      field('WhatId', 'Account', 'Case', 'Opportunity'),
    ];
    const run = onCases({ Case: cases, TaskRelation: [], ...people });
    const row = { Id: id('00T', 1), WhoId: id('003', 2), WhatId: id('500', 1), AccountId: null };
    await run.people.readFor('Task', task, [row]);
    expect(run.taken.map(([, who]) => who)).toContain(`${id('003', 1)}: Lindqvist1`);
  });

  it('are those of a run that looks for no company, and no user where it keeps the owners by name', async () => {
    const run = onCases({ Case: cases, ...people }, { users: false });
    run.people.lookForNoCompany();
    await run.people.readFor('CaseComment', COMMENT, [comment(1, 1)]);
    expect(run.asked[0]).toContain('SELECT Id, ContactId, AccountId, Lead__c FROM Case');
    expect(run.asked.filter((soql) => soql.includes('FROM Account'))).toEqual([]);
    expect(run.taken).toEqual([['Contact', `${id('003', 1)}: Lindqvist1`]]);
  });

  it('are asked for by the case the run holds where it did not read whom that points at', async () => {
    const run = onCases({ Case: cases, ...people });
    run.people.hold('Contact', [contact(9)]);
    run.people.passKnown(
      CASE,
      cases.map((row) => ({ AccountId: null, ...row })),
    );
    await run.people.readFor('CaseComment', COMMENT, [comment(1, 1), comment(2, 2)]);
    // Of the second, everyone is known.
    expect(run.asked.filter((soql) => soql.includes('FROM Case '))).toEqual([
      expect.stringContaining(`WHERE Id IN ('${id('500', 1)}')`),
    ]);

    const direct = onCases({ Case: cases, ...people });
    await direct.people.readNamedBy('Case', CASE, [cases[0]!]);
    await direct.people.readNamedBy('Contact', DESCRIBED['Contact']!, [
      contact(3, { ReportsToId: id('003', 2) }),
    ]);
    expect(direct.taken.map(([, who]) => who)).toEqual([
      `${id('003', 1)}: Lindqvist1`,
      `${id('005', 1)}: Ferrand`,
    ]);
  });

  it('are read without the companies those are of, for a run that reads these elsewhere', async () => {
    const take = vi.fn();
    const account = { Id: id('001', 1), Name: 'Quorvath Reliures' };
    const held = [{ ...cases[0], AccountId: account.Id }];
    const run = org(
      { Case: held, Account: [account], ...people },
      {
        fields: DESCRIBED,
        companies: {
          take,
          room: () => 1_000,
          leftOut: () => undefined,
          tie: () => undefined,
          directOnly: true,
        },
      },
    );
    await run.people.readFor('CaseComment', COMMENT, [comment(1, 1)]);
    expect(run.taken).toHaveLength(2);
    expect(take).not.toHaveBeenCalled();
    // The account a record names itself is.
    await run.people.readFor('Case', CASE, held);
    expect(take).toHaveBeenCalledTimes(1);
  });

  it('are not asked for where the run holds the case', async () => {
    const run = onCases({ Case: cases, ...people });
    run.people.pass(CASE, [{ ...cases[0], AccountId: null }]);
    await run.people.readFor('CaseComment', COMMENT, [comment(1, 1)]);
    expect(run.asked).toEqual([]);
  });

  it('are lacking to the records on one whose people, or that itself, were not given', async () => {
    const run = onCases({ Case: cases, ...people });
    const comments = [comment(1, 1), comment(2, 2), comment(3, 3)];
    await run.people.readFor('CaseComment', COMMENT, comments);
    expect(comments.map((row) => run.people.lacks(COMMENT, row))).toEqual([false, true, true]);
    expect(run.told).toEqual([
      ['Case', 'RECORD_NOT_VISIBLE', 0],
      ['Contact', 'RECORD_NOT_VISIBLE', 1],
    ]);
  });

  it('are in the requests, no more of them than the org holds', () => {
    const between = new Map([
      [
        'Case',
        {
          accounts: 1,
          people: new Map([
            ['Contact', 1],
            ['User', 3],
          ]),
        },
      ],
      ['Opportunity', { accounts: 1, people: new Map([['Contact', 2]]) }],
    ]);
    const task = [field('Id'), field('WhatId', 'Case', 'Opportunity')];
    const through = peopleThrough(task, between);
    expect(through).toEqual(
      new Map([
        ['Contact', 2],
        ['User', 3],
      ]),
    );
    expect(countedForThePeopleOf('Note__c', task, { users: true }, new Set(), through)).toEqual({
      people: ['Contact', 'User'],
      relations: [],
    });
    const requests = (known: string[], counted: Array<[string, number]> = []): number =>
      requestsForThePeopleOf(
        'Note__c',
        task,
        400,
        { users: true },
        new Set(known),
        new Map(counted),
        200,
        through,
      );
    expect(requests([])).toBe(2 * 2 + 2 * 3);
    expect(requests(['Contact'])).toBe(6);
    expect(requests([], [['User', 10]])).toBe(4 + 2);
  });
});

describe('whom relations tie to records', () => {
  const astrid = { Contact: [contact(1), contact(2, { AccountId: id('001', 1) })] };
  it.each([
    ['Account', 'AccountContactRelation', 'AccountId', 'ContactId', '001'],
    ['Case', 'CaseContactRole', 'CasesId', 'ContactId', '500'],
    ['Opportunity', 'OpportunityContactRole', 'OpportunityId', 'ContactId', '006'],
    ['Campaign', 'CampaignMember', 'CampaignId', 'ContactId', '701'],
    ['Event', 'EventRelation', 'EventId', 'RelationId', '00U'],
    ['Task', 'TaskRelation', 'TaskId', 'RelationId', '00T'],
    ['EmailMessage', 'EmailMessageRelation', 'EmailMessageId', 'RelationId', '02s'],
  ])('reads those of an object %s, by %s', async (of, relation, by, at, prefix) => {
    const { people, taken, told } = org({
      ...astrid,
      [relation]: [
        { Id: id('07k', 1), [by]: id(prefix, 1), [at]: id('003', 1) },
        { Id: id('07k', 2), [by]: id(prefix, 9), [at]: id('003', 9) },
      ],
    });
    await people.readFor(of, [field('Id')], [{ Id: id(prefix, 1) }]);

    expect(taken).toContainEqual(['Contact', `${id('003', 1)}: Lindqvist1`]);
    expect(told).toEqual([]);
  });

  it('reads the contacts of an account by their own lookup at it', async () => {
    const { people, taken } = org(astrid);
    await people.readFor('Account', [field('Id')], [{ Id: id('001', 1) }]);

    expect(taken).toEqual([['Contact', `${id('003', 2)}: Lindqvist2`]]);
  });

  it('asks nothing of a relation whose people are known, nor of one the run copies', async () => {
    const { people, asked } = org(astrid, { held: (object) => object === 'CampaignMember' });
    people.holdWhole('Contact');
    await people.readFor('Account', [field('Id')], [{ Id: id('001', 1) }]);
    await people.readFor('Campaign', [field('Id')], [{ Id: id('701', 1) }]);

    expect(asked).toEqual([]);
  });

  it('says nothing of a relation the org does not have, and tells one it refuses', async () => {
    const absent = org(astrid);
    await absent.people.readFor('Account', [field('Id')], [{ Id: id('001', 1) }]);
    expect(absent.told).toEqual([]);

    const denied = org(astrid);
    await denied.people.readFor('Case', CASE, [{ Id: id('500', 1) }]);
    expect(denied.told).toEqual([['CaseContactRole', 'INVALID_TYPE', 0]]);
  });
});

describe('users no one is', () => {
  it.each([
    ['Integration', 'User'],
    ['System', 'Administrator'],
    ['Chatter', 'Expert'],
    ['API', 'User 2'],
  ])('looks for no %s %s', (first, last) => {
    expect(isNoOne(first, last)).toBe(true);
  });

  it.each([
    ['Grace', 'Support'],
    ['Dev', 'Patel'],
    ['Rose', 'Sandbox'],
    ['Guest', 'Lindqvist'],
    [null, null],
  ])('and still for %s %s', (first, last) => {
    expect(isNoOne(first, last)).toBe(false);
  });

  it('takes none the platform made for itself, whatever its name', async () => {
    const { people, taken } = org({
      User: [
        { Id: id('005', 1), FirstName: 'Astrid', LastName: 'Site', UserType: 'Guest' },
        { Id: id('005', 2), FirstName: 'Integration', LastName: 'User', UserType: 'Standard' },
        { Id: id('005', 3), FirstName: 'Nadia', LastName: 'Ferrand', UserType: 'Standard' },
      ],
    });
    await people.readFor(
      'Asset',
      [field('OwnerId', 'User')],
      [1, 2, 3].map((n) => ({ Id: id('02i', n), OwnerId: id('005', n) })),
    );

    expect(taken).toEqual([['User', `${id('005', 3)}: Ferrand`]]);
  });
});

describe('people whose name cannot be read', () => {
  const cases = [1, 2].map((n) => ({ Id: id('500', n), ContactId: id('003', n) }));

  it('tells how many the org did not give, and takes the others', async () => {
    const { people, told, taken } = org({ Contact: [contact(1)], CaseContactRole: [] });
    await people.readFor('Case', CASE, cases);

    expect(taken).toHaveLength(1);
    expect(told).toEqual([['Contact', 'RECORD_NOT_VISIBLE', 1]]);
  });

  it('knows the records whose people it was not given from the others', async () => {
    const { people } = org({ Contact: [contact(1)], CaseContactRole: [] });
    await people.readFor('Case', CASE, cases);

    expect(cases.map((row) => people.lacks(CASE, row))).toEqual([false, true]);
  });

  it('knows as lacking the records whose relations the org refused', async () => {
    const { people } = org({ Contact: [contact(1)] });
    await people.readFor('Case', CASE, cases.slice(0, 1));

    expect(people.lacks(CASE, cases[0])).toBe(true);
  });

  it('tells an object the user does not see, and asks for it once', async () => {
    const describe = vi.fn(async () => {
      throw refused('NOT_FOUND');
    });
    const { people, told, asked } = org({ CaseContactRole: [] }, { describe });
    await people.readFor('Case', CASE, cases);
    await people.readFor('Case', CASE, [{ Id: id('500', 3), ContactId: id('003', 3) }]);

    expect(told).toEqual([
      ['Contact', 'NOT_FOUND', 2],
      // Those the roles of the third case would name, whom nothing counts.
      ['Contact', 'NOT_FOUND', 0],
      ['Contact', 'NOT_FOUND', 1],
    ]);
    expect(describe).toHaveBeenCalledTimes(1);
    expect(asked.some((soql) => soql.includes('FROM Contact '))).toBe(false);
  });

  it.each(['FirstName', 'LastName'])(
    'tells how many have a %s the user does not see',
    async (hidden) => {
      const fields = {
        ...FIELDS,
        Contact: FIELDS.Contact.filter(({ name }) => name !== hidden),
      };
      const { people, told, taken } = org({ CaseContactRole: [] }, { fields });
      await people.readFor('Case', CASE, cases);

      expect(taken).toEqual([]);
      expect(told).toEqual([['Contact', NAME_HIDDEN, 2]]);
    },
  );

  it('counts the person accounts alone, of accounts whose last name the user does not see', async () => {
    const { people, told } = org(
      {
        Account: [
          { Id: id('001', 1), IsPersonAccount: true },
          { Id: id('001', 2), IsPersonAccount: false },
        ],
      },
      {
        fields: {
          ...WITH_PERSONS,
          Account: WITH_PERSONS.Account.filter(({ name }) => name !== 'LastName'),
        },
      },
    );
    await people.readFor(
      'Asset',
      [field('AccountId', 'Account')],
      [1, 2].map((n) => ({ Id: id('02i', n), AccountId: id('001', n) })),
    );

    expect(told).toEqual([['Account', NAME_HIDDEN, 1]]);
  });

  it('stops at its bound, and says so', async () => {
    const contacts = Array.from({ length: 500 }, (_, n) => contact(n + 1));
    const { people, taken, left } = org({ Contact: contacts }, { most: 200 });
    await people.readFor(
      'Asset',
      [field('ContactId', 'Contact')],
      contacts.map(({ Id }) => ({ Id: id('02i', 1), ContactId: Id })),
    );

    expect(taken).toHaveLength(200);
    expect(left).toHaveBeenCalled();
  });

  describe('of an account of more contacts than a read gives', () => {
    const CONTACTS = Array.from({ length: 2_500 }, (_, n) =>
      contact(n + 1, { AccountId: id('001', 1) }),
    );
    const ACCOUNT = [{ Id: id('001', 1) }];
    const RELATED = { Contact: CONTACTS, AccountContactRelation: [] };

    /** An org whose reads stop at `most` rows, and say so. */
    const cutAt = (most: number): Pick<PeopleRead, 'query'> => ({
      query: async (soql, onCut) => {
        const statement = parseSoql(soql);
        const rows = selectFrom(RELATED[statement.object as keyof typeof RELATED], statement);
        if (rows.length > most) onCut();
        return rows.slice(0, most);
      },
    });

    it('reads them all, a page at a time in the order of their ids', async () => {
      const { people, taken, asked, left } = org(RELATED, { room: () => 10_000 });
      await people.readFor('Account', [], ACCOUNT);

      expect(taken).toHaveLength(2_500);
      const where = `WHERE AccountId IN ('${id('001', 1)}')`;
      expect(asked.filter((soql) => soql.includes('FROM Contact '))).toEqual([
        expect.stringContaining(`${where} ORDER BY Id LIMIT 2000`),
        expect.stringContaining(`${where} AND Id > '${id('003', 2_000)}' ORDER BY Id LIMIT 2000`),
      ]);
      expect(left).not.toHaveBeenCalled();
    });

    it('goes on from the last row of a read cut short, and takes no table cut so for whole', async () => {
      const { people, taken, told } = org(RELATED, { ...cutAt(1_000), room: () => 10_000 });
      await people.readFor('Account', [], ACCOUNT);
      expect(taken).toHaveLength(2_500);

      const whole = org(RELATED, { ...cutAt(1_000), room: () => 10_000 });
      await whole.people.readWhole('Contact');
      expect(whole.taken).toHaveLength(2_500);
      expect([...told, ...whole.told]).toEqual([]);
    });

    it('stops once no more names are kept, and says so', async () => {
      const kept: Row[] = [];
      const { people, asked, left } = org(RELATED, {
        room: () => 2_000 - kept.length,
        take: (_person, rows) => kept.push(...rows),
      });
      await people.readFor('Account', [], ACCOUNT);

      expect(kept).toHaveLength(2_000);
      expect(asked.filter((soql) => soql.includes('FROM Contact '))).toHaveLength(1);
      expect(left).toHaveBeenCalled();
    });

    it('reads no more of whom a relation names than would be asked for', async () => {
      const relations = CONTACTS.map(({ Id }, n) => ({
        Id: id('07k', n + 1),
        AccountId: id('001', 1),
        ContactId: Id,
      }));
      const { people, asked, left } = org(
        { Contact: [], AccountContactRelation: relations },
        { room: () => 300 },
      );
      await people.readFor('Account', [], ACCOUNT);

      const of = (object: string) => asked.filter((soql) => soql.includes(` FROM ${object} `));
      expect(of('AccountContactRelation')).toHaveLength(1);
      expect(left).toHaveBeenCalled();
    });
  });

  it('lets through what stops the run before a request goes', async () => {
    const { people, asked } = org(
      { CaseContactRole: [] },
      {
        before: () => {
          throw new Error('past the bound');
        },
      },
    );

    await expect(people.readFor('Case', CASE, cases)).rejects.toThrow('past the bound');
    expect(asked).toEqual([]);
  });
});

describe('a table of people read whole', () => {
  const contacts = Array.from({ length: 4_500 }, (_, n) => contact(n + 1));
  const counting = (people: number) => ({ count: async () => people });

  it('reads it a page at a time, past those the run holds, and asks for none of them again', async () => {
    const { people, taken, asked } = org(
      { Contact: contacts, CaseContactRole: [] },
      { ...counting(4_500), room: () => 10_000 },
    );
    people.hold('Contact', contacts.slice(0, 10));
    expect(await people.wholeTableOf('Contact')).toEqual({ people: 4_500, requests: 3 });
    await people.readWhole('Contact');
    await people.readFor('Case', CASE, [{ Id: id('500', 1), ContactId: id('003', 4_400) }]);

    expect(asked).toHaveLength(3);
    expect(taken).toHaveLength(4_490);
    expect(people.beyond).toBe(true);
  });

  it('tells someone it did not show, pointed at all the same', async () => {
    const { people, told, asked } = org({ Contact: contacts.slice(0, 5), CaseContactRole: [] });
    people.hold('Contact', contacts.slice(0, 5));
    people.holdTable('Contact');
    await people.readWhole('Contact');
    await people.readFor(
      'Case',
      CASE,
      [5, 6].map((n) => ({ Id: id('500', n), ContactId: id('003', n) })),
    );

    expect(asked.filter((soql) => soql.includes('FROM Contact'))).toEqual([
      expect.stringContaining(`WHERE Id IN ('${id('003', 6)}')`),
    ]);
    expect(told).toEqual([['Contact', 'RECORD_NOT_VISIBLE', 1]]);
  });

  it('says no name of someone else was read when the run holds them all', async () => {
    const { people } = org({ Contact: contacts.slice(0, 5) }, counting(5));
    people.hold('Contact', contacts.slice(0, 5));
    await people.readWhole('Contact');

    expect(people.beyond).toBe(false);
  });

  it('leaves one of more people than it takes, and still reads those a record points at', async () => {
    const { people, taken, asked, left } = org(
      { Contact: contacts, CaseContactRole: [] },
      counting(4_500),
    );
    await people.readWhole('Contact');
    expect(asked).toEqual([]);
    expect(left).toHaveBeenCalledTimes(1);

    await people.readFor('Case', CASE, [{ Id: id('500', 1), ContactId: id('003', 4_400) }]);
    expect(taken).toEqual([['Contact', `${id('003', 4_400)}: Lindqvist4400`]]);
  });

  it('counts and reads the person accounts alone among the accounts', async () => {
    const counted: string[] = [];
    const { people, asked } = org(
      { Account: [] },
      {
        fields: WITH_PERSONS,
        count: async (soql) => {
          counted.push(soql);
          return 0;
        },
      },
    );
    await people.readWhole('Account');

    expect(counted).toEqual(['SELECT COUNT() FROM Account WHERE IsPersonAccount = true']);
    expect(asked).toEqual([
      'SELECT Id, FirstName, LastName, IsPersonAccount FROM Account ' +
        'WHERE IsPersonAccount = true ORDER BY Id LIMIT 2000',
    ]);
  });
});

describe('what reading them takes', () => {
  it('names the objects a record may lead to', () => {
    expect([...peopleReachedFrom('Case', CASE, { users: true })].sort()).toEqual([
      'Account',
      'Contact',
      'Lead',
      'User',
    ]);
    expect([...peopleReachedFrom('Account', [field('OwnerId', 'User')], { users: false })]).toEqual(
      ['Contact'],
    );
    expect(peopleReachedFrom('Product2', [field('Id')], { users: true }).size).toBe(0);
  });

  it('counts a request per two hundred records, of each relation and each object they lead to', () => {
    // Its roles, then its contacts, its accounts, its leads and its users.
    expect(requestsForThePeopleOf('Case', CASE, 201, { users: true })).toBe(2 * 5);
    expect(requestsForThePeopleOf('Case', CASE, 201, { users: false }, new Set(['Account']))).toBe(
      2 * 3,
    );
    expect(requestsForThePeopleOf('Case', CASE, 0, { users: true })).toBe(0);
  });

  /** What it announces for `rows` of an object, by a count of what the org holds. */
  const announced = async (
    objectApiName: string,
    fields: PointingField[],
    rows: number,
    held: Record<string, Row[]>,
    more: Partial<PeopleRead> = {},
  ): Promise<number> => {
    const read = { users: true, ...more };
    const { people, relations } = countedForThePeopleOf(objectApiName, fields, read);
    const counted = await countsOfPeople([...people, ...relations], {
      count: async (soql) => {
        const { object } = parseSoql(soql);
        if (!held[object]) throw refused('INVALID_TYPE');
        return held[object].length;
      },
      stopped: () => false,
    });
    return requestsForThePeopleOf(objectApiName, fields, rows, read, new Set(), counted);
  };

  /** A campaign of so many members, a contact each. */
  const campaignOf = (members: number) => ({
    Contact: Array.from({ length: members }, (_, n) => contact(n + 1)),
    CampaignMember: Array.from({ length: members }, (_, n) => ({
      Id: id('00v', n + 1),
      CampaignId: id('701', 1),
      ContactId: id('003', n + 1),
      LeadId: null,
    })),
  });

  it('counts those of one record that ties several thousand people, no fewer than are sent', async () => {
    const held = campaignOf(5_000);
    const { people, asked, taken } = org(held, { room: () => 200_000 });
    await people.readFor('Campaign', [field('Id')], [{ Id: id('701', 1) }]);

    // Three pages of the members, and twenty-five lists of two hundred contacts.
    expect(taken).toHaveLength(5_000);
    expect(asked).toHaveLength(3 + 25);
    // By one page and one person a record, it said three: the members, a contact and a lead.
    expect(requestsForThePeopleOf('Campaign', [field('Id')], 1, { users: true })).toBe(3);
    expect(await announced('Campaign', [field('Id')], 1, { ...held, Lead: [] })).toBe(3 + 25);
  });

  it('counts the pages of the contacts of an account, whose names come with them', async () => {
    const contacts = Array.from({ length: 4_100 }, (_, n) =>
      contact(n + 1, { AccountId: id('001', 1) }),
    );
    const { people, asked } = org({ Contact: contacts }, { room: () => 200_000 });
    await people.readFor('Account', [field('Id')], [{ Id: id('001', 1) }]);

    // Three pages of them, and the relations the org says it does not have.
    expect(asked).toHaveLength(3 + 1);
    expect(await announced('Account', [field('Id')], 1, { Contact: contacts })).toBe(3 + 1);
  });

  it('counts the page read past an answer that may be cut, where the query cannot tell', async () => {
    const held = campaignOf(450);
    const cutAt = 200;
    const { people, asked } = org(held, { room: () => 200_000 });
    const query = people['org'].query;
    people['org'].query = async (soql, onCut) => {
      const rows = await query(soql, onCut);
      if (rows.length >= cutAt) onCut();
      return rows;
    };
    await people.readFor('Campaign', [field('Id')], [{ Id: id('701', 1) }]);

    expect(asked).toHaveLength(2 + 3);
    expect(await announced('Campaign', [field('Id')], 1, { ...held, Lead: [] }, { cutAt })).toBe(
      2 + 3,
    );
  });

  it('counts a request for each lookup of a record at someone, no more than there are people', async () => {
    const fields = ['OwnerId', 'CreatedById', 'LastModifiedById'].map((name) =>
      field(name, 'User'),
    );
    const users = Array.from({ length: 600 }, (_, n) => ({
      Id: id('005', n + 1),
      FirstName: 'Nadia',
      LastName: `Ferrand${n}`,
      UserType: 'Standard',
    }));
    const rows = Array.from({ length: 200 }, (_, n) => ({
      Id: id('02i', n + 1),
      OwnerId: id('005', n + 1),
      CreatedById: id('005', n + 201),
      LastModifiedById: id('005', n + 401),
    }));
    const { people, asked } = org({ User: users });
    await people.readFor('Asset', fields, rows);

    expect(asked).toHaveLength(3);
    expect(await announced('Asset', fields, 200, { User: users })).toBe(3);
    expect(await announced('Asset', fields, 200, { User: users.slice(0, 5) })).toBe(1);
  });

  it('counts the accounts that are nobody among those asked for, and no row of a relation the org lacks', async () => {
    const asked: string[] = [];
    const counted = await countsOfPeople(['Account', 'TaskRelation', 'CampaignMember'], {
      count: async (soql) => {
        asked.push(soql);
        if (soql.includes('Account')) return 1_000;
        throw refused('INVALID_TYPE');
      },
      stopped: () => false,
    });

    expect(asked[0]).toBe(
      'SELECT COUNT() FROM Account WHERE IsPersonAccount = true OR IsPersonAccount = false',
    );
    // Any org has campaign members: one that says it has none may not count them.
    expect([...counted]).toEqual([
      ['Account', 1_000],
      ['TaskRelation', 0],
    ]);
  });

  it('asks a count once, and again one that failed', async () => {
    const count = vi
      .fn<(orgId: string, soql: string) => Promise<number>>()
      .mockRejectedValueOnce(new Error('dropped'))
      .mockResolvedValue(3);
    const counted = countedOnce(count, 'src');

    await expect(counted('SELECT COUNT() FROM User')).rejects.toThrow('dropped');
    expect(await counted('SELECT COUNT() FROM User')).toBe(3);
    expect(await counted('SELECT COUNT() FROM User')).toBe(3);
    expect(count).toHaveBeenCalledTimes(2);
  });
});

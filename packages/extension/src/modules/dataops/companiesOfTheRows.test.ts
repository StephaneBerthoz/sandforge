import { describe, expect, it, vi } from 'vitest';
import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import { AnonymizationEngine } from './AnonymizationEngine.js';
import { PeopleOfTheRows, textsFirst, type MaskedObject } from './peopleOfTheRows.js';
import {
  AccountsOfRecords,
  lookupsAtCompanies,
  masksACompany,
  namesItsCompany,
  withItsCompany,
} from './companiesOfTheRows.js';

type Row = Record<string, unknown>;

const id = (prefix: string, at: number): string => prefix + String(at).padStart(12, '0') + 'AAA';
const QUORVATH = id('001', 1);
const NORTHWIND = id('001', 2);
const PERSON = id('001', 3);
const CASE = id('500', 1);
const DEAL = id('006', 1);
const EMAIL = id('02s', 1);
const VISIT = id('a01', 1);

const lookup = (name: string, ...referenceTo: string[]) => ({ name, referenceTo });
const FIELDS: Record<string, Array<{ name: string; referenceTo?: string[] }>> = {
  Account: [{ name: 'Name' }, { name: 'IsPersonAccount' }, lookup('ParentId', 'Account')],
  Contact: [{ name: 'Title' }, { name: 'LastName' }, lookup('AccountId', 'Account')],
  Opportunity: [{ name: 'Name' }, lookup('AccountId', 'Account')],
  Case: [{ name: 'Subject' }, lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')],
  EmailMessage: [
    { name: 'TextBody' },
    lookup('ParentId', 'Case'),
    lookup('RelatedToId', 'Account', 'Case', 'Opportunity', 'Visit__c', 'Lead'),
  ],
  CaseComment: [{ name: 'CommentBody' }, lookup('ParentId', 'Case'), lookup('CreatedById', 'User')],
  Visit__c: [{ name: 'Notes__c' }, lookup('Shop__c', 'Account')],
  Photo__c: [{ name: 'Notes__c' }, lookup('Visit__c', 'Visit__c')],
  Campaign: [{ name: 'Name' }, lookup('ParentId', 'Campaign')],
};

const rule = (
  objectApiName: string,
  fieldApiName: string,
  method: DataOpsAnonymizationRule['method'],
): DataOpsAnonymizationRule => ({ objectApiName, fieldApiName, method, config: {} });

/** An org of `rows`, the statements it was sent, and what a run over it masks. */
function runOver(
  rows: Record<string, Row[]>,
  objects: ReadonlyArray<{ rules: DataOpsAnonymizationRule[]; where?: string }>,
  { everyone = false, refuse }: { everyone?: boolean; refuse?: RegExp } = {},
) {
  const soql: string[] = [];
  const query = vi.fn(async (statement: string) => {
    soql.push(statement);
    if (refuse?.test(statement)) throw new Error('INSUFFICIENT_ACCESS: no');
    const from = /FROM (\w+)/.exec(statement)?.[1] ?? '';
    const [, by] = /WHERE (?:\(.+\) AND )?(\w+) IN/.exec(statement) ?? [];
    const ids = [...statement.matchAll(/'(\w{18})'/g)].map((match) => match[1]);
    const left = /Type != 'Partner'/.test(statement);
    const records = (rows[from] ?? []).filter(
      (row) => ids.includes(String(row[by!])) && !(left && row['Type'] === 'Partner'),
    );
    return { totalSize: records.length, records, done: true };
  });
  const engine = new AnonymizationEngine(undefined, 'the key of a run', everyone);
  const people = new PeopleOfTheRows({
    objects: objects.map(({ rules, where }) => ({
      objectApiName: rules[0]!.objectApiName,
      ...(where ? { where } : {}),
      masked: async (): Promise<MaskedObject> => ({
        rules,
        select: ['Id', ...rules.map((r) => r.fieldApiName)].join(', '),
        rulesOf: () => rules,
        lengths: new Map(),
      }),
    })),
    describe: async (name) => ({ fields: FIELDS[name] ?? [{ name: 'Id' }] }),
    conn: { query, queryMore: vi.fn() } as never,
    engine,
    ...(everyone ? { automatic: {} } : {}),
    about: 'run-1',
    log: vi.fn(),
  });
  /** What the rows of an object are masked to, and written back to the org. */
  const mask = async (objectApiName: string): Promise<Row[]> => {
    const rules = objects.find(({ rules }) => rules[0]!.objectApiName === objectApiName)!.rules;
    const read = rows[objectApiName]!.map((row) =>
      Object.fromEntries(['Id', ...rules.map((r) => r.fieldApiName)].map((f) => [f, row[f]])),
    );
    const around = await people.of(objectApiName, read, () => rules);
    const masked = read.map((row) => engine.anonymize([row], rules, undefined, around!(row))[0]!);
    rows[objectApiName]!.forEach((row, at) => Object.assign(row, masked[at]));
    return masked;
  };
  const accounts = (): string[] => soql.filter((each) => / FROM Account /.test(each));
  return { people, mask, soql, accounts };
}

const NAMES = { rules: [rule('Account', 'Name', 'fake')] };
const SUBJECTS = { rules: [rule('Case', 'Subject', 'redact')] };
const TITLES = { rules: [rule('Contact', 'Title', 'redact'), rule('Contact', 'LastName', 'fake')] };
const orgOf = (): Record<string, Row[]> => ({
  Account: [
    { Id: QUORVATH, Name: 'Quorvath Reliures SARL', Type: 'Customer' },
    { Id: NORTHWIND, Name: 'Northwind Traders', Type: 'Partner' },
    { Id: PERSON, Name: 'Jean Roy', IsPersonAccount: true },
  ],
  Case: [
    { Id: CASE, Subject: 'Devis Quorvath Reliures, quorvath au nord', AccountId: QUORVATH },
    { Id: id('500', 2), Subject: 'QUORVATH RELIURES SARL rappelle', AccountId: QUORVATH },
    { Id: id('500', 3), Subject: 'Comme Quorvath Reliures SARL', AccountId: NORTHWIND },
    { Id: id('500', 4), Subject: 'Quorvath Reliures SARL', AccountId: null },
  ],
  Contact: [
    { Id: id('003', 1), Title: 'Gérante de Quorvath Reliures', LastName: 'X', AccountId: QUORVATH },
  ],
});

describe('the companies of the texts a masking redacts', () => {
  it('take the name the run writes on their account, in the texts tied to it alone', async () => {
    const run = runOver(orgOf(), [SUBJECTS, NAMES]);
    const subjects = (await run.mask('Case')).map(({ Subject }) => Subject);
    const [quorvath] = await run.mask('Account');

    expect(quorvath!['Name']).not.toContain('Quorvath');
    expect(subjects).toEqual([
      `Devis ${String(quorvath!['Name'])}, quorvath au nord`,
      `${String(quorvath!['Name'])} rappelle`,
      // Tied to another company, or to none: whose name it says is not known.
      'Comme Quorvath Reliures SARL',
      'Quorvath Reliures SARL',
    ]);
    // The two accounts, asked for once.
    expect(run.accounts()).toEqual([
      `SELECT Id, Name FROM Account WHERE Id IN ('${QUORVATH}', '${NORTHWIND}')`,
    ]);
  });

  it('are known from the accounts the run masked before, for the title of their contacts', async () => {
    const run = runOver(orgOf(), [NAMES, TITLES]);
    const [quorvath] = await run.mask('Account');
    const [contact] = await run.mask('Contact');

    expect(contact!['Title']).toBe(`Gérante de ${String(quorvath!['Name'])}`);
    expect(run.accounts()).toEqual([]);
  });

  it('keep their name where the run leaves their account as it is, but in one that masks the recognized personal fields', async () => {
    const filtered = { ...NAMES, where: "Type != 'Partner'" };
    const org = orgOf();
    org.Case![2]!['Subject'] = 'Northwind Traders, puis Global';
    const some = runOver(structuredClone(org), [SUBJECTS, filtered]);
    expect((await some.mask('Case'))[2]!['Subject']).toBe('Northwind Traders, puis Global');
    expect(some.people.notRead).toEqual([]);

    const every = runOver(structuredClone(org), [SUBJECTS, filtered], { everyone: true });
    const subjects = (await every.mask('Case')).map(({ Subject }) => String(Subject));
    expect(subjects[2]).toMatch(/^(?!Northwind)\S.*, puis Global$/);
    expect(every.accounts().filter((each) => each.includes("Type != 'Partner'"))).toHaveLength(1);

    const alone = runOver(structuredClone(org), [SUBJECTS], { everyone: true });
    expect((await alone.mask('Case'))[0]!['Subject']).toMatch(/^Devis (?!Quorvath).+ au nord$/);
    expect(await runOver(org, [SUBJECTS]).mask('Case')).toEqual(
      org.Case!.map(({ Id, Subject }) => ({ Id, Subject })),
    );
  });

  it('are no person account, whose name is the person’s', async () => {
    const org = orgOf();
    org.Case = [{ Id: CASE, Subject: 'Atelier Jean Roy', AccountId: PERSON }];
    org.Account![2]!['Name'] = 'Atelier';
    const run = runOver(org, [SUBJECTS], { everyone: true });

    expect((await run.mask('Case'))[0]!['Subject']).toBe('Atelier Jean Roy');
  });

  it('are found through the record an email is about, of an object without a lookup at an account', async () => {
    const org = {
      ...orgOf(),
      Opportunity: [{ Id: DEAL, AccountId: NORTHWIND }],
      EmailMessage: [
        { Id: EMAIL, TextBody: 'Bonjour, Quorvath Reliures', ParentId: CASE, RelatedToId: DEAL },
        { Id: id('02s', 2), TextBody: 'Quorvath Reliures', ParentId: null, RelatedToId: null },
      ],
    };
    const run = runOver(org, [{ rules: [rule('EmailMessage', 'TextBody', 'redact')] }, NAMES]);
    // The lookups, the cases and the deals, their accounts; as many as are sent.
    expect(await run.people.readsPerBatch('EmailMessage')).toBe(1 + 2 + 2);
    const [first, second] = await run.mask('EmailMessage');
    const [quorvath] = await run.mask('Account');

    expect(first!['TextBody']).toBe(`Bonjour, ${String(quorvath!['Name'])}`);
    expect(second!['TextBody']).toBe('Quorvath Reliures');
    expect(run.soql).toContain(`SELECT Id, AccountId FROM Case WHERE Id IN ('${CASE}')`);
    expect(run.soql).toHaveLength(4);
  });

  it('are said unread where the org refuses them, the other lookups of the record read all the same', async () => {
    const run = runOver(orgOf(), [SUBJECTS], { everyone: true, refuse: /FROM Account/ });
    const [first] = await run.mask('Case');

    expect(first!['Subject']).toBe('Devis Quorvath Reliures, quorvath au nord');
    expect(run.people.notRead).toEqual(['Account']);

    const org = orgOf();
    org.Account = org.Account!.slice(0, 1);
    const unseen = runOver(org, [SUBJECTS], { everyone: true });
    await unseen.mask('Case');
    expect(unseen.people.notRead).toEqual(['Account']);
  });

  it('count in the requests two hundred rows take', async () => {
    const reads = (objects: Parameters<typeof runOver>[1], object: string, everyone = false) =>
      runOver({}, objects, { everyone }).people.readsPerBatch(object);

    expect(await reads([SUBJECTS, NAMES], 'Case')).toBe(1 + 1);
    expect(await reads([SUBJECTS], 'Case')).toBe(0);
    const filtered = { ...NAMES, where: 'Type != null' };
    const alone = await reads([SUBJECTS, NAMES], 'Case', true);
    expect(await reads([SUBJECTS, filtered], 'Case', true)).toBe(alone + 1);
    expect(await reads([{ rules: [rule('Campaign', 'Name', 'redact')] }, NAMES], 'Campaign')).toBe(
      0,
    );
  });
});

describe('lookupsAtCompanies', () => {
  it('gives those at accounts, or else those at records that have one', () => {
    const of = (object: string) => lookupsAtCompanies(FIELDS[object]!);

    expect(of('Case')).toEqual([{ field: 'AccountId', objects: ['Account'] }]);
    expect(of('CaseComment')).toEqual([{ field: 'ParentId', objects: ['Case'] }]);
    expect(of('Photo__c')).toEqual([{ field: 'Visit__c', objects: ['Visit__c'] }]);
    expect(of('Campaign')).toEqual([]);
    expect(lookupsAtCompanies([{ ...lookup('AccountId', 'Account'), queryable: false }])).toEqual(
      [],
    );
  });
});

describe('AccountsOfRecords', () => {
  it('reads a record once, and gives its accounts, itself where it is one', async () => {
    const rows = vi.fn(async () => [{ Id: VISIT, Shop__c: QUORVATH }]);
    const accounts = new AccountsOfRecords({
      describe: async (name) => ({ fields: FIELDS[name] ?? [] }),
      rows,
    });
    const photo = { Id: id('a02', 1), Visit__c: VISIT };
    await accounts.readFor(FIELDS['Photo__c']!, [photo]);
    await accounts.readFor(FIELDS['Photo__c']!, [photo]);

    expect(rows).toHaveBeenCalledTimes(1);
    expect(accounts.of(photo)).toEqual([QUORVATH]);
    expect(accounts.of({ Id: QUORVATH, ParentId: NORTHWIND })).toEqual([QUORVATH, NORTHWIND]);
    expect(accounts.of({ Id: CASE, Subject: 'Quorvath Reliures' })).toEqual([]);
  });
});

describe('the order of a masking that writes over the names of accounts', () => {
  it('puts the texts first, the accounts next, and the people last', () => {
    const of = (name: string, ...rules: Array<[string, string]>) => ({
      name,
      rules: rules.map(([field, ruleType]) => ({ fieldPattern: `${name}.${field}`, ruleType })),
    });
    const contact = of('Contact', ['LastName', 'fake'], ['Title', 'redact']);
    const account = of('Account', ['Name', 'fake'], ['Description', 'redact']);
    const deal = of('Opportunity', ['Name', 'redact']);
    const order = (...objects: ReadonlyArray<typeof contact>): string[] =>
      textsFirst(objects, ({ rules }) => rules).map(({ name }) => name);

    expect(order(contact, account, deal)).toEqual(['Opportunity', 'Account', 'Contact']);
    expect(order(contact, account)).toEqual(['Account', 'Contact']);
    expect(order(contact, of('Account', ['Name', 'fake']))).toEqual(['Contact', 'Account']);
    expect(masksACompany('Account', [{ field: 'Name', redacts: true }])).toBe(false);
    expect(masksACompany('Contact', [{ field: 'Name', redacts: false }])).toBe(false);
  });
});

describe('withItsCompany', () => {
  const company = { original: 'Quorvath Reliures SARL', masked: 'Nova Industries' };

  it('gives the company a field of the record names, by its name without the legal form too', () => {
    const values = [{ ...company, field: 'Company' }];
    expect(withItsCompany(values, undefined)?.companies).toEqual([
      { ...company, field: 'Company', short: 'Quorvath Reliures' },
    ]);
    const tied = { original: 'Northwind Traders', masked: 'Horizon Ltd' };
    const around = { companies: [tied], foundIn: () => [] };
    expect(withItsCompany(values, around)?.companies.map(({ original }) => original)).toEqual([
      'Northwind Traders',
      'Quorvath Reliures SARL',
    ]);
  });

  it('gives none where the rest says no company, or where another field holds the name', () => {
    expect(
      withItsCompany([{ original: 'Global SAS', masked: 'X', field: 'Company' }], undefined),
    ).toBeUndefined();
    expect(withItsCompany([{ ...company, field: 'Name' }], undefined)).toBeUndefined();
    expect(['Company', 'CompanyName', 'SuppliedCompany'].map(namesItsCompany)).toEqual([
      true,
      true,
      true,
    ]);
    expect(['Name', 'Title', 'LastName'].map(namesItsCompany)).toEqual([false, false, false]);
  });
});

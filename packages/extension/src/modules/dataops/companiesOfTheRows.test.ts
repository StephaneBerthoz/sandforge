import { describe, expect, it, vi } from 'vitest';
import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import type { AccountsBefore } from './accountsBefore.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { PeopleOfTheRows, textsFirst, type MaskedObject } from './peopleOfTheRows.js';
import {
  AccountsOfRecords,
  CompaniesOfTheRows,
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
  {
    everyone = false,
    refuse,
    before,
    from,
  }: { everyone?: boolean; refuse?: RegExp; before?: AccountsBefore; from?: string } = {},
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
  if (from !== undefined) expect(engine.continueFrom(from)).toBe(true);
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
    accountsBefore: before,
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
  return { people, mask, soql, accounts, engine };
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

describe('the companies of a run that carries on one whose accounts are masked', () => {
  /** What a run kept of accounts before it wrote them, in batches of two. */
  const keptOf = (accounts: readonly Row[], fails?: string): AccountsBefore => ({
    async *kept() {
      for (let at = 0; at < accounts.length; at += 2) yield accounts.slice(at, at + 2);
      if (fails !== undefined) throw new Error(fails);
    },
  });
  /** The org once a run masked its accounts, what it held before, and what a resume carries on from. */
  async function maskedAccounts(more: { everyone?: boolean; where?: string } = {}) {
    const org = orgOf();
    org.Contact!.push({
      Id: id('003', 2),
      Title: 'Chez Northwind Traders',
      LastName: 'Y',
      AccountId: NORTHWIND,
    });
    if (!more.everyone) {
      const [Title, LastName] = ['Jean Roy lui-même', 'Z'];
      org.Contact!.push({ Id: id('003', 3), Title, LastName, AccountId: PERSON });
    }
    const before = structuredClone(org.Account!);
    const { where, ...how } = more;
    const objects = [{ ...NAMES, ...(where ? { where } : {}) }, TITLES];
    const first = runOver(org, objects, how);
    await first.mask('Account');
    org.Account![2]!['Name'] = 'Jean Roy';
    const resume = (more: Parameters<typeof runOver>[2]) =>
      runOver(org, objects, { ...how, from: first.engine.namesGiven(), ...more });
    return { org, before, resume };
  }

  it.each([{ everyone: false }, { everyone: true }])(
    'take the name now on their account, by the one it had in the values kept (%o)',
    async (how) => {
      const { org, before, resume } = await maskedAccounts(how);
      const run = resume({ before: keptOf(before) });
      const titles = (await run.mask('Contact')).map(({ Title }) => Title);

      const [quorvath, northwind] = org.Account!.map(({ Name }) => String(Name));
      expect(quorvath).not.toContain('Quorvath');
      expect(titles).toEqual([
        `Gérante de ${quorvath}`,
        `Chez ${northwind}`,
        ...(how.everyone ? [] : ['Jean Roy lui-même']),
      ]);
      expect(run.people.notRead).toEqual([]);
      expect(run.people.notReadSentence('run-1-snapshot')).toBe('');
    },
  );

  it('are found where the run is filtered by what it wrote over', async () => {
    const where = "Type != 'Partner'";
    const { org, before, resume } = await maskedAccounts({ where });
    // Out of the filter since: read by its Id alone.
    org.Account![0]!['Type'] = 'Partner';
    const run = resume({ before: keptOf(before) });
    const [first] = await run.mask('Contact');

    expect(first!['Title']).toBe(`Gérante de ${String(org.Account![0]!['Name'])}`);
    expect(run.people.notRead).toEqual([]);
  });

  it.each([
    ['none was kept', {}, 'the run this one carries on kept no copy of them'],
    ['they no longer read whole', keptOf([], 'its file is cut short'), 'its file is cut short'],
  ] as const)('are said not known where %s', async (_what, before, why) => {
    const { resume } = await maskedAccounts();
    const run = resume({ before });
    await run.mask('Contact');

    expect(run.people.notRead).toEqual(['Account']);
    const said =
      ' The texts of records tied to accounts masked before may still say the names those ' +
      `accounts had, which this run does not know: ${why}. Read those texts, or mask their ` +
      'fields with a method that replaces them whole, Nullify or Constant.';
    expect(run.people.notReadSentence('run-1-snapshot')).toBe(said);
    expect(run.people.notReadSentence(undefined)).toBe(said);
  });

  it('are said not known of an account out of the filter, where it reads a field written over', async () => {
    const reads = async (where: string) => {
      const { org, resume } = await maskedAccounts({ where });
      org.Account!.splice(0, 2);
      const run = resume({ before: {} });
      await run.mask('Contact');
      return run.people.notRead;
    };

    expect(await reads("Name LIKE 'Q%'")).toEqual(['Account']);
    expect(await reads("Type != 'Partner'")).toEqual([]);
  });

  it('are not said where no text is tied to a company masked before', async () => {
    const { org, before, resume } = await maskedAccounts();
    org.Contact!.splice(0, 2);
    const persons = resume({ before: {} });
    await persons.mask('Contact');
    expect(persons.people.notRead).toEqual([]);

    // One masked by this run is known as it was.
    org.Account = before;
    const its = resume({ before: {} });
    org.Contact = orgOf().Contact!;
    await its.mask('Account');
    const [contact] = await its.mask('Contact');
    expect(contact!['Title']).toBe(`Gérante de ${String(org.Account![0]!['Name'])}`);
    expect(its.people.notRead).toEqual([]);
  });

  it('are said not known of an account masked twice, where the run may have written it before', async () => {
    const { org, before, resume } = await maskedAccounts();
    const again = resume({ before: { again: true } });
    await again.mask('Account');
    await again.mask('Contact');
    expect(again.people.notRead).toEqual(['Account']);

    org.Contact = orgOf().Contact!;
    const known = resume({ before: { ...keptOf(before), again: true } });
    await known.mask('Account');
    const [contact] = await known.mask('Contact');
    expect(contact!['Title']).toBe(`Gérante de ${String(org.Account![0]!['Name'])}`);
    expect(known.people.notRead).toEqual([]);
  });

  it('count one request more for the names their accounts have now', async () => {
    const { before, resume } = await maskedAccounts();

    expect(await resume({}).people.readsPerBatch('Contact')).toBe(2);
    expect(await resume({ before: keptOf(before) }).people.readsPerBatch('Contact')).toBe(3);
    expect(await resume({ before: {} }).people.readsPerBatch('Contact')).toBe(2);
  });
});

describe('the accounts past those a run holds the names of', () => {
  const account = (n: number): Row => ({ Id: id('001', n), Name: `Quorvath Reliures ${n}` });
  const of = (more: { before?: AccountsBefore; most: number }) => {
    const { before, most } = more;
    const lost = vi.fn();
    const masked = async () => ({
      select: 'Id, Name',
      rulesOf: () => [rule('Account', 'Name', 'constant')],
      lengths: new Map<string, number>(),
    });
    const companies = new CompaniesOfTheRows(
      {
        engine: new AnonymizationEngine(undefined, 'the key of a run'),
        everyone: false,
        masked,
        describe: async (name) => ({ fields: FIELDS[name]! }),
        rows: async (_name, ids) => ids.map((Id) => ({ Id, Name: 'Masked' })),
        notGiven: vi.fn(),
        before,
        lost,
      },
      most,
    );
    const originals = async (n: number) => {
      const row = { Id: id('003', n), AccountId: id('001', n) };
      return (await companies.of('Contact', [row]))(row).map(({ original }) => original);
    };
    return { companies, lost, originals };
  };

  it('are said not known, once a text is tied to one of them', async () => {
    const { companies, lost, originals } = of({ most: 2 });
    await companies.take('Account', [1, 2, 3].map(account));

    expect(await originals(2)).toEqual(['Quorvath Reliures 2']);
    expect(lost).not.toHaveBeenCalled();
    await originals(3);
    expect(lost).toHaveBeenCalledWith('a run holds the names of 2 accounts at most');
  });

  it('are said not known of those kept by the run it carries on', async () => {
    const before = {
      async *kept() {
        yield [1, 2, 3].map(account);
      },
    };
    const { lost, originals } = of({ before, most: 2 });

    expect(await originals(2)).toEqual(['Quorvath Reliures 2']);
    expect(lost).not.toHaveBeenCalled();
    await originals(3);
    expect(lost).toHaveBeenCalledWith('a run holds the names of 2 accounts at most');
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

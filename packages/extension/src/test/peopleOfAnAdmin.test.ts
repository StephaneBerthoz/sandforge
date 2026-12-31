import { afterEach, describe, expect, it, vi } from 'vitest';

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';
import { field, ID, lookup, type CompanyField, type CompanyRow } from './companyTexts.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World } from './everyEngine.js';

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The texts about someone who is a record of an object an admin added: a
 * patient named by two fields, a tenant named by the record's own name. Each
 * engine reads them for whom the text's record points at, whether it copies
 * that object or not, as it does for a contact; and leaves the name of a record
 * that is nobody, a project, as it is.
 */

const FIELDS: Readonly<Record<string, readonly CompanyField[]>> = {
  Account: [ID, field('Name', 'string', 255, { nillable: false })],
  Patient__c: [
    ID,
    field('Name', 'string', 80),
    field('First_Name__c', 'string', 80),
    field('Last_Name__c', 'string', 80),
    field('Email__c', 'email', 80),
  ],
  Tenant__c: [ID, field('Name', 'string', 80), field('Birthdate__c', 'date', 0)],
  Project__c: [ID, field('Name', 'string', 80), field('Code__c', 'string', 20)],
  Case: [
    ID,
    field('Subject'),
    lookup('AccountId', 'Account'),
    lookup('Patient__c', 'Patient__c'),
    lookup('Tenant__c', 'Tenant__c'),
    lookup('Project__c', 'Project__c'),
  ],
  CaseComment: [ID, field('CommentBody', 'textarea', 4_000), lookup('ParentId', 'Case')],
  Task: [
    ID,
    field('Subject', 'combobox'),
    lookup('WhatId', 'Account', 'Case', 'Project__c', 'Tenant__c', 'Patient__c'),
  ],
};

const PREFIXES: Readonly<Record<string, string>> = {
  Account: '001',
  Patient__c: 'a0P',
  Tenant__c: 'a0T',
  Project__c: 'a0J',
  Case: '500',
  CaseComment: '00a',
  Task: '00T',
};
const id = (objectApiName: string, n: number): string =>
  canonicalRecordId(`${PREFIXES[objectApiName]}S${String(n).padStart(11, '0')}`)!;

/** A case, on what it names alone. */
const aCase = (n: number, Subject: string, on: Partial<Record<string, string>>): CompanyRow => ({
  Id: id('Case', n),
  Subject,
  AccountId: null,
  Patient__c: null,
  Tenant__c: null,
  Project__c: null,
  ...on,
});

const WORLD: World = {
  fields: FIELDS,
  prefixes: PREFIXES,
  records: (): Record<string, CompanyRow[]> => ({
    Account: [{ Id: id('Account', 1), Name: 'Quorvath Reliures SARL' }],
    Patient__c: [
      {
        Id: id('Patient__c', 1),
        Name: 'P-0001',
        First_Name__c: 'Octavia',
        Last_Name__c: 'Pemberwick',
        Email__c: 'octavia.p@web.example',
      },
    ],
    Tenant__c: [
      { Id: id('Tenant__c', 1), Name: 'Ottoline Fairweather', Birthdate__c: '1971-02-03' },
    ],
    Project__c: [{ Id: id('Project__c', 1), Name: 'Harbour Bridge', Code__c: 'HB' }],
    Case: [
      aCase(1, 'Octavia Pemberwick called', { Patient__c: id('Patient__c', 1) }),
      aCase(2, 'Mme Pemberwick, Octavia', { Patient__c: id('Patient__c', 1) }),
      aCase(3, 'Ottoline Fairweather, bail', { Tenant__c: id('Tenant__c', 1) }),
      aCase(4, 'Harbour Bridge delayed', { Project__c: id('Project__c', 1) }),
      // About nobody: a first name alone is anyone's.
      aCase(5, 'Octavia called', {}),
    ],
    CaseComment: [
      { Id: id('CaseComment', 1), CommentBody: 'Octavia injoignable', ParentId: id('Case', 1) },
    ],
    Task: [
      { Id: id('Task', 1), Subject: 'Call Octavia', WhatId: id('Patient__c', 1) },
      { Id: id('Task', 2), Subject: 'Call Ottoline', WhatId: id('Tenant__c', 1) },
      { Id: id('Task', 3), Subject: 'Harbour visit', WhatId: id('Project__c', 1) },
    ],
  }),
  waves: [['Account', 'Patient__c', 'Tenant__c', 'Project__c'], ['Case'], ['CaseComment', 'Task']],
  empty: ['Contact', 'User', 'Lead', 'CaseContactRole', 'TaskRelation', 'AccountContactRelation'],
};
// What an empty object is described as.
const described: World = {
  ...WORLD,
  fields: {
    ...FIELDS,
    Contact: [
      ID,
      field('FirstName', 'string', 40),
      field('LastName', 'string', 80, { nillable: false }),
      lookup('AccountId', 'Account'),
    ],
  },
  records: () => ({ ...WORLD.records(), Contact: [] }),
  prefixes: { ...PREFIXES, Contact: '003' },
};

afterEach(deleteWhatRunsWrote);

describe.each(ENGINES)('someone who is a record of an admin, read by $engine', (engine) => {
  const { run, overALongText } = engine;

  it.each([
    ['everything', []],
    ['none of them', ['Patient__c', 'Tenant__c']],
    ['neither them nor the project', ['Patient__c', 'Tenant__c', 'Project__c']],
    ['no case', ['Case']],
    ['neither them nor the case', ['Patient__c', 'Tenant__c', 'Case']],
  ])('is replaced in the texts about them, of a run that copies %s', async (_of, left) => {
    const written = await run(
      new Org(described),
      Object.keys(FIELDS).filter((name) => !left.includes(name)),
    );
    const said = (object: string, n: number, name: string): string =>
      String(written.get(id(object, n))?.[name]);

    const first = said('Task', 1, 'Subject').replace(/^Call /, '');
    expect(first).toMatch(/^(?!Octavia)\p{Lu}\p{L}+$/u);
    if (!left.includes('Patient__c')) {
      expect(said('Patient__c', 1, 'First_Name__c')).toBe(first);
    }
    expect(said('CaseComment', 1, 'CommentBody')).toBe(overALongText ?? `${first} injoignable`);
    expect(said('Task', 2, 'Subject')).toMatch(/^Call (?!Ottoline)\p{Lu}\p{L}+$/u);
    expect(said('Task', 3, 'Subject')).toBe('Harbour visit');
    if (left.includes('Case')) return;
    const [, last] = said('Case', 1, 'Subject').split(' ');
    expect(last).not.toBe('Pemberwick');
    expect(said('Case', 1, 'Subject')).toBe(`${first} ${last} called`);
    expect(said('Case', 2, 'Subject')).toBe(`Mme ${last}, ${first}`);
    expect(said('Case', 3, 'Subject')).toMatch(/^(?!.*(?:Ottoline|Fairweather)).+, bail$/);
    expect(said('Case', 4, 'Subject')).toBe('Harbour Bridge delayed');
    expect(said('Case', 5, 'Subject')).toBe('Octavia called');
  });

  it('is replaced on their own record too where no record fills the field that says its object is of people', async () => {
    const records = (): Record<string, CompanyRow[]> => {
      const all = described.records();
      return {
        ...all,
        Tenant__c: all['Tenant__c']!.map((row) => ({ ...row, Birthdate__c: null })),
      };
    };
    const written = await run(new Org({ ...described, records }), Object.keys(FIELDS));
    const name = String(written.get(id('Tenant__c', 1))?.['Name']);
    expect(name).not.toMatch(/Ottoline|Fairweather/);
    const about = String(written.get(id('Case', 3))?.['Subject']);
    expect(about).toMatch(/^(?!.*(?:Ottoline|Fairweather)).+, bail$/);
    expect(about).toBe(`${name}, bail`);
  });
});

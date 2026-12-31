import { afterEach, describe, expect, it, vi } from 'vitest';

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';
import { field, ID, lookup, type CompanyField, type CompanyRow } from './companyTexts.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World } from './everyEngine.js';

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The name of someone the run copies, held whole by the record of another:
 * who wrote in on a case, who sent an email, whose assistant they are. Each
 * engine writes there the name it gives them on their own record, and the
 * same in the texts beside it.
 */

const FIELDS: Readonly<Record<string, readonly CompanyField[]>> = {
  Account: [ID, field('Name', 'string', 255, { nillable: false })],
  Contact: [
    ID,
    field('FirstName', 'string', 40),
    field('LastName', 'string', 80, { nillable: false }),
    // Composed by the org, which finds them by it.
    field('Name', 'string', 121, { createable: false, updateable: false }),
    field('AssistantName', 'string', 40),
    field('Manager_Name__c', 'string', 80),
    field('Title', 'string', 128),
    lookup('AccountId', 'Account'),
  ],
  Case: [
    ID,
    field('Subject'),
    field('SuppliedName', 'string', 80),
    field('SuppliedEmail', 'email', 80),
    lookup('AccountId', 'Account'),
    lookup('ContactId', 'Contact'),
  ],
  EmailMessage: [
    ID,
    field('Subject', 'string', 3000),
    field('FromName', 'string', 1000),
    field('FromAddress', 'email', 1000),
    lookup('ParentId', 'Case'),
  ],
};
const id = (prefix: string, n: number): string =>
  canonicalRecordId(`${prefix}S${String(n).padStart(11, '0')}`)!;

const contact = (
  n: number,
  FirstName: string,
  LastName: string,
  AssistantName: string | null,
  Title: string | null,
  Manager_Name__c: string | null = null,
): CompanyRow => ({
  Id: id('003', n),
  FirstName,
  LastName,
  Name: `${FirstName} ${LastName}`,
  AssistantName,
  Title,
  Manager_Name__c,
  AccountId: null,
});

const WORLD: World = {
  fields: FIELDS,
  prefixes: { Account: '001', Contact: '003', Case: '500', EmailMessage: '02s' },
  records: (): Record<string, CompanyRow[]> => ({
    Account: [{ Id: id('001', 1), Name: 'Quorvath Reliures SARL' }],
    Contact: [
      // Before the record of the assistant, and after it.
      contact(
        1,
        'Zelmira',
        'Quillon',
        'Astrid Lindqvist',
        'Ask Astrid Lindqvist, or Mrs Lindqvist',
      ),
      contact(2, 'Astrid', 'Lindqvist', null, null),
      contact(6, 'Heike', 'Zimmermann', null, 'Reports to Astrid Lindqvist', 'Astrid Lindqvist'),
      contact(3, 'Tor', 'Halvorsen', 'Lindqvist, Astrid', 'Ask Astrid Lindqvist'),
      // An assistant who has no record, of two people.
      contact(4, 'Marius', 'Kesselring', 'Odile Vasseur', 'Ask Odile Vasseur'),
      contact(5, 'Edgar', 'Brannock', 'Odile Vasseur', 'Ask Odile Vasseur'),
    ],
    Case: [
      {
        Id: id('500', 1),
        Subject: 'Astrid Lindqvist wrote in',
        SuppliedName: 'Astrid Lindqvist',
        SuppliedEmail: 'front.desk@quorvath.example',
        AccountId: null,
        ContactId: id('003', 1),
      },
    ],
    EmailMessage: [
      {
        Id: id('02s', 1),
        Subject: 'From Astrid Lindqvist',
        FromName: 'Astrid Lindqvist',
        FromAddress: 'front.desk@quorvath.example',
        ParentId: id('500', 1),
      },
    ],
  }),
  waves: [['Account'], ['Contact'], ['Case'], ['EmailMessage']],
  empty: ['User', 'Lead', 'CaseContactRole', 'OpportunityContactRole', 'CampaignMember'],
};

afterEach(deleteWhatRunsWrote);

describe.each(ENGINES)('a name held on the record of another, written by $engine', ({ run }) => {
  it('is the one their own record is given, and that of the texts beside it', async () => {
    const written = await run(new Org(WORLD), Object.keys(FIELDS));
    const of = (prefix: string, n: number, name: string): string =>
      String(written.get(id(prefix, n))?.[name]);
    const [first, last] = [of('003', 2, 'FirstName'), of('003', 2, 'LastName')];
    expect(`${first} ${last}`).not.toMatch(/Astrid|Lindqvist/);

    expect({
      assistant: of('003', 1, 'AssistantName'),
      theirTitle: of('003', 1, 'Title'),
      turned: of('003', 3, 'AssistantName'),
      anotherTitle: of('003', 3, 'Title'),
      manager: of('003', 6, 'Manager_Name__c'),
      theirReport: of('003', 6, 'Title'),
      wroteIn: of('500', 1, 'SuppliedName'),
      subject: of('500', 1, 'Subject'),
      sender: of('02s', 1, 'FromName'),
      about: of('02s', 1, 'Subject'),
    }).toEqual({
      assistant: `${first} ${last}`,
      theirTitle: `Ask ${first} ${last}, or Mrs ${last}`,
      turned: `${last}, ${first}`,
      anotherTitle: `Ask ${first} ${last}`,
      manager: `${first} ${last}`,
      theirReport: `Reports to ${first} ${last}`,
      wroteIn: `${first} ${last}`,
      subject: `${first} ${last} wrote in`,
      sender: `${first} ${last}`,
      about: `From ${first} ${last}`,
    });
  });

  it('is one and the same for someone who has no record there', async () => {
    const written = await run(new Org(WORLD), Object.keys(FIELDS));
    const [one, other] = [4, 5].map((n) => written.get(id('003', n))!);
    expect(String(one!['AssistantName'])).not.toMatch(/Odile|Vasseur/);
    expect(other!['AssistantName']).toBe(one!['AssistantName']);
    expect(one!['Title']).toBe(`Ask ${String(one!['AssistantName'])}`);
    expect(other!['Title']).toBe(one!['Title']);
  });
});

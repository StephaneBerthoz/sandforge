import { afterEach, describe, expect, it, vi } from 'vitest';

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';
import { field, ID, lookup, type CompanyField, type CompanyRow } from './companyTexts.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World } from './everyEngine.js';

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * People and companies called by a word, White or Total, on their own records
 * and on the cases about them: each engine leaves the word where it says a
 * colour, a day, an object or an amount, and replaces the name.
 */

const FIELDS: Readonly<Record<string, readonly CompanyField[]>> = {
  Account: [
    ID,
    field('Name', 'string', 255, { nillable: false }),
    field('Description', 'textarea', 32_000),
  ],
  Contact: [
    ID,
    field('FirstName', 'string', 40),
    field('LastName', 'string', 80, { nillable: false }),
    field('Title', 'string', 128),
    field('Description', 'textarea', 32_000),
    lookup('AccountId', 'Account'),
  ],
  Case: [
    ID,
    field('Subject'),
    field('Description', 'textarea', 32_000),
    lookup('AccountId', 'Account'),
    lookup('ContactId', 'Contact'),
  ],
};
const id = (prefix: string, n: number): string =>
  canonicalRecordId(`${prefix}S${String(n).padStart(11, '0')}`)!;

/** Each with a text where the word stays, and one that names them, `*` where the name goes. */
const PEOPLE = [
  ['White', 'Colour: White', 'Seen with *, wants White paint'],
  ['Monday', 'Sent: Monday, May 4, 2026 9:00 AM', '* called back on Monday morning'],
  ['Case', 'SELECT Id FROM Case', 'Ask * about Support Case 0012'],
  ['You', 'Thank You for your order', 'Dear *, thank You'],
  ['Price', 'List Price: 45 EUR', 'Mr * asks for the Price List'],
] as const;
const COMPANIES = [
  ['Total', 'Total: 12 500 EUR', '* called. Grand Total 12 500 EUR'],
  ['Next', 'Next step: call', 'Order of *. Next step: call'],
  ['Box', 'PO Box 123', 'Meeting at *, PO Box 123'],
  ['Free', 'Free shipping', 'Client: *. Free shipping'],
  ['Orange', 'Colour: Orange', 'The * technician came. Colour: Orange'],
  ['Apple', 'an apple a day', 'Our * contact left, an apple a day'],
] as const;

const WORLD: World = {
  fields: FIELDS,
  prefixes: { Account: '001', Contact: '003', Case: '500' },
  records: (): Record<string, CompanyRow[]> => {
    const named = (text: string, name: string): string => text.replace('*', name);
    return {
      Account: COMPANIES.map(([Name, word, said], at) => ({
        Id: id('001', at + 1),
        Name,
        Description: `${word}\n${named(said, Name)}`,
      })),
      Contact: PEOPLE.map(([LastName, word, said], at) => ({
        Id: id('003', at + 1),
        FirstName: 'Zelmira',
        LastName,
        Title: word,
        Description: named(said, LastName),
        AccountId: null,
      })),
      Case: [
        ...PEOPLE.map(([name, word, said], at) => ({
          Id: id('500', at + 1),
          Subject: word,
          Description: named(said, name),
          AccountId: null,
          ContactId: id('003', at + 1),
        })),
        ...COMPANIES.map(([name, word, said], at) => ({
          Id: id('500', at + 11),
          Subject: word,
          Description: named(said, name),
          AccountId: id('001', at + 1),
          ContactId: null,
        })),
      ],
    };
  },
  waves: [['Account'], ['Contact'], ['Case']],
  empty: ['User', 'Lead', 'CaseContactRole', 'OpportunityContactRole', 'CampaignMember'],
};

afterEach(deleteWhatRunsWrote);

describe.each(ENGINES)(
  'a name that is a word as well, read by $engine',
  ({ run, overALongText }) => {
    it('goes where it names someone or a company, and stays where it says the word', async () => {
      const written = await run(new Org(WORLD), ['Account', 'Contact', 'Case']);
      const of = (prefix: string, n: number, name: string): string =>
        String(written.get(id(prefix, n))?.[name]);
      /** What a long text becomes, one an engine writes over whole apart. */
      const long = (expected: string): string => overALongText ?? expected;

      for (const [at, [name, word, said]] of PEOPLE.entries()) {
        const madeUp = of('003', at + 1, 'LastName');
        expect(madeUp).not.toBe(name);
        const expected = said.replace('*', madeUp);
        expect(of('003', at + 1, 'Title')).toBe(word);
        expect(of('003', at + 1, 'Description')).toBe(long(expected));
        expect(of('500', at + 1, 'Subject')).toBe(word);
        expect(of('500', at + 1, 'Description')).toBe(long(expected));
      }
      for (const [at, [name, word, said]] of COMPANIES.entries()) {
        const madeUp = of('001', at + 1, 'Name');
        expect(madeUp).not.toBe(name);
        const expected = said.replace('*', madeUp);
        expect(of('001', at + 1, 'Description')).toBe(long(`${word}\n${expected}`));
        expect(of('500', at + 11, 'Subject')).toBe(word);
        expect(of('500', at + 11, 'Description')).toBe(long(expected));
      }
    });
  },
);

import { describe, expect, it } from 'vitest';
import { ForgeAnonymizer } from '../../forge/ForgeAnonymizer.js';
import { replayNamesOf, type ReplayNamed } from './replayNames.js';

const SALT = 'a-salt-of-the-test';
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const key = (object: string, id: string): string => `${object}-${id}`;

const ACCOUNT: ReplayNamed = {
  objectApiName: 'Account',
  fields: [{ name: 'Name', type: 'string' }],
  records: [
    { referenceId: key('Account', fakeId('001', 1)), fields: { Name: 'Orange Bleue' } },
    { referenceId: key('Account', fakeId('001', 2)), fields: { Name: 'Total' } },
  ],
};
const CONTACT: ReplayNamed = {
  objectApiName: 'Contact',
  fields: [
    { name: 'FirstName', type: 'string' },
    { name: 'LastName', type: 'string' },
  ],
  records: [
    {
      referenceId: key('Contact', fakeId('003', 1)),
      fields: {
        FirstName: 'Marie',
        LastName: 'Dupont',
        AccountId: key('Account', fakeId('001', 1)),
      },
    },
  ],
};
const NOTE: ReplayNamed = {
  objectApiName: 'Case',
  fields: [],
  records: [
    {
      referenceId: key('Case', fakeId('500', 1)),
      fields: { ContactId: key('Contact', fakeId('003', 1)) },
    },
  ],
};

describe('replayNamesOf', () => {
  const anonymizer = new ForgeAnonymizer(undefined, SALT);
  const namesOf = replayNamesOf(anonymizer, [NOTE, ACCOUNT, CONTACT]);

  it('finds a person of another record by the name the replay writes on it, drawn by its key', () => {
    const [written] = anonymizer.anonymize({
      objectApiName: 'Contact',
      records: [{ FirstName: 'Marie', LastName: 'Dupont' }],
      sourceIds: [CONTACT.records[0]!.referenceId],
      fields: CONTACT.fields,
      methods: {},
    });
    const text = 'Ask DUPONT Marie, Rose waters the garden.';

    const found = namesOf(NOTE)(0)?.foundIn(text, []) ?? [];
    expect(found.map(({ start, end }) => text.slice(start, end))).toEqual(['DUPONT Marie']);
    expect(found[0]!.replacement).toBe(
      `${String(written!.LastName)} ${String(written!.FirstName)}`,
    );
  });

  it('finds two words that are a name as often, but where the sentence says the words', () => {
    const rose = (FirstName: string, LastName: string): ReplayNamed => ({
      ...CONTACT,
      records: [{ referenceId: key('Contact', fakeId('003', 2)), fields: { FirstName, LastName } }],
    });
    const found = (first: string, last: string, text: string): string[] => {
      const names = replayNamesOf(anonymizer, [NOTE, rose(first, last)])(NOTE)(0);
      return (names?.foundIn(text, []) ?? []).map(({ start, end }) => text.slice(start, end));
    };
    expect(found('Rose', 'Waters', 'the waters rose by 3 cm')).toEqual([]);
    expect(found('Rose', 'Waters', 'New customer waters rose')).toEqual(['waters rose']);
    expect(found('Sandy', 'Fields', 'Complaint against sandy fields')).toEqual(['sandy fields']);
  });

  it('finds a last name alone in the text of a record that points at its person, and after a title in any', () => {
    const found = (object: ReplayNamed, text: string): string[] =>
      (namesOf(object)(0)?.foundIn(text, []) ?? []).map(({ start, end }) => text.slice(start, end));

    expect(found(NOTE, 'Dupont rappelle demain')).toEqual(['Dupont']);
    expect(found(ACCOUNT, 'Dupont rappelle demain')).toEqual([]);
    expect(found(ACCOUNT, 'Mme Dupont rappelle demain')).toEqual(['Dupont']);
  });

  it('gives a record the companies it points at, by the keys the replay links records with', () => {
    const companies = (object: ReplayNamed): string[] =>
      (namesOf(object)(0)?.companies ?? []).map(({ original }) => original);

    expect(companies(CONTACT)).toEqual(['Orange Bleue']);
    // Through its contact, one record further; never one it is not tied to.
    expect(companies(NOTE)).toEqual(['Orange Bleue']);
  });

  it('gives a record the company of an account it does not set up, as it was read', () => {
    const [CASE, QUORVATH] = [fakeId('500', 1), fakeId('001', 9)];
    const people = {
      named: [
        {
          objectApiName: 'Account',
          selected: ['Name'],
          rows: [
            { Id: QUORVATH, Name: 'Quorvath Reliures' },
            // Set up by the replay: its name is the one written there.
            { Id: fakeId('001', 1), Name: 'Another' },
          ],
        },
      ],
      pointedAtBy: new Map([[CASE.slice(0, 15), [QUORVATH, fakeId('001', 1)]]]),
    };
    const names = replayNamesOf(anonymizer, [NOTE, ACCOUNT, CONTACT], people)(NOTE)(0);

    expect(names?.companies.map(({ original }) => original).sort()).toEqual([
      'Orange Bleue',
      'Quorvath Reliures',
    ]);
    const made = names?.companies.find(({ original }) => original === 'Quorvath Reliures')?.masked;
    expect(made).toMatch(/^(?!Quorvath)\S/);
  });

  it('gives no name of a record it was not given', () => {
    expect(namesOf(NOTE)(7)).toBeUndefined();
  });
});

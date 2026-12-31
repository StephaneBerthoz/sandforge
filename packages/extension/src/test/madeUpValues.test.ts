import { afterEach, describe, expect, it, vi } from 'vitest';

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';
import { field, ID, lookup, type CompanyField, type CompanyRow } from './companyTexts.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World, type Written } from './everyEngine.js';

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What each engine writes in place of the address and of the numbers of
 * someone, in the fields that hold them and in the texts that quote them.
 */

const FIELDS: Readonly<Record<string, readonly CompanyField[]>> = {
  Account: [ID, field('Name', 'string', 255, { nillable: false })],
  Contact: [
    ID,
    field('FirstName', 'string', 40),
    field('LastName', 'string', 80, { nillable: false }),
    field('Phone', 'phone', 40),
    field('MobilePhone', 'phone', 40),
    field('OtherPhone', 'phone', 40),
    field('Second_Phone__c', 'phone', 40),
    field('Phone_Backup__c', 'string', 40),
    field('Email', 'email', 80),
    field('Contact_Email__c', 'string', 24),
    field('Second_Email__c', 'string', 28),
    field('Old_Email__c', 'string', 20),
    field('Code_Email__c', 'string', 14),
    lookup('AccountId', 'Account'),
  ],
  Case: [ID, field('Subject'), lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')],
};

const PREFIXES: Readonly<Record<string, string>> = { Account: '001', Contact: '003', Case: '500' };
const id = (objectApiName: string, n: number): string =>
  canonicalRecordId(`${PREFIXES[objectApiName]}S${String(n).padStart(11, '0')}`)!;

const EVERY_OBJECT = Object.keys(FIELDS);

/** The org that holds those contacts, and those cases of theirs. */
const worldOf = (contacts: CompanyRow[], cases: CompanyRow[] = []): World => ({
  fields: FIELDS,
  prefixes: PREFIXES,
  records: () => ({
    Account: [{ Id: id('Account', 1), Name: 'Quorvath Reliures SARL' }],
    Contact: contacts.map((contact) => ({ AccountId: null, ...contact })),
    Case: cases.map((row) => ({ AccountId: null, ...row })),
  }),
  waves: [['Account'], ['Contact'], ['Case']],
  empty: ['Lead', 'User', 'Group'],
});

afterEach(deleteWhatRunsWrote);

const of = (written: Written, record: string, name: string): string =>
  String(written.get(record)?.[name] ?? '');

describe.each(ENGINES)('the address a short field takes, written by $engine', ({ run }) => {
  it('is whole and reaches no one, shorter where its field is, or none', async () => {
    const contacts = Array.from({ length: 40 }, (_, at) => ({
      Id: id('Contact', at + 1),
      FirstName: 'Imogen',
      LastName: 'Tresilian',
      Contact_Email__c: `jo${at}@b.example`,
      Second_Email__c: `jo${at}@b.example`,
      Old_Email__c: `jo${at}@b.example`,
      Code_Email__c: `j${at}@b.example`,
    }));
    const written = await run(new Org(worldOf(contacts)), EVERY_OBJECT);

    for (const name of ['Contact_Email__c', 'Second_Email__c', 'Old_Email__c']) {
      const given = contacts.map(({ Id }) => of(written, Id, name));
      const { length } = FIELDS.Contact.find((one) => one.name === name)!;
      // A clone and a replay make an address unreachable first, and leave out one
      // whose field has no room for the ending they give it.
      if (length < 24 && given.every((address) => address === '')) continue;
      for (const address of given) {
        expect(address).toMatch(/^[a-z0-9_.-]+@example\.invalid$/);
        expect(address.length).toBeLessThanOrEqual(length);
      }
      expect(new Set(given).size).toBe(contacts.length);
    }
    // No address of that domain fits: nothing that could be read as another's.
    for (const { Id } of contacts) expect(of(written, Id, 'Code_Email__c')).not.toMatch(/@/);
  });
});

/** The two contacts of one switchboard, each with a mobile of their own. */
const COLLEAGUES: CompanyRow[] = [
  {
    Id: id('Contact', 1),
    FirstName: 'Imogen',
    LastName: 'Tresilian',
    Phone: '01 98 76 54 32',
    MobilePhone: '06 12 34 56 78',
    OtherPhone: '+33 1 97 65 43 21',
    Second_Phone__c: '0198765431',
    Phone_Backup__c: '01.98.76.54.30',
  },
  {
    Id: id('Contact', 2),
    FirstName: 'Robert',
    LastName: 'Kesselring',
    Phone: '01 98 76 54 32',
    MobilePhone: '07 98 11 22 33',
    OtherPhone: 'ask for Mrs Quill',
  },
];

const PHONES = ['Phone', 'MobilePhone', 'OtherPhone', 'Second_Phone__c', 'Phone_Backup__c'];

describe.each(ENGINES.filter(({ engine }) => !/Sync|frozen/.test(engine)))(
  'the phones of someone, written by $engine',
  ({ run }) => {
    it('are fictional ones in the layout of theirs, two for two and one for one two people share', async () => {
      const written = await run(new Org(worldOf(COLLEAGUES)), EVERY_OBJECT);
      const [first, second] = COLLEAGUES.map(({ Id }) =>
        Object.fromEntries(PHONES.map((name) => [name, of(written, Id, name)])),
      );

      expect(first).toEqual({
        Phone: expect.stringMatching(/^06 39 98 \d\d \d\d$/),
        MobilePhone: expect.stringMatching(/^06 39 98 \d\d \d\d$/),
        OtherPhone: expect.stringMatching(/^\+33 6 39 98 \d\d \d\d$/),
        Second_Phone__c: expect.stringMatching(/^063998\d{4}$/),
        Phone_Backup__c: expect.stringMatching(/^06\.39\.98\.\d\d\.\d\d$/),
      });
      expect(new Set(Object.values(first).map((number) => number.slice(-5))).size).toBe(5);
      expect(second.Phone).toBe(first.Phone);
      expect(second.MobilePhone).toMatch(/^06 39 98 \d\d \d\d$/);
      expect(second.MobilePhone).not.toBe(first.MobilePhone);
      // No word typed beside a number, or in place of one, is copied.
      expect(second.OtherPhone).toMatch(/^\+3363998\d{4}$/);
    });
  },
);

describe.each(ENGINES.filter(({ engine }) => /Autopilot|in place/.test(engine)))(
  'the phones of someone, written again by $engine under the same key',
  ({ run }) => {
    it('are the same ones', async () => {
      const [one, two] = [
        await run(new Org(worldOf(COLLEAGUES)), EVERY_OBJECT),
        await run(new Org(worldOf(COLLEAGUES)), EVERY_OBJECT),
      ];
      for (const { Id } of COLLEAGUES) {
        for (const name of PHONES) expect(of(two, Id, name)).toBe(of(one, Id, name));
      }
    });
  },
);

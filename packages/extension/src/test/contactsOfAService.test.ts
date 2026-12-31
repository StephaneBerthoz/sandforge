import { afterEach, describe, expect, it, vi } from 'vitest';

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';
import { field, ID, lookup, type CompanyField, type CompanyRow } from './companyTexts.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World } from './everyEngine.js';

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * Contacts typed for a service, a document or a place: each engine leaves
 * those words in every record, and takes them for the contact's name on their
 * own, with their capitals alone.
 */

const FIELDS: Readonly<Record<string, readonly CompanyField[]>> = {
  Account: [ID, field('Name', 'string', 255, { nillable: false })],
  Contact: [
    ID,
    field('FirstName', 'string', 40),
    field('LastName', 'string', 80, { nillable: false }),
    field('Title', 'string', 128),
    lookup('AccountId', 'Account'),
  ],
  Case: [ID, field('Subject'), lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')],
};
const id = (prefix: string, n: number): string =>
  canonicalRecordId(`${prefix}S${String(n).padStart(11, '0')}`)!;

const CONTACTS = [
  ['Help', 'Desk'],
  ['Purchase', 'Order'],
  ['Front', 'Office'],
  ['San', 'Marino'],
  ['Quality', 'Control'],
  [null, 'Delivery Address'],
  ['Robert', 'Kesselring'],
] as const;

/** Of the case of someone else, all of which stay. */
const OF_OTHERS = [
  'open a help desk ticket',
  'the front office and the back office',
  'a purchase order is missing',
  'Purchase order 4500012345',
  'quality control failed',
  'Delivery to San Marino',
  'Delivery address: see the Help Desk',
];

const WORLD: World = {
  fields: FIELDS,
  prefixes: { Account: '001', Contact: '003', Case: '500' },
  records: (): Record<string, CompanyRow[]> => ({
    Account: [{ Id: id('001', 1), Name: 'Quorvath Reliures SARL' }],
    Contact: CONTACTS.map(([FirstName, LastName], at) => ({
      Id: id('003', at + 1),
      FirstName,
      LastName,
      Title: at === 0 ? 'Help Desk, who open a help desk ticket' : null,
      AccountId: null,
    })),
    Case: [
      ...OF_OTHERS.map((Subject, at) => ({
        Id: id('500', at + 1),
        Subject,
        AccountId: null,
        ContactId: id('003', 7),
      })),
      // A masking in place knows those its records point at.
      ...CONTACTS.map(([, last], at) => ({
        Id: id('500', at + 11),
        Subject: `Order 12 of the ${last.toLowerCase()}`,
        AccountId: null,
        ContactId: id('003', at + 1),
      })),
      {
        Id: id('500', 21),
        Subject: 'Help Desk asks: is it a help desk ticket?',
        AccountId: null,
        ContactId: id('003', 1),
      },
    ],
  }),
  waves: [['Account'], ['Contact'], ['Case']],
  empty: ['User', 'Lead', 'CaseContactRole', 'OpportunityContactRole', 'CampaignMember'],
};

afterEach(deleteWhatRunsWrote);

describe.each(ENGINES)('a contact typed for a service, read by $engine', ({ run }) => {
  it('leaves the words in the texts of others, and in lower case in its own', async () => {
    const written = await run(new Org(WORLD), ['Account', 'Contact', 'Case']);
    const subject = (n: number): string => String(written.get(id('500', n))?.['Subject']);
    expect(OF_OTHERS.map((_, at) => subject(at + 1))).toEqual(OF_OTHERS);
    expect(subject(12)).toBe('Order 12 of the order');
    expect(subject(21)).not.toContain('Help Desk');
    expect(subject(21)).toMatch(/ asks: is it a help desk ticket\?$/);
    const title = String(written.get(id('003', 1))?.['Title']);
    expect(title).not.toContain('Help Desk');
    expect(title).toMatch(/, who open a help desk ticket$/);
  });
});

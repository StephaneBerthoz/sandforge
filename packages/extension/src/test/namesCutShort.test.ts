import { afterEach, describe, expect, it, vi } from 'vitest';

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';
import { field, ID, lookup, type CompanyField, type CompanyRow } from './companyTexts.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World } from './everyEngine.js';

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A subject whose field cut the last name of someone, on their own case and on
 * that of another: each engine replaces what the field kept of the two names,
 * and leaves a shorter text that ends on the same words.
 */

const FIELDS: Readonly<Record<string, readonly CompanyField[]>> = {
  Account: [ID, field('Name', 'string', 255, { nillable: false })],
  Contact: [
    ID,
    field('FirstName', 'string', 40),
    field('LastName', 'string', 80, { nillable: false }),
    lookup('AccountId', 'Account'),
  ],
  Case: [ID, field('Subject'), lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')],
};
const id = (prefix: string, n: number): string =>
  canonicalRecordId(`${prefix}S${String(n).padStart(11, '0')}`)!;

/** A subject of 255 characters that ends so. */
const full = (end: string): string => `${'Suivi '.repeat(50).slice(0, 254 - end.length)} ${end}`;
const SUBJECTS = [
  full('de Robert Kess'),
  full('de Mme Vasseu'),
  full('de Zélie de La Tour-Ker'),
  'Suivi de Robert Kess',
];

const WORLD: World = {
  fields: FIELDS,
  prefixes: { Account: '001', Contact: '003', Case: '500' },
  records: (): Record<string, CompanyRow[]> => ({
    Account: [{ Id: id('001', 1), Name: 'Quorvath Reliures SARL' }],
    Contact: [
      { Id: id('003', 1), FirstName: 'Robert', LastName: 'Kesselring', AccountId: null },
      { Id: id('003', 2), FirstName: 'Éloïse', LastName: 'Vasseur', AccountId: null },
      { Id: id('003', 3), FirstName: 'Zélie', LastName: 'de La Tour-Kerguelen', AccountId: null },
      { Id: id('003', 4), FirstName: 'Imogen', LastName: 'Tresilian', AccountId: null },
    ],
    Case: [
      ...[1, 4].flatMap((contact, of) =>
        SUBJECTS.map((Subject, at) => ({
          Id: id('500', of * SUBJECTS.length + at + 1),
          Subject,
          AccountId: null,
          ContactId: id('003', contact),
        })),
      ),
      // A masking in place knows those its records point at.
      ...[2, 3].map((contact) => ({
        Id: id('500', 20 + contact),
        Subject: 'Panne',
        AccountId: null,
        ContactId: id('003', contact),
      })),
    ],
  }),
  waves: [['Account'], ['Contact'], ['Case']],
  empty: ['User', 'Lead', 'CaseContactRole', 'OpportunityContactRole', 'CampaignMember'],
};

afterEach(deleteWhatRunsWrote);

describe.each(ENGINES)('a name its field cut, read by $engine', ({ run }) => {
  it('goes from the end of a text as long as its field, and of no other', async () => {
    const written = await run(new Org(WORLD), ['Account', 'Contact', 'Case']);
    const subject = (n: number): string => String(written.get(id('500', n))?.['Subject']);
    for (const of of [0, 4]) {
      expect(subject(of + 1)).not.toMatch(/Robert|Kess/);
      expect(subject(of + 2)).not.toContain('Vasseu');
      expect(subject(of + 3)).not.toMatch(/Zélie|Tour/);
      for (const n of [1, 2, 3]) expect(subject(of + n).length).toBeLessThanOrEqual(255);
    }
    expect(subject(8)).toBe('Suivi de Robert Kess');
  });
});

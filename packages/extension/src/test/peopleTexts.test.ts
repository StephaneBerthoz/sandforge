import { afterEach, describe, expect, it, vi } from 'vitest';

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';
import { field, ID, lookup, type CompanyField, type CompanyRow } from './companyTexts.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World } from './everyEngine.js';

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The texts that say someone by one name alone, on the records that hang on a
 * record about them: a comment on their case, a task on it, an email of it.
 * Each engine reads them for whom that case points at, whether it copies the
 * case or its contact or neither.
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
  CaseComment: [ID, field('CommentBody', 'textarea', 4_000), lookup('ParentId', 'Case')],
  Task: [
    ID,
    field('Subject', 'combobox'),
    field('Description', 'textarea', 32_000),
    lookup('WhatId', 'Account', 'Case'),
    lookup('WhoId', 'Contact', 'Lead'),
  ],
  EmailMessage: [ID, field('Subject', 'string', 3000), lookup('ParentId', 'Case')],
  // A post, a comment of one and an attachment name the record they are on.
  FeedItem: [ID, field('Title'), lookup('ParentId', 'Account', 'Case', 'Contact')],
  FeedComment: [
    ID,
    field('CommentBody', 'string', 10_000),
    lookup('FeedItemId', 'FeedItem'),
    lookup('ParentId', 'Account', 'Case', 'Contact'),
  ],
  Attachment: [ID, field('Name'), lookup('ParentId', 'Account', 'Case', 'EmailMessage')],
};

const PREFIXES: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Case: '500',
  CaseComment: '00a',
  Task: '00T',
  EmailMessage: '02s',
  FeedItem: '0D5',
  FeedComment: '0D7',
  Attachment: '00P',
};
const id = (objectApiName: string, n: number): string =>
  canonicalRecordId(`${PREFIXES[objectApiName]}S${String(n).padStart(11, '0')}`)!;

const WORLD: World = {
  fields: FIELDS,
  prefixes: PREFIXES,
  records: (): Record<string, CompanyRow[]> => ({
    Account: [{ Id: id('Account', 1), Name: 'Quorvath Reliures SARL' }],
    Contact: [
      { Id: id('Contact', 1), FirstName: 'Robert', LastName: 'Kesselring', AccountId: null },
      { Id: id('Contact', 2), FirstName: 'Imogen', LastName: 'Tresilian', AccountId: null },
    ],
    Case: [
      { Id: id('Case', 1), Subject: 'Robert', AccountId: null, ContactId: id('Contact', 1) },
      { Id: id('Case', 2), Subject: 'Panne', AccountId: null, ContactId: id('Contact', 2) },
    ],
    CaseComment: [
      {
        Id: id('CaseComment', 1),
        CommentBody: 'Robert injoignable, Kesselring sera rappelé demain',
        ParentId: id('Case', 1),
      },
      // On the case of someone else, a first name alone is anyone's.
      { Id: id('CaseComment', 2), CommentBody: 'Robert a appelé', ParentId: id('Case', 2) },
    ],
    Task: [
      {
        Id: id('Task', 1),
        Subject: 'Call Robert',
        Description: 'Kesselring rappelle',
        WhatId: id('Case', 1),
        WhoId: null,
      },
      // About someone, on the case of another.
      {
        Id: id('Task', 2),
        Subject: 'Imogen for Robert',
        Description: null,
        WhatId: id('Case', 1),
        WhoId: id('Contact', 2),
      },
    ],
    EmailMessage: [{ Id: id('EmailMessage', 1), Subject: 'RE: Robert', ParentId: id('Case', 1) }],
    FeedItem: [{ Id: id('FeedItem', 1), Title: 'Appel de Robert', ParentId: id('Case', 1) }],
    FeedComment: [
      {
        Id: id('FeedComment', 1),
        CommentBody: 'Robert rappelle',
        FeedItemId: id('FeedItem', 1),
        ParentId: id('Case', 1),
      },
    ],
    Attachment: [{ Id: id('Attachment', 1), Name: 'Contrat Robert.pdf', ParentId: id('Case', 1) }],
  }),
  waves: [
    ['Account'],
    ['Contact'],
    ['Case'],
    ['CaseComment', 'Task', 'EmailMessage', 'FeedItem', 'Attachment'],
    ['FeedComment'],
  ],
  empty: ['User', 'Lead', 'CaseContactRole', 'OpportunityContactRole', 'CampaignMember'],
};

afterEach(deleteWhatRunsWrote);

describe.each(ENGINES)('a name alone on what hangs on a case, read by $engine', (engine) => {
  const { run, overALongText } = engine;

  it.each([
    ['everything', []],
    ['no contact', ['Contact']],
    ['no case', ['Case']],
    ['neither', ['Case', 'Contact']],
  ])('is the made-up one of its contact, of a run that copies %s', async (_of, left) => {
    const written = await run(
      new Org(WORLD),
      Object.keys(FIELDS).filter((name) => !left.includes(name)),
    );
    const said = (object: string, n: number, name: string): string =>
      String(written.get(id(object, n))?.[name]);

    const first = said('Task', 1, 'Subject').replace(/^Call /, '');
    expect(first).toMatch(/^(?!Robert)\p{Lu}\p{L}+$/u);
    if (!left.includes('Contact')) expect(said('Contact', 1, 'FirstName')).toBe(first);
    expect(said('EmailMessage', 1, 'Subject')).toBe(`RE: ${first}`);
    expect(said('FeedItem', 1, 'Title')).toBe(`Appel de ${first}`);
    expect(said('FeedComment', 1, 'CommentBody')).toBe(`${first} rappelle`);
    // The replay of a checkpoint makes no file again.
    const attachment = written.get(id('Attachment', 1));
    if (attachment) expect(attachment['Name']).toBe(`Contrat ${first}.pdf`);
    const both = said('Task', 2, 'Subject').split(' for ');
    expect(both[0]).not.toBe('Imogen');
    expect(both[1]).toBe(first);
    if (overALongText !== undefined) {
      expect(said('CaseComment', 1, 'CommentBody')).toBe(overALongText);
      return;
    }
    expect(said('CaseComment', 1, 'CommentBody')).not.toContain('Kesselring');
    expect(said('CaseComment', 1, 'CommentBody')).toMatch(
      new RegExp(`^${first} injoignable, \\p{Lu}\\p{L}+ sera rappelé demain$`, 'u'),
    );
    expect(said('Task', 1, 'Description')).toMatch(/^(?!Kesselring)\p{Lu}\p{L}+ rappelle$/u);
    expect(said('CaseComment', 2, 'CommentBody')).toBe('Robert a appelé');
  });
});

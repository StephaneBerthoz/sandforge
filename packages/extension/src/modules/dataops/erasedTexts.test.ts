import { describe, expect, it } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { lookupField, textField, textsOrg, type TextsObject } from '../../test/textsOrg.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { ErasedTexts, HANGING_MOST, textsOfTheRequest } from './erasedTexts.js';
import { peopleErased, prepareErasure, runErasure } from './SubjectErasure.js';

const KEY = 'the key of these tests';

/** Record Ids, each its own. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const CONTACT = id('003', 1);
const CASE = id('500', 1);
const LEAD = id('00Q', 1);

const contact: TextsObject = {
  fields: [
    lookupField('Id'),
    lookupField('ReportsToId'),
    textField('Name', 'string', { nameField: true, updateable: false }),
    textField('FirstName', 'string', { length: 40 }),
    textField('LastName', 'string', { nillable: false, length: 80 }),
    textField('Email', 'email'),
    textField('Phone', 'phone'),
    textField('Birthdate', 'date'),
    textField('MailingStreet'),
    textField('MailingCity', 'string'),
    textField('Title', 'string', { length: 128 }),
    textField('Description', 'textarea', { length: 32_000 }),
  ],
  rows: [
    {
      Id: CONTACT,
      Name: 'Robert Kessler',
      FirstName: 'Robert',
      LastName: 'Kessler',
      Email: 'rkessler@web.example',
      Phone: '(212) 555-0147',
      Birthdate: '1981-04-23',
      MailingStreet: '14 Hollow Lane',
      MailingCity: 'Dunmere',
      Title: 'Assistant of Robert Kessler',
      Description:
        'Robert Kessler called from his new number (212) 555-0199. Lives at 14 Hollow Lane, Dunmere.',
    },
  ],
  children: [
    { childSObject: 'Case', field: 'ContactId' },
    { childSObject: 'Task', field: 'WhoId', cascadeDelete: true },
    { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
    { childSObject: 'Contact', field: 'ReportsToId' },
    { childSObject: 'User', field: 'ContactId' },
  ],
};

const caseObject: TextsObject = {
  fields: [
    lookupField('Id'),
    lookupField('ContactId'),
    textField('SuppliedName', 'string'),
    textField('SuppliedEmail', 'email'),
    textField('Subject', 'string', { length: 255 }),
    textField('Description', 'textarea', { length: 32_000 }),
    textField('Comments', 'textarea', { length: 4_000 }),
  ],
  rows: [
    {
      Id: CASE,
      ContactId: null,
      SuppliedName: 'Robert Kessler',
      SuppliedEmail: 'rkessler@web.example',
      Subject: 'RE: Robert Kessler - refund',
      Description: 'Robert Kessler wants a refund. Call him on (212) 555-0147.',
      Comments: 'Mr Kessler, born 23/04/1981',
    },
  ],
  children: [
    { childSObject: 'CaseComment', field: 'ParentId', cascadeDelete: true },
    { childSObject: 'EmailMessage', field: 'ParentId', cascadeDelete: true },
  ],
};

const lead: TextsObject = {
  fields: [
    lookupField('Id'),
    textField('FirstName', 'string'),
    textField('LastName', 'string', { nillable: false }),
    textField('Email', 'email'),
    textField('Description', 'textarea', { length: 32_000 }),
  ],
  rows: [
    {
      Id: LEAD,
      FirstName: 'Robert',
      LastName: 'Kessler',
      Email: 'rkessler@web.example',
      Description: 'Robert Kessler, tel 2125550147',
    },
  ],
};

/** An object that holds nothing of its own but what a test gives it. */
const holding = (
  fields: ReturnType<typeof textField>[],
  rows: TextsObject['rows'] = [],
  more: Partial<TextsObject> = {},
): TextsObject => ({ fields: [lookupField('Id'), ...fields], rows, ...more });

/** The org of the person, with what hangs from them. */
function objectsWith(more: Readonly<Record<string, TextsObject>> = {}) {
  return {
    Contact: contact,
    Case: caseObject,
    Lead: lead,
    Task: holding([
      lookupField('WhoId'),
      textField('Subject', 'combobox', { length: 255 }),
      textField('Description', 'textarea', { length: 32_000 }),
    ]),
    FeedItem: holding([lookupField('ParentId'), textField('Body')], [], { worked: false }),
    CaseComment: holding([lookupField('ParentId'), textField('CommentBody')], [], {
      worked: false,
    }),
    EmailMessage: holding(
      [
        lookupField('ParentId'),
        textField('Status', 'picklist'),
        textField('Subject', 'string'),
        textField('TextBody'),
      ],
      [],
      { worked: false },
    ),
    User: holding([lookupField('ContactId'), textField('AboutMe')]),
    ...more,
  } satisfies Record<string, TextsObject>;
}

const every = [
  { objectApiName: 'Contact', ids: [CONTACT] },
  { objectApiName: 'Case', ids: [CASE] },
  { objectApiName: 'Lead', ids: [LEAD] },
];

/** An erasure planned, then run, on an org. */
async function erase(
  org: ReturnType<typeof textsOrg>,
  {
    mode = 'anonymize',
    targets = every,
    replaces = mode === 'anonymize',
    signal,
  }: {
    mode?: 'anonymize' | 'delete';
    targets?: typeof every;
    replaces?: boolean;
    signal?: AbortSignal;
  } = {},
) {
  const prepared = await prepareErasure(org, new PIIDetector(), mode, targets);
  const texts = await ErasedTexts.read(org, prepared, peopleErased(prepared, KEY), { replaces });
  const planned = texts.planned();
  const written = texts.written;
  const done = await runErasure(
    org,
    new AnonymizationEngine(undefined, KEY),
    prepared,
    undefined,
    signal,
    KEY,
    undefined,
    texts,
  );
  return { planned, written, done, outcome: texts.outcome(signal?.aborted === true) };
}

/** Every text an org holds, joined. */
const everything = (org: ReturnType<typeof textsOrg>, names: readonly string[]): string =>
  names.map((name) => JSON.stringify(org.rowsOf(name))).join('\n');

describe('ErasedTexts, on the records an erasure writes over', () => {
  it('takes the names, the numbers and the address of the person out of the texts of their records', async () => {
    const org = textsOrg(objectsWith());
    const { planned, outcome, done } = await erase(org);

    const left = everything(org, ['Contact', 'Case', 'Lead']);
    expect(left.replace('"Name":"Robert Kessler"', '')).not.toMatch(
      /Kessler|Robert|555-01|5550147|Hollow|Dunmere|1981|web\.example/,
    );
    // The rest of each text is there: a person is taken out, not the case.
    expect(org.rowsOf('Contact')[0].Title).toMatch(/^Assistant of \S+ \S+$/);
    expect(org.rowsOf('Contact')[0].Description).toMatch(
      /^\S+ \S+ called from his new number \+3363998\d{4}\. Lives at .+, .+\.$/,
    );
    expect(org.rowsOf('Case')[0].Subject).toMatch(/^RE: \S+ \S+ - refund$/);
    expect(org.rowsOf('Case')[0].Comments).toMatch(/^Mr \S+, born \[REDACTED\]$/);
    expect(org.rowsOf('Lead')[0].Description).toMatch(/^\S+ \S+, tel /);

    // Said before, and after; one write a record.
    expect(
      planned?.replaced.map((t) => `${t.objectApiName}.${t.fieldApiName} ${t.records}`),
    ).toEqual([
      'Contact.Title 1',
      'Contact.Description 1',
      'Case.Subject 1',
      'Case.Description 1',
      'Case.Comments 1',
      'Lead.Description 1',
    ]);
    expect(outcome?.replaced).toEqual(planned?.replaced);
    expect(outcome?.left).toEqual([]);
    expect(done.map(({ objectApiName, counts }) => [objectApiName, counts.done])).toEqual([
      ['Contact', 1],
      ['Case', 1],
      ['Lead', 1],
    ]);
    expect(org.updates).toHaveLength(3);
  });

  it('gives the texts of every record the names made up for the person, not a token', async () => {
    const org = textsOrg(objectsWith());
    await erase(org);
    const [{ FirstName, LastName, Description, Title }] = org.rowsOf('Contact');
    expect(Title).toBe(`Assistant of ${String(FirstName)} ${String(LastName)}`);
    expect(String(Description)).toContain(`${String(FirstName)} ${String(LastName)} called`);
    expect(String(org.rowsOf('Case')[0].Description)).toContain(
      `${String(FirstName)} ${String(LastName)} wants a refund`,
    );
    // A second record of theirs takes a name of its own, which its texts take too.
    const [other] = org.rowsOf('Lead');
    expect(other.LastName).not.toBe(LastName);
    expect(other.Description).toMatch(
      new RegExp(`^${String(other.FirstName)} ${String(other.LastName)}, tel `),
    );
  });

  it('leaves a text that says nothing of them as it is, and sends none', async () => {
    const text = 'Order 4815162342 shipped on 12/04/2026, invoice INV-2026-0042, 1 250,00 EUR.';
    const org = textsOrg({
      ...objectsWith(),
      Contact: { ...contact, rows: [{ ...contact.rows[0], Title: 'Buyer', Description: text }] },
    });
    const { planned } = await erase(org, { targets: [every[0]] });
    expect(planned).toBeUndefined();
    expect(org.rowsOf('Contact')[0]).toMatchObject({ Title: 'Buyer', Description: text });
    expect(Object.keys(org.updates[0].rows[0])).not.toContain('Description');
  });

  it('names a text the user may not write, and one records are found by', async () => {
    const fields = contact.fields.map((field) => {
      if (field.name === 'Description') return { ...field, updateable: false };
      return field.name === 'Title' ? { ...field, externalId: true } : field;
    });
    const org = textsOrg({ ...objectsWith(), Contact: { ...contact, fields } });
    const { planned, outcome } = await erase(org, { targets: [every[0]] });
    expect(planned?.replaced).toEqual([]);
    expect(planned?.left).toMatchObject([
      { fieldApiName: 'Title', records: 1, why: 'key' },
      { fieldApiName: 'Description', records: 1, why: 'readOnly' },
    ]);
    expect(outcome?.left).toEqual(planned?.left);
  });

  it('erases a record whose text the org refuses, and says that text left', async () => {
    const org = textsOrg(objectsWith(), {
      refuses: (_object, row) => ('Description' in row ? 'Keep the description.' : undefined),
    });
    const { done, outcome } = await erase(org, { targets: [every[0]] });
    expect(done).toMatchObject([{ counts: { done: 1, failed: 0 } }]);
    expect(org.rowsOf('Contact')[0]).not.toMatchObject({ LastName: 'Kessler' });
    expect(org.rowsOf('Contact')[0].Description).toContain('Robert Kessler');
    expect(outcome?.left).toMatchObject([
      { fieldApiName: 'Title', why: 'refused' },
      { fieldApiName: 'Description', records: 1, why: 'refused' },
    ]);
  });

  it('says a text that still holds a word that is one of their names, and may be another', async () => {
    const rows = [
      {
        ...contact.rows[0],
        FirstName: 'Will',
        LastName: 'Kessler',
        Name: 'Will Kessler',
        Title: 'Buyer',
        Description: 'Will Kessler called. They will call back.',
      },
    ];
    const org = textsOrg({ ...objectsWith(), Contact: { ...contact, rows } });
    const { planned } = await erase(org, { targets: [every[0]] });
    expect(planned?.replaced).toMatchObject([{ fieldApiName: 'Description', records: 1 }]);
    expect(planned?.left).toMatchObject([{ fieldApiName: 'Description', why: 'unsure' }]);
    expect(org.rowsOf('Contact')[0].Description).toMatch(/called\. They will call back\.$/);
  });
});

describe('ErasedTexts, on the records that hang from the person', () => {
  const HANGING = id('500', 2);
  const hanging = (more: Readonly<Record<string, TextsObject>> = {}) =>
    objectsWith({
      Case: {
        ...caseObject,
        rows: [
          {
            Id: HANGING,
            ContactId: CONTACT,
            SuppliedEmail: 'other@web.example',
            Subject: 'Broken door',
            Description: 'Robert Kessler, 14 Hollow Lane, Dunmere: the door is broken.',
          },
          { Id: id('500', 3), ContactId: CONTACT, Subject: 'Dunmere office: new keys' },
          { Id: id('500', 9), ContactId: id('003', 9), Subject: 'Robert Kessler, of another' },
        ],
      },
      Task: holding(
        [lookupField('WhoId'), textField('Subject', 'combobox'), textField('Description')],
        [{ Id: id('00T', 1), WhoId: CONTACT, Subject: 'Call Robert', Description: 'Keys ready' }],
      ),
      CaseComment: holding(
        [lookupField('ParentId'), textField('CommentBody')],
        [{ Id: id('00a', 1), ParentId: HANGING, CommentBody: 'Kessler will be called tomorrow' }],
        { worked: false },
      ),
      ...more,
    });

  it('writes them in place: their cases, and what is written under those', async () => {
    const org = textsOrg(hanging());
    const { planned, written, done, outcome } = await erase(org, { targets: [every[0]] });

    expect(written).toEqual([
      { objectApiName: 'Case', records: 1 },
      { objectApiName: 'Task', records: 1 },
      { objectApiName: 'CaseComment', records: 1 },
    ]);
    const [first, second, other] = org.rowsOf('Case');
    expect(first.Description).not.toMatch(/Kessler|Robert|Hollow|Dunmere/);
    expect(first.Description).toMatch(/: the door is broken\.$/);
    // Someone else's address, and a town alone, are none of theirs.
    expect(first.SuppliedEmail).toBe('other@web.example');
    expect(second.Subject).toBe('Dunmere office: new keys');
    expect(other.Subject).toBe('Robert Kessler, of another');
    expect(org.rowsOf('Task')[0]).toMatchObject({
      Subject: expect.not.stringContaining('Robert'),
      Description: 'Keys ready',
    });
    expect(org.rowsOf('CaseComment')[0].CommentBody).toMatch(/^\S+ will be called tomorrow$/);
    expect(org.rowsOf('CaseComment')[0].CommentBody).not.toContain('Kessler');

    // Before the person's own records: stopped there, they are still found.
    expect(done.map(({ objectApiName }) => objectApiName)).toEqual([
      'Case',
      'Task',
      'CaseComment',
      'Contact',
    ]);
    expect(done.slice(0, 3).every(({ counts }) => counts.writesOver === true)).toBe(true);
    expect(outcome?.replaced).toHaveLength(planned?.replaced.length ?? 0);
    expect(outcome?.replaced).toEqual(expect.arrayContaining(planned?.replaced ?? []));
    expect(outcome?.wrote).toEqual({ done: 3, failed: 0 });
  });

  it('names the texts it cut to the length of their field once written, but one the org refused', async () => {
    const Description = 'Write to rkessler@web.example, not to the front desk';
    const objects = hanging({
      Case: {
        ...caseObject,
        fields: caseObject.fields.map((field) =>
          field.name === 'Description' ? { ...field, length: Description.length } : field,
        ),
        rows: [{ Id: HANGING, ContactId: CONTACT, Description }],
      },
    });

    const org = textsOrg(objects);
    const { planned, outcome } = await erase(org, { targets: [every[0]] });
    expect(org.rowsOf('Case')[0].Description).toMatch(/^Write to [^\s@]+@\S+\.invalid, not$/);
    expect(outcome?.cut).toMatchObject([
      { objectApiName: 'Case', fieldApiName: 'Description', records: 1 },
    ]);
    // What is made up for the person, and its length, is not known before.
    expect(planned).not.toHaveProperty('cut');

    const refusing = textsOrg(objects, {
      refuses: (object) => (object === 'Case' ? 'Closed for the week-end.' : undefined),
    });
    expect((await erase(refusing, { targets: [every[0]] })).outcome).not.toHaveProperty('cut');
    // One that fits is not named.
    const whole = await erase(textsOrg(hanging()), { targets: [every[0]] });
    expect(whole.outcome).not.toHaveProperty('cut');
  });

  it('names an email sent, which no one may change, and writes over a draft', async () => {
    const org = textsOrg(
      hanging({
        EmailMessage: holding(
          [
            lookupField('ParentId'),
            textField('Status', 'picklist'),
            textField('Subject', 'string'),
            textField('TextBody'),
          ],
          [
            { Id: id('02s', 1), ParentId: HANGING, Status: '3', TextBody: 'Dear Robert Kessler,' },
            { Id: id('02s', 2), ParentId: HANGING, Status: '5', TextBody: 'Dear Robert Kessler,' },
          ],
          { worked: false },
        ),
      }),
    );
    const { planned } = await erase(org, { targets: [every[0]] });
    expect(planned?.left).toMatchObject([
      { objectApiName: 'EmailMessage', fieldApiName: 'TextBody', records: 1, why: 'sentEmail' },
    ]);
    const [sent, draft] = org.rowsOf('EmailMessage');
    expect(sent.TextBody).toBe('Dear Robert Kessler,');
    expect(draft.TextBody).not.toContain('Kessler');
  });

  it('says the objects whose texts could not be read, and erases all the same', async () => {
    const without = Object.entries(hanging()).filter(([name]) => name !== 'CaseComment');
    const org = textsOrg(Object.fromEntries(without));
    const { planned, done } = await erase(org, { targets: [every[0]] });
    expect(planned?.unread).toMatchObject([{ objectApiName: 'CaseComment', why: 'refused' }]);
    expect(done.at(-1)).toMatchObject({ objectApiName: 'Contact', counts: { done: 1 } });
  });

  it('reads every record of an answer cut short, and says where more hang than it reads', async () => {
    const rows = Array.from({ length: 1_203 }, (_, n) => ({
      Id: id('00T', n + 1),
      WhoId: CONTACT,
      Subject: 'Call Robert Kessler',
      Description: null,
    }));
    const task = holding(
      [lookupField('WhoId'), textField('Subject', 'combobox'), textField('Description')],
      rows,
    );
    const cut = textsOrg(hanging({ Task: task }), { most: 1_000 });
    const { planned } = await erase(cut, { targets: [every[0]] });
    expect(planned?.replaced).toContainEqual(
      expect.objectContaining({ objectApiName: 'Task', records: 1_203 }),
    );
    expect(planned?.unread).toEqual([]);
    expect(JSON.stringify(cut.rowsOf('Task'))).not.toContain('Kessler');
    expect(HANGING_MOST).toBeGreaterThan(1_203);
  });

  it('writes over the text as it stands when its turn comes, not as it was reviewed', async () => {
    const org = textsOrg(hanging());
    const prepared = await prepareErasure(org, new PIIDetector(), 'anonymize', [every[0]]);
    const texts = await ErasedTexts.read(org, prepared, peopleErased(prepared, KEY), {
      replaces: true,
    });
    await org.update('Task', [{ Id: id('00T', 1), Subject: 'Call Robert before noon' }]);
    await runErasure(
      org,
      new AnonymizationEngine(undefined, KEY),
      prepared,
      undefined,
      undefined,
      KEY,
      undefined,
      texts,
    );
    expect(org.rowsOf('Task')[0].Subject).toMatch(/^Call \S+ before noon$/);
    expect(org.rowsOf('Task')[0].Subject).not.toContain('Robert');
  });
});

describe('ErasedTexts, on the texts that do not name the person', () => {
  const OPPORTUNITY = 'Bill to accounts@buyer.example, quote sent by sales@vendor.example';
  const TASK = 'Ask Jane at jane@partner.example first';
  const CASE_TEXT = 'Robert Kessler wants the invoice sent to accounts@buyer.example.';
  const org = (own: Record<string, unknown> = {}) =>
    textsOrg(
      objectsWith({
        Contact: {
          ...contact,
          rows: [{ ...contact.rows[0], Title: 'Buyer', ...own }],
          children: [
            { childSObject: 'Opportunity', field: 'ContactId' },
            { childSObject: 'Task', field: 'WhoId' },
            { childSObject: 'Case', field: 'ContactId' },
          ],
        },
        Case: {
          ...caseObject,
          rows: [{ Id: CASE, ContactId: CONTACT, Subject: 'Invoice', Description: CASE_TEXT }],
        },
        Opportunity: holding(
          [lookupField('ContactId'), textField('Description', 'textarea', { length: 32_000 })],
          [{ Id: id('006', 1), ContactId: CONTACT, Description: OPPORTUNITY }],
        ),
        Task: holding(
          [
            lookupField('WhoId'),
            textField('Subject', 'combobox', { length: 255 }),
            textField('Description', 'textarea', { length: 32_000 }),
          ],
          [{ Id: id('00T', 1), WhoId: CONTACT, Subject: TASK, Description: TASK }],
        ),
      }),
    );

  it.each([
    { how: 'in place', mode: 'anonymize' as const },
    { how: 'before a delete', mode: 'delete' as const },
  ])('writes none of another record, and names none in its review, $how', async ({ mode }) => {
    const held = org({ Description: 'Buyer since 2024' });
    const { planned, written } = await erase(held, { mode, targets: [every[0]], replaces: true });
    expect(held.rowsOf('Opportunity')[0].Description).toBe(OPPORTUNITY);
    expect(held.rowsOf('Task')[0]).toMatchObject({ Subject: TASK, Description: TASK });
    expect(written).toEqual([{ objectApiName: 'Case', records: 1 }]);
    const said = [...(planned?.replaced ?? []), ...(planned?.left ?? [])];
    expect(new Set(said.map(({ objectApiName }) => objectApiName))).toEqual(new Set(['Case']));
    // Of a text that names them, what is theirs goes, and what may be is said.
    expect(held.rowsOf('Case')[0].Description).toMatch(
      /^\S+(?: \S+)? wants the invoice sent to accounts@buyer\.example\.$/,
    );
    expect(planned?.left).toMatchObject([{ fieldApiName: 'Description', why: 'mayBeTheirs' }]);
  });

  it('names one of their own records with an address or a number none of their fields hold', async () => {
    const Description = 'New number: (212) 555-0199';
    const held = org({ Description });
    const { planned, outcome } = await erase(held, { targets: [every[0]] });
    expect(held.rowsOf('Contact')[0].Description).toBe(Description);
    for (const said of [planned, outcome]) {
      expect(said?.left).toContainEqual(
        expect.objectContaining({
          objectApiName: 'Contact',
          fieldApiName: 'Description',
          records: 1,
          why: 'mayBeTheirs',
        }),
      );
    }
  });
});

describe('ErasedTexts, on the records of other people', () => {
  const REPORT = id('003', 2);
  const SPOUSE = id('003', 3);
  const COMPANY = id('001', 1);
  const PATIENT = id('a01', 1);

  /** Those who point at the person: who reports to them, whom they married, a company and a patient. */
  const report = {
    Id: REPORT,
    ReportsToId: CONTACT,
    FirstName: 'Robert',
    LastName: 'Martin',
    Email: 'rmartin@web.example',
    MailingCity: 'Dunmere',
    Title: 'Assistant to Robert Kessler',
    Description: 'Hired by Robert Kessler, now with the Leeds office.',
  };
  const spouse = {
    Id: SPOUSE,
    Spouse__c: CONTACT,
    FirstName: 'Anna',
    LastName: 'Kessler',
    Email: 'anna@web.example',
    Phone: '(212) 555-0147',
    MailingStreet: '14 Hollow Lane',
    MailingCity: 'Dunmere',
    Title: 'Dentist',
  };
  const company = {
    Id: COMPANY,
    Main_Contact__c: CONTACT,
    Name: 'Kessler Plumbing Ltd',
    Phone: '(212) 555-0147',
    BillingStreet: '14 Hollow Lane',
    Description: 'Founded by Robert Kessler.',
  };
  const patient = {
    Id: PATIENT,
    Contact__c: CONTACT,
    Name: 'Robert Kessler',
    First_Name__c: 'Robert',
    Last_Name__c: 'Kessler',
    Home_Phone__c: '(212) 555-0147',
    Notes__c: 'Sent by Robert Kessler.',
  };
  const org = () =>
    textsOrg(
      objectsWith({
        Contact: {
          ...contact,
          fields: [...contact.fields, lookupField('Spouse__c')],
          rows: [...contact.rows, report, spouse],
          children: [
            { childSObject: 'Contact', field: 'ReportsToId' },
            { childSObject: 'Contact', field: 'Spouse__c' },
            { childSObject: 'Account', field: 'Main_Contact__c' },
            { childSObject: 'Patient__c', field: 'Contact__c' },
          ],
        },
        Account: holding(
          [
            lookupField('Main_Contact__c'),
            textField('Name', 'string', { nameField: true, nillable: false }),
            textField('Phone', 'phone'),
            textField('BillingStreet'),
            textField('Description', 'textarea', { length: 32_000 }),
          ],
          [company],
        ),
        Patient__c: holding(
          [
            lookupField('Contact__c'),
            textField('Name', 'string', { nameField: true }),
            textField('First_Name__c', 'string'),
            textField('Last_Name__c', 'string'),
            textField('Home_Phone__c', 'phone'),
            textField('Notes__c', 'textarea', { length: 32_000 }),
          ],
          [patient],
        ),
      }),
    );

  it.each([
    { how: 'in place', mode: 'anonymize' as const },
    { how: 'before a delete', mode: 'delete' as const },
  ])('keeps who they are letter for letter, and names it as left, $how', async ({ mode }) => {
    const held = org();
    const { planned, outcome } = await erase(held, {
      mode,
      targets: [every[0]],
      replaces: true,
    });
    const [reports, married] = held.rowsOf('Contact').slice(-2);
    const { Title, Description, ...reportIs } = report;
    expect(reports).toMatchObject(reportIs);
    expect(married).toMatchObject(spouse);
    const { Description: about, ...companyIs } = company;
    expect(held.rowsOf('Account')[0]).toMatchObject(companyIs);
    const { Notes__c: notes, ...patientIs } = patient;
    expect(held.rowsOf('Patient__c')[0]).toMatchObject(patientIs);

    // What is written there about the person goes.
    for (const [written, read] of [
      [reports?.Title, Title],
      [reports?.Description, Description],
      [held.rowsOf('Account')[0].Description, about],
      [held.rowsOf('Patient__c')[0].Notes__c, notes],
    ]) {
      expect(written).not.toBe(read);
      expect(written).not.toMatch(/Robert|Kessler/);
    }

    const left = [
      ['Contact.FirstName', 1],
      ['Contact.LastName', 1],
      ['Contact.Phone', 1],
      ['Contact.MailingStreet', 1],
      ['Account.Name', 1],
      ['Account.Phone', 1],
      ['Account.BillingStreet', 1],
      ['Patient__c.Name', 1],
      ['Patient__c.First_Name__c', 1],
      ['Patient__c.Last_Name__c', 1],
      ['Patient__c.Home_Phone__c', 1],
    ];
    for (const said of [planned, outcome]) {
      expect(
        said?.left.map((t) => [`${t.objectApiName}.${t.fieldApiName}`, t.records]).sort(),
      ).toEqual([...left].sort());
      expect(new Set(said?.left.map(({ why }) => why))).toEqual(new Set(['anotherPerson']));
    }
  });
});

describe('ErasedTexts, of a delete', () => {
  const STAYS = id('500', 2);
  const deleted = () =>
    textsOrg(
      objectsWith({
        Case: {
          ...caseObject,
          rows: [
            {
              Id: STAYS,
              ContactId: CONTACT,
              Subject: 'Robert Kessler - refund',
              Description: 'Call (212) 555-0147',
            },
          ],
        },
        // Deleted along with the contact: nothing of it is left to say.
        Task: holding(
          [lookupField('WhoId'), textField('Subject', 'combobox')],
          [{ Id: id('00T', 1), WhoId: CONTACT, Subject: 'Call Robert Kessler' }],
        ),
      }),
    );

  it('says what the texts of the records that stay name of the person, and leaves them', async () => {
    const org = deleted();
    const { planned, written, outcome } = await erase(org, { mode: 'delete', targets: [every[0]] });
    expect(planned).toMatchObject({
      asked: false,
      replaced: [
        { objectApiName: 'Case', fieldApiName: 'Subject', records: 1 },
        { objectApiName: 'Case', fieldApiName: 'Description', records: 1 },
      ],
      writes: [{ objectApiName: 'Case', records: 1 }],
    });
    expect(written).toEqual([]);
    expect(org.updates).toEqual([]);
    expect(org.deleted).toEqual([{ objectApiName: 'Contact', ids: [CONTACT] }]);
    expect(outcome).toEqual(planned);
    expect(outcome && textsOfTheRequest(outcome)).toEqual({ replaced: 0, left: 2 });
  });

  it('takes the person out of them first, when asked', async () => {
    const org = deleted();
    const { done, outcome } = await erase(org, {
      mode: 'delete',
      targets: [every[0]],
      replaces: true,
    });
    expect(org.rowsOf('Case')[0]).toMatchObject({ Subject: '[REDACTED] - refund' });
    expect(org.rowsOf('Case')[0].Description).not.toContain('555-0147');
    expect(done.map(({ objectApiName }) => objectApiName)).toEqual(['Case', 'Contact']);
    expect(outcome && textsOfTheRequest(outcome)).toEqual({ replaced: 2, left: 0 });
  });

  it('says left what a stop kept it from', async () => {
    const org = deleted();
    const stop = new AbortController();
    stop.abort();
    const { outcome, done } = await erase(org, {
      mode: 'delete',
      targets: [every[0]],
      replaces: true,
      signal: stop.signal,
    });
    expect(done).toEqual([]);
    expect(outcome).toMatchObject({
      replaced: [],
      left: [
        { fieldApiName: 'Subject', records: 1, why: 'notReached' },
        { fieldApiName: 'Description', records: 1, why: 'notReached' },
      ],
    });
  });
});

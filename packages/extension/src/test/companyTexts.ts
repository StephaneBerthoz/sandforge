/**
 * The texts that quote a company, as a team's org holds them: the title of a
 * contact, an opportunity named after its account, a case, a task, an email
 * signed in text and in HTML, a quote, a contract, a campaign, a lead. Each
 * engine that copies, masks or freezes records reads them, and is to write the
 * same thing in each: a name that is not the company's where the record is tied
 * to it, the rest of the text as it was.
 *
 * Beside them, what is to stay: a word any text says, which an account is named
 * by, with its legal form or without, the name of a company the record is not tied to, and
 * a campaign, which no lookup ties to an account.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';

/** A record, field by field. */
export type CompanyRow = Record<string, unknown> & { Id: string };

/** A field as an org describes it, as far as any of the engines reads it. */
export interface CompanyField {
  name: string;
  label: string;
  type: string;
  length: number;
  referenceTo: string[];
  relationshipName: string | null;
  createable: boolean;
  updateable: boolean;
  nillable: boolean;
  queryable: true;
  isReference: boolean;
  externalId: false;
  defaultValue: null;
  defaultedOnCreate: false;
}

/** A field, text unless told otherwise. */
export const field = (
  name: string,
  type = 'string',
  length = 255,
  more: Partial<CompanyField> = {},
): CompanyField => ({
  name,
  label: name,
  type,
  length,
  referenceTo: [],
  relationshipName: null,
  createable: true,
  updateable: true,
  nillable: true,
  queryable: true,
  isReference: type === 'reference',
  externalId: false,
  defaultValue: null,
  defaultedOnCreate: false,
  ...more,
});

/** A lookup at some objects. */
export const lookup = (name: string, ...referenceTo: string[]): CompanyField =>
  field(name, 'reference', 18, { referenceTo, relationshipName: name.replace(/Id$/, '') });

/** The id every object has. */
export const ID = field('Id', 'id', 18, { createable: false, updateable: false, nillable: false });

/** The objects, each with its fields. */
export const COMPANY_FIELDS: Readonly<Record<string, readonly CompanyField[]>> = {
  Account: [ID, field('Name', 'string', 255, { nillable: false })],
  Contact: [
    ID,
    field('FirstName', 'string', 40),
    field('LastName', 'string', 80, { nillable: false }),
    field('Title', 'string', 128),
    lookup('AccountId', 'Account'),
  ],
  Lead: [
    ID,
    field('FirstName', 'string', 40),
    field('LastName', 'string', 80, { nillable: false }),
    field('Company', 'string', 255, { nillable: false }),
    field('Title', 'string', 128),
  ],
  Opportunity: [
    ID,
    field('Name', 'string', 120, { nillable: false }),
    lookup('AccountId', 'Account'),
  ],
  Case: [
    ID,
    field('Subject'),
    field('Description', 'textarea', 32_000),
    lookup('AccountId', 'Account'),
    lookup('ContactId', 'Contact'),
  ],
  Contract: [ID, field('Description', 'textarea', 32_000), lookup('AccountId', 'Account')],
  Campaign: [ID, field('Name', 'string', 80, { nillable: false }), lookup('ParentId', 'Campaign')],
  Quote: [
    ID,
    field('Name', 'string', 255, { nillable: false }),
    lookup('OpportunityId', 'Opportunity'),
    // The org sets it, from the opportunity.
    { ...lookup('AccountId', 'Account'), createable: false, updateable: false },
  ],
  Task: [
    ID,
    field('Subject', 'combobox'),
    lookup('WhatId', 'Account', 'Case', 'Opportunity', 'Contract', 'Campaign'),
    lookup('WhoId', 'Contact', 'Lead'),
  ],
  EmailMessage: [
    ID,
    field('Subject', 'string', 3000),
    field('TextBody', 'textarea', 131_072),
    field('HtmlBody', 'textarea', 131_072),
    lookup('ParentId', 'Case'),
  ],
};

/** What the ids of the records of each object begin with. */
export const COMPANY_PREFIXES: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Lead: '00Q',
  Opportunity: '006',
  Case: '500',
  Contract: '800',
  Campaign: '701',
  Quote: '0Q0',
  Task: '00T',
  EmailMessage: '02s',
};

/** The id of the `n`th record of an object. */
export const companyRecordId = (objectApiName: string, n: number): string =>
  canonicalRecordId(`${COMPANY_PREFIXES[objectApiName]}S${String(n).padStart(11, '0')}`)!;

/** The company the texts quote, with its legal form and without. */
export const COMPANY = 'Quorvath Reliures SARL';
const SHORT = 'Quorvath Reliures';
/** An account whose name without its legal form is a word of any text. */
const WORD = 'Global SAS';
/** One whose whole name is. */
const WHOLE_WORD = 'Express';

const QUORVATH = companyRecordId('Account', 1);
const GLOBAL = companyRecordId('Account', 2);
const EXPRESS = companyRecordId('Account', 3);

/** A text of the table: what it says around the company's name, `{}`. */
interface CompanyText {
  object: string;
  /** Which record of the object holds it. */
  record: number;
  field: string;
  says: string;
  /** How it writes the name; with its legal form, or without. */
  as?: string;
}

/** The texts of the records tied to the company, by the account they point at or by one record between. */
export const TIED_TEXTS: readonly CompanyText[] = [
  { object: 'Contact', record: 1, field: 'Title', says: 'Gérante de {}' },
  { object: 'Opportunity', record: 1, field: 'Name', says: '{} - presse 2027', as: COMPANY },
  { object: 'Case', record: 1, field: 'Subject', says: 'Devis {}, quorvath au nord' },
  {
    object: 'Case',
    record: 1,
    field: 'Description',
    says: '{} rappelle demain.\nLe réseau Global tient.',
    as: SHORT.toUpperCase(),
  },
  { object: 'Contract', record: 1, field: 'Description', says: 'Cadre signé par {}.' },
  { object: 'Quote', record: 1, field: 'Name', says: '{} - devis 3' },
  { object: 'Task', record: 1, field: 'Subject', says: 'Rappeler {}' },
  { object: 'EmailMessage', record: 1, field: 'Subject', says: 'RE: devis {}' },
  {
    object: 'EmailMessage',
    record: 1,
    field: 'TextBody',
    says: 'Bonjour,\nMerci du devis.\n--\n{}',
    as: COMPANY,
  },
  {
    object: 'EmailMessage',
    record: 1,
    field: 'HtmlBody',
    says: '<p>Bonjour,</p><p>Merci du devis.<br><b>{}</b></p>',
    as: SHORT.replace(' ', '&nbsp;'),
  },
];

/** The text of a lead, whose company is its own field. */
export const LEAD_TEXT: CompanyText = {
  object: 'Lead',
  record: 1,
  field: 'Title',
  says: 'Gérante de {}',
};

/** What stays as it is written. */
export const TEXTS_THAT_STAY: ReadonlyArray<Omit<CompanyText, 'as'>> = [
  // A word before it is the account it is tied to, Global SAS.
  { object: 'Case', record: 2, field: 'Subject', says: 'Global roaming ne répond plus' },
  // Tied to another account: whose name it is, nothing says.
  { object: 'Case', record: 2, field: 'Description', says: `Même panne chez ${SHORT}.` },
  // The word Express, its account, is written with its capital.
  { object: 'Case', record: 3, field: 'Subject', says: 'Livraison express demandée' },
  { object: 'Case', record: 3, field: 'Description', says: 'Un envoi express, puis un EXPRESS.' },
  // No lookup of a campaign leads to an account.
  { object: 'Campaign', record: 1, field: 'Name', says: `Salon ${SHORT}` },
];

/** What a text holds in the org, or holds with another name in the company's place. */
export const textSaying = ({ says, as = SHORT }: CompanyText, name: string = as): string =>
  says.replace('{}', name);

/** The records of the org, anew for each run. */
export function companyRecords(): Record<string, CompanyRow[]> {
  const row = (object: string, n: number, more: Record<string, unknown>): CompanyRow => ({
    Id: companyRecordId(object, n),
    ...Object.fromEntries(
      [...TIED_TEXTS, LEAD_TEXT, ...TEXTS_THAT_STAY]
        .filter((text) => text.object === object && text.record === n)
        .map((text) => [text.field, textSaying(text)]),
    ),
    ...more,
  });
  const contact = companyRecordId('Contact', 1);
  const deal = companyRecordId('Opportunity', 1);
  return {
    Account: [
      row('Account', 1, { Name: COMPANY }),
      row('Account', 2, { Name: WORD }),
      row('Account', 3, { Name: WHOLE_WORD }),
    ],
    Contact: [row('Contact', 1, { FirstName: 'Idalie', LastName: 'Vrel', AccountId: QUORVATH })],
    Lead: [row('Lead', 1, { FirstName: 'Tibor', LastName: 'Ostmark', Company: COMPANY })],
    Opportunity: [row('Opportunity', 1, { AccountId: QUORVATH })],
    Case: [
      row('Case', 1, { AccountId: QUORVATH, ContactId: contact }),
      row('Case', 2, { AccountId: GLOBAL, ContactId: null }),
      row('Case', 3, { AccountId: EXPRESS, ContactId: null }),
    ],
    Contract: [row('Contract', 1, { AccountId: QUORVATH })],
    Campaign: [row('Campaign', 1, { ParentId: null })],
    Quote: [row('Quote', 1, { OpportunityId: deal, AccountId: QUORVATH })],
    Task: [row('Task', 1, { WhatId: deal, WhoId: null })],
    EmailMessage: [row('EmailMessage', 1, { ParentId: companyRecordId('Case', 1) })],
  };
}

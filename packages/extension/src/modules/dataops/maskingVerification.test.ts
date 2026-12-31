import { AUTO_PERSONAL_TEMPLATE_ID } from '@sandforge/shared';
import { describe, it, expect } from 'vitest';
import type { MaskingTiedVerified } from '@sandforge/shared';

import { RequestBoundError } from '../../core/connection/requestTally.js';
import { realDescribe } from '../../test/realDescribes.js';
import type { BackupRecord } from './BackupRecordStore.js';
import {
  BACKUP_NOT_FOUND,
  MASKING_NOT_VERIFIABLE,
  asItsRuleWrites,
  auditOutcomeOf,
  maskingListedOf,
  keepMaskedOfSet,
  maskingOfSnapshot,
  maskingToVerifyOf,
  verifyMasking,
  type KeptStores,
  type MaskingRuleKept,
  type MaskingToVerify,
  type VerifyReads,
} from './maskingVerification.js';
import type { BackupSet } from './slices/backupSet.js';
import { readTied } from './tiedRecordsHeld.js';

/** Fields of Contact as a describe gives them, the text ones among them. */
const CONTACT_FIELDS = [
  { name: 'Id', type: 'id' },
  { name: 'FirstName', type: 'string' },
  { name: 'LastName', type: 'string' },
  { name: 'Name', type: 'string' },
  { name: 'Email', type: 'email' },
  { name: 'Phone', type: 'phone' },
  { name: 'Title', type: 'string' },
  { name: 'Description', type: 'textarea' },
  { name: 'Birthdate', type: 'date' },
];

const ID_1 = '003000000000001AAA';
const ID_2 = '003000000000002AAA';
const ID_3 = '003000000000003AAA';

/** The values a masking kept of two contacts before it wrote. */
const KEPT: BackupRecord[] = [
  {
    attributes: { type: 'Contact' },
    Id: ID_1,
    FirstName: 'Jeanne',
    LastName: 'Martinez',
    Email: 'jeanne.martinez@corp-sample.test',
    Phone: '+33 6 12 34 56 78',
  },
  {
    attributes: { type: 'Contact' },
    Id: ID_2,
    FirstName: 'Paul',
    LastName: 'Okafor',
    Email: 'paul.okafor@corp-sample.test',
    Phone: '(415) 555-0199',
  },
];

/** Those two contacts as a complete masking left them. */
function maskedRows(): Record<string, Record<string, unknown>> {
  return {
    [ID_1]: {
      Id: ID_1,
      FirstName: 'Avery',
      LastName: 'Lane',
      Name: 'Avery Lane',
      Email: 'avery.lane@example.invalid',
      Phone: '***********5 678',
      Title: 'Buyer',
      Description: 'Met at the fair; prefers mornings.',
    },
    [ID_2]: {
      Id: ID_2,
      FirstName: 'Robin',
      LastName: 'Hale',
      Name: 'Robin Hale',
      Email: 'robin.hale@example.invalid',
      Phone: '**********0199',
      Title: null,
      Description: null,
    },
  };
}

const RULES: MaskingRuleKept[] = [
  { objectApiName: 'Contact', fieldApiName: 'FirstName', method: 'fake', config: {} },
  { objectApiName: 'Contact', fieldApiName: 'LastName', method: 'fake', config: {} },
  { objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake', config: {} },
  { objectApiName: 'Contact', fieldApiName: 'Phone', method: 'mask', config: { maskKeepLast: 4 } },
];

/** A masking of Contact whose snapshot kept `kept`. */
function snapshotOf(kept: readonly BackupRecord[], rules = RULES): MaskingToVerify {
  return {
    from: 'snapshot',
    backupId: 'run-1-snapshot',
    template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
    rules,
    keptAt: '2026-12-01T10:00:00.000Z',
    runId: 'run-1',
    parts: [{ objectApiName: 'Contact', snapshotId: 'run-1-snapshot', records: kept.length }],
  };
}

/** An org holding `rows` of Contact, read by Id, every query noted. */
function orgOf(
  rows: Record<string, Record<string, unknown>>,
  kept: Record<string, BackupRecord[]>,
  options: {
    fields?: typeof CONTACT_FIELDS;
    refuse?: Error;
    /** The lines of `ContactHistory` a count answers, for an org whose contacts keep history. */
    historyLines?: number;
    /** Whether the reads can count field history at all. */
    history?: boolean;
    /** The posts of the feed, for an org that follows its contacts, each with its comments. */
    posts?: Array<{ field: string; comments?: number }>;
    /** Whether the user reads encrypted fields in clear; not asked when absent. */
    viewsEncrypted?: boolean;
  } = {},
): VerifyReads & { soql: string[] } {
  const soql: string[] = [];
  const tracks = options.historyLines !== undefined;
  const { posts } = options;
  return {
    soql,
    describe: async () => ({
      name: 'Contact',
      fields: options.fields ?? CONTACT_FIELDS,
      feedEnabled: posts !== undefined,
      childRelationships: [
        ...(tracks
          ? [{ childSObject: 'ContactHistory', field: 'ContactId', relationshipName: 'Histories' }]
          : []),
        ...(posts
          ? [{ childSObject: 'ContactFeed', field: 'ParentId', relationshipName: 'Feeds' }]
          : []),
      ],
    }),
    ...(options.history === true || tracks || posts
      ? {
          history: {
            count: async (statement: string) => {
              soql.push(statement);
              return options.historyLines ?? 0;
            },
            ids: async () => [],
            rows: async (statement: string) => {
              soql.push(statement);
              if (options.refuse) throw options.refuse;
              return (posts ?? []).map(({ field, comments }, i) => ({
                Id: `0D5${String(i).padStart(15, '0')}`,
                CommentCount: comments ?? 0,
                FeedTrackedChanges: {
                  done: true,
                  records: [{ FieldName: `Contact.${field}`, OldValue: 'Ada', NewValue: 'Zoe' }],
                },
              }));
            },
          },
        }
      : {}),
    query: async (statement) => {
      soql.push(statement);
      if (options.refuse) throw options.refuse;
      if (statement === 'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess') {
        const records = [{ PermissionsViewEncryptedData: options.viewsEncrypted === true }];
        return { totalSize: 1, records };
      }
      const read = /^SELECT (.+) FROM (\w+) WHERE Id IN \((.+)\)$/.exec(statement);
      if (!read) throw new Error(`Not a read by Id: ${statement}`);
      const columns = read[1]!.split(', ');
      const ids = [...read[3]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
      const records = ids.flatMap((id) => {
        const row = rows[id];
        if (!row) return [];
        return [
          {
            attributes: { type: 'Contact' },
            ...Object.fromEntries(columns.map((c) => [c, row[c] ?? null])),
          },
        ];
      });
      return { totalSize: records.length, records };
    },
    kept: async (snapshotId, _object, size) => {
      const held = kept[snapshotId];
      if (!held) return null;
      return {
        async *[Symbol.asyncIterator]() {
          for (let at = 0; at < held.length; at += size) yield held.slice(at, at + size);
        },
      };
    },
  };
}

const OPTIONS = { verificationId: 'v-1', org: { name: 'UAT', type: 'Sandbox' } };

describe('verifyMasking', () => {
  it('verifies a complete masking to no value left, every record read and compared', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.verdict).toBe('clean');
    expect(verified.totals).toEqual({
      kept: 2,
      verified: 2,
      valuesLeft: 0,
      foundElsewhere: 0,
      gone: 0,
      notRead: 0,
      notKept: 0,
      historyLeft: 0,
    });
    const contact = verified.objects[0]!;
    expect(contact.fields.map((f) => [f.fieldApiName, f.compared, f.left])).toEqual([
      ['FirstName', 2, 0],
      ['LastName', 2, 0],
      ['Email', 2, 0],
      ['Phone', 2, 0],
    ]);
    // A describe, then one read of the two records.
    expect(verified.reads.requests).toBe(2);
    expect(org.soql).toHaveLength(1);
  });

  it('takes a checkbox that was not ticked for no value left, and one still ticked for one', async () => {
    const box = 'Has_Disability__c';
    const kept = [
      { ...KEPT[0]!, [box]: true },
      { ...KEPT[1]!, [box]: false },
    ];
    const rows = maskedRows();
    for (const row of Object.values(rows)) row[box] = false;
    const rules = [{ objectApiName: 'Contact', fieldApiName: box, method: 'nullify' as const }];
    const verify = async () => {
      const fields = [...CONTACT_FIELDS, { name: box, type: 'boolean' }];
      const org = orgOf(rows, { 'run-1-snapshot': kept }, { fields });
      const verified = await verifyMasking(org, snapshotOf(kept, rules), OPTIONS);
      return verified.objects[0]!.fields.find((f) => f.fieldApiName === box)!;
    };

    expect(await verify()).toMatchObject({ compared: 1, left: 0 });
    rows[ID_1]![box] = true;
    expect(await verify()).toMatchObject({ compared: 1, left: 1, leftIds: [ID_1] });
  });

  it('names a field the masking left, per field, with the Ids of the records that hold it', async () => {
    const rows = maskedRows();
    rows[ID_1]!.Email = 'jeanne.martinez@corp-sample.test';
    const org = orgOf(rows, { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.verdict).toBe('left');
    expect(verified.totals.valuesLeft).toBe(1);
    const email = verified.objects[0]!.fields.find((f) => f.fieldApiName === 'Email')!;
    expect(email).toMatchObject({ compared: 2, left: 1, leftIds: [ID_1] });
    // The value left is not found "elsewhere" in the field it was left in.
    expect(verified.objects[0]!.elsewhere).toEqual([]);
  });

  it('finds an address kept from a masked field in the description, and says where', async () => {
    const rows = maskedRows();
    rows[ID_1]!.Description = 'Call her at JEANNE.MARTINEZ@corp-sample.test. Thanks.';
    const org = orgOf(rows, { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.verdict).toBe('left');
    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'email', records: 1, ids: [ID_1] },
    ]);
    expect(verified.totals.foundElsewhere).toBe(1);
  });

  it('finds the address of an email its sender field gave up in the picklist the platform keeps it in', async () => {
    const EMAIL = '02s000000000001AAA';
    const SENDER = 'jeanne.martinez@corp-sample.test';
    const kept: BackupRecord[] = [
      { attributes: { type: 'EmailMessage' }, Id: EMAIL, FromAddress: SENDER },
    ];
    const verifiedWith = async (validated: string) => {
      const masked = 'avery.lane@example.invalid';
      const row = { Id: EMAIL, FromAddress: masked, ValidatedFromAddress: validated, Status: '3' };
      const org = orgOf(
        { [EMAIL]: row },
        { 'run-1-snapshot': kept },
        {
          fields: [
            { name: 'Id', type: 'id' },
            { name: 'FromAddress', type: 'email' },
            { name: 'ValidatedFromAddress', type: 'picklist' },
            { name: 'Status', type: 'picklist' },
          ],
        },
      );
      const masking = snapshotOf(kept, [
        { objectApiName: 'EmailMessage', fieldApiName: 'FromAddress', method: 'fake', config: {} },
      ]);
      const parts = masking.parts.map((part) => ({ ...part, objectApiName: 'EmailMessage' }));
      const verified = await verifyMasking(org, { ...masking, parts }, OPTIONS);
      expect(org.soql.join('\n')).not.toContain('Status');
      return verified;
    };

    const left = await verifiedWith(SENDER);
    expect(left.verdict).toBe('left');
    expect(left.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'ValidatedFromAddress', as: 'email', records: 1, ids: [EMAIL] },
    ]);
    // Written with its `FromAddress`, it holds the made-up one: nothing is left.
    expect((await verifiedWith('avery.lane@example.invalid')).verdict).toBe('clean');
  });

  it('finds a phone number by its last eight digits, however it is written', async () => {
    const rows = maskedRows();
    rows[ID_2]!.Title = 'Line: 415.555.0199 (desk)';
    const org = orgOf(rows, { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Title', as: 'phone', records: 1, ids: [ID_2] },
    ]);

    // The same number typed in Arabic digits, and another one.
    rows[ID_2]!.Title = 'Line: ٤١٥.٥٥٥.٠١٩٩ (desk)';
    expect((await verifyMasking(org, snapshotOf(KEPT), OPTIONS)).objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Title', as: 'phone', records: 1, ids: [ID_2] },
    ]);
    rows[ID_2]!.Title = 'Line: ٤١٥.٥٥٥.٠١٩٨ (desk)';
    expect((await verifyMasking(org, snapshotOf(KEPT), OPTIONS)).objects[0]!.elsewhere).toEqual([]);
  });

  it('finds in a text both what a record someone changed before its masking held first, and what it held last', async () => {
    const latest = { ...KEPT[0]!, LastName: 'Marsh', Phone: '+33 6 99 88 77 66' };
    const rows = maskedRows();
    rows[ID_1]!.Title = 'Was 06 12 34 56 78';
    rows[ID_1]!.Description = 'Jeanne Martinez, now Jeanne Marsh.';
    rows[ID_2]!.Description = 'Ask Jeanne Martinez.';
    const org = {
      ...orgOf(rows, { 'run-1-snapshot': [latest, KEPT[1]!] }),
      firstOfChanged: async () => new Map([[ID_1.slice(0, 15), KEPT[0]!]]),
    };

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.totals).toMatchObject({ kept: 2, verified: 2, valuesLeft: 0 });
    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Title', as: 'phone', records: 1, ids: [ID_1] },
      { fieldApiName: 'Description', as: 'name', records: 2, ids: [ID_1, ID_2] },
    ]);
  });

  it('finds the full name as a whole word, never inside a word', async () => {
    const rows = maskedRows();
    rows[ID_1]!.Description = 'Notes from jeanne   martinez about the order.';
    rows[ID_2]!.Description = 'PaulOkafor and Paula Okaforson are not him.';
    const org = orgOf(rows, { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'name', records: 1, ids: [ID_1] },
    ]);
  });

  it('finds the full name of another record’s person the masking anonymized, and counts a record once', async () => {
    const rows = maskedRows();
    // The second contact named in the first's description, and the first's
    // own name beside another in the second's: each record counted once.
    rows[ID_1]!.Description = 'Introduced by Paul Okafor.';
    rows[ID_2]!.Description = 'Paul Okafor, with Jeanne Martinez.';
    rows[ID_2]!.Title = 'Assistant to Jeanne Martinez';
    const org = orgOf(rows, { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'name', records: 2, ids: [ID_1, ID_2] },
      { fieldApiName: 'Title', as: 'name', records: 1, ids: [ID_2] },
    ]);
    expect(verified.verdict).toBe('left');
    // Read from the values kept on this machine: no request more to the org.
    expect(org.soql).toHaveLength(1);
  });

  it('finds the first name alone of whoever a record is about: itself, and the contact of a case', async () => {
    const CASE_1 = '500000000000001AAA';
    const CASE_2 = '500000000000002AAA';
    const kept: Record<string, BackupRecord[]> = {
      contacts: KEPT,
      cases: [
        { Id: CASE_1, SuppliedPhone: '0612000001' },
        { Id: CASE_2, SuppliedPhone: '0612000002' },
      ],
    };
    const rows = maskedRows();
    rows[ID_1]!.Description = 'Jeanne called back';
    rows[CASE_1] = { Id: CASE_1, ContactId: ID_2, Subject: 'Rappeler Paul demain' };
    // Jeanne is nobody of this case, nor Paul of one with no contact.
    rows[CASE_2] = { Id: CASE_2, ContactId: null, Subject: 'Rappeler Paul, puis Jeanne' };
    const org = orgOf(rows, kept);
    const describe = org.describe;
    const CASE_FIELDS = [
      { name: 'Id', type: 'id' },
      { name: 'ContactId', type: 'reference', referenceTo: ['Contact'] },
      { name: 'OwnerId', type: 'reference', referenceTo: ['Group', 'User'] },
      { name: 'Subject', type: 'string' },
      { name: 'SuppliedPhone', type: 'string' },
    ];
    org.describe = async (name) => (name === 'Case' ? { fields: CASE_FIELDS } : describe(name));

    const verified = await verifyMasking(
      org,
      {
        ...snapshotOf(KEPT, [
          ...RULES,
          { objectApiName: 'Case', fieldApiName: 'SuppliedPhone', method: 'mask', config: {} },
        ]),
        parts: [
          { objectApiName: 'Contact', snapshotId: 'contacts', records: 2 },
          { objectApiName: 'Case', snapshotId: 'cases', records: 2 },
        ],
      },
      OPTIONS,
    );

    expect(verified.objects.map((o) => [o.objectApiName, o.elsewhere])).toEqual([
      ['Contact', [{ fieldApiName: 'Description', as: 'name', records: 1, ids: [ID_1] }]],
      ['Case', [{ fieldApiName: 'Subject', as: 'name', records: 1, ids: [CASE_1] }]],
    ]);
    // Read with the record, the lookups at the people of the masking alone.
    expect(org.soql).toHaveLength(2);
    expect(org.soql[1]).toContain('ContactId');
    expect(org.soql[1]).not.toContain('OwnerId');
  });

  it('finds the last name alone of whoever a record is about, and of anyone masked after a civility', async () => {
    const CASE_1 = '500000000000001AAA';
    const CASE_2 = '500000000000002AAA';
    const CASE_3 = '500000000000003AAA';
    const cases = [CASE_1, CASE_2, CASE_3].map((Id) => ({ Id, SuppliedPhone: '0612000001' }));
    const verified = async (subjects: readonly string[], description: string) => {
      const rows = maskedRows();
      rows[ID_1]!.Description = description;
      cases.forEach(({ Id }, at) => {
        rows[Id] = { Id, ContactId: at === 0 ? ID_2 : null, Subject: subjects[at] };
      });
      const org = orgOf(rows, { contacts: KEPT, cases });
      const { describe } = org;
      const CASE_FIELDS = [
        { name: 'Id', type: 'id' },
        { name: 'ContactId', type: 'reference', referenceTo: ['Contact'] },
        { name: 'Subject', type: 'string' },
        { name: 'SuppliedPhone', type: 'string' },
      ];
      org.describe = async (name) => (name === 'Case' ? { fields: CASE_FIELDS } : describe(name));
      return verifyMasking(
        org,
        {
          ...snapshotOf(KEPT, [
            ...RULES,
            { objectApiName: 'Case', fieldApiName: 'SuppliedPhone', method: 'mask', config: {} },
          ]),
          parts: [
            { objectApiName: 'Contact', snapshotId: 'contacts', records: 2 },
            { objectApiName: 'Case', snapshotId: 'cases', records: 3 },
          ],
        },
        OPTIONS,
      );
    };

    // Of the contacts, Jeanne Martinez and Paul Okafor.
    const left = await verified(
      ['Colis perdu, rappeler Okafor', 'Vu avec Mme Martinez', 'Colis perdu, rue Martinez'],
      'Martinez a rappelé',
    );
    expect(left.objects.map((o) => [o.objectApiName, o.elsewhere])).toEqual([
      ['Contact', [{ fieldApiName: 'Description', as: 'name', records: 1, ids: [ID_1] }]],
      ['Case', [{ fieldApiName: 'Subject', as: 'name', records: 2, ids: [CASE_1, CASE_2] }]],
    ]);
    expect(left.verdict).toBe('left');

    // As the masking writes them: the names the contacts have now.
    const { LastName: first } = maskedRows()[ID_1]!;
    const { LastName: second } = maskedRows()[ID_2]!;
    const written = await verified(
      [`Colis perdu, rappeler ${String(second)}`, `Vu avec Mme ${String(first)}`, 'Colis perdu'],
      `${String(first)} a rappelé`,
    );
    expect(written.totals).toMatchObject({ foundElsewhere: 0 });
    expect(written.totals.toReadAgain).toBeUndefined();
    expect(written.verdict).toBe('clean');
  });

  it('finds that of whoever wrote in, whom a field of the case names, in the texts of the case', async () => {
    const CASE_1 = '500000000000001AAA';
    const verified = async (name: string, description: string) => {
      const org = orgOf(
        { [CASE_1]: { Id: CASE_1, SuppliedName: 'fake_1', Description: description } },
        { cases: [{ Id: CASE_1, SuppliedName: name }] },
      );
      org.describe = async () => ({
        fields: [
          { name: 'Id', type: 'id' },
          { name: 'SuppliedName', type: 'string' },
          { name: 'Description', type: 'textarea' },
        ],
      });
      return verifyMasking(
        org,
        {
          ...snapshotOf(
            [],
            [{ objectApiName: 'Case', fieldApiName: 'SuppliedName', method: 'fake', config: {} }],
          ),
          parts: [{ objectApiName: 'Case', snapshotId: 'cases', records: 1 }],
        },
        OPTIONS,
      );
    };
    for (const [name, text] of [
      ['Will Müller', 'fake_1 : M. Müller signe'],
      ['Hope de la Tour', 'Vu avec Mme de la Tour'],
      ['Jean Young-Durand', 'J. Young-Durand rappellera'],
    ]) {
      const left = await verified(name!, text!);
      expect(left.objects[0]!.elsewhere, text).toEqual([
        { fieldApiName: 'Description', as: 'name', records: 1, ids: [CASE_1] },
      ]);
      expect(left.verdict).toBe('left');
    }
    for (const [name, text] of [
      ['Will Müller', 'M. fake_1 signe. He will call back'],
      ['Hope de la Tour', 'We hope to see la tour Eiffel'],
      ['Rose Marchand', 'Le marchand de fleurs aime la rose rouge'],
      ['Microsoft Teams', 'Teams is down'],
    ]) {
      const clean = await verified(name!, text!);
      expect(clean.verdict, text).toBe('clean');
    }
  });

  it('finds the company the record itself named, in a text it redacted, without its legal form', async () => {
    const LEAD = '00Q000000000001AAA';
    const verified = async (company: string, title: string, now = title, first = company) => {
      const org = orgOf(
        { [LEAD]: { Id: LEAD, Company: 'Nova Industries', Title: now } },
        { leads: [{ Id: LEAD, Company: company, Title: title }] },
      );
      org.describe = async () => ({
        fields: [
          { name: 'Id', type: 'id' },
          { name: 'Company', type: 'string' },
          { name: 'Title', type: 'string' },
        ],
      });
      const asRead = { Id: LEAD, Company: first, Title: title };
      org.firstOfChanged = async () =>
        new Map(first === company ? [] : [[LEAD.slice(0, 15), asRead]]);
      const rule = (fieldApiName: string, method: 'fake' | 'redact') => ({
        objectApiName: 'Lead',
        fieldApiName,
        method,
        config: {},
      });
      return verifyMasking(
        org,
        {
          ...snapshotOf([], [rule('Company', 'fake'), rule('Title', 'redact')]),
          parts: [{ objectApiName: 'Lead', snapshotId: 'leads', records: 1 }],
        },
        OPTIONS,
      );
    };
    const left = await verified('Quorvath Reliures SARL', 'Gérante de Quorvath Reliures');
    expect(left.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Title', as: 'company', records: 1, ids: [LEAD] },
    ]);
    expect(left.verdict).toBe('left');

    const written = ['Gérante de Quorvath Reliures', 'Gérante de Nova Industries'] as const;
    expect((await verified('Quorvath Reliures SARL', ...written)).verdict).toBe('clean');
    expect((await verified('Global SAS', 'Global account manager')).verdict).toBe('clean');

    // Of a lead someone gave another company before it was masked, both.
    const title = 'Gérante de Quorvath Reliures';
    for (const names of [
      ['Quorvath Reliures SARL', 'Brouvelin Papiers'],
      ['Brouvelin Papiers', 'Quorvath Reliures SARL'],
    ] as const) {
      expect((await verified(names[0], title, title, names[1])).verdict).toBe('left');
    }
  });

  it('finds it on the record of someone with no first name, whose rules wrote nothing else as it was', async () => {
    const kept = [{ ...KEPT[0]!, FirstName: null }, KEPT[1]!] as BackupRecord[];
    const rows = maskedRows();
    rows[ID_1] = { ...rows[ID_1]!, FirstName: null, Description: 'Rappeler Martinez' };
    const org = orgOf(rows, { 'run-1-snapshot': kept });
    const verified = await verifyMasking(org, snapshotOf(kept), OPTIONS);
    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'name', records: 1, ids: [ID_1] },
    ]);
  });

  describe('of a masking that replaces the recognized personal fields, whom a record points at and it did not mask', () => {
    const CASE = '500000000000001AAA';
    const BEFORE = 'Parcel of Jeanne Martinez for the fair';
    const ofCases = (id = 'tpl-auto-personal'): MaskingToVerify => ({
      from: 'snapshot',
      backupId: 'run-1-snapshot',
      template: { id, name: 'Any' },
      rules: [{ objectApiName: 'Case', fieldApiName: 'Description', method: 'redact', config: {} }],
      parts: [{ objectApiName: 'Case', snapshotId: 'run-1-snapshot', records: 1 }],
    });

    /** The case of a contact who kept their name, its description as `text` now. */
    function casesOf(text: string, more: Record<string, unknown> = {}, before = BEFORE) {
      const contact = { Id: ID_1, FirstName: 'Jeanne', LastName: 'Martinez' };
      const org = orgOf(
        { [CASE]: { Id: CASE, ContactId: ID_1, Description: text, ...more }, [ID_1]: contact },
        { 'run-1-snapshot': [{ attributes: { type: 'Case' }, Id: CASE, Description: before }] },
      );
      const { describe, query } = org;
      org.describe = async (name) =>
        name === 'Case'
          ? {
              fields: [
                { name: 'Id', type: 'id' },
                { name: 'Subject', type: 'string' },
                { name: 'Description', type: 'textarea' },
                { name: 'ContactId', type: 'reference', referenceTo: ['Contact'] },
              ],
            }
          : describe(name);
      org.query = async (soql) => {
        if (/ FROM CaseContactRole /.test(soql)) {
          org.soql.push(soql);
          return { totalSize: 0, records: [] };
        }
        return query(soql.replace(/ ORDER BY Id LIMIT \d+$/, ''));
      };
      return org;
    }

    it('counts their name in a text it wrote, and none where it was replaced', async () => {
      const left = await verifyMasking(casesOf(BEFORE.toUpperCase()), ofCases(), OPTIONS);
      expect(left.verdict).toBe('left');
      expect(left.objects[0]!.elsewhere).toEqual([
        { fieldApiName: 'Description', as: 'name', records: 1, ids: [CASE] },
      ]);

      // Their name stays on their own record, which it did not mask.
      const written = casesOf('Parcel of Noor Vance for the fair', { Subject: 'Noor Vance' });
      const clean = await verifyMasking(written, ofCases(), OPTIONS);
      expect(clean.verdict).toBe('clean');
      expect(clean).not.toHaveProperty('peopleNotRead');
    });

    it('counts their name in a text no rule of it names, beside one where it was replaced', async () => {
      const beside = casesOf('Parcel of Noor Vance for the fair', { Subject: 'Jeanne Martinez' });
      const left = await verifyMasking(beside, ofCases(), OPTIONS);
      expect(left.verdict).toBe('left');
      expect(left.objects[0]!.elsewhere).toEqual([
        { fieldApiName: 'Subject', as: 'name', records: 1, ids: [CASE] },
      ]);
      // What the org composes changes with its parts: no one writes it.
      const composed = casesOf('Parcel of Noor Vance for the fair', { Subject: 'Jeanne Martinez' });
      const { describe } = composed;
      composed.describe = async (name) => {
        const described = (await describe(name)) as { fields: Array<{ name: string }> };
        return {
          fields: described.fields.map((f) =>
            f.name === 'Subject' ? { ...f, createable: false, updateable: false } : f,
          ),
        };
      };
      expect((await verifyMasking(composed, ofCases(), OPTIONS)).verdict).toBe('clean');
    });

    it('counts their name cut by the end of its field, and none in a text its field had room for', async () => {
      const cut = 'Parcel to hand over at the desk to Mme Marti';
      const taking = async (length: number, text = cut) => {
        const org = casesOf(text, { Subject: 'Parcel' }, cut);
        const { describe } = org;
        org.describe = async (name) => {
          const described = (await describe(name)) as { fields: Array<{ name: string }> };
          return { fields: described.fields.map((field) => ({ ...field, length })) };
        };
        return (await verifyMasking(org, ofCases(), OPTIONS)).verdict;
      };
      expect(await taking(cut.length)).toBe('left');
      expect(await taking(255)).toBe('clean');
      expect(await taking(cut.length, 'Parcel to hand over at the desk to Noor Vance')).toBe(
        'clean',
      );
    });

    it('counts half their name left beside a made-up half, and nothing where both were replaced', async () => {
      const verdictOf = async (text: string) =>
        (await verifyMasking(casesOf(text), ofCases(), OPTIONS)).verdict;
      expect(BEFORE).toContain('Jeanne Martinez');
      expect(await verdictOf(BEFORE.replace('Jeanne Martinez', 'Jeanne Vance'))).toBe('left');
      expect(await verdictOf(BEFORE.replace('Jeanne Martinez', 'Noor Martinez'))).toBe('left');
      expect(await verdictOf(BEFORE.replace('Jeanne Martinez', 'Noor Vance'))).toBe('clean');
    });

    it('takes a last name made up in place of theirs for no one’s, and counts one that came besides', async () => {
      const verified = async (before: string, now: string) => {
        const org = casesOf(now);
        const { query } = org;
        const kept = { attributes: { type: 'Case' }, Id: CASE, Description: before };
        // Paul Okafor was masked, his case's contact was not.
        org.kept = async (snapshotId) =>
          (async function* () {
            yield snapshotId === 'contacts' ? [KEPT[1]!] : [kept];
          })();
        org.query = async (soql) =>
          soql.includes(ID_2)
            ? { totalSize: 1, records: [{ ...maskedRows()[ID_2]!, LastName: 'Vance' }] }
            : query(soql);
        const masking = ofCases();
        return verifyMasking(
          org,
          {
            ...masking,
            rules: [...RULES, ...masking.rules],
            parts: [
              { objectApiName: 'Contact', snapshotId: 'contacts', records: 1 },
              ...masking.parts,
            ],
          },
          OPTIONS,
        );
      };

      const written = await verified('Vu avec Mme Martinez', 'Vu avec Mme Okafor');
      expect(written.objects.flatMap(({ elsewhere }) => elsewhere)).toEqual([]);
      expect(written.verdict).toBe('clean');

      const typed = await verified(
        'Vu avec Mme Martinez',
        'Vu avec Mme Lane et M. Okafor, puis Okafor Paul',
      );
      expect(typed.verdict).toBe('left');
    });

    it('counts the company of the account it left, named still in a text it redacted', async () => {
      const ACCOUNT = '001000000000001AAA';
      const verified = async (now: string, seen = true) => {
        const org = casesOf(now, { AccountId: ACCOUNT });
        const { describe, query } = org;
        const kept = { attributes: { type: 'Case' }, Id: CASE, Description: 'Quorvath Reliures' };
        org.kept = async () =>
          (async function* () {
            yield [kept];
          })();
        org.describe = async (name) => {
          const described = (await describe(name)) as { fields: unknown[] };
          const lookup = { name: 'AccountId', type: 'reference', referenceTo: ['Account'] };
          return name === 'Case' ? { fields: [...described.fields, lookup] } : described;
        };
        org.query = async (soql) => {
          if (!/ FROM Account /.test(soql)) return query(soql);
          org.soql.push(soql);
          const account = { Id: ACCOUNT, Name: 'Quorvath Reliures' };
          return { totalSize: seen ? 1 : 0, records: seen ? [account] : [] };
        };
        return { org, verified: await verifyMasking(org, ofCases(), OPTIONS) };
      };

      const left = await verified('Quorvath Reliures');
      expect(left.verified.objects[0]!.elsewhere).toEqual([
        { fieldApiName: 'Description', as: 'company', records: 1, ids: [CASE] },
      ]);
      expect(left.verified.verdict).toBe('left');
      expect(left.org.soql.filter((soql) => / FROM Account /.test(soql))).toHaveLength(1);

      expect((await verified('Global Tech')).verified.verdict).toBe('clean');
      const unseen = (await verified('Global Tech', false)).verified;
      expect(unseen.verdict).toBe('incomplete');
      expect(unseen.peopleNotRead).toEqual([
        { objectApiName: 'Account', code: 'RECORD_NOT_VISIBLE', people: 1, from: ['Case'] },
      ]);
    });

    it('looks for none of a masking of chosen fields, and asks nothing more', async () => {
      const org = casesOf('PARCEL OF JEANNE MARTINEZ FOR THE FAIR');
      const verified = await verifyMasking(org, ofCases('tpl-gdpr-standard'), OPTIONS);
      expect(verified.verdict).toBe('clean');
      expect(org.soql).toHaveLength(1);
    });

    it('is never clean where the org refuses them, saying how many and of which records', async () => {
      const org = casesOf('Parcel of Noor Vance for the fair');
      const { query } = org;
      org.query = async (soql) => {
        if (/ FROM Contact /.test(soql)) {
          throw Object.assign(new Error('no'), { errorCode: 'INSUFFICIENT_ACCESS' });
        }
        return query(soql);
      };
      const verified = await verifyMasking(org, ofCases(), OPTIONS);
      expect(verified.verdict).toBe('incomplete');
      expect(verified.peopleNotRead).toEqual([
        { objectApiName: 'Contact', code: 'INSUFFICIENT_ACCESS', people: 1, from: ['Case'] },
      ]);
    });

    it('is never clean where its bound left them unread', async () => {
      const verified = await verifyMasking(casesOf('Parcel of Noor Vance'), ofCases(), {
        ...OPTIONS,
        maxRequests: 3,
      });
      expect(verified.totals).toMatchObject({ verified: 1, notRead: 0 });
      expect(verified.reads.stoppedAtBound).toBe(true);
      expect(verified.verdict).toBe('incomplete');
    });
  });

  it('says the words that may be a name for someone to read, and the verdict does not count them', async () => {
    const kept: BackupRecord[] = [
      { ...KEPT[0]!, FirstName: 'Mark', LastName: 'Stone' },
      { ...KEPT[1]!, FirstName: 'Will', LastName: 'Müller' },
    ];
    const rows = maskedRows();
    // Mark's name typed in haste, or a stone to mark: on another's record.
    rows[ID_2]!.Description = 'please mark stone as delivered';
    const org = orgOf(rows, { 'run-1-snapshot': kept });

    const verified = await verifyMasking(org, snapshotOf(kept), OPTIONS);

    expect(verified.objects[0]!.elsewhere).toEqual([]);
    expect(verified.objects[0]!.toReadAgain).toEqual([
      { fieldApiName: 'Description', as: 'words', records: 1, ids: [ID_2] },
    ]);
    expect(verified.totals.toReadAgain).toBe(1);
    expect(verified.verdict).toBe('clean');
    expect(JSON.stringify(verified)).not.toMatch(/stone/i);

    // A name for sure is a value left, however it is typed, and is listed once.
    rows[ID_1]!.Description = 'will müller called, then mark stone';
    const left = await verifyMasking(org, snapshotOf(kept), OPTIONS);
    expect(left.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'name', records: 1, ids: [ID_1] },
    ]);
    expect(left.totals.toReadAgain).toBe(1);
    expect(left.verdict).toBe('left');
  });

  it('lists to read again the words a masking leaves in a rich text, and counts no name there', async () => {
    const kept: BackupRecord[] = [{ ...KEPT[0]!, FirstName: 'Rose', LastName: 'Waters' }, KEPT[1]!];
    for (const text of [
      '<p>the waters rose</p>',
      '<p>When the waters rose<br>we left</p>',
      '<p>The waters rose&nbsp;by 3 cm</p>',
      '<p><b>The waters rose</b> again</p>',
      'the waters rose by 3 cm',
    ]) {
      const rows = maskedRows();
      rows[ID_2]!.Description = text;
      const org = orgOf(rows, { 'run-1-snapshot': kept });
      const { objects, verdict } = await verifyMasking(org, snapshotOf(kept), OPTIONS);
      expect(objects[0]!.elsewhere, text).toEqual([]);
      expect(objects[0]!.toReadAgain, text).toEqual([
        { fieldApiName: 'Description', as: 'words', records: 1, ids: [ID_2] },
      ]);
      expect(verdict, text).toBe('clean');
    }
  });

  it('lists a name within a link to read again, and counts the record’s own where no rule redacts the text', async () => {
    const kept: BackupRecord[] = [
      { ...KEPT[0]!, FirstName: 'Mark', LastName: 'Stone', Description: 'x' },
      { ...KEPT[1]!, FirstName: 'Will', LastName: 'Müller', Description: 'x' },
    ];
    const redacted = [
      ...RULES,
      {
        objectApiName: 'Contact',
        fieldApiName: 'Description',
        method: 'redact' as const,
        config: {},
      },
    ];
    const verified = async (Description: string, rules = redacted) => {
      const rows = maskedRows();
      rows[ID_2]!.Description = Description;
      const org = orgOf(rows, { 'run-1-snapshot': kept });
      const { objects, verdict } = await verifyMasking(org, snapshotOf(kept, rules), OPTIONS);
      return { elsewhere: objects[0]!.elsewhere, toReadAgain: objects[0]!.toReadAgain, verdict };
    };
    const again = [{ fieldApiName: 'Description', as: 'words', records: 1, ids: [ID_2] }];
    for (const text of [
      'Profil : https://social.example/in/will-müller-4a1',
      'Site : www.müller-klempner.example',
    ]) {
      expect(await verified(text), text).toEqual({
        elsewhere: [],
        toReadAgain: again,
        verdict: 'clean',
      });
    }
    // Beside the link, or in a text no rule redacts, it is left.
    const left = [{ fieldApiName: 'Description', as: 'name', records: 1, ids: [ID_2] }];
    const beside = 'Will Müller, https://social.example/in/will-müller-4a1';
    expect((await verified(beside)).elsewhere).toEqual(left);
    expect((await verified('https://social.example/in/will-müller', RULES)).elsewhere).toEqual(
      left,
    );
    expect((await verified('https://social.example/in/someone-else')).toReadAgain).toBeUndefined();
  });

  it('counts what a text writes otherwise than by its letters, of a masking of the recognized fields alone', async () => {
    const kept: BackupRecord[] = [
      { ...KEPT[0]!, Description: 'x' },
      { ...KEPT[1]!, Email: 'zq7@corp-sample.test', Description: 'x' },
    ];
    const verified = async (Description: string, id = AUTO_PERSONAL_TEMPLATE_ID) => {
      const rows = maskedRows();
      rows[ID_2]!.Description = Description;
      const org = orgOf(rows, { 'run-1-snapshot': kept });
      const rules = [
        ...RULES,
        { objectApiName: 'Contact', fieldApiName: 'Description', method: 'redact', config: {} },
      ];
      const masking = { ...snapshotOf(kept, rules), template: { id, name: 'Any' } };
      const { objects, verdict } = await verifyMasking(org, masking, OPTIONS);
      return { as: objects[0]!.elsewhere.map((found) => found.as), verdict };
    };
    for (const [text, as] of [
      ['https://crm.example/?email=zq7%40corp-sample.test', 'email'],
      ['<p>zq7&#64;corp-sample.test</p>', 'email'],
      ['Contact : zq7 (at) corp-sample.test', 'email'],
      ['zq7 at corp-sample.test', 'email'],
      ['Tel. 415&nbsp;555&nbsp;0199', 'phone'],
      ['https://social.example/in/paul-okafor', 'name'],
      [`De : =?UTF-8?B?${Buffer.from('Paul Okafor').toString('base64')}?=`, 'name'],
      ['PaulOkafor', 'name'],
    ] as const) {
      expect(await verified(text), text).toEqual({ as: [as], verdict: 'left' });
      // Rules someone wrote read none of them, and write what they wrote.
      expect(await verified(text, 'tpl-by-hand'), text).toEqual({ as: [], verdict: 'clean' });
    }
    for (const text of [
      'https://crm.example/?email=robin.hale%40example.invalid',
      'https://social.example/in/robin-hale',
      'arrive (at) noon, 3 @ 5 EUR',
    ]) {
      expect(await verified(text), text).toEqual({ as: [], verdict: 'clean' });
    }
  });

  it('lists to read again a number of someone that a text holds and no field of its record, after a masking of the recognized fields alone', async () => {
    const kept: BackupRecord[] = [{ ...KEPT[0]!, Description: 'x' }, KEPT[1]!];
    const verified = async (Description: string, id = AUTO_PERSONAL_TEMPLATE_ID) => {
      const rows = maskedRows();
      rows[ID_1]!.Description = Description;
      const org = orgOf(rows, { 'run-1-snapshot': kept });
      const redact = { objectApiName: 'Contact', fieldApiName: 'Description', method: 'redact' };
      const masking = {
        ...snapshotOf(kept, [...RULES, { ...redact, config: {} }]),
        template: { id, name: 'Any' },
      };
      const { objects, verdict, totals } = await verifyMasking(org, masking, OPTIONS);
      return { toReadAgain: objects[0]!.toReadAgain, verdict, again: totals.toReadAgain };
    };
    const again = [{ fieldApiName: 'Description', as: 'number', records: 1, ids: [ID_1] }];
    for (const text of [
      'His SSN is 219456789',
      'RIB 20041 01005 0500013M026 06',
      'Passport No: 12AB34567',
      'Mobile: 687654329',
    ]) {
      expect(await verified(text), text).toEqual({
        toReadAgain: again,
        verdict: 'clean',
        again: 1,
      });
      // Rules someone wrote replace what they did: nothing more is asked of them.
      expect((await verified(text, 'tpl-by-hand')).toReadAgain, text).toBeUndefined();
    }
    for (const text of [
      'His SSN is [SSN], call +33639981234',
      'Order 7004512345 of 2026-12-31 14:30, 1 234 567,89 EUR',
    ]) {
      expect((await verified(text)).toReadAgain, text).toBeUndefined();
    }
  });

  it('lists to read again a last name that may be the one written over another in the same text', async () => {
    const CASE_1 = '500000000000001AAA';
    // A sandbox masked before: Mrs Roy is now a Hale, and the Hale of before a Park.
    const kept: BackupRecord[] = [
      { ...KEPT[0]!, FirstName: 'Jeanne', LastName: 'Roy' },
      { ...KEPT[1]!, FirstName: 'Sam', LastName: 'Hale' },
    ];
    const rows = maskedRows();
    rows[CASE_1] = { Id: CASE_1, Subject: '' };
    rows[ID_1] = { ...rows[ID_1]!, LastName: 'Hale', Name: 'Avery Hale' };
    rows[ID_2] = { ...rows[ID_2]!, LastName: 'Park', Name: 'Robin Park' };
    const verified = async (before: string, now: string) => {
      rows[CASE_1]!.Subject = now;
      const org = orgOf(rows, {
        'run-1-snapshot': kept,
        cases: [{ Id: CASE_1, Subject: before }],
      });
      const describeOf = org.describe;
      org.describe = async (name) =>
        name === 'Case'
          ? {
              fields: [
                { name: 'Id', type: 'id' },
                { name: 'Subject', type: 'string' },
              ],
            }
          : describeOf(name);
      const { objects, verdict, totals } = await verifyMasking(
        org,
        {
          ...snapshotOf(kept, [
            ...RULES,
            { objectApiName: 'Case', fieldApiName: 'Subject', method: 'redact', config: {} },
          ]),
          parts: [
            { objectApiName: 'Contact', snapshotId: 'run-1-snapshot', records: 2 },
            { objectApiName: 'Case', snapshotId: 'cases', records: 1 },
          ],
        },
        OPTIONS,
      );
      const { elsewhere, toReadAgain } = objects.find((o) => o.objectApiName === 'Case')!;
      return { elsewhere, toReadAgain, verdict, again: totals.toReadAgain };
    };
    expect(await verified('Mme Roy et M. Hale', 'Mme Hale et M. Park')).toEqual({
      elsewhere: [],
      toReadAgain: [{ fieldApiName: 'Subject', as: 'words', records: 1, ids: [CASE_1] }],
      verdict: 'clean',
      again: 1,
    });
    // Nothing of the source's is gone: the masking left it.
    expect(await verified('Mme Hale appelle', 'Mme Hale appelle')).toMatchObject({
      elsewhere: [{ fieldApiName: 'Subject', as: 'name', records: 1, ids: [CASE_1] }],
      verdict: 'left',
    });
  });

  it('counts no name the second masking of a sandbox wrote, and still counts one it left', async () => {
    const CASE_1 = '500000000000001AAA';
    const CASE_2 = '500000000000002AAA';
    const CASE_3 = '500000000000003AAA';
    const ID_3 = '003000000000003AAA';
    // The names the first masking wrote, which the second kept before it wrote its own.
    const once = maskedRows();
    const kept: Record<string, BackupRecord[]> = {
      contacts: [
        { Id: ID_3, FirstName: 'Emery', LastName: 'Finch' },
        once[ID_1] as BackupRecord,
        once[ID_2] as BackupRecord,
      ],
      cases: [
        { Id: CASE_1, Subject: 'Robin Hale called back, Robin is late' },
        { Id: CASE_2, Subject: 'Seen with Robin Hale' },
        { Id: CASE_3, Subject: 'Avery Lane, and Robin Hale' },
      ],
    };
    const rows = maskedRows();
    // It gave the second contact the name of the first, and they manage the third.
    rows[ID_1] = { ...rows[ID_1]!, FirstName: 'Quinn', LastName: 'Sutton', Name: 'Quinn Sutton' };
    rows[ID_3] = {
      ...rows[ID_1],
      Id: ID_3,
      FirstName: 'Noel',
      LastName: 'Park',
      Name: 'Noel Park',
      ReportsToId: ID_2,
      Description: 'Reports to Avery Lane',
    };
    rows[ID_2] = { ...rows[ID_2]!, FirstName: 'Avery', LastName: 'Lane', Name: 'Avery Lane' };
    rows[CASE_1] = {
      Id: CASE_1,
      ContactId: ID_2,
      Subject: 'Avery Lane called back, Avery is late',
    };
    rows[CASE_2] = { Id: CASE_2, ContactId: null, Subject: 'Seen with Avery Lane' };
    rows[CASE_3] = { Id: CASE_3, ContactId: ID_2, Subject: 'Quinn Sutton, and Robin Hale' };
    const org = orgOf(rows, kept, {
      fields: [
        ...CONTACT_FIELDS,
        { name: 'ReportsToId', type: 'reference', referenceTo: ['Contact'] } as never,
      ],
    });
    const describe = org.describe;
    const CASE_FIELDS = [
      { name: 'Id', type: 'id' },
      { name: 'ContactId', type: 'reference', referenceTo: ['Contact'] },
      { name: 'Subject', type: 'string' },
    ];
    org.describe = async (name) => (name === 'Case' ? { fields: CASE_FIELDS } : describe(name));

    const verified = await verifyMasking(
      org,
      {
        ...snapshotOf(kept['contacts']!, [
          { objectApiName: 'Case', fieldApiName: 'Subject', method: 'redact', config: {} },
          ...RULES.slice(0, 2),
        ]),
        parts: [
          { objectApiName: 'Case', snapshotId: 'cases', records: 3 },
          { objectApiName: 'Contact', snapshotId: 'contacts', records: 3 },
        ],
      },
      OPTIONS,
    );

    expect(verified.objects.map((o) => [o.objectApiName, o.elsewhere])).toEqual([
      ['Case', [{ fieldApiName: 'Subject', as: 'name', records: 1, ids: [CASE_3] }]],
      ['Contact', []],
    ]);
    expect(verified.rules.map((rule) => rule.fieldApiName)).toEqual([
      'Subject',
      'FirstName',
      'LastName',
    ]);
    // What each contact is named now comes with the read of their own record.
    expect(org.soql).toHaveLength(2);
  });

  it('counts no name of the masking a record holds as its own pseudonym, nor in a field nobody writes', async () => {
    // A sandbox masked before: the first contact drew the name the second held.
    const contact = realDescribe('Contact');
    if (!contact) throw new Error('The catalogue holds no describe of Contact');
    const fields = Object.entries(contact.fields).map(([name, [type, ...flags]]) => ({
      name,
      type: type ?? '',
      createable: flags.includes('create'),
      updateable: flags.includes('update'),
    }));
    const rows = maskedRows();
    rows[ID_1] = { ...rows[ID_1]!, FirstName: 'Paul', LastName: 'Okafor', Name: 'Paul Okafor' };
    rows[ID_1]!.Title = 'Paul Okafor';
    const org = orgOf(rows, { 'run-1-snapshot': KEPT }, { fields });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.objects[0]!.elsewhere).toEqual([]);
    expect(verified.verdict).toBe('clean');
  });

  it('reads no field nobody writes for a name of the masking where the record’s own name cannot answer: its first and last name not read', async () => {
    // The org gives neither name field to the user who verifies: the name the
    // record holds now is not known, and only the guard on the fields someone
    // writes keeps the composed Name, which drew another record's name, out.
    const contact = realDescribe('Contact');
    if (!contact) throw new Error('The catalogue holds no describe of Contact');
    const fields = Object.entries(contact.fields)
      .filter(([name]) => name !== 'FirstName' && name !== 'LastName')
      .map(([name, [type, ...flags]]) => ({
        name,
        type: type ?? '',
        createable: flags.includes('create'),
        updateable: flags.includes('update'),
      }));
    const rows = maskedRows();
    rows[ID_1] = { ...rows[ID_1]!, Name: 'Paul Okafor' };
    const org = orgOf(rows, { 'run-1-snapshot': KEPT }, { fields });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(org.soql.join(' ')).not.toMatch(/\bFirstName\b|\bLastName\b/);
    expect(verified.objects[0]!.fieldsUnseen).toEqual(['FirstName', 'LastName']);
    expect(verified.objects[0]!.elsewhere).toEqual([]);
    expect(verified.verdict).toBe('incomplete');
  });

  it('looks for no address a masking wrote before, which is nobody’s', async () => {
    const kept = [{ ...KEPT[0]!, Email: 'old.fake@example.invalid' }];
    const rows = maskedRows();
    rows[ID_1]!.Description = 'Copied from old.fake@example.invalid';
    const org = orgOf(rows, { 'run-1-snapshot': kept });

    const verified = await verifyMasking(org, snapshotOf(kept), OPTIONS);

    expect(verified.objects[0]!.elsewhere).toEqual([]);
    expect(verified.verdict).toBe('clean');
  });

  it('counts a record the org no longer gives back as gone, never as verified', async () => {
    const kept = [...KEPT, { Id: ID_3, FirstName: 'Gone', LastName: 'Since', Email: null }];
    const org = orgOf(maskedRows(), { 'run-1-snapshot': kept });

    const verified = await verifyMasking(org, snapshotOf(kept), OPTIONS);

    expect(verified.totals).toMatchObject({ kept: 3, verified: 2, gone: 1 });
    expect(verified.verdict).toBe('incomplete');
  });

  it('stops at its bound of requests and counts the records it did not read', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, snapshotOf(KEPT), { ...OPTIONS, maxRequests: 1 });

    expect(verified.reads).toMatchObject({ requests: 1, maxRequests: 1, stoppedAtBound: true });
    expect(verified.totals).toMatchObject({ verified: 0, notRead: 2 });
    expect(verified.verdict).toBe('incomplete');
    expect(org.soql).toEqual([]);
  });

  it('says the requests the org was sent where they are counted, and holds its bound to them', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });
    const sent = (): number => 5 + org.soql.length;

    const whole = await verifyMasking(org, snapshotOf(KEPT), { ...OPTIONS, sent });
    expect(whole.reads).toMatchObject({ requests: sent(), stoppedAtBound: false });

    const again = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });
    const short = await verifyMasking(again, snapshotOf(KEPT), {
      ...OPTIONS,
      maxRequests: 5,
      sent: () => 5 + again.soql.length,
    });
    expect(again.soql).toEqual([]);
    expect(short.reads).toMatchObject({ requests: 5, maxRequests: 5, stoppedAtBound: true });
    expect(short.verdict).toBe('incomplete');
  });

  it('takes a read not sent for the bound its connection is held to for its own stop, never for a refusal of the org', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });
    const held = { ...org, query: () => Promise.reject(new RequestBoundError(12)) };

    const verified = await verifyMasking(held, snapshotOf(KEPT), OPTIONS);

    expect(verified.reads.stoppedAtBound).toBe(true);
    expect(verified.verdict).toBe('incomplete');
    expect(verified.totals).toMatchObject({ kept: 2, verified: 0 });
    expect(JSON.stringify(verified)).not.toContain('not sent');
  });

  it('keeps its verdict of the records masked when its bound left some tied to them unread, and says it stopped', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });
    const task = { objectApiName: 'Task', read: 0, holding: 0, fields: [], unread: 'MAX_REQUESTS' };

    const verified = await verifyMasking(org, snapshotOf(KEPT), {
      ...OPTIONS,
      readTied: async () => [task],
    });

    expect(verified.verdict).toBe('clean');
    expect(verified.tied).toEqual([task]);
    expect(verified.reads.stoppedAtBound).toBe(true);
  });

  it('is incomplete when the org did not answer a read of those tied to them', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });
    const task = { objectApiName: 'Task', read: 0, holding: 0, fields: [], unread: 'ECONNRESET' };
    const verdictWith = async (tied: MaskingTiedVerified): Promise<string> =>
      (await verifyMasking(org, snapshotOf(KEPT), { ...OPTIONS, readTied: async () => [tied] }))
        .verdict;

    expect(await verdictWith({ ...task, mayPass: true })).toBe('incomplete');
    // Refused by the org for good, they are said, and the verdict is of the records masked.
    expect(await verdictWith({ ...task, unread: 'INSUFFICIENT_ACCESS' })).toBe('clean');
  });

  it('counts the records of a read the org refused as not read, under its code alone', async () => {
    const refusal = Object.assign(
      new Error("INVALID_FIELD: No such column 'jeanne.martinez@corp-sample.test'"),
      { errorCode: 'INVALID_FIELD' },
    );
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT }, { refuse: refusal });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.objects[0]).toMatchObject({ notRead: 2, notReadCode: 'INVALID_FIELD' });
    expect(JSON.stringify(verified)).not.toContain('corp-sample');
  });

  it('names the fields the masking replaced of an object nothing could be read of', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });
    const refused: VerifyReads = {
      ...org,
      describe: () => Promise.reject(new Error('INSUFFICIENT_ACCESS: no')),
    };

    for (const [reads, options] of [
      [refused, OPTIONS],
      [org, { ...OPTIONS, maxRequests: 0 }],
    ] as const) {
      const verified = await verifyMasking(reads, snapshotOf(KEPT), options);

      expect(verified).toMatchObject({ verdict: 'incomplete', totals: { notRead: 2 } });
      expect(verified.rules.map((r) => `${r.fieldApiName}:${r.method}`)).toEqual([
        'FirstName:fake',
        'LastName:fake',
        'Email:fake',
        'Phone:mask',
      ]);
    }
  });

  it('counts per object the records the run left with no copy in its snapshot, and is never clean for them', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(
      org,
      {
        ...snapshotOf(KEPT),
        notInSnapshot: [
          { objectApiName: 'Contact', records: 1, ids: [ID_3] },
          // An object the snapshot holds nothing of is named all the same.
          { objectApiName: 'Lead', records: 4, ids: [] },
        ],
      },
      OPTIONS,
    );

    expect(verified.verdict).toBe('incomplete');
    expect(verified.totals).toMatchObject({ kept: 2, verified: 2, notRead: 0, notKept: 5 });
    expect(verified.objects.map((o) => [o.objectApiName, o.kept, o.notKept])).toEqual([
      ['Contact', 2, 1],
      ['Lead', 0, 4],
    ]);
    expect(JSON.stringify(verified)).not.toContain(ID_3);
  });

  it('is never clean for a snapshot whose run did not say every record it left, all it kept masked', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, { ...snapshotOf(KEPT), leftUnsaid: true }, OPTIONS);

    expect(verified).toMatchObject({
      verdict: 'incomplete',
      leftUnsaid: true,
      totals: { kept: 2, verified: 2, valuesLeft: 0, notRead: 0, notKept: 0 },
    });
    // The same one, once its run said it: clean.
    expect(await verifyMasking(org, snapshotOf(KEPT), OPTIONS)).toMatchObject({ verdict: 'clean' });
  });

  it('names a masked field the org no longer shows, and leaves it uncompared', async () => {
    const fields = CONTACT_FIELDS.filter((f) => f.name !== 'Phone');
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT }, { fields });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.objects[0]!.fieldsUnseen).toEqual(['Phone']);
    expect(verified.verdict).toBe('incomplete');
  });

  describe('of a masked field that is encrypted', () => {
    const fields = [...CONTACT_FIELDS, { name: 'Secret__c', type: 'encryptedstring' }];
    const kept = [{ ...KEPT[0]!, Secret__c: 'jeanne.other@corp-sample.test' }];
    const rules: MaskingRuleKept[] = [
      ...RULES,
      { objectApiName: 'Contact', fieldApiName: 'Secret__c', method: 'fake', config: {} },
    ];

    it('is not compared, and never clean, for a user who reads it masked: the mask is not the value kept', async () => {
      const rows = maskedRows();
      // The masking left it: the org answers the mask of the value kept.
      rows[ID_1]!.Secret__c = 'XXXXXtest';
      const org = orgOf(rows, { 'run-1-snapshot': kept }, { fields, viewsEncrypted: false });

      const verified = await verifyMasking(org, snapshotOf(kept, rules), OPTIONS);

      expect(verified.objects[0]!.fieldsUnseen).toEqual(['Secret__c']);
      expect(verified.objects[0]!.fields.map((f) => f.fieldApiName)).not.toContain('Secret__c');
      expect(verified.rules.map((r) => r.fieldApiName)).toContain('Secret__c');
      expect(verified.verdict).toBe('incomplete');
      // Still looked for in the other texts, which the user reads.
      rows[ID_1]!.Description = 'Also jeanne.other@corp-sample.test';
      const found = await verifyMasking(org, snapshotOf(kept, rules), OPTIONS);
      expect(found.verdict).toBe('left');
      expect(found.objects[0]!.elsewhere).toMatchObject([{ fieldApiName: 'Description' }]);
    });

    it('is compared as any other for a user who reads it in clear', async () => {
      const rows = maskedRows();
      rows[ID_1]!.Secret__c = 'jeanne.other@corp-sample.test';
      const org = orgOf(rows, { 'run-1-snapshot': kept }, { fields, viewsEncrypted: true });

      const verified = await verifyMasking(org, snapshotOf(kept, rules), OPTIONS);

      expect(verified.objects[0]!.fieldsUnseen).toBeUndefined();
      expect(verified.verdict).toBe('left');
      expect(verified.totals.valuesLeft).toBe(1);
    });

    it('is named where no rule names it and the org shows it masked: no value was looked for there, and it is never clean', async () => {
      const rows = maskedRows();
      rows[ID_1]!.Secret__c = 'XXXXXtest';
      const masked = orgOf(rows, { 'run-1-snapshot': KEPT }, { fields, viewsEncrypted: false });
      const verified = await verifyMasking(masked, snapshotOf(KEPT), OPTIONS);
      expect(verified.objects[0]!.textsNotRead).toEqual(['Secret__c']);
      expect(verified.objects[0]!.fieldsUnseen).toBeUndefined();
      expect(verified.verdict).toBe('incomplete');

      const clear = orgOf(rows, { 'run-1-snapshot': KEPT }, { fields, viewsEncrypted: true });
      const read = await verifyMasking(clear, snapshotOf(KEPT), OPTIONS);
      expect(read.objects[0]!.textsNotRead).toBeUndefined();
      expect(read.verdict).toBe('clean');
    });

    it('keeps a masking clean where no rule names it and no record holds a value in it, and names it once one does', async () => {
      const two = [...fields, { name: 'Known_As__c', type: 'encryptedstring' }];
      const rows = maskedRows();
      const verified = async () => {
        const org = orgOf(rows, { 'run-1-snapshot': KEPT }, { fields: two, viewsEncrypted: false });
        return verifyMasking(org, snapshotOf(KEPT), OPTIONS);
      };

      const empty = await verified();
      expect(empty.objects[0]).not.toHaveProperty('textsNotRead');
      expect(empty.verdict).toBe('clean');

      // A mask is answered for a value alone: one of the two records holds one.
      rows[ID_2]!.Secret__c = '*****';
      const filled = await verified();
      expect(filled.objects[0]!.textsNotRead).toEqual(['Secret__c']);
      expect(filled.verdict).toBe('incomplete');
    });
  });

  it('takes the masked fields from the kept columns of a snapshot that kept no rules', async () => {
    const rows = maskedRows();
    rows[ID_2]!.LastName = 'Okafor';
    const org = orgOf(rows, { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, snapshotOf(KEPT, []), OPTIONS);

    expect(verified.rules.map((r) => r.fieldApiName)).toEqual([
      'FirstName',
      'LastName',
      'Email',
      'Phone',
    ]);
    expect(verified.objects[0]!.fields.find((f) => f.fieldApiName === 'LastName')).toMatchObject({
      left: 1,
      leftIds: [ID_2],
    });
  });

  it('counts a value its rule writes as it was apart from a value left', async () => {
    const kept = [{ Id: ID_1, Title: 'N/A' }];
    const rows = { [ID_1]: { Id: ID_1, Title: 'N/A' } };
    const rules: MaskingRuleKept[] = [
      {
        objectApiName: 'Contact',
        fieldApiName: 'Title',
        method: 'constant',
        config: { constantValue: 'N/A' },
      },
    ];
    const org = orgOf(rows, { 'run-1-snapshot': kept });

    const verified = await verifyMasking(org, snapshotOf(kept, rules), OPTIONS);

    expect(verified.objects[0]!.fields[0]).toMatchObject({ left: 0, asItsRuleWrites: 1 });
    expect(verified.verdict).toBe('clean');
  });

  it('counts a name in another script that Preserve format left as it was as a value left', async () => {
    const kept = [{ Id: ID_1, LastName: 'Иванов' }];
    const rows = { [ID_1]: { Id: ID_1, LastName: 'Иванов' } };
    const rules: MaskingRuleKept[] = [
      { objectApiName: 'Contact', fieldApiName: 'LastName', method: 'preserve_format', config: {} },
    ];
    const org = orgOf(rows, { 'run-1-snapshot': kept });

    const verified = await verifyMasking(org, snapshotOf(kept, rules), OPTIONS);

    expect(verified.objects[0]!.fields[0]).toMatchObject({ left: 1, asItsRuleWrites: 0 });
    expect(verified.verdict).toBe('left');
  });

  it('reads whether a rule writes a value as it was from the caller when it is told how', async () => {
    // A writer whose method of the same name writes otherwise: its redaction
    // replaces the whole value, where a masking's redacts the text in place.
    const kept = [{ Id: ID_1, Title: 'Buyer', Description: 'Met at the fair.' }];
    const rows = { [ID_1]: { Id: ID_1, Title: 'Buyer', Description: 'Met at the fair.' } };
    const rules: MaskingRuleKept[] = [
      { objectApiName: 'Contact', fieldApiName: 'Title', method: 'redact' },
      { objectApiName: 'Contact', fieldApiName: 'Description' },
    ];
    const org = orgOf(rows, { 'run-1-snapshot': kept });

    const verified = await verifyMasking(org, snapshotOf(kept, rules), {
      ...OPTIONS,
      asItsRuleWrites: (rule) => rule.fieldApiName === 'Description',
    });

    expect(verified.objects[0]!.fields).toEqual([
      expect.objectContaining({ fieldApiName: 'Title', left: 1, asItsRuleWrites: 0 }),
      expect.objectContaining({ fieldApiName: 'Description', left: 0, asItsRuleWrites: 1 }),
    ]);
    expect(verified.verdict).toBe('left');
  });

  it('looks for a value its rule writes as it was in no text field, its own nor another', async () => {
    // A number of the range kept for fiction, which a Forge clone keeps as
    // its source holds it, in its field and in the description alike.
    const kept = [
      { Id: ID_1, Phone: '+33 6 39 98 92 05', Description: 'Desk: +33 6 39 98 92 05' },
      { Id: ID_2, Phone: '+33 1 23 45 67 89', Description: null },
    ];
    const rows = {
      [ID_1]: { Id: ID_1, Phone: '+33 6 39 98 92 05', Description: 'Desk: +33 6 39 98 92 05' },
      [ID_2]: { Id: ID_2, Phone: '+33 6 39 98 12 34', Description: 'Old line +33 1 23 45 67 89' },
    };
    const rules: MaskingRuleKept[] = [{ objectApiName: 'Contact', fieldApiName: 'Phone' }];
    const org = orgOf(rows, { 'run-1-snapshot': kept });

    const verified = await verifyMasking(org, snapshotOf(kept, rules), {
      ...OPTIONS,
      asItsRuleWrites: (_rule, value) => value === '+33 6 39 98 92 05',
    });

    expect(verified.objects[0]!.fields[0]).toMatchObject({
      fieldApiName: 'Phone',
      compared: 2,
      left: 0,
      asItsRuleWrites: 1,
    });
    // A real number the masking replaced is still looked for, and found.
    expect(verified.objects[0]!.elsewhere).toEqual([
      { fieldApiName: 'Description', as: 'phone', records: 1, ids: [ID_2] },
    ]);
  });
});

describe('verifyMasking — the field history', () => {
  it('counts the lines of field history still holding a masked value, for the records verified', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT }, { historyLines: 4 });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.history).toEqual([
      { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 4 },
    ]);
    expect(verified.totals.historyLeft).toBe(4);
    expect(verified.verdict).toBe('left');
    expect(org.soql.at(-1)).toBe(
      "SELECT COUNT() FROM ContactHistory WHERE Field IN ('FirstName', 'LastName', 'Email', " +
        `'Phone') AND ContactId IN ('${ID_1}', '${ID_2}')`,
    );
    // Counted among the requests the bound holds to.
    expect(verified.reads.requests).toBe(3);
  });

  it('says an object that keeps no field history is not tracked', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT }, { history: true });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.history).toEqual([{ objectApiName: 'Contact', notTracked: true }]);
    expect(verified.verdict).toBe('clean');
  });

  it('says the history not read past its bound, and the verification incomplete', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT }, { historyLines: 4 });

    const verified = await verifyMasking(org, snapshotOf(KEPT), { ...OPTIONS, maxRequests: 2 });

    expect(verified.history).toEqual([
      { objectApiName: 'Contact', historyObject: 'ContactHistory', unread: 'MAX_REQUESTS' },
    ]);
    expect(verified.verdict).toBe('incomplete');
  });

  it('counts the posts of the feed still holding a masked value, and calls none of it clean', async () => {
    const posts = [{ field: 'FirstName' }, { field: 'LastName', comments: 2 }, { field: 'Title' }];
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT }, { posts });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.history).toEqual([
      { objectApiName: 'Contact', notTracked: true },
      ...[
        {
          objectApiName: 'Contact',
          historyObject: 'ContactFeed',
          feed: true,
          left: 2,
          commented: 1,
        },
      ],
    ]);
    expect(verified.totals).toMatchObject({ historyLeft: 0, feedLeft: 2 });
    expect(verified.verdict).toBe('left');
    expect(org.soql.at(-1)).toContain(
      `FROM FeedItem WHERE Type = 'TrackedChange' AND ParentId IN ('${ID_1}', '${ID_2}')`,
    );
    expect(verified.reads.requests).toBe(3);
  });

  it('says a feed that holds no masked value clean, and one not read past its bound incomplete', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT }, { posts: [], historyLines: 0 });

    const clean = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);
    expect(clean.history?.[1]).toEqual({
      ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true, left: 0 },
    });
    expect(clean.totals.feedLeft).toBe(0);
    expect(clean.verdict).toBe('clean');

    const held = await verifyMasking(org, snapshotOf(KEPT), { ...OPTIONS, maxRequests: 3 });
    expect(held.history).toEqual([
      { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 0 },
      {
        objectApiName: 'Contact',
        historyObject: 'ContactFeed',
        feed: true,
        unread: 'MAX_REQUESTS',
      },
    ]);
    expect(held.verdict).toBe('incomplete');
  });

  it('names the object whose feed the org does not follow now, and holds the verdict to what it read', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT }, { historyLines: 0 });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);

    expect(verified.feedsNotFollowed).toEqual(['Contact']);
    expect(verified.verdict).toBe('clean');
    expect(verified.totals).not.toHaveProperty('feedLeft');
    const followed = orgOf(maskedRows(), { 'run-1-snapshot': KEPT }, { posts: [] });
    expect(await verifyMasking(followed, snapshotOf(KEPT), OPTIONS)).not.toHaveProperty(
      'feedsNotFollowed',
    );
  });

  it('reads no history when it is given no way to', async () => {
    const org = orgOf(maskedRows(), { 'run-1-snapshot': KEPT });

    const verified = await verifyMasking(org, snapshotOf(KEPT), OPTIONS);
    expect(verified.history).toBeNull();
    expect(verified).not.toHaveProperty('feedsNotFollowed');
  });
});

describe('asItsRuleWrites', () => {
  const rule = (method: string, config?: MaskingRuleKept['config']): MaskingRuleKept => ({
    objectApiName: 'Contact',
    fieldApiName: 'MailingPostalCode',
    method,
    ...(config ? { config } : {}),
  });

  it('says yes where the rule writes the value as it was', () => {
    expect(
      asItsRuleWrites(rule('truncate', { truncateLength: 3, truncateKeep: 'first' }), '75'),
    ).toBe(true);
    expect(asItsRuleWrites(rule('constant', { constantValue: 'x' }), 'x')).toBe(true);
    expect(asItsRuleWrites(rule('redact', {}), 'No personal data here.')).toBe(true);
    expect(asItsRuleWrites(rule('shuffle', {}), '--')).toBe(true);
    expect(asItsRuleWrites(rule('preserve_format', {}), 'x-0')).toBe(true);
  });

  it('says no where the rule changes the value, or its settings are no longer known', () => {
    expect(
      asItsRuleWrites(rule('truncate', { truncateLength: 3, truncateKeep: 'first' }), '75001'),
    ).toBe(false);
    expect(asItsRuleWrites(rule('mask', {}), '75001')).toBe(false);
    expect(asItsRuleWrites(rule('fake', {}), 'Jeanne')).toBe(false);
    expect(asItsRuleWrites(rule('constant'), 'x')).toBe(false);
    expect(asItsRuleWrites(rule('shuffle', {}), '1234')).toBe(false);
    // Redrawn since no order changes them: left as read by a version that only reordered.
    expect(asItsRuleWrites(rule('shuffle', {}), '1111')).toBe(false);
    expect(asItsRuleWrites(rule('shuffle', {}), '李')).toBe(false);
    expect(asItsRuleWrites(rule('preserve_format', {}), 'Иванов')).toBe(false);
  });
});

describe('maskingOfSnapshot', () => {
  it('keeps each field once with its method and settings, the salt of a hash never', () => {
    const kept = maskingOfSnapshot('run-1', { id: 'tpl-x', name: 'X' }, [
      { objectApiName: 'Contact', fieldApiName: 'Id', method: 'fake', config: {} },
      {
        objectApiName: 'Contact',
        fieldApiName: 'Email',
        method: 'hash',
        config: { hashAlgorithm: 'sha256', hashSalt: 'the-window-key' },
      },
      { objectApiName: 'Contact', fieldApiName: 'email', method: 'fake', config: {} },
    ]);

    expect(kept).toEqual({
      runId: 'run-1',
      templateId: 'tpl-x',
      templateName: 'X',
      rules: [
        {
          objectApiName: 'Contact',
          fieldApiName: 'Email',
          method: 'hash',
          config: { hashAlgorithm: 'sha256' },
        },
      ],
    });
    expect(JSON.stringify(kept)).not.toContain('the-window-key');
  });
});

/** Stores holding the metadata, sets and templates given. */
function storesOf(
  metas: Record<string, unknown>,
  sets: Record<string, BackupSet> = {},
): KeptStores {
  return {
    meta: (id) => metas[id],
    set: (id) => sets[id],
    template: (id) =>
      id === 'tpl-gdpr-standard'
        ? {
            id,
            name: 'GDPR Standard',
            rules: [
              { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
              {
                fieldPattern: 'Contact.Phone',
                ruleType: 'mask',
                description: '',
                config: { maskKeepLast: 4 },
              },
            ],
          }
        : undefined,
  };
}

/** A set of slices of a masking run: one slice masked, one restored, one never taken. */
function maskingSet(kind: BackupSet['kind'] = 'masking'): BackupSet {
  const slice = (
    index: number,
    state: BackupSet['objects'][number]['slices'][number]['state'],
  ) => ({
    index,
    rows: state === 'pending' ? 0 : 100,
    snapshotId: `set-1-s000${index}`,
    state,
    masked: 0,
    refused: 0,
    deletedSince: 0,
    nothingToMask: 0,
    sizeUsed: 100,
  });
  return {
    setId: 'set-1',
    kind,
    orgId: 'UAT',
    templateId: 'tpl-gdpr-standard',
    size: 100,
    state: 'done',
    startedAt: '2026-12-01T09:00:00.000Z',
    lastActivityAt: '2026-12-01T10:00:00.000Z',
    requestsSpent: 10,
    objects: [
      {
        objectApiName: 'Contact',
        select: 'Id, Email, Phone',
        done: true,
        tailLeft: 3,
        slices: [slice(1, 'masked'), slice(2, 'restored'), slice(3, 'pending')],
      },
      {
        objectApiName: 'Account',
        select: 'Id, PersonEmail, IsPersonAccount',
        done: true,
        slices: [slice(4, 'masked')],
      },
    ],
  };
}

describe('the first name alone of the contact of a case, left in what is on the case', () => {
  const ROBERT = '003000000000004AAA';
  const NADIA = '003000000000005AAA';
  const HIS = '500000000000004AAA';
  const HERS = '500000000000005AAA';
  const lookup = (name: string, to: string) => ({ name, type: 'reference', referenceTo: [to] });
  const described: Record<string, Array<{ name: string; type: string }>> = {
    Contact: CONTACT_FIELDS,
    Case: [
      { name: 'Id', type: 'id' },
      lookup('ContactId', 'Contact'),
      { name: 'Subject', type: 'string' },
    ],
    CaseComment: [
      { name: 'Id', type: 'id' },
      lookup('ParentId', 'Case'),
      { name: 'CommentBody', type: 'textarea' },
    ],
    EmailMessage: [
      { name: 'Id', type: 'id' },
      lookup('ParentId', 'Case'),
      { name: 'TextBody', type: 'textarea' },
    ],
  };
  const redact = (objectApiName: string, fieldApiName: string): MaskingRuleKept => ({
    objectApiName,
    fieldApiName,
    method: 'redact',
    config: {},
  });

  /** An org where Robert Kesselring and Nadia Okafor were masked, `text` in what is on the case of each. */
  const orgHolding = (text: string) => {
    const contact = (Id: string, FirstName: string, LastName: string) => ({
      Id,
      FirstName,
      LastName,
      Name: `${FirstName} ${LastName}`,
    });
    const rows: Record<string, Array<Record<string, unknown>>> = {
      Contact: [contact(ROBERT, 'Avery', 'Lane'), contact(NADIA, 'Robin', 'Hale')],
      Case: [
        { Id: HIS, ContactId: ROBERT, Subject: 'Livraison' },
        { Id: HERS, ContactId: NADIA, Subject: 'Livraison' },
      ],
      CaseComment: [
        { Id: '00a000000000004AAA', ParentId: HIS, CommentBody: text },
        { Id: '00a000000000005AAA', ParentId: HERS, CommentBody: text },
      ],
      EmailMessage: [
        { Id: '02s000000000004AAA', ParentId: HIS, TextBody: text },
        { Id: '02s000000000005AAA', ParentId: HERS, TextBody: text },
      ],
    };
    const kept: Record<string, BackupRecord[]> = {
      contacts: [
        { Id: ROBERT, FirstName: 'Robert', LastName: 'Kesselring' },
        { Id: NADIA, FirstName: 'Nadia', LastName: 'Okafor' },
      ],
      cases: [HIS, HERS].map((Id) => ({ Id, Subject: 'Livraison' })),
      comments: rows.CaseComment!.map(({ Id }) => ({ Id: String(Id), CommentBody: text })),
    };
    const query: VerifyReads['query'] = async (statement) => {
      const [, columns, object, field, list] =
        /^SELECT (.+?) FROM (\w+) WHERE (\w+) IN \(([^)]*)\)/.exec(statement) ?? [];
      const found = (rows[object!] ?? []).filter((row) =>
        list!.includes(`'${String(row[field!])}'`),
      );
      const records = found.map((row) =>
        Object.fromEntries(columns!.split(', ').map((name) => [name, row[name] ?? null])),
      );
      return { totalSize: records.length, records };
    };
    return {
      ...orgOf({}, kept),
      query,
      describe: async (name: string) => {
        if (!described[name]) throw Object.assign(new Error('absent'), { errorCode: 'NOT_FOUND' });
        return { name, fields: described[name] };
      },
    };
  };
  const NAMES = RULES.slice(0, 2);
  const everything = { id: AUTO_PERSONAL_TEMPLATE_ID, name: 'Any' };
  const CONTACTS = { objectApiName: 'Contact', snapshotId: 'contacts', records: 2 };
  const CASES = { objectApiName: 'Case', snapshotId: 'cases', records: 2 };
  const COMMENTS = { objectApiName: 'CaseComment', snapshotId: 'comments', records: 2 };

  it.each([
    ['masked with it', [CONTACTS, CASES, COMMENTS]],
    ['masked with it, after its comments', [CONTACTS, COMMENTS, CASES]],
    ['not masked', [CONTACTS, COMMENTS]],
  ])('is left in a comment, the case %s', async (_, parts) => {
    const verified = async (text: string) => {
      const { objects, verdict } = await verifyMasking(
        orgHolding(text),
        {
          ...snapshotOf(
            [],
            [...NAMES, redact('Case', 'Subject'), redact('CaseComment', 'CommentBody')],
          ),
          template: everything,
          parts,
        },
        OPTIONS,
      );
      const comments = objects.find(({ objectApiName }) => objectApiName === 'CaseComment')!;
      return { left: comments.elsewhere.flatMap(({ ids }) => ids), verdict };
    };

    // On the case of Nadia, Robert may be anyone.
    expect(await verified('Robert injoignable')).toEqual({
      left: ['00a000000000004AAA'],
      verdict: 'left',
    });
    expect(await verified('Injoignable ce matin')).toEqual({ left: [], verdict: 'clean' });
  });

  it('is found in an email on it, neither of them masked', async () => {
    const held = async (text: string) => {
      const { tied, verdict } = await verifyMasking(
        orgHolding(text),
        { ...snapshotOf([], NAMES), template: everything, parts: [CONTACTS] },
        { ...OPTIONS, readTied },
      );
      const emails = tied?.find(({ objectApiName }) => objectApiName === 'EmailMessage');
      return { read: emails?.read, fields: emails?.fields, verdict };
    };

    // What the records tied to those masked hold changes no verdict.
    expect(await held('Robert injoignable')).toEqual({
      read: 2,
      fields: [{ fieldApiName: 'TextBody', as: 'name', records: 1, ids: ['02s000000000004AAA'] }],
      verdict: 'clean',
    });
    expect(await held('Injoignable ce matin')).toEqual({ read: 2, fields: [], verdict: 'clean' });
  });
});

describe('maskingToVerifyOf', () => {
  it('reads a masking run’s snapshot with the rules it kept', () => {
    const asked = maskingToVerifyOf(
      storesOf({
        'run-1-snapshot': {
          orgId: 'UAT',
          timestamp: '2026-12-01T10:00:00.000Z',
          objects: [{ objectApiName: 'Contact', recordCount: 2 }],
          masking: maskingOfSnapshot('run-1', { id: 'tpl-gdpr-standard', name: 'GDPR Standard' }, [
            { objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake', config: {} },
          ]),
        },
      }),
      { orgId: 'UAT', backupId: 'run-1-snapshot' },
    );

    expect(asked).toEqual({
      toVerify: {
        from: 'snapshot',
        backupId: 'run-1-snapshot',
        template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
        rules: [{ objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake', config: {} }],
        keptAt: '2026-12-01T10:00:00.000Z',
        runId: 'run-1',
        parts: [{ objectApiName: 'Contact', snapshotId: 'run-1-snapshot', records: 2 }],
      },
    });
  });

  it('takes from a masking run’s snapshot the records the run left for want of a copy', () => {
    const notInSnapshot = [{ objectApiName: 'Contact', records: 1, ids: [ID_3] }];
    const asked = maskingToVerifyOf(
      storesOf({
        'run-1-snapshot': {
          orgId: 'UAT',
          objects: [{ objectApiName: 'Contact', recordCount: 2 }],
          masking: {
            ...maskingOfSnapshot('run-1', { id: 't', name: 'T' }, []),
            notInSnapshot,
            leftUnsaid: true,
          },
        },
      }),
      { orgId: 'UAT', backupId: 'run-1-snapshot' },
    );

    expect(asked).toMatchObject({ toVerify: { notInSnapshot, leftUnsaid: true } });
  });

  it('takes a snapshot taken before it kept its rules for a masking’s, by its id', () => {
    const asked = maskingToVerifyOf(storesOf({ 'run-0-snapshot': { orgId: 'UAT', objects: [] } }), {
      orgId: 'UAT',
      backupId: 'run-0-snapshot',
    });

    expect(asked).toMatchObject({ toVerify: { rules: [], runId: 'run-0' } });
  });

  it('refuses a backup no masking kept, and says how to keep one next time', () => {
    const asked = maskingToVerifyOf(storesOf({ 'backup-7': { orgId: 'UAT', objects: [] } }), {
      orgId: 'UAT',
      backupId: 'backup-7',
    });

    expect(asked).toMatchObject({ refused: { code: MASKING_NOT_VERIFIABLE } });
    const said = 'refused' in asked ? asked.refused.message : '';
    expect(said).toContain('on the page, leave Keep the values first ticked');
    // Printed by the command line too, whose masking has no box to tick.
    expect(said).toContain('A masking typed on a command line always keeps them');
  });

  it('refuses a Sync run’s backup, even named like a snapshot', () => {
    const asked = maskingToVerifyOf(
      storesOf({ 'x-snapshot': { orgId: 'UAT', origin: 'sync', objects: [] } }),
      { orgId: 'UAT', backupId: 'x-snapshot' },
    );

    expect(asked).toMatchObject({ refused: { code: MASKING_NOT_VERIFIABLE } });
  });

  it('refuses a backup of another org, and one this machine does not hold', () => {
    const stores = storesOf({ 'run-1-snapshot': { orgId: 'OTHER', objects: [] } });

    expect(maskingToVerifyOf(stores, { orgId: 'UAT', backupId: 'run-1-snapshot' })).toMatchObject({
      refused: { code: BACKUP_NOT_FOUND },
    });
    expect(maskingToVerifyOf(stores, { orgId: 'UAT', backupId: 'nothing' })).toMatchObject({
      refused: { code: BACKUP_NOT_FOUND },
    });
  });

  it('reads a set of slices: its slices kept, those restored and never taken counted apart', () => {
    const asked = maskingToVerifyOf(storesOf({}, { 'set-1': maskingSet() }), {
      orgId: 'UAT',
      backupId: 'set-1',
    });

    if (!('toVerify' in asked)) throw new Error('refused');
    expect(asked.toVerify.parts).toEqual([
      { objectApiName: 'Contact', snapshotId: 'set-1-s0001', records: 100 },
      { objectApiName: 'Account', snapshotId: 'set-1-s0004', records: 100 },
    ]);
    expect(asked.toVerify.slices).toEqual({ restored: 1, notTaken: 1, notKept: 3 });
    // Each field with its method, a person account's field as its contact's.
    expect(asked.toVerify.rules.map((r) => [r.objectApiName, r.fieldApiName, r.method])).toEqual([
      ['Contact', 'Email', 'fake'],
      ['Contact', 'Phone', 'mask'],
      ['Account', 'PersonEmail', 'fake'],
    ]);
  });

  it('names per object what a set stopped before its end did not reach, an object no slice began among them', () => {
    const set = maskingSet();
    const [contact, account] = set.objects;
    // Two slices of 100 taken, of the 1,250 the run had counted.
    Object.assign(contact!, { done: false, tailLeft: undefined, counted: 1250 });
    set.objects.push({ objectApiName: 'Lead', done: false, counted: 40, slices: [] });
    const slicesOfSet = (kept: BackupSet) => {
      const asked = maskingToVerifyOf(storesOf({}, { 'set-1': kept }), {
        orgId: 'UAT',
        backupId: 'set-1',
      });
      if (!('toVerify' in asked)) throw new Error('refused');
      return asked.toVerify.slices;
    };

    for (const state of ['open', 'abandoned'] as const) {
      expect(slicesOfSet({ ...set, state })).toMatchObject({
        notReached: [
          { objectApiName: 'Contact', records: 1050 },
          { objectApiName: 'Lead', records: 40 },
        ],
        // Read to its end, with no count of what came meanwhile.
        lateNotCounted: ['Account'],
      });
    }
    // Its count kept, what it left is counted as such, and not twice.
    account!.lateCounted = true;
    Object.assign(contact!, { tailLeft: 3 });
    const counted = slicesOfSet({ ...set, state: 'open' });
    expect(counted).toMatchObject({ notKept: 3, notReached: [{ objectApiName: 'Lead' }] });
    expect(counted).not.toHaveProperty('lateNotCounted');
  });

  it('names the methods a set kept over those of its template as it is now, and never a salt', () => {
    const set = maskingSet();
    keepMaskedOfSet(set.objects[0]!, 'Id, Email, Phone', [
      {
        objectApiName: 'Contact',
        fieldApiName: 'Email',
        method: 'hash',
        config: { hashSalt: 'aaaa' },
      },
      { objectApiName: 'Contact', fieldApiName: 'Phone', method: 'nullify', config: {} },
    ]);
    const asked = maskingToVerifyOf(storesOf({}, { 'set-1': set }), {
      orgId: 'UAT',
      backupId: 'set-1',
    });

    if (!('toVerify' in asked)) throw new Error('refused');
    expect(asked.toVerify.rules.map((r) => [r.objectApiName, r.fieldApiName, r.method])).toEqual([
      ['Contact', 'Email', 'hash'],
      ['Contact', 'Phone', 'nullify'],
      ['Account', 'PersonEmail', 'fake'],
    ]);
    expect(JSON.stringify(set)).not.toContain('aaaa');
  });

  it('refuses a backup taken in slices, which masked nothing', () => {
    expect(
      maskingToVerifyOf(storesOf({}, { 'set-1': maskingSet('backup') }), {
        orgId: 'UAT',
        backupId: 'set-1',
      }),
    ).toMatchObject({ refused: { code: MASKING_NOT_VERIFIABLE } });
  });
});

describe('maskingListedOf', () => {
  it('lists a masking run’s snapshot with its template, and nothing of another backup', () => {
    expect(
      maskingListedOf('run-1-snapshot', {
        masking: { runId: 'run-1', templateId: 't', templateName: 'T', rules: [] },
      }),
    ).toEqual({ masking: { templateId: 't', templateName: 'T' } });
    expect(maskingListedOf('run-0-snapshot', {})).toEqual({ masking: {} });
    expect(maskingListedOf('backup-7', {})).toEqual({});
    expect(maskingListedOf('x-snapshot', { origin: 'checkpoint' })).toEqual({});
  });
});

describe('auditOutcomeOf', () => {
  it('records a clean verification as a success, one with values left as a failure', () => {
    expect(auditOutcomeOf('clean')).toBe('success');
    expect(auditOutcomeOf('incomplete')).toBe('partial');
    expect(auditOutcomeOf('left')).toBe('failure');
  });
});

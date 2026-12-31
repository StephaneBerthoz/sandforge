import { describe, expect, it } from 'vitest';
import { DeterministicPseudonymizer } from './DeterministicPseudonymizer.js';
import { FrozenDatasetAnonymizer } from './FrozenDatasetAnonymizer.js';
import { NonReidentificationControl } from './NonReidentificationControl.js';
import { draftRules } from './rulesDraft.js';
import { parsePseudonymRules, type RuleSchemaField } from './rulesFile.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import {
  IDENTITY_NUMBERS,
  LOOK_ALIKES,
  PERSONAL_NUMBERS,
  PHONE_NUMBERS,
  isFictional,
  rowOf,
} from '../../test/numberFields.js';
import { to18 } from '../../core/common/salesforceId.js';
import type { ExtractedDataset } from './types.js';

const ACCOUNT_ID = to18('001A000000aaaaA');
const CONTACT_ID = to18('003A000000ccccC');
const OWNER_ID = to18('005A000000eeeeE');
const RT_BUSINESS = to18('012A000000bbbbB'); // RecordType keyprefix 012 — different pod
const RT_INDIVIDUAL = to18('012A000000iiiiI');
const PLATE_IN_TEXT = to18('a00A000000ttttT'); // ID pasted into a free-text field

const pseudonymizer = new DeterministicPseudonymizer('anonymizer-test-salt');

const rules = parsePseudonymRules({
  rulesVersion: '1.0.0',
  rules: {
    'Account.Name': { generator: 'companyName' },
    'Account.Industry': { generator: 'keep', approved: true },
    'Contact.LastName': { generator: 'lastName' },
    'Contact.Email': { generator: 'email' },
  },
});

function makeExtracted(): ExtractedDataset {
  return {
    asOf: '2026-08-01T00:00:00Z',
    unboundedObjects: [],
    fileFields: {},
    recordTypeMap: [
      { id: RT_BUSINESS, sobjectType: 'Account', developerName: 'Business', name: 'Professionnel' },
      {
        id: RT_INDIVIDUAL,
        sobjectType: 'Account',
        developerName: 'Individual',
        name: 'Particulier',
      },
    ],
    objects: [
      {
        objectApiName: 'Account',
        records: [
          {
            referenceId: 'Account-000001',
            sourceId: ACCOUNT_ID,
            fields: {
              Id: ACCOUNT_ID,
              Name: 'Acme Assistance',
              Industry: 'Insurance',
              RecordTypeId: RT_BUSINESS,
              OwnerId: OWNER_ID,
              PersonContactId: CONTACT_ID,
              NotesInternes__c: `client relancé, dossier ${PLATE_IN_TEXT} en cours`,
            },
          },
        ],
      },
      {
        objectApiName: 'Contact',
        records: [
          {
            referenceId: 'Contact-000001',
            sourceId: CONTACT_ID,
            fields: {
              Id: CONTACT_ID,
              LastName: 'Dupont',
              Email: 'jean.dupont@example.com',
              AccountId: ACCOUNT_ID,
            },
          },
        ],
      },
    ],
  };
}

describe('FrozenDatasetAnonymizer', () => {
  const anonymizer = new FrozenDatasetAnonymizer();

  it('drops the source Id field — referenceId is the identity', () => {
    const frozen = anonymizer.anonymize({
      extracted: makeExtracted(),
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const account = frozen.objects[0].records[0];
    expect(account.referenceId).toBe('Account-000001');
    expect(account.fields.Id).toBeUndefined();
    expect(JSON.stringify(frozen)).not.toContain(ACCOUNT_ID);
  });

  it('applies rules per Object.Field and clears fields without rule by default', () => {
    const frozen = anonymizer.anonymize({
      extracted: makeExtracted(),
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const account = frozen.objects[0].records[0];
    expect(account.fields.Name).toBe(pseudonymizer.pseudonymize('companyName', 'Acme Assistance'));
    expect(account.fields.Industry).toBe('Insurance'); // approved keep
    const contact = frozen.objects[1].records[0];
    expect(contact.fields.LastName).toBe(pseudonymizer.pseudonymize('lastName', 'Dupont'));
    expect(contact.fields.Email).toMatch(/@example\.invalid$/);
  });

  it("keeps a feed item's type with no rule naming it, and the control lets it through", () => {
    // The platform's word for what the item is: without it a load cannot
    // tell a tracked change from a post.
    const extracted: ExtractedDataset = {
      ...makeExtracted(),
      objects: [
        {
          objectApiName: 'FeedItem',
          records: [
            {
              referenceId: 'FeedItem-000001',
              sourceId: to18('0D5A000000ffffF'),
              fields: { Id: to18('0D5A000000ffffF'), Type: 'TextPost', Body: 'Call Mr Dupont' },
            },
          ],
        },
      ],
    };

    const frozen = anonymizer.anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.objects[0].records[0].fields).toEqual({ Type: 'TextPost', Body: '' });
    expect(new NonReidentificationControl().run(extracted, frozen, rules).passed).toBe(true);
  });

  it('rewrites in-scope lookups to referenceIds', () => {
    const frozen = anonymizer.anonymize({
      extracted: makeExtracted(),
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const contact = frozen.objects[1].records[0];
    expect(contact.fields.AccountId).toBe('Account-000001');
  });

  it('replaces RecordTypeId by the RecordType Name and exposes name/developerName refs', () => {
    const frozen = anonymizer.anonymize({
      extracted: makeExtracted(),
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const account = frozen.objects[0].records[0];
    expect(account.fields.RecordTypeId).toBe('Professionnel');
    expect(frozen.recordTypes.Account).toEqual([
      { name: 'Professionnel', developerName: 'Business' },
      { name: 'Particulier', developerName: 'Individual' },
    ]);
  });

  it('keeps in the refs the namespace rt-map gives each record type, the org’s own as null', () => {
    const extracted = makeExtracted();
    extracted.recordTypeMap = extracted.recordTypeMap.map((entry) => ({
      ...entry,
      namespacePrefix: entry.developerName === 'Business' ? 'ns' : null,
    }));

    const frozen = anonymizer.anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.recordTypes.Account).toEqual([
      { name: 'Professionnel', developerName: 'Business', namespacePrefix: 'ns' },
      { name: 'Particulier', developerName: 'Individual', namespacePrefix: null },
    ]);
  });

  it('keeps each record’s record type by its name, where two of the object share a label', () => {
    // The label alone was all a record kept: a package's record type and the
    // org's own under one label left the load nothing to tell them apart by,
    // and it was refused.
    const extracted = makeExtracted();
    extracted.recordTypeMap = [
      {
        id: RT_BUSINESS,
        sobjectType: 'Account',
        developerName: 'Retail',
        name: 'Retail',
        namespacePrefix: 'ns',
      },
      {
        id: RT_INDIVIDUAL,
        sobjectType: 'Account',
        developerName: 'Retail',
        name: 'Retail',
        namespacePrefix: null,
      },
    ];
    const [first] = extracted.objects[0].records;
    extracted.objects[0].records.push({
      referenceId: 'Account-000002',
      sourceId: to18('001A000000bbbbB'),
      fields: { ...first.fields, Id: to18('001A000000bbbbB'), RecordTypeId: RT_INDIVIDUAL },
    });
    extracted.objects[0].records.push({
      referenceId: 'Account-000003',
      sourceId: to18('001A000000dddDD'),
      fields: { ...first.fields, Id: to18('001A000000dddDD'), RecordTypeId: null },
    });

    const frozen = anonymizer.anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    const accounts = frozen.objects[0].records;
    expect(accounts.map((r) => [r.fields.RecordTypeId, r.recordTypeDeveloperName])).toEqual([
      ['Retail', 'ns__Retail'],
      ['Retail', 'Retail'],
      // On Master in the source: no record type to name.
      [null, undefined],
    ]);
    expect(accounts[2]).not.toHaveProperty('recordTypeDeveloperName');
    // Nothing of it reads as a value the control would refuse.
    expect(new NonReidentificationControl().run(extracted, frozen, rules).passed).toBe(true);
  });

  it('keeps which email each post of a case tells of, and neither its date nor its id', () => {
    const extracted = makeExtracted();
    const caseId = to18('500A000000kkkkK');
    const row = (objectApiName: string, n: number, prefix: string, more: object) => {
      const sourceId = to18(`${prefix}A0000000000${n}`);
      return {
        referenceId: `${objectApiName}-00000${n}`,
        sourceId,
        fields: { Id: sourceId, ParentId: caseId, ...more },
      };
    };
    extracted.objects.push(
      {
        objectApiName: 'Case',
        records: [{ referenceId: 'Case-000001', sourceId: caseId, fields: { Id: caseId } }],
      },
      {
        objectApiName: 'EmailMessage',
        records: [
          row('EmailMessage', 1, '02s', { CreatedDate: '2026-05-04T10:00:00.000+0000' }),
          row('EmailMessage', 2, '02s', { CreatedDate: '2026-05-04T08:00:00.000+0000' }),
        ],
      },
      {
        objectApiName: 'FeedItem',
        records: [
          row('FeedItem', 1, '0D5', {
            Type: 'EmailMessageEvent',
            CreatedDate: '2026-05-04T08:00:01.000+0000',
          }),
          row('FeedItem', 2, '0D5', {
            Type: 'EmailMessageEvent',
            CreatedDate: '2026-05-05T08:00:00.000+0000',
          }),
          row('FeedItem', 3, '0D5', { Type: 'TextPost', Body: 'Called her back' }),
        ],
      },
    );

    const frozen = anonymizer.anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    const posts = frozen.objects.find((o) => o.objectApiName === 'FeedItem')?.records ?? [];
    // The second one's email is not in the extraction: said, and not left out.
    expect(posts.map(({ tellsOf }) => tellsOf)).toEqual(['EmailMessage-000002', null, undefined]);
    expect(posts[0].fields).toMatchObject({ ParentId: 'Case-000001', CreatedDate: '' });
    expect(new NonReidentificationControl().run(extracted, frozen, rules).passed).toBe(true);
  });

  it('dead-ID sweep empties out-of-scope lookups (18-char checksum discriminant)', () => {
    const frozen = anonymizer.anonymize({
      extracted: makeExtracted(),
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const account = frozen.objects[0].records[0];
    // OwnerId has no rule → clear would already empty it; prove the SWEEP
    // works independently with a keep-approved field carrying an ID below.
    expect(account.fields.OwnerId).toBe('');
  });

  it('keeps the task an email names when the dataset holds it, and none of the source otherwise', () => {
    // Loaded with the task of the source, a target would take the email, and
    // nobody could delete it afterwards.
    const EMAIL_ID = to18('02sA000000mmmmM');
    const TASK_ID = to18('00TA000000kkkkK');
    const firstOf = (objectApiName: string): string => `${objectApiName}-000001`;
    const extracted = (withTask: boolean): ExtractedDataset => ({
      ...makeExtracted(),
      objects: [
        {
          objectApiName: 'EmailMessage',
          records: [
            {
              referenceId: firstOf('EmailMessage'),
              sourceId: EMAIL_ID,
              fields: { Id: EMAIL_ID, ActivityId: TASK_ID },
            },
          ],
        },
        ...(withTask
          ? [
              {
                objectApiName: 'Task',
                records: [
                  { referenceId: firstOf('Task'), sourceId: TASK_ID, fields: { Id: TASK_ID } },
                ],
              },
            ]
          : []),
      ],
    });
    const taskNamed = (withTask: boolean): unknown =>
      anonymizer.anonymize({
        extracted: extracted(withTask),
        rules,
        pseudonymizer,
        datasetVersion: '1.0.0',
      }).objects[0].records[0].fields['ActivityId'];

    expect(taskNamed(true)).toBe(firstOf('Task'));
    expect(taskNamed(false)).toBe('');
  });

  it('dead-ID sweep empties checksum-valid IDs even under an approved keep rule', () => {
    const keepRules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: { 'Account.ExternalRef__c': { generator: 'keep', approved: true } },
    });
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields.ExternalRef__c = PLATE_IN_TEXT;
    const frozen = anonymizer.anonymize({
      extracted,
      rules: keepRules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    expect(frozen.objects[0].records[0].fields.ExternalRef__c).toBe('');
  });

  it('dead-ID sweep catches RecordType IDs (different pod) left in free text, preserves non-IDs', () => {
    const freeTextRules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: { 'Account.NotesInternes__c': { generator: 'keep', approved: true } },
    });
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields.NotesInternes__c = RT_INDIVIDUAL;
    const frozen = anonymizer.anonymize({
      extracted,
      rules: freeTextRules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const account = frozen.objects[0].records[0];
    // A RecordType ID (pod 012) pasted in free text: swept like any ID.
    expect(account.fields.NotesInternes__c).toBe('');
  });

  it('preserves non-ID strings untouched by the sweep', () => {
    const freeTextRules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: { 'Account.NotesInternes__c': { generator: 'keep', approved: true } },
    });
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields.NotesInternes__c = 'client premium depuis 2019';
    const frozen = anonymizer.anonymize({
      extracted,
      rules: freeTextRules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    expect(frozen.objects[0].records[0].fields.NotesInternes__c).toBe('client premium depuis 2019');
  });

  it('emits the PersonContact sidecar as referenceId → referenceId', () => {
    const frozen = anonymizer.anonymize({
      extracted: makeExtracted(),
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    expect(frozen.personContactSidecar).toEqual([
      { accountReferenceId: 'Account-000001', contactReferenceId: 'Contact-000001' },
    ]);
    // No source ID anywhere in the sidecar.
    expect(JSON.stringify(frozen.personContactSidecar)).not.toContain(CONTACT_ID);
  });

  it('keeps nulls null and absences absent', () => {
    const extracted = makeExtracted();
    extracted.objects[1].records[0].fields.MobilePhone = null;
    const frozen = anonymizer.anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const contact = frozen.objects[1].records[0];
    expect(contact.fields.MobilePhone).toBeNull();
    expect('NeverPresent__c' in contact.fields).toBe(false);
  });

  it('cross-object join: the same value under the same generator yields the same pseudonym', () => {
    const joinRules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Account.Name': { generator: 'lastName' },
        'Contact.LastName': { generator: 'lastName' },
      },
    });
    const extracted = makeExtracted();
    extracted.objects[0].records[0].fields.Name = 'Dupont';
    const frozen = anonymizer.anonymize({
      extracted,
      rules: joinRules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    expect(frozen.objects[0].records[0].fields.Name).toBe(
      frozen.objects[1].records[0].fields.LastName,
    );
    expect(frozen.objects[0].records[0].fields.Name).not.toBe('Dupont');
  });
});

describe('FrozenDatasetAnonymizer — records the platform owns, and files', () => {
  const anonymizer = new FrozenDatasetAnonymizer();
  const QUOTE_ID = to18('0Q0A000000qqqqQ');
  const DOCUMENT_ID = to18('0QDA00000dddddD');
  const STANDARD_BOOK = to18('01sA00000000STD');

  function withQuoteDocument(): ExtractedDataset {
    const extracted = makeExtracted();
    extracted.fileFields = { QuoteDocument: ['Document'] };
    extracted.objects.push(
      {
        objectApiName: 'Quote',
        records: [{ referenceId: 'Quote-000001', sourceId: QUOTE_ID, fields: { Id: QUOTE_ID } }],
      },
      {
        objectApiName: 'QuoteDocument',
        records: [
          {
            referenceId: 'QuoteDocument-000001',
            sourceId: DOCUMENT_ID,
            fields: { Id: DOCUMENT_ID, QuoteId: QUOTE_ID, Document: 'JVBERi0xLjQK' },
          },
        ],
      },
    );
    // Something pointing at the document, to see where the link goes.
    extracted.objects[1].records[0].fields.LastDocument__c = DOCUMENT_ID;
    return extracted;
  }

  it('names the standard price book by its referenceId', () => {
    const extracted = makeExtracted();
    extracted.standardPricebookSourceId = STANDARD_BOOK;
    extracted.objects.push({
      objectApiName: 'Pricebook2',
      records: [
        {
          referenceId: 'Pricebook2-000001',
          sourceId: STANDARD_BOOK,
          fields: { Id: STANDARD_BOOK },
        },
      ],
    });

    const frozen = anonymizer.anonymize({
      extracted,
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.standardPricebook).toBe('Pricebook2-000001');
  });

  it('leaves out an object whose file the rules do not keep, and every link to it', () => {
    // Bytes cannot be pseudonymized; emptied, the record cannot be loaded —
    // run for real, a quote document came back as an Apex exception.
    const frozen = anonymizer.anonymize({
      extracted: withQuoteDocument(),
      rules,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.filesLeftOut).toEqual(['QuoteDocument']);
    expect(frozen.objects.map((o) => o.objectApiName)).not.toContain('QuoteDocument');
    // The link is swept like any id that points outside the dataset.
    const contact = frozen.objects.find((o) => o.objectApiName === 'Contact')?.records[0];
    expect(contact?.fields.LastDocument__c).toBe('');
  });

  /** Rules in which a person approved keeping the document of a quote. */
  const approving = parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: { 'QuoteDocument.Document': { generator: 'keep', approved: true } },
  });

  it('leaves out a file a person approved keeping: a query gives its address, not its content', () => {
    // Kept, the dataset held the path to the file in the source org, with the
    // record's own id in it, and called it the file.
    const extracted = withQuoteDocument();
    const document = extracted.objects.find((o) => o.objectApiName === 'QuoteDocument');
    if (document) {
      document.records[0].fields.Document = `/services/data/v66.0/sobjects/QuoteDocument/${DOCUMENT_ID}/Document`;
    }

    const frozen = anonymizer.anonymize({
      extracted,
      rules: approving,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.filesLeftOut).toEqual(['QuoteDocument']);
    expect(frozen.objects.map((o) => o.objectApiName)).not.toContain('QuoteDocument');
    expect(JSON.stringify(frozen)).not.toContain('/services/data/');
  });

  it('keeps an object whose approved file field holds nothing', () => {
    const extracted = withQuoteDocument();
    const document = extracted.objects.find((o) => o.objectApiName === 'QuoteDocument');
    if (document) document.records[0].fields.Document = null;

    const frozen = anonymizer.anonymize({
      extracted,
      rules: approving,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.filesLeftOut).toBeUndefined();
    expect(frozen.objects.map((o) => o.objectApiName)).toContain('QuoteDocument');
  });
});

describe('FrozenDatasetAnonymizer — a field the source holds unique', () => {
  const NICKNAME = 'Contact.Nickname__c';
  const REFERENCE = 'Contact.Reference__c';

  /** `count` contacts of `nicknames` nicknames, each with a reference of its own. */
  function frozen(
    count: number,
    schema: RuleSchemaField[],
    nicknames = count,
  ): Array<Record<string, unknown>> {
    const extracted = makeExtracted();
    extracted.objects = [
      {
        objectApiName: 'Contact',
        records: Array.from({ length: count }, (_, n) => ({
          referenceId: `Contact-${n}`,
          sourceId: to18(`003A00000${String(n).padStart(6, '0')}`),
          fields: {
            Nickname__c: `Nick${n % nicknames}`,
            Reference__c: `see ${to18(`a00A00000${String(n).padStart(6, '0')}`)}`,
          },
        })),
      },
    ];
    const dataset = new FrozenDatasetAnonymizer().anonymize({
      extracted,
      rules: parsePseudonymRules({
        rulesVersion: '1.0.0',
        rules: { [NICKNAME]: { generator: 'firstName' }, [REFERENCE]: { generator: 'redact' } },
      }),
      pseudonymizer,
      datasetVersion: '1.0.0',
      schema: new Map([['Contact', schema]]),
    });
    return dataset.objects[0].records.map((record) => record.fields);
  }

  const held = (unique: boolean): RuleSchemaField[] =>
    ['Nickname__c', 'Reference__c'].map((name) => ({ name, type: 'string', length: 40, unique }));

  it.each([200, 2000])(
    'gives no two of %s records one value, where a generator writes one token for all of them',
    (count) => {
      const records = frozen(count, held(true));

      for (const field of ['Nickname__c', 'Reference__c']) {
        const values = records.map((fields) => String(fields[field]).toLowerCase());
        expect(new Set(values).size, field).toBe(count);
        expect(values.every((value) => value !== '' && value.length <= 40)).toBe(true);
      }
      expect(records.some((fields) => /^Nick\d/.test(String(fields.Nickname__c)))).toBe(false);
      // The next dataset frozen with the salt holds the same.
      expect(frozen(count, held(true))).toEqual(records);
    },
  );

  it('writes what the generator does where the values may repeat', () => {
    const records = frozen(200, held(false), 40);

    expect(new Set(records.map((fields) => fields.Nickname__c)).size).toBe(40);
    expect(new Set(records.map((fields) => fields.Reference__c))).toEqual(
      new Set(['see [RECORD ID]']),
    );
  });
});

describe("FrozenDatasetAnonymizer — a person's number held as a number", () => {
  const FIELDS = [...PERSONAL_NUMBERS, ...LOOK_ALIKES];
  const schema = new Map<string, RuleSchemaField[]>([
    [
      'Contact',
      [
        ...FIELDS.map(({ value: _value, ...held }) => held),
        { name: 'Description', type: 'textarea', length: 32_000 },
      ],
    ],
  ]);
  const drafted = draftRules(
    [{ objectApiName: 'Contact', fields: schema.get('Contact') ?? [], classified: new Map() }],
    new PIIDetector(),
  );

  /** A dataset of one contact holding `fields`. */
  function holding(...records: Array<Record<string, unknown>>): ExtractedDataset {
    return {
      ...makeExtracted(),
      objects: [
        {
          objectApiName: 'Contact',
          records: records.map((fields, i) => ({
            referenceId: `Contact-${i + 1}`,
            sourceId: CONTACT_ID,
            fields,
          })),
        },
      ],
    };
  }

  function frozenWith(
    source: ExtractedDataset,
    given: Record<string, unknown>,
    fields: ReadonlyMap<string, RuleSchemaField[]> = schema,
  ) {
    const ruled = parsePseudonymRules({ rulesVersion: '1.0.0', rules: given });
    const frozen = new FrozenDatasetAnonymizer().anonymize({
      extracted: source,
      rules: ruled,
      pseudonymizer,
      datasetVersion: '1.0.0',
      schema: fields,
    });
    const report = new NonReidentificationControl().run(source, frozen, ruled, { pseudonymizer });
    return { report, records: frozen.objects[0].records.map((record) => record.fields) };
  }

  it('holds none of them with the rules the org drafts: a phone takes a number that rings nobody', () => {
    const source = holding({
      ...rowOf(FIELDS),
      Description: 'Rings at 33612345678, card 4111111111111111.',
    });
    const { records, report } = frozenWith(source, Object.fromEntries(drafted.rules));
    const [row] = records;

    for (const { name } of PHONE_NUMBERS) expect(isFictional(row[name]), name).toBe(true);
    for (const { name } of IDENTITY_NUMBERS) expect(row[name], name).toBe('');
    for (const { name, value } of PERSONAL_NUMBERS) {
      expect(JSON.stringify(row), name).not.toContain(String(value));
    }
    expect(report.checks.filter((check) => !check.passed)).toEqual([]);
  });

  it('leaves in the text of a record none of the numbers its fields held, and the control reads it so', () => {
    const NIR = 185_077_512_345_678;
    const source = holding({ NIR__c: NIR, Description: `Insured under ${NIR} since May.` });
    const given = { ...Object.fromEntries(drafted.rules) };
    const { records, report } = frozenWith(source, given);

    expect(String(records[0].Description)).not.toContain(String(NIR));
    expect(report.passed).toBe(true);

    // The same dataset with the text as it was read is refused.
    const ruled = parsePseudonymRules({ rulesVersion: '1.0.0', rules: given });
    const asRead = {
      datasetVersion: '1.0.0',
      recordTypes: {},
      personContactSidecar: [],
      objects: [
        {
          objectApiName: 'Contact',
          records: [
            {
              referenceId: 'Contact-1',
              fields: { NIR__c: '', Description: `Insured under ${NIR} since May.` },
            },
          ],
        },
      ],
    };
    const refused = new NonReidentificationControl().run(source, asRead, ruled, { pseudonymizer });
    expect(refused.passed).toBe(false);
    expect(JSON.stringify(refused)).not.toContain(String(NIR));
  });

  it('writes a number kept for fiction where the rule says a phone, under a name no other module reads as one', () => {
    const names = ['Telefono__c', 'Contact_Num__c', 'Mobile__c'];
    const given = Object.fromEntries(
      names.map((name) => [`Contact.${name}`, { generator: 'phoneE164' }]),
    );
    const fields = new Map<string, RuleSchemaField[]>([
      [
        'Contact',
        names.map((name) => ({ name, type: 'double', precision: 18, scale: 0, nillable: true })),
      ],
    ]);
    const of = (value: number) => Object.fromEntries(names.map((name) => [name, value]));
    const { records, report } = frozenWith(
      holding(of(33_612_345_678), of(33_698_765_432), of(33_612_345_678), of(0)),
      given,
      fields,
    );

    for (const name of names) {
      const [first, second, again, nobody] = records.map((row) => row[name]);
      expect(isFictional(first), name).toBe(true);
      expect(isFictional(second), name).toBe(true);
      expect(second, name).not.toBe(first);
      expect(again, name).toBe(first);
      expect(nobody, name).toBe(0);
    }
    // One number, whichever field holds it.
    expect(new Set(names.map((name) => records[0][name])).size).toBe(1);
    expect(report.passed).toBe(true);
  });

  it('gives no two records one number of a unique field, and empties one with no room for any', () => {
    const given = {
      'Contact.Mobile__c': { generator: 'phoneE164' },
      'Contact.Fax__c': { generator: 'phoneE164' },
    };
    const fields = new Map<string, RuleSchemaField[]>([
      [
        'Contact',
        [
          { name: 'Mobile__c', type: 'double', precision: 18, scale: 0, unique: true },
          { name: 'Fax__c', type: 'double', precision: 8, scale: 0 },
        ],
      ],
    ]);
    const source = holding(
      ...Array.from({ length: 2_000 }, (_, i) => ({
        Mobile__c: 33_612_000_000 + i,
        Fax__c: 12_345_678,
      })),
    );
    const { records, report } = frozenWith(source, given, fields);

    expect(records.every((row) => isFictional(row.Mobile__c))).toBe(true);
    expect(new Set(records.map((row) => row.Mobile__c)).size).toBe(records.length);
    expect(new Set(records.map((row) => row.Fax__c))).toEqual(new Set(['']));
    expect(report.passed).toBe(true);
  });
});

describe('FrozenDatasetAnonymizer — free text under redact', () => {
  const anonymizer = new FrozenDatasetAnonymizer();
  const caseId = to18('500A000000rrrrR');
  const redacting = parsePseudonymRules({
    rulesVersion: '1.0.0',
    rules: {
      'Case.SuppliedName': { generator: 'lastName' },
      'Case.SuppliedEmail': { generator: 'email' },
      'Case.Subject': { generator: 'redact' },
      'Case.Description': { generator: 'redact' },
    },
  });
  const extracted = (): ExtractedDataset => ({
    ...makeExtracted(),
    objects: [
      {
        objectApiName: 'Case',
        records: [
          {
            referenceId: 'Case-000001',
            sourceId: caseId,
            fields: {
              Id: caseId,
              SuppliedName: 'Dupontel',
              SuppliedEmail: 'dupontel@example.com',
              Subject: 'Renewal of the 2027 contract',
              Description:
                'Dupontel asked us to write to dupontel@example.com or +33 6 12 34 56 78',
            },
          },
        ],
      },
    ],
  });

  it("keeps the text, and takes out of it the record's own values as its own fields became", () => {
    const frozen = anonymizer.anonymize({
      extracted: extracted(),
      rules: redacting,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const fields = frozen.objects[0].records[0].fields;

    expect(fields.Subject).toBe('Renewal of the 2027 contract');
    expect(fields.Description).toBe(
      `${String(fields.SuppliedName)} asked us to write to ${String(fields.SuppliedEmail)} or ` +
        String(pseudonymizer.pseudonymize('redact', '+33 6 12 34 56 78')),
    );
    expect(JSON.stringify(frozen)).not.toContain('Dupontel');
  });

  it("takes out of the text the last name alone of the record's own person, after a title or not", () => {
    const objects = extracted();
    const [record] = objects.objects[0].records;
    record.fields.Description = 'Mme Dupontel rappelle, Dupontel est pressée. Mme Marchal aussi.';
    const frozen = anonymizer.anonymize({
      extracted: objects,
      rules: redacting,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const { Description } = frozen.objects[0].records[0].fields;

    expect(Description).toMatch(/^Mme (\S+) rappelle, \1 est pressée\. Mme Marchal aussi\.$/u);
    expect(JSON.stringify(frozen)).not.toContain('Dupontel');
  });

  it("takes out of the text the record's own address, each part as its field became, a part too short to be sure of left", () => {
    // Its Mailing fields cleared or generalized, a contact's description kept
    // "she lives at 3 rue des Lilas, 69003 Lyon".
    const contactId = to18('003A000000zzzzZ');
    const frozen = anonymizer.anonymize({
      extracted: {
        ...makeExtracted(),
        objects: [
          {
            objectApiName: 'Contact',
            records: [
              {
                referenceId: 'Contact-000001',
                sourceId: contactId,
                fields: {
                  Id: contactId,
                  MailingStreet: '3 rue des Lilas',
                  MailingCity: 'Lyon',
                  MailingPostalCode: '69003',
                  MailingState: 'Rhône',
                  MailingCountry: 'France',
                  MailingCountryCode: 'FR',
                  Department: 'Field sales',
                  Description:
                    'She lives at 3 rue des Lilas, 69003 Lyon, Rhône, France (FR), and works ' +
                    'in Field sales.',
                },
              },
            ],
          },
        ],
      },
      rules: parsePseudonymRules({
        rulesVersion: '1.0.0',
        rules: {
          'Contact.MailingStreet': { generator: 'clear', basis: 'address' },
          'Contact.MailingCity': { generator: 'clear' },
          'Contact.MailingPostalCode': { generator: 'postalCodeGeneralize', basis: 'address' },
          'Contact.MailingState': { generator: 'clear' },
          'Contact.MailingCountry': { generator: 'clear' },
          'Contact.MailingCountryCode': { generator: 'clear' },
          'Contact.Department': { generator: 'clear' },
          'Contact.Description': { generator: 'redact' },
        },
      }),
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    const fields = frozen.objects[0].records[0].fields;

    expect(fields.MailingPostalCode).toBe('69000');
    expect(fields.Description).toBe(
      'She lives at [REDACTED], 69000 [REDACTED], [REDACTED], [REDACTED] (FR), and works in ' +
        'Field sales.',
    );
  });

  it('takes out of the text a town named in German beside a street, and leaves the place of an event', () => {
    const anonymized = (fields: Record<string, string>): unknown => {
      const sourceId = to18('003A000000vvvvV');
      const frozen = anonymizer.anonymize({
        extracted: {
          ...makeExtracted(),
          objects: [
            {
              objectApiName: 'Besuch__c',
              records: [{ referenceId: 'Besuch__c-000001', sourceId, fields }],
            },
          ],
        },
        rules: parsePseudonymRules({
          rulesVersion: '1.0.0',
          rules: {
            'Besuch__c.Strasse__c': { generator: 'clear' },
            'Besuch__c.Ort__c': { generator: 'clear' },
            'Besuch__c.Raum__c': { generator: 'clear' },
            'Besuch__c.Notiz__c': { generator: 'redact' },
          },
        }),
        pseudonymizer,
        datasetVersion: '1.0.0',
      });
      return frozen.objects[0].records[0].fields.Notiz__c;
    };

    expect(
      anonymized({
        Strasse__c: 'Lindenallee 4',
        Ort__c: 'Wuppertal',
        Notiz__c: 'Wohnt in Wuppertal, Lindenallee 4.',
      }),
    ).toBe('Wohnt in [REDACTED], [REDACTED].');
    expect(
      anonymized({ Raum__c: 'Aula', Ort__c: 'Wuppertal', Notiz__c: 'Treffen in Wuppertal.' }),
    ).toBe('Treffen in Wuppertal.');
  });

  it('takes a town for an address by the fields of the other records, where its own record holds no street', () => {
    const row = (referenceId: string, fields: Record<string, string>) => ({
      referenceId,
      sourceId: to18(`003A0000000000${referenceId.at(-1)}`),
      fields,
    });
    const frozen = anonymizer.anonymize({
      extracted: {
        ...makeExtracted(),
        objects: [
          {
            objectApiName: 'Besuch__c',
            records: [
              // An export leaves out a field its record holds nothing in.
              row('Besuch__c-000001', { Ort__c: 'Wuppertal', Notiz__c: 'Treffen in Wuppertal.' }),
              row('Besuch__c-000002', { Strasse__c: 'Lindenallee 4', Ort__c: 'Hagen' }),
            ],
          },
        ],
      },
      rules: parsePseudonymRules({
        rulesVersion: '1.0.0',
        rules: {
          'Besuch__c.Strasse__c': { generator: 'clear' },
          'Besuch__c.Ort__c': { generator: 'clear' },
          'Besuch__c.Notiz__c': { generator: 'redact' },
        },
      }),
      pseudonymizer,
      datasetVersion: '1.0.0',
    });
    expect(frozen.objects[0].records[0].fields.Notiz__c).toBe('Treffen in [REDACTED].');
  });

  it('takes out of the text the values of the fields the org classifies or the detector names, each as its field became', () => {
    // A loyalty code the org classifies and a passport number the detector
    // names, both cleared, and repeated by the description: the code is no
    // name, email or phone, and its shape is none redact recognizes.
    const contactId = to18('003A000000yyyyY');
    const source: ExtractedDataset = {
      ...makeExtracted(),
      objects: [
        {
          objectApiName: 'Contact',
          records: [
            {
              referenceId: 'Contact-000001',
              sourceId: contactId,
              fields: {
                Id: contactId,
                Loyalty_Code__c: 'LOY-884512',
                Passport__c: '12AB34567',
                Religion__c: 'Pastafarian',
                Badge__c: 'B7',
                Department: 'Field sales',
                Description:
                  'Loyalty LOY-884512, passport 12AB34567 checked, Pastafarian, badge B7, ' +
                  'Field sales.',
              },
            },
          ],
        },
      ],
    };
    const classified = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Contact.Loyalty_Code__c': { generator: 'clear', basis: 'classification' },
        'Contact.Passport__c': { generator: 'clear', basis: 'detector' },
        'Contact.Badge__c': { generator: 'clear', basis: 'classification' },
        'Contact.Department': { generator: 'clear' },
        'Contact.Description': { generator: 'redact' },
      },
    });
    // A field with no rule that the detector names from the describe.
    const rulesNow = { ...classified, personalBySchema: new Set(['Contact.Religion__c']) };
    const frozen = anonymizer.anonymize({
      extracted: source,
      rules: rulesNow,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.objects[0].records[0].fields.Description).toBe(
      'Loyalty [REDACTED], passport [REDACTED] checked, [REDACTED], badge B7, Field sales.',
    );
  });

  it('replaces each record id a redacted text holds, in either form, where it stands, and the control passes it', () => {
    // "Duplicate of …", a record's link: redact keeps the text, and an id in
    // it is no number, email or name it recognizes.
    const caseLink = to18('500A000000ddddD');
    const accountId = '001A000000kkkkK';
    const source = extracted();
    source.objects[0].records[0].fields.Description = `Duplicate of ${caseLink}, account https://example.invalid/lightning/r/Account/${accountId}/view`;
    const frozen = anonymizer.anonymize({
      extracted: source,
      rules: redacting,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.objects[0].records[0].fields.Description).toBe(
      'Duplicate of [RECORD ID], account https://example.invalid/lightning/r/Account/[RECORD ID]/view',
    );
    expect(new NonReidentificationControl().run(source, frozen, redacting).passed).toBe(true);
  });

  it('leaves the picture of a redacted text to the character, the id of the link beside it replaced, and the control passes it', () => {
    const caseLink = to18('500A000000ddddD');
    // Between two slashes of the picture, fifteen letters and digits are no id.
    const picture = 'iVBORw0KGgo/AAAANSUhEUgAAAAEAAA/bE5pWQq8WCmLqdW/Eo4p';
    const html = (id: string): string =>
      `<p><img src="data:image/png;base64,${picture}"> <a href="https://example.invalid/lightning/r/Case/${id}/view">case</a></p>`;
    const source = extracted();
    source.objects[0].records[0].fields.Description = html(caseLink);
    const frozen = anonymizer.anonymize({
      extracted: source,
      rules: redacting,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    expect(frozen.objects[0].records[0].fields.Description).toBe(html('[RECORD ID]'));
    expect(new NonReidentificationControl().run(source, frozen, redacting).passed).toBe(true);
  });

  it("holds a redacted text to its field's length, as the source's describe gives it, a word cut in two left out whole", () => {
    // A subject near its limit naming a short address: the address redact
    // writes is longer, and the target refused the case as too long.
    const source = extracted();
    source.objects[0].records[0].fields.Subject = `Call back ${'x'.repeat(20)} jo@ab.fr`;
    const anonymize = (schema?: ReadonlyMap<string, RuleSchemaField[]>) =>
      anonymizer.anonymize({
        extracted: source,
        rules: redacting,
        pseudonymizer,
        datasetVersion: '1.0.0',
        ...(schema !== undefined ? { schema } : {}),
      });
    const bySchema = (length: number) =>
      new Map([['Case', [{ name: 'Subject', type: 'string', length }]]]);

    const whole = anonymize();
    const unbounded = whole.objects[0].records[0].fields;
    expect(whole).not.toHaveProperty('textsCut');
    const bounded = anonymize(bySchema(40));
    const fields = bounded.objects[0].records[0].fields;

    expect(String(unbounded.Subject).length).toBeGreaterThan(40);
    // What is left of an address cut in two would be no address at all, and
    // one the control takes for a real one.
    expect(fields.Subject).toBe(`Call back ${'x'.repeat(20)}`);
    expect(bounded.textsCut).toEqual([{ field: 'Case.Subject', values: 1 }]);
    expect(new NonReidentificationControl().run(source, bounded, redacting).passed).toBe(true);
    // A cut between two words keeps the first whole.
    expect(anonymize(bySchema(30)).objects[0].records[0].fields.Subject).toBe(
      `Call back ${'x'.repeat(20)}`,
    );
    // A field the describe gives no length to is left as long as redact made it.
    expect(fields.Description).toBe(unbounded.Description);
  });

  it('passes the non-reidentification control, a text with nothing to take out included', () => {
    const source = extracted();
    const frozen = anonymizer.anonymize({
      extracted: source,
      rules: redacting,
      pseudonymizer,
      datasetVersion: '1.0.0',
    });

    const report = new NonReidentificationControl().run(source, frozen, redacting);

    expect(report.checks.filter((c) => !c.passed)).toEqual([]);
  });
});

describe('FrozenDatasetAnonymizer — the case a contact opened', () => {
  const CONTACT = to18('003A000000rrrrR');
  const CASES = ['500A000000rrrrR', '500A000000ssssS'].map((each) => to18(each));

  it('holds the name, the address and the number of their record, whichever comes first, and a name of nobody for anyone else', () => {
    const rules = parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Contact.FirstName': { generator: 'firstName' },
        'Contact.LastName': { generator: 'lastName' },
        'Contact.Email': { generator: 'email' },
        'Contact.Phone': { generator: 'phoneE164' },
        'Case.SuppliedName': { generator: 'lastName' },
        'Case.SuppliedEmail': { generator: 'email' },
        'Case.SuppliedPhone': { generator: 'phoneE164' },
      },
    });
    const record = (objectApiName: string, sourceId: string, fields: Record<string, unknown>) => ({
      referenceId: `${objectApiName}-${sourceId}`,
      sourceId,
      fields: { Id: sourceId, ...fields },
    });
    const objects = [
      {
        objectApiName: 'Case',
        records: [
          record('Case', CASES[0], {
            ContactId: CONTACT,
            SuppliedName: 'Isaure Quillfeather',
            SuppliedEmail: 'Isaure@pro.example',
            SuppliedPhone: '01 23 45 67 81',
          }),
          record('Case', CASES[1], { SuppliedName: 'Robin Hale', SuppliedPhone: '0123456799' }),
        ],
      },
      {
        objectApiName: 'Contact',
        records: [
          record('Contact', CONTACT, {
            FirstName: 'Isaure',
            LastName: 'Quillfeather',
            Email: 'isaure@pro.example',
            Phone: '+33 1 23 45 67 81',
          }),
        ],
      },
    ];
    for (const order of [objects, [...objects].reverse()]) {
      const frozen = new FrozenDatasetAnonymizer().anonymize({
        extracted: { ...makeExtracted(), objects: order },
        rules,
        pseudonymizer,
        datasetVersion: '1.0.0',
      });
      const of = (name: string) =>
        frozen.objects.find((each) => each.objectApiName === name)!.records.map((r) => r.fields);
      const [contact] = of('Contact');
      const [hers, robins] = of('Case');
      expect(hers).toMatchObject({
        SuppliedName: `${String(contact.FirstName)} ${String(contact.LastName)}`,
        SuppliedEmail: contact.Email,
        SuppliedPhone: contact.Phone,
      });
      expect(robins.SuppliedName).toMatch(/^user-[0-9a-f]{8}$/);
      expect(robins.SuppliedPhone).not.toBe(contact.Phone);
    }
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { DataOpsAnonymizationRule, SyncObjectConfig } from '@sandforge/shared';

import { replayNamesOf, type ReplayNamed } from '../checkpoint/replay/replayNames.js';
import { ForgeAnonymizer, type PIIFieldInfo } from '../forge/ForgeAnonymizer.js';
import { NamesOfTheRun, type AnonymizedAs } from '../forge/namesOfTheRun.js';
import { DeterministicPseudonymizer } from '../frozendataset/DeterministicPseudonymizer.js';
import { FrozenDatasetAnonymizer } from '../frozendataset/FrozenDatasetAnonymizer.js';
import { parsePseudonymRules } from '../frozendataset/rulesFile.js';
import { SyncRunAnonymizer } from '../sync/syncAnonymization.js';
import { targetWriteFieldsOf } from '../sync/targetWriteFields.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { PeopleOfTheRows } from './peopleOfTheRows.js';
import { planErasure } from './personalDataFields.js';
import { redactShortTexts, valuesOfTheRow } from './valuesOfTheRow.js';

/*
 * An email to a contact, signed by someone whose name the message holds whole
 * in a field of its own. Every module that writes such a text is held to the
 * same four: one of them read the names of the message and those of its
 * contact apart, and the real first name of the contact stayed in front of a
 * made-up last name.
 */

type Row = Record<string, unknown>;

const SALT = 'a-salt-of-sixteen-characters-and-more';
const CONTACT_ID = '003000000000001AAA';
const EMAIL_ID = '02s000000000001AAA';

const PERSON: Row = { Id: CONTACT_ID, FirstName: 'Isaure', LastName: 'Quillfeather' };
const SENDER = 'Adèle Ferrancourt';

/** The words a written text keeps of none of them. */
const REAL = /isaure|quillfeather|ad[eè]le|ferrancourt/i;

/** A text, and what it becomes by the names the contact and the sender are given. */
const TEXTS: ReadonlyArray<
  [
    what: string,
    text: string,
    expected: (to: { first: string; last: string }, by: string) => string,
  ]
> = [
  [
    'in HTML, signed',
    `<p>Bonjour Isaure Quillfeather,</p><p>${SENDER}</p>`,
    ({ first, last }, by) => `<p>Bonjour ${first} ${last},</p><p>${by}</p>`,
  ],
  [
    'in HTML, not signed',
    '<p>Bonjour Isaure Quillfeather,</p>',
    ({ first, last }) => `<p>Bonjour ${first} ${last},</p>`,
  ],
  [
    'in plain text, signed',
    `Bonjour Isaure Quillfeather,\n${SENDER}`,
    ({ first, last }, by) => `Bonjour ${first} ${last},\n${by}`,
  ],
  [
    'with a line end within the name',
    `Bonjour Isaure\nQuillfeather,\n${SENDER}`,
    ({ first, last }, by) => `Bonjour ${first}\n${last},\n${by}`,
  ],
];

/** What a run wrote: the contact's name on their record, the sender's on the message, and its text. */
interface Wrote {
  first: unknown;
  last: unknown;
  by: unknown;
  text: unknown;
}

/** The message, linked to the contact it is to, or to no one the run reads. */
const emailOf = (text: string, linked: boolean): Row => ({
  Id: EMAIL_ID,
  FromName: SENDER,
  RelatedToId: linked ? CONTACT_ID : null,
  HtmlBody: text,
});

const wrote = (contact: Row, email: Row): Wrote => ({
  first: contact.FirstName,
  last: contact.LastName,
  by: email.FromName,
  text: email.HtmlBody,
});

function frozen(text: string, linked: boolean): Wrote {
  const dataset = new FrozenDatasetAnonymizer().anonymize({
    extracted: {
      asOf: '2026-08-01T00:00:00Z',
      unboundedObjects: [],
      fileFields: {},
      recordTypeMap: [],
      objects: [
        {
          objectApiName: 'Contact',
          records: [{ referenceId: 'Contact-000001', sourceId: CONTACT_ID, fields: PERSON }],
        },
        {
          objectApiName: 'EmailMessage',
          records: [
            {
              referenceId: 'EmailMessage-000001',
              sourceId: EMAIL_ID,
              fields: emailOf(text, linked),
            },
          ],
        },
      ],
    },
    rules: parsePseudonymRules({
      rulesVersion: '1.0.0',
      rules: {
        'Contact.FirstName': { generator: 'firstName' },
        'Contact.LastName': { generator: 'lastName' },
        'EmailMessage.FromName': { generator: 'lastName' },
        'EmailMessage.HtmlBody': { generator: 'redact' },
      },
    }),
    pseudonymizer: new DeterministicPseudonymizer(SALT),
    datasetVersion: '1',
  });
  const [contact, email] = dataset.objects.map(({ records }) => records[0]!.fields);
  return wrote(contact!, email!);
}

const NAME_FIELDS: PIIFieldInfo[] = [
  { name: 'FirstName', type: 'string' },
  { name: 'LastName', type: 'string' },
];
const EMAIL_FIELDS: PIIFieldInfo[] = [
  { name: 'FromName', type: 'string' },
  { name: 'HtmlBody', type: 'textarea' },
];
const as = (objectApiName: string, fields: PIIFieldInfo[]): AnonymizedAs => ({
  objectApiName,
  selected: fields.map(({ name }) => name),
  fields,
  methods: {},
});

function cloned(text: string, linked: boolean): Wrote {
  const anonymizer = new ForgeAnonymizer(undefined, SALT);
  const names = new NamesOfTheRun((request) => anonymizer.anonymize(request));
  const written = (objectApiName: string, fields: PIIFieldInfo[], source: Row): Row => {
    const { Id, ...row } = source;
    const around = names.of(as(objectApiName, fields), [source]);
    return anonymizer.anonymize({
      objectApiName,
      records: [row],
      sourceIds: [String(Id)],
      fields,
      methods: {},
      everything: true,
      names: around,
    })[0]!;
  };
  return wrote(
    written('Contact', NAME_FIELDS, PERSON),
    written('EmailMessage', EMAIL_FIELDS, emailOf(text, linked)),
  );
}

function replayed(text: string, linked: boolean): Wrote {
  const anonymizer = new ForgeAnonymizer(undefined, SALT);
  const key = (objectApiName: string, id: unknown): string => `${objectApiName}-${String(id)}`;
  const contacts: ReplayNamed = {
    objectApiName: 'Contact',
    fields: NAME_FIELDS,
    records: [{ referenceId: key('Contact', CONTACT_ID), fields: PERSON }],
  };
  const emails: ReplayNamed = {
    objectApiName: 'EmailMessage',
    fields: EMAIL_FIELDS,
    records: [
      {
        referenceId: key('EmailMessage', EMAIL_ID),
        fields: {
          ...emailOf(text, linked),
          RelatedToId: linked ? key('Contact', CONTACT_ID) : null,
        },
      },
    ],
  };
  const namesOf = replayNamesOf(anonymizer, [contacts, emails]);
  const written = (object: ReplayNamed): Row =>
    anonymizer.anonymize({
      objectApiName: object.objectApiName,
      records: object.records.map(({ fields }) => fields),
      sourceIds: object.records.map(({ referenceId }) => referenceId),
      fields: object.fields,
      methods: {},
      everything: true,
      names: namesOf(object),
    })[0]!;
  return wrote(written(contacts), written(emails));
}

async function synced(text: string, linked: boolean): Promise<Wrote> {
  // Under a salt of its own, a name made up by syllables holds now and then the letters of a real one.
  const salt = async () => ({ salt: SALT, source: 'file' as const });
  const run = await SyncRunAnonymizer.begin({ mode: 'everything', salt }, [
    'Contact',
    'EmailMessage',
  ]);
  const described = (name: string, fields: PIIFieldInfo[], to?: string) =>
    targetWriteFieldsOf({
      name,
      fields: [
        { name: 'Id', type: 'id', createable: false },
        ...fields.map((field) => ({ length: 32_000, ...field, createable: true })),
        ...(to
          ? [{ name: 'RelatedToId', type: 'reference', createable: true, referenceTo: [to] }]
          : []),
      ],
    });
  const written = (
    objectApiName: string,
    target: ReturnType<typeof described>,
    source: Row,
  ): Row => {
    const config: SyncObjectConfig = {
      objectApiName,
      operation: 'insert',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 0,
    };
    const row = { ...source };
    run.anonymize(config, target, 'Id', [row], [source]);
    return row;
  };
  return wrote(
    written('Contact', described('Contact', NAME_FIELDS), PERSON),
    written(
      'EmailMessage',
      described('EmailMessage', EMAIL_FIELDS, 'Contact'),
      emailOf(text, linked),
    ),
  );
}

/** A text of one line, the only ones an Autopilot run reads: a long one is written over whole. */
function copiedByAutopilot(text: string, linked: boolean): Wrote {
  const anonymizer = new ForgeAnonymizer(undefined, SALT);
  const names = new NamesOfTheRun((request) => anonymizer.anonymize(request));
  const written = (objectApiName: string, fields: PIIFieldInfo[], source: Row): Row =>
    anonymizer.anonymize({
      objectApiName,
      records: [source],
      sourceIds: [String(source.Id)],
      fields,
      methods: {},
    })[0]!;
  names.take(as('Contact', NAME_FIELDS), [PERSON]);
  const [from] = EMAIL_FIELDS;
  const original = emailOf(text, linked);
  const row = written('EmailMessage', [from!], original);
  const around = names.of(as('EmailMessage', [from!]), [original])(0);
  const values = valuesOfTheRow({
    original,
    written: row,
    fields: [from!],
    texts: new Set(['HtmlBody']),
    emptied: new Set(),
    categoryOf: () => 'name',
  });
  redactShortTexts([{ name: 'HtmlBody' }], original, row, {
    values,
    names: around,
    digest: (input) => Buffer.from(input).toString('hex').padEnd(64, '0'),
  });
  return wrote(written('Contact', NAME_FIELDS, PERSON), row);
}

async function maskedInPlace(text: string, linked: boolean): Promise<Wrote> {
  const rule = (
    objectApiName: string,
    fieldApiName: string,
    method: DataOpsAnonymizationRule['method'],
  ): DataOpsAnonymizationRule => ({ objectApiName, fieldApiName, method, config: {} });
  const rules: Record<string, DataOpsAnonymizationRule[]> = {
    Contact: [rule('Contact', 'FirstName', 'fake'), rule('Contact', 'LastName', 'fake')],
    EmailMessage: [
      rule('EmailMessage', 'FromName', 'fake'),
      rule('EmailMessage', 'HtmlBody', 'redact'),
    ],
  };
  const email = emailOf(text, linked);
  // Another message of the page leads to the contact, whom any text of it may name.
  const other = { ...emailOf('', true), Id: '02s000000000002AAA' };
  const rows: Record<string, Row[]> = { Contact: [PERSON], EmailMessage: [email, other] };
  const engine = new AnonymizationEngine(undefined, SALT, true);
  const people = new PeopleOfTheRows({
    objects: Object.entries(rules).map(([objectApiName, own]) => ({
      objectApiName,
      masked: async () => ({
        rules: own,
        select: ['Id', ...own.map(({ fieldApiName }) => fieldApiName)].join(', '),
        rulesOf: () => own,
        lengths: new Map(),
      }),
    })),
    describe: async (name) => ({
      fields: [
        ...rules[name]!.map(({ fieldApiName }) => ({ name: fieldApiName })),
        ...(name === 'EmailMessage' ? [{ name: 'RelatedToId', referenceTo: ['Contact'] }] : []),
      ],
      keyPrefix: name === 'Contact' ? '003' : '02s',
    }),
    conn: {
      query: async (soql: string) => {
        const records = rows[/FROM (\w+)/.exec(soql)![1]!]!;
        return { totalSize: records.length, records, done: true };
      },
      queryMore: vi.fn(),
    } as never,
    engine,
    automatic: {},
    about: 'a run',
    log: () => undefined,
  });
  const around = await people.of('EmailMessage', [email, other], () => rules.EmailMessage!);
  const [message] = engine.anonymize([email], rules.EmailMessage!, undefined, around!(email));
  return wrote(engine.anonymize([PERSON], rules.Contact!)[0]!, message!);
}

describe('an email to a contact, signed by someone else', () => {
  describe.each([
    ['a frozen dataset', frozen],
    ['a clone', cloned],
    ['the replay of a checkpoint', replayed],
    ['a sync', synced],
    ['an Autopilot run', copiedByAutopilot],
    ['a masking in place', maskedInPlace],
  ] as ReadonlyArray<[string, (text: string, linked: boolean) => Wrote | Promise<Wrote>]>)(
    'in %s',
    (_, write) => {
      it.each(TEXTS)('names both under the names given them, %s', async (_what, text, expected) => {
        for (const linked of [false, true]) {
          const { first, last, by, text: written } = await write(text, linked);
          expect(`${String(first)} ${String(last)} ${String(by)}`).not.toMatch(REAL);
          expect(written).toBe(expected({ first: String(first), last: String(last) }, String(by)));
        }
      });
    },
  );

  it.each(TEXTS)('is written over whole by the erasure of a person, %s', (_what, text) => {
    const body = { name: 'HtmlBody', label: 'HTML Body', type: 'textarea', updateable: true };
    const engine = new AnonymizationEngine(undefined, SALT);
    for (const nillable of [true, false]) {
      const { fields } = planErasure({ name: 'EmailMessage', fields: [] } as never, [
        { field: { ...body, nillable }, detectedBy: 'name', pattern: 'body' } as never,
      ]);
      expect(fields).toHaveLength(1);
      const [{ HtmlBody }] = engine.anonymize(
        [emailOf(text, true)],
        fields.map(({ field, method }) => ({
          objectApiName: 'EmailMessage',
          fieldApiName: field.name,
          method,
          config: {},
        })),
      ) as [Row];
      expect(String(HtmlBody)).not.toMatch(REAL);
      expect(String(HtmlBody)).not.toContain('Bonjour');
    }
  });
});

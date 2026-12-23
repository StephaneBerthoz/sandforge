import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { askSf } from '../src/core/connection/sfRun.js';
import { realDescribe } from '../src/test/realDescribes.js';
import { SampleSourceOrg } from '../src/test/sampleSourceOrg.js';
import { loadOrg, makeConn } from './sfSession.js';
import { anonymizationWords, modeWords } from './anonymizationWords.js';
import { main } from './sandforge-clone';
import { TOOLS } from './sandforge-mcp';
import { sourceConn, sourceId, targetConn, type TargetCreate } from './testing/cloneRootsWorld.js';

/*
 * What a clone an agent starts writes of a contact, an account, a lead and a
 * case of a production org, field by field: the line of `clone_record` run by
 * the clone itself, from a source that describes the four objects as a real
 * org does (`src/test/describes`), every field a user may set holding a
 * value; and which of them the target is sent as the source held them. The
 * words the server says of a copy are held to this.
 */

/** Thrown in place of `process.exit`, so a refusal reads as one. */
class ExitCalled extends Error {
  constructor(readonly code: unknown) {
    super(`process.exit(${String(code)})`);
  }
}

const ACCOUNT = sourceId('001', 1);
const CONTACT = sourceId('003', 1);
const LEAD = sourceId('00Q', 1);
const CASE = sourceId('500', 1);

/** The lookups of the four objects that are followed here, the other references left out. */
const LOOKUPS: Record<string, Record<string, [to: string, relationshipName: string]>> = {
  Contact: { AccountId: ['Account', 'Account'] },
  Case: { AccountId: ['Account', 'Account'], ContactId: ['Contact', 'Contact'] },
};

/** The fields a person account alone holds: the account here is a company. */
const OF_A_PERSON = /^(?:Person|FirstName$|LastName$|Salutation$|IsPersonAccount$)/;

/** The parts of an address field an admin added to Contact, as the platform describes them. */
const CUSTOM_ADDRESS: Record<string, string> = {
  Home__Street__s: 'textarea',
  Home__City__s: 'string',
  Home__PostalCode__s: 'string',
};

/** A field of the admin's own that holds a name, under one no rule reads as a name's. */
const UNKNOWN_NAME = { Spouse_Name__c: 'string' };

/** An object as a real org describes it, but for the references and choices this test does not follow. */
function describedAsReal(name: string, keyPrefix: string): DescribeSObjectResult {
  const real = realDescribe(name);
  if (!real) throw new Error(`no describe of ${name}`);
  const described: Record<string, readonly string[]> = {
    ...real.fields,
    ...(name === 'Contact'
      ? Object.fromEntries(
          Object.entries({ ...CUSTOM_ADDRESS, ...UNKNOWN_NAME }).map(([part, type]) => [
            part,
            [type, 'create', 'update'],
          ]),
        )
      : {}),
  };
  const fields = Object.entries(described).flatMap(([field, [type, ...flags]]) => {
    const to = LOOKUPS[name]?.[field];
    const left =
      (type === 'reference' && !to) ||
      (type === 'picklist' && field !== 'Salutation') ||
      (name === 'Account' && OF_A_PERSON.test(field));
    if (left) return [];
    return [
      {
        name: field,
        type,
        createable: flags.includes('create'),
        updateable: flags.includes('update'),
        nillable: true,
        length: type === 'textarea' ? 32_000 : 255,
        referenceTo: to ? [to[0]] : [],
        relationshipName: to ? to[1] : null,
        cascadeDelete: false,
        groupable: flags.includes('group'),
        sortable: flags.includes('sort'),
        aggregatable: true,
        picklistValues: [],
      },
    ];
  });
  return {
    name,
    keyPrefix,
    createable: true,
    recordTypeInfos: [],
    childRelationships: [],
    fields,
  } as unknown as DescribeSObjectResult;
}

const DESCRIBES = {
  Account: describedAsReal('Account', '001'),
  Contact: describedAsReal('Contact', '003'),
  Lead: describedAsReal('Lead', '00Q'),
  Case: describedAsReal('Case', '500'),
};
type ObjectName = keyof typeof DESCRIBES;

/** The values a person reads of these records, the rest named by their field. */
const VALUES: Record<string, unknown> = {
  FirstName: 'Quentin',
  LastName: 'Lemaire',
  Salutation: 'Mr.',
  Birthdate: '1984-02-09',
  SuppliedName: 'Quentin Lemaire',
  SuppliedPhone: '+33 1 23 45 67 89',
  Home__Street__s: '4 quai de la Loire',
  Spouse_Name__c: 'Odile Marchand',
};

/** What a text of the source says: a person, their number, an address of theirs, and someone else. */
const TEXT =
  'Quentin Lemaire asked to be called on +33 1 23 45 67 89 or written to at ' +
  'q.lemaire@home.example, Odile Marchand agreed.';

/** What the source holds in a field a user may set: a value of its type. */
function valueOf(name: string, type: string): unknown {
  if (name in VALUES) return VALUES[name];
  switch (type) {
    case 'email':
      return 'quentin.lemaire@corp.example';
    case 'phone':
      return '+33 1 23 45 67 89';
    case 'textarea':
      return /Street$/.test(name) ? '12 rue des Lilas' : TEXT;
    case 'url':
      return 'https://www.lemaire.example';
    case 'double':
      return 48.85;
    case 'int':
    case 'currency':
      return 12;
    case 'boolean':
      return false;
    case 'date':
      return '2025-05-06';
    case 'datetime':
      return '2025-05-06T07:08:09.000Z';
    default:
      return `A ${name}`;
  }
}

/** A record of the source, every field a user may set at an insert holding a value. */
function rowOf(object: ObjectName, id: string, lookups: Record<string, string> = {}) {
  const row: Record<string, unknown> = {
    IsDeleted: false,
    CreatedDate: '2026-01-01T00:00:00.000Z',
  };
  for (const { name, type, createable } of DESCRIBES[object].fields) {
    if (createable && type !== 'reference') row[name] = valueOf(name, type);
  }
  return { ...row, ...lookups, Id: id };
}

const RECORDS: Record<ObjectName, Record<string, unknown>> = {
  Account: rowOf('Account', ACCOUNT),
  Contact: rowOf('Contact', CONTACT, { AccountId: ACCOUNT }),
  Lead: rowOf('Lead', LEAD),
  // Another person than its contact wrote in: the text names the contact all the same.
  Case: {
    ...rowOf('Case', CASE, { AccountId: ACCOUNT, ContactId: CONTACT }),
    SuppliedName: 'Ines Duval',
  },
};

let stdout: string[];
let stderr: string[];
let journalDir: string;
let creates: TargetCreate[];

beforeEach(() => {
  vi.clearAllMocks();
  stdout = [];
  stderr = [];
  journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-fields-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journalDir);
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(code);
  });
  for (const [stream, lines] of [
    [process.stdout, stdout],
    [process.stderr, stderr],
  ] as const) {
    vi.spyOn(stream, 'write').mockImplementation((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    });
  }
  for (const method of ['log', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((line: unknown) => {
      stderr.push(`${String(line)}\n`);
    });
  }
  vi.mocked(askSf).mockImplementation(() => {
    throw new Error('sf org display reached');
  });
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(journalDir, { recursive: true, force: true });
});

/** The two orgs: a production source that holds the four records, and an empty sandbox. */
function withOrgs(): void {
  const org = new SampleSourceOrg();
  for (const [name, { fields }] of Object.entries(DESCRIBES)) {
    org.columns.set(
      name,
      fields.map((field) => field.name),
    );
    org.add(name, { ...RECORDS[name as ObjectName] });
  }
  const source = sourceConn(org, DESCRIBES) as unknown as {
    request: (request: unknown) => Promise<unknown>;
  };
  const answer = source.request.bind(source);
  const one = (record: unknown) => ({ totalSize: 1, done: true, records: [record] });
  source.request = async (request: unknown) => {
    const soql = (request as { soql?: string }).soql ?? '';
    if (soql.startsWith('SELECT Id, IsSandbox FROM Organization')) {
      return one({ Id: '00D000000000001AAA', IsSandbox: false });
    }
    if (soql.startsWith('SELECT OrganizationType FROM Organization')) {
      return one({ OrganizationType: 'Enterprise Edition' });
    }
    return answer(request);
  };
  const target = targetConn(undefined, { describes: DESCRIBES });
  creates = target.creates;
  const conns = { SRC: source as unknown as Connection, TGT: target.conn };
  vi.mocked(makeConn).mockImplementation((org) => conns[org.alias as keyof typeof conns]);
}

/** Clone a record as `clone_record` does, given `extra`: the line it hands the clone, run by it. */
async function clone(recordId: string, extra: Record<string, unknown> = {}): Promise<void> {
  const tool = TOOLS.find((served) => served.definition.name === 'clone_record');
  const read = await tool?.read(
    { source: 'SRC', target: 'TGT', recordId, dryRun: false, confirm: 'TGT', ...extra },
    { writeOrgs: { kind: 'any' } } as never,
    {} as never,
  );
  if (!read || !('call' in read) || !('args' in read.call.run)) {
    throw new Error(JSON.stringify(read));
  }
  withOrgs();
  stdout.length = 0;
  await main(['node', 'sandforge-clone.ts', ...read.call.run.args]);
}

/** Per object written, the fields whose value the target was sent is not the one the source holds. */
function replaced(): Record<string, string[]> {
  const said: Record<string, string[]> = {};
  for (const { name, rows } of creates) {
    const held = RECORDS[name as ObjectName];
    expect(rows).toHaveLength(1);
    said[name] = settable(name as ObjectName).filter((field) => rows[0]?.[field] !== held[field]);
  }
  return said;
}

/** The description of the record of an object, as the target was sent it. */
function sentText(object: ObjectName): string {
  return String(creates.find(({ name }) => name === object)?.rows[0]?.['Description']);
}

/** The fields of an object a clone writes a value of its own in, the lookups aside. */
function settable(object: ObjectName): string[] {
  return DESCRIBES[object].fields
    .filter((field) => field.createable && field.type !== 'reference')
    .map((field) => field.name)
    .sort();
}

/** What the clone of the case, then of the lead, replaced on the four objects. */
async function replacedOf(extra: Record<string, unknown> = {}): Promise<Record<string, string[]>> {
  await clone(CASE, extra);
  const ofTheCase = replaced();
  await clone(LEAD, extra);
  return { ...ofTheCase, ...replaced() };
}

/** Of `fields`, by object, those not in `others`. */
function without(
  fields: Record<string, string[]>,
  others: Record<string, string[]>,
): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(fields).map(([object, names]) => [
      object,
      names.filter((field) => !others[object]?.includes(field)),
    ]),
  );
}

/** What a clone replaces when no one asked for more: the source is a production org. */
const BY_DEFAULT = {
  Account: ['BillingStreet', 'Fax', 'Phone'],
  Case: ['SuppliedEmail', 'SuppliedName', 'SuppliedPhone'],
  Contact: [
    'AssistantPhone',
    'Birthdate',
    'Email',
    'EmailBouncedReason',
    'Fax',
    'FirstName',
    'HomePhone',
    'LastName',
    'MailingStreet',
    'MobilePhone',
    'OtherPhone',
    'Phone',
    'Salutation',
  ],
  Lead: ['Email', 'Fax', 'FirstName', 'LastName', 'MobilePhone', 'Phone', 'Salutation'],
};

/** What it replaces besides when everything is asked for: left as the source holds it otherwise. */
const WITH_EVERYTHING = {
  Account: [
    'BillingCity',
    'BillingCountry',
    'BillingLatitude',
    'BillingLongitude',
    'BillingPostalCode',
    'BillingState',
    'Description',
    'Name',
    'ShippingCity',
    'ShippingCountry',
    'ShippingLatitude',
    'ShippingLongitude',
    'ShippingPostalCode',
    'ShippingState',
    'ShippingStreet',
  ],
  Case: ['Comments', 'Description', 'SuppliedCompany'],
  Contact: [
    'AssistantName',
    'Description',
    'MailingCity',
    'MailingCountry',
    'MailingLatitude',
    'MailingLongitude',
    'MailingPostalCode',
    'MailingState',
    'OtherCity',
    'OtherCountry',
    'OtherLatitude',
    'OtherLongitude',
    'OtherPostalCode',
    'OtherState',
    'OtherStreet',
  ],
  Lead: [
    'City',
    'Company',
    'Country',
    'Description',
    'Latitude',
    'Longitude',
    'PostalCode',
    'State',
    'Street',
  ],
};

/** What the words say is copied as it is, and the fields of the four objects each stands for. */
const LEFT_BY_DEFAULT: Record<string, RegExp> = {
  'company names': /^(?:Account\.Name|Lead\.Company|Case\.SuppliedCompany)$/,
  'the name of an assistant': /\.AssistantName$/,
  'the rest of the addresses': /(?:Street|City|State|PostalCode|Country|Latitude|Longitude)$/,
  'texts such as a description or a comment': /\.(?:Description|Comments)$/,
};

/** The `--json` of the clone just run. */
const answered = () => JSON.parse(stdout.join('')) as Record<string, unknown>;

describe('what a clone an agent starts from a production org sends the target, field by field', () => {
  it("replaces people's names, birthdates, emails, phones and two streets, and sends the rest as the source holds it", async () => {
    expect(await replacedOf()).toEqual(BY_DEFAULT);
  });

  it('asked to anonymize everything, replaces besides the companies, the addresses and the texts, and leaves websites and custom addresses', async () => {
    const all = await replacedOf({ anonymizeEverything: true });

    expect(without(all, BY_DEFAULT)).toEqual(WITH_EVERYTHING);
    expect(without(BY_DEFAULT, all)).toEqual({ Account: [], Case: [], Contact: [], Lead: [] });
    // Named here because the words the server says of this copy name them.
    expect(settable('Account').filter((field) => !all['Account']?.includes(field))).toContain(
      'Website',
    );
    for (const part of Object.keys(CUSTOM_ADDRESS)) expect(all['Contact']).not.toContain(part);
  });

  it('copies in either mode a name held by a field whose own name does not say so, and names it nowhere', async () => {
    for (const extra of [{}, { anonymizeEverything: true }]) {
      await clone(CONTACT, extra);
      const contact = creates.find(({ name }) => name === 'Contact')?.rows[0];
      expect(contact?.['Spouse_Name__c']).toBe('Odile Marchand');
      expect(JSON.stringify(answered()['personalFieldsCopied'])).not.toContain('Spouse_Name__c');
    }
  });

  it('copies the texts whole by default, the emails and phone numbers typed there among them', async () => {
    await clone(CASE);
    expect([sentText('Case'), sentText('Contact')]).toEqual([TEXT, TEXT]);
    expect(modeWords('standard').left).toMatch(
      /texts such as a description or a comment, with the names, emails and phone numbers typed in them$/,
    );
  });

  it("asked to anonymize everything, takes the emails, the numbers and the record's own names out of the texts, and leaves the other names", async () => {
    await clone(LEAD, { anonymizeEverything: true });
    const ofTheLead = sentText('Lead');
    await clone(CASE, { anonymizeEverything: true });
    const texts = [ofTheLead, sentText('Contact'), sentText('Case')];

    for (const text of texts) {
      expect(text).not.toContain('23 45 67 89');
      expect(text).not.toContain('q.lemaire@home.example');
      expect(text).toContain('Odile Marchand');
    }
    expect(texts.map((text) => /Quentin|Lemaire/.test(text))).toEqual([false, false, true]);
    // The case names its contact, whose name another record holds: said, and to be read.
    expect(anonymizationWords('everything')).toMatch(
      /names typed in a text unless they are the record's own: a contact's name in a case stays\. Read the texts before you share the copy\.$/,
    );
  });

  it('names in its answer each field it copied as the source holds it, and none once everything is asked for', async () => {
    await clone(CASE);
    const { Account, Case, Contact } = WITH_EVERYTHING;
    expect(answered()).toMatchObject({
      anonymizationMode: 'standard',
      // The street of the custom address is a text like another: read once
      // everything is asked for, and copied when it holds none of what is looked for.
      personalFieldsCopied: { Account, Case, Contact: [...Contact, 'Home__Street__s'].sort() },
    });
    expect(stderr.join('')).toContain(
      'copies 34 field(s) of 3 object(s) that may hold personal data as SRC holds them: ' +
        'Contact 16, Account 15, Case 3 (--json names each); --anonymize-everything replaces them too',
    );

    await clone(CASE, { anonymizeEverything: true });
    expect(answered()).toMatchObject({
      anonymizationMode: 'everything',
      personalFieldsCopied: {},
    });
  });

  it('is said in words that stand for each field it leaves, and for no other', () => {
    const left = Object.entries(WITH_EVERYTHING).flatMap(([object, fields]) =>
      fields.map((field) => `${object}.${field}`),
    );
    const said = Object.entries(LEFT_BY_DEFAULT);

    for (const [phrase, fields] of said) {
      expect(modeWords('standard').left).toContain(phrase);
      expect(left.filter((field) => fields.test(field))).not.toEqual([]);
    }
    expect(left.filter((field) => !said.some(([, fields]) => fields.test(field)))).toEqual([]);
    // The names of people are replaced in both: only the companies' wait for everything.
    expect(anonymizationWords('standard')).toContain(
      'Replaced: the first and last names of people',
    );
    expect(modeWords('everything').left).toMatch(/^websites, custom address fields, /);
  });
});

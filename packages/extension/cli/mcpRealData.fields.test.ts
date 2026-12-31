import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import { personalFieldsFirst } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { tiesToASeries } from '../src/core/common/calendarRows.js';
import { askSf } from '../src/core/connection/sfRun.js';
import { realDescribe } from '../src/test/realDescribes.js';
import { SampleSourceOrg } from '../src/test/sampleSourceOrg.js';
import { loadOrg, makeConn } from './sfSession.js';
import { modeWords } from './anonymizationWords.js';
import { main } from './sandforge-clone';
import { TOOLS } from './sandforge-mcp';
import { sourceConn, sourceId, targetConn, type TargetCreate } from './testing/cloneRootsWorld.js';

/*
 * What a clone an agent starts writes of a contact, an account, a lead, a
 * case, a task, an event, a quote and an email of a production org, field by
 * field: the line of `clone_record` run by the clone itself, from a source
 * that describes these objects as a real org does (`src/test/describes`),
 * every field a user may set holding a value; and which of them the target is
 * sent as the source held them. The words the server says of a copy are held
 * to this.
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
/** Each cloned on its own: a call planned, a meeting, a quote, an email. */
const ON_ITS_OWN = {
  Task: sourceId('00T', 1),
  Event: sourceId('00U', 1),
  Quote: sourceId('0Q0', 1),
  EmailMessage: sourceId('02s', 1),
} as const;

/** The lookups of these objects that are followed here, the other references left out. */
const LOOKUPS: Record<string, Record<string, [to: string, relationshipName: string]>> = {
  Contact: { AccountId: ['Account', 'Account'] },
  Case: { AccountId: ['Account', 'Account'], ContactId: ['Contact', 'Contact'] },
};

/** The fields a person account alone holds: the account here is a company. */
const OF_A_PERSON = /^(?:Person|FirstName$|LastName$|Salutation$|IsPersonAccount$)/;

/** The parts of an address field and of a location an admin added to Contact, as the platform describes them. */
const CUSTOM_ADDRESS: Record<string, string> = {
  Home__Street__s: 'textarea',
  Home__City__s: 'string',
  Home__PostalCode__s: 'string',
  Home__StateCode__s: 'string',
  Home__CountryCode__s: 'string',
  Home__Latitude__s: 'double',
  Home__Longitude__s: 'double',
  Site__Latitude__s: 'double',
  Site__Longitude__s: 'double',
};

/** Fields of the admin's own that say whose name they hold, and one that holds a name without saying so. */
const NAMES_OF_THE_ADMIN = { Full_Name__c: 'string', Spouse_Name__c: 'string' };
const UNKNOWN_NAME = { Met_With__c: 'string' };

/** What is named like them and holds the name of no one. */
const NO_ONES_NAMES = {
  Product_Name__c: 'string',
  Parent_Account_Name__c: 'string',
  Username__c: 'string',
  Name_Changed__c: 'string',
};

/** Birthdates in the admin's own fields, read by their names in both modes. */
const BIRTHDATES = {
  Date_de_naissance__c: 'date',
  DOB__c: 'date',
  Fecha_Nacimiento__c: 'date',
  Geburtsdatum__c: 'date',
};

/** One by a word on its own, which everything alone reads. */
const BORN_ON = { Born_On__c: 'date' };

/** One that no mode reads, its name saying nothing of a birth; and a date that is no one's. */
const OTHER_DATES = { Anniversaire__c: 'date', Startdatum__c: 'date' };

/** A mobile and an identity number an admin keeps in Number fields, and a count named for a phone. */
const NUMBERS = { Mobile__c: 'double', NIR__c: 'double', Phone_Count__c: 'double' };

/** The compound a field is a part of, as the platform names it: an address's, a name's, an admin's own. */
function compoundOf(field: string): string | null {
  const custom = /^(.+)__\w+__s$/.exec(field);
  if (custom) return `${custom[1]}__c`;
  if (['FirstName', 'LastName', 'Salutation', 'MiddleName', 'Suffix'].includes(field))
    return 'Name';
  const part =
    /^(.*?)(?:Street|City|State|StateCode|PostalCode|Country|CountryCode|Latitude|Longitude|GeocodeAccuracy)$/.exec(
      field,
    );
  return part ? `${part[1]}Address` : null;
}

/** An object as a real org describes it, but for the references and choices this test does not follow. */
function describedAsReal(name: string, keyPrefix: string): DescribeSObjectResult {
  const real = realDescribe(name);
  if (!real) throw new Error(`no describe of ${name}`);
  const described: Record<string, readonly string[]> = {
    ...real.fields,
    ...(name === 'Contact'
      ? Object.fromEntries(
          Object.entries({
            ...CUSTOM_ADDRESS,
            ...NAMES_OF_THE_ADMIN,
            ...UNKNOWN_NAME,
            ...NO_ONES_NAMES,
            ...BIRTHDATES,
            ...BORN_ON,
            ...OTHER_DATES,
            ...NUMBERS,
          }).map(([part, type]) => [part, [type, 'create', 'update']]),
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
        ...(field in NUMBERS && { precision: 18, scale: 0 }),
        referenceTo: to ? [to[0]] : [],
        relationshipName: to ? to[1] : null,
        compoundFieldName: compoundOf(field),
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
  Task: describedAsReal('Task', '00T'),
  Event: describedAsReal('Event', '00U'),
  Quote: describedAsReal('Quote', '0Q0'),
  EmailMessage: describedAsReal('EmailMessage', '02s'),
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
  Full_Name__c: 'Quentin Lemaire',
  Spouse_Name__c: 'Rosalie Marchand',
  Met_With__c: 'Odile Renaudin',
  // Not the account's name, "A Name", which a text of its contact would hold.
  Name_Changed__c: 'Not since the merger',
  Date_de_naissance__c: '1984-02-09',
  DOB__c: '1984-02-09',
  Born_On__c: '1984-02-09',
  Fecha_Nacimiento__c: '1984-02-09',
  Geburtsdatum__c: '1984-02-09',
  Anniversaire__c: '1984-02-09',
  Mobile__c: 33612345678,
  NIR__c: 184027511600112,
  Phone_Count__c: 3,
  // On a quote and an email: who it is for, who wrote and who was written to.
  QuoteToName: 'Quentin Lemaire',
  BillingName: 'Quentin Lemaire',
  ShippingName: 'Odile Renaudin',
  AdditionalName: 'Odile Renaudin',
  FromName: 'Quentin Lemaire',
  ToAddress: 'service@corp.example',
  CcAddress: 'odile.renaudin@home.example',
  BccAddress: 'q.lemaire@home.example',
};

/**
 * The subject of a case, a task, an event and an email, as people write one:
 * who, a number as it is dialled at home, one after its country code, an
 * address.
 */
const SUBJECT =
  'Call Quentin Lemaire on 06 12 34 56 78 or +33 1 98 76 74 01, q.lemaire@home.example (order 0498070615)';

/**
 * What a text of the source says: a person, their numbers, an address of
 * theirs, and what no rule finds in a text: someone else, a street, a date.
 */
const TEXT =
  'Quentin Lemaire, born on 9/2/1984, asked to be called on 06 12 34 56 78 or +33 1 23 45 67 89, ' +
  'written to at q.lemaire@home.example or 9 rue du Port, Odile Renaudin agreed.';

/** What the source holds in a field a user may set: a value of its type. */
function valueOf(name: string, type: string): unknown {
  if (name in VALUES) return VALUES[name];
  if (name === 'Subject') return SUBJECT;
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
  Task: rowOf('Task', ON_ITS_OWN.Task),
  Event: rowOf('Event', ON_ITS_OWN.Event),
  Quote: rowOf('Quote', ON_ITS_OWN.Quote),
  EmailMessage: rowOf('EmailMessage', ON_ITS_OWN.EmailMessage),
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

/** The two orgs: a production source that holds the records, and an empty sandbox. */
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

/** A text of the record of an object, its description unless told, as the target was sent it. */
function sentText(object: ObjectName, field = 'Description'): string {
  return String(creates.find(({ name }) => name === object)?.rows[0]?.[field]);
}

/**
 * The fields of an object a clone writes a value of its own in, the lookups
 * aside, and the pattern of a series, which goes with no event of it.
 */
function settable(object: ObjectName): string[] {
  return DESCRIBES[object].fields
    .filter((field) => field.createable && field.type !== 'reference')
    .map((field) => field.name)
    .filter((field) => !tiesToASeries(object, field))
    .sort();
}

/** What the clone of the case, then of each other record, replaced on each object. */
async function replacedOf(extra: Record<string, unknown> = {}): Promise<Record<string, string[]>> {
  const said: Record<string, string[]> = {};
  for (const id of [CASE, LEAD, ...Object.values(ON_ITS_OWN)]) {
    await clone(id, extra);
    Object.assign(said, replaced());
  }
  return said;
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
    // Read in the languages a name is.
    ...Object.keys(BIRTHDATES),
  ].sort(),
  EmailMessage: ['BccAddress', 'CcAddress', 'FromAddress', 'ToAddress'],
  Event: [],
  Lead: ['Email', 'Fax', 'FirstName', 'LastName', 'MobilePhone', 'Phone', 'Salutation', 'Street'],
  Quote: ['BillingStreet', 'Email', 'Fax', 'Phone'],
  Task: [],
};

/** The parts of an address but its street. */
const REST_OF = (prefix: string): string[] =>
  ['City', 'Country', 'Latitude', 'Longitude', 'PostalCode', 'State'].map((p) => prefix + p);

/** What it replaces besides when everything is asked for: left as the source holds it otherwise. */
const WITH_EVERYTHING = {
  Account: [
    ...REST_OF('Billing'),
    'Description',
    'DunsNumber',
    'Name',
    ...REST_OF('Shipping'),
    'ShippingStreet',
    'TickerSymbol',
    'Tradestyle',
    'Website',
  ],
  Case: ['Comments', 'Description', 'SuppliedCompany'],
  Contact: [
    'AssistantName',
    'Born_On__c',
    'Description',
    ...Object.keys(CUSTOM_ADDRESS),
    ...Object.keys(NAMES_OF_THE_ADMIN),
    ...REST_OF('Mailing'),
    'Mobile__c',
    'NIR__c',
    ...REST_OF('Other'),
    'OtherStreet',
  ].sort(),
  EmailMessage: ['FromName', 'Headers', 'HtmlBody', 'TextBody'],
  Event: ['Description'],
  Lead: ['Company', 'CompanyDunsNumber', 'Description', 'Website', ...REST_OF('')].sort(),
  Quote: [
    'AdditionalName',
    ...REST_OF('Additional'),
    'AdditionalStreet',
    'BillingName',
    ...REST_OF('Billing'),
    'Description',
    'QuoteToName',
    ...REST_OF('QuoteTo'),
    'QuoteToStreet',
    'ShippingName',
    ...REST_OF('Shipping'),
    'ShippingStreet',
  ].sort(),
  Task: ['Description'],
};

/** The one-line texts everything takes the emails and the numbers out of, which no answer names. */
const ONE_LINE_TEXTS = {
  Case: ['Subject'],
  EmailMessage: ['Subject'],
  Event: ['Subject'],
  Task: ['Subject'],
};

/** Per object, the fields sent whole although a person can be read in them, everything asked for. */
const STILL_NAMES_SOMEONE = {
  Account: [],
  Case: [],
  Contact: ['Anniversaire__c', 'Met_With__c'],
  EmailMessage: [],
  Event: [],
  Lead: [],
  Quote: [],
  Task: [],
};

/** Who can be read in a value of the source: a name, a number, an address, a birthdate. */
const SOMEONE =
  /Quentin|Lemaire|Marchand|Renaudin|06 12 34 56 78|quai de la Loire|1984-02-09|9\/2\/1984|33612345678|184027511600112/i;

/** A part of an address, by its field's name, the custom ones' suffix aside. */
const ADDRESS_PART =
  /(?:City|State|StateCode|PostalCode|Country|CountryCode|Latitude|Longitude)(?:__s)?$/;

/** What the words say is copied as it is in each mode, and the fields each phrase stands for. */
const LEFT: Record<'standard' | 'everything', Record<string, RegExp>> = {
  standard: {
    'account and company names':
      /^(?:Account\.(?:Name|Tradestyle)|Lead\.Company|Case\.SuppliedCompany)$/,
    'their websites, ticker symbols and D-U-N-S numbers':
      /^(?:Account|Lead)\.(?:Website|TickerSymbol|(?:Company)?DunsNumber)$/,
    "the name of an assistant, of an email's sender or on a quote":
      /^(?:Contact\.AssistantName|EmailMessage\.FromName|Quote\.\w+Name)$/,
    'a name in a field such as Spouse_Name__c': /^Contact\.(?:Full|Spouse)_Name__c$/,
    'the rest of the addresses':
      /(?:Street|City|State|StateCode|PostalCode|Country|CountryCode|Latitude|Longitude)(?:__s)?$/,
    'a birthdate in a field such as Born_On__c': /^Contact\.Born_On__c$/,
    'a phone or an identity number in most Number fields, Mobile__c among them':
      /^Contact\.(?:Mobile|NIR)__c$/,
    'every text whatever it holds': /\.(?:Description|Comments|Headers|HtmlBody|TextBody|Subject)$/,
    'any field SandForge does not recognize': /^Contact\.\w+__c$/,
  },
  everything: {
    'any field SandForge does not recognize': /^Contact\.(?:Met_With|Anniversaire)__c$/,
  },
};

/** `fields` by object, each as `Object.Field`. */
const flat = (fields: Record<string, readonly string[]>): string[] =>
  Object.entries(fields).flatMap(([object, names]) => names.map((name) => `${object}.${name}`));

/** Of the fields of an object the target was sent as the source holds them, those `keep` keeps. */
function sentWhole(
  all: Record<string, string[]>,
  keep: (field: string, value: string) => boolean,
): Record<string, string[]> {
  return Object.fromEntries(
    Object.keys(DESCRIBES).map((object) => [
      object,
      settable(object as ObjectName).filter(
        (field) =>
          !all[object]?.includes(field) &&
          keep(field, String(RECORDS[object as ObjectName][field] ?? '')),
      ),
    ]),
  );
}

/** The `--json` of the clone just run. */
const answered = () => JSON.parse(stdout.join('')) as Record<string, unknown>;

describe('what a clone an agent starts from a production org sends the target, field by field', () => {
  it("replaces people's names, birthdates, emails, phones and the streets of a mailing or billing address or of a field named Street, and sends the rest as the source holds it", async () => {
    expect(await replacedOf()).toEqual(BY_DEFAULT);
  });

  it('asked to anonymize everything, replaces besides the accounts, the names on a quote and in a field of the admin that says whose, the addresses and the texts, and still sends a name and a birthdate it does not recognize', async () => {
    const all = await replacedOf({ anonymizeEverything: true });

    expect(without(all, BY_DEFAULT)).toEqual({
      ...WITH_EVERYTHING,
      ...Object.fromEntries(
        Object.entries(ONE_LINE_TEXTS).map(([object, texts]) => [
          object,
          [...WITH_EVERYTHING[object as keyof typeof ONE_LINE_TEXTS], ...texts].sort(),
        ]),
      ),
    });
    expect(flat(without(BY_DEFAULT, all))).toEqual([]);
    expect(sentWhole(all, (_field, value) => SOMEONE.test(value))).toEqual(STILL_NAMES_SOMEONE);
    expect(flat(sentWhole(all, (field) => ADDRESS_PART.test(field)))).toEqual([]);
  });

  it('names nowhere a field it does not recognize, nor a one-line text, copied as they are', async () => {
    await clone(CASE);
    const named = JSON.stringify(answered()['personalFieldsCopied']);
    for (const field of ['Met_With__c', 'Anniversaire__c', 'Subject']) {
      expect(named).not.toContain(`"${field}"`);
    }
    expect(sentText('Case', 'Subject')).toBe(SUBJECT);
  });

  it('copies the texts whole by default, the emails and phone numbers typed there among them', async () => {
    await clone(CASE);
    expect([sentText('Case'), sentText('Contact')]).toEqual([TEXT, TEXT]);
    await clone(ON_ITS_OWN.Task);
    expect([sentText('Task', 'Subject'), sentText('Task')]).toEqual([SUBJECT, TEXT]);
  });

  it('asked to anonymize everything, takes the emails, the numbers and the names of its records out of the long texts, and leaves the other names, a street and a date', async () => {
    await clone(LEAD, { anonymizeEverything: true });
    const ofTheLead = sentText('Lead');
    await clone(CASE, { anonymizeEverything: true });
    const texts = [ofTheLead, sentText('Contact'), sentText('Case')];

    for (const text of texts) {
      expect(text).not.toMatch(/23 45 67 89|12 34 56 78|q\.lemaire@/);
      for (const left of ['Odile Renaudin', '9 rue du Port', '9/2/1984']) {
        expect(text).toContain(left);
      }
    }
    // The case names its contact, whose name another record of the clone holds.
    expect(texts.map((text) => /Quentin|Lemaire/.test(text))).toEqual([false, false, false]);
    expect(modeWords('everything').left).toMatch(
      /^in a text, [^;]*the name of someone whose record the run does not read, a user's among them where it keeps the same owners, a postal address, a date /,
    );
  });

  it('asked to anonymize everything, takes an email and a number out of a subject, dialled at home or after its country code, and leaves an order number', async () => {
    const everything = { anonymizeEverything: true };
    const subjects: string[] = [];
    await clone(CASE, everything);
    subjects.push(sentText('Case', 'Subject'));
    for (const object of ['Task', 'Event', 'EmailMessage'] as const) {
      await clone(ON_ITS_OWN[object], everything);
      subjects.push(sentText(object, 'Subject'));
    }

    for (const subject of subjects) {
      expect(subject).not.toMatch(/98 76 74 01|q\.lemaire@|06 12 34 56 78/);
      expect(subject).toMatch(
        / on 06 39 98 \d\d \d\d or \+33 6 39 98 \d\d \d\d, .+ \(order 0498070615\)$/,
      );
    }
    // The case is copied with its contact, and an email holds the name of who
    // sent it; a task or an event cloned alone holds no one's.
    expect(subjects.map((subject) => subject.includes('Quentin Lemaire'))).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(modeWords('everything').left).toContain(
      'in a one-line text, an IP address and a phone number written as digits in a row',
    );
  });

  it('names in its answer each field it recognizes and copied as the source holds it, and none once everything is asked for', async () => {
    await clone(CASE);
    const { Account, Case, Contact } = WITH_EVERYTHING;
    expect(answered()).toMatchObject({
      anonymizationMode: 'standard',
      // Names, then email addresses, then phone numbers: what a list cut short keeps.
      personalFieldsCopied: {
        Account: personalFieldsFirst([...Account].sort()),
        Case: personalFieldsFirst([...Case].sort()),
        Contact: personalFieldsFirst([...Contact].sort()),
      },
    });
    // Of these, it names apart those no record it read holds anything in.
    const nothingIn = Object.entries({ Account, Case, Contact }).flatMap(([object, fields]) => {
      const record = RECORDS[object as ObjectName];
      const none = fields.filter((field) => [undefined, null, ''].includes(record[field] as never));
      return none.length > 0 ? [[object, [...none].sort()]] : [];
    });
    expect(answered()['personalFieldsEmpty'] ?? {}).toEqual(Object.fromEntries(nothingIn));
    expect(stderr.join('')).toContain(
      'copies as SRC holds them 51 field(s) of 3 object(s) it recognizes as personal: ' +
        'Contact 29, Account 19, Case 3 (--json names each); --anonymize-everything replaces them too',
    );

    await clone(CASE, { anonymizeEverything: true });
    expect(answered()).toMatchObject({
      anonymizationMode: 'everything',
      personalFieldsCopied: {},
    });
  });

  it('is said in words that stand for each field it leaves in either mode, each phrase for one at least', () => {
    const left = {
      standard: [...flat(WITH_EVERYTHING), ...flat(ONE_LINE_TEXTS), ...flat(STILL_NAMES_SOMEONE)],
      everything: flat(STILL_NAMES_SOMEONE),
    };
    for (const mode of ['standard', 'everything'] as const) {
      const said = Object.entries(LEFT[mode]);
      for (const [phrase, fields] of said) {
        expect(modeWords(mode).left).toContain(phrase);
        expect(
          left[mode].filter((field) => fields.test(field)),
          phrase,
        ).not.toEqual([]);
      }
      expect(left[mode].filter((field) => !said.some(([, fields]) => fields.test(field)))).toEqual(
        [],
      );
    }
    // The names of people are replaced in both: only the accounts' wait for everything.
    expect(modeWords('standard').replaced).toMatch(/^people's first and last names, /);
    expect(modeWords('everything').replaced).toMatch(/^the names of people and accounts, /);
  });
});
